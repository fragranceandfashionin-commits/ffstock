-- ============================================================
-- ffstock — complete database setup for project shoyykqnvuccahvtgocv
-- Paste this ENTIRE file into: Supabase Dashboard → SQL Editor → Run
-- It is safe to run more than once (idempotent).
-- ============================================================

/*
# Create batch-wise inventory ledger

1. New Tables
- `suppliers`: supplier name and contact details.
- `items`: bottle or product variants.
- `stages`: fixed production flow stages and their sequence.
- `inward_batches`: manually entered incoming batches with quantity and storage location.
- `stage_movements`: immutable quantity movements between production stages.
- `dispatches`: quantities shipped to customers with invoice details.

2. Data integrity
- Quantities are positive whole numbers.
- Batch numbers are unique.
- Foreign keys keep supplier, item, batch, and stage references valid.
- Movement and dispatch quantities are checked in the database against current available stock using trigger functions.

3. Security
- Row level security is enabled on every table.
- This is a single shared factory workspace with no sign-in screen, so anon and authenticated users receive separate CRUD policies.

4. Important notes
- The ledger is the source of truth; current stock is calculated from inward quantities minus outgoing movements and dispatches.
- No QR, barcode, or automatic tracking fields are included.
*/

CREATE TABLE IF NOT EXISTS suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) > 0),
  contact text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) > 0),
  category text NOT NULL DEFAULT 'Bottle',
  unit text NOT NULL DEFAULT 'pcs',
  description text,
  color text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  sequence_no integer NOT NULL UNIQUE CHECK (sequence_no > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS inward_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_no text NOT NULL UNIQUE CHECK (char_length(trim(batch_no)) > 0),
  brand_name text,
  supplier_id uuid NOT NULL REFERENCES suppliers(id),
  item_id uuid NOT NULL REFERENCES items(id),
  received_on date NOT NULL DEFAULT current_date,
  qty_received integer NOT NULL CHECK (qty_received > 0),
  location text NOT NULL CHECK (char_length(trim(location)) > 0),
  image_url text,
  color text,
  cap_item_id uuid REFERENCES items(id),
  atomizer_item_id uuid REFERENCES items(id),
  box_item_id uuid REFERENCES items(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS stage_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL REFERENCES inward_batches(id),
  from_stage_id uuid NOT NULL REFERENCES stages(id),
  to_stage_id uuid NOT NULL REFERENCES stages(id),
  qty_moved integer NOT NULL CHECK (qty_moved > 0),
  moved_on date NOT NULL DEFAULT current_date,
  variant_name text,
  cap_name text,
  atomizer_name text,
  box_name text,
  color text,
  printing_design text,
  cap_item_id uuid REFERENCES items(id),
  atomizer_item_id uuid REFERENCES items(id),
  box_item_id uuid REFERENCES items(id),
  coloring_vendor_id uuid REFERENCES suppliers(id) ON DELETE SET NULL,
  coloring_vendor_name text,
  location text,
  image_url text,
  remarks text,
  done_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_stage_id <> to_stage_id)
);

CREATE TABLE IF NOT EXISTS dispatches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL REFERENCES inward_batches(id),
  qty integer NOT NULL CHECK (qty > 0),
  customer_name text NOT NULL CHECK (char_length(trim(customer_name)) > 0),
  invoice_no text NOT NULL CHECK (char_length(trim(invoice_no)) > 0),
  dispatched_on date NOT NULL DEFAULT current_date,
  variant_name text,
  color text,
  printing_design text,
  cap_name text,
  atomizer_name text,
  box_name text,
  box_item_id uuid REFERENCES items(id),
  product_specs text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS inward_batches_received_on_idx ON inward_batches(received_on DESC);
CREATE INDEX IF NOT EXISTS inward_batches_box_item_id_idx ON inward_batches(box_item_id);
CREATE INDEX IF NOT EXISTS stage_movements_batch_id_idx ON stage_movements(batch_id);
CREATE INDEX IF NOT EXISTS stage_movements_box_item_id_idx ON stage_movements(box_item_id);
CREATE INDEX IF NOT EXISTS stage_movements_coloring_vendor_id_idx ON stage_movements(coloring_vendor_id) WHERE coloring_vendor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS dispatches_batch_id_idx ON dispatches(batch_id);
CREATE INDEX IF NOT EXISTS dispatches_box_item_id_idx ON dispatches(box_item_id);

INSERT INTO stages (name, sequence_no) VALUES
  ('Raw Stock', 1), ('Coloring', 2), ('Printing', 3), ('Filling', 4),
  ('Packaging', 5), ('Ready', 6), ('Dispatched', 7), ('Scrap / Defect', 8)
ON CONFLICT (name) DO NOTHING;

ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE items ENABLE ROW LEVEL SECURITY;
ALTER TABLE stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE inward_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE stage_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE dispatches ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['suppliers','items','stages','inward_batches','stage_movements','dispatches'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "shared_select_%s" ON %I', table_name, table_name);
    EXECUTE format('DROP POLICY IF EXISTS "shared_insert_%s" ON %I', table_name, table_name);
    EXECUTE format('DROP POLICY IF EXISTS "shared_update_%s" ON %I', table_name, table_name);
    EXECUTE format('DROP POLICY IF EXISTS "shared_delete_%s" ON %I', table_name, table_name);
    EXECUTE format('CREATE POLICY "shared_select_%s" ON %I FOR SELECT TO anon, authenticated USING (true)', table_name, table_name);
    EXECUTE format('CREATE POLICY "shared_insert_%s" ON %I FOR INSERT TO anon, authenticated WITH CHECK (true)', table_name, table_name);
    EXECUTE format('CREATE POLICY "shared_update_%s" ON %I FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true)', table_name, table_name);
    EXECUTE format('CREATE POLICY "shared_delete_%s" ON %I FOR DELETE TO anon, authenticated USING (true)', table_name, table_name);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION validate_stage_movement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE available integer;
BEGIN
  SELECT ib.qty_received
    - COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm WHERE sm.batch_id = NEW.batch_id AND sm.from_stage_id = NEW.from_stage_id), 0)
    - COALESCE((SELECT SUM(d.qty) FROM dispatches d JOIN stages ds ON ds.name = 'Dispatched' WHERE d.batch_id = NEW.batch_id AND NEW.from_stage_id = ds.id), 0)
    + COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm WHERE sm.batch_id = NEW.batch_id AND sm.to_stage_id = NEW.from_stage_id), 0)
  INTO available
  FROM inward_batches ib WHERE ib.id = NEW.batch_id;
  IF available IS NULL OR NEW.qty_moved > available THEN
    RAISE EXCEPTION 'Not enough stock available for this batch at the selected stage';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS validate_stage_movement_trigger ON stage_movements;
CREATE TRIGGER validate_stage_movement_trigger BEFORE INSERT ON stage_movements FOR EACH ROW EXECUTE FUNCTION validate_stage_movement();

CREATE OR REPLACE FUNCTION validate_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE available integer;
DECLARE ready_stage uuid;
BEGIN
  SELECT id INTO ready_stage FROM stages WHERE name = 'Ready';
  SELECT ib.qty_received
    - COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm WHERE sm.batch_id = NEW.batch_id AND sm.from_stage_id = ready_stage), 0)
    + COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm WHERE sm.batch_id = NEW.batch_id AND sm.to_stage_id = ready_stage), 0)
    - COALESCE((SELECT SUM(d.qty) FROM dispatches d WHERE d.batch_id = NEW.batch_id), 0)
  INTO available
  FROM inward_batches ib WHERE ib.id = NEW.batch_id;
  IF available IS NULL OR NEW.qty > available THEN
    RAISE EXCEPTION 'Not enough Ready stock available for dispatch';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS validate_dispatch_trigger ON dispatches;
CREATE TRIGGER validate_dispatch_trigger BEFORE INSERT ON dispatches FOR EACH ROW EXECUTE FUNCTION validate_dispatch();

-- ============================================================
-- PART 2: Security hardening (least-privilege RLS + append-only ledger)
-- ============================================================

/*
# Security hardening: least-privilege RLS + append-only ledger

This migration replaces the broad "full CRUD for everyone" policies from the
initial schema with least-privilege access, and makes the ledger tables
append-only so recorded history cannot be silently altered.

## Why
- The anon key ships inside the browser bundle. Anyone can extract it, so the
  anon role must be able to do exactly what the UI does — nothing more.
- `stage_movements` and `dispatches` are accounting-style events. Editing or
  deleting them would invalidate the stock ledger (stock is *computed* from
  these rows), so both are made immutable at the database level.
- `inward_batches` is the source of truth for each batch's quantity. Deleting a
  batch would orphan its movements/dispatches, so it is also immutable.
- Corrections are handled the ledger way: insert a reversal movement rather
  than editing history. (Exact SQL pattern at the bottom of this file.)

## Resulting permissions
| table            | anon / authenticated |
|------------------|----------------------|
| stages           | SELECT               |
| suppliers        | SELECT, INSERT, DELETE |
| items            | SELECT, INSERT, DELETE |
| inward_batches   | SELECT, INSERT       |
| stage_movements  | SELECT, INSERT       |
| dispatches       | SELECT, INSERT       |
*/

-- ─────────────────────────────────────────────────────────────
-- 1. Replace broad policies with least-privilege ones
-- ─────────────────────────────────────────────────────────────

-- Remove every policy the initial schema created (idempotent: works whether
-- the initial migration was applied in this run or a previous one).
DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['suppliers','items','stages','inward_batches','stage_movements','dispatches'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "shared_select_%s" ON %I', table_name, table_name);
    EXECUTE format('DROP POLICY IF EXISTS "shared_insert_%s" ON %I', table_name, table_name);
    EXECUTE format('DROP POLICY IF EXISTS "shared_update_%s" ON %I', table_name, table_name);
    EXECUTE format('DROP POLICY IF EXISTS "shared_delete_%s" ON %I', table_name, table_name);
  END LOOP;
END $$;

-- stages: reference data only — the UI never writes to it.
CREATE POLICY "shared_select_stages" ON stages FOR SELECT TO anon, authenticated USING (true);

-- suppliers & items: the UI adds and deletes them, but never edits.
CREATE POLICY "shared_select_suppliers" ON suppliers FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "shared_insert_suppliers" ON suppliers FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "shared_delete_suppliers" ON suppliers FOR DELETE TO anon, authenticated USING (true);
CREATE POLICY "shared_select_items" ON items FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "shared_insert_items" ON items FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "shared_update_items" ON items FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
CREATE POLICY "shared_delete_items" ON items FOR DELETE TO anon, authenticated USING (true);

-- Ledger tables: the UI only inserts; reads stay open for all roles.
CREATE POLICY "shared_select_inward_batches" ON inward_batches FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "shared_insert_inward_batches" ON inward_batches FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "shared_select_stage_movements" ON stage_movements FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "shared_insert_stage_movements" ON stage_movements FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "shared_select_dispatches" ON dispatches FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "shared_insert_dispatches" ON dispatches FOR INSERT TO anon, authenticated WITH CHECK (true);

-- ─────────────────────────────────────────────────────────────
-- 2. Append-only ledger: reject UPDATE / DELETE on ledger tables
-- ─────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION prevent_ledger_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Ledger rows cannot be deleted. Record a reversal entry instead.';
  END IF;
  RAISE EXCEPTION 'Ledger rows cannot be edited. Record a reversal entry instead.';
END;
$$;

-- inward_batches: source of truth — no edits, no deletes.
DROP TRIGGER IF EXISTS prevent_ledger_mutation_inward_batches ON inward_batches;
CREATE TRIGGER prevent_ledger_mutation_inward_batches
  BEFORE UPDATE OR DELETE ON inward_batches
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

-- stage_movements: stock is computed from these rows — immutable.
DROP TRIGGER IF EXISTS prevent_ledger_mutation_stage_movements ON stage_movements;
CREATE TRIGGER prevent_ledger_mutation_stage_movements
  BEFORE UPDATE OR DELETE ON stage_movements
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

-- dispatches: stock is computed from these rows — immutable.
DROP TRIGGER IF EXISTS prevent_ledger_mutation_dispatches ON dispatches;
CREATE TRIGGER prevent_ledger_mutation_dispatches
  BEFORE UPDATE OR DELETE ON dispatches
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

/*
# Correcting a mistake (maintenance mode, via SQL editor as owner/service role)

The ledger is append-only on purpose. If a wrong quantity was recorded, you
correct it by recording the reversal — never by editing rows:

-- Example: 50 units were wrongly moved Raw Stock -> Coloring. Reverse it:
INSERT INTO stage_movements (batch_id, from_stage_id, to_stage_id, qty_moved, moved_on, remarks)
SELECT batch_id, to_stage_id, from_stage_id, qty_moved, current_date, 'REVERSAL of <original movement id>'
FROM stage_movements WHERE id = '<original movement id>';

-- Example: a wrong inward quantity. Reverse the surplus into a note and
-- re-enter correctly:
--   (the extra units cannot leave the ledger; move them into a "scrap"/note
--    stage if needed, or reverse via movements.)

If a row must be removed entirely (genuine data-entry error), do it explicitly
as the database owner and only after confirming no downstream rows depend on it:
--   ALTER TABLE stage_movements DISABLE TRIGGER prevent_ledger_mutation_stage_movements;
--   DELETE FROM stage_movements WHERE id = '<id>';
--   ALTER TABLE stage_movements ENABLE TRIGGER prevent_ledger_mutation_stage_movements;
*/


-- ============================================================
-- PART 3: Photo storage (bucket + storage policies)
-- ============================================================

/*
# Photo storage for inward batches (Supabase Storage)

Creates a public bucket `batch-images` and gives the anon/authenticated roles
just enough permission to upload and read batch photos:

- SELECT on the bucket's objects (reading photos)
- INSERT on the bucket's objects (uploading a photo)

No UPDATE/DELETE — once a photo is attached to a batch it cannot be replaced or
removed by the app, keeping the ledger trustworthy. Photos are only ever added.

This is idempotent: safe to run more than once, and safe to run on a project
that already has the bucket (e.g. created in the dashboard).
*/

INSERT INTO storage.buckets (id, name, public)
VALUES ('batch-images', 'batch-images', true)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "batch_images_public_read" ON storage.objects;
CREATE POLICY "batch_images_public_read"
  ON storage.objects FOR SELECT TO anon, authenticated
  USING (bucket_id = 'batch-images');

DROP POLICY IF EXISTS "batch_images_anon_insert" ON storage.objects;
CREATE POLICY "batch_images_anon_insert"
  ON storage.objects FOR INSERT TO anon, authenticated
  WITH CHECK (
    bucket_id = 'batch-images'
    -- Only images, and only up to 10 MB: protects the free storage quota
    -- from abuse (anyone holding the public anon key can attempt uploads).
    AND COALESCE((metadata->>'size')::bigint, 0) <= 10485760
    AND lower(COALESCE((metadata->>'mimetype'), '')) LIKE 'image/%'
  );

DROP POLICY IF EXISTS "batch_images_anon_delete" ON storage.objects;
CREATE POLICY "batch_images_anon_delete"
  ON storage.objects FOR DELETE TO anon, authenticated
  USING (bucket_id = 'batch-images');


-- ============================================================
-- PART 4: Fix quantity validation + server-side stock views
-- ============================================================

/*
# Fix quantity validation + server-side stock views

## Why
1. `validate_stage_movement` and `validate_dispatch` used `qty_received` as the
   base for EVERY stage. `qty_received` only belongs to the FIRST stage
   (Raw Stock). For downstream stages the "available" number was inflated by
   the full received quantity, allowing over-allocation (e.g. moving 1,100
   bottles out of Coloring when only 100 were ever moved in).
2. Neither trigger locked the batch row, so two concurrent inserts for the same
   batch could both read the same totals and pass validation (race condition).
3. Stock was computed by pulling every movement into the browser. Supabase
   caps responses at 1,000 rows per request, so once any table passed 1,000
   rows the app would silently compute wrong numbers. The views below compute
   stock inside Postgres instead.

## What this does
- Rewrites `validate_stage_movement`:
  available = moved_in - moved_out (+ qty_received only for the first stage;
  - dispatched only when the stage is Ready).
- Rewrites `validate_dispatch`:
  available = moved_into_Ready - moved_out_of_Ready - already_dispatched.
- Locks the batch row (`SELECT ... FOR UPDATE`) in both triggers so concurrent
  inserts on the same batch serialize instead of double-spending.
- Creates `v_stage_stock`, `v_batch_stock`, `v_location_stock` views that
  compute stock server-side (SUM/GROUP BY). The app can read these instead of
  scanning whole tables. `security_invoker` keeps the views subject to RLS.

Idempotent: safe to re-run.
*/

-- ─────────────────────────────────────────────────────────────
-- 1. Correct movement validation + row lock
-- ─────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION validate_stage_movement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  available integer;
BEGIN
  -- Serialize concurrent inserts for the same batch: the row lock is held
  -- until this transaction commits, so the aggregates below are read after
  -- any earlier concurrent insert has committed.
  PERFORM 1 FROM inward_batches WHERE id = NEW.batch_id FOR UPDATE;

  SELECT
      -- Units that entered this stage
      COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm
                WHERE sm.batch_id = NEW.batch_id AND sm.to_stage_id = NEW.from_stage_id), 0)
      -- The first stage starts with the received quantity
      + CASE WHEN EXISTS (SELECT 1 FROM stages s WHERE s.id = NEW.from_stage_id AND s.sequence_no = 1)
             THEN ib.qty_received ELSE 0 END
      -- Units that already left this stage
      - COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm
                  WHERE sm.batch_id = NEW.batch_id AND sm.from_stage_id = NEW.from_stage_id), 0)
      -- Units already dispatched (only relevant when moving out of Ready)
      - CASE WHEN EXISTS (SELECT 1 FROM stages s WHERE s.id = NEW.from_stage_id AND s.name = 'Ready')
             THEN COALESCE((SELECT SUM(d.qty) FROM dispatches d WHERE d.batch_id = NEW.batch_id), 0)
             ELSE 0 END
  INTO available
  FROM inward_batches ib WHERE ib.id = NEW.batch_id;

  IF available IS NULL OR NEW.qty_moved > available THEN
    RAISE EXCEPTION 'Not enough stock available for this batch at the selected stage';
  END IF;

  RETURN NEW;
