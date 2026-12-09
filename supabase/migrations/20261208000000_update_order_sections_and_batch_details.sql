-- ============================================================
-- Migration: 20261208000000_update_order_sections_and_batch_details.sql
-- Description:
--   1. Preserve non-empty custom_message notes from removed follow-up steps
--      onto production_orders.notes before deletion.
--   2. Remove 6 deprecated follow-up steps (bottle_colour_order_status,
--      bottle_printing_status, cap_status, card_design_status,
--      card_order_status, sticker_order_status) and any legacy 15-step leftovers.
--   3. Upsert the canonical 9 follow-up stages (including
--      sticker_dimension_to_party and sticker_design_received) with aligned
--      group_name and sequential sort_order 1..9.
--   4. Backfill new sticker follow-up steps for non-cancelled orders and
--      sync sort_order / group_name / label on existing steps without
--      clobbering audit metadata.
--   5. Create normalized public.order_batch_details table with cascade-safe
--      and user-delete-safe guard trigger, active-order RBAC RLS, Realtime
--      publication, and repeat_production_order() cloning.
-- ============================================================

-- 1. Preserve any non-empty custom_message notes on removed follow-up steps
DO $$
DECLARE
  v_rec RECORD;
BEGIN
  FOR v_rec IN
    SELECT
      s.order_id,
      string_agg(
        format('%s: %s', s.label, trim(s.custom_message)),
        E'\n' ORDER BY s.sort_order ASC, s.step_key ASC
      ) AS archived_notes
    FROM public.order_follow_up_steps s
    WHERE s.step_key IN (
      'box_order_status',
      'bottle_order_status',
      'bottle_colour_order_status',
      'bottle_printing_status',
      'cap_status',
      'card_design_status',
      'card_order_status',
      'sticker_order_status'
    )
      AND NULLIF(trim(s.custom_message), '') IS NOT NULL
    GROUP BY s.order_id
  LOOP
    UPDATE public.production_orders po
    SET notes = CASE
      WHEN po.notes IS NULL OR trim(po.notes) = '' THEN
        '[Archived Follow-Up Notes]' || E'\n' || v_rec.archived_notes
      WHEN position('[Archived Follow-Up Notes]' in po.notes) > 0 THEN
        po.notes
      ELSE
        po.notes || E'\n\n[Archived Follow-Up Notes]\n' || v_rec.archived_notes
    END
    WHERE po.id = v_rec.order_id;
  END LOOP;
END;
$$;

-- 2. Remove deprecated stages and order steps
DELETE FROM public.follow_up_stages
WHERE step_key IN (
  'box_order_status',
  'bottle_order_status',
  'bottle_colour_order_status',
  'bottle_printing_status',
  'cap_status',
  'card_design_status',
  'card_order_status',
  'sticker_order_status'
);

DELETE FROM public.order_follow_up_steps
WHERE step_key IN (
  'box_order_status',
  'bottle_order_status',
  'bottle_colour_order_status',
  'bottle_printing_status',
  'cap_status',
  'card_design_status',
  'card_order_status',
  'sticker_order_status'
);

-- 3. Upsert canonical 9 follow-up stages
INSERT INTO public.follow_up_stages (step_key, label, group_name, sort_order, party_type, is_active)
VALUES
  ('order_confirmed', 'Order Confirmed', 'Order Confirmation', 1, 'client', true),
  ('box_keyline_received', 'Box Keyline Received', 'Box & Keyline', 2, 'vendor', true),
  ('box_keyline_sent_to_party', 'Send Box Keyline to Party', 'Box & Keyline', 3, 'client', true),
  ('box_design_received', 'Box Design Received', 'Box & Keyline', 4, 'client', true),
  ('bottle_colour_approval', 'Bottle Colour Approval', 'Bottles & Bottle Finish', 5, 'client', true),
  ('bottle_design_status', 'Bottle Design Status', 'Bottles & Bottle Finish', 6, 'client', true),
  ('bottle_printing_positive', 'Bottle Printing (+Positive)', 'Bottles & Bottle Finish', 7, 'internal', true),
  ('sticker_dimension_to_party', 'Sticker Dimension to Party', 'Sticker & Labels', 8, 'client', true),
  ('sticker_design_received', 'Sticker Design Received', 'Sticker & Labels', 9, 'client', true)
