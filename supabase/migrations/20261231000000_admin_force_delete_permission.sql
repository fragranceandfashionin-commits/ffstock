-- ============================================================
-- Migration: 20261231000000_admin_force_delete_permission.sql
-- Description:
--   1. Add scoped can_force_delete capability flag on public.user_profiles
--      (default false; protected so only postgres/service_role can modify it)
--   2. Add public.can_force_delete() SECURITY DEFINER helper
--   3. Grant DELETE on finishing_receipts & order_follow_up_steps to authenticated
--      and add permissive DELETE RLS policies gated by can_force_delete()
--      across previously blocked tables and all storage.objects buckets
--   4. Allow DELETE bypass ONLY when public.can_force_delete() = true in all
--      immutable ledger / batch / receipt / allocation / batch_detail triggers
--      (preserving full UPDATE immutability and protection for all other roles)
--   5. Add public.admin_force_delete_record(p_table_name text, p_id uuid) RPC
--      to safely cascade-delete records blocked by RESTRICT/NO ACTION FKs
-- ============================================================

-- 1. Capability column on user_profiles (default false)
ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS can_force_delete boolean NOT NULL DEFAULT false;

-- Prevent client-side escalation (even by ordinary admin role)
CREATE OR REPLACE FUNCTION public.guard_user_profiles_force_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_privileged_db_role boolean;
BEGIN
  v_is_privileged_db_role := (
    auth.uid() IS NULL
    AND COALESCE(auth.role(), '') NOT IN ('authenticated', 'anon')
    AND session_user IN ('postgres', 'supabase_admin')
  ) OR COALESCE(auth.role(), '') = 'service_role';

  IF TG_OP = 'INSERT' THEN
    IF NEW.can_force_delete = true AND NOT v_is_privileged_db_role THEN
      RAISE EXCEPTION 'Permission denied: can_force_delete can only be granted by database superuser/service_role.'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.can_force_delete IS DISTINCT FROM OLD.can_force_delete AND NOT v_is_privileged_db_role THEN
      RAISE EXCEPTION 'Permission denied: can_force_delete can only be modified by database superuser/service_role.'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_user_profiles_force_delete ON public.user_profiles;
CREATE TRIGGER trg_guard_user_profiles_force_delete
  BEFORE INSERT OR UPDATE ON public.user_profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_user_profiles_force_delete();

-- 2. Helper function (true only for active admin users with can_force_delete = true)
CREATE OR REPLACE FUNCTION public.can_force_delete()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_profiles
    WHERE id = auth.uid()
      AND is_active = true
      AND role = 'admin'
      AND can_force_delete = true
  );
$$;

REVOKE ALL ON FUNCTION public.can_force_delete() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_force_delete() TO authenticated;

-- 3. Missing DELETE grants and permissive RLS policies for force-delete admin
GRANT DELETE ON public.finishing_receipts TO authenticated;
GRANT DELETE ON public.order_follow_up_steps TO authenticated;

DROP POLICY IF EXISTS "finishing_receipts_force_delete" ON public.finishing_receipts;
CREATE POLICY "finishing_receipts_force_delete" ON public.finishing_receipts
  FOR DELETE TO authenticated
  USING (public.can_force_delete());

DROP POLICY IF EXISTS "order_follow_up_steps_force_delete" ON public.order_follow_up_steps;
CREATE POLICY "order_follow_up_steps_force_delete" ON public.order_follow_up_steps
  FOR DELETE TO authenticated
  USING (public.can_force_delete());

DROP POLICY IF EXISTS "material_allocations_force_delete" ON public.material_allocations;
CREATE POLICY "material_allocations_force_delete" ON public.material_allocations
  FOR DELETE TO authenticated
  USING (public.can_force_delete());

DROP POLICY IF EXISTS "order_batch_details_force_delete" ON public.order_batch_details;
CREATE POLICY "order_batch_details_force_delete" ON public.order_batch_details
  FOR DELETE TO authenticated
  USING (public.can_force_delete());