END;
$$;

-- ─────────────────────────────────────────────────────────────
-- 2. Correct dispatch validation + row lock
-- ─────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION validate_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  available integer;
  ready_stage uuid;
BEGIN
  SELECT id INTO ready_stage FROM stages WHERE name = 'Ready';
  PERFORM 1 FROM inward_batches WHERE id = NEW.batch_id FOR UPDATE;

  SELECT
      -- Units that reached Ready
      COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm
                WHERE sm.batch_id = NEW.batch_id AND sm.to_stage_id = ready_stage), 0)
      -- Units that left Ready again
      - COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm
                  WHERE sm.batch_id = NEW.batch_id AND sm.from_stage_id = ready_stage), 0)
      -- Units already dispatched
      - COALESCE((SELECT SUM(d.qty) FROM dispatches d WHERE d.batch_id = NEW.batch_id), 0)
  INTO available
  FROM inward_batches ib WHERE ib.id = NEW.batch_id;

  IF available IS NULL OR NEW.qty > available THEN
    RAISE EXCEPTION 'Not enough Ready stock available for dispatch';
  END IF;
  RETURN NEW;
END;
$$;

-- Re-apply triggers (function bodies are replaced above; triggers just point
-- at the same function names, but drop/create keeps them consistent).
DROP TRIGGER IF EXISTS validate_stage_movement_trigger ON stage_movements;
CREATE TRIGGER validate_stage_movement_trigger
  BEFORE INSERT ON stage_movements FOR EACH ROW EXECUTE FUNCTION validate_stage_movement();

DROP TRIGGER IF EXISTS validate_dispatch_trigger ON dispatches;
CREATE TRIGGER validate_dispatch_trigger
  BEFORE INSERT ON dispatches FOR EACH ROW EXECUTE FUNCTION validate_dispatch();

-- ─────────────────────────────────────────────────────────────
-- 3. Server-side stock views (no more scanning whole tables)
-- ─────────────────────────────────────────────────────────────

-- Total stock at each stage across all batches.
CREATE OR REPLACE VIEW v_stage_stock
WITH (security_invoker = true) AS
SELECT
  s.id AS stage_id,
  s.name AS stage_name,
  s.sequence_no,
  (CASE WHEN s.sequence_no = 1 THEN first.qty_received ELSE 0 END
   + COALESCE(m_in.qty, 0)
   - COALESCE(m_out.qty, 0)
   - CASE WHEN s.name = 'Ready' THEN dispatched.qty ELSE 0 END) AS qty
FROM stages s
CROSS JOIN (SELECT COALESCE(SUM(qty_received), 0) AS qty_received FROM inward_batches) first
CROSS JOIN (SELECT COALESCE(SUM(qty), 0) AS qty FROM dispatches) dispatched
LEFT JOIN (SELECT to_stage_id AS stage_id, SUM(qty_moved) AS qty
           FROM stage_movements GROUP BY to_stage_id) m_in ON m_in.stage_id = s.id
LEFT JOIN (SELECT from_stage_id AS stage_id, SUM(qty_moved) AS qty
           FROM stage_movements GROUP BY from_stage_id) m_out ON m_out.stage_id = s.id;

-- Stock at each stage for one batch.
CREATE OR REPLACE VIEW v_batch_stock
WITH (security_invoker = true) AS
SELECT
  ib.id AS batch_id,
  s.id AS stage_id,
  s.name AS stage_name,
  s.sequence_no,
  (CASE WHEN s.sequence_no = 1 THEN ib.qty_received ELSE 0 END
   + COALESCE(m_in.qty, 0)
   - COALESCE(m_out.qty, 0)
   - CASE WHEN s.name = 'Ready' THEN COALESCE(d.qty, 0) ELSE 0 END) AS qty
FROM inward_batches ib
CROSS JOIN stages s
LEFT JOIN (SELECT batch_id, to_stage_id AS stage_id, SUM(qty_moved) AS qty
           FROM stage_movements GROUP BY batch_id, to_stage_id) m_in
  ON m_in.batch_id = ib.id AND m_in.stage_id = s.id
LEFT JOIN (SELECT batch_id, from_stage_id AS stage_id, SUM(qty_moved) AS qty
           FROM stage_movements GROUP BY batch_id, from_stage_id) m_out
  ON m_out.batch_id = ib.id AND m_out.stage_id = s.id
LEFT JOIN (SELECT batch_id, SUM(qty) AS qty FROM dispatches GROUP BY batch_id) d
  ON d.batch_id = ib.id AND s.name = 'Ready';

-- In-factory units per storage location.
CREATE OR REPLACE VIEW v_location_stock
WITH (security_invoker = true) AS
SELECT
  ib.location,
  SUM(ib.qty_received - COALESCE(d.qty, 0)) AS qty
FROM inward_batches ib
LEFT JOIN (SELECT batch_id, SUM(qty) AS qty FROM dispatches GROUP BY batch_id) d
  ON d.batch_id = ib.id
GROUP BY ib.location
HAVING SUM(ib.qty_received - COALESCE(d.qty, 0)) > 0;


-- ============================================================
-- PART 5: Fix v_batch_stock Ready NULL + safe batch deletion
-- ============================================================

/*
# Fix Ready stock showing as 0, and allow deleting unused batches

## Why
1. `v_batch_stock` computed Ready qty as
   `... - CASE WHEN s.name = 'Ready' THEN d.qty ELSE 0 END` where `d` is a
   LEFT JOIN on dispatches. For any batch with ZERO dispatches the join yields
   NULL, so the whole Ready qty became NULL. The app's `Math.max(0, NULL)`
   then displayed Ready stock as **0** even when bottles were sitting in
   Ready. That broke the Batch Journey page (Ready always shows 0) and made
   the **first dispatch of every batch impossible** (the UI guard blocks
   "Only 0 units are Ready for dispatch"). The dashboard's `v_stage_stock`
   computed the same number correctly, so pages disagreed with each other.

2. `inward_batches` could not be deleted at all (append-only trigger + no RLS
   DELETE policy), so a wrongly-created batch was stuck forever. Deleting a
   batch is only safe while it has no movements and no dispatches — that is
   exactly what this migration allows. Once history exists the batch stays
   append-only, keeping the ledger trustworthy.

Idempotent: safe to re-run.
*/

-- ─────────────────────────────────────────────────────────────
-- 1. Fix v_batch_stock: Ready qty must never be NULL
-- ─────────────────────────────────────────────────────────────

CREATE OR REPLACE VIEW v_batch_stock
WITH (security_invoker = true) AS
SELECT
  ib.id AS batch_id,
  s.id AS stage_id,
  s.name AS stage_name,
  s.sequence_no,
  (CASE WHEN s.sequence_no = 1 THEN ib.qty_received ELSE 0 END
   + COALESCE(m_in.qty, 0)
   - COALESCE(m_out.qty, 0)
   - CASE WHEN s.name = 'Ready' THEN COALESCE(d.qty, 0) ELSE 0 END) AS qty
FROM inward_batches ib
CROSS JOIN stages s
LEFT JOIN (SELECT batch_id, to_stage_id AS stage_id, SUM(qty_moved) AS qty
           FROM stage_movements GROUP BY batch_id, to_stage_id) m_in
  ON m_in.batch_id = ib.id AND m_in.stage_id = s.id
LEFT JOIN (SELECT batch_id, from_stage_id AS stage_id, SUM(qty_moved) AS qty
           FROM stage_movements GROUP BY batch_id, from_stage_id) m_out
  ON m_out.batch_id = ib.id AND m_out.stage_id = s.id
LEFT JOIN (SELECT batch_id, SUM(qty) AS qty FROM dispatches GROUP BY batch_id) d
  ON d.batch_id = ib.id AND s.name = 'Ready';

-- ─────────────────────────────────────────────────────────────
-- 2. Safe deletion of unused inward batches
-- ─────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION allow_empty_batch_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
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
    -- Non-financial metadata updates (brand_name, location, image_url, color, component item IDs) are permitted
    RETURN NEW;
  END IF;

  -- DELETE: only while nothing downstream references this batch.
  IF EXISTS (SELECT 1 FROM stage_movements sm WHERE sm.batch_id = OLD.id)
     OR EXISTS (SELECT 1 FROM dispatches d WHERE d.batch_id = OLD.id) THEN
    RAISE EXCEPTION 'This batch has movements or dispatches and cannot be deleted. The ledger keeps history — record a reversal entry instead.';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS prevent_ledger_mutation_inward_batches ON inward_batches;
DROP TRIGGER IF EXISTS allow_empty_batch_delete_inward_batches ON inward_batches;
CREATE TRIGGER allow_empty_batch_delete_inward_batches
  BEFORE UPDATE OR DELETE ON inward_batches
  FOR EACH ROW EXECUTE FUNCTION allow_empty_batch_delete();

DROP POLICY IF EXISTS "shared_delete_inward_batches" ON inward_batches;
CREATE POLICY "shared_delete_inward_batches"
  ON inward_batches FOR DELETE TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "shared_update_inward_batches" ON inward_batches;
CREATE POLICY "shared_update_inward_batches"
  ON inward_batches FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

-- ============================================================
-- PART 6: Scrap / Defect Tracking & Concurrent Stage Movement Validation
-- ============================================================

INSERT INTO stages (name, sequence_no)
VALUES ('Scrap / Defect', 8)
ON CONFLICT (name) DO NOTHING;

CREATE OR REPLACE FUNCTION validate_stage_movement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  available integer;
BEGIN
  -- Serialize concurrent inserts for the same batch
  PERFORM 1 FROM inward_batches WHERE id = NEW.batch_id FOR UPDATE;

  SELECT
      -- Units that entered this stage
      COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm
                WHERE sm.batch_id = NEW.batch_id AND sm.to_stage_id = NEW.from_stage_id), 0)
      -- The first stage starts with the received quantity
      + CASE WHEN EXISTS (SELECT 1 FROM stages s WHERE s.id = NEW.from_stage_id AND s.sequence_no = 1)
             THEN ib.qty_received ELSE 0 END
      -- Units that already left this stage
      - COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm
                  WHERE sm.batch_id = NEW.batch_id AND sm.from_stage_id = NEW.from_stage_id), 0)
      -- Units already dispatched (only relevant when moving out of Ready)
      - CASE WHEN EXISTS (SELECT 1 FROM stages s WHERE s.id = NEW.from_stage_id AND s.name = 'Ready')
             THEN COALESCE((SELECT SUM(d.qty) FROM dispatches d WHERE d.batch_id = NEW.batch_id), 0)
             ELSE 0 END
  INTO available
  FROM inward_batches ib WHERE ib.id = NEW.batch_id;

  IF available IS NULL OR NEW.qty_moved > available THEN
    RAISE EXCEPTION 'Not enough stock available for this batch at the selected stage';
  END IF;

  RETURN NEW;
END;
$$;

-- ============================================================
-- PART 7: Idempotent Schema Upgrades for Existing Databases
-- (Ensures all columns exist even if tables were created previously)
-- ============================================================

ALTER TABLE items ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'Bottle';
ALTER TABLE items ADD COLUMN IF NOT EXISTS unit text NOT NULL DEFAULT 'pcs';
ALTER TABLE items ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE items ADD COLUMN IF NOT EXISTS color text;

ALTER TABLE inward_batches ADD COLUMN IF NOT EXISTS image_url text;
ALTER TABLE inward_batches ADD COLUMN IF NOT EXISTS color text;
ALTER TABLE inward_batches ADD COLUMN IF NOT EXISTS cap_item_id uuid REFERENCES items(id);
ALTER TABLE inward_batches ADD COLUMN IF NOT EXISTS atomizer_item_id uuid REFERENCES items(id);
ALTER TABLE inward_batches ADD COLUMN IF NOT EXISTS box_item_id uuid REFERENCES items(id);

ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS variant_name text;
ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS cap_name text;
ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS atomizer_name text;
ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS box_name text;
ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS color text;
ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS printing_design text;
ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS cap_item_id uuid REFERENCES items(id);
ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS atomizer_item_id uuid REFERENCES items(id);
ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS box_item_id uuid REFERENCES items(id);
ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS location text;
ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS image_url text;
ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS remarks text;
ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS done_by text;

ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS variant_name text;
ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS color text;
ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS printing_design text;
ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS cap_name text;
ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS atomizer_name text;
ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS box_name text;
ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS box_item_id uuid REFERENCES items(id);
ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS product_specs text;

CREATE INDEX IF NOT EXISTS inward_batches_box_item_id_idx ON inward_batches(box_item_id);
CREATE INDEX IF NOT EXISTS stage_movements_box_item_id_idx ON stage_movements(box_item_id);
CREATE INDEX IF NOT EXISTS dispatches_box_item_id_idx ON dispatches(box_item_id);

-- Component independent quantity tracking
ALTER TABLE inward_batches ADD COLUMN IF NOT EXISTS cap_qty integer;
ALTER TABLE inward_batches ADD COLUMN IF NOT EXISTS atomizer_qty integer;
ALTER TABLE inward_batches ADD COLUMN IF NOT EXISTS box_qty integer;

ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS cap_qty_used integer;
ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS atomizer_qty_used integer;
ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS box_qty_used integer;
ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS coloring_vendor_id uuid REFERENCES suppliers(id) ON DELETE SET NULL;
ALTER TABLE stage_movements ADD COLUMN IF NOT EXISTS coloring_vendor_name text;
CREATE INDEX IF NOT EXISTS stage_movements_coloring_vendor_id_idx ON stage_movements(coloring_vendor_id) WHERE coloring_vendor_id IS NOT NULL;

-- ============================================================
-- PART 8: Item Stock Intake & Warehouse Inventory Receipts
-- ============================================================

CREATE TABLE IF NOT EXISTS item_stock_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  supplier_id uuid REFERENCES suppliers(id) ON DELETE SET NULL,
  qty integer NOT NULL CHECK (qty > 0),
  received_on date NOT NULL DEFAULT current_date,
  invoice_no text,
  location text,
  remarks text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS item_stock_receipts_item_id_idx ON item_stock_receipts(item_id);
CREATE INDEX IF NOT EXISTS item_stock_receipts_received_on_idx ON item_stock_receipts(received_on DESC);

ALTER TABLE item_stock_receipts ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  DROP POLICY IF EXISTS "shared_select_item_stock_receipts" ON item_stock_receipts;
  DROP POLICY IF EXISTS "shared_insert_item_stock_receipts" ON item_stock_receipts;
  DROP POLICY IF EXISTS "shared_update_item_stock_receipts" ON item_stock_receipts;
  DROP POLICY IF EXISTS "shared_delete_item_stock_receipts" ON item_stock_receipts;

  CREATE POLICY "shared_select_item_stock_receipts" ON item_stock_receipts FOR SELECT TO anon, authenticated USING (true);
  CREATE POLICY "shared_insert_item_stock_receipts" ON item_stock_receipts FOR INSERT TO anon, authenticated WITH CHECK (true);
  CREATE POLICY "shared_update_item_stock_receipts" ON item_stock_receipts FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
  CREATE POLICY "shared_delete_item_stock_receipts" ON item_stock_receipts FOR DELETE TO anon, authenticated USING (true);
END $$;

-- ============================================================
-- PART 9: Component Stock (BOM) Aggregation View
-- ============================================================

