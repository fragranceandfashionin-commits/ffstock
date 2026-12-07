-- ============================================================
-- Migration: 20261204000000_orders_consolidation_realtime_and_fixes.sql
-- Description:
--   1. Add material_allocations to supabase_realtime publication (idempotent)
--   2. Add (source, status) composite index for Pending by Supplier queries
--   3. Revoke anon write privileges on material_allocations (retain SELECT)
--   4. Enforce editor RBAC + active-order RLS on material_allocations and editor RLS on production_orders
--   5. Add BEFORE UPDATE trigger guard preventing archived-order BOM mutations
--      (while exempting referential ON DELETE SET NULL cascades) and enforcing RPC caller RBAC
--   6. Revoke anon EXECUTE on production order & allocation RPCs and enforce RBAC
-- ============================================================

-- 1. Enable Realtime on material_allocations
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'material_allocations'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.material_allocations;
    END IF;
  END IF;
END;
$$;

-- 2. Performance index for supplier pending & recently inwarded queries
CREATE INDEX IF NOT EXISTS idx_material_allocations_source_status
  ON public.material_allocations(source, status);

-- 3. Explicit table grants for material_allocations
REVOKE INSERT, UPDATE, DELETE ON public.material_allocations FROM anon;
GRANT SELECT ON public.material_allocations TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.material_allocations TO authenticated;

-- 4. Harden material_allocations & production_orders RLS policies
DROP POLICY IF EXISTS "shared_select_material_allocations" ON public.material_allocations;
DROP POLICY IF EXISTS "shared_insert_material_allocations" ON public.material_allocations;
DROP POLICY IF EXISTS "shared_update_material_allocations" ON public.material_allocations;
DROP POLICY IF EXISTS "shared_delete_material_allocations" ON public.material_allocations;
DROP POLICY IF EXISTS "material_allocations_select_all" ON public.material_allocations;
DROP POLICY IF EXISTS "material_allocations_editor_insert" ON public.material_allocations;
DROP POLICY IF EXISTS "material_allocations_editor_update" ON public.material_allocations;
DROP POLICY IF EXISTS "material_allocations_editor_delete" ON public.material_allocations;

CREATE POLICY "material_allocations_select_all" ON public.material_allocations
  FOR SELECT TO anon, authenticated
  USING (true);

CREATE POLICY "material_allocations_editor_insert" ON public.material_allocations
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_follow_up_editor()
    AND EXISTS (
      SELECT 1
      FROM public.production_orders po
      WHERE po.id = order_id
        AND po.status IN ('planning', 'in_progress')
    )
  );

CREATE POLICY "material_allocations_editor_update" ON public.material_allocations
  FOR UPDATE TO authenticated
  USING (
    public.is_follow_up_editor()
    AND EXISTS (
      SELECT 1
      FROM public.production_orders po
      WHERE po.id = order_id
        AND po.status IN ('planning', 'in_progress')
    )
  )
  WITH CHECK (
    public.is_follow_up_editor()
    AND EXISTS (
      SELECT 1
      FROM public.production_orders po
      WHERE po.id = order_id
        AND po.status IN ('planning', 'in_progress')
    )
  );

CREATE POLICY "material_allocations_editor_delete" ON public.material_allocations
  FOR DELETE TO authenticated
  USING (
    public.is_follow_up_editor()
    AND EXISTS (
      SELECT 1
      FROM public.production_orders po
      WHERE po.id = order_id
        AND po.status IN ('planning', 'in_progress')
    )
  );

DROP POLICY IF EXISTS "shared_select_production_orders" ON public.production_orders;
DROP POLICY IF EXISTS "shared_insert_production_orders" ON public.production_orders;
DROP POLICY IF EXISTS "shared_update_production_orders" ON public.production_orders;
DROP POLICY IF EXISTS "shared_delete_production_orders" ON public.production_orders;
DROP POLICY IF EXISTS "production_orders_select_all" ON public.production_orders;
DROP POLICY IF EXISTS "production_orders_editor_insert" ON public.production_orders;
DROP POLICY IF EXISTS "production_orders_editor_update" ON public.production_orders;
DROP POLICY IF EXISTS "production_orders_editor_delete" ON public.production_orders;

