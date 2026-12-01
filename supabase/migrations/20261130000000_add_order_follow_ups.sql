-- ============================================================
-- Migration: 20261130000000_add_order_follow_ups.sql
-- Description:
--   1. Harden user_profiles RLS (fix self-escalation vulnerability) + role helpers
--   2. Master catalog: public.follow_up_stages (15 canonical steps)
--   3. Per-order steps: public.order_follow_up_steps + indexes
--   4. SECURITY DEFINER BEFORE UPDATE trigger (column locks, anti-spoofing, SQL attribution)
--   5. SECURITY DEFINER init_order_follow_up(uuid) RPC + AFTER INSERT/UPDATE trigger + backfill
--   6. Strict RLS & grants (revoke direct INSERT/DELETE, active-order guard)
--   7. Add order_follow_up_steps & production_orders to supabase_realtime
-- ============================================================

-- 1. Helper Functions for Server-Side RBAC
CREATE OR REPLACE FUNCTION public.get_my_user_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.user_profiles WHERE id = auth.uid() AND is_active = true LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_follow_up_editor()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.get_my_user_role() IN ('admin', 'vendor_manager'), false);
$$;

REVOKE ALL ON FUNCTION public.get_my_user_role() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_follow_up_editor() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_user_role() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_follow_up_editor() TO authenticated;

-- 2. Harden user_profiles Write Policies (prevent non-admin self-promotion)
REVOKE INSERT, UPDATE, DELETE ON public.user_profiles FROM anon;

DROP POLICY IF EXISTS "admin_manage_user_profiles" ON public.user_profiles;
DROP POLICY IF EXISTS "admin_insert_user_profiles" ON public.user_profiles;
DROP POLICY IF EXISTS "admin_update_user_profiles" ON public.user_profiles;
DROP POLICY IF EXISTS "admin_delete_user_profiles" ON public.user_profiles;

CREATE POLICY "admin_insert_user_profiles" ON public.user_profiles
  FOR INSERT TO authenticated
  WITH CHECK (public.get_my_user_role() = 'admin');

CREATE POLICY "admin_update_user_profiles" ON public.user_profiles
  FOR UPDATE TO authenticated
  USING (public.get_my_user_role() = 'admin')
  WITH CHECK (public.get_my_user_role() = 'admin');

CREATE POLICY "admin_delete_user_profiles" ON public.user_profiles
  FOR DELETE TO authenticated
  USING (public.get_my_user_role() = 'admin');

-- 3. Master Catalog: follow_up_stages
CREATE TABLE IF NOT EXISTS public.follow_up_stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  step_key text NOT NULL UNIQUE CHECK (char_length(trim(step_key)) > 0),
  label text NOT NULL CHECK (char_length(trim(label)) > 0),
  group_name text NOT NULL CHECK (char_length(trim(group_name)) > 0),
  sort_order integer NOT NULL DEFAULT 0,
  party_type text NOT NULL DEFAULT 'internal' CHECK (party_type IN ('client', 'vendor', 'internal')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.follow_up_stages (step_key, label, group_name, sort_order, party_type, is_active)
VALUES
  ('order_confirmed', 'Order Confirmed', 'Order & Box Keyline', 1, 'client', true),
  ('box_keyline_received', 'Box Keyline Received', 'Order & Box Keyline', 2, 'vendor', true),
  ('box_keyline_sent_to_party', 'Send Box Keyline to Party', 'Order & Box Keyline', 3, 'client', true),
  ('box_design_received', 'Box Design Received', 'Box & Bottle Orders', 4, 'client', true),
  ('box_order_status', 'Box Order Status', 'Box & Bottle Orders', 5, 'vendor', true),
  ('bottle_order_status', 'Bottle Order Status', 'Box & Bottle Orders', 6, 'vendor', true),
  ('bottle_colour_approval', 'Bottle Colour Approval', 'Bottle Colour & Printing', 7, 'client', true),
  ('bottle_colour_order_status', 'Bottle Colour Order Status', 'Bottle Colour & Printing', 8, 'vendor', true),
  ('bottle_design_status', 'Bottle Design Status', 'Bottle Colour & Printing', 9, 'client', true),
  ('bottle_printing_positive', 'Bottle Printing (+Positive)', 'Bottle Colour & Printing', 10, 'internal', true),
  ('bottle_printing_status', 'Bottle Printing Status', 'Bottle Colour & Printing', 11, 'vendor', true),
  ('cap_status', 'Cap Status', 'Caps, Cards & Stickers', 12, 'vendor', true),
  ('card_design_status', 'Card Design Status', 'Caps, Cards & Stickers', 13, 'client', true),
  ('card_order_status', 'Card Order Status', 'Caps, Cards & Stickers', 14, 'vendor', true),
  ('sticker_order_status', 'Sticker Order Status', 'Caps, Cards & Stickers', 15, 'vendor', true)
ON CONFLICT (step_key) DO UPDATE
SET
  label = EXCLUDED.label,
  group_name = EXCLUDED.group_name,
  sort_order = EXCLUDED.sort_order,
  party_type = EXCLUDED.party_type,
  is_active = EXCLUDED.is_active;

-- 4. Order Steps Table: order_follow_up_steps
CREATE TABLE IF NOT EXISTS public.order_follow_up_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.production_orders(id) ON DELETE CASCADE,
  step_key text NOT NULL CHECK (char_length(trim(step_key)) > 0),
  label text NOT NULL CHECK (char_length(trim(label)) > 0),
  group_name text NOT NULL DEFAULT 'General',
  sort_order integer NOT NULL DEFAULT 0,
  party_type text NOT NULL DEFAULT 'internal' CHECK (party_type IN ('client', 'vendor', 'internal')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('yes', 'no', 'pending')),
  custom_message text CHECK (custom_message IS NULL OR char_length(custom_message) <= 1000),
  updated_by text,
  updated_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, step_key)
);

