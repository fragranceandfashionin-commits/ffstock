import { sortBatchesByFIFO } from '@/lib/fifo';
import type { BatchWithRelations, Item } from '@/lib/supabase';
import type { ItemGroup } from './types';

function summarizeGroupBatches(
  itemId: string,
  item: Item,
  batches: BatchWithRelations[]
): ItemGroup {
  const supplierNames = new Set<string>();
  const locations = new Set<string>();
  let totalIntake = 0;

  for (const batch of batches) {
    if (batch.supplier?.name) supplierNames.add(batch.supplier.name);
    if (batch.location) locations.add(batch.location);
    totalIntake += batch.qty_received || 0;
  }

  return {
    item_id: itemId,
    item,
    batches,
    supplierNames: Array.from(supplierNames),
    locations: Array.from(locations),
    totalIntake,
  };
}

/**
 * Groups batches by item_id, sorts each group's batches in FIFO order, and
 * derives supplierNames, locations, and totalIntake from those exact batches.
 */
export function buildItemGroups(batches: BatchWithRelations[]): ItemGroup[] {
  if (batches.length === 0) return [];

  const groupMap = new Map<string, { item: Item; batches: BatchWithRelations[] }>();
  for (const batch of batches) {
    if (!batch.item) continue;
    const existing = groupMap.get(batch.item_id);
    if (existing) {
      existing.batches.push(batch);
    } else {
      groupMap.set(batch.item_id, { item: batch.item, batches: [batch] });
    }
  }

  const groups: ItemGroup[] = [];
  for (const [itemId, { item, batches: groupBatches }] of groupMap.entries()) {
    groups.push(summarizeGroupBatches(itemId, item, sortBatchesByFIFO(groupBatches)));
  }
  return groups;
}

/**
 * Filters item groups to a single production order and recomputes derived
 * totals, locations, and supplierNames from the retained batches so summary
 * metrics never drift out of sync with the displayed batch cards.
 */
export function filterItemGroupsByOrder(
  itemGroups: ItemGroup[],
  orderId: string | null
): ItemGroup[] {
  if (!orderId) return itemGroups;

  const filtered: ItemGroup[] = [];
  for (const grp of itemGroups) {
    const orderBatches = grp.batches.filter((batch) => batch.order_id === orderId);
    if (orderBatches.length === 0) continue;
    filtered.push(summarizeGroupBatches(grp.item_id, grp.item, orderBatches));
  }
  return filtered;
}
