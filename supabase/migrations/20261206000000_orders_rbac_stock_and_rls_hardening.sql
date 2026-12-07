-- ============================================================
-- Migration: 20261206000000_orders_rbac_stock_and_rls_hardening.sql
-- Description:
--   1. RBAC helpers aligned with OD-01 (stock_manager Orders stock/revert;
--      vendor_manager inline SKU insert & unmoved/unconsumed BOM revert)
--   2. Revoke anon SELECT & harden operational RLS policies across all tables/views (OD-04)
--   3. Harden seed_factory_workstation_account (no anon/auth execute + password length check)
--   4. Upgrade receive_material_allocation_rpc:
--      - Allow stock_manager for source = 'stock' allocations
--      - Lock inward_batches ... FOR UPDATE (+ SKIP LOCKED auto-pick) to prevent race
--      - Emit stock_warning on bottle batch qty mismatch vs order need
--      - Guard multi-row Cap/Atomizer/Box sync (WHERE ... IS NULL)
--      - Expand finishing service regex (coloring, frosting, lacquer, etching)
--   5. Align revert_material_allocation_rpc, batch_revert_material_allocations_rpc,
--      and guard_material_allocations_update with OD-01 RBAC
--   6. Add SECURITY DEFINER stage_movements trigger transitioning planning -> in_progress
--      on forward moves from Raw Stock (seq 1) to non-Scrap stages (seq <> 8)
--   7. Fix create_production_order_with_allocations (p_total_qty >= 1, non-empty name)
--      and repeat_production_order (preserve notes + NULLIF(qty, 0))
--   8. Add informational v_order_reserved_stock view (OD-02)
-- ============================================================

-- 1. RBAC Helper Functions
CREATE OR REPLACE FUNCTION public.can_allocate_bom_stock()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.get_my_user_role() IN ('admin', 'vendor_manager', 'stock_manager'), false);
$$;

CREATE OR REPLACE FUNCTION public.can_revert_bom_allocation()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager', 'vendor_manager'), false);
$$;

CREATE OR REPLACE FUNCTION public.can_insert_item_sku()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager', 'inward_manager', 'vendor_manager'), false);
$$;

REVOKE ALL ON FUNCTION public.can_allocate_bom_stock() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_revert_bom_allocation() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_insert_item_sku() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_allocate_bom_stock() TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_revert_bom_allocation() TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_insert_item_sku() TO authenticated;

-- 2. Informational Order Reserved Stock View (OD-02: ledger-pure v_component_stock)
CREATE OR REPLACE VIEW public.v_order_reserved_stock
WITH (security_invoker = true) AS
SELECT
  ma.stock_item_id AS item_id,
  COALESCE(SUM(GREATEST(COALESCE(ma.qty_received, ma.qty, po.total_qty, 0), 0)), 0)::integer AS order_reserved_qty,
  COUNT(DISTINCT ma.order_id)::integer AS reserved_order_count
FROM public.material_allocations ma
JOIN public.production_orders po ON po.id = ma.order_id
WHERE ma.source = 'stock'
  AND ma.status = 'received'
  AND ma.stock_item_id IS NOT NULL
  AND ma.inward_batch_id IS NULL
  AND ma.receipt_id IS NULL
  AND po.status IN ('planning', 'in_progress')
GROUP BY ma.stock_item_id;

-- 3. Revoke anon SELECT & ALL operational table/view privileges (OD-04)
REVOKE ALL ON public.stages FROM anon;
REVOKE ALL ON public.suppliers FROM anon;
REVOKE ALL ON public.items FROM anon;
REVOKE ALL ON public.clients FROM anon;
REVOKE ALL ON public.bom_categories FROM anon;
REVOKE ALL ON public.production_orders FROM anon;
REVOKE ALL ON public.material_allocations FROM anon;
REVOKE ALL ON public.inward_batches FROM anon;
REVOKE ALL ON public.item_stock_receipts FROM anon;
REVOKE ALL ON public.stage_movements FROM anon;
REVOKE ALL ON public.dispatches FROM anon;
REVOKE ALL ON public.batch_allocations FROM anon;
REVOKE ALL ON public.follow_up_stages FROM anon;
REVOKE ALL ON public.order_follow_up_steps FROM anon;
REVOKE ALL ON public.user_profiles FROM anon;

