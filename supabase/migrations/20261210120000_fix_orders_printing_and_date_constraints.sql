-- ============================================================
-- Migration: 20261210120000_fix_orders_printing_and_date_constraints.sql
-- Purpose:
--   1. Idempotently ensure order_date and printing_details columns/checks exist
--      even if earlier migrations were re-ordered.
--   2. Add safe table-level CHECK constraint on production_orders ensuring
--      due_date IS NULL OR due_date >= order_date (NOT VALID if legacy rows
--      violate it so existing data never blocks migration).
--   3. Re-assert canonical repeat_production_order(uuid) explicitly setting
--      order_date = CURRENT_DATE while cloning printing_details and
--      order_batch_details.
-- ============================================================

-- 1. Defensive column & constraint checks for production_orders.order_date
ALTER TABLE public.production_orders
  ADD COLUMN IF NOT EXISTS order_date date;

UPDATE public.production_orders
SET order_date = COALESCE((created_at AT TIME ZONE 'UTC')::date, CURRENT_DATE)
WHERE order_date IS NULL;

ALTER TABLE public.production_orders
  ALTER COLUMN order_date SET DEFAULT CURRENT_DATE,
  ALTER COLUMN order_date SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_production_orders_order_date
  ON public.production_orders(order_date DESC);

-- 2. Defensive column & constraint check for material_allocations.printing_details
ALTER TABLE public.material_allocations
  ADD COLUMN IF NOT EXISTS printing_details jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'material_allocations_printing_details_array_check'
  ) THEN
    ALTER TABLE public.material_allocations
      ADD CONSTRAINT material_allocations_printing_details_array_check
      CHECK (jsonb_typeof(printing_details) = 'array');
  END IF;
END $$;

-- 3. Safe table-level CHECK constraint: due_date IS NULL OR due_date >= order_date
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'production_orders_due_date_after_order_date_check'
  ) THEN
    IF EXISTS (
      SELECT 1
      FROM public.production_orders
      WHERE due_date IS NOT NULL
        AND due_date < order_date
    ) THEN
      ALTER TABLE public.production_orders
        ADD CONSTRAINT production_orders_due_date_after_order_date_check
        CHECK (due_date IS NULL OR due_date >= order_date) NOT VALID;
    ELSE
      ALTER TABLE public.production_orders
        ADD CONSTRAINT production_orders_due_date_after_order_date_check
        CHECK (due_date IS NULL OR due_date >= order_date);
    END IF;
  END IF;
END $$;

-- 4. Re-assert canonical repeat_production_order(uuid) with order_date, printing_details & order_batch_details
CREATE OR REPLACE FUNCTION public.repeat_production_order(
  p_source_order_id uuid
) RETURNS public.production_orders LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_source public.production_orders;
  v_new_order public.production_orders;
  v_alloc RECORD;
  v_batch RECORD;
  v_cloned_notes text;
  v_is_direct_client_call boolean;
BEGIN
  v_is_direct_client_call := (
    pg_trigger_depth() = 0
    AND (
      auth.uid() IS NOT NULL
      OR COALESCE(auth.role(), '') IN ('authenticated', 'anon')
      OR session_user NOT IN ('postgres', 'supabase_admin')
    )
  );

  IF v_is_direct_client_call AND NOT public.is_follow_up_editor() THEN
    RAISE EXCEPTION 'Permission denied: active admin or vendor_manager role required to repeat production orders'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_source FROM public.production_orders WHERE id = p_source_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Source production order not found';
  END IF;

  v_cloned_notes := CASE
    WHEN v_source.notes IS NOT NULL AND TRIM(v_source.notes) <> ''
    THEN 'Cloned from ' || v_source.order_no || ' — ' || TRIM(v_source.notes)
    ELSE 'Cloned from ' || v_source.order_no
  END;

  INSERT INTO public.production_orders (client_id, product_name, variants, total_qty, order_date, due_date, notes)
  VALUES (v_source.client_id, v_source.product_name, v_source.variants, GREATEST(COALESCE(v_source.total_qty, 1), 1), CURRENT_DATE, NULL, v_cloned_notes)
  RETURNING * INTO v_new_order;

  FOR v_alloc IN SELECT * FROM public.material_allocations WHERE order_id = p_source_order_id ORDER BY sort_order ASC LOOP
    INSERT INTO public.material_allocations (
      order_id, component_name, sort_order, source, description, printing_details, vendor_id, stock_item_id, timeline, status, remarks, qty
    ) VALUES (
      v_new_order.id,
      v_alloc.component_name,
      v_alloc.sort_order,
      v_alloc.source,
      v_alloc.description,
      COALESCE(v_alloc.printing_details, '[]'::jsonb),
      v_alloc.vendor_id,
      v_alloc.stock_item_id,
      NULL,
      'pending',
      v_alloc.remarks,
      COALESCE(NULLIF(v_alloc.qty, 0), NULLIF(v_source.total_qty, 0), 1)
    );
  END LOOP;

  IF to_regclass('public.order_batch_details') IS NOT NULL THEN
    FOR v_batch IN
      SELECT * FROM public.order_batch_details
      WHERE order_id = p_source_order_id
      ORDER BY sort_order ASC, created_at ASC
    LOOP
      INSERT INTO public.order_batch_details (
        order_id, sort_order, fragrance_name, party_name, variants, total_qty
      ) VALUES (
        v_new_order.id,
        v_batch.sort_order,
        v_batch.fragrance_name,
        v_batch.party_name,
        v_batch.variants,
        v_batch.total_qty
      );
    END LOOP;
  END IF;

  RETURN v_new_order;
END;
$$;

REVOKE ALL ON FUNCTION public.repeat_production_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.repeat_production_order(uuid) TO authenticated;
