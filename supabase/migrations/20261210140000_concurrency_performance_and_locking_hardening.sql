-- ============================================================
-- Migration: 20261210140000_concurrency_performance_and_locking_hardening.sql
-- Purpose:
--   1. Add optimistic concurrency timestamp (`updated_at`) to `material_allocations`
--      maintained directly inside `guard_material_allocations_update()` (avoiding
--      alphabetical BEFORE UPDATE trigger conflicts) and expose `updated_at` in
--      allocation receive/revert RPC responses with sorted bulk ID locking.
--   2. Harden multi-batch & split stage movement RPCs + add atomic
--      `execute_multi_batch_dispatch` RPC with explicit auth/RBAC checks,
--      deterministic `ORDER BY id FOR UPDATE` locking on `inward_batches` and
--      `items`, and transactional component stock enforcement.
--   3. Add composite indexes for hot order/BOM/batch lookup paths.
--   4. Wrap per-row auth/role helper calls in `(SELECT ...)` across active RLS
--      policies so PostgreSQL evaluates them via InitPlan once per statement.
-- ============================================================

-- ============================================================
-- 1. Optimistic Concurrency & Locking for Material Allocations
-- ============================================================

ALTER TABLE public.material_allocations
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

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
    AND NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at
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

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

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
  v_locked_batch public.inward_batches;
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
  v_caller_role text;
  v_updated_at timestamptz;
BEGIN
  v_is_direct_client_call := (
    pg_trigger_depth() = 0
    AND (
      auth.uid() IS NOT NULL
      OR COALESCE(auth.role(), '') IN ('authenticated', 'anon')
      OR session_user NOT IN ('postgres', 'supabase_admin')
    )
  );

  -- 1. Pessimistic Row Lock on Allocation
  SELECT * INTO v_alloc FROM public.material_allocations WHERE id = p_allocation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Material allocation record % not found', p_allocation_id;
  END IF;

  -- Enforce RBAC aligned with OD-01
  IF v_is_direct_client_call THEN
    v_caller_role := public.get_my_user_role();
    IF v_alloc.source = 'stock' THEN
      IF NOT public.can_allocate_bom_stock() THEN
        RAISE EXCEPTION 'Permission denied: admin, vendor_manager, or stock_manager role required to allocate stock BOM'
          USING ERRCODE = '42501';
      END IF;
    ELSE
      IF NOT public.is_follow_up_editor() THEN
        RAISE EXCEPTION 'Permission denied: active admin or vendor_manager role required to receive vendor allocations'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  -- 2. Lock Parent Order early so order status transitions serialize cleanly
  SELECT * INTO v_order FROM public.production_orders WHERE id = v_alloc.order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Associated production order % not found', v_alloc.order_id;
  END IF;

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
      'updated_at', v_alloc.updated_at,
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
  IF LOWER(v_alloc.component_name) ~* '(printing|coating|stamping|metalliz|emboss|coloring|frosting|lacquer|etching)' THEN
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
         OR v_alloc.component_name LIKE '%bottle%' THEN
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

  SELECT id INTO v_internal_supplier_id FROM public.suppliers WHERE name ILIKE '%Internal%' OR name ILIKE '%In-House%' LIMIT 1;
  IF v_internal_supplier_id IS NULL THEN
    SELECT id INTO v_internal_supplier_id FROM public.suppliers ORDER BY created_at ASC LIMIT 1;
  END IF;

  SELECT stock_item_id INTO v_cap_id FROM public.material_allocations
  WHERE order_id = v_order.id AND LOWER(component_name) LIKE '%cap%' AND stock_item_id IS NOT NULL LIMIT 1;

  SELECT stock_item_id INTO v_atomizer_id FROM public.material_allocations
  WHERE order_id = v_order.id AND (LOWER(component_name) LIKE '%atomizer%' OR LOWER(component_name) LIKE '%pump%') AND stock_item_id IS NOT NULL LIMIT 1;

  SELECT stock_item_id INTO v_box_id FROM public.material_allocations
  WHERE order_id = v_order.id AND (LOWER(component_name) LIKE '%box%' OR LOWER(component_name) LIKE '%packaging%') AND stock_item_id IS NOT NULL LIMIT 1;

  -- 6. Route Execution Based on Sourcing Mode (vendor vs stock)
  IF v_alloc.source = 'stock' THEN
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
        LIMIT 1
        FOR UPDATE SKIP LOCKED;
      END IF;

      IF v_inward_batch_id IS NOT NULL THEN
        SELECT * INTO v_locked_batch
        FROM public.inward_batches
        WHERE id = v_inward_batch_id
        FOR UPDATE;

        IF NOT FOUND THEN
          RAISE EXCEPTION 'Selected warehouse bottle batch % does not exist.', v_inward_batch_id;
        END IF;

        IF v_locked_batch.order_id IS NOT NULL AND v_locked_batch.order_id <> v_order.id THEN
          RAISE EXCEPTION 'Batch "%" is already assigned to another production order. Please choose an unassigned batch or perform an inter-batch stock allocation.',
            v_locked_batch.batch_no;
        END IF;

        IF v_locked_batch.item_id <> v_target_item_id THEN
          RAISE EXCEPTION 'Selected batch "%" belongs to a different SKU than the selected Glass Bottle SKU.',
            v_locked_batch.batch_no;
        END IF;

        IF v_locked_batch.qty_received > v_effective_qty THEN
          v_stock_warning := format(
            'Batch %s holds %s units while this allocation requests %s units. Full batch is linked to %s; split in Items & Stock if only partial stock is needed.',
            v_locked_batch.batch_no, v_locked_batch.qty_received, v_effective_qty, v_order.order_no
          );
        ELSIF v_locked_batch.qty_received < v_effective_qty THEN
          v_stock_warning := format(
            'Batch %s only has %s units (allocation requests %s units). Duplicate the Bottles line or allocate more stock in Items & Stock.',
            v_locked_batch.batch_no, v_locked_batch.qty_received, v_effective_qty
          );
        END IF;

        UPDATE public.inward_batches
        SET
          order_id = v_order.id,
          allocation_id = COALESCE(allocation_id, v_alloc.id),
          cap_item_id = COALESCE(cap_item_id, v_cap_id),
          atomizer_item_id = COALESCE(atomizer_item_id, v_atomizer_id),
          box_item_id = COALESCE(box_item_id, v_box_id)
        WHERE id = v_locked_batch.id;

        v_generated_batch_no := v_locked_batch.batch_no;
      ELSE
        RAISE EXCEPTION 'STOCK_BATCH_REQUIRED: No unassigned warehouse bottle batch found for this SKU/brand. Receive from Vendor or allocate from an existing batch in Items & Stock.';
      END IF;

    ELSIF NOT v_is_service AND v_target_item_id IS NOT NULL THEN
      SELECT COALESCE(available_stock, 0) INTO v_stock_avail
      FROM public.v_component_stock
      WHERE item_id = v_target_item_id;

      v_stock_avail := COALESCE(v_stock_avail, 0);

      IF v_stock_avail < v_effective_qty THEN
        v_stock_warning := format('Low stock warning: %s units available, verified %s units for %s (consumed on floor move).',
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

  -- 7. Guarded Forward Auto-Sync
  IF NOT v_is_service AND v_target_item_id IS NOT NULL AND NOT v_is_bottle THEN
    IF LOWER(v_alloc.component_name) LIKE '%cap%' THEN
      UPDATE public.inward_batches
      SET cap_item_id = v_target_item_id, cap_qty = 0
      WHERE order_id = v_order.id AND cap_item_id IS NULL;
    ELSIF LOWER(v_alloc.component_name) LIKE '%atomizer%' OR LOWER(v_alloc.component_name) LIKE '%pump%' THEN
      UPDATE public.inward_batches
      SET atomizer_item_id = v_target_item_id, atomizer_qty = 0
      WHERE order_id = v_order.id AND atomizer_item_id IS NULL;
    ELSIF LOWER(v_alloc.component_name) LIKE '%box%' OR LOWER(v_alloc.component_name) LIKE '%packaging%' THEN
      UPDATE public.inward_batches
      SET box_item_id = v_target_item_id, box_qty = 0
      WHERE order_id = v_order.id AND box_item_id IS NULL;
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
  WHERE id = v_alloc.id
  RETURNING updated_at INTO v_updated_at;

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
    'updated_at', v_updated_at,
    'order_status', CASE WHEN v_all_received AND v_order.status = 'planning' THEN 'in_progress' ELSE v_order.status END
  );
