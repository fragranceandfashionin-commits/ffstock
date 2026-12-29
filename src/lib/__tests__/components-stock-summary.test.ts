import { describe, expect, it } from 'vitest';
import type { Item, ItemStockReceipt, Stage } from '../types/database';
import {
  computeComponentStockSummary,
  normalizeComponentEntities,
} from '../queries/components';

const stages: Stage[] = [
  { id: 's1', name: 'Raw Stock', sequence_no: 1 },
  { id: 's2', name: 'Coating', sequence_no: 2 },
  { id: 's4', name: 'Filling', sequence_no: 4 },
  { id: 's5', name: 'Packaging', sequence_no: 5 },
  { id: 's6', name: 'Ready', sequence_no: 6 },
  { id: 's9', name: 'Scrap / Defect', sequence_no: 9 },
] as Stage[];

const items: Item[] = [
  { id: 'bot-1', name: 'Royal 100ml', category: 'Bottle', unit: 'pcs', color: null, description: null, created_at: '2026-01-01' },
  { id: 'cap-1', name: 'Gold Cap', category: 'Cap', unit: 'pcs', color: null, description: null, created_at: '2026-01-01' },
  { id: 'cap-dup', name: 'Gold Cap', category: 'Cap', unit: 'pcs', color: null, description: null, created_at: '2026-01-02' },
  { id: 'atm-1', name: 'Fine Mist', category: 'Atomizer', unit: 'pcs', color: null, description: null, created_at: '2026-01-01' },
  { id: 'box-1', name: 'Rigid Box', category: 'Packaging', unit: 'pcs', color: null, description: null, created_at: '2026-01-01' },
  { id: 'lbl-1', name: 'Side Label', category: 'Label', unit: 'pcs', color: null, description: null, created_at: '2026-01-01' },
];

describe('computeComponentStockSummary (indexed O(I+B+M+D))', () => {
  const batches = [
    {
      id: 'b1',
      item_id: 'bot-1',
      batch_no: 'BAT-1',
      qty_received: 100,
      received_on: '2026-12-01',
      cap_item_id: 'cap-1',
      cap_qty: 80,
      atomizer_item_id: 'atm-1',
      atomizer_qty: 100,
      box_item_id: 'box-1',
      box_qty: 90,
    },
    {
      id: 'b2',
      item_id: 'bot-1',
      batch_no: 'BAT-2',
      qty_received: 50,
      received_on: '2026-12-10',
    },
  ];

  const allocations = [
    { source_batch_id: 'b1', destination_batch_id: 'b2', qty: 10, allocated_on: '2026-12-05' },
  ];

  const receipts: ItemStockReceipt[] = [
    { id: 'r1', item_id: 'bot-1', qty: 20, received_on: '2026-12-02' } as ItemStockReceipt,
    { id: 'r2', item_id: 'cap-1', qty: 30, received_on: '2026-12-03' } as ItemStockReceipt,
  ];

  const movements = [
    {
      id: 'm1',
      batch_id: 'b1',
      from_stage_id: 's1',
      to_stage_id: 's4',
      qty_moved: 60,
      moved_on: '2026-12-04',
    },
    {
      id: 'm2',
      batch_id: 'b1',
      from_stage_id: 's4',
      to_stage_id: 's5',
      qty_moved: 40,
      moved_on: '2026-12-06',
      cap_item_id: 'cap-1',
      cap_qty_used: 40,
      atomizer_item_id: 'atm-1',
      atomizer_qty_used: 0, // 0 treated as unset -> falls back to qty_moved (40)
    },
    {
      id: 'm3',
      batch_id: 'b1',
      from_stage_id: 's5',
      to_stage_id: 's6',
      qty_moved: 30,
      moved_on: '2026-12-07',
      box_item_id: 'box-1',
      box_qty_used: 30,
    },
    {
      id: 'm4',
      batch_id: 'b1',
      from_stage_id: 's4',
      to_stage_id: 's9',
      qty_moved: 5,
      moved_on: '2026-12-08',
      cap_name: 'Legacy Floor Cap',
    },
  ];

  const dispatches = [
    {
      id: 'd1',
      batch_id: 'b1',
      qty: 20,
      customer_name: 'Client A',
      invoice_no: 'INV-1',
      dispatched_on: '2026-12-09',
      cap_name: 'Legacy Floor Cap',
      box_item_id: 'box-1',
    },
  ];

  const normalized = normalizeComponentEntities({
    items,
    stages,
    batches,
    movements,
    dispatches,
    receipts,
    allocations,
  });

  it('reconciles bottle stock, allocations, WIP, scrap, attached caps, and asOfDate cutoffs', () => {
    const full = computeComponentStockSummary(null, normalized);
    const byId = new Map(full.map((s) => [s.item.id, s]));

    const bottle = byId.get('bot-1')!;
    // b1: 100 - 10 = 90; b2: 50 + 10 = 60; receipt: 20 => 170 inwarded
    expect(bottle.totalInwarded).toBe(170);
    expect(bottle.unallocatedWarehouseStock).toBe(20);
    // b1 moved 60 from Raw Stock => rawRemaining 30; b2 rawRemaining 60 => 90 + 20 = 110
    expect(bottle.availableStock).toBe(110);
    expect(bottle.totalUsedInBatches).toBe(60);
    expect(bottle.totalScrapped).toBe(5);
    // b1 wip = 90 - 30 - 20 - 5 = 35
    expect(bottle.totalInFactoryAssembled).toBe(35);
    expect(bottle.totalDispatchedInOrders).toBe(20);

    const cap = byId.get('cap-1')!;
    expect(cap.totalInwarded).toBe(110); // 80 attached + 30 receipt
    expect(cap.totalUsedInBatches).toBe(40);
    expect(cap.availableStock).toBe(70);

    // Duplicate-named cap shares attached batch name-match in batch usage but ID-only movement match in orderUsageList
    const capDup = byId.get('cap-dup')!;
    expect(capDup.totalUsedInBatches).toBe(40);

    // Synthetic floor component discovered once (not duplicated between movements & dispatches)
    const synths = full.filter((s) => s.item.id.startsWith('discovered-cap-legacy-floor-cap'));
    expect(synths).toHaveLength(1);
    expect(synths[0].totalScrapped).toBe(5);
    expect(synths[0].totalDispatchedInOrders).toBe(20);

    // Atomizer qty_used=0 falls back to qty_moved=40
    expect(byId.get('atm-1')!.totalUsedInBatches).toBe(40);

    // Box usage matches filling/packaging milestone
    expect(byId.get('box-1')!.totalUsedInBatches).toBe(30);
    expect(byId.get('box-1')!.totalDispatchedInOrders).toBe(20);

    // Historical asOfDate excludes b2, allocation, and later movements/dispatches
    const asOf = computeComponentStockSummary('2026-12-03', normalized);
    const bottleAsOf = asOf.find((s) => s.item.id === 'bot-1')!;
    expect(bottleAsOf.totalInwarded).toBe(120); // b1(100) + r1(20)
    expect(bottleAsOf.totalUsedInBatches).toBe(0);
    expect(bottleAsOf.totalDispatchedInOrders).toBe(0);
  });
});