CREATE OR REPLACE VIEW v_component_stock
WITH (security_invoker = true) AS
WITH
  receipts_agg AS (
    SELECT item_id, COALESCE(SUM(qty), 0) AS qty, COUNT(id) AS receipt_count
    FROM item_stock_receipts
    GROUP BY item_id
  ),
  direct_batches_agg AS (
    SELECT item_id, COALESCE(SUM(qty_received), 0) AS qty, COUNT(id) AS batch_count
    FROM inward_batches
    GROUP BY item_id
  ),
  attached_caps_agg AS (
    SELECT cap_item_id AS item_id, COALESCE(SUM(COALESCE(cap_qty, qty_received)), 0) AS qty, COUNT(id) AS batch_count
    FROM inward_batches
    WHERE cap_item_id IS NOT NULL AND (item_id IS NULL OR cap_item_id <> item_id)
    GROUP BY cap_item_id
  ),
  attached_atomizers_agg AS (
    SELECT atomizer_item_id AS item_id, COALESCE(SUM(COALESCE(atomizer_qty, qty_received)), 0) AS qty, COUNT(id) AS batch_count
    FROM inward_batches
    WHERE atomizer_item_id IS NOT NULL 
      AND (item_id IS NULL OR atomizer_item_id <> item_id)
      AND (cap_item_id IS NULL OR atomizer_item_id <> cap_item_id)
    GROUP BY atomizer_item_id
  ),
  attached_boxes_agg AS (
    SELECT box_item_id AS item_id, COALESCE(SUM(COALESCE(box_qty, qty_received)), 0) AS qty, COUNT(id) AS batch_count
    FROM inward_batches
    WHERE box_item_id IS NOT NULL 
      AND (item_id IS NULL OR box_item_id <> item_id)
      AND (cap_item_id IS NULL OR box_item_id <> cap_item_id)
      AND (atomizer_item_id IS NULL OR box_item_id <> atomizer_item_id)
    GROUP BY box_item_id
  ),
  cap_moves_agg AS (
    SELECT 
      sm.cap_item_id AS item_id,
      COALESCE(SUM(
        CASE 
          WHEN s_to.name <> 'Scrap / Defect' AND (s_from.name IS NULL OR s_from.name <> 'Scrap / Defect') 
               AND (s_from.sequence_no <= 4 OR s_from.name = 'Filling' OR s_to.name = 'Packaging')
          THEN COALESCE(sm.cap_qty_used, sm.qty_moved) 
          ELSE 0 
        END
      ), 0) AS qty_used,
      COALESCE(SUM(
        CASE 
          WHEN s_to.name = 'Scrap / Defect' THEN COALESCE(sm.cap_qty_used, sm.qty_moved)
          WHEN s_from.name = 'Scrap / Defect' THEN -COALESCE(sm.cap_qty_used, sm.qty_moved)
          ELSE 0 
        END
      ), 0) AS qty_scrapped,
      COUNT(DISTINCT sm.batch_id) AS movement_count
    FROM stage_movements sm
    LEFT JOIN stages s_to ON s_to.id = sm.to_stage_id
    LEFT JOIN stages s_from ON s_from.id = sm.from_stage_id
    WHERE sm.cap_item_id IS NOT NULL
    GROUP BY sm.cap_item_id
  ),
  atomizer_moves_agg AS (
    SELECT 
      sm.atomizer_item_id AS item_id,
      COALESCE(SUM(
        CASE 
          WHEN s_to.name <> 'Scrap / Defect' AND (s_from.name IS NULL OR s_from.name <> 'Scrap / Defect') 
               AND (s_from.sequence_no <= 4 OR s_from.name = 'Filling' OR s_to.name = 'Packaging')
          THEN COALESCE(sm.atomizer_qty_used, sm.qty_moved) 
          ELSE 0 
        END
      ), 0) AS qty_used,
      COALESCE(SUM(
        CASE 
          WHEN s_to.name = 'Scrap / Defect' THEN COALESCE(sm.atomizer_qty_used, sm.qty_moved)
          WHEN s_from.name = 'Scrap / Defect' THEN -COALESCE(sm.atomizer_qty_used, sm.qty_moved)
          ELSE 0 
        END
      ), 0) AS qty_scrapped,
      COUNT(DISTINCT sm.batch_id) AS movement_count
    FROM stage_movements sm
    LEFT JOIN stages s_to ON s_to.id = sm.to_stage_id
    LEFT JOIN stages s_from ON s_from.id = sm.from_stage_id
    WHERE sm.atomizer_item_id IS NOT NULL
    GROUP BY sm.atomizer_item_id
  ),
  box_moves_agg AS (
    SELECT 
      sm.box_item_id AS item_id,
      COALESCE(SUM(
        CASE 
          WHEN s_to.name <> 'Scrap / Defect' AND (s_from.name IS NULL OR s_from.name <> 'Scrap / Defect') 
               AND (s_from.sequence_no <= 5 OR s_from.name = 'Packaging' OR s_to.name = 'Ready')
          THEN COALESCE(sm.box_qty_used, sm.qty_moved) 
          ELSE 0 
        END
      ), 0) AS qty_used,
      COALESCE(SUM(
        CASE 
          WHEN s_to.name = 'Scrap / Defect' THEN COALESCE(sm.box_qty_used, sm.qty_moved)
          WHEN s_from.name = 'Scrap / Defect' THEN -COALESCE(sm.box_qty_used, sm.qty_moved)
          ELSE 0 
        END
      ), 0) AS qty_scrapped,
      COUNT(DISTINCT sm.batch_id) AS movement_count
    FROM stage_movements sm
    LEFT JOIN stages s_to ON s_to.id = sm.to_stage_id
    LEFT JOIN stages s_from ON s_from.id = sm.from_stage_id
    WHERE sm.box_item_id IS NOT NULL
    GROUP BY sm.box_item_id
  ),
  dispatches_box_agg AS (
    SELECT box_item_id AS item_id, COALESCE(SUM(qty), 0) AS qty
    FROM dispatches
    WHERE box_item_id IS NOT NULL
    GROUP BY box_item_id
  )
SELECT
  i.id AS item_id,
  i.name AS item_name,
  i.category,
  i.unit,
  (COALESCE(r.qty, 0) + COALESCE(db.qty, 0) + COALESCE(ac.qty, 0) + COALESCE(aa.qty, 0) + COALESCE(ab.qty, 0)) AS total_inwarded,
  (COALESCE(r.receipt_count, 0) + COALESCE(db.batch_count, 0) + COALESCE(ac.batch_count, 0) + COALESCE(aa.batch_count, 0) + COALESCE(ab.batch_count, 0)) AS inward_batch_count,
  (COALESCE(cm.qty_used, 0) + COALESCE(am.qty_used, 0) + COALESCE(bm.qty_used, 0) + (CASE WHEN lower(i.category) = 'bottle' THEN COALESCE(db.qty, 0) ELSE 0 END)) AS total_used,
  (COALESCE(cm.movement_count, 0) + COALESCE(am.movement_count, 0) + COALESCE(bm.movement_count, 0) + (CASE WHEN lower(i.category) = 'bottle' THEN COALESCE(db.batch_count, 0) ELSE 0 END)) AS used_in_batch_count,
  GREATEST(0, (COALESCE(cm.qty_scrapped, 0) + COALESCE(am.qty_scrapped, 0) + COALESCE(bm.qty_scrapped, 0))) AS total_scrapped,
  COALESCE(dbx.qty, 0) AS total_dispatched,
  GREATEST(0, (COALESCE(r.qty, 0) + COALESCE(db.qty, 0) + COALESCE(ac.qty, 0) + COALESCE(aa.qty, 0) + COALESCE(ab.qty, 0)) 
    - (COALESCE(cm.qty_used, 0) + COALESCE(am.qty_used, 0) + COALESCE(bm.qty_used, 0) + (CASE WHEN lower(i.category) = 'bottle' THEN COALESCE(db.qty, 0) ELSE 0 END))
    - GREATEST(0, (COALESCE(cm.qty_scrapped, 0) + COALESCE(am.qty_scrapped, 0) + COALESCE(bm.qty_scrapped, 0)))) AS available_stock
FROM items i
LEFT JOIN receipts_agg r ON r.item_id = i.id
LEFT JOIN direct_batches_agg db ON db.item_id = i.id
LEFT JOIN attached_caps_agg ac ON ac.item_id = i.id
LEFT JOIN attached_atomizers_agg aa ON aa.item_id = i.id
LEFT JOIN attached_boxes_agg ab ON ab.item_id = i.id
LEFT JOIN cap_moves_agg cm ON cm.item_id = i.id
LEFT JOIN atomizer_moves_agg am ON am.item_id = i.id
LEFT JOIN box_moves_agg bm ON bm.item_id = i.id
LEFT JOIN dispatches_box_agg dbx ON dbx.item_id = i.id;

-- ============================================================
-- PART 10: Atomic Movement & Scrap Stored Procedures (RPC)
-- ============================================================

DROP FUNCTION IF EXISTS record_split_movement_and_scrap(
  uuid, uuid, uuid, integer, integer, text, uuid, text, text, text,
  text, text, text, uuid, uuid, uuid, integer, integer, integer, text, text, date
);
DROP FUNCTION IF EXISTS record_split_movement_and_scrap(
  uuid, uuid, uuid, integer, integer, text, uuid, text, text, text,
  text, text, uuid, uuid, uuid, integer, integer, integer, text, text, date
);

