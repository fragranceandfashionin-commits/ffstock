import { describe, it, expect } from 'vitest';
// @ts-expect-error ESM script without .d.ts declaration
import { TABLES, VIEWS, TABLE_DDL } from '../../../scripts/backup.js';

describe('scripts/backup.js schema coverage', () => {
  it('exports all 17 operational tables including finishing_receipts, follow_up and order_batch_details tables', () => {
    const names = (TABLES as Array<{ name: string }>).map((t) => t.name);
    expect(names).toHaveLength(17);
    expect(names).toEqual([
      'stages',
      'suppliers',
      'items',
      'clients',
      'bom_categories',
      'production_orders',
      'order_batch_details',
      'inward_batches',
      'item_stock_receipts',
      'material_allocations',
      'stage_movements',
      'finishing_receipts',
      'dispatches',
      'batch_allocations',
      'follow_up_stages',
      'order_follow_up_steps',
      'user_profiles',
    ]);
  });

  it('exports all 6 ledger and order stock views', () => {
    const names = (VIEWS as Array<{ name: string }>).map((v) => v.name);
    expect(names).toEqual([
      'v_stage_stock',
      'v_batch_stock',
      'v_location_stock',
      'v_component_stock',
      'v_order_reserved_stock',
      'v_finishing_lot_status',
    ]);
  });

  it('includes follow_up_stages, order_follow_up_steps, order_batch_details, finishing_receipts, order_date, updated_at, and v_finishing_lot_status in TABLE_DDL', () => {
    expect(TABLE_DDL).toContain('CREATE TABLE IF NOT EXISTS follow_up_stages');
    expect(TABLE_DDL).toContain('CREATE TABLE IF NOT EXISTS order_follow_up_steps');
    expect(TABLE_DDL).toContain('CREATE TABLE IF NOT EXISTS order_batch_details');
    expect(TABLE_DDL).toContain('CREATE TABLE IF NOT EXISTS finishing_receipts');
    expect(TABLE_DDL).toContain('order_id uuid REFERENCES production_orders(id) ON DELETE SET NULL');
    expect(TABLE_DDL).toContain('allocation_id uuid REFERENCES material_allocations(id) ON DELETE SET NULL');
    expect(TABLE_DDL).toContain("movement_source text NOT NULL DEFAULT 'manual'");
    expect(TABLE_DDL).toContain('order_date date NOT NULL DEFAULT CURRENT_DATE');
    expect(TABLE_DDL).toContain("printing_details jsonb NOT NULL DEFAULT '[]'::jsonb");
    expect(TABLE_DDL).toContain('updated_at timestamptz NOT NULL DEFAULT now()');
    expect(TABLE_DDL).toContain('qty_received integer CHECK (qty_received IS NULL OR qty_received > 0)');
    expect(TABLE_DDL).toContain('CREATE OR REPLACE VIEW v_component_stock');
    expect(TABLE_DDL).toContain('CREATE OR REPLACE VIEW v_order_reserved_stock');
    expect(TABLE_DDL).toContain('CREATE OR REPLACE VIEW v_finishing_lot_status');
    expect(TABLE_DDL).toContain('WITH (security_invoker = true)');
    expect(TABLE_DDL).toContain("FILTER (WHERE ae.vendor_id IS NOT NULL)");
    const finishingEntry = (TABLES as Array<{ name: string; sortKey: string }>).find(
      (t) => t.name === 'finishing_receipts'
    );
    expect(finishingEntry?.sortKey).toBe('id');
  });
});