END;
$$;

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
  v_updated_at timestamptz;
BEGIN
  v_is_direct_client_call := (
    pg_trigger_depth() = 0
    AND (
      auth.uid() IS NOT NULL
      OR COALESCE(auth.role(), '') IN ('authenticated', 'anon')
      OR session_user NOT IN ('postgres', 'supabase_admin')
    )
  );

  IF v_is_direct_client_call AND NOT public.can_revert_bom_allocation() THEN
    RAISE EXCEPTION 'Permission denied: admin, stock_manager, or vendor_manager role required to revert received allocation'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_alloc FROM public.material_allocations WHERE id = p_allocation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Allocation record % not found', p_allocation_id;
  END IF;

  SELECT * INTO v_order FROM public.production_orders WHERE id = v_alloc.order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Associated production order % not found', v_alloc.order_id;
  END IF;

  IF v_alloc.status = 'pending' THEN
    RETURN jsonb_build_object(
      'success', true,
      'allocation_id', v_alloc.id,
      'status', 'pending',
      'updated_at', v_alloc.updated_at,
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

  IF v_batch_id_ref IS NOT NULL THEN
    SELECT batch_no INTO v_batch_no FROM public.inward_batches WHERE id = v_batch_id_ref FOR UPDATE;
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

  PERFORM set_config('app.reverting_allocation', 'true', true);

  UPDATE public.material_allocations
  SET
    status = 'pending',
    received_at = NULL,
    qty_received = NULL,
    inward_batch_id = NULL,
    receipt_id = NULL
  WHERE id = v_alloc.id
  RETURNING updated_at INTO v_updated_at;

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
    'updated_at', v_updated_at,
    'order_status', CASE WHEN NOT v_has_active_batches AND v_has_pending_allocs AND v_order.status = 'in_progress' THEN 'planning' ELSE v_order.status END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.batch_receive_material_allocations_rpc(
  p_allocation_ids uuid[],
  p_location text DEFAULT NULL,
  p_sku_mappings jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_alloc_id uuid;
  v_sorted_ids uuid[];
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

  IF p_allocation_ids IS NULL OR array_length(p_allocation_ids, 1) IS NULL OR array_length(p_allocation_ids, 1) = 0 THEN
    RETURN jsonb_build_object(
      'success', true,
      'received_count', 0,
      'batch_numbers', '[]'::jsonb,
      'allocations', '[]'::jsonb
    );
  END IF;

  -- Sort IDs deterministically so overlapping concurrent bulk receives cannot deadlock
  SELECT array_agg(x ORDER BY x)
  INTO v_sorted_ids
  FROM (SELECT DISTINCT unnest(p_allocation_ids) AS x) s;

  FOREACH v_alloc_id IN ARRAY v_sorted_ids LOOP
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

CREATE OR REPLACE FUNCTION public.batch_revert_material_allocations_rpc(
  p_allocation_ids uuid[]
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_alloc_id uuid;
  v_sorted_ids uuid[];
  v_alloc public.material_allocations;
  v_order public.production_orders;
  v_result jsonb;
  v_results jsonb[] := '{}';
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

  IF v_is_direct_client_call AND NOT public.can_revert_bom_allocation() THEN
    RAISE EXCEPTION 'Permission denied: admin, stock_manager, or vendor_manager role required to bulk revert allocations'
      USING ERRCODE = '42501';
  END IF;

  IF p_allocation_ids IS NULL OR array_length(p_allocation_ids, 1) IS NULL OR array_length(p_allocation_ids, 1) = 0 THEN
    RETURN jsonb_build_object(
      'success', true,
      'reverted_count', 0,
      'allocations', '[]'::jsonb
    );
  END IF;

  SELECT array_agg(x ORDER BY x)
  INTO v_sorted_ids
  FROM (SELECT DISTINCT unnest(p_allocation_ids) AS x) s;

  FOREACH v_alloc_id IN ARRAY v_sorted_ids LOOP
    BEGIN
      v_result := public.revert_material_allocation_rpc(p_allocation_id := v_alloc_id);
      v_revert_count := v_revert_count + 1;
      v_results := array_append(v_results, v_result);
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
    'reverted_count', v_revert_count,
    'allocations', to_jsonb(v_results)
  );
END;
$$;


-- ============================================================
-- 2. Stage Movement & Dispatch Atomicity + Deadlock Prevention
-- ============================================================

-- Shared helper: deterministically locks `items` in ascending `id` order
-- and enforces transactional `v_component_stock` availability per SKU.
CREATE OR REPLACE FUNCTION public._assert_component_stock_and_lock(
  p_demands jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_row record;
  v_item_name text;
  v_avail integer;
BEGIN
  IF p_demands IS NULL OR jsonb_typeof(p_demands) <> 'array' OR jsonb_array_length(p_demands) = 0 THEN
    RETURN;
  END IF;

  FOR v_row IN
    SELECT item_id, SUM(qty)::integer AS total_qty
    FROM (
      SELECT (elem->>'item_id')::uuid AS item_id, COALESCE((elem->>'qty')::integer, 0) AS qty
      FROM jsonb_array_elements(p_demands) AS elem
      WHERE NULLIF(elem->>'item_id', '') IS NOT NULL
    ) d
    WHERE qty > 0
    GROUP BY item_id
    ORDER BY item_id
  LOOP
    SELECT name INTO v_item_name
    FROM public.items
    WHERE id = v_row.item_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Referenced component SKU % was not found.', v_row.item_id;
    END IF;

    SELECT COALESCE(available_stock, 0) INTO v_avail
    FROM public.v_component_stock
    WHERE item_id = v_row.item_id;

    v_avail := COALESCE(v_avail, 0);

    IF v_avail < v_row.total_qty THEN
      RAISE EXCEPTION 'Insufficient component stock: "%" has % units available, but requires % units.',
        COALESCE(v_item_name, v_row.item_id::text), v_avail, v_row.total_qty;
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public._assert_component_stock_and_lock(jsonb) FROM PUBLIC, anon, authenticated;

-- Shared helper: validates direct caller stage movement RBAC & transition rules.
CREATE OR REPLACE FUNCTION public._assert_stage_movement_caller_rbac(
  p_from_stage_id uuid,
  p_to_stage_id uuid,
  p_scrap_stage_id uuid DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_is_direct_client_call boolean;
  v_role text;
  v_from_seq integer;
  v_to_seq integer;
  v_scrap_seq integer;
BEGIN
  v_is_direct_client_call := (
    pg_trigger_depth() = 0
    AND (
      auth.uid() IS NOT NULL
      OR COALESCE(auth.role(), '') IN ('authenticated', 'anon')
      OR session_user NOT IN ('postgres', 'supabase_admin')
    )
  );

  IF NOT v_is_direct_client_call THEN
    RETURN;
  END IF;

  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Permission denied: authentication required to record stage movements.'
      USING ERRCODE = '42501';
  END IF;

  v_role := public.get_my_user_role();
  IF COALESCE(v_role, '') NOT IN (
    'admin',
    'stock_manager',
    'coloring_operator',
    'printing_operator',
    'filling_operator',
    'packaging_operator'
  ) THEN
    RAISE EXCEPTION 'Permission denied: role "%" is not authorized to move factory stock.',
      COALESCE(v_role, 'unknown')
      USING ERRCODE = '42501';
  END IF;

  IF v_role IN ('admin', 'stock_manager') THEN
    RETURN;
  END IF;

  SELECT sequence_order INTO v_from_seq FROM public.stages WHERE id = p_from_stage_id;
  SELECT sequence_order INTO v_to_seq FROM public.stages WHERE id = p_to_stage_id;

  IF v_from_seq IS NULL OR v_to_seq IS NULL THEN
    RAISE EXCEPTION 'Invalid stage reference for movement.';
  END IF;

  IF NOT public.is_operator_transition_allowed(v_role, v_from_seq, v_to_seq) THEN
    RAISE EXCEPTION 'Access Denied: Operator role "%" is not authorized to transition batches from stage sequence % to %.',
      v_role, v_from_seq, v_to_seq
      USING ERRCODE = '42501';
  END IF;

  IF p_scrap_stage_id IS NOT NULL THEN
    SELECT sequence_order INTO v_scrap_seq FROM public.stages WHERE id = p_scrap_stage_id;
    IF v_scrap_seq IS NOT NULL AND NOT public.is_operator_transition_allowed(v_role, v_from_seq, v_scrap_seq) THEN
      RAISE EXCEPTION 'Access Denied: Operator role "%" is not authorized to record scrap from stage sequence %.',
        v_role, v_from_seq
        USING ERRCODE = '42501';
    END IF;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._assert_stage_movement_caller_rbac(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.execute_multi_batch_stage_movement(
  p_batch_splits jsonb,
  p_from_stage_id uuid,
  p_to_stage_id uuid,
  p_moved_on date DEFAULT current_date,
  p_variant_name text DEFAULT NULL,
  p_color text DEFAULT NULL,
  p_printing_design text DEFAULT NULL,
  p_cap_name text DEFAULT NULL,
  p_atomizer_name text DEFAULT NULL,
  p_box_name text DEFAULT NULL,
  p_cap_item_id uuid DEFAULT NULL,
  p_atomizer_item_id uuid DEFAULT NULL,
  p_box_item_id uuid DEFAULT NULL,
  p_remarks text DEFAULT NULL,
  p_done_by text DEFAULT NULL,
  p_scrap_splits jsonb DEFAULT NULL,
  p_scrap_reason text DEFAULT NULL,
  p_scrap_stage_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_split record;
  v_batch_id uuid;
  v_split_qty integer;
  v_first_item_id uuid := NULL;
  v_created_ids uuid[] := '{}';
  v_scrap_ids uuid[] := '{}';
  v_new_id uuid;
  v_total_moved integer := 0;
  v_total_scrapped integer := 0;
  v_effective_scrap_stage uuid := p_scrap_stage_id;
  v_scrap_remark text;
  v_demands jsonb := '[]'::jsonb;
  v_locked record;
  v_expected_batch_count integer := 0;
  v_locked_batch_count integer := 0;
BEGIN
  IF p_batch_splits IS NULL OR jsonb_array_length(p_batch_splits) = 0 THEN
    RAISE EXCEPTION 'Batch splits payload cannot be empty.';
  END IF;

  IF p_from_stage_id = p_to_stage_id THEN
    RAISE EXCEPTION 'Source stage and destination stage cannot be the same.';
  END IF;

  IF p_scrap_splits IS NOT NULL AND jsonb_array_length(p_scrap_splits) > 0 AND v_effective_scrap_stage IS NULL THEN
    SELECT id INTO v_effective_scrap_stage
    FROM public.stages
    WHERE name = 'Scrap / Defect' OR lower(name) LIKE '%scrap%'
    LIMIT 1;

    IF v_effective_scrap_stage IS NULL THEN
      RAISE EXCEPTION 'Scrap / Defect stage not found in stages catalog.';
    END IF;
  END IF;

  PERFORM public._assert_stage_movement_caller_rbac(p_from_stage_id, p_to_stage_id, v_effective_scrap_stage);

  FOR v_split IN SELECT * FROM jsonb_to_recordset(p_batch_splits) AS x(batch_id uuid, qty integer)
  LOOP
    IF v_split.qty IS NULL OR v_split.qty <= 0 THEN
      RAISE EXCEPTION 'Split quantity must be greater than zero. Received: %', v_split.qty;
    END IF;
    v_total_moved := v_total_moved + v_split.qty;
  END LOOP;

  -- Deterministically lock all referenced inward_batches in ascending ID order
  WITH all_batch_ids AS (
    SELECT x.batch_id
    FROM jsonb_to_recordset(p_batch_splits) AS x(batch_id uuid, qty integer)
    UNION
    SELECT s.batch_id
    FROM jsonb_to_recordset(COALESCE(p_scrap_splits, '[]'::jsonb)) AS s(batch_id uuid, qty integer)
    WHERE COALESCE(s.qty, 0) > 0
  )
  SELECT COUNT(*) INTO v_expected_batch_count FROM all_batch_ids;

  FOR v_locked IN
    SELECT ib.id, ib.item_id
    FROM public.inward_batches ib
    WHERE ib.id IN (
      SELECT x.batch_id
      FROM jsonb_to_recordset(p_batch_splits) AS x(batch_id uuid, qty integer)
      UNION
      SELECT s.batch_id
      FROM jsonb_to_recordset(COALESCE(p_scrap_splits, '[]'::jsonb)) AS s(batch_id uuid, qty integer)
      WHERE COALESCE(s.qty, 0) > 0
    )
    ORDER BY ib.id
    FOR UPDATE
  LOOP
    v_locked_batch_count := v_locked_batch_count + 1;
    IF v_first_item_id IS NULL THEN
      v_first_item_id := v_locked.item_id;
    ELSIF v_first_item_id <> v_locked.item_id THEN
      RAISE EXCEPTION 'All batches in a multi-batch movement must belong to the same item.';
    END IF;
  END LOOP;

  IF v_locked_batch_count <> v_expected_batch_count THEN
    RAISE EXCEPTION 'One or more target batches do not exist (locked % of % expected).',
      v_locked_batch_count, v_expected_batch_count;
  END IF;

  -- Deterministically lock component SKU rows & enforce stock before inserts
  IF p_cap_item_id IS NOT NULL THEN
    v_demands := v_demands || jsonb_build_array(jsonb_build_object('item_id', p_cap_item_id, 'qty', v_total_moved));
  END IF;
  IF p_atomizer_item_id IS NOT NULL THEN
    v_demands := v_demands || jsonb_build_array(jsonb_build_object('item_id', p_atomizer_item_id, 'qty', v_total_moved));
  END IF;
  IF p_box_item_id IS NOT NULL THEN
    v_demands := v_demands || jsonb_build_array(jsonb_build_object('item_id', p_box_item_id, 'qty', v_total_moved));
  END IF;
  PERFORM public._assert_component_stock_and_lock(v_demands);

  FOR v_split IN SELECT * FROM jsonb_to_recordset(p_batch_splits) AS x(batch_id uuid, qty integer)
  LOOP
    v_batch_id := v_split.batch_id;
    v_split_qty := v_split.qty;

    INSERT INTO public.stage_movements (
      batch_id, from_stage_id, to_stage_id, qty_moved, moved_on,
      variant_name, color, printing_design, cap_name, atomizer_name,
      box_name, cap_item_id, atomizer_item_id, box_item_id,
      cap_qty_used, atomizer_qty_used, box_qty_used, remarks, done_by
    ) VALUES (
      v_batch_id, p_from_stage_id, p_to_stage_id, v_split_qty, COALESCE(p_moved_on, current_date),
      p_variant_name, p_color, p_printing_design, p_cap_name, p_atomizer_name,
      p_box_name, p_cap_item_id, p_atomizer_item_id, p_box_item_id,
      CASE WHEN p_cap_item_id IS NOT NULL THEN v_split_qty ELSE NULL END,
      CASE WHEN p_atomizer_item_id IS NOT NULL THEN v_split_qty ELSE NULL END,
      CASE WHEN p_box_item_id IS NOT NULL THEN v_split_qty ELSE NULL END,
      p_remarks, p_done_by
    )
    RETURNING id INTO v_new_id;

    v_created_ids := array_append(v_created_ids, v_new_id);
  END LOOP;

  IF p_scrap_splits IS NOT NULL AND jsonb_array_length(p_scrap_splits) > 0 THEN
    v_scrap_remark := TRIM(CONCAT('[SCRAP: ', COALESCE(p_scrap_reason, 'Loss on transfer'), '] ', COALESCE(p_remarks, '')));

    FOR v_split IN SELECT * FROM jsonb_to_recordset(p_scrap_splits) AS x(batch_id uuid, qty integer)
    LOOP
      v_batch_id := v_split.batch_id;
      v_split_qty := COALESCE(v_split.qty, 0);

      IF v_split_qty > 0 THEN
        INSERT INTO public.stage_movements (
          batch_id, from_stage_id, to_stage_id, qty_moved, moved_on,
          variant_name, color, printing_design, cap_name, atomizer_name,
          box_name, remarks, done_by
        ) VALUES (
          v_batch_id, p_from_stage_id, v_effective_scrap_stage, v_split_qty, COALESCE(p_moved_on, current_date),
          p_variant_name, p_color, p_printing_design, p_cap_name, p_atomizer_name,
          p_box_name, v_scrap_remark, p_done_by
        )
        RETURNING id INTO v_new_id;

        v_scrap_ids := array_append(v_scrap_ids, v_new_id);
        v_total_scrapped := v_total_scrapped + v_split_qty;
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'total_moved', v_total_moved,
    'total_scrapped', v_total_scrapped,
    'movement_ids', to_jsonb(v_created_ids),
    'scrap_ids', to_jsonb(v_scrap_ids)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.execute_multi_batch_stage_movement FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.execute_multi_batch_stage_movement TO authenticated;

CREATE OR REPLACE FUNCTION public.record_split_movement_and_scrap(
  p_batch_id uuid,
  p_from_stage_id uuid,
  p_to_stage_id uuid,
  p_qty_forward integer,
  p_qty_scrapped integer DEFAULT 0,
  p_scrap_reason text DEFAULT 'Defect / Damage on transfer',
  p_scrap_stage_id uuid DEFAULT NULL,
  p_variant_name text DEFAULT NULL,
  p_cap_name text DEFAULT NULL,
  p_atomizer_name text DEFAULT NULL,
  p_box_name text DEFAULT NULL,
  p_color text DEFAULT NULL,
  p_printing_design text DEFAULT NULL,
  p_cap_item_id uuid DEFAULT NULL,
  p_atomizer_item_id uuid DEFAULT NULL,
  p_box_item_id uuid DEFAULT NULL,
  p_cap_qty_used integer DEFAULT NULL,
  p_atomizer_qty_used integer DEFAULT NULL,
  p_box_qty_used integer DEFAULT NULL,
  p_remarks text DEFAULT NULL,
  p_done_by text DEFAULT NULL,
  p_moved_on date DEFAULT current_date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_forward_id uuid;
  v_scrap_id uuid := NULL;
  v_effective_scrap_stage uuid := p_scrap_stage_id;
  v_scrap_remark text;
  v_demands jsonb := '[]'::jsonb;
  v_batch_exists uuid;
BEGIN
  IF COALESCE(p_qty_scrapped, 0) > 0 AND v_effective_scrap_stage IS NULL THEN
    SELECT id INTO v_effective_scrap_stage
    FROM public.stages
    WHERE name = 'Scrap / Defect' OR lower(name) LIKE '%scrap%'
    LIMIT 1;

    IF v_effective_scrap_stage IS NULL THEN
      RAISE EXCEPTION 'Scrap / Defect stage not found in stages catalog.';
    END IF;
  END IF;

  PERFORM public._assert_stage_movement_caller_rbac(p_from_stage_id, p_to_stage_id, v_effective_scrap_stage);

  SELECT id INTO v_batch_exists FROM public.inward_batches WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Batch with ID % not found.', p_batch_id;
  END IF;

  IF COALESCE(p_qty_forward, 0) > 0 THEN
    IF p_cap_item_id IS NOT NULL THEN
      v_demands := v_demands || jsonb_build_array(jsonb_build_object('item_id', p_cap_item_id, 'qty', COALESCE(p_cap_qty_used, p_qty_forward)));
    END IF;
    IF p_atomizer_item_id IS NOT NULL THEN
      v_demands := v_demands || jsonb_build_array(jsonb_build_object('item_id', p_atomizer_item_id, 'qty', COALESCE(p_atomizer_qty_used, p_qty_forward)));
    END IF;
    IF p_box_item_id IS NOT NULL THEN
      v_demands := v_demands || jsonb_build_array(jsonb_build_object('item_id', p_box_item_id, 'qty', COALESCE(p_box_qty_used, p_qty_forward)));
    END IF;
    PERFORM public._assert_component_stock_and_lock(v_demands);

    INSERT INTO public.stage_movements (
      batch_id, from_stage_id, to_stage_id, qty_moved, moved_on,
      variant_name, cap_name, atomizer_name, box_name, color, printing_design,
      cap_item_id, atomizer_item_id, box_item_id,
      cap_qty_used, atomizer_qty_used, box_qty_used, remarks, done_by
    ) VALUES (
      p_batch_id, p_from_stage_id, p_to_stage_id, p_qty_forward, COALESCE(p_moved_on, current_date),
      p_variant_name, p_cap_name, p_atomizer_name, p_box_name, p_color, p_printing_design,
      p_cap_item_id, p_atomizer_item_id, p_box_item_id,
      p_cap_qty_used, p_atomizer_qty_used, p_box_qty_used, p_remarks, p_done_by
    ) RETURNING id INTO v_forward_id;
  END IF;

  IF COALESCE(p_qty_scrapped, 0) > 0 THEN
    v_scrap_remark := TRIM(CONCAT('[SCRAP: ', COALESCE(p_scrap_reason, 'Loss on transfer'), '] ', COALESCE(p_remarks, '')));

    INSERT INTO public.stage_movements (
      batch_id, from_stage_id, to_stage_id, qty_moved, moved_on, remarks, done_by
    ) VALUES (
      p_batch_id, p_from_stage_id, v_effective_scrap_stage, p_qty_scrapped, COALESCE(p_moved_on, current_date),
      v_scrap_remark, p_done_by
    ) RETURNING id INTO v_scrap_id;
  END IF;

  RETURN jsonb_build_object(
    'forward_id', v_forward_id,
    'scrap_id', v_scrap_id,
    'qty_forward', p_qty_forward,
    'qty_scrapped', p_qty_scrapped
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_split_movement_and_scrap FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_split_movement_and_scrap TO authenticated;

CREATE OR REPLACE FUNCTION public.record_multi_variant_movements(
  p_batch_id uuid,
  p_from_stage_id uuid,
  p_to_stage_id uuid,
  p_variants jsonb,
  p_scrapped_qty integer DEFAULT 0,
  p_scrap_reason text DEFAULT 'Multi-variant split loss',
  p_scrap_stage_id uuid DEFAULT NULL,
  p_general_remarks text DEFAULT NULL,
  p_done_by text DEFAULT NULL,
  p_moved_on date DEFAULT current_date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_elem jsonb;
  v_qty integer;
  v_curr_id uuid;
  v_inserted_ids uuid[] := '{}';
  v_scrap_id uuid := NULL;
  v_effective_scrap_stage uuid := p_scrap_stage_id;
  v_scrap_remark text;
  v_combined_remarks text;
  v_batch_exists uuid;
  v_demands jsonb := '[]'::jsonb;
  v_cap_id uuid;
  v_atomizer_id uuid;
  v_box_id uuid;
BEGIN
  IF COALESCE(p_scrapped_qty, 0) > 0 AND v_effective_scrap_stage IS NULL THEN
    SELECT id INTO v_effective_scrap_stage
    FROM public.stages
    WHERE name = 'Scrap / Defect' OR lower(name) LIKE '%scrap%'
    LIMIT 1;

    IF v_effective_scrap_stage IS NULL THEN
      RAISE EXCEPTION 'Scrap / Defect stage not found in stages catalog.';
    END IF;
  END IF;

  PERFORM public._assert_stage_movement_caller_rbac(p_from_stage_id, p_to_stage_id, v_effective_scrap_stage);

  SELECT id INTO v_batch_exists FROM public.inward_batches WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Batch with ID % not found.', p_batch_id;
  END IF;

  -- Aggregate component demand across all variants before inserting
  FOR v_elem IN SELECT * FROM jsonb_array_elements(COALESCE(p_variants, '[]'::jsonb))
  LOOP
    v_qty := COALESCE((v_elem->>'qty')::integer, 0);
    IF v_qty > 0 THEN
      v_cap_id := (NULLIF(v_elem->>'cap_item_id', ''))::uuid;
      v_atomizer_id := (NULLIF(v_elem->>'atomizer_item_id', ''))::uuid;
      v_box_id := (NULLIF(v_elem->>'box_item_id', ''))::uuid;

      IF v_cap_id IS NOT NULL THEN
        v_demands := v_demands || jsonb_build_array(jsonb_build_object(
          'item_id', v_cap_id,
          'qty', COALESCE((NULLIF(v_elem->>'cap_qty_used', ''))::integer, v_qty)
        ));
      END IF;
      IF v_atomizer_id IS NOT NULL THEN
        v_demands := v_demands || jsonb_build_array(jsonb_build_object(
          'item_id', v_atomizer_id,
          'qty', COALESCE((NULLIF(v_elem->>'atomizer_qty_used', ''))::integer, v_qty)
        ));
      END IF;
      IF v_box_id IS NOT NULL THEN
        v_demands := v_demands || jsonb_build_array(jsonb_build_object(
          'item_id', v_box_id,
          'qty', COALESCE((NULLIF(v_elem->>'box_qty_used', ''))::integer, v_qty)
        ));
      END IF;
    END IF;
  END LOOP;

  PERFORM public._assert_component_stock_and_lock(v_demands);

  FOR v_elem IN SELECT * FROM jsonb_array_elements(COALESCE(p_variants, '[]'::jsonb))
  LOOP
    v_qty := COALESCE((v_elem->>'qty')::integer, 0);
    IF v_qty > 0 THEN
      v_combined_remarks := NULLIF(TRIM(CONCAT_WS(' • ', NULLIF(v_elem->>'remarks', ''), NULLIF(p_general_remarks, ''))), '');

      INSERT INTO public.stage_movements (
        batch_id, from_stage_id, to_stage_id, qty_moved, moved_on,
        variant_name, color, printing_design, cap_name, atomizer_name, box_name,
        cap_item_id, atomizer_item_id, box_item_id,
        cap_qty_used, atomizer_qty_used, box_qty_used,
        remarks, done_by
      ) VALUES (
        p_batch_id,
        p_from_stage_id,
        p_to_stage_id,
        v_qty,
        COALESCE(p_moved_on, current_date),
        NULLIF(v_elem->>'variant_name', ''),
        NULLIF(v_elem->>'color', ''),
        NULLIF(v_elem->>'printing_design', ''),
        NULLIF(v_elem->>'cap_name', ''),
        NULLIF(v_elem->>'atomizer_name', ''),
        NULLIF(v_elem->>'box_name', ''),
        (NULLIF(v_elem->>'cap_item_id', ''))::uuid,
        (NULLIF(v_elem->>'atomizer_item_id', ''))::uuid,
        (NULLIF(v_elem->>'box_item_id', ''))::uuid,
        CASE WHEN NULLIF(v_elem->>'cap_item_id', '') IS NOT NULL THEN COALESCE((NULLIF(v_elem->>'cap_qty_used', ''))::integer, v_qty) ELSE NULL END,
        CASE WHEN NULLIF(v_elem->>'atomizer_item_id', '') IS NOT NULL THEN COALESCE((NULLIF(v_elem->>'atomizer_qty_used', ''))::integer, v_qty) ELSE NULL END,
        CASE WHEN NULLIF(v_elem->>'box_item_id', '') IS NOT NULL THEN COALESCE((NULLIF(v_elem->>'box_qty_used', ''))::integer, v_qty) ELSE NULL END,
        v_combined_remarks,
        p_done_by
      ) RETURNING id INTO v_curr_id;

      v_inserted_ids := array_append(v_inserted_ids, v_curr_id);
    END IF;
  END LOOP;

  IF COALESCE(p_scrapped_qty, 0) > 0 THEN
    v_scrap_remark := TRIM(CONCAT('[SCRAP: ', COALESCE(p_scrap_reason, 'Multi-variant split loss'), '] ', COALESCE(p_general_remarks, '')));

    INSERT INTO public.stage_movements (
      batch_id, from_stage_id, to_stage_id, qty_moved, moved_on, remarks, done_by
    ) VALUES (
      p_batch_id,
      p_from_stage_id,
      v_effective_scrap_stage,
      p_scrapped_qty,
      COALESCE(p_moved_on, current_date),
      v_scrap_remark,
      p_done_by
    ) RETURNING id INTO v_scrap_id;
  END IF;

  RETURN jsonb_build_object(
    'movement_ids', to_jsonb(v_inserted_ids),
    'scrap_id', v_scrap_id,
    'variant_count', COALESCE(array_length(v_inserted_ids, 1), 0),
    'scrapped_qty', p_scrapped_qty
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_multi_variant_movements FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_multi_variant_movements TO authenticated;

CREATE OR REPLACE FUNCTION public.execute_multi_batch_dispatch(
  p_batch_splits jsonb,
  p_customer_name text,
  p_invoice_no text,
  p_dispatched_on date DEFAULT current_date,
  p_variant_name text DEFAULT NULL,
  p_color text DEFAULT NULL,
  p_printing_design text DEFAULT NULL,
  p_cap_name text DEFAULT NULL,
  p_atomizer_name text DEFAULT NULL,
  p_box_name text DEFAULT NULL,
  p_box_item_id uuid DEFAULT NULL,
  p_product_specs text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_is_direct_client_call boolean;
  v_role text;
  v_split record;
  v_locked record;
  v_expected_batch_count integer := 0;
  v_locked_batch_count integer := 0;
  v_total_dispatched integer := 0;
  v_created_ids uuid[] := '{}';
  v_new_id uuid;
BEGIN
  v_is_direct_client_call := (
    pg_trigger_depth() = 0
    AND (
      auth.uid() IS NOT NULL
      OR COALESCE(auth.role(), '') IN ('authenticated', 'anon')
      OR session_user NOT IN ('postgres', 'supabase_admin')
    )
  );

  IF v_is_direct_client_call THEN
    IF auth.uid() IS NULL THEN
      RAISE EXCEPTION 'Permission denied: authentication required to record dispatches.'
        USING ERRCODE = '42501';
    END IF;
    v_role := public.get_my_user_role();
    IF COALESCE(v_role, '') NOT IN ('admin', 'dispatch_manager') THEN
      RAISE EXCEPTION 'Permission denied: admin or dispatch_manager role required to record dispatches.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_batch_splits IS NULL OR jsonb_array_length(p_batch_splits) = 0 THEN
    RAISE EXCEPTION 'Dispatch splits payload cannot be empty.';
  END IF;

  IF NULLIF(TRIM(p_customer_name), '') IS NULL OR NULLIF(TRIM(p_invoice_no), '') IS NULL THEN
    RAISE EXCEPTION 'Customer name and invoice number are required for dispatch.';
  END IF;

  FOR v_split IN SELECT * FROM jsonb_to_recordset(p_batch_splits) AS x(batch_id uuid, qty integer)
  LOOP
    IF v_split.qty IS NULL OR v_split.qty <= 0 THEN
      RAISE EXCEPTION 'Dispatch quantity must be greater than zero. Received: %', v_split.qty;
    END IF;
    v_total_dispatched := v_total_dispatched + v_split.qty;
  END LOOP;

  SELECT COUNT(*) INTO v_expected_batch_count
  FROM (SELECT DISTINCT x.batch_id FROM jsonb_to_recordset(p_batch_splits) AS x(batch_id uuid, qty integer)) s;

  FOR v_locked IN
    SELECT id
    FROM public.inward_batches
    WHERE id IN (
      SELECT DISTINCT x.batch_id
      FROM jsonb_to_recordset(p_batch_splits) AS x(batch_id uuid, qty integer)
    )
    ORDER BY id
    FOR UPDATE
  LOOP
    v_locked_batch_count := v_locked_batch_count + 1;
  END LOOP;

  IF v_locked_batch_count <> v_expected_batch_count THEN
    RAISE EXCEPTION 'One or more dispatch batches do not exist (locked % of % expected).',
      v_locked_batch_count, v_expected_batch_count;
  END IF;

  IF p_box_item_id IS NOT NULL THEN
    PERFORM public._assert_component_stock_and_lock(
      jsonb_build_array(jsonb_build_object('item_id', p_box_item_id, 'qty', v_total_dispatched))
    );
  END IF;

  FOR v_split IN SELECT * FROM jsonb_to_recordset(p_batch_splits) AS x(batch_id uuid, qty integer)
  LOOP
    INSERT INTO public.dispatches (
      batch_id, customer_name, invoice_no, qty, dispatched_on,
      variant_name, color, printing_design, cap_name, atomizer_name,
      box_name, box_item_id, product_specs
    ) VALUES (
      v_split.batch_id,
      TRIM(p_customer_name),
      TRIM(p_invoice_no),
      v_split.qty,
      COALESCE(p_dispatched_on, current_date),
      NULLIF(TRIM(p_variant_name), ''),
      NULLIF(TRIM(p_color), ''),
      NULLIF(TRIM(p_printing_design), ''),
      NULLIF(TRIM(p_cap_name), ''),
      NULLIF(TRIM(p_atomizer_name), ''),
      NULLIF(TRIM(p_box_name), ''),
      p_box_item_id,
      NULLIF(TRIM(p_product_specs), '')
    )
    RETURNING id INTO v_new_id;

    v_created_ids := array_append(v_created_ids, v_new_id);
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'total_dispatched', v_total_dispatched,
    'dispatch_ids', to_jsonb(v_created_ids)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.execute_multi_batch_dispatch FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.execute_multi_batch_dispatch TO authenticated;


-- ============================================================
-- 3. Composite Indexes for Hot Order / BOM / Batch Paths
-- ============================================================

CREATE INDEX IF NOT EXISTS idx_production_orders_status_created
  ON public.production_orders (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_material_allocations_order_sort
  ON public.material_allocations (order_id, sort_order, created_at);

CREATE INDEX IF NOT EXISTS idx_material_allocations_source_status_received
  ON public.material_allocations (source, status, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_inward_batches_unassigned_lookup
  ON public.inward_batches (item_id, received_on)
  WHERE order_id IS NULL;


-- ============================================================
-- 4. RLS InitPlan Optimization (Wrap Per-Statement Helpers)
-- ============================================================

-- user_profiles
DROP POLICY IF EXISTS "admin_insert_user_profiles" ON public.user_profiles;
DROP POLICY IF EXISTS "admin_update_user_profiles" ON public.user_profiles;
DROP POLICY IF EXISTS "admin_delete_user_profiles" ON public.user_profiles;

CREATE POLICY "admin_insert_user_profiles" ON public.user_profiles
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.get_my_user_role()) = 'admin');

CREATE POLICY "admin_update_user_profiles" ON public.user_profiles
  FOR UPDATE TO authenticated
  USING ((SELECT public.get_my_user_role()) = 'admin')
  WITH CHECK ((SELECT public.get_my_user_role()) = 'admin');

CREATE POLICY "admin_delete_user_profiles" ON public.user_profiles
  FOR DELETE TO authenticated
  USING ((SELECT public.get_my_user_role()) = 'admin');

-- stages
DROP POLICY IF EXISTS "stages_admin_write" ON public.stages;
CREATE POLICY "stages_admin_write" ON public.stages
  FOR ALL TO authenticated
  USING ((SELECT public.get_my_user_role()) = 'admin')
  WITH CHECK ((SELECT public.get_my_user_role()) = 'admin');

-- follow_up_stages
DROP POLICY IF EXISTS "follow_up_stages_admin_insert" ON public.follow_up_stages;
DROP POLICY IF EXISTS "follow_up_stages_admin_update" ON public.follow_up_stages;
DROP POLICY IF EXISTS "follow_up_stages_admin_delete" ON public.follow_up_stages;

CREATE POLICY "follow_up_stages_admin_insert" ON public.follow_up_stages
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.get_my_user_role()) = 'admin');

CREATE POLICY "follow_up_stages_admin_update" ON public.follow_up_stages
  FOR UPDATE TO authenticated
  USING ((SELECT public.get_my_user_role()) = 'admin')
  WITH CHECK ((SELECT public.get_my_user_role()) = 'admin');

CREATE POLICY "follow_up_stages_admin_delete" ON public.follow_up_stages
  FOR DELETE TO authenticated
  USING ((SELECT public.get_my_user_role()) = 'admin');

-- order_follow_up_steps
DROP POLICY IF EXISTS "order_follow_up_steps_editor_update" ON public.order_follow_up_steps;
CREATE POLICY "order_follow_up_steps_editor_update" ON public.order_follow_up_steps
  FOR UPDATE TO authenticated
  USING (
    (SELECT public.is_follow_up_editor())
    AND EXISTS (
      SELECT 1 FROM public.production_orders po
      WHERE po.id = order_id AND po.status IN ('planning', 'in_progress')
    )
  )
  WITH CHECK (
    (SELECT public.is_follow_up_editor())
    AND EXISTS (
      SELECT 1 FROM public.production_orders po
      WHERE po.id = order_id AND po.status IN ('planning', 'in_progress')
    )
  );

-- production_orders
DROP POLICY IF EXISTS "production_orders_editor_insert" ON public.production_orders;
DROP POLICY IF EXISTS "production_orders_editor_update" ON public.production_orders;
DROP POLICY IF EXISTS "production_orders_editor_delete" ON public.production_orders;

CREATE POLICY "production_orders_editor_insert" ON public.production_orders
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_follow_up_editor()));

CREATE POLICY "production_orders_editor_update" ON public.production_orders
  FOR UPDATE TO authenticated
  USING ((SELECT public.is_follow_up_editor()))
  WITH CHECK ((SELECT public.is_follow_up_editor()));

CREATE POLICY "production_orders_editor_delete" ON public.production_orders
  FOR DELETE TO authenticated
  USING ((SELECT public.is_follow_up_editor()));

-- material_allocations
DROP POLICY IF EXISTS "material_allocations_editor_insert" ON public.material_allocations;
DROP POLICY IF EXISTS "material_allocations_editor_update" ON public.material_allocations;
DROP POLICY IF EXISTS "material_allocations_editor_delete" ON public.material_allocations;

CREATE POLICY "material_allocations_editor_insert" ON public.material_allocations
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT public.is_follow_up_editor())
    AND EXISTS (
      SELECT 1 FROM public.production_orders po
      WHERE po.id = order_id AND po.status IN ('planning', 'in_progress')
    )
  );

CREATE POLICY "material_allocations_editor_update" ON public.material_allocations
  FOR UPDATE TO authenticated
  USING (
    (SELECT public.is_follow_up_editor())
    AND EXISTS (
      SELECT 1 FROM public.production_orders po
      WHERE po.id = order_id AND po.status IN ('planning', 'in_progress')
    )
  )
  WITH CHECK (
    (SELECT public.is_follow_up_editor())
    AND EXISTS (
      SELECT 1 FROM public.production_orders po
      WHERE po.id = order_id AND po.status IN ('planning', 'in_progress')
    )
  );

CREATE POLICY "material_allocations_editor_delete" ON public.material_allocations
  FOR DELETE TO authenticated
  USING (
    (SELECT public.is_follow_up_editor())
    AND EXISTS (
      SELECT 1 FROM public.production_orders po
      WHERE po.id = order_id AND po.status IN ('planning', 'in_progress')
    )
  );

-- order_batch_details
DROP POLICY IF EXISTS "order_batch_details_editor_insert" ON public.order_batch_details;
DROP POLICY IF EXISTS "order_batch_details_editor_update" ON public.order_batch_details;
DROP POLICY IF EXISTS "order_batch_details_editor_delete" ON public.order_batch_details;

CREATE POLICY "order_batch_details_editor_insert" ON public.order_batch_details
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT public.is_follow_up_editor())
    AND EXISTS (
      SELECT 1 FROM public.production_orders po
      WHERE po.id = order_id AND po.status IN ('planning', 'in_progress')
    )
  );

CREATE POLICY "order_batch_details_editor_update" ON public.order_batch_details
  FOR UPDATE TO authenticated
  USING (
    (SELECT public.is_follow_up_editor())
    AND EXISTS (
      SELECT 1 FROM public.production_orders po
      WHERE po.id = order_id AND po.status IN ('planning', 'in_progress')
    )
  )
  WITH CHECK (
    (SELECT public.is_follow_up_editor())
    AND EXISTS (
      SELECT 1 FROM public.production_orders po
      WHERE po.id = order_id AND po.status IN ('planning', 'in_progress')
    )
  );

CREATE POLICY "order_batch_details_editor_delete" ON public.order_batch_details
  FOR DELETE TO authenticated
  USING (
    (SELECT public.is_follow_up_editor())
    AND EXISTS (
      SELECT 1 FROM public.production_orders po
      WHERE po.id = order_id AND po.status IN ('planning', 'in_progress')
    )
  );

-- bom_categories
DROP POLICY IF EXISTS "bom_categories_admin_write" ON public.bom_categories;
CREATE POLICY "bom_categories_admin_write" ON public.bom_categories
  FOR ALL TO authenticated
  USING ((SELECT public.get_my_user_role()) = 'admin')
  WITH CHECK ((SELECT public.get_my_user_role()) = 'admin');

-- clients
DROP POLICY IF EXISTS "clients_editor_insert" ON public.clients;
DROP POLICY IF EXISTS "clients_editor_update" ON public.clients;
DROP POLICY IF EXISTS "clients_admin_delete" ON public.clients;

CREATE POLICY "clients_editor_insert" ON public.clients
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_follow_up_editor()));

CREATE POLICY "clients_editor_update" ON public.clients
  FOR UPDATE TO authenticated
  USING ((SELECT public.is_follow_up_editor()))
  WITH CHECK ((SELECT public.is_follow_up_editor()));

CREATE POLICY "clients_admin_delete" ON public.clients
  FOR DELETE TO authenticated
  USING ((SELECT public.get_my_user_role()) = 'admin');

-- suppliers
DROP POLICY IF EXISTS "suppliers_editor_insert" ON public.suppliers;
DROP POLICY IF EXISTS "suppliers_editor_update" ON public.suppliers;
DROP POLICY IF EXISTS "suppliers_admin_delete" ON public.suppliers;

CREATE POLICY "suppliers_editor_insert" ON public.suppliers
  FOR INSERT TO authenticated
  WITH CHECK (COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'vendor_manager', 'inward_manager'), false));