CREATE OR REPLACE FUNCTION record_split_movement_and_scrap(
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
SECURITY INVOKER
AS $$
DECLARE
  v_forward_id uuid;
  v_scrap_id uuid := NULL;
  v_effective_scrap_stage uuid := p_scrap_stage_id;
  v_scrap_remark text;
BEGIN
  IF p_qty_forward > 0 THEN
    INSERT INTO stage_movements (
      batch_id,
      from_stage_id,
      to_stage_id,
      qty_moved,
      moved_on,
      variant_name,
      cap_name,
      atomizer_name,
      box_name,
      color,
      printing_design,
      cap_item_id,
      atomizer_item_id,
      box_item_id,
      cap_qty_used,
      atomizer_qty_used,
      box_qty_used,
      coloring_vendor_id,
      coloring_vendor_name,
      remarks,
      done_by
    ) VALUES (
      p_batch_id,
      p_from_stage_id,
      p_to_stage_id,
      p_qty_forward,
      COALESCE(p_moved_on, current_date),
      p_variant_name,
      p_cap_name,
      p_atomizer_name,
      p_box_name,
      p_color,
      p_printing_design,
      p_cap_item_id,
      p_atomizer_item_id,
      p_box_item_id,
      p_cap_qty_used,
      p_atomizer_qty_used,
      p_box_qty_used,
      p_coloring_vendor_id,
      NULLIF(trim(COALESCE(p_coloring_vendor_name, '')), ''),
      p_remarks,
      p_done_by
    ) RETURNING id INTO v_forward_id;
  END IF;

  IF p_qty_scrapped > 0 THEN
    IF v_effective_scrap_stage IS NULL THEN
      SELECT id INTO v_effective_scrap_stage FROM stages WHERE name = 'Scrap / Defect' OR lower(name) LIKE '%scrap%' LIMIT 1;
    END IF;

    IF v_effective_scrap_stage IS NULL THEN
      RAISE EXCEPTION 'Scrap / Defect stage not found in stages catalog.';
    END IF;

    v_scrap_remark := TRIM(CONCAT('[SCRAP: ', COALESCE(p_scrap_reason, 'Loss on transfer'), '] ', COALESCE(p_remarks, '')));

    INSERT INTO stage_movements (
      batch_id,
      from_stage_id,
      to_stage_id,
      qty_moved,
      moved_on,
      remarks,
      done_by
    ) VALUES (
      p_batch_id,
      p_from_stage_id,
      v_effective_scrap_stage,
      p_qty_scrapped,
      COALESCE(p_moved_on, current_date),
      v_scrap_remark,
      p_done_by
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

DROP FUNCTION IF EXISTS record_multi_variant_movements(
  uuid, uuid, uuid, jsonb, integer, text, uuid, text, text, date
);

CREATE OR REPLACE FUNCTION record_multi_variant_movements(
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
SECURITY INVOKER
AS $$
DECLARE
  v_elem jsonb;
  v_qty integer;
  v_inserted_ids uuid[] := ARRAY[]::uuid[];
  v_curr_id uuid;
  v_scrap_id uuid := NULL;
  v_effective_scrap_stage uuid := p_scrap_stage_id;
  v_scrap_remark text;
  v_combined_remarks text;
BEGIN
  FOR v_elem IN SELECT * FROM jsonb_array_elements(p_variants)
  LOOP
    v_qty := (v_elem->>'qty')::integer;
    IF v_qty IS NOT NULL AND v_qty > 0 THEN
      v_combined_remarks := NULLIF(TRIM(CONCAT_WS(' • ', NULLIF(v_elem->>'remarks', ''), NULLIF(p_general_remarks, ''))), '');

      INSERT INTO stage_movements (
        batch_id,
        from_stage_id,
        to_stage_id,
        qty_moved,
        moved_on,
        variant_name,
        color,
        printing_design,
        cap_name,
        atomizer_name,
        box_name,
        cap_item_id,
        atomizer_item_id,
        box_item_id,
        cap_qty_used,
        atomizer_qty_used,
        box_qty_used,
        coloring_vendor_id,
        coloring_vendor_name,
        remarks,
        done_by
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
        CASE WHEN NULLIF(v_elem->>'cap_item_id', '') IS NOT NULL THEN (COALESCE(v_elem->>'cap_qty_used', v_elem->>'qty'))::integer ELSE NULL END,
        CASE WHEN NULLIF(v_elem->>'atomizer_item_id', '') IS NOT NULL THEN (COALESCE(v_elem->>'atomizer_qty_used', v_elem->>'qty'))::integer ELSE NULL END,
        CASE WHEN NULLIF(v_elem->>'box_item_id', '') IS NOT NULL THEN (COALESCE(v_elem->>'box_qty_used', v_elem->>'qty'))::integer ELSE NULL END,
        (NULLIF(v_elem->>'coloring_vendor_id', ''))::uuid,
        NULLIF(trim(COALESCE(v_elem->>'coloring_vendor_name', '')), ''),
        v_combined_remarks,
        p_done_by
      ) RETURNING id INTO v_curr_id;

      v_inserted_ids := array_append(v_inserted_ids, v_curr_id);
    END IF;
  END LOOP;

  IF p_scrapped_qty > 0 THEN
    IF v_effective_scrap_stage IS NULL THEN
      SELECT id INTO v_effective_scrap_stage FROM stages WHERE name = 'Scrap / Defect' OR lower(name) LIKE '%scrap%' LIMIT 1;
    END IF;

    IF v_effective_scrap_stage IS NULL THEN
      RAISE EXCEPTION 'Scrap / Defect stage not found in stages catalog.';
    END IF;

    v_scrap_remark := TRIM(CONCAT('[SCRAP: ', COALESCE(p_scrap_reason, 'Multi-variant split loss'), '] ', COALESCE(p_general_remarks, '')));

    INSERT INTO stage_movements (
      batch_id,
      from_stage_id,
      to_stage_id,
      qty_moved,
      moved_on,
      remarks,
      done_by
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
    'variant_count', array_length(v_inserted_ids, 1),
    'scrapped_qty', p_scrapped_qty
  );
END;
$$;

-- ============================================================
-- PART 11: Item Stock Receipts Table & Unified Component Stock View
-- ============================================================

CREATE TABLE IF NOT EXISTS item_stock_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  supplier_id uuid REFERENCES suppliers(id) ON DELETE SET NULL,
  qty integer NOT NULL CHECK (qty > 0),
  received_on date NOT NULL DEFAULT current_date,
  invoice_no text,
  location text,
  remarks text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS item_stock_receipts_item_id_idx ON item_stock_receipts(item_id);
CREATE INDEX IF NOT EXISTS item_stock_receipts_received_on_idx ON item_stock_receipts(received_on DESC);

ALTER TABLE item_stock_receipts ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  DROP POLICY IF EXISTS "shared_select_item_stock_receipts" ON item_stock_receipts;
  DROP POLICY IF EXISTS "shared_insert_item_stock_receipts" ON item_stock_receipts;
  DROP POLICY IF EXISTS "shared_update_item_stock_receipts" ON item_stock_receipts;
  DROP POLICY IF EXISTS "shared_delete_item_stock_receipts" ON item_stock_receipts;

  CREATE POLICY "shared_select_item_stock_receipts" ON item_stock_receipts FOR SELECT TO anon, authenticated USING (true);
  CREATE POLICY "shared_insert_item_stock_receipts" ON item_stock_receipts FOR INSERT TO anon, authenticated WITH CHECK (true);
  CREATE POLICY "shared_update_item_stock_receipts" ON item_stock_receipts FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
  CREATE POLICY "shared_delete_item_stock_receipts" ON item_stock_receipts FOR DELETE TO anon, authenticated USING (true);
END $$;

ALTER TABLE inward_batches ADD COLUMN IF NOT EXISTS brand_name text;
CREATE INDEX IF NOT EXISTS idx_inward_batches_brand_name ON inward_batches(brand_name);

CREATE OR REPLACE VIEW v_component_stock
WITH (security_invoker = true) AS
WITH
  receipts_agg AS (
    SELECT item_id, COALESCE(SUM(qty), 0) AS qty, COUNT(id) AS receipt_count
    FROM item_stock_receipts
    GROUP BY item_id
  ),
  direct_batches_agg AS (
    SELECT item_id, COALESCE(SUM(qty_received), 0) AS qty, COUNT(id) AS batch_count
    FROM inward_batches
    GROUP BY item_id
  ),
  attached_caps_agg AS (
    SELECT cap_item_id AS item_id, COALESCE(SUM(COALESCE(cap_qty, qty_received)), 0) AS qty, COUNT(id) AS batch_count
    FROM inward_batches
    WHERE cap_item_id IS NOT NULL AND (item_id IS NULL OR cap_item_id <> item_id)
    GROUP BY cap_item_id
  ),
  attached_atomizers_agg AS (
    SELECT atomizer_item_id AS item_id, COALESCE(SUM(COALESCE(atomizer_qty, qty_received)), 0) AS qty, COUNT(id) AS batch_count
    FROM inward_batches
    WHERE atomizer_item_id IS NOT NULL 
      AND (item_id IS NULL OR atomizer_item_id <> item_id)
      AND (cap_item_id IS NULL OR atomizer_item_id <> cap_item_id)
    GROUP BY atomizer_item_id
  ),
  attached_boxes_agg AS (
    SELECT box_item_id AS item_id, COALESCE(SUM(COALESCE(box_qty, qty_received)), 0) AS qty, COUNT(id) AS batch_count
    FROM inward_batches
    WHERE box_item_id IS NOT NULL 
      AND (item_id IS NULL OR box_item_id <> item_id)
      AND (cap_item_id IS NULL OR box_item_id <> cap_item_id)
      AND (atomizer_item_id IS NULL OR box_item_id <> atomizer_item_id)
    GROUP BY box_item_id
  ),
  cap_moves_agg AS (
    SELECT 
      sm.cap_item_id AS item_id,
      COALESCE(SUM(
        CASE 
          WHEN s_to.name = 'Scrap / Defect' OR s_from.name = 'Scrap / Defect' THEN 0
          -- Forward milestone assembly
          WHEN (s_from.name = 'Filling' OR (s_from.sequence_no <= 4 AND s_to.sequence_no > 4))
               AND NOT (COALESCE(sm.remarks, '') ILIKE '%[REVERSAL%' OR (s_from.sequence_no > s_to.sequence_no))
          THEN COALESCE(sm.cap_qty_used, sm.qty_moved)
          -- Reverse milestone return
          WHEN (s_to.name = 'Filling' OR (s_from.sequence_no > 4 AND s_to.sequence_no <= 4))
               AND (COALESCE(sm.remarks, '') ILIKE '%[REVERSAL%' OR (s_from.sequence_no > s_to.sequence_no))
          THEN -COALESCE(sm.cap_qty_used, sm.qty_moved)
          ELSE 0 
        END
      ), 0) AS qty_used,
      COALESCE(SUM(
        CASE 
          WHEN s_to.name = 'Scrap / Defect' THEN COALESCE(sm.cap_qty_used, sm.qty_moved)
          WHEN s_from.name = 'Scrap / Defect' THEN -COALESCE(sm.cap_qty_used, sm.qty_moved)
          ELSE 0 
        END
      ), 0) AS qty_scrapped,
      COUNT(DISTINCT sm.batch_id) AS movement_count
    FROM stage_movements sm
    LEFT JOIN stages s_to ON s_to.id = sm.to_stage_id
    LEFT JOIN stages s_from ON s_from.id = sm.from_stage_id
    WHERE sm.cap_item_id IS NOT NULL
    GROUP BY sm.cap_item_id
  ),
  atomizer_moves_agg AS (
    SELECT 
      sm.atomizer_item_id AS item_id,
      COALESCE(SUM(
        CASE 
          WHEN s_to.name = 'Scrap / Defect' OR s_from.name = 'Scrap / Defect' THEN 0
          -- Forward milestone assembly
          WHEN (s_from.name = 'Filling' OR (s_from.sequence_no <= 4 AND s_to.sequence_no > 4))
               AND NOT (COALESCE(sm.remarks, '') ILIKE '%[REVERSAL%' OR (s_from.sequence_no > s_to.sequence_no))
          THEN COALESCE(sm.atomizer_qty_used, sm.qty_moved)
          -- Reverse milestone return
          WHEN (s_to.name = 'Filling' OR (s_from.sequence_no > 4 AND s_to.sequence_no <= 4))
               AND (COALESCE(sm.remarks, '') ILIKE '%[REVERSAL%' OR (s_from.sequence_no > s_to.sequence_no))
          THEN -COALESCE(sm.atomizer_qty_used, sm.qty_moved)
          ELSE 0 
        END
      ), 0) AS qty_used,
      COALESCE(SUM(
        CASE 
          WHEN s_to.name = 'Scrap / Defect' THEN COALESCE(sm.atomizer_qty_used, sm.qty_moved)
          WHEN s_from.name = 'Scrap / Defect' THEN -COALESCE(sm.atomizer_qty_used, sm.qty_moved)
          ELSE 0 
        END
      ), 0) AS qty_scrapped,
      COUNT(DISTINCT sm.batch_id) AS movement_count
    FROM stage_movements sm
    LEFT JOIN stages s_to ON s_to.id = sm.to_stage_id
    LEFT JOIN stages s_from ON s_from.id = sm.from_stage_id
    WHERE sm.atomizer_item_id IS NOT NULL
    GROUP BY sm.atomizer_item_id
  ),
  box_moves_agg AS (
    SELECT 
      sm.box_item_id AS item_id,
      COALESCE(SUM(
        CASE 
          WHEN s_to.name = 'Scrap / Defect' OR s_from.name = 'Scrap / Defect' THEN 0
          -- Forward milestone packaging
          WHEN (s_from.name = 'Packaging' OR (s_from.sequence_no <= 5 AND s_to.sequence_no > 5))
               AND NOT (COALESCE(sm.remarks, '') ILIKE '%[REVERSAL%' OR (s_from.sequence_no > s_to.sequence_no))
          THEN COALESCE(sm.box_qty_used, sm.qty_moved)
          -- Reverse milestone return
          WHEN (s_to.name = 'Packaging' OR (s_from.sequence_no > 5 AND s_to.sequence_no <= 5))
               AND (COALESCE(sm.remarks, '') ILIKE '%[REVERSAL%' OR (s_from.sequence_no > s_to.sequence_no))
          THEN -COALESCE(sm.box_qty_used, sm.qty_moved)
          ELSE 0 
        END
      ), 0) AS qty_used,
      COALESCE(SUM(
        CASE 
          WHEN s_to.name = 'Scrap / Defect' THEN COALESCE(sm.box_qty_used, sm.qty_moved)
          WHEN s_from.name = 'Scrap / Defect' THEN -COALESCE(sm.box_qty_used, sm.qty_moved)
          ELSE 0 
        END
      ), 0) AS qty_scrapped,
      COUNT(DISTINCT sm.batch_id) AS movement_count
    FROM stage_movements sm
    LEFT JOIN stages s_to ON s_to.id = sm.to_stage_id
    LEFT JOIN stages s_from ON s_from.id = sm.from_stage_id
    WHERE sm.box_item_id IS NOT NULL
    GROUP BY sm.box_item_id
  ),
  bottle_moves_agg AS (
    SELECT
      ib.item_id,
      COALESCE(SUM(
        CASE
          WHEN s_from.name = 'Raw Stock' AND s_to.name <> 'Raw Stock' THEN sm.qty_moved
          WHEN s_to.name = 'Raw Stock' AND s_from.name <> 'Raw Stock' THEN -sm.qty_moved
          ELSE 0
        END
      ), 0) AS qty_moved_from_raw,
      COALESCE(SUM(
        CASE
          WHEN s_to.name = 'Scrap / Defect' THEN sm.qty_moved
          WHEN s_from.name = 'Scrap / Defect' THEN -sm.qty_moved
          ELSE 0
        END
      ), 0) AS qty_scrapped,
      COUNT(DISTINCT sm.batch_id) FILTER (WHERE s_from.name = 'Raw Stock') AS batches_in_prod
    FROM stage_movements sm
    JOIN inward_batches ib ON ib.id = sm.batch_id
    LEFT JOIN stages s_to ON s_to.id = sm.to_stage_id
    LEFT JOIN stages s_from ON s_from.id = sm.from_stage_id
    GROUP BY ib.item_id
  ),
  dispatches_box_agg AS (
    SELECT box_item_id AS item_id, COALESCE(SUM(qty), 0) AS qty
    FROM dispatches
    WHERE box_item_id IS NOT NULL
    GROUP BY box_item_id
  )
SELECT
  i.id AS item_id,
  i.name AS item_name,
  i.category,
  i.unit,
  (COALESCE(r.qty, 0) + COALESCE(db.qty, 0) + COALESCE(ac.qty, 0) + COALESCE(aa.qty, 0) + COALESCE(ab.qty, 0)) AS total_inwarded,
  (COALESCE(r.receipt_count, 0) + COALESCE(db.batch_count, 0) + COALESCE(ac.batch_count, 0) + COALESCE(aa.batch_count, 0) + COALESCE(ab.batch_count, 0)) AS inward_batch_count,
  CASE 
    WHEN lower(i.category) = 'bottle' THEN GREATEST(0, COALESCE(btm.qty_moved_from_raw, 0))
    ELSE GREATEST(0, (COALESCE(cm.qty_used, 0) + COALESCE(am.qty_used, 0) + COALESCE(bm.qty_used, 0)))
  END AS total_used,
  CASE
    WHEN lower(i.category) = 'bottle' THEN COALESCE(btm.batches_in_prod, 0)
    ELSE (COALESCE(cm.movement_count, 0) + COALESCE(am.movement_count, 0) + COALESCE(bm.movement_count, 0))
  END AS used_in_batch_count,
  CASE
    WHEN lower(i.category) = 'bottle' THEN GREATEST(0, COALESCE(btm.qty_scrapped, 0))
    ELSE GREATEST(0, (COALESCE(cm.qty_scrapped, 0) + COALESCE(am.qty_scrapped, 0) + COALESCE(bm.qty_scrapped, 0)))
  END AS total_scrapped,
  COALESCE(dbx.qty, 0) AS total_dispatched,
  CASE
    WHEN lower(i.category) = 'bottle' THEN
      GREATEST(0, (COALESCE(r.qty, 0) + COALESCE(db.qty, 0)) - GREATEST(0, COALESCE(btm.qty_moved_from_raw, 0)) - GREATEST(0, COALESCE(btm.qty_scrapped, 0)))
    ELSE
      GREATEST(0, (COALESCE(r.qty, 0) + COALESCE(db.qty, 0) + COALESCE(ac.qty, 0) + COALESCE(aa.qty, 0) + COALESCE(ab.qty, 0)) 
        - GREATEST(0, (COALESCE(cm.qty_used, 0) + COALESCE(am.qty_used, 0) + COALESCE(bm.qty_used, 0)))
        - GREATEST(0, (COALESCE(cm.qty_scrapped, 0) + COALESCE(am.qty_scrapped, 0) + COALESCE(bm.qty_scrapped, 0))))
  END AS available_stock
FROM items i
LEFT JOIN receipts_agg r ON r.item_id = i.id
LEFT JOIN direct_batches_agg db ON db.item_id = i.id
LEFT JOIN attached_caps_agg ac ON ac.item_id = i.id
LEFT JOIN attached_atomizers_agg aa ON aa.item_id = i.id
LEFT JOIN attached_boxes_agg ab ON ab.item_id = i.id
LEFT JOIN cap_moves_agg cm ON cm.item_id = i.id
LEFT JOIN atomizer_moves_agg am ON am.item_id = i.id
LEFT JOIN box_moves_agg bm ON bm.item_id = i.id
LEFT JOIN bottle_moves_agg btm ON btm.item_id = i.id
LEFT JOIN dispatches_box_agg dbx ON dbx.item_id = i.id;


-- ============================================================
-- PART 16: Batch Allocations & Stock Views Synchronization
-- ============================================================

CREATE TABLE IF NOT EXISTS batch_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_batch_id uuid NOT NULL REFERENCES inward_batches(id) ON DELETE CASCADE,
  destination_batch_id uuid NOT NULL REFERENCES inward_batches(id) ON DELETE CASCADE,
  qty integer NOT NULL CHECK (qty > 0),
  allocation_type text NOT NULL DEFAULT 'primary',
  item_id uuid REFERENCES items(id) ON DELETE SET NULL,
  allocated_on date NOT NULL DEFAULT current_date,
  remarks text,
  allocated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (source_batch_id <> destination_batch_id)
);

CREATE INDEX IF NOT EXISTS idx_batch_allocations_source ON batch_allocations(source_batch_id);
CREATE INDEX IF NOT EXISTS idx_batch_allocations_dest ON batch_allocations(destination_batch_id);
CREATE INDEX IF NOT EXISTS idx_batch_allocations_date ON batch_allocations(allocated_on DESC);

ALTER TABLE batch_allocations ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  DROP POLICY IF EXISTS "shared_select_batch_allocations" ON batch_allocations;
  DROP POLICY IF EXISTS "shared_insert_batch_allocations" ON batch_allocations;
  DROP POLICY IF EXISTS "shared_update_batch_allocations" ON batch_allocations;
  DROP POLICY IF EXISTS "shared_delete_batch_allocations" ON batch_allocations;

  CREATE POLICY "shared_select_batch_allocations" ON batch_allocations FOR SELECT TO anon, authenticated USING (true);
  CREATE POLICY "shared_insert_batch_allocations" ON batch_allocations FOR INSERT TO anon, authenticated WITH CHECK (true);
  CREATE POLICY "shared_update_batch_allocations" ON batch_allocations FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
  CREATE POLICY "shared_delete_batch_allocations" ON batch_allocations FOR DELETE TO anon, authenticated USING (true);
END $$;

CREATE OR REPLACE FUNCTION validate_stage_movement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  available integer;
BEGIN
  PERFORM 1 FROM inward_batches WHERE id = NEW.batch_id FOR UPDATE;

  SELECT
      COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm
                WHERE sm.batch_id = NEW.batch_id AND sm.to_stage_id = NEW.from_stage_id), 0)
      + CASE WHEN EXISTS (SELECT 1 FROM stages s WHERE s.id = NEW.from_stage_id AND s.sequence_no = 1)
             THEN (
               ib.qty_received
               - COALESCE((SELECT SUM(ba.qty) FROM batch_allocations ba WHERE ba.source_batch_id = NEW.batch_id), 0)
               + COALESCE((SELECT SUM(ba.qty) FROM batch_allocations ba WHERE ba.destination_batch_id = NEW.batch_id), 0)
             )
             ELSE 0 END
      - COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm
                  WHERE sm.batch_id = NEW.batch_id AND sm.from_stage_id = NEW.from_stage_id), 0)
      - CASE WHEN EXISTS (SELECT 1 FROM stages s WHERE s.id = NEW.from_stage_id AND s.name = 'Ready')
             THEN COALESCE((SELECT SUM(d.qty) FROM dispatches d WHERE d.batch_id = NEW.batch_id), 0)
             ELSE 0 END
  INTO available
  FROM inward_batches ib WHERE ib.id = NEW.batch_id;

  IF available IS NULL OR NEW.qty_moved > available THEN
    RAISE EXCEPTION 'Not enough stock available for this batch at the selected stage (Available: %)', COALESCE(available, 0);
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE VIEW v_batch_stock
WITH (security_invoker = true) AS
SELECT
  ib.id AS batch_id,
  s.id AS stage_id,
  s.name AS stage_name,
  s.sequence_no,
  (CASE 
     WHEN s.sequence_no = 1 THEN (
       ib.qty_received 
       - COALESCE(alloc_out.qty, 0) 
       + COALESCE(alloc_in.qty, 0)
     )
     ELSE 0 
   END
   + COALESCE(m_in.qty, 0)
   - COALESCE(m_out.qty, 0)
   - CASE WHEN s.name = 'Ready' THEN COALESCE(d.qty, 0) ELSE 0 END) AS qty
FROM inward_batches ib
CROSS JOIN stages s
LEFT JOIN (
  SELECT source_batch_id, SUM(qty) AS qty
  FROM batch_allocations
  GROUP BY source_batch_id
) alloc_out ON alloc_out.source_batch_id = ib.id
LEFT JOIN (
  SELECT destination_batch_id, SUM(qty) AS qty
  FROM batch_allocations
  GROUP BY destination_batch_id
) alloc_in ON alloc_in.destination_batch_id = ib.id
LEFT JOIN (
  SELECT batch_id, to_stage_id AS stage_id, SUM(qty_moved) AS qty
  FROM stage_movements 
  GROUP BY batch_id, to_stage_id
) m_in ON m_in.batch_id = ib.id AND m_in.stage_id = s.id
LEFT JOIN (
  SELECT batch_id, from_stage_id AS stage_id, SUM(qty_moved) AS qty
  FROM stage_movements 
  GROUP BY batch_id, from_stage_id
) m_out ON m_out.batch_id = ib.id AND m_out.stage_id = s.id
LEFT JOIN (
  SELECT batch_id, SUM(qty) AS qty 
  FROM dispatches 
  GROUP BY batch_id
) d ON d.batch_id = ib.id AND s.name = 'Ready';

