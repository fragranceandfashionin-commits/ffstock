-- ============================================================
-- Migration: 20261205000000_fix_orders_rpcs_and_lifecycle.sql
-- Description:
--   1. Fix receive_material_allocation_rpc:
--      - Fetch v_order before idempotency check so order_status is always returned
--      - Stop synthesizing phantom inward_batches rows for source = 'stock' Bottles
--        (raise STOCK_BATCH_REQUIRED if no unassigned pristine batch exists)
--      - Clear vendor_id = NULL when receiving source = 'stock' allocations
--   2. Fix revert_material_allocation_rpc:
--      - Enforce top-level admin / stock_manager RBAC
--      - Set app.reverting_allocation before mutations
--      - Reset material_allocations to 'pending' BEFORE deleting batches/receipts
--        so guard_material_allocations_update permits stock_manager reversals
--      - Use COALESCE(allocation_id = v_alloc.id, false) and only preserve
--        component links on unlinked bottle batches if another received allocation
--        on the same order still references that inward_batch_id
--   3. Upgrade batch_receive_material_allocations_rpc:
--      - Drop old 2-arg overload to prevent PostgREST PGRST203 ambiguity
--      - Accept p_sku_mappings jsonb DEFAULT '{}'::jsonb for atomic bulk SKU + receive
--      - Enforce top-level RBAC on batch_receive & batch_revert
--   4. Add reopen_production_order_rpc(p_order_id uuid)
-- ============================================================