CREATE POLICY "suppliers_editor_update" ON public.suppliers
  FOR UPDATE TO authenticated
  USING (COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'vendor_manager', 'inward_manager'), false))
  WITH CHECK (COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'vendor_manager', 'inward_manager'), false));

CREATE POLICY "suppliers_admin_delete" ON public.suppliers
  FOR DELETE TO authenticated
  USING ((SELECT public.get_my_user_role()) = 'admin');

-- items
DROP POLICY IF EXISTS "items_role_insert" ON public.items;
DROP POLICY IF EXISTS "items_manager_update" ON public.items;
DROP POLICY IF EXISTS "items_manager_delete" ON public.items;

CREATE POLICY "items_role_insert" ON public.items
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.can_insert_item_sku()));

CREATE POLICY "items_manager_update" ON public.items
  FOR UPDATE TO authenticated
  USING (COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'stock_manager'), false))
  WITH CHECK (COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'stock_manager'), false));

CREATE POLICY "items_manager_delete" ON public.items
  FOR DELETE TO authenticated
  USING (COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'stock_manager'), false));

-- inward_batches
DROP POLICY IF EXISTS "inward_batches_role_insert" ON public.inward_batches;
DROP POLICY IF EXISTS "inward_batches_role_update" ON public.inward_batches;
DROP POLICY IF EXISTS "inward_batches_role_delete" ON public.inward_batches;