ON CONFLICT (step_key) DO UPDATE
SET
  label = EXCLUDED.label,
  group_name = EXCLUDED.group_name,
  sort_order = EXCLUDED.sort_order,
  party_type = EXCLUDED.party_type,
  is_active = EXCLUDED.is_active;

-- 4. Backfill missing active canonical steps (e.g. new sticker steps) on non-cancelled orders
INSERT INTO public.order_follow_up_steps (
  order_id,
  step_key,
  label,
  group_name,
  sort_order,
  party_type,
  status,
  custom_message,
  updated_by,
  updated_by_user_id
)
SELECT
  po.id,
  s.step_key,
  s.label,
  s.group_name,
  s.sort_order,
  s.party_type,
  'pending',
  NULL,
  NULL,
  NULL
FROM public.production_orders po
CROSS JOIN public.follow_up_stages s
WHERE po.status <> 'cancelled'
  AND s.is_active = true
ON CONFLICT (order_id, step_key) DO NOTHING;

-- 5. Sync sort_order, group_name, and label on existing steps preserving audit metadata
ALTER TABLE public.order_follow_up_steps DISABLE TRIGGER trg_update_order_follow_up_step_audit;

UPDATE public.order_follow_up_steps AS o
SET
  sort_order = s.sort_order,
  group_name = s.group_name,
  label = s.label
FROM public.follow_up_stages AS s
WHERE o.step_key = s.step_key
  AND (
    o.sort_order IS DISTINCT FROM s.sort_order
    OR o.group_name IS DISTINCT FROM s.group_name
    OR o.label IS DISTINCT FROM s.label
  );

ALTER TABLE public.order_follow_up_steps ENABLE TRIGGER trg_update_order_follow_up_step_audit;

-- 6. Create normalized Section 6 Batch Details table
CREATE TABLE IF NOT EXISTS public.order_batch_details (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.production_orders(id) ON DELETE CASCADE,
  sort_order integer NOT NULL DEFAULT 1,
  fragrance_name text NOT NULL CHECK (char_length(trim(fragrance_name)) > 0 AND char_length(fragrance_name) <= 120),
  party_name text CHECK (party_name IS NULL OR char_length(party_name) <= 120),
  variants jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(variants) = 'array' AND jsonb_array_length(variants) >= 1),
  total_qty integer NOT NULL DEFAULT 0 CHECK (total_qty >= 0),
  updated_by text,
  updated_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_batch_details_order_sort
  ON public.order_batch_details(order_id, sort_order ASC, created_at ASC);

-- 7. Trigger guard for order_batch_details (RBAC, archive lock, cascade & user-delete exemptions, variant validation)
CREATE OR REPLACE FUNCTION public.guard_order_batch_details()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
$$;

REVOKE ALL ON FUNCTION public.guard_order_batch_details() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_order_batch_details_guard ON public.order_batch_details;
CREATE TRIGGER trg_order_batch_details_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.order_batch_details
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_order_batch_details();

-- 8. Row Level Security & Grants for order_batch_details
ALTER TABLE public.order_batch_details ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.order_batch_details FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.order_batch_details TO authenticated;

DROP POLICY IF EXISTS "order_batch_details_select_authenticated" ON public.order_batch_details;
DROP POLICY IF EXISTS "order_batch_details_editor_insert" ON public.order_batch_details;
DROP POLICY IF EXISTS "order_batch_details_editor_update" ON public.order_batch_details;
DROP POLICY IF EXISTS "order_batch_details_editor_delete" ON public.order_batch_details;

CREATE POLICY "order_batch_details_select_authenticated"
  ON public.order_batch_details
  FOR SELECT TO authenticated
  USING (true);

CREATE POLICY "order_batch_details_editor_insert"
  ON public.order_batch_details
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

CREATE POLICY "order_batch_details_editor_update"
  ON public.order_batch_details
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

CREATE POLICY "order_batch_details_editor_delete"
  ON public.order_batch_details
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

-- 9. Realtime publication
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'order_batch_details'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.order_batch_details;
    END IF;
  END IF;
END;
$$;

-- 10. Update repeat_production_order(uuid) to clone order_batch_details deterministically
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