-- 1. Fix receive_material_allocation_rpc
CREATE OR REPLACE FUNCTION public.receive_material_allocation_rpc(
  p_allocation_id uuid,
  p_stock_item_id uuid DEFAULT NULL,
  p_qty_received integer DEFAULT NULL,
  p_vendor_id uuid DEFAULT NULL,
  p_location text DEFAULT NULL,
  p_received_on date DEFAULT CURRENT_DATE,
  p_batch_no text DEFAULT NULL,
  p_inward_batch_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_alloc public.material_allocations;
  v_order public.production_orders;
  v_client public.clients;
  v_target_item_id uuid := p_stock_item_id;
  v_target_vendor_id uuid := p_vendor_id;
  v_item public.items;
  v_effective_qty integer;
  v_effective_location text;
  v_inward_batch_id uuid := p_inward_batch_id;
  v_receipt_id uuid := NULL;
  v_generated_batch_no text := p_batch_no;
  v_current_year text;
  v_next_no integer;
  v_all_received boolean;
  v_is_bottle boolean := false;
  v_is_service boolean := false;
  v_internal_supplier_id uuid;
  v_stock_avail integer := 0;
  v_stock_warning text := NULL;
  v_cap_id uuid;
  v_atomizer_id uuid;
  v_box_id uuid;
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
    RAISE EXCEPTION 'Permission denied: active admin or vendor_manager role required to receive allocations'
      USING ERRCODE = '42501';
  END IF;

  -- 1. Pessimistic Row Lock on Allocation
  SELECT * INTO v_alloc FROM public.material_allocations WHERE id = p_allocation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Material allocation record % not found', p_allocation_id;
  END IF;

  -- 2. Fetch Order early so idempotency returns include order_status
  SELECT * INTO v_order FROM public.production_orders WHERE id = v_alloc.order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Associated production order % not found', v_alloc.order_id;
  END IF;

  -- Idempotency check
  IF v_alloc.status = 'received' THEN
    IF v_alloc.inward_batch_id IS NOT NULL THEN
      SELECT batch_no INTO v_generated_batch_no FROM public.inward_batches WHERE id = v_alloc.inward_batch_id;
    END IF;
    RETURN jsonb_build_object(
      'success', true,
      'already_received', true,
      'message', 'Allocation is already marked as received',
      'allocation_id', v_alloc.id,
      'inward_batch_id', v_alloc.inward_batch_id,
      'batch_no', v_generated_batch_no,
      'receipt_id', v_alloc.receipt_id,
      'order_status', v_order.status
    );
  END IF;

  IF v_order.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'Cannot modify allocations for Order % because it is already %.',
      v_order.order_no, v_order.status;
  END IF;

  SELECT * INTO v_client FROM public.clients WHERE id = v_order.client_id;

  -- 3. Resolve Effective Quantity and Location
  v_effective_qty := COALESCE(p_qty_received, NULLIF(v_alloc.qty, 0), NULLIF(v_order.total_qty, 0), 1);
  IF v_effective_qty <= 0 THEN
    v_effective_qty := 1;
  END IF;

  v_effective_location := COALESCE(NULLIF(TRIM(p_location), ''), NULLIF(TRIM(v_alloc.location), ''), 'Raw Stock Bay A');

  -- 4. Finishing / Processing Service Detection
  IF LOWER(v_alloc.component_name) ~* '(printing|coating|stamping|metalliz|emboss)' THEN
    v_is_service := true;
    v_is_bottle := false;
    v_target_item_id := NULL;
    v_inward_batch_id := NULL;
  END IF;

  -- 5. Resolve Physical SKU if not a finishing/service milestone
  IF NOT v_is_service THEN
    IF v_target_item_id IS NULL THEN
      v_target_item_id := v_alloc.stock_item_id;
    END IF;

    IF v_target_item_id IS NULL AND v_alloc.description IS NOT NULL AND TRIM(v_alloc.description) <> '' THEN
      SELECT id INTO v_target_item_id FROM public.items WHERE LOWER(TRIM(name)) = LOWER(TRIM(v_alloc.description)) LIMIT 1;
    END IF;

    IF v_target_item_id IS NULL THEN
      SELECT id INTO v_target_item_id FROM public.items WHERE LOWER(TRIM(name)) = LOWER(TRIM(v_alloc.component_name)) LIMIT 1;
    END IF;

    IF v_target_item_id IS NOT NULL THEN
      SELECT * INTO v_item FROM public.items WHERE id = v_target_item_id;
      IF LOWER(COALESCE(v_item.category, '')) LIKE '%bottle%'
         OR LOWER(COALESCE(v_item.category, '')) LIKE '%glass%'
         OR LOWER(v_alloc.component_name) LIKE '%bottle%' THEN
        v_is_bottle := true;
      END IF;
    ELSE
      IF LOWER(v_alloc.component_name) LIKE '%bottle%' THEN
        v_is_bottle := true;
        RAISE EXCEPTION 'SKU_REQUIRED: Please select a Glass Bottle SKU before inwarding bottles for %', v_order.order_no;
      ELSE
        RAISE EXCEPTION 'SKU_REQUIRED: Please select or link an inventory SKU for % (Order %)', v_alloc.component_name, v_order.order_no;
      END IF;
    END IF;
  END IF;

  -- Resolve Internal Supplier ID for vendor fallback
  SELECT id INTO v_internal_supplier_id FROM public.suppliers WHERE name ILIKE '%Internal%' OR name ILIKE '%In-House%' LIMIT 1;
  IF v_internal_supplier_id IS NULL THEN
    SELECT id INTO v_internal_supplier_id FROM public.suppliers ORDER BY created_at ASC LIMIT 1;
  END IF;

  -- Pre-fetch any already configured BOM components for this order
  SELECT stock_item_id INTO v_cap_id FROM public.material_allocations
  WHERE order_id = v_order.id AND LOWER(component_name) LIKE '%cap%' AND stock_item_id IS NOT NULL LIMIT 1;

  SELECT stock_item_id INTO v_atomizer_id FROM public.material_allocations
  WHERE order_id = v_order.id AND (LOWER(component_name) LIKE '%atomizer%' OR LOWER(component_name) LIKE '%pump%') AND stock_item_id IS NOT NULL LIMIT 1;

  SELECT stock_item_id INTO v_box_id FROM public.material_allocations
  WHERE order_id = v_order.id AND (LOWER(component_name) LIKE '%box%' OR LOWER(component_name) LIKE '%packaging%') AND stock_item_id IS NOT NULL LIMIT 1;

  -- 6. Route Execution Based on Sourcing Mode (vendor vs stock)
  IF v_alloc.source = 'stock' THEN
    -- Clear vendor_id on stock allocations so stale vendor links never persist
    v_target_vendor_id := NULL;

    IF v_is_bottle THEN
      IF v_inward_batch_id IS NULL AND v_target_item_id IS NOT NULL THEN
        SELECT ib.id INTO v_inward_batch_id
        FROM public.inward_batches ib
        WHERE ib.item_id = v_target_item_id
          AND (ib.order_id IS NULL OR ib.order_id = v_order.id)
          AND (ib.brand_name IS NULL OR TRIM(ib.brand_name) = '' OR LOWER(TRIM(ib.brand_name)) = LOWER(TRIM(COALESCE(v_client.name, ''))))
          AND NOT EXISTS (SELECT 1 FROM public.stage_movements sm WHERE sm.batch_id = ib.id)
          AND NOT EXISTS (SELECT 1 FROM public.dispatches d WHERE d.batch_id = ib.id)
          AND NOT EXISTS (SELECT 1 FROM public.batch_allocations ba WHERE ba.source_batch_id = ib.id OR ba.destination_batch_id = ib.id)
        ORDER BY
          CASE WHEN LOWER(TRIM(COALESCE(ib.brand_name, ''))) = LOWER(TRIM(COALESCE(v_client.name, ''))) THEN 0 ELSE 1 END,
          ib.received_on ASC
        LIMIT 1;
      END IF;

      IF v_inward_batch_id IS NOT NULL THEN
        IF EXISTS (
          SELECT 1 FROM public.inward_batches
          WHERE id = v_inward_batch_id
            AND order_id IS NOT NULL
            AND order_id <> v_order.id
        ) THEN
          RAISE EXCEPTION 'Batch is already assigned to another production order. Please choose an unassigned batch or perform an inter-batch stock allocation.';
        END IF;

        UPDATE public.inward_batches
        SET
          order_id = v_order.id,
          allocation_id = v_alloc.id,
          cap_item_id = COALESCE(v_cap_id, cap_item_id),
          atomizer_item_id = COALESCE(v_atomizer_id, atomizer_item_id),
          box_item_id = COALESCE(v_box_id, box_item_id)
        WHERE id = v_inward_batch_id;

        SELECT batch_no INTO v_generated_batch_no FROM public.inward_batches WHERE id = v_inward_batch_id;
      ELSE
        -- Never fabricate warehouse bottle stock out of thin air
        RAISE EXCEPTION 'STOCK_BATCH_REQUIRED: No unassigned warehouse bottle batch found for this SKU/brand. Receive from Vendor or allocate from an existing batch in Items & Stock.';
      END IF;

    ELSIF NOT v_is_service AND v_target_item_id IS NOT NULL THEN
      SELECT COALESCE(available_stock, 0) INTO v_stock_avail
      FROM public.v_component_stock
      WHERE item_id = v_target_item_id;

      v_stock_avail := COALESCE(v_stock_avail, 0);

      IF v_stock_avail < v_effective_qty THEN
        v_stock_warning := format('Low stock warning: %s units available, allocated %s units for %s.',
          v_stock_avail, v_effective_qty, v_alloc.component_name);
      END IF;
    END IF;

  ELSIF v_alloc.source = 'vendor' THEN
    IF v_target_vendor_id IS NULL THEN
      v_target_vendor_id := v_alloc.vendor_id;
    END IF;

    IF v_target_vendor_id IS NULL THEN
      v_target_vendor_id := v_internal_supplier_id;
    END IF;

    IF v_is_bottle THEN
      IF v_generated_batch_no IS NULL OR TRIM(v_generated_batch_no) = '' THEN
        v_current_year := TO_CHAR(NOW(), 'YYYY');
        PERFORM pg_advisory_xact_lock(14022026, v_current_year::integer);

        SELECT COALESCE(MAX(
          NULLIF(regexp_replace(batch_no, '^BAT-[0-9]{4}-([0-9]+)$', '\1'), batch_no)::integer
        ), 0) + 1
        INTO v_next_no
        FROM public.inward_batches
        WHERE batch_no LIKE 'BAT-' || v_current_year || '-%';

        v_generated_batch_no := 'BAT-' || v_current_year || '-' || LPAD(v_next_no::text, 3, '0');

        WHILE EXISTS (SELECT 1 FROM public.inward_batches WHERE batch_no = v_generated_batch_no) LOOP
          v_next_no := v_next_no + 1;
          v_generated_batch_no := 'BAT-' || v_current_year || '-' || LPAD(v_next_no::text, 3, '0');
        END LOOP;
      END IF;

      INSERT INTO public.inward_batches (
        batch_no, brand_name, supplier_id, item_id, received_on, qty_received, location, color,
        cap_item_id, atomizer_item_id, box_item_id, cap_qty, atomizer_qty, box_qty, order_id, allocation_id
      ) VALUES (
        v_generated_batch_no,
        COALESCE(v_client.name, 'Client Order'),
        v_target_vendor_id,
        v_target_item_id,
        COALESCE(p_received_on, CURRENT_DATE),
        v_effective_qty,
        v_effective_location,
        v_item.color,
        v_cap_id,
        v_atomizer_id,
        v_box_id,
        0, 0, 0,
        v_order.id,
        v_alloc.id
      ) RETURNING id INTO v_inward_batch_id;

    ELSIF NOT v_is_service AND v_target_item_id IS NOT NULL THEN
      INSERT INTO public.item_stock_receipts (
        item_id, supplier_id, qty, received_on, invoice_no, location, remarks, order_id, allocation_id
      ) VALUES (
        v_target_item_id,
        v_target_vendor_id,
        v_effective_qty,
        COALESCE(p_received_on, CURRENT_DATE),
        v_order.order_no,
        v_effective_location,
        'Order ' || v_order.order_no || ' (' || v_alloc.component_name || ')',
        v_order.id,
        v_alloc.id
      ) RETURNING id INTO v_receipt_id;
    END IF;
  END IF;

  -- 7. Universal Forward Auto-Sync (Physical non-bottle components only)
  IF NOT v_is_service AND v_target_item_id IS NOT NULL AND NOT v_is_bottle THEN
    IF LOWER(v_alloc.component_name) LIKE '%cap%' THEN
      UPDATE public.inward_batches
      SET cap_item_id = v_target_item_id, cap_qty = 0
      WHERE order_id = v_order.id;
    ELSIF LOWER(v_alloc.component_name) LIKE '%atomizer%' OR LOWER(v_alloc.component_name) LIKE '%pump%' THEN
      UPDATE public.inward_batches
      SET atomizer_item_id = v_target_item_id, atomizer_qty = 0
      WHERE order_id = v_order.id;
    ELSIF LOWER(v_alloc.component_name) LIKE '%box%' OR LOWER(v_alloc.component_name) LIKE '%packaging%' THEN
      UPDATE public.inward_batches
      SET box_item_id = v_target_item_id, box_qty = 0
      WHERE order_id = v_order.id;
    END IF;
  END IF;

  -- 8. Update Allocation Record
  UPDATE public.material_allocations
  SET
    status = 'received',
    received_at = NOW(),
    qty = CASE WHEN COALESCE(v_alloc.qty, 0) > 0 THEN v_alloc.qty ELSE v_effective_qty END,
    qty_received = v_effective_qty,
    vendor_id = CASE WHEN v_alloc.source = 'stock' THEN NULL ELSE COALESCE(v_target_vendor_id, vendor_id) END,
    stock_item_id = CASE WHEN v_is_service THEN NULL ELSE COALESCE(v_target_item_id, stock_item_id) END,
    inward_batch_id = v_inward_batch_id,
    receipt_id = v_receipt_id,
    location = v_effective_location
  WHERE id = v_alloc.id;

  -- 9. Order Lifecycle Progression
  SELECT (COUNT(*) = 0) INTO v_all_received
  FROM public.material_allocations
  WHERE order_id = v_order.id AND status = 'pending';

  IF v_all_received AND v_order.status = 'planning' THEN
    UPDATE public.production_orders
    SET status = 'in_progress'
    WHERE id = v_order.id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'allocation_id', v_alloc.id,
    'component_name', v_alloc.component_name,
    'source', v_alloc.source,
    'is_service', v_is_service,
    'qty_received', v_effective_qty,
    'inward_batch_id', v_inward_batch_id,
    'batch_no', v_generated_batch_no,
    'receipt_id', v_receipt_id,
    'stock_warning', v_stock_warning,
    'order_status', CASE WHEN v_all_received AND v_order.status = 'planning' THEN 'in_progress' ELSE v_order.status END
  );