CREATE POLICY "inward_batches_role_insert" ON public.inward_batches
  FOR INSERT TO authenticated
  WITH CHECK (COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'inward_manager'), false));

CREATE POLICY "inward_batches_role_update" ON public.inward_batches
  FOR UPDATE TO authenticated
  USING (COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'inward_manager', 'stock_manager'), false))
  WITH CHECK (COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'inward_manager', 'stock_manager'), false));

CREATE POLICY "inward_batches_role_delete" ON public.inward_batches
  FOR DELETE TO authenticated
  USING (COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'stock_manager'), false));

-- item_stock_receipts
DROP POLICY IF EXISTS "item_stock_receipts_role_insert" ON public.item_stock_receipts;
DROP POLICY IF EXISTS "item_stock_receipts_role_update" ON public.item_stock_receipts;
DROP POLICY IF EXISTS "item_stock_receipts_role_delete" ON public.item_stock_receipts;

CREATE POLICY "item_stock_receipts_role_insert" ON public.item_stock_receipts
  FOR INSERT TO authenticated
  WITH CHECK (COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'inward_manager'), false));

CREATE POLICY "item_stock_receipts_role_update" ON public.item_stock_receipts
  FOR UPDATE TO authenticated
  USING (COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'stock_manager'), false))
  WITH CHECK (COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'stock_manager'), false));