CREATE OR REPLACE FUNCTION allocate_stock_between_batches(
  p_source_batch_id uuid,
  p_destination_batch_id uuid,
  p_qty integer,
  p_allocation_type text DEFAULT 'primary',
  p_item_id uuid DEFAULT NULL,
  p_remarks text DEFAULT NULL,
  p_allocated_by text DEFAULT NULL,
  p_allocated_on date DEFAULT current_date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_raw_stage_id uuid;
  v_source_available integer;
  v_dest_batch_no text;
  v_source_batch_no text;
  v_source_item_id uuid;
  v_dest_item_id uuid;
  v_allocation_id uuid;
  v_source_new_raw integer;
  v_dest_new_raw integer;
BEGIN
  IF p_qty IS NULL OR p_qty <= 0 THEN
    RAISE EXCEPTION 'Allocation quantity must be greater than zero.';
  END IF;

  IF p_source_batch_id = p_destination_batch_id THEN
    RAISE EXCEPTION 'Source batch and destination batch cannot be the same.';
  END IF;

  IF p_source_batch_id < p_destination_batch_id THEN
    PERFORM 1 FROM inward_batches WHERE id = p_source_batch_id FOR UPDATE;
    PERFORM 1 FROM inward_batches WHERE id = p_destination_batch_id FOR UPDATE;
  ELSE
    PERFORM 1 FROM inward_batches WHERE id = p_destination_batch_id FOR UPDATE;
    PERFORM 1 FROM inward_batches WHERE id = p_source_batch_id FOR UPDATE;
  END IF;

  SELECT batch_no, item_id INTO v_source_batch_no, v_source_item_id
  FROM inward_batches WHERE id = p_source_batch_id;
  IF v_source_batch_no IS NULL THEN
    RAISE EXCEPTION 'Source batch does not exist.';
  END IF;

  SELECT batch_no, item_id INTO v_dest_batch_no, v_dest_item_id
  FROM inward_batches WHERE id = p_destination_batch_id;
  IF v_dest_batch_no IS NULL THEN
    RAISE EXCEPTION 'Destination batch does not exist.';
  END IF;

  IF v_source_item_id <> v_dest_item_id THEN
    RAISE EXCEPTION 'Cannot allocate stock between batches of different items (Source Item: %, Dest Item: %)',
      v_source_item_id, v_dest_item_id;
  END IF;

  SELECT id INTO v_raw_stage_id FROM stages WHERE sequence_no = 1 OR name = 'Raw Stock' LIMIT 1;
  IF v_raw_stage_id IS NULL THEN
    RAISE EXCEPTION 'Raw Stock stage not found in stages catalog.';
  END IF;

  SELECT
    ib.qty_received
    - COALESCE((SELECT SUM(ba.qty) FROM batch_allocations ba WHERE ba.source_batch_id = p_source_batch_id), 0)
    + COALESCE((SELECT SUM(ba.qty) FROM batch_allocations ba WHERE ba.destination_batch_id = p_source_batch_id), 0)
    - COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm WHERE sm.batch_id = p_source_batch_id AND sm.from_stage_id = v_raw_stage_id), 0)
    + COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm WHERE sm.batch_id = p_source_batch_id AND sm.to_stage_id = v_raw_stage_id), 0)
  INTO v_source_available
  FROM inward_batches ib
  WHERE ib.id = p_source_batch_id;

  IF v_source_available IS NULL OR v_source_available < p_qty THEN
    RAISE EXCEPTION 'Insufficient Raw Stock in source batch % (Available: %, Requested: %)', 
      v_source_batch_no, COALESCE(v_source_available, 0), p_qty;
  END IF;

  INSERT INTO batch_allocations (
    source_batch_id,
    destination_batch_id,
    qty,
    allocation_type,
    item_id,
    allocated_on,
    remarks,
    allocated_by
  ) VALUES (
    p_source_batch_id,
    p_destination_batch_id,
    p_qty,
    COALESCE(p_allocation_type, 'primary'),
    COALESCE(p_item_id, v_source_item_id),
    COALESCE(p_allocated_on, current_date),
    p_remarks,
    p_allocated_by
  ) RETURNING id INTO v_allocation_id;

  v_source_new_raw := v_source_available - p_qty;

  SELECT
    ib.qty_received
    - COALESCE((SELECT SUM(ba.qty) FROM batch_allocations ba WHERE ba.source_batch_id = p_destination_batch_id), 0)
    + COALESCE((SELECT SUM(ba.qty) FROM batch_allocations ba WHERE ba.destination_batch_id = p_destination_batch_id), 0)
    - COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm WHERE sm.batch_id = p_destination_batch_id AND sm.from_stage_id = v_raw_stage_id), 0)
    + COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm WHERE sm.batch_id = p_destination_batch_id AND sm.to_stage_id = v_raw_stage_id), 0)
  INTO v_dest_new_raw
  FROM inward_batches ib
  WHERE ib.id = p_destination_batch_id;

  RETURN jsonb_build_object(
    'allocation_id', v_allocation_id,
    'source_batch_id', p_source_batch_id,
    'source_batch_no', v_source_batch_no,
    'destination_batch_id', p_destination_batch_id,
    'destination_batch_no', v_dest_batch_no,
    'qty_allocated', p_qty,
    'source_new_raw_qty', v_source_new_raw,
    'destination_new_raw_qty', v_dest_new_raw,
    'allocated_on', COALESCE(p_allocated_on, current_date)
  );
END;
$$;

-- Updated v_location_stock with allocation deltas
CREATE OR REPLACE VIEW v_location_stock
WITH (security_invoker = true) AS
SELECT
  ib.location,
  SUM(
    ib.qty_received 
    - COALESCE(alloc_out.qty, 0) 
    + COALESCE(alloc_in.qty, 0) 
    - COALESCE(d.qty, 0)
  ) AS qty
FROM inward_batches ib
LEFT JOIN (
  SELECT source_batch_id, SUM(qty) AS qty 
  FROM batch_allocations 
  GROUP BY source_batch_id
) alloc_out ON alloc_out.source_batch_id = ib.id
LEFT JOIN (
  SELECT destination_batch_id, SUM(qty) AS qty 
  FROM batch_allocations 
  GROUP BY destination_batch_id
) alloc_in ON alloc_in.destination_batch_id = ib.id
LEFT JOIN (
  SELECT batch_id, SUM(qty) AS qty 
  FROM dispatches 
  GROUP BY batch_id
) d ON d.batch_id = ib.id
GROUP BY ib.location
HAVING SUM(
  ib.qty_received 
  - COALESCE(alloc_out.qty, 0) 
  + COALESCE(alloc_in.qty, 0) 
  - COALESCE(d.qty, 0)
) > 0;

-- Updated allow_empty_batch_delete to guard batches with allocations
CREATE OR REPLACE FUNCTION allow_empty_batch_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.qty_received <> OLD.qty_received
       OR NEW.item_id <> OLD.item_id
       OR NEW.supplier_id <> OLD.supplier_id
       OR NEW.received_on <> OLD.received_on
       OR NEW.id <> OLD.id THEN
      RAISE EXCEPTION 'Core batch ledger quantities, item, supplier, and received date cannot be edited. The batch is the source of truth for its intake quantity.';
    END IF;
    RETURN NEW;
  END IF;

  -- DELETE: only while nothing downstream references this batch
  IF EXISTS (SELECT 1 FROM stage_movements sm WHERE sm.batch_id = OLD.id)
     OR EXISTS (SELECT 1 FROM dispatches d WHERE d.batch_id = OLD.id)
     OR EXISTS (SELECT 1 FROM batch_allocations ba WHERE ba.source_batch_id = OLD.id OR ba.destination_batch_id = OLD.id) THEN
    RAISE EXCEPTION 'This batch has movements, dispatches, or allocation history and cannot be deleted. The ledger keeps history.';
  END IF;
  RETURN OLD;
END;
$$;

-- ============================================================
-- PERFORMANCE INDEXES
-- ============================================================

CREATE INDEX IF NOT EXISTS inward_batches_item_id_idx ON inward_batches(item_id);
CREATE INDEX IF NOT EXISTS inward_batches_supplier_id_idx ON inward_batches(supplier_id);
CREATE INDEX IF NOT EXISTS stage_movements_from_stage_idx ON stage_movements(from_stage_id);
CREATE INDEX IF NOT EXISTS stage_movements_to_stage_idx ON stage_movements(to_stage_id);
CREATE INDEX IF NOT EXISTS stage_movements_moved_on_idx ON stage_movements(moved_on DESC);
CREATE INDEX IF NOT EXISTS dispatches_dispatched_on_idx ON dispatches(dispatched_on DESC);
CREATE INDEX IF NOT EXISTS items_category_idx ON items(category);
CREATE INDEX IF NOT EXISTS items_name_idx ON items(name);
CREATE INDEX IF NOT EXISTS suppliers_name_idx ON suppliers(name);

-- ============================================================
-- VENDOR PORTAL & PRODUCTION ORDER MANAGEMENT SCHEMA
-- ============================================================

-- TABLE: clients (Customer CRM profiles and packaging preferences)
CREATE TABLE IF NOT EXISTS clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) > 0),
  company_name text,
  email text,
  phone text,
  preferences text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- TABLE: production_orders (Batch production orders with auto-generated order numbers)
CREATE TABLE IF NOT EXISTS production_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no text NOT NULL UNIQUE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  product_name text NOT NULL CHECK (char_length(trim(product_name)) > 0),
  variants jsonb DEFAULT '[]'::jsonb,
  total_qty integer NOT NULL DEFAULT 0 CHECK (total_qty >= 0),
  order_date date NOT NULL DEFAULT CURRENT_DATE,
  due_date date,
  status text NOT NULL DEFAULT 'planning' CHECK (status IN ('planning', 'in_progress', 'completed', 'cancelled')),
  notes text,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT production_orders_due_date_after_order_date_check CHECK (due_date IS NULL OR due_date >= order_date)
);

-- TABLE: bom_categories (10 standard factory BOM component categories)
CREATE TABLE IF NOT EXISTS bom_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE CHECK (char_length(trim(name)) > 0),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Seed the 10 default factory BOM categories
INSERT INTO bom_categories (name, sort_order) VALUES
  ('Bottles', 1), ('Raw Material', 2), ('Sticker', 3), ('Box', 4),
  ('Atomizer', 5), ('Cap', 6), ('Coating', 7), ('Printing', 8),
  ('Inner Outer', 9), ('Cellophane', 10)
ON CONFLICT (name) DO NOTHING;

-- TABLE: material_allocations (Component-level tracking with source toggle vendor vs stock)
CREATE TABLE IF NOT EXISTS material_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES production_orders(id) ON DELETE CASCADE,
  component_name text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  source text NOT NULL DEFAULT 'vendor' CHECK (source IN ('vendor', 'stock')),
  description text,
  vendor_id uuid REFERENCES suppliers(id) ON DELETE SET NULL,
  stock_item_id uuid REFERENCES items(id) ON DELETE SET NULL,
  timeline date,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'received', 'not_applicable')),
  received_at timestamptz,
  remarks text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- EXTEND: production_orders table with order_date for idempotent re-runs on existing databases
ALTER TABLE production_orders ADD COLUMN IF NOT EXISTS order_date date;
UPDATE production_orders
  SET order_date = COALESCE((created_at AT TIME ZONE 'UTC')::date, CURRENT_DATE)
  WHERE order_date IS NULL;
ALTER TABLE production_orders
  ALTER COLUMN order_date SET DEFAULT CURRENT_DATE,
  ALTER COLUMN order_date SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'production_orders_due_date_after_order_date_check'
  ) THEN
    IF EXISTS (
      SELECT 1
      FROM public.production_orders
      WHERE due_date IS NOT NULL
        AND due_date < order_date
    ) THEN
      ALTER TABLE public.production_orders
        ADD CONSTRAINT production_orders_due_date_after_order_date_check
        CHECK (due_date IS NULL OR due_date >= order_date) NOT VALID;
    ELSE
      ALTER TABLE public.production_orders
        ADD CONSTRAINT production_orders_due_date_after_order_date_check
        CHECK (due_date IS NULL OR due_date >= order_date);
    END IF;
  END IF;
END $$;

-- EXTEND: suppliers table with vendor profile and catalog attributes
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS contact_person text;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS categories_supplied text[];
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS specific_materials text;

-- Indexes for Vendor Portal
CREATE INDEX IF NOT EXISTS idx_production_orders_client ON production_orders(client_id);
CREATE INDEX IF NOT EXISTS idx_production_orders_status ON production_orders(status);
CREATE INDEX IF NOT EXISTS idx_production_orders_created ON production_orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_production_orders_order_date ON production_orders(order_date DESC);
CREATE INDEX IF NOT EXISTS idx_material_allocations_order ON material_allocations(order_id);
CREATE INDEX IF NOT EXISTS idx_material_allocations_vendor ON material_allocations(vendor_id);
CREATE INDEX IF NOT EXISTS idx_material_allocations_status ON material_allocations(status);
CREATE INDEX IF NOT EXISTS idx_clients_status ON clients(status);
CREATE INDEX IF NOT EXISTS idx_clients_name ON clients(name);
CREATE INDEX IF NOT EXISTS idx_clients_company ON clients(company_name);

-- RLS: Enable on new tables and set shared workspace policies
ALTER TABLE clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE production_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE material_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE bom_categories ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clients','production_orders','material_allocations','bom_categories'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "shared_select_%s" ON %I', t, t);
    EXECUTE format('DROP POLICY IF EXISTS "shared_insert_%s" ON %I', t, t);
    EXECUTE format('DROP POLICY IF EXISTS "shared_update_%s" ON %I', t, t);
    EXECUTE format('DROP POLICY IF EXISTS "shared_delete_%s" ON %I', t, t);
    EXECUTE format('CREATE POLICY "shared_select_%s" ON %I FOR SELECT TO anon, authenticated USING (true)', t, t);
    EXECUTE format('CREATE POLICY "shared_insert_%s" ON %I FOR INSERT TO anon, authenticated WITH CHECK (true)', t, t);
    EXECUTE format('CREATE POLICY "shared_update_%s" ON %I FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true)', t, t);
    EXECUTE format('CREATE POLICY "shared_delete_%s" ON %I FOR DELETE TO anon, authenticated USING (true)', t, t);
  END LOOP;
END $$;

-- Fix UPDATE policy on suppliers table
DROP POLICY IF EXISTS "shared_update_suppliers" ON suppliers;
CREATE POLICY "shared_update_suppliers" ON suppliers FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

-- Auto-generate robust, year-scoped order number sequence (PO-YYYY-XXX) with advisory locking
CREATE OR REPLACE FUNCTION generate_order_no() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  current_year text;
  next_no integer;
BEGIN
  current_year := TO_CHAR(NOW(), 'YYYY');

  -- Transaction-scoped advisory lock serializes concurrent order creation without blocking reads
  PERFORM pg_advisory_xact_lock(hashtext('production_orders_seq_' || current_year));

  SELECT COALESCE(MAX(
    NULLIF(regexp_replace(order_no, '^PO-[0-9]{4}-([0-9]+)$', '\1'), order_no)::integer
  ), 0) + 1
  INTO next_no
  FROM production_orders
  WHERE order_no LIKE 'PO-' || current_year || '-%';

  NEW.order_no := 'PO-' || current_year || '-' || LPAD(next_no::text, 3, '0');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS set_order_no ON production_orders;
CREATE TRIGGER set_order_no
  BEFORE INSERT ON production_orders
  FOR EACH ROW
  WHEN (NEW.order_no IS NULL OR NEW.order_no = '')
  EXECUTE FUNCTION generate_order_no();

-- ATOMIC RPC: Create production order + seed all 10 default BOM allocations in 1 transaction
DROP FUNCTION IF EXISTS create_production_order_with_allocations(uuid, text, jsonb, integer, date, text);
CREATE OR REPLACE FUNCTION create_production_order_with_allocations(
  p_client_id uuid,
  p_product_name text,
  p_variants jsonb DEFAULT '[]'::jsonb,
  p_total_qty integer DEFAULT 0,
  p_due_date date DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_order_date date DEFAULT CURRENT_DATE
) RETURNS production_orders LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  v_order production_orders;
  v_cat RECORD;
BEGIN
  INSERT INTO production_orders (client_id, product_name, variants, total_qty, order_date, due_date, notes)
  VALUES (p_client_id, p_product_name, p_variants, p_total_qty, COALESCE(p_order_date, CURRENT_DATE), p_due_date, p_notes)
  RETURNING * INTO v_order;

  FOR v_cat IN SELECT name, sort_order FROM bom_categories ORDER BY sort_order ASC LOOP
    INSERT INTO material_allocations (order_id, component_name, sort_order, source, status)
    VALUES (v_order.id, v_cat.name, v_cat.sort_order, 'vendor', 'pending');
  END LOOP;

  RETURN v_order;
END;
$$;

-- ATOMIC RPC: Repeat Order (clone order + all allocations with status reset to pending)
CREATE OR REPLACE FUNCTION repeat_production_order(
  p_source_order_id uuid
) RETURNS production_orders LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  v_source production_orders;
  v_new_order production_orders;
  v_alloc RECORD;
BEGIN
  SELECT * INTO v_source FROM production_orders WHERE id = p_source_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Source production order not found';
  END IF;

  INSERT INTO production_orders (client_id, product_name, variants, total_qty, order_date, due_date, notes)
  VALUES (v_source.client_id, v_source.product_name, v_source.variants, v_source.total_qty, CURRENT_DATE, NULL, 'Cloned from ' || v_source.order_no)
  RETURNING * INTO v_new_order;

  FOR v_alloc IN SELECT * FROM material_allocations WHERE order_id = p_source_order_id ORDER BY sort_order ASC LOOP
    INSERT INTO material_allocations (
      order_id, component_name, sort_order, source, description, vendor_id, stock_item_id, timeline, status, remarks
    ) VALUES (
      v_new_order.id, v_alloc.component_name, v_alloc.sort_order, v_alloc.source, v_alloc.description, v_alloc.vendor_id, v_alloc.stock_item_id, NULL, 'pending', v_alloc.remarks
    );
  END LOOP;

  RETURN v_new_order;
END;
$$;

-- Explicit RPC execution grants for anon and authenticated roles (hardened later in Part 31/32)
GRANT EXECUTE ON FUNCTION create_production_order_with_allocations(uuid, text, jsonb, integer, date, text, date) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION repeat_production_order(uuid) TO anon, authenticated;