END;
$$;

-- 2. Fix revert_material_allocation_rpc (RBAC deadlock fix + clean unlinking)
CREATE OR REPLACE FUNCTION public.revert_material_allocation_rpc(
  p_allocation_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_alloc public.material_allocations;
  v_order public.production_orders;
  v_movement_count integer := 0;
  v_dispatch_count integer := 0;
  v_alloc_history_count integer := 0;
  v_batch_no text;
  v_available_stock integer;
  v_has_active_batches boolean := false;
  v_has_pending_allocs boolean := false;
  v_batch_id_ref uuid := NULL;
  v_batch_to_delete uuid := NULL;
  v_receipt_to_delete uuid := NULL;
  v_batch_created_by_alloc boolean := false;
  v_other_order_alloc_uses_batch boolean := false;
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

  IF v_is_direct_client_call
     AND COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false) = false THEN
    RAISE EXCEPTION 'Permission denied: admin or stock_manager role required to revert received allocation'
      USING ERRCODE = '42501';
  END IF;

  -- 1. Pessimistic Lock
  SELECT * INTO v_alloc FROM public.material_allocations WHERE id = p_allocation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Allocation record % not found', p_allocation_id;
  END IF;

  SELECT * INTO v_order FROM public.production_orders WHERE id = v_alloc.order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Associated production order % not found', v_alloc.order_id;
  END IF;

  IF v_alloc.status = 'pending' THEN
    RETURN jsonb_build_object(
      'success', true,
      'allocation_id', v_alloc.id,
      'status', 'pending',
      'order_status', v_order.status,
      'message', 'Allocation is already pending'
    );
  END IF;

  IF v_order.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'Cannot revert allocations for Order % because it is already %.',
      v_order.order_no, v_order.status;
  END IF;

  v_batch_id_ref := v_alloc.inward_batch_id;
  v_receipt_to_delete := v_alloc.receipt_id;

  -- 2. Guard: Check Batch Movement, Dispatches & Allocations in Factory Pipeline
  IF v_batch_id_ref IS NOT NULL THEN
    SELECT batch_no INTO v_batch_no FROM public.inward_batches WHERE id = v_batch_id_ref;
    SELECT COUNT(*) INTO v_movement_count FROM public.stage_movements WHERE batch_id = v_batch_id_ref;
    SELECT COUNT(*) INTO v_dispatch_count FROM public.dispatches WHERE batch_id = v_batch_id_ref;
    SELECT COUNT(*) INTO v_alloc_history_count FROM public.batch_allocations WHERE source_batch_id = v_batch_id_ref OR destination_batch_id = v_batch_id_ref;

    IF v_movement_count > 0 THEN
      RAISE EXCEPTION 'Cannot revert allocation: Inward Batch "%" has already undergone % stage movement(s) in factory production.',
        v_batch_no, v_movement_count;
    END IF;

    IF v_dispatch_count > 0 THEN
      RAISE EXCEPTION 'Cannot revert allocation: Inward Batch "%" has already been dispatched (% dispatch records).',
        v_batch_no, v_dispatch_count;
    END IF;

    IF v_alloc_history_count > 0 THEN
      RAISE EXCEPTION 'Cannot revert allocation: Inward Batch "%" has inter-batch stock allocation history.',
        v_batch_no;
    END IF;

    SELECT COALESCE(allocation_id = v_alloc.id, false) INTO v_batch_created_by_alloc
    FROM public.inward_batches
    WHERE id = v_batch_id_ref;

    IF v_batch_created_by_alloc THEN
      v_batch_to_delete := v_batch_id_ref;
    END IF;
  END IF;

  -- 3. Guard: Check Component Consumption in Factory Production
  IF v_receipt_to_delete IS NOT NULL AND v_alloc.stock_item_id IS NOT NULL THEN
    SELECT COALESCE(available_stock, 0) INTO v_available_stock
    FROM public.v_component_stock
    WHERE item_id = v_alloc.stock_item_id;

    v_available_stock := COALESCE(v_available_stock, 0);

    IF v_available_stock < COALESCE(v_alloc.qty_received, 1) THEN
      RAISE EXCEPTION 'Cannot revert allocation: % units of component "%" have already been consumed in factory production.',
        (COALESCE(v_alloc.qty_received, 1) - v_available_stock), v_alloc.component_name;
    END IF;
  END IF;

  -- 4. Set Local Session Context Flag BEFORE any mutations
  PERFORM set_config('app.reverting_allocation', 'true', true);

  -- 5. Reset Allocation State to Pending in ONE atomic UPDATE BEFORE deleting batches/receipts
  --    so guard_material_allocations_update sees OLD.status='received' -> NEW.status='pending'
  UPDATE public.material_allocations
  SET
    status = 'pending',
    received_at = NULL,
    qty_received = NULL,
    inward_batch_id = NULL,
    receipt_id = NULL
  WHERE id = v_alloc.id;

  -- 6. Safely Delete or Unlink Linked Batches and Receipts
  IF v_batch_to_delete IS NOT NULL THEN
    DELETE FROM public.inward_batches WHERE id = v_batch_to_delete;
  ELSIF v_batch_id_ref IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.material_allocations
      WHERE order_id = v_order.id
        AND id <> v_alloc.id
        AND status = 'received'
        AND inward_batch_id = v_batch_id_ref
    ) INTO v_other_order_alloc_uses_batch;

    IF NOT v_other_order_alloc_uses_batch THEN
      UPDATE public.inward_batches
      SET
        order_id = NULL,
        allocation_id = NULL,
        cap_item_id = NULL,
        atomizer_item_id = NULL,
        box_item_id = NULL
      WHERE id = v_batch_id_ref;
    ELSE
      UPDATE public.inward_batches
      SET allocation_id = NULL
      WHERE id = v_batch_id_ref AND allocation_id = v_alloc.id;
    END IF;
  END IF;

  IF v_receipt_to_delete IS NOT NULL THEN
    DELETE FROM public.item_stock_receipts WHERE id = v_receipt_to_delete;
  END IF;

  -- 7. Universal Symmetric SKU Detachment (only if no sibling received allocation still supplies that component)
  IF v_alloc.stock_item_id IS NOT NULL THEN
    IF LOWER(v_alloc.component_name) LIKE '%cap%' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.material_allocations
        WHERE order_id = v_order.id AND status = 'received'
          AND LOWER(component_name) LIKE '%cap%' AND stock_item_id = v_alloc.stock_item_id
      ) THEN
        UPDATE public.inward_batches
        SET cap_item_id = NULL
        WHERE order_id = v_order.id AND cap_item_id = v_alloc.stock_item_id;
      END IF;
    ELSIF LOWER(v_alloc.component_name) LIKE '%atomizer%' OR LOWER(v_alloc.component_name) LIKE '%pump%' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.material_allocations
        WHERE order_id = v_order.id AND status = 'received'
          AND (LOWER(component_name) LIKE '%atomizer%' OR LOWER(component_name) LIKE '%pump%')
          AND stock_item_id = v_alloc.stock_item_id
      ) THEN
        UPDATE public.inward_batches
        SET atomizer_item_id = NULL
        WHERE order_id = v_order.id AND atomizer_item_id = v_alloc.stock_item_id;
      END IF;
    ELSIF LOWER(v_alloc.component_name) LIKE '%box%' OR LOWER(v_alloc.component_name) LIKE '%packaging%' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.material_allocations
        WHERE order_id = v_order.id AND status = 'received'
          AND (LOWER(component_name) LIKE '%box%' OR LOWER(component_name) LIKE '%packaging%')
          AND stock_item_id = v_alloc.stock_item_id
      ) THEN
        UPDATE public.inward_batches
        SET box_item_id = NULL
        WHERE order_id = v_order.id AND box_item_id = v_alloc.stock_item_id;
      END IF;
    END IF;
  END IF;

  -- 8. Symmetric Lifecycle Reset
  IF v_order.status = 'in_progress' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.inward_batches ib
      JOIN public.stage_movements sm ON sm.batch_id = ib.id
      WHERE ib.order_id = v_order.id
    ) INTO v_has_active_batches;

    SELECT EXISTS (
      SELECT 1 FROM public.material_allocations
      WHERE order_id = v_order.id AND status = 'pending'
    ) INTO v_has_pending_allocs;

    IF NOT v_has_active_batches AND v_has_pending_allocs THEN
      UPDATE public.production_orders
      SET status = 'planning'
      WHERE id = v_order.id;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'allocation_id', v_alloc.id,
    'status', 'pending',
    'order_status', CASE WHEN NOT v_has_active_batches AND v_has_pending_allocs AND v_order.status = 'in_progress' THEN 'planning' ELSE v_order.status END
  );
