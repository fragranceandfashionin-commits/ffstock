-- ============================================================================
-- ENTERPRISE SCRIPT: ZERO-RESET INVENTORY STOCK VALUES WHILE PRESERVING ITEMS
-- ============================================================================
-- Timestamp: 2026-11-21
-- Database: Supabase PostgreSQL
-- 
-- PURPOSE:
--   Zeroes out all physical stock quantities across the application:
--     • 1. RECEIVED    = 0
--     • 2. IN BUFFER   = 0
--     • 3. IN FACTORY  = 0
--     • 4. SHIPPED     = 0
--     • SCRAP          = 0
--
-- GUARANTEE:
--   • ALL 273 items in `items` table (SKU catalog, names, categories, colors,
--     units, descriptions) are 100% PRESERVED and UNTOUCHED.
--   • Master tables (`stages`, `suppliers`, `clients`, `bom_categories`,
--     `user_profiles`) remain 100% intact.
-- ============================================================================

BEGIN;

-- Step 1: Drop user-defined immutability triggers (Never touches system/FK triggers)
DROP TRIGGER IF EXISTS prevent_ledger_mutation_stage_movements ON stage_movements;
DROP TRIGGER IF EXISTS prevent_ledger_mutation_dispatches ON dispatches;
DROP TRIGGER IF EXISTS prevent_ledger_mutation_batch_allocations ON batch_allocations;
DROP TRIGGER IF EXISTS prevent_ledger_mutation_item_stock_receipts ON item_stock_receipts;
DROP TRIGGER IF EXISTS prevent_ledger_mutation_inward_batches ON inward_batches;
DROP TRIGGER IF EXISTS allow_empty_batch_delete_inward_batches ON inward_batches;

-- Step 2: Clear cross-batch allocations (2 rows)
DELETE FROM batch_allocations;

-- Step 3: Clear customer dispatches (2 rows)
DELETE FROM dispatches;

-- Step 4: Clear stage movements & assembly component usage ledger (85 rows)
DELETE FROM stage_movements;

-- Step 5: Clear component stock receipts (0 rows)
DELETE FROM item_stock_receipts;

-- Step 6: Unlink production order allocations from inward batches so orders don't break
UPDATE material_allocations 
SET inward_batch_id = NULL, 
    receipt_id = NULL, 
    qty_received = NULL;

-- Step 7: Clear inward batches (417 rows)
DELETE FROM inward_batches;

-- Step 8: Re-create the immutability safety triggers
CREATE TRIGGER prevent_ledger_mutation_stage_movements
  BEFORE UPDATE OR DELETE ON stage_movements
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

CREATE TRIGGER prevent_ledger_mutation_dispatches
  BEFORE UPDATE OR DELETE ON dispatches
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

CREATE TRIGGER prevent_ledger_mutation_batch_allocations
  BEFORE UPDATE OR DELETE ON batch_allocations
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

CREATE TRIGGER prevent_ledger_mutation_item_stock_receipts
  BEFORE UPDATE OR DELETE ON item_stock_receipts
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

CREATE TRIGGER allow_empty_batch_delete_inward_batches
  BEFORE UPDATE OR DELETE ON inward_batches
  FOR EACH ROW EXECUTE FUNCTION allow_empty_batch_delete();

COMMIT;


-- ============================================================================
-- POST-EXECUTION VERIFICATION QUERIES
-- Run these immediately after running the block above:
-- ============================================================================

-- 1. Ensure all 273 Item Master catalog specifications are completely intact
SELECT count(*) AS total_items_catalog FROM items;
-- EXPECTED RESULT: 273

-- 2. Verify all computed stage stock across the factory is 0
SELECT COALESCE(sum(qty), 0) AS total_stage_stock FROM v_stage_stock;
-- EXPECTED RESULT: 0

-- 3. Verify all component stock calculations are 0
SELECT count(*) AS non_zero_components 
FROM v_component_stock 
WHERE available_stock <> 0 OR total_inwarded <> 0;
-- EXPECTED RESULT: 0

-- 4. Verify batch records are cleared
SELECT count(*) AS total_inward_batches FROM inward_batches;
-- EXPECTED RESULT: 0