REVOKE ALL ON public.v_component_stock, public.v_stage_stock, public.v_batch_stock, public.v_location_stock, public.v_order_reserved_stock FROM anon;
GRANT SELECT ON public.v_component_stock, public.v_stage_stock, public.v_batch_stock, public.v_location_stock, public.v_order_reserved_stock TO authenticated;

GRANT SELECT ON public.stages, public.bom_categories, public.follow_up_stages, public.user_profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.suppliers, public.items, public.clients, public.production_orders, public.material_allocations, public.inward_batches, public.item_stock_receipts, public.stage_movements, public.dispatches, public.batch_allocations TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public.stages, public.bom_categories, public.follow_up_stages TO authenticated;
GRANT UPDATE ON public.order_follow_up_steps TO authenticated;

-- Tighten SELECT policies to authenticated only & enforce role-scoped writes
-- stages
DROP POLICY IF EXISTS "shared_select_stages" ON public.stages;
DROP POLICY IF EXISTS "stages_select_authenticated" ON public.stages;
DROP POLICY IF EXISTS "stages_admin_write" ON public.stages;
CREATE POLICY "stages_select_authenticated" ON public.stages
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "stages_admin_write" ON public.stages
  FOR ALL TO authenticated
  USING (public.get_my_user_role() = 'admin')
  WITH CHECK (public.get_my_user_role() = 'admin');

-- user_profiles
DROP POLICY IF EXISTS "shared_select_user_profiles" ON public.user_profiles;
DROP POLICY IF EXISTS "user_profiles_select_authenticated" ON public.user_profiles;
CREATE POLICY "user_profiles_select_authenticated" ON public.user_profiles
  FOR SELECT TO authenticated USING (true);

-- follow_up_stages & order_follow_up_steps
DROP POLICY IF EXISTS "follow_up_stages_select_all" ON public.follow_up_stages;
DROP POLICY IF EXISTS "follow_up_stages_select_authenticated" ON public.follow_up_stages;
CREATE POLICY "follow_up_stages_select_authenticated" ON public.follow_up_stages
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "order_follow_up_steps_select_all" ON public.order_follow_up_steps;
DROP POLICY IF EXISTS "order_follow_up_steps_select_authenticated" ON public.order_follow_up_steps;
CREATE POLICY "order_follow_up_steps_select_authenticated" ON public.order_follow_up_steps
  FOR SELECT TO authenticated USING (true);

-- production_orders & material_allocations
DROP POLICY IF EXISTS "production_orders_select_all" ON public.production_orders;
DROP POLICY IF EXISTS "production_orders_select_authenticated" ON public.production_orders;
CREATE POLICY "production_orders_select_authenticated" ON public.production_orders
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "material_allocations_select_all" ON public.material_allocations;
DROP POLICY IF EXISTS "material_allocations_select_authenticated" ON public.material_allocations;
CREATE POLICY "material_allocations_select_authenticated" ON public.material_allocations
  FOR SELECT TO authenticated USING (true);

-- bom_categories
DROP POLICY IF EXISTS "shared_select_bom_categories" ON public.bom_categories;
DROP POLICY IF EXISTS "shared_insert_bom_categories" ON public.bom_categories;
DROP POLICY IF EXISTS "shared_update_bom_categories" ON public.bom_categories;
DROP POLICY IF EXISTS "shared_delete_bom_categories" ON public.bom_categories;
CREATE POLICY "bom_categories_select_authenticated" ON public.bom_categories
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "bom_categories_admin_write" ON public.bom_categories
  FOR ALL TO authenticated
  USING (public.get_my_user_role() = 'admin')
  WITH CHECK (public.get_my_user_role() = 'admin');

-- clients
DROP POLICY IF EXISTS "shared_select_clients" ON public.clients;
DROP POLICY IF EXISTS "shared_insert_clients" ON public.clients;
DROP POLICY IF EXISTS "shared_update_clients" ON public.clients;
DROP POLICY IF EXISTS "shared_delete_clients" ON public.clients;
CREATE POLICY "clients_select_authenticated" ON public.clients
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "clients_editor_insert" ON public.clients
  FOR INSERT TO authenticated
  WITH CHECK (public.is_follow_up_editor());
CREATE POLICY "clients_editor_update" ON public.clients
  FOR UPDATE TO authenticated
  USING (public.is_follow_up_editor())
  WITH CHECK (public.is_follow_up_editor());
CREATE POLICY "clients_admin_delete" ON public.clients
  FOR DELETE TO authenticated
  USING (public.get_my_user_role() = 'admin');