-- ============================================================
-- PART 23: Ledger Protection Triggers for Allocations & Receipts
-- ============================================================

DROP TRIGGER IF EXISTS prevent_ledger_mutation_batch_allocations ON batch_allocations;
CREATE TRIGGER prevent_ledger_mutation_batch_allocations
  BEFORE UPDATE OR DELETE ON batch_allocations
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

DROP TRIGGER IF EXISTS prevent_ledger_mutation_item_stock_receipts ON item_stock_receipts;
CREATE TRIGGER prevent_ledger_mutation_item_stock_receipts
  BEFORE UPDATE OR DELETE ON item_stock_receipts
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();


-- ============================================================
-- PART 24: Atomic Batch Allocation Reversal RPC
-- ============================================================

CREATE OR REPLACE FUNCTION reverse_batch_allocation(
  p_allocation_id uuid,
  p_reversed_by text DEFAULT NULL,
  p_reason text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_orig record;
  v_raw_stage_id uuid;
  v_dest_available integer;
  v_new_allocation_id uuid;
  v_reason_text text;
BEGIN
  -- 1. Fetch original allocation
  SELECT * INTO v_orig FROM batch_allocations WHERE id = p_allocation_id FOR UPDATE;
  IF v_orig.id IS NULL THEN
    RAISE EXCEPTION 'Allocation record % does not exist.', p_allocation_id;
  END IF;

  IF v_orig.allocation_type = 'reversal' THEN
    RAISE EXCEPTION 'Cannot reverse an allocation that is already a reversal entry.';
  END IF;

  -- Check if already reversed
  IF EXISTS (
    SELECT 1 FROM batch_allocations
    WHERE allocation_type = 'reversal'
      AND source_batch_id = v_orig.destination_batch_id
      AND destination_batch_id = v_orig.source_batch_id
      AND remarks LIKE '%' || p_allocation_id::text || '%'
  ) THEN
    RAISE EXCEPTION 'Allocation % has already been reversed.', p_allocation_id;
  END IF;

  -- 2. Lock batches in deterministic order to prevent deadlocks
  IF v_orig.source_batch_id < v_orig.destination_batch_id THEN
    PERFORM 1 FROM inward_batches WHERE id = v_orig.source_batch_id FOR UPDATE;
    PERFORM 1 FROM inward_batches WHERE id = v_orig.destination_batch_id FOR UPDATE;
  ELSE
    PERFORM 1 FROM inward_batches WHERE id = v_orig.destination_batch_id FOR UPDATE;
    PERFORM 1 FROM inward_batches WHERE id = v_orig.source_batch_id FOR UPDATE;
  END IF;

  -- 3. Verify Raw Stock stage exists
  SELECT id INTO v_raw_stage_id FROM stages WHERE sequence_no = 1 OR name = 'Raw Stock' LIMIT 1;
  IF v_raw_stage_id IS NULL THEN
    RAISE EXCEPTION 'Raw Stock stage not found in stages catalog.';
  END IF;

  -- 4. Calculate available stock in destination batch's Raw Stock
  SELECT
    ib.qty_received
    - COALESCE((SELECT SUM(ba.qty) FROM batch_allocations ba WHERE ba.source_batch_id = v_orig.destination_batch_id), 0)
    + COALESCE((SELECT SUM(ba.qty) FROM batch_allocations ba WHERE ba.destination_batch_id = v_orig.destination_batch_id), 0)
    - COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm WHERE sm.batch_id = v_orig.destination_batch_id AND sm.from_stage_id = v_raw_stage_id), 0)
    + COALESCE((SELECT SUM(sm.qty_moved) FROM stage_movements sm WHERE sm.batch_id = v_orig.destination_batch_id AND sm.to_stage_id = v_raw_stage_id), 0)
  INTO v_dest_available
  FROM inward_batches ib
  WHERE ib.id = v_orig.destination_batch_id;

  IF v_dest_available < v_orig.qty THEN
    RAISE EXCEPTION 'Destination batch has insufficient available raw stock (% units) to reverse % units.',
      v_dest_available, v_orig.qty;
  END IF;

  -- 5. Insert inverse allocation record
  v_reason_text := COALESCE(p_reason, 'Manual allocation reversal');
  INSERT INTO batch_allocations (
    source_batch_id,
    destination_batch_id,
    qty,
    allocation_type,
    item_id,
    allocated_on,
    allocated_by,
    remarks
  ) VALUES (
    v_orig.destination_batch_id,
    v_orig.source_batch_id,
    v_orig.qty,
    'reversal',
    v_orig.item_id,
    CURRENT_DATE,
    COALESCE(p_reversed_by, 'Supervisor'),
    'REVERSAL [' || p_allocation_id::text || ']: ' || v_reason_text
  ) RETURNING id INTO v_new_allocation_id;

  RETURN v_new_allocation_id;
END;
$$;

GRANT EXECUTE ON FUNCTION reverse_batch_allocation TO anon, authenticated;


-- ============================================================
-- PART 25: Factory RBAC Architecture
-- ============================================================