END;
$$;

-- 3. Upgrade batch_receive_material_allocations_rpc (drop old 2-arg signature to avoid overload ambiguity)
DROP FUNCTION IF EXISTS public.batch_receive_material_allocations_rpc(uuid[], text);

CREATE OR REPLACE FUNCTION public.batch_receive_material_allocations_rpc(
  p_allocation_ids uuid[],
  p_location text DEFAULT NULL,
  p_sku_mappings jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_alloc_id uuid;
  v_alloc public.material_allocations;
  v_order public.production_orders;
  v_mapped_sku uuid;
  v_result jsonb;
  v_success_count integer := 0;
  v_batch_numbers text[] := '{}';
  v_results jsonb[] := '{}';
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
    RAISE EXCEPTION 'Permission denied: active admin or vendor_manager role required to bulk receive allocations'
      USING ERRCODE = '42501';
  END IF;

  IF p_allocation_ids IS NULL OR array_length(p_allocation_ids, 1) = 0 THEN
    RETURN jsonb_build_object(
      'success', true,
      'received_count', 0,
      'batch_numbers', '[]'::jsonb,
      'allocations', '[]'::jsonb
    );
  END IF;

  FOREACH v_alloc_id IN ARRAY p_allocation_ids LOOP
    BEGIN
      v_mapped_sku := NULLIF(COALESCE(p_sku_mappings, '{}'::jsonb)->>v_alloc_id::text, '')::uuid;
      v_result := public.receive_material_allocation_rpc(
        p_allocation_id := v_alloc_id,
        p_stock_item_id := v_mapped_sku,
        p_location := p_location
      );
      v_success_count := v_success_count + 1;
      v_results := array_append(v_results, v_result);
      IF v_result->>'batch_no' IS NOT NULL THEN
        v_batch_numbers := array_append(v_batch_numbers, v_result->>'batch_no');
      END IF;
    EXCEPTION WHEN OTHERS THEN
      SELECT * INTO v_alloc FROM public.material_allocations WHERE id = v_alloc_id;
      SELECT * INTO v_order FROM public.production_orders WHERE id = v_alloc.order_id;
      RAISE EXCEPTION 'Failed processing "%" for Order %: %',
        COALESCE(v_alloc.component_name, 'Component'),
        COALESCE(v_order.order_no, 'N/A'),
        SQLERRM;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'received_count', v_success_count,
    'batch_numbers', to_jsonb(v_batch_numbers),
    'allocations', to_jsonb(v_results)
  );
