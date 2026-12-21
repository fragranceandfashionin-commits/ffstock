-- ============================================================
-- Migration: 20261221000000_ignore_na_allocations_in_receive_sync.sql
-- Purpose:
--   Ensure receive_material_allocation_rpc() does not auto-sync
--   cap_item_id / atomizer_item_id / box_item_id onto inward_batches
--   from allocations that have been marked status = 'not_applicable'.
-- ============================================================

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

  SELECT * INTO v_alloc FROM public.material_allocations WHERE id = p_allocation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Material allocation record % not found', p_allocation_id;
  END IF;

  IF v_is_direct_client_call THEN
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

  SELECT * INTO v_order FROM public.production_orders WHERE id = v_alloc.order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Associated production order % not found', v_alloc.order_id;
  END IF;

  IF v_alloc.status = 'not_applicable' THEN
    RAISE EXCEPTION 'Cannot receive "%" because it is marked Not Applicable. Restore it to pending first.',
      v_alloc.component_name
      USING ERRCODE = '42501';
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

  v_effective_qty := COALESCE(p_qty_received, NULLIF(v_alloc.qty, 0), NULLIF(v_order.total_qty, 0), 1);
  IF v_effective_qty <= 0 THEN
    v_effective_qty := 1;
  END IF;

  v_effective_location := COALESCE(NULLIF(TRIM(p_location), ''), NULLIF(TRIM(v_alloc.location), ''), 'Raw Stock Bay A');

  IF LOWER(v_alloc.component_name) ~* '(printing|coating|stamping|metalliz|emboss|coloring|frosting|lacquer|etching)' THEN
    v_is_service := true;
    v_is_bottle := false;
    v_target_item_id := NULL;
    v_inward_batch_id := NULL;
  END IF;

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

  SELECT id INTO v_internal_supplier_id FROM public.suppliers WHERE name ILIKE '%Internal%' OR name ILIKE '%In-House%' LIMIT 1;
  IF v_internal_supplier_id IS NULL THEN
    SELECT id INTO v_internal_supplier_id FROM public.suppliers ORDER BY created_at ASC LIMIT 1;
  END IF;

  SELECT stock_item_id INTO v_cap_id FROM public.material_allocations
  WHERE order_id = v_order.id AND status <> 'not_applicable' AND LOWER(component_name) LIKE '%cap%' AND stock_item_id IS NOT NULL LIMIT 1;

  SELECT stock_item_id INTO v_atomizer_id FROM public.material_allocations
  WHERE order_id = v_order.id AND status <> 'not_applicable' AND (LOWER(component_name) LIKE '%atomizer%' OR LOWER(component_name) LIKE '%pump%') AND stock_item_id IS NOT NULL LIMIT 1;

  SELECT stock_item_id INTO v_box_id FROM public.material_allocations
  WHERE order_id = v_order.id AND status <> 'not_applicable' AND (LOWER(component_name) LIKE '%box%' OR LOWER(component_name) LIKE '%packaging%') AND stock_item_id IS NOT NULL LIMIT 1;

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

        IF EXISTS (SELECT 1 FROM public.stage_movements WHERE batch_id = v_inward_batch_id)
           OR EXISTS (SELECT 1 FROM public.dispatches WHERE batch_id = v_inward_batch_id)
           OR EXISTS (SELECT 1 FROM public.batch_allocations WHERE source_batch_id = v_inward_batch_id OR destination_batch_id = v_inward_batch_id) THEN
          RAISE EXCEPTION 'Batch "%" already has factory floor movements, dispatches, or inter-batch allocations and cannot be reassigned cleanly.',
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

REVOKE ALL ON FUNCTION public.receive_material_allocation_rpc(uuid, uuid, integer, uuid, text, date, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_material_allocation_rpc(uuid, uuid, integer, uuid, text, date, text, uuid) TO authenticated;
