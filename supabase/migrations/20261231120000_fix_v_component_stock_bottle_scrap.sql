-- Fix bottle available_stock double-subtraction in public.v_component_stock.
--
-- Previously:
--   (r.qty + db.qty) - btm.qty_moved_from_raw - btm.qty_scrapped
--
-- Because bottle_moves_agg.qty_moved_from_raw already counts every unit that left
-- 'Raw Stock' (including direct Raw Stock -> Scrap / Defect and downstream stage
-- -> Scrap / Defect movements), subtracting btm.qty_scrapped again double-counted
-- scrapped bottles and understated available_stock.
--
-- Preserves security_invoker = true and authenticated-only SELECT access.

CREATE OR REPLACE VIEW public.v_component_stock
WITH (security_invoker = true) AS
WITH receipts_agg AS (
  SELECT
    item_stock_receipts.item_id,
    COALESCE(SUM(item_stock_receipts.qty), 0::bigint) AS qty,
    COUNT(item_stock_receipts.id) AS receipt_count
  FROM item_stock_receipts
  GROUP BY item_stock_receipts.item_id
),
direct_batches_agg AS (
  SELECT
    inward_batches.item_id,
    COALESCE(SUM(inward_batches.qty_received), 0::bigint) AS qty,
    COUNT(inward_batches.id) AS batch_count
  FROM inward_batches
  GROUP BY inward_batches.item_id
),
attached_caps_agg AS (
  SELECT
    inward_batches.cap_item_id AS item_id,
    COALESCE(SUM(COALESCE(inward_batches.cap_qty, inward_batches.qty_received)), 0::bigint) AS qty,
    COUNT(inward_batches.id) AS batch_count
  FROM inward_batches
  WHERE inward_batches.cap_item_id IS NOT NULL
    AND (inward_batches.item_id IS NULL OR inward_batches.cap_item_id <> inward_batches.item_id)
  GROUP BY inward_batches.cap_item_id
),
attached_atomizers_agg AS (
  SELECT
    inward_batches.atomizer_item_id AS item_id,
    COALESCE(SUM(COALESCE(inward_batches.atomizer_qty, inward_batches.qty_received)), 0::bigint) AS qty,
    COUNT(inward_batches.id) AS batch_count
  FROM inward_batches
  WHERE inward_batches.atomizer_item_id IS NOT NULL
    AND (inward_batches.item_id IS NULL OR inward_batches.atomizer_item_id <> inward_batches.item_id)
    AND (inward_batches.cap_item_id IS NULL OR inward_batches.atomizer_item_id <> inward_batches.cap_item_id)
  GROUP BY inward_batches.atomizer_item_id
),
attached_boxes_agg AS (
  SELECT
    inward_batches.box_item_id AS item_id,
    COALESCE(SUM(COALESCE(inward_batches.box_qty, inward_batches.qty_received)), 0::bigint) AS qty,
    COUNT(inward_batches.id) AS batch_count
  FROM inward_batches
  WHERE inward_batches.box_item_id IS NOT NULL
    AND (inward_batches.item_id IS NULL OR inward_batches.box_item_id <> inward_batches.item_id)
    AND (inward_batches.cap_item_id IS NULL OR inward_batches.box_item_id <> inward_batches.cap_item_id)
    AND (inward_batches.atomizer_item_id IS NULL OR inward_batches.box_item_id <> inward_batches.atomizer_item_id)
  GROUP BY inward_batches.box_item_id
),
cap_moves_agg AS (
  SELECT
    sm.cap_item_id AS item_id,
    COALESCE(SUM(
      CASE
        WHEN s_to.name = 'Scrap / Defect'::text OR s_from.name = 'Scrap / Defect'::text THEN 0
        WHEN (s_from.name = 'Filling'::text OR (s_from.sequence_no <= 4 AND s_to.sequence_no > 4))
          AND NOT (COALESCE(sm.remarks, ''::text) ~~* '%[REVERSAL%'::text OR s_from.sequence_no > s_to.sequence_no)
          THEN COALESCE(sm.cap_qty_used, sm.qty_moved)
        WHEN (s_to.name = 'Filling'::text OR (s_from.sequence_no > 4 AND s_to.sequence_no <= 4))
          AND (COALESCE(sm.remarks, ''::text) ~~* '%[REVERSAL%'::text OR s_from.sequence_no > s_to.sequence_no)
          THEN -COALESCE(sm.cap_qty_used, sm.qty_moved)
        ELSE 0
      END
    ), 0::bigint) AS qty_used,
    COALESCE(SUM(
      CASE
        WHEN s_to.name = 'Scrap / Defect'::text THEN COALESCE(sm.cap_qty_used, sm.qty_moved)
        WHEN s_from.name = 'Scrap / Defect'::text THEN -COALESCE(sm.cap_qty_used, sm.qty_moved)
        ELSE 0
      END
    ), 0::bigint) AS qty_scrapped,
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
        WHEN s_to.name = 'Scrap / Defect'::text OR s_from.name = 'Scrap / Defect'::text THEN 0
        WHEN (s_from.name = 'Filling'::text OR (s_from.sequence_no <= 4 AND s_to.sequence_no > 4))
          AND NOT (COALESCE(sm.remarks, ''::text) ~~* '%[REVERSAL%'::text OR s_from.sequence_no > s_to.sequence_no)
          THEN COALESCE(sm.atomizer_qty_used, sm.qty_moved)
        WHEN (s_to.name = 'Filling'::text OR (s_from.sequence_no > 4 AND s_to.sequence_no <= 4))
          AND (COALESCE(sm.remarks, ''::text) ~~* '%[REVERSAL%'::text OR s_from.sequence_no > s_to.sequence_no)
          THEN -COALESCE(sm.atomizer_qty_used, sm.qty_moved)
        ELSE 0
      END
    ), 0::bigint) AS qty_used,
    COALESCE(SUM(
      CASE
        WHEN s_to.name = 'Scrap / Defect'::text THEN COALESCE(sm.atomizer_qty_used, sm.qty_moved)
        WHEN s_from.name = 'Scrap / Defect'::text THEN -COALESCE(sm.atomizer_qty_used, sm.qty_moved)
        ELSE 0
      END
    ), 0::bigint) AS qty_scrapped,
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
        WHEN s_to.name = 'Scrap / Defect'::text OR s_from.name = 'Scrap / Defect'::text THEN 0
        WHEN (s_from.name = 'Packaging'::text OR (s_from.sequence_no <= 5 AND s_to.sequence_no > 5))
          AND NOT (COALESCE(sm.remarks, ''::text) ~~* '%[REVERSAL%'::text OR s_from.sequence_no > s_to.sequence_no)
          THEN COALESCE(sm.box_qty_used, sm.qty_moved)
        WHEN (s_to.name = 'Packaging'::text OR (s_from.sequence_no > 5 AND s_to.sequence_no <= 5))
          AND (COALESCE(sm.remarks, ''::text) ~~* '%[REVERSAL%'::text OR s_from.sequence_no > s_to.sequence_no)
          THEN -COALESCE(sm.box_qty_used, sm.qty_moved)
        ELSE 0
      END
    ), 0::bigint) AS qty_used,
    COALESCE(SUM(
      CASE
        WHEN s_to.name = 'Scrap / Defect'::text THEN COALESCE(sm.box_qty_used, sm.qty_moved)
        WHEN s_from.name = 'Scrap / Defect'::text THEN -COALESCE(sm.box_qty_used, sm.qty_moved)
        ELSE 0
      END
    ), 0::bigint) AS qty_scrapped,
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
        WHEN s_from.name = 'Raw Stock'::text AND s_to.name <> 'Raw Stock'::text THEN sm.qty_moved
        WHEN s_to.name = 'Raw Stock'::text AND s_from.name <> 'Raw Stock'::text THEN -sm.qty_moved
        ELSE 0
      END
    ), 0::bigint) AS qty_moved_from_raw,
    COALESCE(SUM(
      CASE
        WHEN s_to.name = 'Scrap / Defect'::text THEN sm.qty_moved
        WHEN s_from.name = 'Scrap / Defect'::text THEN -sm.qty_moved
        ELSE 0
      END
    ), 0::bigint) AS qty_scrapped,
    COUNT(DISTINCT sm.batch_id) FILTER (WHERE s_from.name = 'Raw Stock'::text) AS batches_in_prod
  FROM stage_movements sm
  JOIN inward_batches ib ON ib.id = sm.batch_id
  LEFT JOIN stages s_to ON s_to.id = sm.to_stage_id
  LEFT JOIN stages s_from ON s_from.id = sm.from_stage_id
  GROUP BY ib.item_id
),
dispatches_box_agg AS (
  SELECT
    dispatches.box_item_id AS item_id,
    COALESCE(SUM(dispatches.qty), 0::bigint) AS qty
  FROM dispatches
  WHERE dispatches.box_item_id IS NOT NULL
  GROUP BY dispatches.box_item_id
)
SELECT
  i.id AS item_id,
  i.name AS item_name,
  i.category,
  i.unit,
  COALESCE(r.qty, 0::bigint) + COALESCE(db.qty, 0::bigint) + COALESCE(ac.qty, 0::bigint) + COALESCE(aa.qty, 0::bigint) + COALESCE(ab.qty, 0::bigint) AS total_inwarded,
  COALESCE(r.receipt_count, 0::bigint) + COALESCE(db.batch_count, 0::bigint) + COALESCE(ac.batch_count, 0::bigint) + COALESCE(aa.batch_count, 0::bigint) + COALESCE(ab.batch_count, 0::bigint) AS inward_batch_count,
  CASE
    WHEN lower(i.category) = 'bottle'::text THEN GREATEST(0::bigint, COALESCE(btm.qty_moved_from_raw, 0::bigint))
    ELSE GREATEST(0::bigint, COALESCE(cm.qty_used, 0::bigint) + COALESCE(am.qty_used, 0::bigint) + COALESCE(bm.qty_used, 0::bigint))
  END AS total_used,
  CASE
    WHEN lower(i.category) = 'bottle'::text THEN COALESCE(btm.batches_in_prod, 0::bigint)
    ELSE COALESCE(cm.movement_count, 0::bigint) + COALESCE(am.movement_count, 0::bigint) + COALESCE(bm.movement_count, 0::bigint)
  END AS used_in_batch_count,
  CASE
    WHEN lower(i.category) = 'bottle'::text THEN GREATEST(0::bigint, COALESCE(btm.qty_scrapped, 0::bigint))
    ELSE GREATEST(0::bigint, COALESCE(cm.qty_scrapped, 0::bigint) + COALESCE(am.qty_scrapped, 0::bigint) + COALESCE(bm.qty_scrapped, 0::bigint))
  END AS total_scrapped,
  COALESCE(dbx.qty, 0::bigint) AS total_dispatched,
  CASE
    WHEN lower(i.category) = 'bottle'::text THEN
      GREATEST(
        0::bigint,
        COALESCE(r.qty, 0::bigint) + COALESCE(db.qty, 0::bigint)
          - GREATEST(0::bigint, COALESCE(btm.qty_moved_from_raw, 0::bigint))
      )
    ELSE
      GREATEST(
        0::bigint,
        COALESCE(r.qty, 0::bigint) + COALESCE(db.qty, 0::bigint) + COALESCE(ac.qty, 0::bigint) + COALESCE(aa.qty, 0::bigint) + COALESCE(ab.qty, 0::bigint)
          - GREATEST(0::bigint, COALESCE(cm.qty_used, 0::bigint) + COALESCE(am.qty_used, 0::bigint) + COALESCE(bm.qty_used, 0::bigint))
          - GREATEST(0::bigint, COALESCE(cm.qty_scrapped, 0::bigint) + COALESCE(am.qty_scrapped, 0::bigint) + COALESCE(bm.qty_scrapped, 0::bigint))
      )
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

REVOKE ALL ON public.v_component_stock FROM PUBLIC, anon;
GRANT SELECT ON public.v_component_stock TO authenticated;

NOTIFY pgrst, 'reload schema';