END;
$$;

-- 4. Harden batch_revert_material_allocations_rpc with explicit top-level RBAC
CREATE OR REPLACE FUNCTION public.batch_revert_material_allocations_rpc(
  p_allocation_ids uuid[]
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_alloc_id uuid;
  v_alloc public.material_allocations;
  v_order public.production_orders;
  v_revert_count integer := 0;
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

  IF v_is_direct_client_call
     AND COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false) = false THEN
    RAISE EXCEPTION 'Permission denied: admin or stock_manager role required to bulk revert allocations'
      USING ERRCODE = '42501';
  END IF;

  IF p_allocation_ids IS NULL OR array_length(p_allocation_ids, 1) = 0 THEN
    RETURN jsonb_build_object(
      'success', true,
      'reverted_count', 0
    );
  END IF;

  FOREACH v_alloc_id IN ARRAY p_allocation_ids LOOP
    BEGIN
      PERFORM public.revert_material_allocation_rpc(p_allocation_id := v_alloc_id);
      v_revert_count := v_revert_count + 1;
    EXCEPTION WHEN OTHERS THEN
      SELECT * INTO v_alloc FROM public.material_allocations WHERE id = v_alloc_id;
      SELECT * INTO v_order FROM public.production_orders WHERE id = v_alloc.order_id;
      RAISE EXCEPTION 'Failed reverting "%" for Order %: %',
        COALESCE(v_alloc.component_name, 'Component'),
        COALESCE(v_order.order_no, 'N/A'),
        SQLERRM;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'reverted_count', v_revert_count
  );
