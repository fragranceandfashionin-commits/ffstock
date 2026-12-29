-- ============================================================
-- Migration: 20261229000000_orders_coating_outward_sync.sql
-- Purpose:
--   Sync Orders Color Coating BOM allocations with Outward Coloring stage
--   via an append-only `finishing_receipts` ledger, `v_finishing_lot_status`
--   view, scoped RBAC/split-brain trigger guards, and atomic RPCs.
--   Idempotent: safe to run multiple times.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Extend public.stage_movements (additive, nullable + indexes)
-- ------------------------------------------------------------
ALTER TABLE public.stage_movements
  ADD COLUMN IF NOT EXISTS order_id uuid REFERENCES public.production_orders(id) ON DELETE SET NULL;

ALTER TABLE public.stage_movements
  ADD COLUMN IF NOT EXISTS allocation_id uuid REFERENCES public.material_allocations(id) ON DELETE SET NULL;

ALTER TABLE public.stage_movements
  ADD COLUMN IF NOT EXISTS movement_source text NOT NULL DEFAULT 'manual';

ALTER TABLE public.stage_movements
  ADD COLUMN IF NOT EXISTS created_by_user_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.stage_movements'::regclass
      AND conname = 'stage_movements_movement_source_check'
  ) THEN
    ALTER TABLE public.stage_movements
      ADD CONSTRAINT stage_movements_movement_source_check
      CHECK (movement_source IN (
        'manual',
        'order_coating_send',
        'outward_coating_send',
        'order_coating_receive_print',
        'outward_coating_forward',
        'order_coating_scrap',
        'order_coating_reversal'
      ));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS stage_movements_order_id_idx
  ON public.stage_movements(order_id)
  WHERE order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS stage_movements_allocation_id_idx
  ON public.stage_movements(allocation_id)
  WHERE allocation_id IS NOT NULL;

-- ------------------------------------------------------------
-- 2. New append-only table: public.finishing_receipts
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.finishing_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.production_orders(id) ON DELETE RESTRICT,
  allocation_id uuid NOT NULL REFERENCES public.material_allocations(id) ON DELETE RESTRICT,
  batch_id uuid NOT NULL REFERENCES public.inward_batches(id) ON DELETE RESTRICT,
  stage_id uuid NOT NULL REFERENCES public.stages(id) ON DELETE RESTRICT,
  process_type text NOT NULL CHECK (process_type IN ('coating', 'printing')),
  event_type text NOT NULL CHECK (event_type IN (
    'sent',
    'received_stored',
    'stored_forwarded',
    'received_forwarded',
    'scrapped',
    'reversed'
  )),
  qty integer NOT NULL CHECK (qty > 0),
  color text,
  vendor_id uuid REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  vendor_name text,
  location text,
  stage_movement_id uuid REFERENCES public.stage_movements(id) ON DELETE SET NULL,
  reversal_of_id uuid REFERENCES public.finishing_receipts(id) ON DELETE SET NULL,
  remarks text,
  recorded_by text,
  recorded_on date NOT NULL DEFAULT current_date,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS finishing_receipts_alloc_created_idx
  ON public.finishing_receipts(allocation_id, created_at);

CREATE INDEX IF NOT EXISTS finishing_receipts_order_id_idx
  ON public.finishing_receipts(order_id);

CREATE INDEX IF NOT EXISTS finishing_receipts_batch_stage_idx
  ON public.finishing_receipts(batch_id, stage_id);

CREATE INDEX IF NOT EXISTS finishing_receipts_stage_movement_id_idx
  ON public.finishing_receipts(stage_movement_id)
  WHERE stage_movement_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS finishing_receipts_reversal_of_unique
  ON public.finishing_receipts(reversal_of_id)
  WHERE event_type = 'reversed' AND reversal_of_id IS NOT NULL;

DROP TRIGGER IF EXISTS prevent_ledger_mutation_finishing_receipts ON public.finishing_receipts;
CREATE TRIGGER prevent_ledger_mutation_finishing_receipts
  BEFORE UPDATE OR DELETE ON public.finishing_receipts
  FOR EACH ROW EXECUTE FUNCTION public.prevent_ledger_mutation();

ALTER TABLE public.finishing_receipts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.finishing_receipts FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.finishing_receipts FROM authenticated;
GRANT SELECT ON public.finishing_receipts TO authenticated;

DROP POLICY IF EXISTS "finishing_receipts_select_authenticated" ON public.finishing_receipts;
CREATE POLICY "finishing_receipts_select_authenticated" ON public.finishing_receipts
  FOR SELECT TO authenticated USING (true);

-- ------------------------------------------------------------
-- 3. Analytical view: public.v_finishing_lot_status
-- ------------------------------------------------------------
CREATE OR REPLACE VIEW public.v_finishing_lot_status
WITH (security_invoker = true) AS
WITH active_events AS (
  SELECT fr.*
  FROM public.finishing_receipts fr
  WHERE fr.event_type <> 'reversed'
    AND NOT EXISTS (
      SELECT 1
      FROM public.finishing_receipts rev
      WHERE rev.event_type = 'reversed'
        AND rev.reversal_of_id = fr.id
    )
),
lot_totals AS (
  SELECT
    ae.order_id,
    ae.allocation_id,
    ae.batch_id,
    ae.stage_id,
    ae.process_type,
    COALESCE(SUM(ae.qty) FILTER (WHERE ae.event_type = 'sent'), 0)::integer AS qty_sent,
    COALESCE(SUM(ae.qty) FILTER (WHERE ae.event_type = 'received_stored'), 0)::integer AS qty_received_stored_gross,
    COALESCE(SUM(ae.qty) FILTER (WHERE ae.event_type = 'stored_forwarded'), 0)::integer AS qty_stored_forwarded,
    COALESCE(SUM(ae.qty) FILTER (WHERE ae.event_type = 'received_forwarded'), 0)::integer AS qty_received_forwarded,
    COALESCE(SUM(ae.qty) FILTER (WHERE ae.event_type = 'scrapped'), 0)::integer AS qty_scrapped,
    (array_agg(ae.vendor_id ORDER BY ae.recorded_on DESC, ae.created_at DESC, ae.id DESC) FILTER (WHERE ae.vendor_id IS NOT NULL))[1] AS vendor_id,
    (array_agg(ae.vendor_name ORDER BY ae.recorded_on DESC, ae.created_at DESC, ae.id DESC) FILTER (WHERE ae.vendor_name IS NOT NULL))[1] AS vendor_name,
    (array_agg(ae.color ORDER BY ae.recorded_on DESC, ae.created_at DESC, ae.id DESC) FILTER (WHERE ae.color IS NOT NULL))[1] AS color,
    MAX(ae.recorded_on) AS last_event_on,
    MAX(ae.created_at) AS last_event_at
  FROM active_events ae
  GROUP BY ae.order_id, ae.allocation_id, ae.batch_id, ae.stage_id, ae.process_type
),
stored_buckets AS (
  SELECT
    ae.order_id,
    ae.allocation_id,
    ae.batch_id,
    ae.stage_id,
    ae.process_type,
    COALESCE(NULLIF(trim(ae.location), ''), '') AS loc_key,
    COALESCE(NULLIF(trim(ae.color), ''), '') AS color_key,
    COALESCE(NULLIF(trim(ae.vendor_name), ''), '') AS vendor_key,
    SUM(
      CASE
        WHEN ae.event_type = 'received_stored' THEN ae.qty
        WHEN ae.event_type = 'stored_forwarded' THEN -ae.qty
        ELSE 0
      END
    )::integer AS net_qty
  FROM active_events ae
  WHERE ae.event_type IN ('received_stored', 'stored_forwarded')
  GROUP BY
    ae.order_id,
    ae.allocation_id,
    ae.batch_id,
    ae.stage_id,
    ae.process_type,
    COALESCE(NULLIF(trim(ae.location), ''), ''),
    COALESCE(NULLIF(trim(ae.color), ''), ''),
    COALESCE(NULLIF(trim(ae.vendor_name), ''), '')
  HAVING SUM(
    CASE
      WHEN ae.event_type = 'received_stored' THEN ae.qty
      WHEN ae.event_type = 'stored_forwarded' THEN -ae.qty
      ELSE 0
    END
  ) > 0
),
stored_json AS (
  SELECT
    sb.order_id,
    sb.allocation_id,
    sb.batch_id,
    sb.stage_id,
    sb.process_type,
    jsonb_agg(
      jsonb_build_object(
        'location', sb.loc_key,
        'color', NULLIF(sb.color_key, ''),
        'vendor_name', NULLIF(sb.vendor_key, ''),
        'qty', sb.net_qty
      )
      ORDER BY sb.loc_key, sb.color_key, sb.vendor_key
    ) AS stored_locations
  FROM stored_buckets sb
  GROUP BY sb.order_id, sb.allocation_id, sb.batch_id, sb.stage_id, sb.process_type
)
SELECT
  lt.order_id,
  lt.allocation_id,
  lt.batch_id,
  lt.stage_id,
  lt.process_type,
  lt.qty_sent,
  lt.qty_received_stored_gross,
  lt.qty_stored_forwarded,
  GREATEST(0, lt.qty_received_stored_gross - lt.qty_stored_forwarded)::integer AS qty_received_stored,
  lt.qty_received_forwarded,
  lt.qty_scrapped,
  GREATEST(0, lt.qty_sent - lt.qty_received_stored_gross - lt.qty_received_forwarded - lt.qty_scrapped)::integer AS qty_at_vendor,
  lt.vendor_id,
  lt.vendor_name,
  lt.color,
  COALESCE(sj.stored_locations, '[]'::jsonb) AS stored_locations,
  po.order_no,
  po.product_name,
  c.name AS client_name,
  ib.batch_no,
  i.name AS item_name,
  lt.last_event_on,
  lt.last_event_at
FROM lot_totals lt
JOIN public.production_orders po ON po.id = lt.order_id
LEFT JOIN public.clients c ON c.id = po.client_id
JOIN public.inward_batches ib ON ib.id = lt.batch_id
LEFT JOIN public.items i ON i.id = ib.item_id
LEFT JOIN stored_json sj
  ON sj.order_id = lt.order_id
  AND sj.allocation_id = lt.allocation_id
  AND sj.batch_id = lt.batch_id
  AND sj.stage_id = lt.stage_id
  AND sj.process_type = lt.process_type;

REVOKE ALL ON public.v_finishing_lot_status FROM anon;
GRANT SELECT ON public.v_finishing_lot_status TO authenticated;