CREATE POLICY "item_stock_receipts_role_delete" ON public.item_stock_receipts
  FOR DELETE TO authenticated
  USING (COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'stock_manager'), false));

-- stage_movements
DROP POLICY IF EXISTS "stage_movements_role_insert" ON public.stage_movements;
DROP POLICY IF EXISTS "stage_movements_admin_update" ON public.stage_movements;
DROP POLICY IF EXISTS "stage_movements_admin_delete" ON public.stage_movements;

CREATE POLICY "stage_movements_role_insert" ON public.stage_movements
  FOR INSERT TO authenticated
  WITH CHECK (
    COALESCE(
      (SELECT public.get_my_user_role()) IN (
        'admin',
        'stock_manager',
        'coloring_operator',
        'printing_operator',
        'filling_operator',
        'packaging_operator'
      ),
      false
    )
  );

CREATE POLICY "stage_movements_admin_update" ON public.stage_movements
  FOR UPDATE TO authenticated
  USING ((SELECT public.get_my_user_role()) = 'admin')
  WITH CHECK ((SELECT public.get_my_user_role()) = 'admin');

CREATE POLICY "stage_movements_admin_delete" ON public.stage_movements
  FOR DELETE TO authenticated
  USING ((SELECT public.get_my_user_role()) = 'admin');