CREATE POLICY "production_orders_select_all" ON public.production_orders
  FOR SELECT TO anon, authenticated
  USING (true);

CREATE POLICY "production_orders_editor_insert" ON public.production_orders
  FOR INSERT TO authenticated
  WITH CHECK (public.is_follow_up_editor());

CREATE POLICY "production_orders_editor_update" ON public.production_orders
  FOR UPDATE TO authenticated
  USING (public.is_follow_up_editor())
  WITH CHECK (public.is_follow_up_editor());

CREATE POLICY "production_orders_editor_delete" ON public.production_orders
  FOR DELETE TO authenticated
  USING (public.is_follow_up_editor());

-- 5. Defense-in-depth BEFORE UPDATE trigger on material_allocations:
--    - Blocks updates to archived (completed/cancelled) orders even from privileged SQL/RPCs
--      while explicitly exempting referential ON DELETE SET NULL nullifications.
--    - Enforces RBAC even when mutations execute inside SECURITY DEFINER RPCs.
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
BEGIN
  v_non_fk_unchanged := (
    NEW.id = OLD.id
    AND NEW.order_id = OLD.order_id
    AND NEW.component_name = OLD.component_name
    AND NEW.sort_order = OLD.sort_order
    AND NEW.source = OLD.source
    AND NEW.description IS NOT DISTINCT FROM OLD.description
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
      IF COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false) = false THEN
        RAISE EXCEPTION 'Permission denied: admin or stock_manager role required to revert received allocation'
          USING ERRCODE = '42501';
      END IF;
    ELSIF NOT public.is_follow_up_editor() THEN
      RAISE EXCEPTION 'Permission denied: active admin or vendor_manager role required to modify BOM allocation'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_material_allocations_update() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_guard_material_allocations_update ON public.material_allocations;
CREATE TRIGGER trg_guard_material_allocations_update
  BEFORE UPDATE ON public.material_allocations
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_material_allocations_update();

-- 6. Harden Order Creation / Repeat / Allocation RPCs (revoke anon + enforce RBAC)
CREATE OR REPLACE FUNCTION public.create_production_order_with_allocations(
  p_client_id uuid,
  p_product_name text,
  p_variants jsonb DEFAULT '[]'::jsonb,
  p_total_qty integer DEFAULT 0,
  p_due_date date DEFAULT NULL,
  p_notes text DEFAULT NULL
) RETURNS public.production_orders LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_order public.production_orders;
  v_cat RECORD;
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

  INSERT INTO public.production_orders (client_id, product_name, variants, total_qty, due_date, notes)
  VALUES (p_client_id, p_product_name, p_variants, p_total_qty, p_due_date, p_notes)
  RETURNING * INTO v_order;

  FOR v_cat IN SELECT name, sort_order FROM public.bom_categories ORDER BY sort_order ASC LOOP
    INSERT INTO public.material_allocations (order_id, component_name, sort_order, source, status, qty)
    VALUES (v_order.id, v_cat.name, v_cat.sort_order, 'vendor', 'pending', COALESCE(p_total_qty, 0));
  END LOOP;

  RETURN v_order;
END;
$$;

CREATE OR REPLACE FUNCTION public.repeat_production_order(
  p_source_order_id uuid
) RETURNS public.production_orders LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_source public.production_orders;
  v_new_order public.production_orders;
  v_alloc RECORD;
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

  INSERT INTO public.production_orders (client_id, product_name, variants, total_qty, due_date, notes)
  VALUES (v_source.client_id, v_source.product_name, v_source.variants, v_source.total_qty, NULL, 'Cloned from ' || v_source.order_no)
  RETURNING * INTO v_new_order;

  FOR v_alloc IN SELECT * FROM public.material_allocations WHERE order_id = p_source_order_id ORDER BY sort_order ASC LOOP
    INSERT INTO public.material_allocations (
      order_id, component_name, sort_order, source, description, vendor_id, stock_item_id, timeline, status, remarks, qty
    ) VALUES (
      v_new_order.id, v_alloc.component_name, v_alloc.sort_order, v_alloc.source, v_alloc.description, v_alloc.vendor_id, v_alloc.stock_item_id, NULL, 'pending', v_alloc.remarks, COALESCE(v_alloc.qty, v_source.total_qty)
    );
  END LOOP;

  RETURN v_new_order;
