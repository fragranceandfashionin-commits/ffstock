-- ============================================================
-- Migration: Add order_date to production_orders & enforce mandatory due_date on creation
-- ============================================================

-- 1. Add order_date column, backfill existing orders, enforce DEFAULT CURRENT_DATE + NOT NULL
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

-- 2. Replace 6-argument create_production_order_with_allocations with 7-argument version
--    Enforces mandatory p_due_date and p_due_date >= v_order_date while persisting p_order_date.
DROP FUNCTION IF EXISTS public.create_production_order_with_allocations(uuid, text, jsonb, integer, date, text);

CREATE OR REPLACE FUNCTION public.create_production_order_with_allocations(
  p_client_id uuid,
  p_product_name text,
  p_variants jsonb DEFAULT '[]'::jsonb,
  p_total_qty integer DEFAULT 0,
  p_due_date date DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_order_date date DEFAULT CURRENT_DATE
) RETURNS public.production_orders LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_order public.production_orders;
  v_cat RECORD;
  v_trimmed_name text;
  v_order_date date;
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
    RAISE EXCEPTION 'Permission denied: active admin or vendor_manager role required to create production orders'
      USING ERRCODE = '42501';
  END IF;

  v_trimmed_name := TRIM(COALESCE(p_product_name, ''));
  IF char_length(v_trimmed_name) = 0 THEN
    RAISE EXCEPTION 'Product name is required.';
  END IF;

  IF p_total_qty IS NULL OR p_total_qty < 1 THEN
    RAISE EXCEPTION 'Total quantity must be at least 1.';
  END IF;

  v_order_date := COALESCE(p_order_date, CURRENT_DATE);

  IF p_due_date IS NULL THEN
    RAISE EXCEPTION 'Target due date is required.';
  END IF;

  IF p_due_date < v_order_date THEN
    RAISE EXCEPTION 'Target due date cannot be earlier than order date.';
  END IF;

  INSERT INTO public.production_orders (client_id, product_name, variants, total_qty, order_date, due_date, notes)
  VALUES (p_client_id, v_trimmed_name, COALESCE(p_variants, '[]'::jsonb), p_total_qty, v_order_date, p_due_date, NULLIF(TRIM(p_notes), ''))
  RETURNING * INTO v_order;

  FOR v_cat IN SELECT name, sort_order FROM public.bom_categories ORDER BY sort_order ASC LOOP
    INSERT INTO public.material_allocations (order_id, component_name, sort_order, source, status, qty)
    VALUES (v_order.id, v_cat.name, v_cat.sort_order, 'vendor', 'pending', p_total_qty);
  END LOOP;

  RETURN v_order;
END;
$$;

REVOKE ALL ON FUNCTION public.create_production_order_with_allocations(uuid, text, jsonb, integer, date, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_production_order_with_allocations(uuid, text, jsonb, integer, date, text, date) TO authenticated;

-- 3. Update repeat_production_order(uuid) to set order_date = CURRENT_DATE while preserving printing_details & order_batch_details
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

  RETURN v_new_order;
END;
$$;

REVOKE ALL ON FUNCTION public.repeat_production_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.repeat_production_order(uuid) TO authenticated;