DROP POLICY IF EXISTS "storage_objects_force_delete" ON storage.objects;
CREATE POLICY "storage_objects_force_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (public.can_force_delete());

-- 4. DELETE-only trigger bypasses gated strictly on public.can_force_delete()

CREATE OR REPLACE FUNCTION public.prevent_ledger_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.can_force_delete() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Ledger rows cannot be deleted. Record a reversal entry instead.';
  END IF;
  RAISE EXCEPTION 'Ledger rows cannot be edited. Record a reversal entry instead.';
END;
$function$;

CREATE OR REPLACE FUNCTION public.prevent_stage_movement_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.can_force_delete() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Ledger rows cannot be deleted. Record a reversal entry instead.';
  END IF;

  IF COALESCE(current_setting('app.finishing_rpc', true), '') = 'true'
     AND OLD.movement_source = 'manual'
     AND OLD.order_id IS NULL
     AND OLD.allocation_id IS NULL
     AND OLD.created_at = transaction_timestamp()
     AND NEW.movement_source IN ('outward_coating_send', 'outward_coating_forward', 'order_coating_scrap')
     AND NEW.id = OLD.id
     AND NEW.batch_id = OLD.batch_id
     AND NEW.from_stage_id = OLD.from_stage_id
     AND NEW.to_stage_id = OLD.to_stage_id
     AND NEW.qty_moved = OLD.qty_moved
     AND NEW.moved_on = OLD.moved_on
     AND NEW.variant_name IS NOT DISTINCT FROM OLD.variant_name
     AND NEW.color IS NOT DISTINCT FROM OLD.color
     AND NEW.printing_design IS NOT DISTINCT FROM OLD.printing_design
     AND NEW.cap_name IS NOT DISTINCT FROM OLD.cap_name
     AND NEW.atomizer_name IS NOT DISTINCT FROM OLD.atomizer_name
     AND NEW.box_name IS NOT DISTINCT FROM OLD.box_name
     AND NEW.cap_item_id IS NOT DISTINCT FROM OLD.cap_item_id
     AND NEW.atomizer_item_id IS NOT DISTINCT FROM OLD.atomizer_item_id
     AND NEW.box_item_id IS NOT DISTINCT FROM OLD.box_item_id
     AND NEW.cap_qty_used IS NOT DISTINCT FROM OLD.cap_qty_used
     AND NEW.atomizer_qty_used IS NOT DISTINCT FROM OLD.atomizer_qty_used
     AND NEW.box_qty_used IS NOT DISTINCT FROM OLD.box_qty_used
     AND NEW.coloring_vendor_id IS NOT DISTINCT FROM OLD.coloring_vendor_id
     AND NEW.image_url IS NOT DISTINCT FROM OLD.image_url
     AND NEW.remarks IS NOT DISTINCT FROM OLD.remarks
     AND NEW.done_by IS NOT DISTINCT FROM OLD.done_by
     AND NEW.created_by_user_id IS NOT DISTINCT FROM OLD.created_by_user_id
     AND NEW.created_at = OLD.created_at THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Ledger rows cannot be edited. Record a reversal entry instead.';
END;
$function$;