-- dispatches
DROP POLICY IF EXISTS "dispatches_role_insert" ON public.dispatches;
DROP POLICY IF EXISTS "dispatches_admin_update" ON public.dispatches;
DROP POLICY IF EXISTS "dispatches_admin_delete" ON public.dispatches;

CREATE POLICY "dispatches_role_insert" ON public.dispatches
  FOR INSERT TO authenticated
  WITH CHECK (COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'dispatch_manager'), false));

CREATE POLICY "dispatches_admin_update" ON public.dispatches
  FOR UPDATE TO authenticated
  USING ((SELECT public.get_my_user_role()) = 'admin')
  WITH CHECK ((SELECT public.get_my_user_role()) = 'admin');

CREATE POLICY "dispatches_admin_delete" ON public.dispatches
  FOR DELETE TO authenticated
  USING ((SELECT public.get_my_user_role()) = 'admin');

-- batch_allocations
DROP POLICY IF EXISTS "batch_allocations_role_insert" ON public.batch_allocations;
DROP POLICY IF EXISTS "batch_allocations_admin_update" ON public.batch_allocations;
DROP POLICY IF EXISTS "batch_allocations_admin_delete" ON public.batch_allocations;

CREATE POLICY "batch_allocations_role_insert" ON public.batch_allocations
  FOR INSERT TO authenticated
  WITH CHECK (COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'stock_manager'), false));