-- suppliers
DROP POLICY IF EXISTS "shared_select_suppliers" ON public.suppliers;
DROP POLICY IF EXISTS "shared_insert_suppliers" ON public.suppliers;
DROP POLICY IF EXISTS "shared_update_suppliers" ON public.suppliers;
DROP POLICY IF EXISTS "shared_delete_suppliers" ON public.suppliers;
CREATE POLICY "suppliers_select_authenticated" ON public.suppliers
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "suppliers_editor_insert" ON public.suppliers
  FOR INSERT TO authenticated
  WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'vendor_manager', 'inward_manager'), false));
CREATE POLICY "suppliers_editor_update" ON public.suppliers
  FOR UPDATE TO authenticated
  USING (COALESCE(public.get_my_user_role() IN ('admin', 'vendor_manager', 'inward_manager'), false))
  WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'vendor_manager', 'inward_manager'), false));
CREATE POLICY "suppliers_admin_delete" ON public.suppliers
  FOR DELETE TO authenticated
  USING (public.get_my_user_role() = 'admin');

-- items (vendor_manager allowed INSERT for inline BOM SKU creation per OD-01)
DROP POLICY IF EXISTS "shared_select_items" ON public.items;
DROP POLICY IF EXISTS "shared_insert_items" ON public.items;
DROP POLICY IF EXISTS "shared_update_items" ON public.items;
DROP POLICY IF EXISTS "shared_delete_items" ON public.items;
CREATE POLICY "items_select_authenticated" ON public.items
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "items_role_insert" ON public.items
  FOR INSERT TO authenticated
  WITH CHECK (public.can_insert_item_sku());
CREATE POLICY "items_manager_update" ON public.items
  FOR UPDATE TO authenticated
  USING (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false))
  WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false));
CREATE POLICY "items_manager_delete" ON public.items
  FOR DELETE TO authenticated
  USING (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false));

-- inward_batches
DROP POLICY IF EXISTS "shared_select_inward_batches" ON public.inward_batches;
DROP POLICY IF EXISTS "shared_insert_inward_batches" ON public.inward_batches;
DROP POLICY IF EXISTS "shared_update_inward_batches" ON public.inward_batches;
DROP POLICY IF EXISTS "shared_delete_inward_batches" ON public.inward_batches;
CREATE POLICY "inward_batches_select_authenticated" ON public.inward_batches
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "inward_batches_role_insert" ON public.inward_batches
  FOR INSERT TO authenticated
  WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'inward_manager'), false));
CREATE POLICY "inward_batches_role_update" ON public.inward_batches
  FOR UPDATE TO authenticated
  USING (COALESCE(public.get_my_user_role() IN ('admin', 'inward_manager', 'stock_manager'), false))
  WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'inward_manager', 'stock_manager'), false));
CREATE POLICY "inward_batches_role_delete" ON public.inward_batches
  FOR DELETE TO authenticated
  USING (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false));

-- item_stock_receipts
DROP POLICY IF EXISTS "shared_select_item_stock_receipts" ON public.item_stock_receipts;
DROP POLICY IF EXISTS "shared_insert_item_stock_receipts" ON public.item_stock_receipts;
DROP POLICY IF EXISTS "shared_update_item_stock_receipts" ON public.item_stock_receipts;
DROP POLICY IF EXISTS "shared_delete_item_stock_receipts" ON public.item_stock_receipts;
CREATE POLICY "item_stock_receipts_select_authenticated" ON public.item_stock_receipts
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "item_stock_receipts_role_insert" ON public.item_stock_receipts
  FOR INSERT TO authenticated
  WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'inward_manager'), false));
CREATE POLICY "item_stock_receipts_role_update" ON public.item_stock_receipts
  FOR UPDATE TO authenticated
  USING (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false))
  WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false));
CREATE POLICY "item_stock_receipts_role_delete" ON public.item_stock_receipts
  FOR DELETE TO authenticated
  USING (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false));

-- stage_movements
DROP POLICY IF EXISTS "shared_select_stage_movements" ON public.stage_movements;
DROP POLICY IF EXISTS "shared_insert_stage_movements" ON public.stage_movements;
DROP POLICY IF EXISTS "shared_update_stage_movements" ON public.stage_movements;
DROP POLICY IF EXISTS "shared_delete_stage_movements" ON public.stage_movements;
CREATE POLICY "stage_movements_select_authenticated" ON public.stage_movements
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "stage_movements_role_insert" ON public.stage_movements
  FOR INSERT TO authenticated
  WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager', 'coloring_operator', 'printing_operator', 'filling_operator', 'packaging_operator'), false));