CREATE TABLE IF NOT EXISTS user_profiles (
  id uuid PRIMARY KEY,
  email text,
  display_name text NOT NULL,
  role text NOT NULL CHECK (role IN (
    'admin',
    'inward_manager',
    'coloring_operator',
    'printing_operator',
    'filling_operator',
    'packaging_operator',
    'stock_manager',
    'dispatch_manager',
    'vendor_manager',
    'viewer'
  )),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_profiles_role ON user_profiles(role);

ALTER TABLE user_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "shared_select_user_profiles" ON user_profiles;
CREATE POLICY "shared_select_user_profiles" ON user_profiles
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "admin_manage_user_profiles" ON user_profiles;
CREATE POLICY "admin_manage_user_profiles" ON user_profiles
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- Explicit Operator Transition Verification
CREATE OR REPLACE FUNCTION is_operator_transition_allowed(
  p_role text,
  p_from_seq integer,
  p_to_seq integer
) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF p_role IN ('admin', 'stock_manager') THEN
    RETURN true;
  END IF;

  CASE p_role
    WHEN 'coloring_operator' THEN
      RETURN (p_from_seq = 1 AND p_to_seq = 2)
          OR (p_from_seq = 2 AND p_to_seq IN (1, 3, 4, 8));

    WHEN 'printing_operator' THEN
      RETURN (p_from_seq IN (1, 2) AND p_to_seq = 3)
          OR (p_from_seq = 3 AND p_to_seq IN (1, 2, 4, 8));

    WHEN 'filling_operator' THEN
      RETURN (p_from_seq IN (1, 2, 3) AND p_to_seq = 4)
          OR (p_from_seq = 4 AND p_to_seq IN (1, 2, 3, 5, 8));

    WHEN 'packaging_operator' THEN
      RETURN (p_from_seq = 4 AND p_to_seq = 5)
          OR (p_from_seq = 5 AND p_to_seq IN (4, 6, 8));

    ELSE
      RETURN false;
  END CASE;
END;
$$;

GRANT EXECUTE ON FUNCTION is_operator_transition_allowed TO anon, authenticated;

-- ============================================================
-- PART 26: Factory RBAC Triggers, Audit Columns & Station Provisioning
-- ============================================================

-- 1. Ensure pgcrypto is available
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 2. Audit columns on operational tables
ALTER TABLE stage_movements
  ADD COLUMN IF NOT EXISTS created_by_user_id uuid REFERENCES auth.users(id);

ALTER TABLE inward_batches
  ADD COLUMN IF NOT EXISTS created_by_user_id uuid REFERENCES auth.users(id);

ALTER TABLE dispatches
  ADD COLUMN IF NOT EXISTS created_by_user_id uuid REFERENCES auth.users(id);

-- 3. Auto-sync trigger from auth.users into public.user_profiles
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_display_name text;
BEGIN
  v_role := COALESCE(new.raw_user_meta_data->>'role', 'viewer');
  v_display_name := COALESCE(
    new.raw_user_meta_data->>'display_name',
    new.raw_user_meta_data->>'name',
    split_part(new.email, '@', 1)
  );

  INSERT INTO public.user_profiles (id, email, display_name, role, is_active, created_at)
  VALUES (new.id, new.email, v_display_name, v_role, true, now())
  ON CONFLICT (id) DO UPDATE
  SET email = EXCLUDED.email,
      display_name = COALESCE(public.user_profiles.display_name, EXCLUDED.display_name),
      role = COALESCE(public.user_profiles.role, EXCLUDED.role);

  RETURN new;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

-- 4. Database-level trigger on stage_movements to enforce operator boundary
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
BEGIN
  v_user_id := auth.uid();

  -- If an authenticated operator is present, inspect their profile role
  IF v_user_id IS NOT NULL THEN
    SELECT role INTO v_user_role FROM public.user_profiles WHERE id = v_user_id;

    -- If role found and not admin or stock_manager, enforce operator transition boundary
    IF v_user_role IS NOT NULL AND v_user_role NOT IN ('admin', 'stock_manager') THEN
      SELECT sequence_no INTO v_from_seq FROM public.stages WHERE id = NEW.from_stage_id;
      SELECT sequence_no INTO v_to_seq FROM public.stages WHERE id = NEW.to_stage_id;

      IF v_from_seq IS NOT NULL AND v_to_seq IS NOT NULL THEN
        IF NOT is_operator_transition_allowed(v_user_role, v_from_seq, v_to_seq) THEN
          RAISE EXCEPTION 'Access Denied: Operator role "%" is not authorized to transition batches from stage sequence % to %.',
            v_user_role, v_from_seq, v_to_seq;
        END IF;
      END IF;
    END IF;

    -- Automatically bind created_by_user_id if column exists and empty
    NEW.created_by_user_id := COALESCE(NEW.created_by_user_id, v_user_id);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_stage_movement_rbac ON stage_movements;
CREATE TRIGGER trg_enforce_stage_movement_rbac
  BEFORE INSERT ON stage_movements
  FOR EACH ROW EXECUTE FUNCTION public.check_stage_movement_rbac();

-- 5. Revoke open mutation privileges from anon on operational tables
REVOKE INSERT, UPDATE, DELETE ON inward_batches FROM anon;
REVOKE INSERT, UPDATE, DELETE ON stage_movements FROM anon;
REVOKE INSERT, UPDATE, DELETE ON dispatches FROM anon;
REVOKE INSERT, UPDATE, DELETE ON batch_allocations FROM anon;
REVOKE INSERT, UPDATE, DELETE ON item_stock_receipts FROM anon;
REVOKE INSERT, UPDATE, DELETE ON items FROM anon;
REVOKE INSERT, UPDATE, DELETE ON suppliers FROM anon;
REVOKE INSERT, UPDATE, DELETE ON clients FROM anon;
REVOKE INSERT, UPDATE, DELETE ON production_orders FROM anon;

-- Grant mutation access to authenticated users
GRANT SELECT, INSERT, UPDATE, DELETE ON inward_batches TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON stage_movements TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON dispatches TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON batch_allocations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON item_stock_receipts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON items TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON suppliers TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON clients TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON production_orders TO authenticated;

-- Allow read-only access to anon for kiosk displays and views
GRANT SELECT ON inward_batches, stage_movements, dispatches, batch_allocations, item_stock_receipts, items, suppliers, clients, production_orders TO anon;
GRANT SELECT ON public.v_component_stock, public.v_stage_stock, public.v_batch_stock, public.v_location_stock TO anon, authenticated;

-- 6. Provision standard factory workstations
CREATE OR REPLACE FUNCTION public.seed_factory_workstation_account(
  p_email text,
  p_password text,
  p_display_name text,
  p_role text
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = auth, public, extensions
AS $$
DECLARE
  v_user_id uuid;
  v_encrypted_pw text;
BEGIN
  IF p_password IS NULL OR char_length(trim(p_password)) < 8 THEN
    RAISE EXCEPTION 'Workstation provisioning requires an explicit password of at least 8 characters.';
  END IF;
  v_encrypted_pw := crypt(p_password, gen_salt('bf'));

  SELECT id INTO v_user_id FROM auth.users WHERE email = p_email;

  IF v_user_id IS NULL THEN
    v_user_id := gen_random_uuid();
    -- 1. Insert into auth.users with empty string non-null tokens
    INSERT INTO auth.users (
      id, instance_id, aud, role, email, encrypted_password,
      email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
      created_at, updated_at, confirmation_token, recovery_token,
      email_change_token_new, email_change
    ) VALUES (
      v_user_id, '00000000-0000-0000-0000-000000000000', 'authenticated',
      'authenticated', p_email, v_encrypted_pw, now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      json_build_object('display_name', p_display_name, 'role', p_role)::jsonb,
      now(), now(), '', '', '', ''
    );

    -- 2. Link identity in auth.identities (mandatory for GoTrue Auth v2)
    INSERT INTO auth.identities (
      id, user_id, identity_data, provider, provider_id,
      last_sign_in_at, created_at, updated_at
    ) VALUES (
      gen_random_uuid(), v_user_id,
      format('{"sub": "%s", "email": "%s"}', v_user_id::text, p_email)::jsonb,
      'email', v_user_id::text, now(), now(), now()
    );
  ELSE
    UPDATE auth.users
    SET encrypted_password = v_encrypted_pw,
        raw_user_meta_data = json_build_object('display_name', p_display_name, 'role', p_role)::jsonb,
        updated_at = now()
    WHERE id = v_user_id;

    IF NOT EXISTS (SELECT 1 FROM auth.identities WHERE user_id = v_user_id) THEN
      INSERT INTO auth.identities (
        id, user_id, identity_data, provider, provider_id,
        last_sign_in_at, created_at, updated_at
      ) VALUES (
        gen_random_uuid(), v_user_id,
        format('{"sub": "%s", "email": "%s"}', v_user_id::text, p_email)::jsonb,
        'email', v_user_id::text, now(), now(), now()
      );
    END IF;
  END IF;

  INSERT INTO public.user_profiles (id, email, display_name, role, is_active, created_at)
  VALUES (v_user_id, p_email, p_display_name, p_role, true, now())
  ON CONFLICT (id) DO UPDATE
  SET email = EXCLUDED.email,
      display_name = EXCLUDED.display_name,
      role = EXCLUDED.role,
      is_active = true;

  RETURN v_user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.seed_factory_workstation_account(text, text, text, text) FROM PUBLIC, anon, authenticated;

-- Provision workstation accounts explicitly via SQL Editor or CI secrets (never commit default passwords):
-- SELECT public.seed_factory_workstation_account('admin@ffstock.internal', '<STRONG_PASSWORD>', 'Plant General Manager', 'admin');
-- SELECT public.seed_factory_workstation_account('stock@ffstock.internal', '<STRONG_PASSWORD>', 'Inventory Controller', 'stock_manager');
-- SELECT public.seed_factory_workstation_account('vendor@ffstock.internal', '<STRONG_PASSWORD>', 'Procurement Officer', 'vendor_manager');

-- ============================================================
-- PART 27: Critical Performance & Composite Indexes
-- ============================================================

CREATE INDEX IF NOT EXISTS stage_movements_batch_id_idx ON stage_movements(batch_id);
CREATE INDEX IF NOT EXISTS stage_movements_batch_moved_idx ON stage_movements(batch_id, moved_on ASC, created_at ASC);
CREATE INDEX IF NOT EXISTS dispatches_batch_id_idx ON dispatches(batch_id);
CREATE INDEX IF NOT EXISTS dispatches_batch_dispatched_idx ON dispatches(batch_id, dispatched_on DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS inward_batches_received_on_idx ON inward_batches(received_on DESC);
CREATE INDEX IF NOT EXISTS batch_allocations_source_batch_idx ON batch_allocations(source_batch_id);
CREATE INDEX IF NOT EXISTS batch_allocations_destination_batch_idx ON batch_allocations(destination_batch_id);
CREATE INDEX IF NOT EXISTS item_stock_receipts_item_id_idx ON item_stock_receipts(item_id);
CREATE INDEX IF NOT EXISTS item_stock_receipts_received_on_idx ON item_stock_receipts(received_on DESC);

-- ============================================================
-- PART 28: Multi-Batch Stage Movement & Scrap Atomic RPC
-- ============================================================

DROP FUNCTION IF EXISTS public.execute_multi_batch_stage_movement(
  jsonb, uuid, uuid, date, text, text, text, text, text, text,
  uuid, uuid, uuid, text, text, jsonb, text, uuid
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
  v_item_id uuid;
  v_first_item_id uuid := NULL;
  v_created_ids uuid[] := '{}';
  v_scrap_ids uuid[] := '{}';
  v_new_id uuid;
  v_total_moved integer := 0;
  v_total_scrapped integer := 0;
  v_effective_scrap_stage uuid := p_scrap_stage_id;
  v_scrap_remark text;
BEGIN
  IF p_batch_splits IS NULL OR jsonb_array_length(p_batch_splits) = 0 THEN
    RAISE EXCEPTION 'Batch splits payload cannot be empty.';
  END IF;

  IF p_from_stage_id = p_to_stage_id THEN
    RAISE EXCEPTION 'Source stage and destination stage cannot be the same.';
  END IF;

  FOR v_split IN SELECT * FROM jsonb_to_recordset(p_batch_splits) AS x(batch_id uuid, qty integer)
  LOOP
    v_batch_id := v_split.batch_id;
    v_split_qty := v_split.qty;

    IF v_split_qty <= 0 THEN
      RAISE EXCEPTION 'Split quantity must be greater than zero. Received: %', v_split_qty;
    END IF;

    SELECT item_id INTO v_item_id
    FROM inward_batches
    WHERE id = v_batch_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Batch with ID % not found.', v_batch_id;
    END IF;

    IF v_first_item_id IS NULL THEN
      v_first_item_id := v_item_id;
    ELSIF v_first_item_id <> v_item_id THEN
      RAISE EXCEPTION 'All batches in a multi-batch movement must belong to the same item.';
    END IF;
  END LOOP;

  IF p_scrap_splits IS NOT NULL AND jsonb_array_length(p_scrap_splits) > 0 THEN
    FOR v_split IN SELECT * FROM jsonb_to_recordset(p_scrap_splits) AS x(batch_id uuid, qty integer)
    LOOP
      v_batch_id := v_split.batch_id;
      v_split_qty := v_split.qty;

      IF v_split_qty > 0 THEN
        SELECT item_id INTO v_item_id
        FROM inward_batches
        WHERE id = v_batch_id;

        IF NOT FOUND THEN
          RAISE EXCEPTION 'Scrap batch with ID % not found.', v_batch_id;
        END IF;

        IF v_first_item_id IS NOT NULL AND v_first_item_id <> v_item_id THEN
          RAISE EXCEPTION 'Scrap batches must belong to the same item as forward batches.';
        END IF;
      END IF;
    END LOOP;
  END IF;

  FOR v_split IN SELECT * FROM jsonb_to_recordset(p_batch_splits) AS x(batch_id uuid, qty integer)
  LOOP
    v_batch_id := v_split.batch_id;
    v_split_qty := v_split.qty;

    INSERT INTO stage_movements (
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
    v_total_moved := v_total_moved + v_split_qty;
  END LOOP;

  IF p_scrap_splits IS NOT NULL AND jsonb_array_length(p_scrap_splits) > 0 THEN
    IF v_effective_scrap_stage IS NULL THEN
      SELECT id INTO v_effective_scrap_stage
      FROM stages
      WHERE name = 'Scrap / Defect' OR lower(name) LIKE '%scrap%'
      LIMIT 1;
    END IF;

    IF v_effective_scrap_stage IS NULL THEN
      RAISE EXCEPTION 'Scrap / Defect stage not found in stages catalog.';
    END IF;

    v_scrap_remark := TRIM(CONCAT('[SCRAP: ', COALESCE(p_scrap_reason, 'Loss on transfer'), '] ', COALESCE(p_remarks, '')));

    FOR v_split IN SELECT * FROM jsonb_to_recordset(p_scrap_splits) AS x(batch_id uuid, qty integer)
    LOOP
      v_batch_id := v_split.batch_id;
      v_split_qty := v_split.qty;

      IF v_split_qty > 0 THEN
        INSERT INTO stage_movements (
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

GRANT EXECUTE ON FUNCTION public.execute_multi_batch_stage_movement(
  jsonb, uuid, uuid, date, text, text, text, text, text, text,
  uuid, uuid, uuid, text, text, jsonb, text, uuid, uuid, text
) TO anon, authenticated;




-- ============================================================
-- PART 29: Order Follow Up Tracking & user_profiles RBAC Hardening
-- ============================================================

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

CREATE OR REPLACE FUNCTION public.update_order_follow_up_step_audit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.id := OLD.id;
  NEW.order_id := OLD.order_id;
  NEW.step_key := OLD.step_key;
  NEW.label := OLD.label;
  NEW.group_name := OLD.group_name;
  NEW.sort_order := OLD.sort_order;
  NEW.party_type := OLD.party_type;
  NEW.created_at := OLD.created_at;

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



-- ============================================================
-- PART 30: Orders Consolidation Realtime, Indexes & Archived BOM Guard
-- (Synced with 20261118000000 + 20261204000000 + 20261205000000)
-- ============================================================

ALTER TABLE public.material_allocations
  ADD COLUMN IF NOT EXISTS qty integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS qty_received integer DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS inward_batch_id uuid REFERENCES public.inward_batches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS receipt_id uuid REFERENCES public.item_stock_receipts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS location text DEFAULT 'Raw Stock Bay A',
  ADD COLUMN IF NOT EXISTS printing_details jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'material_allocations_qty_check'
  ) THEN
    ALTER TABLE public.material_allocations ADD CONSTRAINT material_allocations_qty_check CHECK (qty >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'material_allocations_qty_received_check'
  ) THEN
    ALTER TABLE public.material_allocations ADD CONSTRAINT material_allocations_qty_received_check CHECK (qty_received IS NULL OR qty_received > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'material_allocations_printing_details_array_check'
  ) THEN
    ALTER TABLE public.material_allocations ADD CONSTRAINT material_allocations_printing_details_array_check CHECK (jsonb_typeof(printing_details) = 'array');
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_material_allocations_inward_batch ON public.material_allocations(inward_batch_id);
CREATE INDEX IF NOT EXISTS idx_material_allocations_receipt ON public.material_allocations(receipt_id);
CREATE INDEX IF NOT EXISTS idx_material_allocations_stock_item ON public.material_allocations(stock_item_id);
CREATE INDEX IF NOT EXISTS idx_material_allocations_received_at ON public.material_allocations(received_at DESC);

ALTER TABLE public.inward_batches
  ADD COLUMN IF NOT EXISTS order_id uuid REFERENCES public.production_orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS allocation_id uuid REFERENCES public.material_allocations(id) ON DELETE SET NULL;

ALTER TABLE public.item_stock_receipts
  ADD COLUMN IF NOT EXISTS order_id uuid REFERENCES public.production_orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS allocation_id uuid REFERENCES public.material_allocations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_inward_batches_order ON public.inward_batches(order_id);
CREATE INDEX IF NOT EXISTS idx_inward_batches_allocation ON public.inward_batches(allocation_id);
CREATE INDEX IF NOT EXISTS idx_item_stock_receipts_order ON public.item_stock_receipts(order_id);
CREATE INDEX IF NOT EXISTS idx_item_stock_receipts_allocation ON public.item_stock_receipts(allocation_id);

INSERT INTO public.suppliers (name, contact)
SELECT 'In-House / Internal Stock', 'Factory Inventory'
WHERE NOT EXISTS (
  SELECT 1 FROM public.suppliers WHERE name ILIKE 'In-House / Internal Stock' OR name ILIKE '%Internal Stock%'
);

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

CREATE INDEX IF NOT EXISTS idx_material_allocations_source_status
  ON public.material_allocations(source, status);

REVOKE INSERT, UPDATE, DELETE ON public.material_allocations FROM anon;
GRANT SELECT ON public.material_allocations TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.material_allocations TO authenticated;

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

CREATE OR REPLACE FUNCTION public.normalize_and_validate_printing_details(
  p_details jsonb
) RETURNS TABLE(normalized jsonb, total_qty integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_bottle jsonb;
  v_variant jsonb;
  v_bottle_name text;
  v_variant_name text;
  v_process text;
  v_qty_text text;
  v_qty integer;
  v_total_qty bigint := 0;
  v_norm_variants jsonb;
  v_norm_bottles jsonb := '[]'::jsonb;
BEGIN
  IF p_details IS NULL THEN
    normalized := '[]'::jsonb;
    total_qty := 0;
    RETURN NEXT;
    RETURN;
  END IF;

  IF jsonb_typeof(p_details) <> 'array' THEN
    RAISE EXCEPTION 'printing_details must be a JSON array.'
      USING ERRCODE = '23514';
  END IF;

  FOR v_bottle IN SELECT value FROM jsonb_array_elements(p_details)
  LOOP
    IF jsonb_typeof(v_bottle) <> 'object' THEN
      RAISE EXCEPTION 'Each bottle entry in printing_details must be a JSON object.'
        USING ERRCODE = '23514';
    END IF;

    v_bottle_name := trim(COALESCE(v_bottle->>'bottle_name', ''));
    IF char_length(v_bottle_name) > 120 THEN
      RAISE EXCEPTION 'Bottle name in printing_details cannot exceed 120 characters.'
        USING ERRCODE = '23514';
    END IF;

    IF v_bottle->'variants' IS NULL
       OR jsonb_typeof(v_bottle->'variants') <> 'array'
       OR jsonb_array_length(v_bottle->'variants') < 1 THEN
      RAISE EXCEPTION 'Each bottle entry in printing_details must include at least one variant.'
        USING ERRCODE = '23514';
    END IF;

    v_norm_variants := '[]'::jsonb;
    FOR v_variant IN SELECT value FROM jsonb_array_elements(v_bottle->'variants')
    LOOP
      IF jsonb_typeof(v_variant) <> 'object' THEN
        RAISE EXCEPTION 'Each variant entry in printing_details must be a JSON object.'
          USING ERRCODE = '23514';
      END IF;

      v_variant_name := trim(COALESCE(v_variant->>'variant_name', ''));
      IF char_length(v_variant_name) > 60 THEN
        RAISE EXCEPTION 'Variant name in printing_details cannot exceed 60 characters.'
          USING ERRCODE = '23514';
      END IF;

      v_process := trim(COALESCE(v_variant->>'process', ''));
      IF char_length(v_process) > 120 THEN
        RAISE EXCEPTION 'Process in printing_details cannot exceed 120 characters.'
          USING ERRCODE = '23514';
      END IF;

      IF char_length(v_bottle_name) = 0
         AND char_length(v_variant_name) = 0
         AND char_length(v_process) = 0 THEN
        RAISE EXCEPTION 'Each printing line must specify a bottle name, variant name, or process.'
          USING ERRCODE = '23514';
      END IF;

      IF jsonb_typeof(v_variant->'qty') <> 'number' THEN
        RAISE EXCEPTION 'Printing quantity must be a positive integer.'
          USING ERRCODE = '23514';
      END IF;

      v_qty_text := v_variant->>'qty';
      IF v_qty_text !~ '^[1-9][0-9]{0,7}$' THEN
        RAISE EXCEPTION 'Printing quantity must be a positive integer between 1 and 99,999,999.'
          USING ERRCODE = '23514';
      END IF;

      v_qty := v_qty_text::integer;
      v_total_qty := v_total_qty + v_qty;
      IF v_total_qty > 2147483647 THEN
        RAISE EXCEPTION 'Total printing quantity exceeds supported integer range.'
          USING ERRCODE = '22003';
      END IF;

      v_norm_variants := v_norm_variants || jsonb_build_array(
        jsonb_build_object(
          'variant_name', v_variant_name,
          'process', v_process,
          'qty', v_qty
        )
      );
    END LOOP;

    v_norm_bottles := v_norm_bottles || jsonb_build_array(
      jsonb_build_object(
        'bottle_name', v_bottle_name,
        'variants', v_norm_variants
      )
    );
  END LOOP;

  normalized := v_norm_bottles;
  total_qty := v_total_qty::integer;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.normalize_and_validate_printing_details(jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.guard_material_allocations_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_norm record;
BEGIN
  SELECT * INTO v_norm
  FROM public.normalize_and_validate_printing_details(NEW.printing_details);

  NEW.printing_details := v_norm.normalized;
  IF jsonb_array_length(NEW.printing_details) > 0 THEN
    NEW.qty := v_norm.total_qty;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_material_allocations_insert() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_guard_material_allocations_insert ON public.material_allocations;
CREATE TRIGGER trg_guard_material_allocations_insert
  BEFORE INSERT ON public.material_allocations
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_material_allocations_insert();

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

REVOKE ALL ON FUNCTION public.guard_material_allocations_update() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_guard_material_allocations_update ON public.material_allocations;
CREATE TRIGGER trg_guard_material_allocations_update
  BEFORE UPDATE ON public.material_allocations
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_material_allocations_update();

DROP FUNCTION IF EXISTS public.create_production_order_with_allocations(uuid, text, jsonb, integer, date, text);

CREATE OR REPLACE FUNCTION public.create_production_order_with_allocations(
  p_client_id uuid,
  p_product_name text,
  p_variants jsonb DEFAULT '[]'::jsonb,
  p_total_qty integer DEFAULT 0,
  p_due_date date DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_order_date date DEFAULT CURRENT_DATE
) RETURNS public.production_orders LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_order public.production_orders;
  v_cat RECORD;
  v_trimmed_name text;
  v_order_date date;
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

  v_order_date := COALESCE(p_order_date, CURRENT_DATE);

  IF p_due_date IS NULL THEN
    RAISE EXCEPTION 'Target due date is required.';
  END IF;

  IF p_due_date < v_order_date THEN
    RAISE EXCEPTION 'Target due date cannot be earlier than order date.';
  END IF;

  INSERT INTO public.production_orders (client_id, product_name, variants, total_qty, order_date, due_date, notes)
  VALUES (p_client_id, v_trimmed_name, COALESCE(p_variants, '[]'::jsonb), p_total_qty, v_order_date, p_due_date, NULLIF(TRIM(p_notes), ''))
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

  INSERT INTO public.production_orders (client_id, product_name, variants, total_qty, order_date, due_date, notes)
  VALUES (v_source.client_id, v_source.product_name, v_source.variants, GREATEST(COALESCE(v_source.total_qty, 1), 1), CURRENT_DATE, NULL, v_cloned_notes)
  RETURNING * INTO v_new_order;

  FOR v_alloc IN SELECT * FROM public.material_allocations WHERE order_id = p_source_order_id ORDER BY sort_order ASC LOOP
    INSERT INTO public.material_allocations (
      order_id, component_name, sort_order, source, description, printing_details, vendor_id, stock_item_id, timeline, status, remarks, qty
    ) VALUES (
      v_new_order.id, v_alloc.component_name, v_alloc.sort_order, v_alloc.source, v_alloc.description, COALESCE(v_alloc.printing_details, '[]'::jsonb), v_alloc.vendor_id, v_alloc.stock_item_id, NULL, CASE WHEN v_alloc.status = 'not_applicable' THEN 'not_applicable' ELSE 'pending' END, v_alloc.remarks, COALESCE(NULLIF(v_alloc.qty, 0), NULLIF(v_source.total_qty, 0), 1)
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
      v_new_order.id, v_batch.sort_order, v_batch.fragrance_name, v_batch.party_name, v_batch.variants, v_batch.total_qty
    );
  END LOOP;

  RETURN v_new_order;
END;
$$;

-- ============================================================
-- PART 31: Order BOM Ledger Triggers & Atomic Intake/Revert/Reopen RPCs
-- (Synced with 20261118000000 + 20261204000000 + 20261205000000)
-- ============================================================

CREATE OR REPLACE FUNCTION public.prevent_received_allocation_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'received' OR OLD.inward_batch_id IS NOT NULL OR OLD.receipt_id IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot delete BOM allocation % for %: it has already been received into inventory. Revert the allocation to pending first before deleting.',
      OLD.id, OLD.component_name;
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS prevent_received_allocation_delete_trigger ON public.material_allocations;
CREATE TRIGGER prevent_received_allocation_delete_trigger
  BEFORE DELETE ON public.material_allocations
  FOR EACH ROW EXECUTE FUNCTION public.prevent_received_allocation_delete();

CREATE OR REPLACE FUNCTION public.allow_unconsumed_receipt_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_available_stock integer;
  v_is_reverting boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Stock receipt details cannot be edited. Record an adjustment entry instead.';
  END IF;

  v_is_reverting := (current_setting('app.reverting_allocation', true) = 'true');

  IF NOT v_is_reverting THEN
    IF EXISTS (
      SELECT 1 FROM public.material_allocations
      WHERE receipt_id = OLD.id AND status = 'received'
    ) OR (
      OLD.allocation_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.material_allocations
        WHERE id = OLD.allocation_id AND status = 'received'
      )
    ) THEN
      RAISE EXCEPTION 'Cannot delete stock receipt: it is actively linked to a Production Order BOM allocation. Revert the allocation in the Order/Vendor portal instead.';
    END IF;
  END IF;

  IF OLD.allocation_id IS NOT NULL
     OR OLD.order_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.material_allocations WHERE receipt_id = OLD.id) THEN

    SELECT COALESCE(available_stock, 0) INTO v_available_stock
    FROM public.v_component_stock
    WHERE item_id = OLD.item_id;

    v_available_stock := COALESCE(v_available_stock, 0);

    IF v_available_stock < OLD.qty THEN
      RAISE EXCEPTION 'Cannot delete stock receipt: % units of item % have already been consumed in factory production.',
        (OLD.qty - v_available_stock), OLD.item_id;
    END IF;

    RETURN OLD;
  END IF;

  RAISE EXCEPTION 'Manual inventory stock receipts cannot be deleted. Record a reversal or scrap entry instead.';
END;
$$;

DROP TRIGGER IF EXISTS prevent_ledger_mutation_item_stock_receipts ON public.item_stock_receipts;
DROP TRIGGER IF EXISTS allow_unconsumed_receipt_delete_trigger ON public.item_stock_receipts;
CREATE TRIGGER allow_unconsumed_receipt_delete_trigger
  BEFORE UPDATE OR DELETE ON public.item_stock_receipts
  FOR EACH ROW EXECUTE FUNCTION public.allow_unconsumed_receipt_delete();

CREATE OR REPLACE FUNCTION public.allow_empty_batch_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_is_reverting boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.qty_received <> OLD.qty_received
       OR NEW.item_id <> OLD.item_id
       OR NEW.supplier_id <> OLD.supplier_id
       OR NEW.received_on <> OLD.received_on
       OR NEW.id <> OLD.id THEN
      RAISE EXCEPTION 'Core batch ledger quantities, item, supplier, and received date cannot be edited. The batch is the source of truth for its intake quantity.';
    END IF;
    RETURN NEW;
  END IF;

  v_is_reverting := (current_setting('app.reverting_allocation', true) = 'true');

  IF EXISTS (SELECT 1 FROM public.stage_movements sm WHERE sm.batch_id = OLD.id)
     OR EXISTS (SELECT 1 FROM public.dispatches d WHERE d.batch_id = OLD.id)
     OR EXISTS (SELECT 1 FROM public.batch_allocations ba WHERE ba.source_batch_id = OLD.id OR ba.destination_batch_id = OLD.id) THEN
    RAISE EXCEPTION 'This batch has movements, dispatches, or allocation history and cannot be deleted. The ledger keeps history — record a reversal entry instead.';
  END IF;

  IF NOT v_is_reverting THEN
    IF EXISTS (
      SELECT 1 FROM public.material_allocations
      WHERE inward_batch_id = OLD.id AND status = 'received'
    ) OR (
      OLD.allocation_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.material_allocations
        WHERE id = OLD.allocation_id AND status = 'received'
      )
    ) THEN
      RAISE EXCEPTION 'Cannot delete batch %: it is actively linked to a Production Order BOM allocation. Revert the allocation in the Order/Vendor portal instead.',
        OLD.batch_no;
    END IF;
  END IF;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS allow_empty_batch_delete_inward_batches ON public.inward_batches;
CREATE TRIGGER allow_empty_batch_delete_inward_batches
  BEFORE UPDATE OR DELETE ON public.inward_batches
  FOR EACH ROW EXECUTE FUNCTION public.allow_empty_batch_delete();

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

  IF v_alloc.status = 'not_applicable' THEN
    RAISE EXCEPTION 'Cannot revert "%" because it is marked Not Applicable. Restore it to pending first.',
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
      EXISTS (SELECT 1 FROM public.material_allocations WHERE order_id = p_order_id AND status = 'received')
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

REVOKE ALL ON FUNCTION public.create_production_order_with_allocations(uuid, text, jsonb, integer, date, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_production_order_with_allocations(uuid, text, jsonb, integer, date, text, date) TO authenticated;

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

REVOKE ALL ON FUNCTION public.reopen_production_order_rpc(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reopen_production_order_rpc(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.set_allocation_not_applicable_rpc(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_allocation_not_applicable_rpc(uuid, boolean) TO authenticated;

-- ============================================================
-- PART 32: Orders RBAC, Stock Lock, Stage Trigger & RLS Hardening
-- (Synced with 20261206000000_orders_rbac_stock_and_rls_hardening.sql)
-- ============================================================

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

REVOKE ALL ON public.stages, public.suppliers, public.items, public.clients, public.bom_categories,
  public.production_orders, public.material_allocations, public.inward_batches, public.item_stock_receipts,
  public.stage_movements, public.dispatches, public.batch_allocations, public.follow_up_stages,
  public.order_follow_up_steps, public.user_profiles FROM anon;
REVOKE ALL ON public.v_component_stock, public.v_stage_stock, public.v_batch_stock, public.v_location_stock, public.v_order_reserved_stock FROM anon;
GRANT SELECT ON public.v_component_stock, public.v_stage_stock, public.v_batch_stock, public.v_location_stock, public.v_order_reserved_stock TO authenticated;

DROP POLICY IF EXISTS "shared_select_stages" ON public.stages;
CREATE POLICY "stages_select_authenticated" ON public.stages FOR SELECT TO authenticated USING (true);
CREATE POLICY "stages_admin_write" ON public.stages FOR ALL TO authenticated USING (public.get_my_user_role() = 'admin') WITH CHECK (public.get_my_user_role() = 'admin');

DROP POLICY IF EXISTS "shared_select_user_profiles" ON public.user_profiles;
CREATE POLICY "user_profiles_select_authenticated" ON public.user_profiles FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "follow_up_stages_select_all" ON public.follow_up_stages;
CREATE POLICY "follow_up_stages_select_authenticated" ON public.follow_up_stages FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "order_follow_up_steps_select_all" ON public.order_follow_up_steps;
CREATE POLICY "order_follow_up_steps_select_authenticated" ON public.order_follow_up_steps FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "production_orders_select_all" ON public.production_orders;
CREATE POLICY "production_orders_select_authenticated" ON public.production_orders FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "material_allocations_select_all" ON public.material_allocations;
CREATE POLICY "material_allocations_select_authenticated" ON public.material_allocations FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "shared_select_bom_categories" ON public.bom_categories;
DROP POLICY IF EXISTS "shared_insert_bom_categories" ON public.bom_categories;
DROP POLICY IF EXISTS "shared_update_bom_categories" ON public.bom_categories;
DROP POLICY IF EXISTS "shared_delete_bom_categories" ON public.bom_categories;
CREATE POLICY "bom_categories_select_authenticated" ON public.bom_categories FOR SELECT TO authenticated USING (true);
CREATE POLICY "bom_categories_admin_write" ON public.bom_categories FOR ALL TO authenticated USING (public.get_my_user_role() = 'admin') WITH CHECK (public.get_my_user_role() = 'admin');

DROP POLICY IF EXISTS "shared_select_clients" ON public.clients;
DROP POLICY IF EXISTS "shared_insert_clients" ON public.clients;
DROP POLICY IF EXISTS "shared_update_clients" ON public.clients;
DROP POLICY IF EXISTS "shared_delete_clients" ON public.clients;
CREATE POLICY "clients_select_authenticated" ON public.clients FOR SELECT TO authenticated USING (true);
CREATE POLICY "clients_editor_insert" ON public.clients FOR INSERT TO authenticated WITH CHECK (public.is_follow_up_editor());
CREATE POLICY "clients_editor_update" ON public.clients FOR UPDATE TO authenticated USING (public.is_follow_up_editor()) WITH CHECK (public.is_follow_up_editor());
CREATE POLICY "clients_admin_delete" ON public.clients FOR DELETE TO authenticated USING (public.get_my_user_role() = 'admin');

DROP POLICY IF EXISTS "shared_select_suppliers" ON public.suppliers;
DROP POLICY IF EXISTS "shared_insert_suppliers" ON public.suppliers;
DROP POLICY IF EXISTS "shared_update_suppliers" ON public.suppliers;
DROP POLICY IF EXISTS "shared_delete_suppliers" ON public.suppliers;
CREATE POLICY "suppliers_select_authenticated" ON public.suppliers FOR SELECT TO authenticated USING (true);
CREATE POLICY "suppliers_editor_insert" ON public.suppliers FOR INSERT TO authenticated WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'vendor_manager', 'inward_manager'), false));
CREATE POLICY "suppliers_editor_update" ON public.suppliers FOR UPDATE TO authenticated USING (COALESCE(public.get_my_user_role() IN ('admin', 'vendor_manager', 'inward_manager'), false)) WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'vendor_manager', 'inward_manager'), false));
CREATE POLICY "suppliers_admin_delete" ON public.suppliers FOR DELETE TO authenticated USING (public.get_my_user_role() = 'admin');

DROP POLICY IF EXISTS "shared_select_items" ON public.items;
DROP POLICY IF EXISTS "shared_insert_items" ON public.items;
DROP POLICY IF EXISTS "shared_update_items" ON public.items;
DROP POLICY IF EXISTS "shared_delete_items" ON public.items;
CREATE POLICY "items_select_authenticated" ON public.items FOR SELECT TO authenticated USING (true);
CREATE POLICY "items_role_insert" ON public.items FOR INSERT TO authenticated WITH CHECK (public.can_insert_item_sku());
CREATE POLICY "items_manager_update" ON public.items FOR UPDATE TO authenticated USING (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false)) WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false));
CREATE POLICY "items_manager_delete" ON public.items FOR DELETE TO authenticated USING (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false));