END;
$$;

REVOKE ALL ON FUNCTION public.create_production_order_with_allocations(uuid, text, jsonb, integer, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_production_order_with_allocations(uuid, text, jsonb, integer, date, text) TO authenticated;

REVOKE ALL ON FUNCTION public.repeat_production_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.repeat_production_order(uuid) TO authenticated;

DO $$
BEGIN
  IF to_regprocedure('public.receive_material_allocation_rpc(uuid,uuid,integer,uuid,text,date,text,uuid)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.receive_material_allocation_rpc(uuid, uuid, integer, uuid, text, date, text, uuid) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.receive_material_allocation_rpc(uuid, uuid, integer, uuid, text, date, text, uuid) TO authenticated;
  END IF;

  IF to_regprocedure('public.revert_material_allocation_rpc(uuid)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.revert_material_allocation_rpc(uuid) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.revert_material_allocation_rpc(uuid) TO authenticated;
  END IF;

  IF to_regprocedure('public.batch_receive_material_allocations_rpc(uuid[],text)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.batch_receive_material_allocations_rpc(uuid[], text) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.batch_receive_material_allocations_rpc(uuid[], text) TO authenticated;
  END IF;

  IF to_regprocedure('public.batch_revert_material_allocations_rpc(uuid[])') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.batch_revert_material_allocations_rpc(uuid[]) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.batch_revert_material_allocations_rpc(uuid[]) TO authenticated;
  END IF;
END;
$$;

-- 7. Update receive_material_allocation_rpc so finishing stages
--    (Printing, Coating, Stamping, Metallizing, Embossing) NEVER create
--    duplicate inward_batches or item_stock_receipts for already-inwarded bottles.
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
  v_alloc material_allocations;
  v_order production_orders;
  v_client clients;
  v_target_item_id uuid := p_stock_item_id;
  v_target_vendor_id uuid := p_vendor_id;
  v_item items;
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
  SELECT * INTO v_alloc FROM material_allocations WHERE id = p_allocation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Material allocation record % not found', p_allocation_id;
  END IF;

  -- Idempotency check
  IF v_alloc.status = 'received' THEN
    IF v_alloc.inward_batch_id IS NOT NULL THEN
      SELECT batch_no INTO v_generated_batch_no FROM inward_batches WHERE id = v_alloc.inward_batch_id;
    END IF;
    RETURN jsonb_build_object(
      'success', true,
      'already_received', true,
      'message', 'Allocation is already marked as received',
      'allocation_id', v_alloc.id,
      'inward_batch_id', v_alloc.inward_batch_id,
      'batch_no', v_generated_batch_no,
      'receipt_id', v_alloc.receipt_id
    );
  END IF;

  -- 2. Fetch Order and Client Details + Guard Finalized Orders
  SELECT * INTO v_order FROM production_orders WHERE id = v_alloc.order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Associated production order % not found', v_alloc.order_id;
  END IF;

  IF v_order.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'Cannot modify allocations for Order % because it is already %.',
      v_order.order_no, v_order.status;
  END IF;

  SELECT * INTO v_client FROM clients WHERE id = v_order.client_id;

  -- 3. Resolve Effective Quantity and Location
  v_effective_qty := COALESCE(p_qty_received, NULLIF(v_alloc.qty, 0), NULLIF(v_order.total_qty, 0), 1);
  IF v_effective_qty <= 0 THEN
    v_effective_qty := 1;
  END IF;

  v_effective_location := COALESCE(NULLIF(TRIM(p_location), ''), NULLIF(TRIM(v_alloc.location), ''), 'Raw Stock Bay A');

  -- 4. Finishing / Processing Service Detection (Printing, Coating, Stamping, Metallizing, Embossing)
  --    Same inwarded bottles are sent for coating/printing; never create duplicate stock receipts or batches.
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
      SELECT id INTO v_target_item_id FROM items WHERE LOWER(TRIM(name)) = LOWER(TRIM(v_alloc.description)) LIMIT 1;
    END IF;

    IF v_target_item_id IS NULL THEN
      SELECT id INTO v_target_item_id FROM items WHERE LOWER(TRIM(name)) = LOWER(TRIM(v_alloc.component_name)) LIMIT 1;
    END IF;

    IF v_target_item_id IS NOT NULL THEN
      SELECT * INTO v_item FROM items WHERE id = v_target_item_id;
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

  -- Resolve Internal Supplier ID for In-House operations
  SELECT id INTO v_internal_supplier_id FROM suppliers WHERE name ILIKE '%Internal%' OR name ILIKE '%In-House%' LIMIT 1;
  IF v_internal_supplier_id IS NULL THEN
    SELECT id INTO v_internal_supplier_id FROM suppliers ORDER BY created_at ASC LIMIT 1;
  END IF;

  -- Pre-fetch any already configured BOM components for this order
  SELECT stock_item_id INTO v_cap_id FROM material_allocations
  WHERE order_id = v_order.id AND LOWER(component_name) LIKE '%cap%' AND stock_item_id IS NOT NULL LIMIT 1;

  SELECT stock_item_id INTO v_atomizer_id FROM material_allocations
  WHERE order_id = v_order.id AND (LOWER(component_name) LIKE '%atomizer%' OR LOWER(component_name) LIKE '%pump%') AND stock_item_id IS NOT NULL LIMIT 1;

  SELECT stock_item_id INTO v_box_id FROM material_allocations
  WHERE order_id = v_order.id AND (LOWER(component_name) LIKE '%box%' OR LOWER(component_name) LIKE '%packaging%') AND stock_item_id IS NOT NULL LIMIT 1;

  -- 6. Route Execution Based on Sourcing Mode (vendor vs stock)
  IF v_alloc.source = 'stock' THEN
    IF v_is_bottle THEN
      IF v_inward_batch_id IS NULL AND v_target_item_id IS NOT NULL THEN
        SELECT ib.id INTO v_inward_batch_id
        FROM inward_batches ib
        WHERE ib.item_id = v_target_item_id
          AND (ib.order_id IS NULL OR ib.order_id = v_order.id)
          AND (ib.brand_name IS NULL OR TRIM(ib.brand_name) = '' OR LOWER(TRIM(ib.brand_name)) = LOWER(TRIM(COALESCE(v_client.name, ''))))
          AND NOT EXISTS (SELECT 1 FROM stage_movements sm WHERE sm.batch_id = ib.id)
          AND NOT EXISTS (SELECT 1 FROM dispatches d WHERE d.batch_id = ib.id)
          AND NOT EXISTS (SELECT 1 FROM batch_allocations ba WHERE ba.source_batch_id = ib.id OR ba.destination_batch_id = ib.id)
        ORDER BY
          CASE WHEN LOWER(TRIM(COALESCE(ib.brand_name, ''))) = LOWER(TRIM(COALESCE(v_client.name, ''))) THEN 0 ELSE 1 END,
          ib.received_on ASC
        LIMIT 1;
      END IF;

      IF v_inward_batch_id IS NOT NULL THEN
        IF EXISTS (
          SELECT 1 FROM inward_batches
          WHERE id = v_inward_batch_id
            AND order_id IS NOT NULL
            AND order_id <> v_order.id
        ) THEN
          RAISE EXCEPTION 'Batch is already assigned to another production order. Please choose an unassigned batch or perform an inter-batch stock allocation.';
        END IF;

        UPDATE inward_batches
        SET
          order_id = v_order.id,
          allocation_id = v_alloc.id,
          cap_item_id = COALESCE(v_cap_id, cap_item_id),
          atomizer_item_id = COALESCE(v_atomizer_id, atomizer_item_id),
          box_item_id = COALESCE(v_box_id, box_item_id)
        WHERE id = v_inward_batch_id;

        SELECT batch_no INTO v_generated_batch_no FROM inward_batches WHERE id = v_inward_batch_id;
      ELSE
        v_current_year := TO_CHAR(NOW(), 'YYYY');
        PERFORM pg_advisory_xact_lock(14022026, v_current_year::integer);

        SELECT COALESCE(MAX(
          NULLIF(regexp_replace(batch_no, '^BAT-[0-9]{4}-([0-9]+)$', '\1'), batch_no)::integer
        ), 0) + 1
        INTO v_next_no
        FROM inward_batches
        WHERE batch_no LIKE 'BAT-' || v_current_year || '-%';

        v_generated_batch_no := 'BAT-' || v_current_year || '-' || LPAD(v_next_no::text, 3, '0');

        WHILE EXISTS (SELECT 1 FROM inward_batches WHERE batch_no = v_generated_batch_no) LOOP
          v_next_no := v_next_no + 1;
          v_generated_batch_no := 'BAT-' || v_current_year || '-' || LPAD(v_next_no::text, 3, '0');
        END LOOP;

        INSERT INTO inward_batches (
          batch_no, brand_name, supplier_id, item_id, received_on, qty_received, location, color,
          cap_item_id, atomizer_item_id, box_item_id, cap_qty, atomizer_qty, box_qty, order_id, allocation_id
        ) VALUES (
          v_generated_batch_no,
          COALESCE(v_client.name, 'Client Order'),
          v_internal_supplier_id,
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

        SELECT COALESCE(available_stock, 0) INTO v_stock_avail
        FROM v_component_stock
        WHERE item_id = v_target_item_id;

        IF v_stock_avail < v_effective_qty THEN
          v_stock_warning := format('Low stock warning: %s units available in warehouse, allocated %s units for %s.',
            v_stock_avail, v_effective_qty, v_alloc.component_name);
        END IF;
      END IF;

    ELSIF NOT v_is_service AND v_target_item_id IS NOT NULL THEN
      SELECT COALESCE(available_stock, 0) INTO v_stock_avail
      FROM v_component_stock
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
        FROM inward_batches
        WHERE batch_no LIKE 'BAT-' || v_current_year || '-%';

        v_generated_batch_no := 'BAT-' || v_current_year || '-' || LPAD(v_next_no::text, 3, '0');

        WHILE EXISTS (SELECT 1 FROM inward_batches WHERE batch_no = v_generated_batch_no) LOOP
          v_next_no := v_next_no + 1;
          v_generated_batch_no := 'BAT-' || v_current_year || '-' || LPAD(v_next_no::text, 3, '0');
        END LOOP;
      END IF;

      INSERT INTO inward_batches (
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
      INSERT INTO item_stock_receipts (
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
      UPDATE inward_batches
      SET cap_item_id = v_target_item_id, cap_qty = 0
      WHERE order_id = v_order.id;
    ELSIF LOWER(v_alloc.component_name) LIKE '%atomizer%' OR LOWER(v_alloc.component_name) LIKE '%pump%' THEN
      UPDATE inward_batches
      SET atomizer_item_id = v_target_item_id, atomizer_qty = 0
      WHERE order_id = v_order.id;
    ELSIF LOWER(v_alloc.component_name) LIKE '%box%' OR LOWER(v_alloc.component_name) LIKE '%packaging%' THEN
      UPDATE inward_batches
      SET box_item_id = v_target_item_id, box_qty = 0
      WHERE order_id = v_order.id;
    END IF;
  END IF;

  -- 8. Update Allocation Record
  UPDATE material_allocations
  SET
    status = 'received',
    received_at = NOW(),
    qty = CASE WHEN COALESCE(v_alloc.qty, 0) > 0 THEN v_alloc.qty ELSE v_effective_qty END,
    qty_received = v_effective_qty,
    vendor_id = COALESCE(v_target_vendor_id, vendor_id),
    stock_item_id = CASE WHEN v_is_service THEN NULL ELSE COALESCE(v_target_item_id, stock_item_id) END,
    inward_batch_id = v_inward_batch_id,
    receipt_id = v_receipt_id,
    location = v_effective_location
  WHERE id = v_alloc.id;

  -- 9. Order Lifecycle Progression
  SELECT (COUNT(*) = 0) INTO v_all_received
  FROM material_allocations
  WHERE order_id = v_order.id AND status = 'pending';

  IF v_all_received AND v_order.status = 'planning' THEN
    UPDATE production_orders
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

REVOKE ALL ON FUNCTION public.receive_material_allocation_rpc(uuid, uuid, integer, uuid, text, date, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_material_allocation_rpc(uuid, uuid, integer, uuid, text, date, text, uuid) TO authenticated;
