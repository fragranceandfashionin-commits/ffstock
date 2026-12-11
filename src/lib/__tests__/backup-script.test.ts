import { describe, it, expect } from 'vitest';
// @ts-expect-error ESM script without .d.ts declaration
import { TABLES, VIEWS, TABLE_DDL } from '../../../scripts/backup.js';

describe('scripts/backup.js schema coverage', () => {
  it('exports all 16 operational tables including follow_up and order_batch_details tables', () => {
    const names = (TABLES as Array<{ name: string }>).map((t) => t.name);
    expect(names).toHaveLength(16);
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
      'dispatches',
      'batch_allocations',
      'follow_up_stages',
      'order_follow_up_steps',
      'user_profiles',
    ]);
  });

  it('exports all 5 ledger and order stock views', () => {
    const names = (VIEWS as Array<{ name: string }>).map((v) => v.name);
    expect(names).toEqual([
      'v_stage_stock',
      'v_batch_stock',
      'v_location_stock',
      'v_component_stock',
      'v_order_reserved_stock',
    ]);
  });

  it('includes follow_up_stages, order_follow_up_steps, order_batch_details, order_date, updated_at, and v_order_reserved_stock in TABLE_DDL', () => {
    expect(TABLE_DDL).toContain('CREATE TABLE IF NOT EXISTS follow_up_stages');
    expect(TABLE_DDL).toContain('CREATE TABLE IF NOT EXISTS order_follow_up_steps');
    expect(TABLE_DDL).toContain('CREATE TABLE IF NOT EXISTS order_batch_details');
    expect(TABLE_DDL).toContain('order_date date NOT NULL DEFAULT CURRENT_DATE');
    expect(TABLE_DDL).toContain("printing_details jsonb NOT NULL DEFAULT '[]'::jsonb");
    expect(TABLE_DDL).toContain('updated_at timestamptz NOT NULL DEFAULT now()');
    expect(TABLE_DDL).toContain('qty_received integer CHECK (qty_received IS NULL OR qty_received > 0)');
    expect(TABLE_DDL).toContain('CREATE OR REPLACE VIEW v_component_stock');
    expect(TABLE_DDL).toContain('CREATE OR REPLACE VIEW v_order_reserved_stock');
  });
});
