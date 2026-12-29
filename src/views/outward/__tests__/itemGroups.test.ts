import { describe, it, expect } from 'vitest';
import { buildItemGroups, filterItemGroupsByOrder } from '../itemGroups';
import type { BatchWithRelations, Item, Supplier } from '@/lib/types/database';

function makeItem(overrides: Partial<Item> = {}): Item {
  return {
    id: 'item-1',
    name: '100 ML AG-24 (VICTOR) BOTTLE PLAIN',
    category: 'Bottle',
    unit: 'pcs',
    description: null,
    color: null,
    created_at: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

function makeSupplier(overrides: Partial<Supplier> = {}): Supplier {
  return {
    id: 'sup-1',
    name: 'Supplier A',
    contact: null,
    created_at: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

function makeBatch(overrides: Partial<BatchWithRelations> = {}): BatchWithRelations {
  const item = overrides.item === undefined ? makeItem() : overrides.item;
  const supplier = overrides.supplier === undefined ? makeSupplier() : overrides.supplier;
  return {
    id: 'bat-1',
    batch_no: 'BAT-2026-004',
    brand_name: null,
    supplier_id: supplier?.id ?? 'sup-1',
    item_id: item?.id ?? 'item-1',
    order_id: null,
    received_on: '2026-12-28',
    qty_received: 500,
    location: 'mock room',
    image_url: null,
    color: null,
    cap_item_id: null,
    atomizer_item_id: null,
    box_item_id: null,
    created_at: '2026-12-28T10:00:00Z',
    item,
    supplier,
    ...overrides,
  };
}

describe('outward/itemGroups', () => {
  it('groups batches by item, sorts FIFO, deduplicates metadata, and sums totalIntake', () => {
    const itemA = makeItem({ id: 'item-a', name: 'Bottle A' });
    const itemB = makeItem({ id: 'item-b', name: 'Bottle B' });
    const supA = makeSupplier({ id: 'sup-a', name: 'Alpha' });
    const supB = makeSupplier({ id: 'sup-b', name: 'Beta' });

    const groups = buildItemGroups([
      makeBatch({
        id: 'bat-new',
        batch_no: 'BAT-NEW',
        item_id: 'item-a',
        item: itemA,
        supplier_id: 'sup-b',
        supplier: supB,
        received_on: '2026-12-29',
        qty_received: 200,
        location: 'Room 2',
      }),
      makeBatch({
        id: 'bat-old',
        batch_no: 'BAT-OLD',
        item_id: 'item-a',
        item: itemA,
        supplier_id: 'sup-a',
        supplier: supA,
        received_on: '2026-12-20',
        qty_received: 500,
        location: 'mock room',
      }),
      makeBatch({
        id: 'bat-b',
        batch_no: 'BAT-B',
        item_id: 'item-b',
        item: itemB,
        supplier_id: 'sup-a',
        supplier: supA,
        received_on: '2026-12-21',
        qty_received: 300,
        location: 'Bay 1',
      }),
      // Missing item relation should be skipped safely
      makeBatch({ id: 'bat-orphan', item_id: 'item-missing', item: null }),
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0].item_id).toBe('item-a');
    expect(groups[0].batches.map((b) => b.id)).toEqual(['bat-old', 'bat-new']);
    expect(groups[0].totalIntake).toBe(700);
    expect(groups[0].supplierNames).toEqual(['Alpha', 'Beta']);
    expect(groups[0].locations).toEqual(['mock room', 'Room 2']);
    expect(groups[1].item_id).toBe('item-b');
    expect(groups[1].totalIntake).toBe(300);
  });

  it('recomputes totalIntake, locations, and supplierNames when filtering by orderId', () => {
    const itemA = makeItem({ id: 'item-a' });
    const itemOther = makeItem({ id: 'item-other', name: 'Other Bottle' });
    const supOrder = makeSupplier({ id: 'sup-order', name: 'Order Supplier' });
    const supOther = makeSupplier({ id: 'sup-other', name: 'Other Supplier' });

    const groups = buildItemGroups([
      makeBatch({
        id: 'bat-order',
        batch_no: 'BAT-2026-004',
        item_id: 'item-a',
        item: itemA,
        order_id: 'ord-037',
        qty_received: 500,
        location: 'mock room',
        supplier: supOrder,
        received_on: '2026-12-28',
      }),
      makeBatch({
        id: 'bat-other-order',
        batch_no: 'BAT-2026-005',
        item_id: 'item-a',
        item: itemA,
        order_id: 'ord-999',
        qty_received: 200,
        location: 'Bay 9',
        supplier: supOther,
        received_on: '2026-12-27',
      }),
      makeBatch({
        id: 'bat-unrelated-item',
        item_id: 'item-other',
        item: itemOther,
        order_id: 'ord-999',
        qty_received: 100,
        location: 'Bay Z',
        supplier: supOther,
      }),
    ]);

    // Unfiltered returns exact reference with 700 totalIntake
    expect(filterItemGroupsByOrder(groups, null)).toBe(groups);
    expect(groups[0].totalIntake).toBe(700);

    // Filtered to ord-037 drops unrelated item and recomputes 700 -> 500
    const filtered = filterItemGroupsByOrder(groups, 'ord-037');
    expect(filtered).toHaveLength(1);
    expect(filtered[0].batches.map((b) => b.batch_no)).toEqual(['BAT-2026-004']);
    expect(filtered[0].totalIntake).toBe(500);
    expect(filtered[0].locations).toEqual(['mock room']);
    expect(filtered[0].supplierNames).toEqual(['Order Supplier']);

    // Non-matching order returns empty array
    expect(filterItemGroupsByOrder(groups, 'ord-missing')).toEqual([]);
  });
});