CREATE INDEX IF NOT EXISTS idx_follow_up_steps_order_sort
  ON public.order_follow_up_steps(order_id, sort_order ASC);

CREATE INDEX IF NOT EXISTS idx_follow_up_steps_status
  ON public.order_follow_up_steps(status);

CREATE INDEX IF NOT EXISTS idx_follow_up_steps_key_status
  ON public.order_follow_up_steps(step_key, status);

-- 5. Audit Metadata & Structural Column-Protection Trigger
CREATE OR REPLACE FUNCTION public.update_order_follow_up_step_audit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Lock immutable structural columns
  NEW.id := OLD.id;
  NEW.order_id := OLD.order_id;
  NEW.step_key := OLD.step_key;
  NEW.label := OLD.label;
  NEW.group_name := OLD.group_name;
  NEW.sort_order := OLD.sort_order;
  NEW.party_type := OLD.party_type;
  NEW.created_at := OLD.created_at;

  -- Normalize blank custom messages to NULL
  NEW.custom_message := NULLIF(trim(NEW.custom_message), '');

  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.custom_message IS DISTINCT FROM OLD.custom_message THEN
    NEW.updated_at := now();

    IF auth.uid() IS NOT NULL THEN
      NEW.updated_by_user_id := auth.uid();
      NEW.updated_by := COALESCE(
        (SELECT NULLIF(trim(display_name), '') FROM public.user_profiles WHERE id = auth.uid() LIMIT 1),
        'Authenticated Operator'
      );
    ELSE
      NEW.updated_by_user_id := NULL;
      NEW.updated_by := COALESCE(
        NULLIF(trim(CASE WHEN NEW.updated_by IS DISTINCT FROM OLD.updated_by THEN NEW.updated_by ELSE NULL END), ''),
        'System SQL'
      );
    END IF;
  ELSE
    -- Metadata-only updates cannot spoof audit trail
    NEW.updated_at := OLD.updated_at;
    NEW.updated_by := OLD.updated_by;
    NEW.updated_by_user_id := OLD.updated_by_user_id;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.update_order_follow_up_step_audit() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_update_order_follow_up_step_audit ON public.order_follow_up_steps;
CREATE TRIGGER trg_update_order_follow_up_step_audit
  BEFORE UPDATE ON public.order_follow_up_steps
  FOR EACH ROW
  EXECUTE FUNCTION public.update_order_follow_up_step_audit();