CREATE OR REPLACE FUNCTION public.allow_empty_batch_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_is_reverting boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Prevent altering immutable financial and intake ledger columns
    IF NEW.qty_received <> OLD.qty_received
       OR NEW.item_id <> OLD.item_id
       OR NEW.supplier_id <> OLD.supplier_id
       OR NEW.received_on <> OLD.received_on
       OR NEW.id <> OLD.id THEN
      RAISE EXCEPTION 'Core batch ledger quantities, item, supplier, and received date cannot be edited. The batch is the source of truth for its intake quantity.';
    END IF;
    -- Non-financial metadata updates are permitted
    RETURN NEW;
  END IF;

  IF public.can_force_delete() THEN
    RETURN OLD;
  END IF;

  -- Check if deletion is part of an authorized atomic reversal RPC
  v_is_reverting := (current_setting('app.reverting_allocation', true) = 'true');

  -- DELETE: Block if batch has moved, been dispatched, or has inter-batch allocations
  IF EXISTS (SELECT 1 FROM stage_movements sm WHERE sm.batch_id = OLD.id)
     OR EXISTS (SELECT 1 FROM dispatches d WHERE d.batch_id = OLD.id)
     OR EXISTS (SELECT 1 FROM batch_allocations ba WHERE ba.source_batch_id = OLD.id OR ba.destination_batch_id = OLD.id) THEN
    RAISE EXCEPTION 'This batch has movements, dispatches, or allocation history and cannot be deleted. The ledger keeps history — record a reversal entry instead.';
  END IF;

  -- If NOT reverting via RPC, strictly guard against manual/external SQL deletions
  IF NOT v_is_reverting THEN
    IF EXISTS (
      SELECT 1 FROM material_allocations
      WHERE inward_batch_id = OLD.id AND status = 'received'
    ) OR (
      OLD.allocation_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM material_allocations
        WHERE id = OLD.allocation_id AND status = 'received'
      )
    ) THEN
      RAISE EXCEPTION 'Cannot delete batch %: it is actively linked to a Production Order BOM allocation. Revert the allocation in the Order/Vendor portal instead.',
        OLD.batch_no;
    END IF;
  END IF;

  RETURN OLD;
END;
$function$;

CREATE OR REPLACE FUNCTION public.allow_unconsumed_receipt_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_available_stock integer;
  v_is_reverting boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Stock receipt details cannot be edited. Record an adjustment entry instead.';
  END IF;

  IF public.can_force_delete() THEN
    RETURN OLD;
  END IF;

  -- Check if deletion is part of an authorized atomic reversal RPC
  v_is_reverting := (current_setting('app.reverting_allocation', true) = 'true');

  -- If NOT reverting via RPC, strictly guard against manual/external SQL deletions
  IF NOT v_is_reverting THEN
    IF EXISTS (
      SELECT 1 FROM material_allocations
      WHERE receipt_id = OLD.id AND status = 'received'
    ) OR (
      OLD.allocation_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM material_allocations
        WHERE id = OLD.allocation_id AND status = 'received'
      )
    ) THEN
      RAISE EXCEPTION 'Cannot delete stock receipt: it is actively linked to a Production Order BOM allocation. Revert the allocation in the Order/Vendor portal instead.';
    END IF;
  END IF;

  -- If receipt was created from a material allocation, verify downstream consumption
  IF OLD.allocation_id IS NOT NULL
     OR OLD.order_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM material_allocations WHERE receipt_id = OLD.id) THEN

    SELECT COALESCE(available_stock, 0) INTO v_available_stock
    FROM v_component_stock
    WHERE item_id = OLD.item_id;

    v_available_stock := COALESCE(v_available_stock, 0);

    IF v_available_stock < OLD.qty THEN
      RAISE EXCEPTION 'Cannot delete stock receipt: % units of item % have already been consumed in factory production.',
        (OLD.qty - v_available_stock), OLD.item_id;
    END IF;

    RETURN OLD;
  END IF;

  -- For direct manual receipts with no order connection, reject deletion
  RAISE EXCEPTION 'Manual inventory stock receipts cannot be deleted. Record a reversal or scrap entry instead.';
END;
$function$;

CREATE OR REPLACE FUNCTION public.prevent_received_allocation_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF public.can_force_delete() THEN
    RETURN OLD;
  END IF;

  IF OLD.status = 'received' OR OLD.inward_batch_id IS NOT NULL OR OLD.receipt_id IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot delete BOM allocation % for %: it has already been received into inventory. Revert the allocation to pending first before deleting.',
      OLD.id, OLD.component_name;
  END IF;

  IF EXISTS (SELECT 1 FROM public.finishing_receipts fr WHERE fr.allocation_id = OLD.id) THEN
    RAISE EXCEPTION 'Cannot delete Coating allocation % for %: it has coating ledger history in finishing_receipts.',
      OLD.id, OLD.component_name;
  END IF;

  RETURN OLD;