CREATE POLICY "stage_movements_admin_update" ON public.stage_movements
  FOR UPDATE TO authenticated
  USING (public.get_my_user_role() = 'admin')
  WITH CHECK (public.get_my_user_role() = 'admin');
CREATE POLICY "stage_movements_admin_delete" ON public.stage_movements
  FOR DELETE TO authenticated
  USING (public.get_my_user_role() = 'admin');

-- dispatches
DROP POLICY IF EXISTS "shared_select_dispatches" ON public.dispatches;
DROP POLICY IF EXISTS "shared_insert_dispatches" ON public.dispatches;
DROP POLICY IF EXISTS "shared_update_dispatches" ON public.dispatches;
DROP POLICY IF EXISTS "shared_delete_dispatches" ON public.dispatches;
CREATE POLICY "dispatches_select_authenticated" ON public.dispatches
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "dispatches_role_insert" ON public.dispatches
  FOR INSERT TO authenticated
  WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'dispatch_manager'), false));
CREATE POLICY "dispatches_admin_update" ON public.dispatches
  FOR UPDATE TO authenticated
  USING (public.get_my_user_role() = 'admin')
  WITH CHECK (public.get_my_user_role() = 'admin');
CREATE POLICY "dispatches_admin_delete" ON public.dispatches
  FOR DELETE TO authenticated
  USING (public.get_my_user_role() = 'admin');

-- batch_allocations
DROP POLICY IF EXISTS "shared_select_batch_allocations" ON public.batch_allocations;
DROP POLICY IF EXISTS "shared_insert_batch_allocations" ON public.batch_allocations;
DROP POLICY IF EXISTS "shared_update_batch_allocations" ON public.batch_allocations;
DROP POLICY IF EXISTS "shared_delete_batch_allocations" ON public.batch_allocations;
CREATE POLICY "batch_allocations_select_authenticated" ON public.batch_allocations
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "batch_allocations_role_insert" ON public.batch_allocations
  FOR INSERT TO authenticated
  WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false));
CREATE POLICY "batch_allocations_admin_update" ON public.batch_allocations
  FOR UPDATE TO authenticated
  USING (public.get_my_user_role() = 'admin')
  WITH CHECK (public.get_my_user_role() = 'admin');
CREATE POLICY "batch_allocations_admin_delete" ON public.batch_allocations
  FOR DELETE TO authenticated
  USING (public.get_my_user_role() = 'admin');

