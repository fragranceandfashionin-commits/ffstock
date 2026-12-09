-- ============================================================
-- Migration: 20261209000000_add_printing_details_to_allocations.sql
-- Purpose:
--   1. Add structured printing_details jsonb column to public.material_allocations
--      to support multi-bottle & multi-variant inline Printing rows:
--      [{ bottle_name, variants: [{ variant_name, process, qty }] }]
--   2. Add shared normalization/validation helper and BEFORE INSERT guard trigger.
--   3. Extend guard_material_allocations_update() with v_non_fk_unchanged parity,
--      received-row lock for printing_details/qty, and automatic qty summation.
--   4. Update repeat_production_order(uuid) to clone printing_details.
-- ============================================================

-- 1. Schema extension on material_allocations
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

-- 2. Shared normalization & validation helper for printing_details
CREATE OR REPLACE FUNCTION public.normalize_and_validate_printing_details(
  p_details jsonb
) RETURNS TABLE(normalized jsonb, total_qty integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_bottle jsonb;
  v_variant jsonb;
  v_bottle_name text;
  v_variant_name text;
  v_process text;
  v_qty_text text;
  v_qty integer;
  v_total_qty bigint := 0;
  v_norm_variants jsonb;
  v_norm_bottles jsonb := '[]'::jsonb;
BEGIN
  IF p_details IS NULL THEN
    normalized := '[]'::jsonb;
    total_qty := 0;
    RETURN NEXT;
    RETURN;
  END IF;

  IF jsonb_typeof(p_details) <> 'array' THEN
    RAISE EXCEPTION 'printing_details must be a JSON array.'
      USING ERRCODE = '23514';
  END IF;

  FOR v_bottle IN SELECT value FROM jsonb_array_elements(p_details)
  LOOP
    IF jsonb_typeof(v_bottle) <> 'object' THEN
      RAISE EXCEPTION 'Each bottle entry in printing_details must be a JSON object.'
        USING ERRCODE = '23514';
    END IF;

    v_bottle_name := trim(COALESCE(v_bottle->>'bottle_name', ''));
    IF char_length(v_bottle_name) > 120 THEN
      RAISE EXCEPTION 'Bottle name in printing_details cannot exceed 120 characters.'
        USING ERRCODE = '23514';
    END IF;

    IF v_bottle->'variants' IS NULL
       OR jsonb_typeof(v_bottle->'variants') <> 'array'
       OR jsonb_array_length(v_bottle->'variants') < 1 THEN
      RAISE EXCEPTION 'Each bottle entry in printing_details must include at least one variant.'
        USING ERRCODE = '23514';
    END IF;

    v_norm_variants := '[]'::jsonb;
    FOR v_variant IN SELECT value FROM jsonb_array_elements(v_bottle->'variants')
    LOOP
      IF jsonb_typeof(v_variant) <> 'object' THEN
        RAISE EXCEPTION 'Each variant entry in printing_details must be a JSON object.'
          USING ERRCODE = '23514';
      END IF;

      v_variant_name := trim(COALESCE(v_variant->>'variant_name', ''));
      IF char_length(v_variant_name) > 60 THEN
        RAISE EXCEPTION 'Variant name in printing_details cannot exceed 60 characters.'
          USING ERRCODE = '23514';
      END IF;

      v_process := trim(COALESCE(v_variant->>'process', ''));
      IF char_length(v_process) > 120 THEN
        RAISE EXCEPTION 'Process in printing_details cannot exceed 120 characters.'
          USING ERRCODE = '23514';
      END IF;

      IF char_length(v_bottle_name) = 0
         AND char_length(v_variant_name) = 0
         AND char_length(v_process) = 0 THEN
        RAISE EXCEPTION 'Each printing line must specify a bottle name, variant name, or process.'
          USING ERRCODE = '23514';
      END IF;

      IF jsonb_typeof(v_variant->'qty') <> 'number' THEN
        RAISE EXCEPTION 'Printing quantity must be a positive integer.'
          USING ERRCODE = '23514';
      END IF;

      v_qty_text := v_variant->>'qty';
      IF v_qty_text !~ '^[1-9][0-9]{0,7}$' THEN
        RAISE EXCEPTION 'Printing quantity must be a positive integer between 1 and 99,999,999.'
          USING ERRCODE = '23514';
      END IF;

      v_qty := v_qty_text::integer;
      v_total_qty := v_total_qty + v_qty;
      IF v_total_qty > 2147483647 THEN
        RAISE EXCEPTION 'Total printing quantity exceeds supported integer range.'
          USING ERRCODE = '22003';
      END IF;

      v_norm_variants := v_norm_variants || jsonb_build_array(
        jsonb_build_object(
          'variant_name', v_variant_name,
          'process', v_process,
          'qty', v_qty
        )
      );
    END LOOP;

    v_norm_bottles := v_norm_bottles || jsonb_build_array(
      jsonb_build_object(
        'bottle_name', v_bottle_name,
        'variants', v_norm_variants
      )
    );
  END LOOP;

  normalized := v_norm_bottles;
  total_qty := v_total_qty::integer;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.normalize_and_validate_printing_details(jsonb) FROM PUBLIC;

-- 3. BEFORE INSERT trigger for printing_details normalization & qty auto-sum
CREATE OR REPLACE FUNCTION public.guard_material_allocations_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_norm record;
BEGIN
  SELECT * INTO v_norm
  FROM public.normalize_and_validate_printing_details(NEW.printing_details);

  NEW.printing_details := v_norm.normalized;
  IF jsonb_array_length(NEW.printing_details) > 0 THEN
    NEW.qty := v_norm.total_qty;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_material_allocations_insert() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_guard_material_allocations_insert ON public.material_allocations;
CREATE TRIGGER trg_guard_material_allocations_insert
  BEFORE INSERT ON public.material_allocations
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_material_allocations_insert();

-- 4. Extend BEFORE UPDATE trigger with printing_details parity, received lock, and qty auto-sum
CREATE OR REPLACE FUNCTION public.guard_material_allocations_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_status text;
  v_non_fk_unchanged boolean;
  v_only_deleted_fk_nulled boolean;
  v_is_direct_client_call boolean;
  v_norm record;
BEGIN
  v_non_fk_unchanged := (
    NEW.id = OLD.id
    AND NEW.order_id = OLD.order_id
    AND NEW.component_name = OLD.component_name
    AND NEW.sort_order = OLD.sort_order
    AND NEW.source = OLD.source
    AND NEW.description IS NOT DISTINCT FROM OLD.description
    AND NEW.printing_details IS NOT DISTINCT FROM OLD.printing_details
    AND NEW.timeline IS NOT DISTINCT FROM OLD.timeline
    AND NEW.status = OLD.status
    AND NEW.received_at IS NOT DISTINCT FROM OLD.received_at
    AND NEW.remarks IS NOT DISTINCT FROM OLD.remarks
    AND NEW.created_at = OLD.created_at
    AND NEW.qty = OLD.qty
    AND NEW.qty_received IS NOT DISTINCT FROM OLD.qty_received
    AND NEW.location IS NOT DISTINCT FROM OLD.location
  );

  v_only_deleted_fk_nulled := v_non_fk_unchanged
    AND (
      (NEW.vendor_id IS NOT DISTINCT FROM OLD.vendor_id)
      OR (
        OLD.vendor_id IS NOT NULL
        AND NEW.vendor_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.id = OLD.vendor_id)
      )
    )
    AND (
      (NEW.stock_item_id IS NOT DISTINCT FROM OLD.stock_item_id)
      OR (
        OLD.stock_item_id IS NOT NULL
        AND NEW.stock_item_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.id = OLD.stock_item_id)
      )
    )
    AND (
      (NEW.inward_batch_id IS NOT DISTINCT FROM OLD.inward_batch_id)
      OR (
        OLD.inward_batch_id IS NOT NULL
        AND NEW.inward_batch_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.inward_batches ib WHERE ib.id = OLD.inward_batch_id)
      )
    )
    AND (
      (NEW.receipt_id IS NOT DISTINCT FROM OLD.receipt_id)
      OR (
        OLD.receipt_id IS NOT NULL
        AND NEW.receipt_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.item_stock_receipts isr WHERE isr.id = OLD.receipt_id)
      )
    );

  IF v_only_deleted_fk_nulled THEN
    RETURN NEW;
  END IF;

  SELECT status INTO v_order_status
  FROM public.production_orders
  WHERE id = OLD.order_id;

  IF v_order_status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'Cannot modify BOM allocation %: parent order is archived (%).',
      OLD.id, v_order_status
      USING ERRCODE = '42501';
  END IF;

  v_is_direct_client_call := (
    auth.uid() IS NOT NULL
    OR COALESCE(auth.role(), '') IN ('authenticated', 'anon')
    OR session_user NOT IN ('postgres', 'supabase_admin')
  );

  IF v_is_direct_client_call THEN
    IF OLD.status = 'received' AND NEW.status = 'pending' THEN
      IF NOT public.can_revert_bom_allocation() THEN
        RAISE EXCEPTION 'Permission denied: admin, stock_manager, or vendor_manager role required to revert received allocation'
          USING ERRCODE = '42501';
      END IF;
    ELSIF OLD.status = 'pending' AND NEW.status = 'received' AND OLD.source = 'stock' AND NEW.source = 'stock' THEN
      IF NOT public.can_allocate_bom_stock() THEN
        RAISE EXCEPTION 'Permission denied: active admin, vendor_manager, or stock_manager role required to allocate in-house stock BOM'
          USING ERRCODE = '42501';
      END IF;
    ELSIF NOT public.is_follow_up_editor() THEN
      RAISE EXCEPTION 'Permission denied: active admin or vendor_manager role required to modify BOM allocation'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF OLD.status = 'received' AND NEW.status = 'received' THEN
    IF NEW.printing_details IS DISTINCT FROM OLD.printing_details
       OR NEW.qty IS DISTINCT FROM OLD.qty THEN
      RAISE EXCEPTION 'Cannot modify printing details or planned quantity on received allocation %: revert to pending first.',
        OLD.id
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.printing_details IS DISTINCT FROM OLD.printing_details
     OR (jsonb_array_length(COALESCE(NEW.printing_details, '[]'::jsonb)) > 0 AND NEW.status = 'pending') THEN
    SELECT * INTO v_norm
    FROM public.normalize_and_validate_printing_details(NEW.printing_details);

    NEW.printing_details := v_norm.normalized;
    IF jsonb_array_length(NEW.printing_details) > 0 THEN
      NEW.qty := v_norm.total_qty;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_material_allocations_update() FROM PUBLIC;

-- 5. Update repeat_production_order(uuid) to clone printing_details cleanly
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

  INSERT INTO public.production_orders (client_id, product_name, variants, total_qty, due_date, notes)
  VALUES (v_source.client_id, v_source.product_name, v_source.variants, GREATEST(COALESCE(v_source.total_qty, 1), 1), NULL, v_cloned_notes)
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