END;
$function$;

CREATE OR REPLACE FUNCTION public.guard_order_batch_details()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order_status text;
  v_elem jsonb;
  v_variant text;
  v_qty_text text;
  v_qty integer;
  v_total_qty bigint := 0;
  v_normalized_variants jsonb := '[]'::jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.can_force_delete() THEN
      RETURN OLD;
    END IF;

    SELECT status INTO v_order_status
    FROM public.production_orders
    WHERE id = OLD.order_id;

    -- Allow parent ON DELETE CASCADE after parent production_orders row is removed
    IF NOT FOUND THEN
      RETURN OLD;
    END IF;

    IF v_order_status IN ('completed', 'cancelled') THEN
      RAISE EXCEPTION 'Cannot delete batch details for archived order (%).', v_order_status
        USING ERRCODE = '42501';
    END IF;

    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Allow auth.users ON DELETE SET NULL on updated_by_user_id even on archived orders
    IF NEW.id = OLD.id
       AND NEW.order_id = OLD.order_id
       AND NEW.sort_order = OLD.sort_order
       AND NEW.fragrance_name = OLD.fragrance_name
       AND NEW.party_name IS NOT DISTINCT FROM OLD.party_name
       AND NEW.variants IS NOT DISTINCT FROM OLD.variants
       AND NEW.total_qty = OLD.total_qty
       AND NEW.updated_by IS NOT DISTINCT FROM OLD.updated_by
       AND NEW.updated_at = OLD.updated_at
       AND NEW.created_at = OLD.created_at
       AND OLD.updated_by_user_id IS NOT NULL
       AND NEW.updated_by_user_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.updated_by_user_id) THEN
      RETURN NEW;
    END IF;
  END IF;

  SELECT status INTO v_order_status
  FROM public.production_orders
  WHERE id = CASE WHEN TG_OP = 'UPDATE' THEN OLD.order_id ELSE NEW.order_id END;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parent production order does not exist.'
      USING ERRCODE = '42501';
  END IF;

  IF v_order_status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'Cannot modify batch details for archived order (%).', v_order_status
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    NEW.id := OLD.id;
    NEW.order_id := OLD.order_id;
    NEW.created_at := OLD.created_at;
  END IF;

  NEW.fragrance_name := trim(COALESCE(NEW.fragrance_name, ''));
  IF char_length(NEW.fragrance_name) = 0 OR char_length(NEW.fragrance_name) > 120 THEN
    RAISE EXCEPTION 'Fragrance name must be between 1 and 120 characters.'
      USING ERRCODE = '23514';
  END IF;

  NEW.party_name := NULLIF(trim(COALESCE(NEW.party_name, '')), '');
  IF NEW.party_name IS NOT NULL AND char_length(NEW.party_name) > 120 THEN
    RAISE EXCEPTION 'Party name cannot exceed 120 characters.'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.variants IS NULL OR jsonb_typeof(NEW.variants) <> 'array' OR jsonb_array_length(NEW.variants) < 1 THEN
    RAISE EXCEPTION 'At least one variant and quantity entry is required.'
      USING ERRCODE = '23514';
  END IF;

  FOR v_elem IN SELECT value FROM jsonb_array_elements(NEW.variants)
  LOOP
    IF jsonb_typeof(v_elem) <> 'object' THEN
      RAISE EXCEPTION 'Each variant entry must be a JSON object.'
        USING ERRCODE = '23514';
    END IF;

    v_variant := trim(COALESCE(v_elem->>'variant', ''));
    IF char_length(v_variant) = 0 OR char_length(v_variant) > 60 THEN
      RAISE EXCEPTION 'Variant label must be between 1 and 60 characters.'
        USING ERRCODE = '23514';
    END IF;

    IF jsonb_typeof(v_elem->'qty') <> 'number' THEN
      RAISE EXCEPTION 'Variant quantity must be a positive integer.'
        USING ERRCODE = '23514';
    END IF;

    v_qty_text := v_elem->>'qty';
    IF v_qty_text !~ '^[1-9][0-9]{0,7}$' THEN
      RAISE EXCEPTION 'Variant quantity must be a positive integer between 1 and 99,999,999.'
        USING ERRCODE = '23514';
    END IF;

    v_qty := v_qty_text::integer;
    v_total_qty := v_total_qty + v_qty;
    IF v_total_qty > 2147483647 THEN
      RAISE EXCEPTION 'Total batch quantity exceeds supported integer range.'
        USING ERRCODE = '22003';
    END IF;

    v_normalized_variants := v_normalized_variants || jsonb_build_array(
      jsonb_build_object('variant', v_variant, 'qty', v_qty)
    );
  END LOOP;

  NEW.variants := v_normalized_variants;
  NEW.total_qty := v_total_qty::integer;
  NEW.updated_at := now();

  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by_user_id := auth.uid();
    NEW.updated_by := COALESCE(
      (SELECT NULLIF(trim(display_name), '') FROM public.user_profiles WHERE id = auth.uid() LIMIT 1),
      'Authenticated Operator'
    );
  ELSE
    NEW.updated_by_user_id := NULL;
    NEW.updated_by := COALESCE(NULLIF(trim(NEW.updated_by), ''), 'System SQL');
  END IF;

  RETURN NEW;