CREATE POLICY "batch_allocations_admin_update" ON public.batch_allocations
  FOR UPDATE TO authenticated
  USING ((SELECT public.get_my_user_role()) = 'admin')
  WITH CHECK ((SELECT public.get_my_user_role()) = 'admin');

CREATE POLICY "batch_allocations_admin_delete" ON public.batch_allocations
  FOR DELETE TO authenticated
  USING ((SELECT public.get_my_user_role()) = 'admin');

-- storage.objects batch-images
DROP POLICY IF EXISTS "batch_images_authenticated_insert" ON storage.objects;
DROP POLICY IF EXISTS "batch_images_authenticated_delete" ON storage.objects;

CREATE POLICY "batch_images_authenticated_insert"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'batch-images'
    AND COALESCE((SELECT public.get_my_user_role()) IN (
      'admin',
      'inward_manager',
      'stock_manager',
      'vendor_manager',
      'coloring_operator',
      'printing_operator',
      'filling_operator',
      'packaging_operator'
    ), false)
    AND COALESCE((metadata->>'size')::bigint, 0) <= 10485760
    AND lower(COALESCE((metadata->>'mimetype'), '')) LIKE 'image/%'
    AND lower(COALESCE((metadata->>'mimetype'), '')) <> 'image/svg+xml'
  );

CREATE POLICY "batch_images_authenticated_delete"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'batch-images'
    AND COALESCE((SELECT public.get_my_user_role()) IN ('admin', 'inward_manager', 'stock_manager'), false)
  );
