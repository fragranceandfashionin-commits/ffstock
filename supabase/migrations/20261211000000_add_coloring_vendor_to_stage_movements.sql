-- ============================================================
-- Migration: Add Coloring Vendor Tracking to stage_movements
-- Adds coloring_vendor_id (FK -> suppliers) and coloring_vendor_name,
-- fixes _assert_stage_movement_caller_rbac stages.sequence_no reference,
-- and updates atomic movement RPCs to persist coloring vendor metadata.
-- Idempotent: safe to run multiple times.
-- ============================================================

-- 1. Add coloring vendor columns & partial index to public.stage_movements
ALTER TABLE public.stage_movements
  ADD COLUMN IF NOT EXISTS coloring_vendor_id uuid REFERENCES public.suppliers(id) ON DELETE SET NULL;

ALTER TABLE public.stage_movements
  ADD COLUMN IF NOT EXISTS coloring_vendor_name text;

CREATE INDEX IF NOT EXISTS stage_movements_coloring_vendor_id_idx
  ON public.stage_movements(coloring_vendor_id)
  WHERE coloring_vendor_id IS NOT NULL;

-- 2. Fix existing RBAC helper bug (stages uses sequence_no, not sequence_order)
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

  SELECT sequence_no INTO v_from_seq FROM public.stages WHERE id = p_from_stage_id;
  SELECT sequence_no INTO v_to_seq FROM public.stages WHERE id = p_to_stage_id;

  IF v_from_seq IS NULL OR v_to_seq IS NULL THEN
    RAISE EXCEPTION 'Invalid stage reference for movement.';
  END IF;

  IF NOT public.is_operator_transition_allowed(v_role, v_from_seq, v_to_seq) THEN
    RAISE EXCEPTION 'Access Denied: Operator role "%" is not authorized to transition batches from stage sequence % to %.',
      v_role, v_from_seq, v_to_seq
      USING ERRCODE = '42501';
  END IF;

  IF p_scrap_stage_id IS NOT NULL THEN
    SELECT sequence_no INTO v_scrap_seq FROM public.stages WHERE id = p_scrap_stage_id;
    IF v_scrap_seq IS NOT NULL AND NOT public.is_operator_transition_allowed(v_role, v_from_seq, v_scrap_seq) THEN
      RAISE EXCEPTION 'Access Denied: Operator role "%" is not authorized to record scrap from stage sequence %.',
        v_role, v_from_seq
        USING ERRCODE = '42501';
    END IF;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._assert_stage_movement_caller_rbac(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

-- 3. Drop old RPC signatures before recreating with trailing DEFAULT NULL parameters
DROP FUNCTION IF EXISTS public.execute_multi_batch_stage_movement(
  jsonb, uuid, uuid, date, text, text, text, text, text, text,
  uuid, uuid, uuid, text, text, jsonb, text, uuid
);

DROP FUNCTION IF EXISTS public.record_split_movement_and_scrap(
  uuid, uuid, uuid, integer, integer, text, uuid, text, text, text,
  text, text, text, uuid, uuid, uuid, integer, integer, integer, text, text, date
);

DROP FUNCTION IF EXISTS public.record_split_movement_and_scrap(
  uuid, uuid, uuid, integer, integer, text, uuid, text, text, text,
  text, text, uuid, uuid, uuid, integer, integer, integer, text, text, date
);

-- 4. Recreate execute_multi_batch_stage_movement with coloring vendor support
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
  p_scrap_stage_id uuid DEFAULT NULL,
  p_coloring_vendor_id uuid DEFAULT NULL,
  p_coloring_vendor_name text DEFAULT NULL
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
      cap_qty_used, atomizer_qty_used, box_qty_used,
      coloring_vendor_id, coloring_vendor_name, remarks, done_by
    ) VALUES (
      v_batch_id, p_from_stage_id, p_to_stage_id, v_split_qty, COALESCE(p_moved_on, current_date),
      p_variant_name, p_color, p_printing_design, p_cap_name, p_atomizer_name,
      p_box_name, p_cap_item_id, p_atomizer_item_id, p_box_item_id,
      CASE WHEN p_cap_item_id IS NOT NULL THEN v_split_qty ELSE NULL END,
      CASE WHEN p_atomizer_item_id IS NOT NULL THEN v_split_qty ELSE NULL END,
      CASE WHEN p_box_item_id IS NOT NULL THEN v_split_qty ELSE NULL END,
      p_coloring_vendor_id, NULLIF(trim(COALESCE(p_coloring_vendor_name, '')), ''),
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

REVOKE ALL ON FUNCTION public.execute_multi_batch_stage_movement(
  jsonb, uuid, uuid, date, text, text, text, text, text, text,
  uuid, uuid, uuid, text, text, jsonb, text, uuid, uuid, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.execute_multi_batch_stage_movement(
  jsonb, uuid, uuid, date, text, text, text, text, text, text,
  uuid, uuid, uuid, text, text, jsonb, text, uuid, uuid, text
) TO authenticated;

-- 5. Recreate record_split_movement_and_scrap with coloring vendor support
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
  p_moved_on date DEFAULT current_date,
  p_coloring_vendor_id uuid DEFAULT NULL,
  p_coloring_vendor_name text DEFAULT NULL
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
      cap_qty_used, atomizer_qty_used, box_qty_used,
      coloring_vendor_id, coloring_vendor_name, remarks, done_by
    ) VALUES (
      p_batch_id, p_from_stage_id, p_to_stage_id, p_qty_forward, COALESCE(p_moved_on, current_date),
      p_variant_name, p_cap_name, p_atomizer_name, p_box_name, p_color, p_printing_design,
      p_cap_item_id, p_atomizer_item_id, p_box_item_id,
      p_cap_qty_used, p_atomizer_qty_used, p_box_qty_used,
      p_coloring_vendor_id, NULLIF(trim(COALESCE(p_coloring_vendor_name, '')), ''),
      p_remarks, p_done_by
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

REVOKE ALL ON FUNCTION public.record_split_movement_and_scrap(
  uuid, uuid, uuid, integer, integer, text, uuid, text, text, text,
  text, text, text, uuid, uuid, uuid, integer, integer, integer, text, text, date, uuid, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_split_movement_and_scrap(
  uuid, uuid, uuid, integer, integer, text, uuid, text, text, text,
  text, text, text, uuid, uuid, uuid, integer, integer, integer, text, text, date, uuid, text
) TO authenticated;

-- 6. Update record_multi_variant_movements to persist per-variant coloring vendor fields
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
        coloring_vendor_id, coloring_vendor_name,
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
        (NULLIF(v_elem->>'coloring_vendor_id', ''))::uuid,
        NULLIF(trim(COALESCE(v_elem->>'coloring_vendor_name', '')), ''),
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

REVOKE ALL ON FUNCTION public.record_multi_variant_movements(
  uuid, uuid, uuid, jsonb, integer, text, uuid, text, text, date
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_multi_variant_movements(
  uuid, uuid, uuid, jsonb, integer, text, uuid, text, text, date
) TO authenticated;

NOTIFY pgrst, 'reload schema';