END;
$function$;

-- 5. Atomic cascading force-delete RPC across all 17 public tables
CREATE OR REPLACE FUNCTION public.admin_force_delete_record(
  p_table_name text,
  p_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_counts jsonb := '{}'::jsonb;
  v_row_count integer := 0;
  v_child_id uuid;
  v_finishing_deleted integer := 0;
  v_dispatches_deleted integer := 0;
  v_movements_deleted integer := 0;
  v_batches_deleted integer := 0;
  v_orders_deleted integer := 0;
BEGIN
  IF NOT public.can_force_delete() THEN
    RAISE EXCEPTION 'Permission denied: force-delete privilege is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_id IS NULL THEN
    RAISE EXCEPTION 'Record id is required.'
      USING ERRCODE = '22023';
  END IF;

  CASE p_table_name
    WHEN 'batch_allocations' THEN
      DELETE FROM public.batch_allocations WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    WHEN 'bom_categories' THEN
      DELETE FROM public.bom_categories WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    WHEN 'dispatches' THEN
      DELETE FROM public.dispatches WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    WHEN 'finishing_receipts' THEN
      DELETE FROM public.finishing_receipts WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    WHEN 'follow_up_stages' THEN
      DELETE FROM public.follow_up_stages WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    WHEN 'item_stock_receipts' THEN
      DELETE FROM public.item_stock_receipts WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    WHEN 'order_batch_details' THEN
      DELETE FROM public.order_batch_details WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    WHEN 'order_follow_up_steps' THEN
      DELETE FROM public.order_follow_up_steps WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    WHEN 'stage_movements' THEN
      DELETE FROM public.stage_movements WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    WHEN 'user_profiles' THEN
      DELETE FROM public.user_profiles WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    WHEN 'material_allocations' THEN
      DELETE FROM public.finishing_receipts WHERE allocation_id = p_id;
      GET DIAGNOSTICS v_finishing_deleted = ROW_COUNT;
      v_counts := v_counts || jsonb_build_object('finishing_receipts', v_finishing_deleted);

      DELETE FROM public.material_allocations WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    WHEN 'inward_batches' THEN
      DELETE FROM public.finishing_receipts WHERE batch_id = p_id;
      GET DIAGNOSTICS v_finishing_deleted = ROW_COUNT;
      DELETE FROM public.dispatches WHERE batch_id = p_id;
      GET DIAGNOSTICS v_dispatches_deleted = ROW_COUNT;
      DELETE FROM public.stage_movements WHERE batch_id = p_id;
      GET DIAGNOSTICS v_movements_deleted = ROW_COUNT;
      v_counts := v_counts || jsonb_build_object(
        'finishing_receipts', v_finishing_deleted,
        'dispatches', v_dispatches_deleted,
        'stage_movements', v_movements_deleted
      );

      DELETE FROM public.inward_batches WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    WHEN 'production_orders' THEN
      DELETE FROM public.finishing_receipts WHERE order_id = p_id;
      GET DIAGNOSTICS v_finishing_deleted = ROW_COUNT;
      v_counts := v_counts || jsonb_build_object('finishing_receipts', v_finishing_deleted);

      DELETE FROM public.production_orders WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    WHEN 'clients' THEN
      FOR v_child_id IN SELECT id FROM public.production_orders WHERE client_id = p_id LOOP
        PERFORM public.admin_force_delete_record('production_orders', v_child_id);
        v_orders_deleted := v_orders_deleted + 1;
      END LOOP;
      v_counts := v_counts || jsonb_build_object('production_orders', v_orders_deleted);

      DELETE FROM public.clients WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    WHEN 'items' THEN
      DELETE FROM public.dispatches WHERE box_item_id = p_id;
      GET DIAGNOSTICS v_dispatches_deleted = ROW_COUNT;
      DELETE FROM public.stage_movements
      WHERE cap_item_id = p_id OR atomizer_item_id = p_id OR box_item_id = p_id;
      GET DIAGNOSTICS v_movements_deleted = ROW_COUNT;

      FOR v_child_id IN
        SELECT id FROM public.inward_batches
        WHERE item_id = p_id OR cap_item_id = p_id OR atomizer_item_id = p_id OR box_item_id = p_id
      LOOP
        PERFORM public.admin_force_delete_record('inward_batches', v_child_id);
        v_batches_deleted := v_batches_deleted + 1;
      END LOOP;

      v_counts := v_counts || jsonb_build_object(
        'dispatches', v_dispatches_deleted,
        'stage_movements', v_movements_deleted,
        'inward_batches', v_batches_deleted
      );

      DELETE FROM public.items WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    WHEN 'suppliers' THEN
      DELETE FROM public.finishing_receipts WHERE vendor_id = p_id;
      GET DIAGNOSTICS v_finishing_deleted = ROW_COUNT;

      FOR v_child_id IN SELECT id FROM public.inward_batches WHERE supplier_id = p_id LOOP
        PERFORM public.admin_force_delete_record('inward_batches', v_child_id);
        v_batches_deleted := v_batches_deleted + 1;
      END LOOP;

      v_counts := v_counts || jsonb_build_object(
        'finishing_receipts', v_finishing_deleted,
        'inward_batches', v_batches_deleted
      );

      DELETE FROM public.suppliers WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    WHEN 'stages' THEN
      DELETE FROM public.finishing_receipts WHERE stage_id = p_id;
      GET DIAGNOSTICS v_finishing_deleted = ROW_COUNT;
      DELETE FROM public.stage_movements WHERE from_stage_id = p_id OR to_stage_id = p_id;
      GET DIAGNOSTICS v_movements_deleted = ROW_COUNT;
      v_counts := v_counts || jsonb_build_object(
        'finishing_receipts', v_finishing_deleted,
        'stage_movements', v_movements_deleted
      );

      DELETE FROM public.stages WHERE id = p_id;
      GET DIAGNOSTICS v_row_count = ROW_COUNT;

    ELSE
      RAISE EXCEPTION 'Unsupported table "%" for admin_force_delete_record.', p_table_name
        USING ERRCODE = '22023';
  END CASE;

  RAISE LOG 'admin_force_delete_record by % on %.% (deleted=%, cascade=%)',
    auth.uid(), p_table_name, p_id, v_row_count, v_counts;

  RETURN jsonb_build_object(
    'success', true,
    'table', p_table_name,
    'id', p_id,
    'deleted', v_row_count,
    'cascaded', v_counts
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_force_delete_record(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_force_delete_record(text, uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