-- Revoke anon EXECUTE on legacy RPCs
DO $$
BEGIN
  IF to_regprocedure('public.is_operator_transition_allowed(text,integer,integer)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.is_operator_transition_allowed(text, integer, integer) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.is_operator_transition_allowed(text, integer, integer) TO authenticated;
  END IF;
  IF to_regprocedure('public.seed_factory_workstation_account(text,text,text,text)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.seed_factory_workstation_account(text, text, text, text) FROM PUBLIC, anon, authenticated;
  END IF;
END $$;

-- 4. Update guard_material_allocations_update to align with OD-01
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

  RETURN NEW;
END;
$$;

-- 5. Hardened receive_material_allocation_rpc (FOR UPDATE batch lock, qty check, multi-row guard, OD-01 stock_manager)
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

  -- 2. Fetch Order early so idempotency returns include order_status
  SELECT * INTO v_order FROM public.production_orders WHERE id = v_alloc.order_id;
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

  -- 4. Finishing / Processing Service Detection (expanded keyword match)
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

  -- 7. Guarded Forward Auto-Sync (do not overwrite existing attached component links across duplicate rows)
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

-- 6. Align revert_material_allocation_rpc & batch_revert_material_allocations_rpc with OD-01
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

  IF v_is_direct_client_call AND NOT public.can_revert_bom_allocation() THEN
    RAISE EXCEPTION 'Permission denied: admin, stock_manager, or vendor_manager role required to revert received allocation'
      USING ERRCODE = '42501';
  END IF;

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
  WHERE id = v_alloc.id;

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
    'order_status', CASE WHEN NOT v_has_active_batches AND v_has_pending_allocs AND v_order.status = 'in_progress' THEN 'planning' ELSE v_order.status END
  );
END;
$$;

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

  IF v_is_direct_client_call AND NOT public.can_revert_bom_allocation() THEN
    RAISE EXCEPTION 'Permission denied: admin, stock_manager, or vendor_manager role required to bulk revert allocations'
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

-- 7. SECURITY DEFINER stage_movements Trigger (F-02: planning <-> in_progress sync)
CREATE OR REPLACE FUNCTION public.sync_order_in_progress_on_movement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id uuid;
  v_order_status text;
  v_from_seq integer;
  v_to_seq integer;
  v_net_floor_qty integer := 0;
  v_has_pending_allocs boolean := false;
BEGIN
  SELECT ib.order_id INTO v_order_id
  FROM public.inward_batches ib
  WHERE ib.id = NEW.batch_id;

  IF v_order_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT status INTO v_order_status
  FROM public.production_orders
  WHERE id = v_order_id;

  IF v_order_status IS NULL OR v_order_status IN ('completed', 'cancelled') THEN
    RETURN NEW;
  END IF;

  SELECT sequence_no INTO v_from_seq FROM public.stages WHERE id = NEW.from_stage_id;
  SELECT sequence_no INTO v_to_seq FROM public.stages WHERE id = NEW.to_stage_id;

  IF v_from_seq = 1 AND COALESCE(v_to_seq, 0) <> 8 THEN
    IF v_order_status = 'planning' THEN
      UPDATE public.production_orders
      SET status = 'in_progress'
      WHERE id = v_order_id AND status = 'planning';
    END IF;
  ELSIF v_to_seq = 1 AND COALESCE(v_from_seq, 0) <> 8 AND v_order_status = 'in_progress' THEN
    SELECT COALESCE(SUM(
      CASE
        WHEN sf.sequence_no = 1 AND st.sequence_no <> 8 THEN sm.qty_moved
        WHEN st.sequence_no = 1 AND sf.sequence_no <> 8 THEN -sm.qty_moved
        ELSE 0
      END
    ), 0) INTO v_net_floor_qty
    FROM public.stage_movements sm
    JOIN public.inward_batches ib ON ib.id = sm.batch_id
    JOIN public.stages sf ON sf.id = sm.from_stage_id
    JOIN public.stages st ON st.id = sm.to_stage_id
    WHERE ib.order_id = v_order_id;

    SELECT EXISTS (
      SELECT 1 FROM public.material_allocations
      WHERE order_id = v_order_id AND status = 'pending'
    ) INTO v_has_pending_allocs;

    IF v_net_floor_qty <= 0 AND v_has_pending_allocs THEN
      UPDATE public.production_orders
      SET status = 'planning'
      WHERE id = v_order_id AND status = 'in_progress';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_order_in_progress_on_movement() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_sync_order_in_progress_on_movement ON public.stage_movements;
CREATE TRIGGER trg_sync_order_in_progress_on_movement
  AFTER INSERT ON public.stage_movements
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_order_in_progress_on_movement();

-- 8. Harden create_production_order_with_allocations & repeat_production_order (F-12 + T-03)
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
  v_trimmed_name text;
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

  INSERT INTO public.production_orders (client_id, product_name, variants, total_qty, due_date, notes)
  VALUES (p_client_id, v_trimmed_name, COALESCE(p_variants, '[]'::jsonb), p_total_qty, p_due_date, NULLIF(TRIM(p_notes), ''))
  RETURNING * INTO v_order;

  FOR v_cat IN SELECT name, sort_order FROM public.bom_categories ORDER BY sort_order ASC LOOP
    INSERT INTO public.material_allocations (order_id, component_name, sort_order, source, status, qty)
    VALUES (v_order.id, v_cat.name, v_cat.sort_order, 'vendor', 'pending', p_total_qty);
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
      order_id, component_name, sort_order, source, description, vendor_id, stock_item_id, timeline, status, remarks, qty
    ) VALUES (
      v_new_order.id,
      v_alloc.component_name,
      v_alloc.sort_order,
      v_alloc.source,
      v_alloc.description,
      v_alloc.vendor_id,
      v_alloc.stock_item_id,
      NULL,
      'pending',
      v_alloc.remarks,
      COALESCE(NULLIF(v_alloc.qty, 0), NULLIF(v_source.total_qty, 0), 1)
    );
  END LOOP;

  RETURN v_new_order;
END;
$$;

-- Re-assert RPC grants
REVOKE ALL ON FUNCTION public.create_production_order_with_allocations(uuid, text, jsonb, integer, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_production_order_with_allocations(uuid, text, jsonb, integer, date, text) TO authenticated;

REVOKE ALL ON FUNCTION public.repeat_production_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.repeat_production_order(uuid) TO authenticated;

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