-- 6. Idempotent Initialization RPC & Order Auto-Seed Trigger
CREATE OR REPLACE FUNCTION public.init_order_follow_up(p_order_id uuid)
RETURNS SETOF public.order_follow_up_steps
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_status text;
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

  -- Enforce caller RBAC before inspecting production_orders existence
  IF v_is_direct_client_call AND NOT public.is_follow_up_editor() THEN
    RAISE EXCEPTION 'Permission denied: active admin or vendor_manager role required'
      USING ERRCODE = '42501';
  END IF;

  SELECT status INTO v_order_status
  FROM public.production_orders
  WHERE id = p_order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production order % does not exist', p_order_id;
  END IF;

  IF v_is_direct_client_call AND v_order_status NOT IN ('planning', 'in_progress') THEN
    RAISE EXCEPTION 'Permission denied: cannot initialize follow-up steps for archived order %', p_order_id
      USING ERRCODE = '42501';
  END IF;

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
    p_order_id,
    s.step_key,
    s.label,
    s.group_name,
    s.sort_order,
    s.party_type,
    'pending',
    NULL,
    NULL,
    NULL
  FROM public.follow_up_stages s
  WHERE s.is_active = true
  ON CONFLICT (order_id, step_key) DO NOTHING;

  RETURN QUERY
  SELECT *
  FROM public.order_follow_up_steps
  WHERE order_id = p_order_id
  ORDER BY sort_order ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.init_order_follow_up(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.init_order_follow_up(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.trg_production_order_init_follow_up()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.status <> 'cancelled')
     OR (
       TG_OP = 'UPDATE'
       AND NEW.status IN ('planning', 'in_progress')
       AND OLD.status IS DISTINCT FROM NEW.status
       AND OLD.status IN ('cancelled', 'completed')
     ) THEN
    PERFORM public.init_order_follow_up(NEW.id);
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_production_order_init_follow_up() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_init_order_follow_up ON public.production_orders;
CREATE TRIGGER trg_init_order_follow_up
  AFTER INSERT OR UPDATE OF status ON public.production_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_production_order_init_follow_up();

-- 7. Idempotent Migration Backfill for Existing Non-Cancelled Orders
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

-- 8. Row-Level Security & Table Privileges
ALTER TABLE public.follow_up_stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_follow_up_steps ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON public.follow_up_stages, public.order_follow_up_steps TO anon, authenticated;

REVOKE INSERT, UPDATE, DELETE ON public.follow_up_stages FROM anon;
GRANT INSERT, UPDATE, DELETE ON public.follow_up_stages TO authenticated;

REVOKE INSERT, UPDATE, DELETE ON public.order_follow_up_steps FROM anon;
REVOKE INSERT, DELETE ON public.order_follow_up_steps FROM authenticated;
GRANT UPDATE ON public.order_follow_up_steps TO authenticated;

DROP POLICY IF EXISTS "follow_up_stages_select_all" ON public.follow_up_stages;
DROP POLICY IF EXISTS "follow_up_stages_admin_insert" ON public.follow_up_stages;
DROP POLICY IF EXISTS "follow_up_stages_admin_update" ON public.follow_up_stages;
DROP POLICY IF EXISTS "follow_up_stages_admin_delete" ON public.follow_up_stages;

CREATE POLICY "follow_up_stages_select_all" ON public.follow_up_stages
  FOR SELECT TO anon, authenticated
  USING (true);

CREATE POLICY "follow_up_stages_admin_insert" ON public.follow_up_stages
  FOR INSERT TO authenticated
  WITH CHECK (public.get_my_user_role() = 'admin');

CREATE POLICY "follow_up_stages_admin_update" ON public.follow_up_stages
  FOR UPDATE TO authenticated
  USING (public.get_my_user_role() = 'admin')
  WITH CHECK (public.get_my_user_role() = 'admin');

CREATE POLICY "follow_up_stages_admin_delete" ON public.follow_up_stages
  FOR DELETE TO authenticated
  USING (public.get_my_user_role() = 'admin');

DROP POLICY IF EXISTS "order_follow_up_steps_select_all" ON public.order_follow_up_steps;
DROP POLICY IF EXISTS "order_follow_up_steps_editor_update" ON public.order_follow_up_steps;

CREATE POLICY "order_follow_up_steps_select_all" ON public.order_follow_up_steps
  FOR SELECT TO anon, authenticated
  USING (true);

CREATE POLICY "order_follow_up_steps_editor_update" ON public.order_follow_up_steps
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

-- 9. Realtime Publication (order_follow_up_steps + production_orders)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'order_follow_up_steps'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.order_follow_up_steps;
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'production_orders'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.production_orders;
    END IF;
  END IF;
END;
$$;