END;
$$;

-- 5. Add reopen_production_order_rpc
CREATE OR REPLACE FUNCTION public.reopen_production_order_rpc(
  p_order_id uuid
) RETURNS public.production_orders LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_order public.production_orders;
  v_should_be_in_progress boolean := false;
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
    RAISE EXCEPTION 'Permission denied: active admin or vendor_manager role required to reopen production orders'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_order FROM public.production_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production order % not found', p_order_id;
  END IF;

  IF v_order.status IN ('planning', 'in_progress') THEN
    RETURN v_order;
  END IF;

  v_should_be_in_progress := (
    (
      EXISTS (SELECT 1 FROM public.material_allocations WHERE order_id = p_order_id)
      AND NOT EXISTS (
        SELECT 1 FROM public.material_allocations
        WHERE order_id = p_order_id AND status = 'pending'
      )
    )
    OR EXISTS (
      SELECT 1 FROM public.inward_batches ib
      JOIN public.stage_movements sm ON sm.batch_id = ib.id
      WHERE ib.order_id = p_order_id
    )
  );

  UPDATE public.production_orders
  SET
    status = CASE WHEN v_should_be_in_progress THEN 'in_progress' ELSE 'planning' END,
    completed_at = NULL
  WHERE id = p_order_id
  RETURNING * INTO v_order;

  RETURN v_order;
END;
$$;

-- Explicit RPC execution privileges (authenticated only)
REVOKE ALL ON FUNCTION public.receive_material_allocation_rpc(uuid, uuid, integer, uuid, text, date, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_material_allocation_rpc(uuid, uuid, integer, uuid, text, date, text, uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.revert_material_allocation_rpc(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revert_material_allocation_rpc(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.batch_receive_material_allocations_rpc(uuid[], text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.batch_receive_material_allocations_rpc(uuid[], text, jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.batch_revert_material_allocations_rpc(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.batch_revert_material_allocations_rpc(uuid[]) TO authenticated;

REVOKE ALL ON FUNCTION public.reopen_production_order_rpc(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reopen_production_order_rpc(uuid) TO authenticated;
