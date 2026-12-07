-- ============================================================
-- Migration: 20261207000000_remove_box_and_bottle_order_status_steps.sql
-- Description:
--   1. Remove redundant 'box_order_status' (#5) and 'bottle_order_status' (#6)
--      from public.follow_up_stages and public.order_follow_up_steps
--      (Box & Bottle procurement/status are tracked directly on their BOM rows).
--   2. Renumber remaining canonical steps sequentially (1..13) without
--      altering audit metadata (updated_at / updated_by / updated_by_user_id).
-- ============================================================

-- 1. Remove deprecated stages from master catalog
DELETE FROM public.follow_up_stages
WHERE step_key IN ('box_order_status', 'bottle_order_status');

-- 2. Renumber remaining canonical stages (7..15 -> 5..13)
UPDATE public.follow_up_stages
SET sort_order = CASE step_key
  WHEN 'bottle_colour_approval' THEN 5
  WHEN 'bottle_colour_order_status' THEN 6
  WHEN 'bottle_design_status' THEN 7
  WHEN 'bottle_printing_positive' THEN 8
  WHEN 'bottle_printing_status' THEN 9
  WHEN 'cap_status' THEN 10
  WHEN 'card_design_status' THEN 11
  WHEN 'card_order_status' THEN 12
  WHEN 'sticker_order_status' THEN 13
  ELSE sort_order
END
WHERE step_key IN (
  'bottle_colour_approval',
  'bottle_colour_order_status',
  'bottle_design_status',
  'bottle_printing_positive',
  'bottle_printing_status',
  'cap_status',
  'card_design_status',
  'card_order_status',
  'sticker_order_status'
)
AND sort_order IS DISTINCT FROM CASE step_key
  WHEN 'bottle_colour_approval' THEN 5
  WHEN 'bottle_colour_order_status' THEN 6
  WHEN 'bottle_design_status' THEN 7
  WHEN 'bottle_printing_positive' THEN 8
  WHEN 'bottle_printing_status' THEN 9
  WHEN 'cap_status' THEN 10
  WHEN 'card_design_status' THEN 11
  WHEN 'card_order_status' THEN 12
  WHEN 'sticker_order_status' THEN 13
  ELSE sort_order
END;

-- 3. Remove deprecated steps from existing order_follow_up_steps
DELETE FROM public.order_follow_up_steps
WHERE step_key IN ('box_order_status', 'bottle_order_status');

-- 4. Renumber existing order_follow_up_steps (7..15 -> 5..13) preserving audit metadata
ALTER TABLE public.order_follow_up_steps DISABLE TRIGGER trg_update_order_follow_up_step_audit;

UPDATE public.order_follow_up_steps
SET sort_order = CASE step_key
  WHEN 'bottle_colour_approval' THEN 5
  WHEN 'bottle_colour_order_status' THEN 6
  WHEN 'bottle_design_status' THEN 7
  WHEN 'bottle_printing_positive' THEN 8
  WHEN 'bottle_printing_status' THEN 9
  WHEN 'cap_status' THEN 10
  WHEN 'card_design_status' THEN 11
  WHEN 'card_order_status' THEN 12
  WHEN 'sticker_order_status' THEN 13
  ELSE sort_order
END
WHERE step_key IN (
  'bottle_colour_approval',
  'bottle_colour_order_status',
  'bottle_design_status',
  'bottle_printing_positive',
  'bottle_printing_status',
  'cap_status',
  'card_design_status',
  'card_order_status',
  'sticker_order_status'
)
AND sort_order IS DISTINCT FROM CASE step_key
  WHEN 'bottle_colour_approval' THEN 5
  WHEN 'bottle_colour_order_status' THEN 6
  WHEN 'bottle_design_status' THEN 7
  WHEN 'bottle_printing_positive' THEN 8
  WHEN 'bottle_printing_status' THEN 9
  WHEN 'cap_status' THEN 10
  WHEN 'card_design_status' THEN 11
  WHEN 'card_order_status' THEN 12
  WHEN 'sticker_order_status' THEN 13
  ELSE sort_order
END;

ALTER TABLE public.order_follow_up_steps ENABLE TRIGGER trg_update_order_follow_up_step_audit;