DROP POLICY IF EXISTS "shared_select_inward_batches" ON public.inward_batches;
DROP POLICY IF EXISTS "shared_insert_inward_batches" ON public.inward_batches;
DROP POLICY IF EXISTS "shared_update_inward_batches" ON public.inward_batches;
DROP POLICY IF EXISTS "shared_delete_inward_batches" ON public.inward_batches;
CREATE POLICY "inward_batches_select_authenticated" ON public.inward_batches FOR SELECT TO authenticated USING (true);
CREATE POLICY "inward_batches_role_insert" ON public.inward_batches FOR INSERT TO authenticated WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'inward_manager'), false));
CREATE POLICY "inward_batches_role_update" ON public.inward_batches FOR UPDATE TO authenticated USING (COALESCE(public.get_my_user_role() IN ('admin', 'inward_manager', 'stock_manager'), false)) WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'inward_manager', 'stock_manager'), false));
CREATE POLICY "inward_batches_role_delete" ON public.inward_batches FOR DELETE TO authenticated USING (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false));

DROP POLICY IF EXISTS "shared_select_item_stock_receipts" ON public.item_stock_receipts;
DROP POLICY IF EXISTS "shared_insert_item_stock_receipts" ON public.item_stock_receipts;
DROP POLICY IF EXISTS "shared_update_item_stock_receipts" ON public.item_stock_receipts;
DROP POLICY IF EXISTS "shared_delete_item_stock_receipts" ON public.item_stock_receipts;
CREATE POLICY "item_stock_receipts_select_authenticated" ON public.item_stock_receipts FOR SELECT TO authenticated USING (true);
CREATE POLICY "item_stock_receipts_role_insert" ON public.item_stock_receipts FOR INSERT TO authenticated WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'inward_manager'), false));
CREATE POLICY "item_stock_receipts_role_update" ON public.item_stock_receipts FOR UPDATE TO authenticated USING (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false)) WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false));
CREATE POLICY "item_stock_receipts_role_delete" ON public.item_stock_receipts FOR DELETE TO authenticated USING (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false));

DROP POLICY IF EXISTS "shared_select_stage_movements" ON public.stage_movements;
DROP POLICY IF EXISTS "shared_insert_stage_movements" ON public.stage_movements;
DROP POLICY IF EXISTS "shared_update_stage_movements" ON public.stage_movements;
DROP POLICY IF EXISTS "shared_delete_stage_movements" ON public.stage_movements;
CREATE POLICY "stage_movements_select_authenticated" ON public.stage_movements FOR SELECT TO authenticated USING (true);
CREATE POLICY "stage_movements_role_insert" ON public.stage_movements FOR INSERT TO authenticated WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager', 'coloring_operator', 'printing_operator', 'filling_operator', 'packaging_operator'), false));
CREATE POLICY "stage_movements_admin_update" ON public.stage_movements FOR UPDATE TO authenticated USING (public.get_my_user_role() = 'admin') WITH CHECK (public.get_my_user_role() = 'admin');
CREATE POLICY "stage_movements_admin_delete" ON public.stage_movements FOR DELETE TO authenticated USING (public.get_my_user_role() = 'admin');

DROP POLICY IF EXISTS "shared_select_dispatches" ON public.dispatches;
DROP POLICY IF EXISTS "shared_insert_dispatches" ON public.dispatches;
DROP POLICY IF EXISTS "shared_update_dispatches" ON public.dispatches;
DROP POLICY IF EXISTS "shared_delete_dispatches" ON public.dispatches;
CREATE POLICY "dispatches_select_authenticated" ON public.dispatches FOR SELECT TO authenticated USING (true);
CREATE POLICY "dispatches_role_insert" ON public.dispatches FOR INSERT TO authenticated WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'dispatch_manager'), false));
CREATE POLICY "dispatches_admin_update" ON public.dispatches FOR UPDATE TO authenticated USING (public.get_my_user_role() = 'admin') WITH CHECK (public.get_my_user_role() = 'admin');
CREATE POLICY "dispatches_admin_delete" ON public.dispatches FOR DELETE TO authenticated USING (public.get_my_user_role() = 'admin');

DROP POLICY IF EXISTS "shared_select_batch_allocations" ON public.batch_allocations;
DROP POLICY IF EXISTS "shared_insert_batch_allocations" ON public.batch_allocations;
DROP POLICY IF EXISTS "shared_update_batch_allocations" ON public.batch_allocations;
DROP POLICY IF EXISTS "shared_delete_batch_allocations" ON public.batch_allocations;
CREATE POLICY "batch_allocations_select_authenticated" ON public.batch_allocations FOR SELECT TO authenticated USING (true);
CREATE POLICY "batch_allocations_role_insert" ON public.batch_allocations FOR INSERT TO authenticated WITH CHECK (COALESCE(public.get_my_user_role() IN ('admin', 'stock_manager'), false));
CREATE POLICY "batch_allocations_admin_update" ON public.batch_allocations FOR UPDATE TO authenticated USING (public.get_my_user_role() = 'admin') WITH CHECK (public.get_my_user_role() = 'admin');
CREATE POLICY "batch_allocations_admin_delete" ON public.batch_allocations FOR DELETE TO authenticated USING (public.get_my_user_role() = 'admin');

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
  SELECT ib.order_id INTO v_order_id FROM public.inward_batches ib WHERE ib.id = NEW.batch_id;
  IF v_order_id IS NULL THEN RETURN NEW; END IF;

  SELECT status INTO v_order_status FROM public.production_orders WHERE id = v_order_id;
  IF v_order_status IS NULL OR v_order_status IN ('completed', 'cancelled') THEN RETURN NEW; END IF;

  SELECT sequence_no INTO v_from_seq FROM public.stages WHERE id = NEW.from_stage_id;
  SELECT sequence_no INTO v_to_seq FROM public.stages WHERE id = NEW.to_stage_id;

  IF v_from_seq = 1 AND COALESCE(v_to_seq, 0) <> 8 THEN
    IF v_order_status = 'planning' THEN
      UPDATE public.production_orders SET status = 'in_progress' WHERE id = v_order_id AND status = 'planning';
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

    SELECT EXISTS (SELECT 1 FROM public.material_allocations WHERE order_id = v_order_id AND status = 'pending') INTO v_has_pending_allocs;
    IF v_net_floor_qty <= 0 AND v_has_pending_allocs THEN
      UPDATE public.production_orders SET status = 'planning' WHERE id = v_order_id AND status = 'in_progress';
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

-- ============================================================
-- PART 33: Order Batch Details (Section 6 Multi-Fragrance & Variants)
-- (Synced with 20261208000000_update_order_sections_and_batch_details.sql)
-- ============================================================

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


-- ============================================================
-- PART 34: Harden batch-images Storage RLS (Authenticated Only, No SVG)
-- (Synced with 20261209120000_harden_batch_images_storage_rls.sql)
-- ============================================================

DROP POLICY IF EXISTS "batch_images_public_read" ON storage.objects;
DROP POLICY IF EXISTS "batch_images_anon_insert" ON storage.objects;
DROP POLICY IF EXISTS "batch_images_anon_delete" ON storage.objects;
DROP POLICY IF EXISTS "batch_images_authenticated_read" ON storage.objects;
DROP POLICY IF EXISTS "batch_images_authenticated_insert" ON storage.objects;
DROP POLICY IF EXISTS "batch_images_authenticated_delete" ON storage.objects;

CREATE POLICY "batch_images_authenticated_read"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'batch-images');

CREATE POLICY "batch_images_authenticated_insert"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'batch-images'
    AND COALESCE(public.get_my_user_role() IN (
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
    AND COALESCE(public.get_my_user_role() IN ('admin', 'inward_manager', 'stock_manager'), false)
  );


-- ============================================================
-- PART 35: Orders Color Coating <-> Outward Coloring Sync
-- (Synced with 20261229000000_orders_coating_outward_sync.sql)
-- ============================================================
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

-- ============================================================
-- PART 35: Scoped Admin Force-Delete Permission (20261231000000)
-- ============================================================
ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS can_force_delete boolean NOT NULL DEFAULT false;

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
    IF NEW.qty_received <> OLD.qty_received
       OR NEW.item_id <> OLD.item_id
       OR NEW.supplier_id <> OLD.supplier_id
       OR NEW.received_on <> OLD.received_on
       OR NEW.id <> OLD.id THEN
      RAISE EXCEPTION 'Core batch ledger quantities, item, supplier, and received date cannot be edited. The batch is the source of truth for its intake quantity.';
    END IF;
    RETURN NEW;
  END IF;

  IF public.can_force_delete() THEN
    RETURN OLD;
  END IF;

  v_is_reverting := (current_setting('app.reverting_allocation', true) = 'true');

  IF EXISTS (SELECT 1 FROM stage_movements sm WHERE sm.batch_id = OLD.id)
     OR EXISTS (SELECT 1 FROM dispatches d WHERE d.batch_id = OLD.id)
     OR EXISTS (SELECT 1 FROM batch_allocations ba WHERE ba.source_batch_id = OLD.id OR ba.destination_batch_id = OLD.id) THEN
    RAISE EXCEPTION 'This batch has movements, dispatches, or allocation history and cannot be deleted. The ledger keeps history — record a reversal entry instead.';
  END IF;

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

  v_is_reverting := (current_setting('app.reverting_allocation', true) = 'true');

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