-- ------------------------------------------------------------
-- 4. Internal helpers (not callable by clients)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._get_batch_stage_qty(
  p_batch_id uuid,
  p_stage_id uuid
) RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(qty, 0)::integer
  FROM public.v_batch_stock
  WHERE batch_id = p_batch_id AND stage_id = p_stage_id
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public._get_batch_stage_qty(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._is_coating_component_name(p_name text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT LOWER(COALESCE(p_name, '')) ~ '(coating|colou?ring)'
     AND LOWER(COALESCE(p_name, '')) !~ 'printing';
$$;

REVOKE ALL ON FUNCTION public._is_coating_component_name(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._sync_coating_allocation_totals(
  p_allocation_id uuid,
  p_close_allocation boolean DEFAULT false,
  p_last_location text DEFAULT NULL,
  p_vendor_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id uuid;
  v_alloc public.material_allocations;
  v_order public.production_orders;
  v_total_sent integer := 0;
  v_total_stored_gross integer := 0;
  v_total_forwarded integer := 0;
  v_total_scrapped integer := 0;
  v_total_at_vendor integer := 0;
  v_total_good integer := 0;
  v_planned_qty integer := 1;
  v_next_status text;
  v_updated_at timestamptz;
BEGIN
  -- Canonical lock order: production_orders -> material_allocations -> inward_batches
  SELECT order_id INTO v_order_id
  FROM public.material_allocations
  WHERE id = p_allocation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Material allocation % not found.', p_allocation_id;
  END IF;

  SELECT * INTO v_order
  FROM public.production_orders
  WHERE id = v_order_id
  FOR UPDATE;

  SELECT * INTO v_alloc
  FROM public.material_allocations
  WHERE id = p_allocation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Material allocation % not found.', p_allocation_id;
  END IF;

  WITH active_events AS (
    SELECT fr.*
    FROM public.finishing_receipts fr
    WHERE fr.allocation_id = p_allocation_id
      AND fr.event_type <> 'reversed'
      AND NOT EXISTS (
        SELECT 1
        FROM public.finishing_receipts rev
        WHERE rev.event_type = 'reversed'
          AND rev.reversal_of_id = fr.id
      )
  )
  SELECT
    COALESCE(SUM(qty) FILTER (WHERE event_type = 'sent'), 0)::integer,
    COALESCE(SUM(qty) FILTER (WHERE event_type = 'received_stored'), 0)::integer,
    COALESCE(SUM(qty) FILTER (WHERE event_type = 'received_forwarded'), 0)::integer,
    COALESCE(SUM(qty) FILTER (WHERE event_type = 'scrapped'), 0)::integer
  INTO v_total_sent, v_total_stored_gross, v_total_forwarded, v_total_scrapped
  FROM active_events;

  v_total_good := v_total_stored_gross + v_total_forwarded;
  v_total_at_vendor := GREATEST(0, v_total_sent - v_total_good - v_total_scrapped);
  v_planned_qty := COALESCE(NULLIF(v_alloc.qty, 0), NULLIF(v_order.total_qty, 0), 1);

  IF v_total_sent > 0
     AND v_total_at_vendor = 0
     AND (v_total_sent >= v_planned_qty OR COALESCE(p_close_allocation, false)) THEN
    v_next_status := 'received';
  ELSE
    v_next_status := 'pending';
  END IF;

  UPDATE public.material_allocations
  SET
    status = v_next_status,
    qty_received = NULLIF(v_total_good, 0),
    received_at = CASE WHEN v_next_status = 'received' THEN COALESCE(received_at, now()) ELSE NULL END,
    location = CASE
      WHEN v_next_status = 'received' AND NULLIF(trim(COALESCE(p_last_location, '')), '') IS NOT NULL
        THEN trim(p_last_location)
      ELSE location
    END,
    vendor_id = COALESCE(vendor_id, p_vendor_id)
  WHERE id = p_allocation_id
  RETURNING updated_at INTO v_updated_at;

  RETURN jsonb_build_object(
    'allocation_id', p_allocation_id,
    'status', v_next_status,
    'total_sent', v_total_sent,
    'total_good_received', v_total_good,
    'total_scrapped', v_total_scrapped,
    'total_at_vendor', v_total_at_vendor,
    'updated_at', v_updated_at,
    'order_status', v_order.status
  );
END;
$$;

REVOKE ALL ON FUNCTION public._sync_coating_allocation_totals(uuid, boolean, text, uuid) FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------
-- 5. Harden triggers & side-door guards
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.check_stage_movement_rbac()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_role text;
  v_from_seq integer;
  v_to_seq integer;
  v_user_id uuid;
  v_is_finishing_rpc boolean;
  v_order_id uuid;
  v_has_active_finishing boolean := false;
  v_has_pending_coating boolean := false;
BEGIN
  v_user_id := auth.uid();
  v_is_finishing_rpc := (
    COALESCE(current_setting('app.finishing_rpc', true), '') = 'true'
    AND pg_trigger_depth() > 0
  );

  SELECT sequence_no INTO v_from_seq FROM public.stages WHERE id = NEW.from_stage_id;
  SELECT sequence_no INTO v_to_seq FROM public.stages WHERE id = NEW.to_stage_id;

  IF NOT v_is_finishing_rpc THEN
    -- Direct-insert split-brain guard for order-linked batches touching Coloring (seq = 2)
    SELECT ib.order_id INTO v_order_id
    FROM public.inward_batches ib
    WHERE ib.id = NEW.batch_id;

    IF v_order_id IS NOT NULL AND (v_from_seq = 2 OR v_to_seq = 2) THEN
      SELECT EXISTS (
        SELECT 1
        FROM public.finishing_receipts fr
        WHERE fr.batch_id = NEW.batch_id
          AND fr.event_type <> 'reversed'
          AND NOT EXISTS (
            SELECT 1
            FROM public.finishing_receipts rev
            WHERE rev.event_type = 'reversed'
              AND rev.reversal_of_id = fr.id
          )
      ) INTO v_has_active_finishing;

      -- (a) Leaving Coloring with active finishing receipts
      IF v_from_seq = 2 AND v_has_active_finishing THEN
        RAISE EXCEPTION 'COATING_SYNC_REQUIRED: Batch has active coating ledger records in Coloring. Use the atomic movement or reversal RPC instead of direct stage_movements insert.'
          USING ERRCODE = '42501';
      END IF;

      -- (b) Raw Stock -> Coloring on an order with pending, non-N/A Coating allocation
      IF v_from_seq = 1 AND v_to_seq = 2 THEN
        SELECT EXISTS (
          SELECT 1
          FROM public.material_allocations ma
          WHERE ma.order_id = v_order_id
            AND ma.status = 'pending'
            AND public._is_coating_component_name(ma.component_name)
        ) INTO v_has_pending_coating;

        IF v_has_pending_coating THEN
          RAISE EXCEPTION 'COATING_SYNC_REQUIRED: Order has a pending Coating allocation. Send bottles to Coloring via the atomic Coating/Outward RPC.'
            USING ERRCODE = '42501';
        END IF;
      END IF;

      -- (c) Entering Coloring from any non-Raw stage (e.g. direct Printing -> Coloring reversal)
      IF v_from_seq <> 1 AND v_to_seq = 2 AND v_has_active_finishing THEN
        RAISE EXCEPTION 'COATING_SYNC_REQUIRED: Cannot manually return stock into Coloring on a batch with active coating ledger records. Use revert_finishing_event_rpc.'
          USING ERRCODE = '42501';
      END IF;
    END IF;

    -- RBAC check (fail closed when role is NULL/inactive)
    IF v_user_id IS NOT NULL THEN
      v_user_role := public.get_my_user_role();

      IF v_user_role IS NULL THEN
        RAISE EXCEPTION 'Access Denied: active user profile role is required to record stage movements.'
          USING ERRCODE = '42501';
      END IF;

      IF v_user_role <> 'admin' THEN
        IF v_from_seq IS NULL OR v_to_seq IS NULL THEN
          RAISE EXCEPTION 'Invalid stage reference for movement.';
        END IF;

        IF NOT public.is_operator_transition_allowed(v_user_role, v_from_seq, v_to_seq) THEN
          RAISE EXCEPTION 'Access Denied: Operator role "%" is not authorized to transition batches from stage sequence % to %.',
            v_user_role, v_from_seq, v_to_seq
            USING ERRCODE = '42501';
        END IF;
      END IF;
    END IF;
  END IF;

  IF v_user_id IS NOT NULL THEN
    NEW.created_by_user_id := COALESCE(NEW.created_by_user_id, v_user_id);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_stage_movement_rbac ON public.stage_movements;
CREATE TRIGGER trg_enforce_stage_movement_rbac
  BEFORE INSERT ON public.stage_movements
  FOR EACH ROW EXECUTE FUNCTION public.check_stage_movement_rbac();

-- Narrowly scoped stage_movements immutability trigger:
-- Keeps DELETE and all core ledger column UPDATEs permanently blocked, while
-- allowing _apply_outward_finishing_sync (inside app.finishing_rpc = 'true')
-- to tag a freshly inserted manual row exactly once with order/allocation metadata.
CREATE OR REPLACE FUNCTION public.prevent_stage_movement_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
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
$$;

DROP TRIGGER IF EXISTS prevent_ledger_mutation_stage_movements ON public.stage_movements;
CREATE TRIGGER prevent_ledger_mutation_stage_movements
  BEFORE UPDATE OR DELETE ON public.stage_movements
  FOR EACH ROW EXECUTE FUNCTION public.prevent_stage_movement_mutation();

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
  v_is_finishing_rpc boolean;
  v_has_active_finishing boolean := false;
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

  IF OLD.status = 'received' AND NEW.status = 'not_applicable' THEN
    RAISE EXCEPTION 'Cannot mark received allocation % as not applicable: revert to pending first.',
      OLD.id
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status = 'not_applicable' AND NEW.status = 'received' THEN
    RAISE EXCEPTION 'Cannot mark not-applicable allocation % as received: restore to pending first.',
      OLD.id
      USING ERRCODE = '42501';
  END IF;

  IF NEW.status = 'not_applicable' AND (
    NEW.inward_batch_id IS NOT NULL
    OR NEW.receipt_id IS NOT NULL
    OR NEW.received_at IS NOT NULL
    OR NEW.qty_received IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Not-applicable allocation % cannot retain receipt or batch links.',
      OLD.id
      USING ERRCODE = '42501';
  END IF;

  v_is_finishing_rpc := (
    COALESCE(current_setting('app.finishing_rpc', true), '') = 'true'
    AND pg_trigger_depth() > 0
  );

  IF NOT v_is_finishing_rpc THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.finishing_receipts fr
      WHERE fr.allocation_id = OLD.id
        AND fr.event_type <> 'reversed'
        AND NOT EXISTS (
          SELECT 1
          FROM public.finishing_receipts rev
          WHERE rev.event_type = 'reversed'
            AND rev.reversal_of_id = fr.id
        )
    ) INTO v_has_active_finishing;

    IF v_has_active_finishing AND (
      NEW.qty IS DISTINCT FROM OLD.qty
      OR NEW.source IS DISTINCT FROM OLD.source
      OR NEW.component_name IS DISTINCT FROM OLD.component_name
      OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
      OR NEW.status IS DISTINCT FROM OLD.status
      OR NEW.qty_received IS DISTINCT FROM OLD.qty_received
      OR NEW.received_at IS DISTINCT FROM OLD.received_at
      OR NEW.location IS DISTINCT FROM OLD.location
    ) THEN
      RAISE EXCEPTION 'Cannot directly modify qty, source, vendor, component name, status, received qty/date, or location on Coating allocation % while active coating ledger events exist. Use the Coating modal or revert coating events first.',
        OLD.id
        USING ERRCODE = '42501';
    END IF;
  END IF;

  v_is_direct_client_call := (
    NOT v_is_finishing_rpc
    AND (
      auth.uid() IS NOT NULL
      OR COALESCE(auth.role(), '') IN ('authenticated', 'anon')
      OR session_user NOT IN ('postgres', 'supabase_admin')
    )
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

CREATE OR REPLACE FUNCTION public.prevent_received_allocation_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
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
$$;

-- Guard set_allocation_not_applicable_rpc against active finishing_receipts
CREATE OR REPLACE FUNCTION public.set_allocation_not_applicable_rpc(
  p_allocation_id uuid,
  p_not_applicable boolean DEFAULT true
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_alloc public.material_allocations;
  v_order public.production_orders;
  v_is_direct_client_call boolean;
  v_next_status text;
  v_updated_at timestamptz;
  v_has_pending boolean := false;
  v_has_received boolean := false;
  v_has_active_batches boolean := false;
  v_next_order_status text;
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
    RAISE EXCEPTION 'Permission denied: active admin or vendor_manager role required to update component applicability'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_alloc
  FROM public.material_allocations
  WHERE id = p_allocation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Material allocation record % not found', p_allocation_id;
  END IF;

  SELECT * INTO v_order
  FROM public.production_orders
  WHERE id = v_alloc.order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Associated production order % not found', v_alloc.order_id;
  END IF;

  IF v_order.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'Cannot modify allocations for Order % because it is already %.',
      v_order.order_no, v_order.status
      USING ERRCODE = '42501';
  END IF;

  v_next_order_status := v_order.status;

  IF COALESCE(p_not_applicable, true) THEN
    IF v_alloc.status = 'received' OR v_alloc.inward_batch_id IS NOT NULL OR v_alloc.receipt_id IS NOT NULL THEN
      RAISE EXCEPTION 'Cannot mark "%" as Not Applicable because it is already received. Revert it to pending first.',
        v_alloc.component_name
        USING ERRCODE = '42501';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.finishing_receipts fr
      WHERE fr.allocation_id = v_alloc.id
        AND fr.event_type <> 'reversed'
        AND NOT EXISTS (
          SELECT 1 FROM public.finishing_receipts rev
          WHERE rev.event_type = 'reversed' AND rev.reversal_of_id = fr.id
        )
    ) THEN
      RAISE EXCEPTION 'Cannot mark "%" as Not Applicable because active coating ledger events exist. Revert those events first.',
        v_alloc.component_name
        USING ERRCODE = '42501';
    END IF;

    IF v_alloc.status = 'not_applicable' THEN
      RETURN jsonb_build_object(
        'success', true,
        'allocation_id', v_alloc.id,
        'status', v_alloc.status,
        'updated_at', v_alloc.updated_at,
        'order_status', v_order.status
      );
    END IF;

    v_next_status := 'not_applicable';

    UPDATE public.material_allocations
    SET
      status = 'not_applicable',
      received_at = NULL,
      qty_received = NULL
    WHERE id = v_alloc.id
    RETURNING updated_at INTO v_updated_at;

    IF v_order.status = 'planning' THEN
      SELECT
        EXISTS (SELECT 1 FROM public.material_allocations WHERE order_id = v_order.id AND status = 'pending'),
        EXISTS (SELECT 1 FROM public.material_allocations WHERE order_id = v_order.id AND status = 'received')
      INTO v_has_pending, v_has_received;

      SELECT EXISTS (
        SELECT 1 FROM public.inward_batches ib
        JOIN public.stage_movements sm ON sm.batch_id = ib.id
        WHERE ib.order_id = v_order.id
      ) INTO v_has_active_batches;

      IF NOT v_has_pending AND (v_has_received OR v_has_active_batches) THEN
        UPDATE public.production_orders
        SET status = 'in_progress'
        WHERE id = v_order.id;
        v_next_order_status := 'in_progress';
      END IF;
    END IF;
  ELSE
    IF v_alloc.status = 'received' THEN
      RAISE EXCEPTION 'Cannot restore received allocation "%" via Not Applicable toggle.',
        v_alloc.component_name
        USING ERRCODE = '42501';
    END IF;

    IF v_alloc.status = 'pending' THEN
      RETURN jsonb_build_object(
        'success', true,
        'allocation_id', v_alloc.id,
        'status', v_alloc.status,
        'updated_at', v_alloc.updated_at,
        'order_status', v_order.status
      );
    END IF;

    v_next_status := 'pending';

    UPDATE public.material_allocations
    SET status = 'pending'
    WHERE id = v_alloc.id
    RETURNING updated_at INTO v_updated_at;

    IF v_order.status = 'in_progress' THEN
      SELECT EXISTS (
        SELECT 1 FROM public.inward_batches ib
        JOIN public.stage_movements sm ON sm.batch_id = ib.id
        WHERE ib.order_id = v_order.id
      ) INTO v_has_active_batches;

      IF NOT v_has_active_batches THEN
        UPDATE public.production_orders
        SET status = 'planning'
        WHERE id = v_order.id;
        v_next_order_status := 'planning';
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'allocation_id', v_alloc.id,
    'status', v_next_status,
    'updated_at', v_updated_at,
    'order_status', v_next_order_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_allocation_not_applicable_rpc(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_allocation_not_applicable_rpc(uuid, boolean) TO authenticated;

-- Guard receive_material_allocation_rpc against coating rows with active finishing_receipts + colou?ring regex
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

  IF public._is_coating_component_name(v_alloc.component_name) AND EXISTS (
    SELECT 1
    FROM public.finishing_receipts fr
    WHERE fr.allocation_id = v_alloc.id
      AND fr.event_type <> 'reversed'
      AND NOT EXISTS (
        SELECT 1 FROM public.finishing_receipts rev
        WHERE rev.event_type = 'reversed' AND rev.reversal_of_id = fr.id
      )
  ) THEN
    RAISE EXCEPTION 'COATING_SYNC_REQUIRED: "%" is synced with Outward Coloring. Use the Receive Coated modal instead of generic Mark Done.',
      v_alloc.component_name
      USING ERRCODE = '42501';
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

  IF LOWER(v_alloc.component_name) ~* '(printing|coating|stamping|metalliz|emboss|colou?ring|frosting|lacquer|etching)' THEN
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

-- Guard revert_material_allocation_rpc against finishing_receipts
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

  IF EXISTS (
    SELECT 1
    FROM public.finishing_receipts fr
    WHERE fr.allocation_id = v_alloc.id
      AND fr.event_type <> 'reversed'
      AND NOT EXISTS (
        SELECT 1 FROM public.finishing_receipts rev
        WHERE rev.event_type = 'reversed' AND rev.reversal_of_id = fr.id
      )
  ) THEN
    RAISE EXCEPTION 'COATING_SYNC_REQUIRED: Revert individual coating events via revert_finishing_event_rpc before reverting "%".',
      v_alloc.component_name
      USING ERRCODE = '42501';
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

    IF EXISTS (SELECT 1 FROM public.finishing_receipts WHERE batch_id = v_batch_id_ref) THEN
      RAISE EXCEPTION 'Cannot revert allocation: Inward Batch "%" has coating ledger history in finishing_receipts.',
        v_batch_no;
    END IF;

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

REVOKE ALL ON FUNCTION public.revert_material_allocation_rpc(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revert_material_allocation_rpc(uuid) TO authenticated;

-- ------------------------------------------------------------
-- 6. New atomic RPC: send_order_coating_to_coloring_rpc
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.send_order_coating_to_coloring_rpc(
  p_allocation_id uuid,
  p_batch_id uuid,
  p_qty integer,
  p_vendor_id uuid DEFAULT NULL,
  p_vendor_name text DEFAULT NULL,
  p_color text DEFAULT NULL,
  p_remarks text DEFAULT NULL,
  p_done_by text DEFAULT NULL,
  p_sent_on date DEFAULT current_date
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_is_direct_client_call boolean;
  v_role text;
  v_order_id uuid;
  v_alloc public.material_allocations;
  v_order public.production_orders;
  v_batch public.inward_batches;
  v_raw_stage_id uuid;
  v_coloring_stage_id uuid;
  v_raw_available integer := 0;
  v_vendor_name text;
  v_location text;
  v_color text;
  v_movement_id uuid;
  v_receipt_id uuid;
  v_sync jsonb;
  v_order_status text;
BEGIN
  IF p_qty IS NULL OR p_qty <= 0 THEN
    RAISE EXCEPTION 'Quantity to send must be greater than zero.';
  END IF;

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
      RAISE EXCEPTION 'Permission denied: authentication required.' USING ERRCODE = '42501';
    END IF;
    v_role := public.get_my_user_role();
    IF COALESCE(v_role, '') NOT IN ('admin', 'stock_manager', 'vendor_manager') THEN
      RAISE EXCEPTION 'Permission denied: role "%" cannot send order bottles to Coloring.', COALESCE(v_role, 'unknown')
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Canonical lock order: production_orders -> material_allocations -> inward_batches
  SELECT order_id INTO v_order_id FROM public.material_allocations WHERE id = p_allocation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Coating allocation % not found.', p_allocation_id;
  END IF;

  SELECT * INTO v_order FROM public.production_orders WHERE id = v_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Associated production order not found.';
  END IF;

  SELECT * INTO v_alloc FROM public.material_allocations WHERE id = p_allocation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Coating allocation % not found.', p_allocation_id;
  END IF;

  IF NOT public._is_coating_component_name(v_alloc.component_name) THEN
    RAISE EXCEPTION 'Allocation "%" is not a Coating/Coloring BOM line.', v_alloc.component_name;
  END IF;

  IF v_alloc.status <> 'pending' THEN
    RAISE EXCEPTION 'Coating allocation "%" is already %.', v_alloc.component_name, v_alloc.status;
  END IF;

  IF v_order.status NOT IN ('planning', 'in_progress') THEN
    RAISE EXCEPTION 'Cannot send coating for Order % because it is %.', v_order.order_no, v_order.status;
  END IF;

  SELECT * INTO v_batch FROM public.inward_batches WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bottle batch % not found.', p_batch_id;
  END IF;

  IF v_batch.order_id IS DISTINCT FROM v_order.id THEN
    RAISE EXCEPTION 'Selected bottle batch "%" does not belong to Order %.', v_batch.batch_no, v_order.order_no;
  END IF;

  SELECT id INTO v_raw_stage_id FROM public.stages WHERE sequence_no = 1 LIMIT 1;
  SELECT id INTO v_coloring_stage_id FROM public.stages WHERE sequence_no = 2 LIMIT 1;
  IF v_raw_stage_id IS NULL OR v_coloring_stage_id IS NULL THEN
    RAISE EXCEPTION 'Raw Stock or Coloring stage is missing.';
  END IF;

  v_raw_available := public._get_batch_stage_qty(v_batch.id, v_raw_stage_id);
  IF v_raw_available < p_qty THEN
    RAISE EXCEPTION 'Insufficient Raw Stock in batch "%": only % available, requested %.',
      v_batch.batch_no, v_raw_available, p_qty;
  END IF;

  -- Server-derived vendor name & safe non-null location
  IF p_vendor_id IS NOT NULL THEN
    SELECT name INTO v_vendor_name FROM public.suppliers WHERE id = p_vendor_id;
  ELSE
    v_vendor_name := NULLIF(trim(COALESCE(p_vendor_name, '')), '');
  END IF;
  v_vendor_name := NULLIF(trim(COALESCE(v_vendor_name, '')), '');
  v_location := CASE
    WHEN v_vendor_name IS NOT NULL THEN 'At Vendor: ' || v_vendor_name
    ELSE 'In-House Coating'
  END;
  v_color := NULLIF(trim(COALESCE(p_color, v_alloc.description, v_batch.color, '')), '');

  PERFORM set_config('app.finishing_rpc', 'true', true);

  INSERT INTO public.stage_movements (
    batch_id, from_stage_id, to_stage_id, qty_moved, moved_on,
    color, coloring_vendor_id, coloring_vendor_name, location,
    order_id, allocation_id, movement_source, remarks, done_by
  ) VALUES (
    v_batch.id, v_raw_stage_id, v_coloring_stage_id, p_qty, COALESCE(p_sent_on, current_date),
    v_color, p_vendor_id, v_vendor_name, v_location,
    v_order.id, v_alloc.id, 'order_coating_send',
    NULLIF(trim(COALESCE(p_remarks, '')), ''),
    NULLIF(trim(COALESCE(p_done_by, '')), '')
  ) RETURNING id INTO v_movement_id;

  INSERT INTO public.finishing_receipts (
    order_id, allocation_id, batch_id, stage_id, process_type, event_type,
    qty, color, vendor_id, vendor_name, location, stage_movement_id,
    remarks, recorded_by, recorded_on
  ) VALUES (
    v_order.id, v_alloc.id, v_batch.id, v_coloring_stage_id, 'coating', 'sent',
    p_qty, v_color, p_vendor_id, v_vendor_name, v_location, v_movement_id,
    NULLIF(trim(COALESCE(p_remarks, '')), ''),
    NULLIF(trim(COALESCE(p_done_by, '')), ''),
    COALESCE(p_sent_on, current_date)
  ) RETURNING id INTO v_receipt_id;

  IF p_vendor_id IS NOT NULL AND v_alloc.vendor_id IS NULL THEN
    UPDATE public.material_allocations
    SET vendor_id = p_vendor_id
    WHERE id = v_alloc.id;
  END IF;

  v_sync := public._sync_coating_allocation_totals(v_alloc.id, false, NULL, p_vendor_id);
  SELECT status INTO v_order_status FROM public.production_orders WHERE id = v_order.id;

  PERFORM set_config('app.finishing_rpc', 'false', true);

  RETURN jsonb_build_object(
    'success', true,
    'allocation_id', v_alloc.id,
    'batch_id', v_batch.id,
    'stage_movement_id', v_movement_id,
    'receipt_id', v_receipt_id,
    'qty_sent', p_qty,
    'location', v_location,
    'updated_at', v_sync->>'updated_at',
    'order_status', v_order_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.send_order_coating_to_coloring_rpc(uuid, uuid, integer, uuid, text, text, text, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_order_coating_to_coloring_rpc(uuid, uuid, integer, uuid, text, text, text, text, date) TO authenticated;

-- ------------------------------------------------------------
-- 7. New atomic RPC: receive_order_coating_rpc
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.receive_order_coating_rpc(
  p_allocation_id uuid,
  p_batch_id uuid,
  p_qty_good integer,
  p_destination text,
  p_location text DEFAULT NULL,
  p_color text DEFAULT NULL,
  p_qty_scrap integer DEFAULT 0,
  p_scrap_reason text DEFAULT NULL,
  p_remarks text DEFAULT NULL,
  p_received_on date DEFAULT current_date,
  p_done_by text DEFAULT NULL,
  p_close_allocation boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_is_direct_client_call boolean;
  v_role text;
  v_order_id uuid;
  v_alloc public.material_allocations;
  v_order public.production_orders;
  v_batch public.inward_batches;
  v_coloring_stage_id uuid;
  v_printing_stage_id uuid;
  v_scrap_stage_id uuid;
  v_qty_good integer := COALESCE(p_qty_good, 0);
  v_qty_scrap integer := COALESCE(p_qty_scrap, 0);
  v_qty_sent integer := 0;
  v_qty_stored_gross integer := 0;
  v_qty_forwarded integer := 0;
  v_qty_scrapped integer := 0;
  v_qty_at_vendor integer := 0;
  v_vendor_id uuid;
  v_vendor_name text;
  v_color text;
  v_effective_location text;
  v_forward_mv_id uuid := NULL;
  v_scrap_mv_id uuid := NULL;
  v_good_receipt_id uuid := NULL;
  v_scrap_receipt_id uuid := NULL;
  v_scrap_remark text;
  v_sync jsonb;
  v_all_received boolean := false;
  v_order_status text;
BEGIN
  IF v_qty_good < 0 OR v_qty_scrap < 0 OR (v_qty_good + v_qty_scrap) <= 0 THEN
    RAISE EXCEPTION 'Good qty and scrap qty must be non-negative and sum to at least 1.';
  END IF;

  IF p_destination NOT IN ('stored', 'printing') THEN
    RAISE EXCEPTION 'Invalid destination "%". Must be "stored" or "printing".', COALESCE(p_destination, '');
  END IF;

  IF v_qty_good > 0 AND p_destination = 'stored' AND NULLIF(trim(COALESCE(p_location, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Room / Bay Location is required when storing coated bottles in a room.';
  END IF;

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
      RAISE EXCEPTION 'Permission denied: authentication required.' USING ERRCODE = '42501';
    END IF;
    v_role := public.get_my_user_role();
    IF COALESCE(v_role, '') NOT IN ('admin', 'stock_manager', 'vendor_manager') THEN
      RAISE EXCEPTION 'Permission denied: role "%" cannot receive coated bottles.', COALESCE(v_role, 'unknown')
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Canonical lock order: production_orders -> material_allocations -> inward_batches
  SELECT order_id INTO v_order_id FROM public.material_allocations WHERE id = p_allocation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Coating allocation % not found.', p_allocation_id;
  END IF;

  SELECT * INTO v_order FROM public.production_orders WHERE id = v_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Associated production order not found.';
  END IF;

  SELECT * INTO v_alloc FROM public.material_allocations WHERE id = p_allocation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Coating allocation % not found.', p_allocation_id;
  END IF;

  IF v_order.status NOT IN ('planning', 'in_progress') THEN
    RAISE EXCEPTION 'Cannot receive coating for Order % because it is %.', v_order.order_no, v_order.status;
  END IF;

  SELECT * INTO v_batch FROM public.inward_batches WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bottle batch % not found.', p_batch_id;
  END IF;

  IF v_batch.order_id IS DISTINCT FROM v_order.id THEN
    RAISE EXCEPTION 'Bottle batch "%" does not belong to Order %.', v_batch.batch_no, v_order.order_no;
  END IF;

  SELECT id INTO v_coloring_stage_id FROM public.stages WHERE sequence_no = 2 LIMIT 1;
  SELECT id INTO v_printing_stage_id FROM public.stages WHERE sequence_no = 3 LIMIT 1;
  SELECT id INTO v_scrap_stage_id FROM public.stages WHERE sequence_no = 8 OR lower(name) LIKE '%scrap%' ORDER BY sequence_no LIMIT 1;

  IF v_coloring_stage_id IS NULL THEN
    RAISE EXCEPTION 'Coloring stage is missing.';
  END IF;

  WITH active_lot AS (
    SELECT fr.*
    FROM public.finishing_receipts fr
    WHERE fr.allocation_id = v_alloc.id
      AND fr.batch_id = v_batch.id
      AND fr.stage_id = v_coloring_stage_id
      AND fr.event_type <> 'reversed'
      AND NOT EXISTS (
        SELECT 1 FROM public.finishing_receipts rev
        WHERE rev.event_type = 'reversed' AND rev.reversal_of_id = fr.id
      )
  )
  SELECT
    COALESCE(SUM(qty) FILTER (WHERE event_type = 'sent'), 0)::integer,
    COALESCE(SUM(qty) FILTER (WHERE event_type = 'received_stored'), 0)::integer,
    COALESCE(SUM(qty) FILTER (WHERE event_type = 'received_forwarded'), 0)::integer,
    COALESCE(SUM(qty) FILTER (WHERE event_type = 'scrapped'), 0)::integer,
    (array_agg(vendor_id ORDER BY recorded_on DESC, created_at DESC, id DESC) FILTER (WHERE vendor_id IS NOT NULL))[1],
    (array_agg(vendor_name ORDER BY recorded_on DESC, created_at DESC, id DESC) FILTER (WHERE vendor_name IS NOT NULL))[1],
    (array_agg(color ORDER BY recorded_on DESC, created_at DESC, id DESC) FILTER (WHERE color IS NOT NULL))[1]
  INTO v_qty_sent, v_qty_stored_gross, v_qty_forwarded, v_qty_scrapped, v_vendor_id, v_vendor_name, v_color
  FROM active_lot;

  v_qty_at_vendor := GREATEST(0, v_qty_sent - v_qty_stored_gross - v_qty_forwarded - v_qty_scrapped);

  IF (v_qty_good + v_qty_scrap) > v_qty_at_vendor THEN
    RAISE EXCEPTION 'Cannot receive % pcs: only % pcs are currently pending at vendor for batch "%".',
      (v_qty_good + v_qty_scrap), v_qty_at_vendor, v_batch.batch_no;
  END IF;

  v_color := NULLIF(trim(COALESCE(p_color, v_color, '')), '');
  v_effective_location := CASE
    WHEN p_destination = 'stored' THEN trim(p_location)
    ELSE COALESCE(NULLIF(trim(COALESCE(p_location, '')), ''), 'Printing Floor')
  END;

  PERFORM set_config('app.finishing_rpc', 'true', true);

  IF v_qty_good > 0 THEN
    IF p_destination = 'stored' THEN
      INSERT INTO public.finishing_receipts (
        order_id, allocation_id, batch_id, stage_id, process_type, event_type,
        qty, color, vendor_id, vendor_name, location, stage_movement_id,
        remarks, recorded_by, recorded_on
      ) VALUES (
        v_order.id, v_alloc.id, v_batch.id, v_coloring_stage_id, 'coating', 'received_stored',
        v_qty_good, v_color, v_vendor_id, v_vendor_name, v_effective_location, NULL,
        NULLIF(trim(COALESCE(p_remarks, '')), ''),
        NULLIF(trim(COALESCE(p_done_by, '')), ''),
        COALESCE(p_received_on, current_date)
      ) RETURNING id INTO v_good_receipt_id;
    ELSE
      IF v_printing_stage_id IS NULL THEN
        RAISE EXCEPTION 'Printing stage is missing.';
      END IF;

      INSERT INTO public.stage_movements (
        batch_id, from_stage_id, to_stage_id, qty_moved, moved_on,
        color, coloring_vendor_id, coloring_vendor_name, location,
        order_id, allocation_id, movement_source, remarks, done_by
      ) VALUES (
        v_batch.id, v_coloring_stage_id, v_printing_stage_id, v_qty_good, COALESCE(p_received_on, current_date),
        v_color, v_vendor_id, v_vendor_name, v_effective_location,
        v_order.id, v_alloc.id, 'order_coating_receive_print',
        NULLIF(trim(COALESCE(p_remarks, '')), ''),
        NULLIF(trim(COALESCE(p_done_by, '')), '')
      ) RETURNING id INTO v_forward_mv_id;

      INSERT INTO public.finishing_receipts (
        order_id, allocation_id, batch_id, stage_id, process_type, event_type,
        qty, color, vendor_id, vendor_name, location, stage_movement_id,
        remarks, recorded_by, recorded_on
      ) VALUES (
        v_order.id, v_alloc.id, v_batch.id, v_coloring_stage_id, 'coating', 'received_forwarded',
        v_qty_good, v_color, v_vendor_id, v_vendor_name, v_effective_location, v_forward_mv_id,
        NULLIF(trim(COALESCE(p_remarks, '')), ''),
        NULLIF(trim(COALESCE(p_done_by, '')), ''),
        COALESCE(p_received_on, current_date)
      ) RETURNING id INTO v_good_receipt_id;
    END IF;
  END IF;

  IF v_qty_scrap > 0 THEN
    IF v_scrap_stage_id IS NULL THEN
      RAISE EXCEPTION 'Scrap / Defect stage is missing.';
    END IF;

    v_scrap_remark := TRIM(CONCAT(
      '[SCRAP: ', COALESCE(NULLIF(trim(COALESCE(p_scrap_reason, '')), ''), 'Coating shortage / damage'), '] ',
      COALESCE(p_remarks, '')
    ));

    INSERT INTO public.stage_movements (
      batch_id, from_stage_id, to_stage_id, qty_moved, moved_on,
      color, coloring_vendor_id, coloring_vendor_name, location,
      order_id, allocation_id, movement_source, remarks, done_by
    ) VALUES (
      v_batch.id, v_coloring_stage_id, v_scrap_stage_id, v_qty_scrap, COALESCE(p_received_on, current_date),
      v_color, v_vendor_id, v_vendor_name, v_effective_location,
      v_order.id, v_alloc.id, 'order_coating_scrap',
      v_scrap_remark,
      NULLIF(trim(COALESCE(p_done_by, '')), '')
    ) RETURNING id INTO v_scrap_mv_id;

    INSERT INTO public.finishing_receipts (
      order_id, allocation_id, batch_id, stage_id, process_type, event_type,
      qty, color, vendor_id, vendor_name, location, stage_movement_id,
      remarks, recorded_by, recorded_on
    ) VALUES (
      v_order.id, v_alloc.id, v_batch.id, v_coloring_stage_id, 'coating', 'scrapped',
      v_qty_scrap, v_color, v_vendor_id, v_vendor_name, v_effective_location, v_scrap_mv_id,
      v_scrap_remark,
      NULLIF(trim(COALESCE(p_done_by, '')), ''),
      COALESCE(p_received_on, current_date)
    ) RETURNING id INTO v_scrap_receipt_id;
  END IF;

  v_sync := public._sync_coating_allocation_totals(
    v_alloc.id,
    p_close_allocation,
    CASE WHEN v_qty_good > 0 THEN v_effective_location ELSE NULL END,
    v_vendor_id
  );

  SELECT status INTO v_order_status FROM public.production_orders WHERE id = v_order.id;
  IF v_order_status = 'planning' THEN
    SELECT (COUNT(*) = 0) INTO v_all_received
    FROM public.material_allocations
    WHERE order_id = v_order.id AND status = 'pending';

    IF v_all_received THEN
      UPDATE public.production_orders SET status = 'in_progress' WHERE id = v_order.id;
      v_order_status := 'in_progress';
    END IF;
  END IF;

  PERFORM set_config('app.finishing_rpc', 'false', true);

  RETURN jsonb_build_object(
    'success', true,
    'allocation_id', v_alloc.id,
    'batch_id', v_batch.id,
    'status', v_sync->>'status',
    'good_receipt_id', v_good_receipt_id,
    'scrap_receipt_id', v_scrap_receipt_id,
    'forward_movement_id', v_forward_mv_id,
    'scrap_movement_id', v_scrap_mv_id,
    'total_at_vendor', (v_sync->>'total_at_vendor')::integer,
    'total_good_received', (v_sync->>'total_good_received')::integer,
    'location', CASE WHEN v_qty_good > 0 THEN v_effective_location ELSE NULL END,
    'updated_at', v_sync->>'updated_at',
    'order_status', v_order_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.receive_order_coating_rpc(uuid, uuid, integer, text, text, text, integer, text, text, date, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_order_coating_rpc(uuid, uuid, integer, text, text, text, integer, text, text, date, text, boolean) TO authenticated;

-- ------------------------------------------------------------
-- 8. New atomic RPC: revert_finishing_event_rpc
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.revert_finishing_event_rpc(
  p_receipt_id uuid DEFAULT NULL,
  p_stage_movement_id uuid DEFAULT NULL,
  p_reason text DEFAULT NULL,
  p_done_by text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_is_direct_client_call boolean;
  v_role text;
  v_seed public.finishing_receipts;
  v_mv public.stage_movements;
  v_target_mv_id uuid := p_stage_movement_id;
  v_targets public.finishing_receipts[];
  v_t public.finishing_receipts;
  v_alloc_ids uuid[] := '{}';
  v_alloc_id uuid;
  v_batch_ids uuid[] := '{}';
  v_order_ids uuid[] := '{}';
  v_order_id uuid;
  v_dest_avail integer := 0;
  v_bucket_net integer := 0;
  v_has_later_receipts boolean := false;
  v_reversal_mv_id uuid := NULL;
  v_reversal_receipt_ids uuid[] := '{}';
  v_rev_id uuid;
  v_last_sync jsonb := NULL;
  v_order_status text := NULL;
  v_reason text;
BEGIN
  IF (p_receipt_id IS NULL AND p_stage_movement_id IS NULL)
     OR (p_receipt_id IS NOT NULL AND p_stage_movement_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Provide exactly one of p_receipt_id or p_stage_movement_id.';
  END IF;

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
      RAISE EXCEPTION 'Permission denied: authentication required.' USING ERRCODE = '42501';
    END IF;
    v_role := public.get_my_user_role();
    IF COALESCE(v_role, '') NOT IN ('admin', 'stock_manager') THEN
      RAISE EXCEPTION 'Permission denied: only admin or stock_manager can revert coating ledger events.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Resolve target receipt set (widening to all siblings sharing stage_movement_id)
  IF p_receipt_id IS NOT NULL THEN
    SELECT * INTO v_seed FROM public.finishing_receipts WHERE id = p_receipt_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Finishing receipt % not found.', p_receipt_id;
    END IF;
    IF v_seed.event_type = 'reversed' THEN
      RAISE EXCEPTION 'Cannot reverse a reversal ledger entry.';
    END IF;
    IF v_seed.stage_movement_id IS NOT NULL THEN
      v_target_mv_id := v_seed.stage_movement_id;
    END IF;
  END IF;

  IF v_target_mv_id IS NOT NULL THEN
    SELECT * INTO v_mv FROM public.stage_movements WHERE id = v_target_mv_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Stage movement % not found.', v_target_mv_id;
    END IF;

    SELECT array_agg(fr ORDER BY fr.created_at, fr.id) INTO v_targets
    FROM public.finishing_receipts fr
    WHERE fr.stage_movement_id = v_target_mv_id
      AND fr.event_type <> 'reversed'
      AND NOT EXISTS (
        SELECT 1 FROM public.finishing_receipts rev
        WHERE rev.event_type = 'reversed' AND rev.reversal_of_id = fr.id
      );

    IF v_targets IS NULL OR array_length(v_targets, 1) IS NULL THEN
      RAISE EXCEPTION 'No active (unreversed) finishing receipts found for movement %.', v_target_mv_id;
    END IF;
  ELSE
    IF EXISTS (
      SELECT 1 FROM public.finishing_receipts rev
      WHERE rev.event_type = 'reversed' AND rev.reversal_of_id = v_seed.id
    ) THEN
      RAISE EXCEPTION 'Finishing receipt % has already been reversed.', v_seed.id;
    END IF;
    v_targets := ARRAY[v_seed];
  END IF;

  -- Collect IDs and lock orders, allocations, batches deterministically
  FOREACH v_t IN ARRAY v_targets LOOP
    IF NOT (v_t.allocation_id = ANY(v_alloc_ids)) THEN
      v_alloc_ids := array_append(v_alloc_ids, v_t.allocation_id);
    END IF;
    IF NOT (v_t.batch_id = ANY(v_batch_ids)) THEN
      v_batch_ids := array_append(v_batch_ids, v_t.batch_id);
    END IF;
    IF NOT (v_t.order_id = ANY(v_order_ids)) THEN
      v_order_ids := array_append(v_order_ids, v_t.order_id);
    END IF;
  END LOOP;

  PERFORM 1 FROM public.production_orders WHERE id = ANY(v_order_ids) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.material_allocations WHERE id = ANY(v_alloc_ids) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.inward_batches WHERE id = ANY(v_batch_ids) ORDER BY id FOR UPDATE;

  -- Guard archived orders
  IF EXISTS (
    SELECT 1 FROM public.production_orders
    WHERE id = ANY(v_order_ids) AND status IN ('completed', 'cancelled')
  ) THEN
    RAISE EXCEPTION 'Cannot revert coating event on a completed or cancelled order.';
  END IF;

  -- Validate downstream availability once if movement-linked
  IF v_target_mv_id IS NOT NULL THEN
    v_dest_avail := public._get_batch_stage_qty(v_mv.batch_id, v_mv.to_stage_id);
    IF v_dest_avail < v_mv.qty_moved THEN
      RAISE EXCEPTION 'Cannot reverse movement of % pcs: only % pcs remain in the destination stage.',
        v_mv.qty_moved, v_dest_avail;
    END IF;
  END IF;

  -- Per-receipt ledger invariants
  FOREACH v_t IN ARRAY v_targets LOOP
    IF EXISTS (
      SELECT 1 FROM public.finishing_receipts rev
      WHERE rev.event_type = 'reversed' AND rev.reversal_of_id = v_t.id
    ) THEN
      RAISE EXCEPTION 'Finishing receipt % has already been reversed.', v_t.id;
    END IF;

    IF v_t.event_type = 'sent' THEN
      SELECT EXISTS (
        SELECT 1
        FROM public.finishing_receipts fr
        WHERE fr.allocation_id = v_t.allocation_id
          AND fr.batch_id = v_t.batch_id
          AND fr.event_type IN ('received_stored', 'received_forwarded', 'stored_forwarded', 'scrapped')
          AND NOT EXISTS (
            SELECT 1 FROM public.finishing_receipts rev
            WHERE rev.event_type = 'reversed' AND rev.reversal_of_id = fr.id
          )
      ) INTO v_has_later_receipts;

      IF v_has_later_receipts THEN
        RAISE EXCEPTION 'Cannot revert a "sent" event while unreversed received/scrapped receipts exist for this lot. Revert receipts first.';
      END IF;
    ELSIF v_t.event_type = 'received_stored' THEN
      SELECT COALESCE(SUM(
        CASE
          WHEN fr.event_type = 'received_stored' THEN fr.qty
          WHEN fr.event_type = 'stored_forwarded' THEN -fr.qty
          ELSE 0
        END
      ), 0)::integer INTO v_bucket_net
      FROM public.finishing_receipts fr
      WHERE fr.allocation_id = v_t.allocation_id
        AND fr.batch_id = v_t.batch_id
        AND fr.stage_id = v_t.stage_id
        AND fr.event_type IN ('received_stored', 'stored_forwarded')
        AND NULLIF(trim(COALESCE(fr.location, '')), '') IS NOT DISTINCT FROM NULLIF(trim(COALESCE(v_t.location, '')), '')
        AND NULLIF(trim(COALESCE(fr.color, '')), '') IS NOT DISTINCT FROM NULLIF(trim(COALESCE(v_t.color, '')), '')
        AND NULLIF(trim(COALESCE(fr.vendor_name, '')), '') IS NOT DISTINCT FROM NULLIF(trim(COALESCE(v_t.vendor_name, '')), '')
        AND NOT EXISTS (
          SELECT 1 FROM public.finishing_receipts rev
          WHERE rev.event_type = 'reversed' AND rev.reversal_of_id = fr.id
        );

      IF v_bucket_net < v_t.qty THEN
        RAISE EXCEPTION 'Cannot revert stored receipt of % pcs at "%": only % pcs remain unforwarded in that room bucket.',
          v_t.qty, COALESCE(v_t.location, ''), v_bucket_net;
      END IF;
    END IF;
  END LOOP;

  v_reason := NULLIF(trim(COALESCE(p_reason, '')), '');

  PERFORM set_config('app.finishing_rpc', 'true', true);

  -- 1. Insert reversal rows in finishing_receipts first
  FOREACH v_t IN ARRAY v_targets LOOP
    INSERT INTO public.finishing_receipts (
      order_id, allocation_id, batch_id, stage_id, process_type, event_type,
      qty, color, vendor_id, vendor_name, location, stage_movement_id,
      reversal_of_id, remarks, recorded_by, recorded_on
    ) VALUES (
      v_t.order_id, v_t.allocation_id, v_t.batch_id, v_t.stage_id, v_t.process_type, 'reversed',
      v_t.qty, v_t.color, v_t.vendor_id, v_t.vendor_name, v_t.location, v_t.stage_movement_id,
      v_t.id,
      COALESCE('[REVERSAL] ' || v_reason, '[REVERSAL] Coating event reversed'),
      NULLIF(trim(COALESCE(p_done_by, '')), ''),
      current_date
    ) RETURNING id INTO v_rev_id;

    v_reversal_receipt_ids := array_append(v_reversal_receipt_ids, v_rev_id);
  END LOOP;

  -- 2. Sync material_allocations BEFORE inserting compensating stage_movements row
  --    so trg_sync_order_in_progress_on_movement sees v_has_pending_allocs = true.
  FOREACH v_alloc_id IN ARRAY v_alloc_ids LOOP
    v_last_sync := public._sync_coating_allocation_totals(v_alloc_id, false, NULL, NULL);
  END LOOP;

  -- 3. Insert single compensating reversal stage_movements row if movement-linked
  IF v_target_mv_id IS NOT NULL THEN
    INSERT INTO public.stage_movements (
      batch_id, from_stage_id, to_stage_id, qty_moved, moved_on,
      variant_name, color, printing_design, cap_name, atomizer_name, box_name,
      cap_item_id, atomizer_item_id, box_item_id,
      cap_qty_used, atomizer_qty_used, box_qty_used,
      coloring_vendor_id, coloring_vendor_name, location,
      order_id, allocation_id, movement_source, remarks, done_by
    ) VALUES (
      v_mv.batch_id, v_mv.to_stage_id, v_mv.from_stage_id, v_mv.qty_moved, current_date,
      v_mv.variant_name, v_mv.color, v_mv.printing_design, v_mv.cap_name, v_mv.atomizer_name, v_mv.box_name,
      v_mv.cap_item_id, v_mv.atomizer_item_id, v_mv.box_item_id,
      CASE WHEN v_mv.cap_item_id IS NOT NULL OR v_mv.cap_qty_used IS NOT NULL THEN v_mv.qty_moved ELSE NULL END,
      CASE WHEN v_mv.atomizer_item_id IS NOT NULL OR v_mv.atomizer_qty_used IS NOT NULL THEN v_mv.qty_moved ELSE NULL END,
      CASE WHEN v_mv.box_item_id IS NOT NULL OR v_mv.box_qty_used IS NOT NULL THEN v_mv.qty_moved ELSE NULL END,
      v_mv.coloring_vendor_id, v_mv.coloring_vendor_name, v_mv.location,
      v_mv.order_id, v_mv.allocation_id, 'order_coating_reversal',
      TRIM('[REVERSAL of Movement ' || LEFT(v_mv.id::text, 8) || '] ' || COALESCE(v_reason, 'Coating event reversal')),
      NULLIF(trim(COALESCE(p_done_by, '')), '')
    ) RETURNING id INTO v_reversal_mv_id;
  END IF;

  v_order_id := v_order_ids[1];
  SELECT status INTO v_order_status FROM public.production_orders WHERE id = v_order_id;

  PERFORM set_config('app.finishing_rpc', 'false', true);

  RETURN jsonb_build_object(
    'success', true,
    'reversal_receipt_ids', to_jsonb(v_reversal_receipt_ids),
    'reversal_movement_id', v_reversal_mv_id,
    'allocation_ids', to_jsonb(v_alloc_ids),
    'status', CASE WHEN v_last_sync IS NOT NULL THEN v_last_sync->>'status' ELSE NULL END,
    'total_good_received', CASE WHEN v_last_sync IS NOT NULL THEN (v_last_sync->>'total_good_received')::integer ELSE NULL END,
    'total_at_vendor', CASE WHEN v_last_sync IS NOT NULL THEN (v_last_sync->>'total_at_vendor')::integer ELSE NULL END,
    'updated_at', CASE WHEN v_last_sync IS NOT NULL THEN v_last_sync->>'updated_at' ELSE NULL END,
    'order_status', v_order_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.revert_finishing_event_rpc(uuid, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revert_finishing_event_rpc(uuid, uuid, text, text) TO authenticated;

-- ------------------------------------------------------------
-- 9. Shared internal helper for Outward RPC finishing sync
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._apply_outward_finishing_sync(
  p_batch_id uuid,
  p_from_stage_id uuid,
  p_to_stage_id uuid,
  p_qty integer,
  p_movement_id uuid,
  p_moved_on date,
  p_color text DEFAULT NULL,
  p_vendor_id uuid DEFAULT NULL,
  p_vendor_name text DEFAULT NULL,
  p_location text DEFAULT NULL,
  p_source_location text DEFAULT NULL,
  p_allocation_id uuid DEFAULT NULL,
  p_receive_from_vendor_first boolean DEFAULT false,
  p_remarks text DEFAULT NULL,
  p_done_by text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_from_seq integer;
  v_to_seq integer;
  v_batch public.inward_batches;
  v_alloc public.material_allocations;
  v_resolved_alloc_id uuid := p_allocation_id;
  v_match_count integer := 0;
  v_vendor_name text;
  v_effective_location text;
  v_color text;
  v_remaining integer := p_qty;
  v_take integer;
  v_bucket record;
  v_total_active_sent integer := 0;
  v_total_stored_net integer := 0;
  v_total_at_vendor integer := 0;
  v_total_non_vendor_stage integer := 0;
  v_stage_avail_before integer := 0;
  v_unlinked_non_vendor integer := 0;
  v_shortfall integer := 0;
  v_vendor_lot_count integer := 0;
  v_vendor_lot_alloc_id uuid;
  v_vendor_lot_vendor_id uuid;
  v_vendor_lot_vendor_name text;
  v_vendor_lot_color text;
  v_vendor_lot_at_vendor integer := 0;
  v_caller_role text;
  v_source_loc text := NULLIF(trim(COALESCE(p_source_location, '')), '');
  v_is_scrap boolean := false;
BEGIN
  IF p_qty IS NULL OR p_qty <= 0 THEN
    RETURN;
  END IF;

  SELECT * INTO v_batch FROM public.inward_batches WHERE id = p_batch_id;
  IF NOT FOUND OR v_batch.order_id IS NULL THEN
    RETURN;
  END IF;

  SELECT sequence_no INTO v_from_seq FROM public.stages WHERE id = p_from_stage_id;
  SELECT sequence_no INTO v_to_seq FROM public.stages WHERE id = p_to_stage_id;
  IF v_from_seq IS NULL OR v_to_seq IS NULL THEN
    RETURN;
  END IF;

  -- Case 1: Raw Stock (1) -> Coloring (2)
  IF v_from_seq = 1 AND v_to_seq = 2 THEN
    IF p_allocation_id IS NOT NULL THEN
      SELECT * INTO v_alloc
      FROM public.material_allocations
      WHERE id = p_allocation_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Coating allocation % not found.', p_allocation_id;
      END IF;
      IF v_alloc.order_id <> v_batch.order_id THEN
        RAISE EXCEPTION 'Cross-order mismatch: batch "%" belongs to a different order than allocation %.',
          v_batch.batch_no, p_allocation_id;
      END IF;
      IF v_alloc.status <> 'pending' OR NOT public._is_coating_component_name(v_alloc.component_name) THEN
        RAISE EXCEPTION 'Allocation "%" is not a pending Coating/Coloring row.', v_alloc.component_name;
      END IF;
      v_resolved_alloc_id := v_alloc.id;
    ELSE
      SELECT COUNT(*) INTO v_match_count
      FROM public.material_allocations ma
      WHERE ma.order_id = v_batch.order_id
        AND ma.status = 'pending'
        AND public._is_coating_component_name(ma.component_name);

      IF v_match_count = 1 THEN
        SELECT * INTO v_alloc
        FROM public.material_allocations ma
        WHERE ma.order_id = v_batch.order_id
          AND ma.status = 'pending'
          AND public._is_coating_component_name(ma.component_name)
        LIMIT 1
        FOR UPDATE;
        v_resolved_alloc_id := v_alloc.id;
      ELSE
        -- 0 matches or 2+ matches without explicit selection: leave unlinked
        RETURN;
      END IF;
    END IF;

    IF p_vendor_id IS NOT NULL THEN
      SELECT name INTO v_vendor_name FROM public.suppliers WHERE id = p_vendor_id;
    ELSE
      v_vendor_name := NULLIF(trim(COALESCE(p_vendor_name, '')), '');
    END IF;
    v_vendor_name := NULLIF(trim(COALESCE(v_vendor_name, '')), '');

    v_effective_location := COALESCE(
      NULLIF(trim(COALESCE(p_location, '')), ''),
      CASE WHEN v_vendor_name IS NOT NULL THEN 'At Vendor: ' || v_vendor_name ELSE 'In-House Coating' END
    );
    v_color := NULLIF(trim(COALESCE(p_color, v_alloc.description, v_batch.color, '')), '');

    UPDATE public.stage_movements
    SET
      order_id = v_batch.order_id,
      allocation_id = v_resolved_alloc_id,
      movement_source = 'outward_coating_send',
      location = v_effective_location,
      coloring_vendor_name = COALESCE(v_vendor_name, coloring_vendor_name)
    WHERE id = p_movement_id;

    INSERT INTO public.finishing_receipts (
      order_id, allocation_id, batch_id, stage_id, process_type, event_type,
      qty, color, vendor_id, vendor_name, location, stage_movement_id,
      remarks, recorded_by, recorded_on
    ) VALUES (
      v_batch.order_id, v_resolved_alloc_id, v_batch.id, p_to_stage_id, 'coating', 'sent',
      p_qty, v_color, p_vendor_id, v_vendor_name, v_effective_location, p_movement_id,
      NULLIF(trim(COALESCE(p_remarks, '')), ''),
      NULLIF(trim(COALESCE(p_done_by, '')), ''),
      COALESCE(p_moved_on, current_date)
    );

    IF p_vendor_id IS NOT NULL AND v_alloc.vendor_id IS NULL THEN
      UPDATE public.material_allocations
      SET vendor_id = p_vendor_id
      WHERE id = v_resolved_alloc_id;
    END IF;

    PERFORM public._sync_coating_allocation_totals(v_resolved_alloc_id, false, NULL, p_vendor_id);
    RETURN;
  END IF;

  -- Case 2: Leaving Coloring (2)
  IF v_from_seq = 2 AND v_to_seq <> 2 THEN
    -- Validate allocation cross-order if passed
    IF p_allocation_id IS NOT NULL THEN
      SELECT * INTO v_alloc FROM public.material_allocations WHERE id = p_allocation_id;
      IF NOT FOUND OR v_alloc.order_id <> v_batch.order_id THEN
        RAISE EXCEPTION 'Cross-order mismatch: batch "%" does not belong to allocation %.',
          v_batch.batch_no, p_allocation_id;
      END IF;
    END IF;

    -- Check if batch has any active finishing_receipts at Coloring
    SELECT
      COALESCE(SUM(qty) FILTER (WHERE event_type = 'sent'), 0)::integer,
      COALESCE(SUM(qty) FILTER (WHERE event_type = 'received_stored'), 0)::integer
        - COALESCE(SUM(qty) FILTER (WHERE event_type = 'stored_forwarded'), 0)::integer,
      GREATEST(
        0,
        COALESCE(SUM(qty) FILTER (WHERE event_type = 'sent'), 0)
        - COALESCE(SUM(qty) FILTER (WHERE event_type = 'received_stored'), 0)
        - COALESCE(SUM(qty) FILTER (WHERE event_type = 'received_forwarded'), 0)
        - COALESCE(SUM(qty) FILTER (WHERE event_type = 'scrapped'), 0)
      )::integer
    INTO v_total_active_sent, v_total_stored_net, v_total_at_vendor
    FROM public.finishing_receipts fr
    WHERE fr.batch_id = v_batch.id
      AND fr.stage_id = p_from_stage_id
      AND fr.event_type <> 'reversed'
      AND NOT EXISTS (
        SELECT 1 FROM public.finishing_receipts rev
        WHERE rev.event_type = 'reversed' AND rev.reversal_of_id = fr.id
      );

    IF v_total_active_sent = 0 AND v_total_stored_net = 0 AND v_total_at_vendor = 0 THEN
      RETURN;
    END IF;

    -- Manual Coloring -> Raw Stock blocked when active finishing receipts exist
    IF v_to_seq = 1 THEN
      RAISE EXCEPTION 'COATING_SYNC_REQUIRED: Cannot manually move stock from Coloring back to Raw Stock while active coating ledger records exist. Use ReversalModal / revert_finishing_event_rpc.'
        USING ERRCODE = '42501';
    END IF;

    v_is_scrap := (v_to_seq = 8);
    -- Caller has already inserted p_movement_id, so pre-movement stage qty is current + p_qty
    v_stage_avail_before := public._get_batch_stage_qty(v_batch.id, p_from_stage_id) + p_qty;
    IF p_qty > v_stage_avail_before THEN
      RAISE EXCEPTION 'Insufficient stock in Coloring for batch "%": available %, requested %.',
        v_batch.batch_no, v_stage_avail_before, p_qty;
    END IF;

    v_total_non_vendor_stage := GREATEST(0, v_stage_avail_before - v_total_at_vendor);
    v_unlinked_non_vendor := GREATEST(0, v_total_non_vendor_stage - GREATEST(0, v_total_stored_net));

    -- Consume stored room buckets FIFO (preferring p_source_location when given)
    v_remaining := p_qty;
    FOR v_bucket IN
      WITH active_stored AS (
        SELECT
          fr.order_id,
          fr.allocation_id,
          fr.batch_id,
          fr.stage_id,
          fr.process_type,
          NULLIF(trim(COALESCE(fr.location, '')), '') AS loc_val,
          NULLIF(trim(COALESCE(fr.color, '')), '') AS color_val,
          fr.vendor_id,
          NULLIF(trim(COALESCE(fr.vendor_name, '')), '') AS vendor_name_val,
          SUM(
            CASE
              WHEN fr.event_type = 'received_stored' THEN fr.qty
              WHEN fr.event_type = 'stored_forwarded' THEN -fr.qty
              ELSE 0
            END
          )::integer AS net_qty,
          MIN(fr.recorded_on) AS first_on,
          MIN(fr.created_at) AS first_at,
          MIN(fr.id::text) AS first_id
        FROM public.finishing_receipts fr
        WHERE fr.batch_id = v_batch.id
          AND fr.stage_id = p_from_stage_id
          AND fr.event_type IN ('received_stored', 'stored_forwarded')
          AND (p_allocation_id IS NULL OR fr.allocation_id = p_allocation_id)
          AND NOT EXISTS (
            SELECT 1 FROM public.finishing_receipts rev
            WHERE rev.event_type = 'reversed' AND rev.reversal_of_id = fr.id
          )
        GROUP BY
          fr.order_id, fr.allocation_id, fr.batch_id, fr.stage_id, fr.process_type,
          NULLIF(trim(COALESCE(fr.location, '')), ''),
          NULLIF(trim(COALESCE(fr.color, '')), ''),
          fr.vendor_id,
          NULLIF(trim(COALESCE(fr.vendor_name, '')), '')
        HAVING SUM(
          CASE
            WHEN fr.event_type = 'received_stored' THEN fr.qty
            WHEN fr.event_type = 'stored_forwarded' THEN -fr.qty
            ELSE 0
          END
        ) > 0
      )
      SELECT *
      FROM active_stored
      ORDER BY
        CASE WHEN v_source_loc IS NOT NULL AND loc_val IS NOT DISTINCT FROM v_source_loc THEN 0 ELSE 1 END,
        first_on ASC,
        first_at ASC,
        first_id ASC
    LOOP
      EXIT WHEN v_remaining <= 0;
      v_take := LEAST(v_remaining, v_bucket.net_qty);
      IF v_take > 0 THEN
        INSERT INTO public.finishing_receipts (
          order_id, allocation_id, batch_id, stage_id, process_type, event_type,
          qty, color, vendor_id, vendor_name, location, stage_movement_id,
          remarks, recorded_by, recorded_on
        ) VALUES (
          v_bucket.order_id, v_bucket.allocation_id, v_bucket.batch_id, v_bucket.stage_id,
          v_bucket.process_type, 'stored_forwarded',
          v_take, v_bucket.color_val, v_bucket.vendor_id, v_bucket.vendor_name_val,
          v_bucket.loc_val, p_movement_id,
          NULLIF(trim(COALESCE(p_remarks, '')), ''),
          NULLIF(trim(COALESCE(p_done_by, '')), ''),
          COALESCE(p_moved_on, current_date)
        );

        v_resolved_alloc_id := COALESCE(v_resolved_alloc_id, v_bucket.allocation_id);
        v_remaining := v_remaining - v_take;
      END IF;
    END LOOP;

    -- Consume any unlinked non-vendor quantity before touching At Vendor WIP
    IF v_remaining > 0 AND v_unlinked_non_vendor > 0 THEN
      v_remaining := GREATEST(0, v_remaining - v_unlinked_non_vendor);
    END IF;

    -- Vendor shortfall remains
    v_shortfall := v_remaining;
    IF v_shortfall > 0 THEN
      IF NOT COALESCE(p_receive_from_vendor_first, false) THEN
        RAISE EXCEPTION 'VENDOR_RECEIPT_REQUIRED: % pcs in batch "%" are still At Vendor. Receive them in Orders first or confirm receive-and-forward.',
          v_shortfall, v_batch.batch_no;
      END IF;

      -- Enforce DB-level RBAC for confirm-and-receive bypass (admin / stock_manager only)
      v_caller_role := public.get_my_user_role();
      IF COALESCE(v_caller_role, '') NOT IN ('admin', 'stock_manager') THEN
        RAISE EXCEPTION 'Permission denied: only admin or stock_manager can confirm-and-receive At Vendor stock from Outward.'
          USING ERRCODE = '42501';
      END IF;

      IF v_shortfall > v_total_at_vendor THEN
        RAISE EXCEPTION 'Insufficient At Vendor qty for batch "%": shortfall % exceeds % pcs at vendor.',
          v_batch.batch_no, v_shortfall, v_total_at_vendor;
      END IF;

      -- Determine target vendor lot; require explicit p_allocation_id if 2+ active vendor lots share this batch
      SELECT COUNT(*) INTO v_vendor_lot_count
      FROM public.v_finishing_lot_status fls
      WHERE fls.batch_id = v_batch.id
        AND fls.stage_id = p_from_stage_id
        AND fls.qty_at_vendor > 0
        AND (p_allocation_id IS NULL OR fls.allocation_id = p_allocation_id);

      IF v_vendor_lot_count > 1 AND p_allocation_id IS NULL THEN
        RAISE EXCEPTION 'AMBIGUOUS_COATING_LOT: % active Coating lots hold At Vendor stock on batch "%". Select the exact Coating row (p_allocation_id).',
          v_vendor_lot_count, v_batch.batch_no;
      END IF;

      SELECT fls.allocation_id, fls.vendor_id, fls.vendor_name, fls.color, fls.qty_at_vendor
      INTO v_vendor_lot_alloc_id, v_vendor_lot_vendor_id, v_vendor_lot_vendor_name, v_vendor_lot_color, v_vendor_lot_at_vendor
      FROM public.v_finishing_lot_status fls
      WHERE fls.batch_id = v_batch.id
        AND fls.stage_id = p_from_stage_id
        AND fls.qty_at_vendor > 0
        AND (p_allocation_id IS NULL OR fls.allocation_id = p_allocation_id)
      ORDER BY fls.last_event_on ASC, fls.last_event_at ASC
      LIMIT 1;

      IF v_vendor_lot_alloc_id IS NULL OR v_shortfall > v_vendor_lot_at_vendor THEN
        RAISE EXCEPTION 'Insufficient At Vendor qty on the selected Coating allocation for batch "%": requested %, pending at vendor %.',
          v_batch.batch_no, v_shortfall, COALESCE(v_vendor_lot_at_vendor, 0);
      END IF;

      INSERT INTO public.finishing_receipts (
        order_id, allocation_id, batch_id, stage_id, process_type, event_type,
        qty, color, vendor_id, vendor_name, location, stage_movement_id,
        remarks, recorded_by, recorded_on
      ) VALUES (
        v_batch.order_id, v_vendor_lot_alloc_id, v_batch.id, p_from_stage_id, 'coating',
        CASE WHEN v_is_scrap THEN 'scrapped' ELSE 'received_forwarded' END,
        v_shortfall,
        COALESCE(NULLIF(trim(COALESCE(p_color, '')), ''), v_vendor_lot_color),
        COALESCE(p_vendor_id, v_vendor_lot_vendor_id),
        COALESCE(NULLIF(trim(COALESCE(p_vendor_name, '')), ''), v_vendor_lot_vendor_name),
        NULLIF(trim(COALESCE(p_location, '')), ''),
        p_movement_id,
        NULLIF(trim(COALESCE(p_remarks, '')), ''),
        NULLIF(trim(COALESCE(p_done_by, '')), ''),
        COALESCE(p_moved_on, current_date)
      );

      v_resolved_alloc_id := v_vendor_lot_alloc_id;
      PERFORM public._sync_coating_allocation_totals(
        v_vendor_lot_alloc_id,
        false,
        CASE WHEN NOT v_is_scrap THEN NULLIF(trim(COALESCE(p_location, '')), '') ELSE NULL END,
        COALESCE(p_vendor_id, v_vendor_lot_vendor_id)
      );
    END IF;

    UPDATE public.stage_movements
    SET
      order_id = v_batch.order_id,
      allocation_id = v_resolved_alloc_id,
      movement_source = CASE WHEN v_is_scrap THEN 'order_coating_scrap' ELSE 'outward_coating_forward' END,
      location = COALESCE(NULLIF(trim(COALESCE(p_location, '')), ''), location)
    WHERE id = p_movement_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._apply_outward_finishing_sync(
  uuid, uuid, uuid, integer, uuid, date, text, uuid, text, text, text, uuid, boolean, text, text
) FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------
-- 10. Drop old RPC signatures & recreate with finishing sync
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.execute_multi_batch_stage_movement(
  jsonb, uuid, uuid, date, text, text, text, text, text, text,
  uuid, uuid, uuid, text, text, jsonb, text, uuid, uuid, text
);

DROP FUNCTION IF EXISTS public.record_split_movement_and_scrap(
  uuid, uuid, uuid, integer, integer, text, uuid, text, text, text,
  text, text, text, uuid, uuid, uuid, integer, integer, integer, text, text, date, uuid, text
);

DROP FUNCTION IF EXISTS public.record_multi_variant_movements(
  uuid, uuid, uuid, jsonb, integer, text, uuid, text, text, date
);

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
  p_coloring_vendor_name text DEFAULT NULL,
  p_location text DEFAULT NULL,
  p_source_location text DEFAULT NULL,
  p_allocation_id uuid DEFAULT NULL,
  p_receive_from_vendor_first boolean DEFAULT false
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
  v_alloc_order_id uuid := NULL;
  v_from_seq integer;
  v_to_seq integer;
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

  -- Enforce RBAC strictly BEFORE setting app.finishing_rpc
  PERFORM public._assert_stage_movement_caller_rbac(p_from_stage_id, p_to_stage_id, v_effective_scrap_stage);

  SELECT sequence_no INTO v_from_seq FROM public.stages WHERE id = p_from_stage_id;
  SELECT sequence_no INTO v_to_seq FROM public.stages WHERE id = p_to_stage_id;

  IF p_allocation_id IS NOT NULL THEN
    SELECT order_id INTO v_alloc_order_id
    FROM public.material_allocations
    WHERE id = p_allocation_id;

    IF v_alloc_order_id IS NULL THEN
      RAISE EXCEPTION 'Coating allocation % not found.', p_allocation_id;
    END IF;
  END IF;

  FOR v_split IN SELECT * FROM jsonb_to_recordset(p_batch_splits) AS x(batch_id uuid, qty integer)
  LOOP
    IF v_split.qty IS NULL OR v_split.qty <= 0 THEN
      RAISE EXCEPTION 'Split quantity must be greater than zero. Received: %', v_split.qty;
    END IF;
    v_total_moved := v_total_moved + v_split.qty;
  END LOOP;

  -- Canonical lock order: production_orders -> material_allocations -> inward_batches
  IF (v_from_seq = 1 AND v_to_seq = 2) OR (v_from_seq = 2 AND v_to_seq <> 2) THEN
    PERFORM 1
    FROM public.production_orders po
    WHERE po.id IN (
      SELECT DISTINCT ib.order_id
      FROM public.inward_batches ib
      WHERE ib.order_id IS NOT NULL
        AND ib.id IN (
          SELECT x.batch_id FROM jsonb_to_recordset(p_batch_splits) AS x(batch_id uuid, qty integer)
          UNION
          SELECT s.batch_id FROM jsonb_to_recordset(COALESCE(p_scrap_splits, '[]'::jsonb)) AS s(batch_id uuid, qty integer)
          WHERE COALESCE(s.qty, 0) > 0
        )
    )
    ORDER BY po.id
    FOR UPDATE;

    PERFORM 1
    FROM public.material_allocations ma
    WHERE ma.order_id IN (
      SELECT DISTINCT ib.order_id
      FROM public.inward_batches ib
      WHERE ib.order_id IS NOT NULL
        AND ib.id IN (
          SELECT x.batch_id FROM jsonb_to_recordset(p_batch_splits) AS x(batch_id uuid, qty integer)
          UNION
          SELECT s.batch_id FROM jsonb_to_recordset(COALESCE(p_scrap_splits, '[]'::jsonb)) AS s(batch_id uuid, qty integer)
          WHERE COALESCE(s.qty, 0) > 0
        )
    )
    ORDER BY ma.id
    FOR UPDATE;
  END IF;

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
    SELECT ib.id, ib.item_id, ib.order_id, ib.batch_no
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

    IF v_alloc_order_id IS NOT NULL AND v_locked.order_id IS DISTINCT FROM v_alloc_order_id THEN
      RAISE EXCEPTION 'Cross-order mismatch: batch "%" does not belong to the order owning allocation %.',
        v_locked.batch_no, p_allocation_id;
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

  PERFORM set_config('app.finishing_rpc', 'true', true);

  FOR v_split IN SELECT * FROM jsonb_to_recordset(p_batch_splits) AS x(batch_id uuid, qty integer)
  LOOP
    v_batch_id := v_split.batch_id;
    v_split_qty := v_split.qty;

    INSERT INTO public.stage_movements (
      batch_id, from_stage_id, to_stage_id, qty_moved, moved_on,
      variant_name, color, printing_design, cap_name, atomizer_name,
      box_name, cap_item_id, atomizer_item_id, box_item_id,
      cap_qty_used, atomizer_qty_used, box_qty_used,
      coloring_vendor_id, coloring_vendor_name, location, remarks, done_by
    ) VALUES (
      v_batch_id, p_from_stage_id, p_to_stage_id, v_split_qty, COALESCE(p_moved_on, current_date),
      p_variant_name, p_color, p_printing_design, p_cap_name, p_atomizer_name,
      p_box_name, p_cap_item_id, p_atomizer_item_id, p_box_item_id,
      CASE WHEN p_cap_item_id IS NOT NULL THEN v_split_qty ELSE NULL END,
      CASE WHEN p_atomizer_item_id IS NOT NULL THEN v_split_qty ELSE NULL END,
      CASE WHEN p_box_item_id IS NOT NULL THEN v_split_qty ELSE NULL END,
      p_coloring_vendor_id, NULLIF(trim(COALESCE(p_coloring_vendor_name, '')), ''),
      NULLIF(trim(COALESCE(p_location, '')), ''), p_remarks, p_done_by
    )
    RETURNING id INTO v_new_id;

    PERFORM public._apply_outward_finishing_sync(
      v_batch_id, p_from_stage_id, p_to_stage_id, v_split_qty, v_new_id,
      COALESCE(p_moved_on, current_date), p_color, p_coloring_vendor_id, p_coloring_vendor_name,
      p_location, p_source_location, p_allocation_id, p_receive_from_vendor_first,
      p_remarks, p_done_by
    );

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
          box_name, coloring_vendor_id, coloring_vendor_name, location, remarks, done_by
        ) VALUES (
          v_batch_id, p_from_stage_id, v_effective_scrap_stage, v_split_qty, COALESCE(p_moved_on, current_date),
          p_variant_name, p_color, p_printing_design, p_cap_name, p_atomizer_name,
          p_box_name, p_coloring_vendor_id, NULLIF(trim(COALESCE(p_coloring_vendor_name, '')), ''),
          NULLIF(trim(COALESCE(p_location, '')), ''), v_scrap_remark, p_done_by
        )
        RETURNING id INTO v_new_id;

        IF v_from_seq = 2 THEN
          PERFORM public._apply_outward_finishing_sync(
            v_batch_id, p_from_stage_id, v_effective_scrap_stage, v_split_qty, v_new_id,
            COALESCE(p_moved_on, current_date), p_color, p_coloring_vendor_id, p_coloring_vendor_name,
            p_location, p_source_location, p_allocation_id, p_receive_from_vendor_first,
            v_scrap_remark, p_done_by
          );
        END IF;

        v_scrap_ids := array_append(v_scrap_ids, v_new_id);
        v_total_scrapped := v_total_scrapped + v_split_qty;
      END IF;
    END LOOP;
  END IF;

  PERFORM set_config('app.finishing_rpc', 'false', true);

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
  uuid, uuid, uuid, text, text, jsonb, text, uuid, uuid, text,
  text, text, uuid, boolean
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.execute_multi_batch_stage_movement(
  jsonb, uuid, uuid, date, text, text, text, text, text, text,
  uuid, uuid, uuid, text, text, jsonb, text, uuid, uuid, text,
  text, text, uuid, boolean
) TO authenticated;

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
  p_coloring_vendor_name text DEFAULT NULL,
  p_location text DEFAULT NULL,
  p_source_location text DEFAULT NULL,
  p_allocation_id uuid DEFAULT NULL,
  p_receive_from_vendor_first boolean DEFAULT false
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
  v_from_seq integer;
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

  SELECT sequence_no INTO v_from_seq FROM public.stages WHERE id = p_from_stage_id;

  -- Canonical lock order: production_orders -> material_allocations -> inward_batches
  IF v_from_seq IN (1, 2) THEN
    PERFORM 1
    FROM public.production_orders po
    WHERE po.id = (SELECT order_id FROM public.inward_batches WHERE id = p_batch_id)
    FOR UPDATE;

    PERFORM 1
    FROM public.material_allocations ma
    WHERE ma.order_id = (SELECT order_id FROM public.inward_batches WHERE id = p_batch_id)
    ORDER BY ma.id
    FOR UPDATE;
  END IF;

  SELECT id INTO v_batch_exists FROM public.inward_batches WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Batch with ID % not found.', p_batch_id;
  END IF;

  PERFORM set_config('app.finishing_rpc', 'true', true);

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
      coloring_vendor_id, coloring_vendor_name, location, remarks, done_by
    ) VALUES (
      p_batch_id, p_from_stage_id, p_to_stage_id, p_qty_forward, COALESCE(p_moved_on, current_date),
      p_variant_name, p_cap_name, p_atomizer_name, p_box_name, p_color, p_printing_design,
      p_cap_item_id, p_atomizer_item_id, p_box_item_id,
      p_cap_qty_used, p_atomizer_qty_used, p_box_qty_used,
      p_coloring_vendor_id, NULLIF(trim(COALESCE(p_coloring_vendor_name, '')), ''),
      NULLIF(trim(COALESCE(p_location, '')), ''), p_remarks, p_done_by
    ) RETURNING id INTO v_forward_id;

    PERFORM public._apply_outward_finishing_sync(
      p_batch_id, p_from_stage_id, p_to_stage_id, p_qty_forward, v_forward_id,
      COALESCE(p_moved_on, current_date), p_color, p_coloring_vendor_id, p_coloring_vendor_name,
      p_location, p_source_location, p_allocation_id, p_receive_from_vendor_first,
      p_remarks, p_done_by
    );
  END IF;

  IF COALESCE(p_qty_scrapped, 0) > 0 THEN
    v_scrap_remark := TRIM(CONCAT('[SCRAP: ', COALESCE(p_scrap_reason, 'Loss on transfer'), '] ', COALESCE(p_remarks, '')));

    INSERT INTO public.stage_movements (
      batch_id, from_stage_id, to_stage_id, qty_moved, moved_on,
      variant_name, color, printing_design, cap_name, atomizer_name, box_name,
      coloring_vendor_id, coloring_vendor_name, location, remarks, done_by
    ) VALUES (
      p_batch_id, p_from_stage_id, v_effective_scrap_stage, p_qty_scrapped, COALESCE(p_moved_on, current_date),
      p_variant_name, p_color, p_printing_design, p_cap_name, p_atomizer_name, p_box_name,
      p_coloring_vendor_id, NULLIF(trim(COALESCE(p_coloring_vendor_name, '')), ''),
      NULLIF(trim(COALESCE(p_location, '')), ''), v_scrap_remark, p_done_by
    ) RETURNING id INTO v_scrap_id;

    IF v_from_seq = 2 THEN
      PERFORM public._apply_outward_finishing_sync(
        p_batch_id, p_from_stage_id, v_effective_scrap_stage, p_qty_scrapped, v_scrap_id,
        COALESCE(p_moved_on, current_date), p_color, p_coloring_vendor_id, p_coloring_vendor_name,
        p_location, p_source_location, p_allocation_id, p_receive_from_vendor_first,
        v_scrap_remark, p_done_by
      );
    END IF;
  END IF;

  PERFORM set_config('app.finishing_rpc', 'false', true);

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
  text, text, text, uuid, uuid, uuid, integer, integer, integer, text, text, date, uuid, text,
  text, text, uuid, boolean
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_split_movement_and_scrap(
  uuid, uuid, uuid, integer, integer, text, uuid, text, text, text,
  text, text, text, uuid, uuid, uuid, integer, integer, integer, text, text, date, uuid, text,
  text, text, uuid, boolean
) TO authenticated;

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
  p_moved_on date DEFAULT current_date,
  p_receive_from_vendor_first boolean DEFAULT false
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
  v_from_seq integer;
  v_v_color text;
  v_v_vendor_id uuid;
  v_v_vendor_name text;
  v_v_loc text;
  v_v_source_loc text;
  v_v_alloc_id uuid;
  v_common_alloc_id uuid := NULL;
  v_distinct_alloc_count integer := 0;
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

  SELECT sequence_no INTO v_from_seq FROM public.stages WHERE id = p_from_stage_id;

  -- Canonical lock order: production_orders -> material_allocations -> inward_batches
  IF v_from_seq IN (1, 2) THEN
    PERFORM 1
    FROM public.production_orders po
    WHERE po.id = (SELECT order_id FROM public.inward_batches WHERE id = p_batch_id)
    FOR UPDATE;

    PERFORM 1
    FROM public.material_allocations ma
    WHERE ma.order_id = (SELECT order_id FROM public.inward_batches WHERE id = p_batch_id)
    ORDER BY ma.id
    FOR UPDATE;
  END IF;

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

  PERFORM set_config('app.finishing_rpc', 'true', true);

  FOR v_elem IN SELECT * FROM jsonb_array_elements(COALESCE(p_variants, '[]'::jsonb))
  LOOP
    v_qty := COALESCE((v_elem->>'qty')::integer, 0);
    IF v_qty > 0 THEN
      v_combined_remarks := NULLIF(TRIM(CONCAT_WS(' • ', NULLIF(v_elem->>'remarks', ''), NULLIF(p_general_remarks, ''))), '');
      v_v_color := NULLIF(v_elem->>'color', '');
      v_v_vendor_id := (NULLIF(v_elem->>'coloring_vendor_id', ''))::uuid;
      v_v_vendor_name := NULLIF(trim(COALESCE(v_elem->>'coloring_vendor_name', '')), '');
      v_v_loc := NULLIF(trim(COALESCE(v_elem->>'location', '')), '');
      v_v_source_loc := NULLIF(trim(COALESCE(v_elem->>'source_location', '')), '');
      v_v_alloc_id := (NULLIF(v_elem->>'allocation_id', ''))::uuid;

      IF v_v_alloc_id IS NOT NULL THEN
        IF v_distinct_alloc_count = 0 THEN
          v_common_alloc_id := v_v_alloc_id;
          v_distinct_alloc_count := 1;
        ELSIF v_common_alloc_id IS DISTINCT FROM v_v_alloc_id THEN
          v_common_alloc_id := NULL;
          v_distinct_alloc_count := v_distinct_alloc_count + 1;
        END IF;
      END IF;

      INSERT INTO public.stage_movements (
        batch_id, from_stage_id, to_stage_id, qty_moved, moved_on,
        variant_name, color, printing_design, cap_name, atomizer_name, box_name,
        cap_item_id, atomizer_item_id, box_item_id,
        cap_qty_used, atomizer_qty_used, box_qty_used,
        coloring_vendor_id, coloring_vendor_name, location,
        remarks, done_by
      ) VALUES (
        p_batch_id,
        p_from_stage_id,
        p_to_stage_id,
        v_qty,
        COALESCE(p_moved_on, current_date),
        NULLIF(v_elem->>'variant_name', ''),
        v_v_color,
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
        v_v_vendor_id,
        v_v_vendor_name,
        v_v_loc,
        v_combined_remarks,
        p_done_by
      ) RETURNING id INTO v_curr_id;

      PERFORM public._apply_outward_finishing_sync(
        p_batch_id, p_from_stage_id, p_to_stage_id, v_qty, v_curr_id,
        COALESCE(p_moved_on, current_date), v_v_color, v_v_vendor_id, v_v_vendor_name,
        v_v_loc, v_v_source_loc, v_v_alloc_id, p_receive_from_vendor_first,
        v_combined_remarks, p_done_by
      );

      v_inserted_ids := array_append(v_inserted_ids, v_curr_id);
    END IF;
  END LOOP;

  IF COALESCE(p_scrapped_qty, 0) > 0 THEN
    v_scrap_remark := TRIM(CONCAT('[SCRAP: ', COALESCE(p_scrap_reason, 'Multi-variant split loss'), '] ', COALESCE(p_general_remarks, '')));

    INSERT INTO public.stage_movements (
      batch_id, from_stage_id, to_stage_id, qty_moved, moved_on,
      color, coloring_vendor_id, coloring_vendor_name, location, remarks, done_by
    ) VALUES (
      p_batch_id,
      p_from_stage_id,
      v_effective_scrap_stage,
      p_scrapped_qty,
      COALESCE(p_moved_on, current_date),
      NULL, NULL, NULL, NULL,
      v_scrap_remark,
      p_done_by
    ) RETURNING id INTO v_scrap_id;

    IF v_from_seq = 2 THEN
      PERFORM public._apply_outward_finishing_sync(
        p_batch_id, p_from_stage_id, v_effective_scrap_stage, p_scrapped_qty, v_scrap_id,
        COALESCE(p_moved_on, current_date), NULL, NULL, NULL,
        NULL, NULL, CASE WHEN v_distinct_alloc_count = 1 THEN v_common_alloc_id ELSE NULL END,
        p_receive_from_vendor_first,
        v_scrap_remark, p_done_by
      );
    END IF;
  END IF;

  PERFORM set_config('app.finishing_rpc', 'false', true);

  RETURN jsonb_build_object(
    'movement_ids', to_jsonb(v_inserted_ids),
    'scrap_id', v_scrap_id,
    'variant_count', COALESCE(array_length(v_inserted_ids, 1), 0),
    'scrapped_qty', p_scrapped_qty
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_multi_variant_movements(
  uuid, uuid, uuid, jsonb, integer, text, uuid, text, text, date, boolean
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_multi_variant_movements(
  uuid, uuid, uuid, jsonb, integer, text, uuid, text, text, date, boolean
) TO authenticated;

-- ------------------------------------------------------------
-- 11. Realtime publication
-- ------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'finishing_receipts'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.finishing_receipts;
    END IF;
  END IF;
END;
$$;

NOTIFY pgrst, 'reload schema';
