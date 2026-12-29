import { supabase } from '../supabase';
import { fetchWithCache, CACHE_TTL } from '../cache';
import type { LocationStock } from '../types';
import type {
  Item,
  Stage,
  InwardBatch,
  Dispatch,
  ComponentStockSummary,
  ItemStockReceipt,
} from '../types/database';
import { fetchPagedRows, viewQuery } from './core';
import { fetchItems, fetchItemStockReceipts } from './items';
import { fetchStages } from './stages';
import { fetchBatches } from './batches';
import { fetchMovements } from './movements';
import { fetchDispatches } from './dispatches';
import { fetchBatchAllocations } from './allocations';

/**
 * How many units are currently sitting in each storage location.
 * A batch's location is recorded on the inward entry; its in-factory quantity
 * is what was received minus what has already been dispatched.
 */
export async function fetchLocationStock(): Promise<LocationStock[]> {
  return fetchWithCache('location_stock', async () => {
    const fromView = await viewQuery<LocationStock>(() =>
      supabase.from('v_location_stock').select('location, qty'),
    );
    if (fromView) return fromView.sort((a, b) => b.qty - a.qty);

    // Fallback: computed locally (used until the migration is applied).
    const [batches, dispatches] = await Promise.all([
      fetchPagedRows<Pick<InwardBatch, 'id' | 'location' | 'qty_received'>>('inward_batches', {
        select: 'id, location, qty_received',
        order: { column: 'id', ascending: true },
      }),
      fetchPagedRows<Pick<Dispatch, 'batch_id' | 'qty'>>('dispatches', {
        select: 'batch_id, qty',
        order: { column: 'id', ascending: true },
      }),
    ]);

    const dispatchedByBatch = new Map<string, number>();
    for (const d of dispatches) {
      dispatchedByBatch.set(d.batch_id, (dispatchedByBatch.get(d.batch_id) ?? 0) + d.qty);
    }

    const byLocation = new Map<string, number>();
    for (const b of batches) {
      const inFactory = b.qty_received - (dispatchedByBatch.get(b.id) ?? 0);
      if (inFactory <= 0) continue;
      byLocation.set(b.location, (byLocation.get(b.location) ?? 0) + inFactory);
    }
    return [...byLocation.entries()]
      .map(([location, qty]) => ({ location, qty }))
      .sort((a, b) => b.qty - a.qty);
  }, CACHE_TTL.SHORT);
}

export type ComponentStockViewRow = {
  item_id: string;
  item_name: string;
  category: string;
  unit: string;
  total_inwarded: number;
  inward_batch_count: number;
  total_used: number;
  used_in_batch_count: number;
  total_scrapped: number;
  total_dispatched: number;
  available_stock: number;
};

/**
 * Runs a query against the server-side component stock view v_component_stock.
 * Returns null when the view does not exist yet so callers can fall back to local computation.
 */
export async function fetchComponentStockFromView(): Promise<ComponentStockViewRow[] | null> {
  return viewQuery<ComponentStockViewRow>(() =>
    supabase.from('v_component_stock').select('*')
  );
}

/**
 * Calculates complete Bill of Materials (BOM) inventory for all components
 * (Caps, Atomizers, Boxes / Packaging, Labels, Raw Materials, etc.).
 *
 * Reconciles:
 * 1. Total Inwarded (from inward_batches where item_id = item.id)
 * 2. Total Used in Batches (from stage_movements where this component was assembled)
 * 3. Total Dispatched in Customer Orders (dispatches linked to batches using this component)
 * 4. Total Scrapped (defects)
 * 5. Available In-Stock Balance
 * 6. Granular orderUsageList and batchUsageList for 100% auditability
 */
export type PreloadedComponentEntities = {
  items?: Item[];
  stages?: Stage[];
  batches?: unknown[];
  movements?: unknown[];
  dispatches?: unknown[];
  receipts?: ItemStockReceipt[];
  allocations?: unknown[];
};

export type NormalizedBatchForStock = {
  id: string;
  item_id: string;
  batch_no: string;
  qty_received: number;
  received_on: string;
  cap_item_id?: string | null;
  atomizer_item_id?: string | null;
  box_item_id?: string | null;
  cap_qty?: number | null;
  atomizer_qty?: number | null;
  box_qty?: number | null;
};

export type NormalizedMovementForStock = {
  id: string;
  batch_id: string;
  qty_moved: number;
  moved_on: string;
  variant_name: string | null;
  cap_name: string | null;
  atomizer_name: string | null;
  box_name: string | null;
  cap_item_id: string | null;
  atomizer_item_id: string | null;
  box_item_id: string | null;
  cap_qty_used: number;
  atomizer_qty_used: number;
  box_qty_used: number;
  from_stage: Stage | null;
  to_stage: Stage | null;
  remarks: string | null;
};

export type NormalizedDispatchForStock = {
  id: string;
  batch_id: string;
  qty: number;
  customer_name: string;
  invoice_no: string;
  dispatched_on: string;
  variant_name: string | null;
  cap_name: string | null;
  atomizer_name: string | null;
  box_name: string | null;
  box_item_id: string | null;
  color: string | null;
};

export type NormalizedAllocationForStock = {
  source_batch_id: string;
  destination_batch_id: string;
  qty: number;
  allocated_on: string;
};

export type NormalizedComponentEntities = {
  items: Item[];
  stages: Stage[];
  batches: NormalizedBatchForStock[];
  movements: NormalizedMovementForStock[];
  dispatches: NormalizedDispatchForStock[];
  receipts: ItemStockReceipt[];
  allocations: NormalizedAllocationForStock[];
};

export function normalizeComponentEntities(entities: {
  items: Item[];
  stages: Stage[];
  batches: unknown[];
  movements: unknown[];
  dispatches: unknown[];
  receipts: ItemStockReceipt[];
  allocations: unknown[];
}): NormalizedComponentEntities {
  const stageMap = new Map(entities.stages.map((s) => [s.id, s]));

  const movements: NormalizedMovementForStock[] = (
    entities.movements as unknown as Record<string, unknown>[]
  ).map((m) => ({
    id: (m.id as string) || '',
    batch_id: (m.batch_id as string) || '',
    qty_moved: Number(m.qty_moved || 0),
    moved_on: (m.moved_on as string) || '',
    variant_name: (m.variant_name as string) || null,
    cap_name: (m.cap_name as string) || null,
    atomizer_name: (m.atomizer_name as string) || null,
    box_name: (m.box_name as string) || null,
    cap_item_id: (m.cap_item_id as string) || null,
    atomizer_item_id: (m.atomizer_item_id as string) || null,
    box_item_id: (m.box_item_id as string) || null,
    cap_qty_used: Number(m.cap_qty_used || 0),
    atomizer_qty_used: Number(m.atomizer_qty_used || 0),
    box_qty_used: Number(m.box_qty_used || 0),
    from_stage:
      (m.from_stage as Stage) ??
      (m.from_stage_id ? stageMap.get(m.from_stage_id as string) ?? null : null),
    to_stage:
      (m.to_stage as Stage) ??
      (m.to_stage_id ? stageMap.get(m.to_stage_id as string) ?? null : null),
    remarks: (m.remarks as string) || null,
  }));

  const dispatches: NormalizedDispatchForStock[] = (
    entities.dispatches as unknown as Record<string, unknown>[]
  ).map((d) => ({
    id: (d.id as string) || '',
    batch_id: (d.batch_id as string) || '',
    qty: Number(d.qty || 0),
    customer_name: (d.customer_name as string) || '',
    invoice_no: (d.invoice_no as string) || '',
    dispatched_on: (d.dispatched_on as string) || '',
    variant_name: (d.variant_name as string) || null,
    cap_name: (d.cap_name as string) || null,
    atomizer_name: (d.atomizer_name as string) || null,
    box_name: (d.box_name as string) || null,
    box_item_id: (d.box_item_id as string) || null,
    color: (d.color as string) || null,
  }));

  return {
    items: entities.items,
    stages: entities.stages,
    batches: entities.batches as unknown as NormalizedBatchForStock[],
    movements,
    dispatches,
    receipts: entities.receipts || [],
    allocations: entities.allocations as unknown as NormalizedAllocationForStock[],
  };
}

function addToSetMap<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  let set = map.get(key);
  if (!set) {
    set = new Set<V>();
    map.set(key, set);
  }
  set.add(value);
}

function addToListMap<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function addAllFromSet(target: Set<string>, source: Set<string> | undefined): void {
  if (!source) return;
  for (const val of source) target.add(val);
}

function addAllNumsFromSet(target: Set<number>, source: Set<number> | undefined): void {
  if (!source) return;
  for (const val of source) target.add(val);
}

/**
 * Pure synchronous O(I + B + M + D) BOM component stock derivation.
 * Safe to invoke inside React useMemo when only asOfDate changes.
 */
export function computeComponentStockSummary(
  asOfDate: string | null | undefined,
  normalized: NormalizedComponentEntities
): ComponentStockSummary[] {
  const { items, batches: allBatches, receipts: allReceipts, allocations: allAllocations } = normalized;

  const rawAllocations = asOfDate
    ? allAllocations.filter((a) => a.allocated_on <= asOfDate)
    : allAllocations;

  const allocOutByBatch = new Map<string, number>();
  const allocInByBatch = new Map<string, number>();
  for (const a of rawAllocations) {
    allocOutByBatch.set(a.source_batch_id, (allocOutByBatch.get(a.source_batch_id) ?? 0) + (Number(a.qty) || 0));
    allocInByBatch.set(a.destination_batch_id, (allocInByBatch.get(a.destination_batch_id) ?? 0) + (Number(a.qty) || 0));
  }

  const rawBatches = asOfDate ? allBatches.filter((b) => b.received_on <= asOfDate) : allBatches;
  const receipts = asOfDate ? allReceipts.filter((r) => r.received_on <= asOfDate) : allReceipts;

  const receiptsByItem = new Map<string, number>();
  const receiptCountByItem = new Map<string, number>();
  for (const r of receipts) {
    receiptsByItem.set(r.item_id, (receiptsByItem.get(r.item_id) ?? 0) + (Number(r.qty) || 0));
    receiptCountByItem.set(r.item_id, (receiptCountByItem.get(r.item_id) ?? 0) + 1);
  }

  const rawMovements = asOfDate
    ? normalized.movements.filter((m) => m.moved_on <= asOfDate)
    : normalized.movements;
  const rawDispatches = asOfDate
    ? normalized.dispatches.filter((d) => d.dispatched_on <= asOfDate)
    : normalized.dispatches;

  const itemMap = new Map<string, Item>();
  const itemNameNormMap = new Map<string, string>();
  const itemsByNormalizedName = new Map<string, Item[]>();
  const batchMap = new Map<string, NormalizedBatchForStock>();

  for (const itm of items) {
    itemMap.set(itm.id, itm);
    const norm = (itm.name || '').trim().toLowerCase();
    itemNameNormMap.set(itm.id, norm);
    addToListMap(itemsByNormalizedName, norm, itm);
  }
  for (const b of rawBatches) {
    batchMap.set(b.id, b);
  }

  // Pre-calculate movements & dispatches per batch
  const movementsByBatch = new Map<string, NormalizedMovementForStock[]>();
  for (const m of rawMovements) {
    addToListMap(movementsByBatch, m.batch_id, m);
  }
  const dispatchesByBatch = new Map<string, NormalizedDispatchForStock[]>();
  for (const d of rawDispatches) {
    addToListMap(dispatchesByBatch, d.batch_id, d);
  }

  // Build unified component registry: all DB items + any named floor components
  const unifiedItemMap = new Map<string, Item>(itemMap);

  const findItemByNameAndCategory = (name: string, category: string): Item | null => {
    const clean = name.trim().toLowerCase();
    const cleanCat = category.trim().toLowerCase();
    const bucket = itemsByNormalizedName.get(clean);
    if (!bucket) return null;
    for (const itm of bucket) {
      const itmCat = (itm.category || '').trim().toLowerCase();
      if (itmCat === cleanCat || itmCat.includes(cleanCat) || cleanCat.includes(itmCat)) {
        return itm;
      }
    }
    return null;
  };

  const registerSyntheticItem = (
    prefix: 'cap' | 'atomizer' | 'box',
    category: 'Cap' | 'Atomizer' | 'Packaging',
    rawName: string,
    description: string
  ) => {
    const cleanName = rawName.trim();
    if (!cleanName || findItemByNameAndCategory(cleanName, category)) return;
    const synthId = `discovered-${prefix}-${cleanName.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
    if (unifiedItemMap.has(synthId)) return;
    const synth: Item = {
      id: synthId,
      name: cleanName,
      category,
      unit: 'pcs',
      color: null,
      description,
      created_at: new Date().toISOString(),
    };
    unifiedItemMap.set(synthId, synth);
    addToListMap(itemsByNormalizedName, cleanName.toLowerCase(), synth);
  };

  for (const m of rawMovements) {
    if (m.cap_name && !m.cap_item_id) {
      registerSyntheticItem('cap', 'Cap', m.cap_name, 'Factory floor component');
    }
    if (m.atomizer_name && !m.atomizer_item_id) {
      registerSyntheticItem('atomizer', 'Atomizer', m.atomizer_name, 'Factory floor component');
    }
    if (m.box_name && !m.box_item_id) {
      registerSyntheticItem('box', 'Packaging', m.box_name, 'Factory floor packaging');
    }
  }

  for (const d of rawDispatches) {
    if (d.cap_name) {
      registerSyntheticItem('cap', 'Cap', d.cap_name, 'Customer order component');
    }
    if (d.atomizer_name) {
      registerSyntheticItem('atomizer', 'Atomizer', d.atomizer_name, 'Customer order component');
    }
    if (d.box_name && !d.box_item_id) {
      registerSyntheticItem('box', 'Packaging', d.box_name, 'Customer order packaging');
    }
  }

  // Pre-index batches by direct & attached component IDs/names for O(I + B + M) lookups
  const batchesByItemId = new Map<string, NormalizedBatchForStock[]>();
  const batchesByItemName = new Map<string, NormalizedBatchForStock[]>();
  const batchesByCapId = new Map<string, NormalizedBatchForStock[]>();
  const batchesByCapName = new Map<string, NormalizedBatchForStock[]>();
  const batchesByAtomizerId = new Map<string, NormalizedBatchForStock[]>();
  const batchesByAtomizerName = new Map<string, NormalizedBatchForStock[]>();
  const batchesByBoxId = new Map<string, NormalizedBatchForStock[]>();
  const batchesByBoxName = new Map<string, NormalizedBatchForStock[]>();

  // Pre-index candidate batchIds present in movementsByBatch (including batches filtered out of rawBatches by asOfDate)
  const directMoveBatchIdsByItemId = new Map<string, Set<string>>();
  const directMoveBatchIdsByName = new Map<string, Set<string>>();
  const capMoveBatchIdsById = new Map<string, Set<string>>();
  const capMoveBatchIdsByName = new Map<string, Set<string>>();
  const atomMoveBatchIdsById = new Map<string, Set<string>>();
  const atomMoveBatchIdsByName = new Map<string, Set<string>>();
  const boxMoveBatchIdsById = new Map<string, Set<string>>();
  const boxMoveBatchIdsByName = new Map<string, Set<string>>();
  const elseMoveBatchIdsById = new Map<string, Set<string>>();
  const elseMoveBatchIdsByName = new Map<string, Set<string>>();

  // Exact per-batch movement lookup indices for orderUsageList (ID-only on m.*_item_id)
  const batchCapMoveItemIds = new Map<string, Set<string>>();
  const batchCapMoveNames = new Map<string, Set<string>>();
  const batchAtomMoveItemIds = new Map<string, Set<string>>();
  const batchAtomMoveNames = new Map<string, Set<string>>();
  const batchBoxMoveItemIds = new Map<string, Set<string>>();
  const batchBoxMoveNames = new Map<string, Set<string>>();

  for (const b of rawBatches) {
    addToListMap(batchesByItemId, b.item_id, b);
    const bItemName = itemNameNormMap.get(b.item_id);
    if (bItemName) addToListMap(batchesByItemName, bItemName, b);

    if (b.cap_item_id) {
      addToListMap(batchesByCapId, b.cap_item_id, b);
      const capName = itemNameNormMap.get(b.cap_item_id);
      if (capName) addToListMap(batchesByCapName, capName, b);
    }
    if (b.atomizer_item_id) {
      addToListMap(batchesByAtomizerId, b.atomizer_item_id, b);
      const atomName = itemNameNormMap.get(b.atomizer_item_id);
      if (atomName) addToListMap(batchesByAtomizerName, atomName, b);
    }
    if (b.box_item_id) {
      addToListMap(batchesByBoxId, b.box_item_id, b);
      const boxName = itemNameNormMap.get(b.box_item_id);
      if (boxName) addToListMap(batchesByBoxName, boxName, b);
    }
  }

  for (const [batchId, bMoves] of movementsByBatch.entries()) {
    const b = batchMap.get(batchId);
    if (b) {
      addToSetMap(directMoveBatchIdsByItemId, b.item_id, batchId);
      const bName = itemNameNormMap.get(b.item_id);
      if (bName) addToSetMap(directMoveBatchIdsByName, bName, batchId);

      if (b.cap_item_id) {
        addToSetMap(capMoveBatchIdsById, b.cap_item_id, batchId);
        addToSetMap(elseMoveBatchIdsById, b.cap_item_id, batchId);
        const capName = itemNameNormMap.get(b.cap_item_id);
        if (capName) addToSetMap(capMoveBatchIdsByName, capName, batchId);
      }
      if (b.atomizer_item_id) {
        addToSetMap(atomMoveBatchIdsById, b.atomizer_item_id, batchId);
        addToSetMap(elseMoveBatchIdsById, b.atomizer_item_id, batchId);
        const atomName = itemNameNormMap.get(b.atomizer_item_id);
        if (atomName) addToSetMap(atomMoveBatchIdsByName, atomName, batchId);
      }
      if (b.box_item_id) {
        addToSetMap(boxMoveBatchIdsById, b.box_item_id, batchId);
        addToSetMap(elseMoveBatchIdsById, b.box_item_id, batchId);
        const boxName = itemNameNormMap.get(b.box_item_id);
        if (boxName) addToSetMap(boxMoveBatchIdsByName, boxName, batchId);
      }
    }

    for (const m of bMoves) {
      if (m.cap_item_id) {
        addToSetMap(capMoveBatchIdsById, m.cap_item_id, batchId);
        addToSetMap(elseMoveBatchIdsById, m.cap_item_id, batchId);
        addToSetMap(batchCapMoveItemIds, batchId, m.cap_item_id);
        const mCapName = itemNameNormMap.get(m.cap_item_id);
        if (mCapName) addToSetMap(capMoveBatchIdsByName, mCapName, batchId);
      }
      if (m.cap_name) {
        const cn = m.cap_name.toLowerCase().trim();
        if (cn) {
          addToSetMap(capMoveBatchIdsByName, cn, batchId);
          addToSetMap(elseMoveBatchIdsByName, cn, batchId);
          addToSetMap(batchCapMoveNames, batchId, cn);
        }
      }
      if (m.atomizer_item_id) {
        addToSetMap(atomMoveBatchIdsById, m.atomizer_item_id, batchId);
        addToSetMap(elseMoveBatchIdsById, m.atomizer_item_id, batchId);
        addToSetMap(batchAtomMoveItemIds, batchId, m.atomizer_item_id);
        const mAtomName = itemNameNormMap.get(m.atomizer_item_id);
        if (mAtomName) addToSetMap(atomMoveBatchIdsByName, mAtomName, batchId);
      }
      if (m.atomizer_name) {
        const an = m.atomizer_name.toLowerCase().trim();
        if (an) {
          addToSetMap(atomMoveBatchIdsByName, an, batchId);
          addToSetMap(elseMoveBatchIdsByName, an, batchId);
          addToSetMap(batchAtomMoveNames, batchId, an);
        }
      }
      if (m.box_item_id) {
        addToSetMap(boxMoveBatchIdsById, m.box_item_id, batchId);
        addToSetMap(elseMoveBatchIdsById, m.box_item_id, batchId);
        addToSetMap(batchBoxMoveItemIds, batchId, m.box_item_id);
        const mBoxName = itemNameNormMap.get(m.box_item_id);
        if (mBoxName) addToSetMap(boxMoveBatchIdsByName, mBoxName, batchId);
      }
      if (m.box_name) {
        const bn = m.box_name.toLowerCase().trim();
        if (bn) {
          addToSetMap(boxMoveBatchIdsByName, bn, batchId);
          addToSetMap(elseMoveBatchIdsByName, bn, batchId);
          addToSetMap(batchBoxMoveNames, batchId, bn);
        }
      }
    }
  }

  // Single pass over rawDispatches building exact per-category candidate dispatch index maps
  const bottleDispatchesByItemId = new Map<string, Set<number>>();
  const capDispatchesById = new Map<string, Set<number>>();
  const capDispatchesByName = new Map<string, Set<number>>();
  const atomDispatchesById = new Map<string, Set<number>>();
  const atomDispatchesByName = new Map<string, Set<number>>();
  const boxDispatchesById = new Map<string, Set<number>>();
  const boxDispatchesByName = new Map<string, Set<number>>();
  const elseDispatchesById = new Map<string, Set<number>>();
  const elseDispatchesByName = new Map<string, Set<number>>();

  for (let idx = 0; idx < rawDispatches.length; idx += 1) {
    const d = rawDispatches[idx];
    const b = batchMap.get(d.batch_id);

    if (b?.item_id) {
      addToSetMap(bottleDispatchesByItemId, b.item_id, idx);
      addToSetMap(elseDispatchesById, b.item_id, idx);
    }

    if (d.cap_name) {
      const cn = d.cap_name.toLowerCase().trim();
      if (cn) {
        addToSetMap(capDispatchesByName, cn, idx);
        addToSetMap(elseDispatchesByName, cn, idx);
      }
    }
    if (d.atomizer_name) {
      const an = d.atomizer_name.toLowerCase().trim();
      if (an) {
        addToSetMap(atomDispatchesByName, an, idx);
        addToSetMap(elseDispatchesByName, an, idx);
      }
    }
    if (d.box_name) {
      const bn = d.box_name.toLowerCase().trim();
      if (bn) {
        addToSetMap(boxDispatchesByName, bn, idx);
        addToSetMap(elseDispatchesByName, bn, idx);
      }
    }
    if (d.box_item_id) {
      addToSetMap(boxDispatchesById, d.box_item_id, idx);
      const dbn = itemNameNormMap.get(d.box_item_id);
      if (dbn) addToSetMap(boxDispatchesByName, dbn, idx);
    }

    if (b?.cap_item_id) {
      addToSetMap(capDispatchesById, b.cap_item_id, idx);
      const bcn = itemNameNormMap.get(b.cap_item_id);
      if (bcn) addToSetMap(capDispatchesByName, bcn, idx);
    }
    if (b?.atomizer_item_id) {
      addToSetMap(atomDispatchesById, b.atomizer_item_id, idx);
      const ban = itemNameNormMap.get(b.atomizer_item_id);
      if (ban) addToSetMap(atomDispatchesByName, ban, idx);
    }
    if (b?.box_item_id) {
      addToSetMap(boxDispatchesById, b.box_item_id, idx);
      const bbn = itemNameNormMap.get(b.box_item_id);
      if (bbn) addToSetMap(boxDispatchesByName, bbn, idx);
    }

    // Movement matches for orderUsageList: ID-only for m.*_item_id, normalized for m.*_name
    const capMoveIds = batchCapMoveItemIds.get(d.batch_id);
    if (capMoveIds) for (const cid of capMoveIds) addToSetMap(capDispatchesById, cid, idx);
    const capMoveNames = batchCapMoveNames.get(d.batch_id);
    if (capMoveNames) for (const cn of capMoveNames) addToSetMap(capDispatchesByName, cn, idx);

    const atomMoveIds = batchAtomMoveItemIds.get(d.batch_id);
    if (atomMoveIds) for (const aid of atomMoveIds) addToSetMap(atomDispatchesById, aid, idx);
    const atomMoveNames = batchAtomMoveNames.get(d.batch_id);
    if (atomMoveNames) for (const an of atomMoveNames) addToSetMap(atomDispatchesByName, an, idx);

    const boxMoveIds = batchBoxMoveItemIds.get(d.batch_id);
    if (boxMoveIds) for (const bxid of boxMoveIds) addToSetMap(boxDispatchesById, bxid, idx);
    const boxMoveNames = batchBoxMoveNames.get(d.batch_id);
    if (boxMoveNames) for (const bn of boxMoveNames) addToSetMap(boxDispatchesByName, bn, idx);
  }

  // Precompute per-batch raw outflow & scrap once so bottle items don't rescan movements
  const batchBottleStats = new Map<
    string,
    {
      intake: number;
      netMovedOutOfRaw: number;
      rawStockRemaining: number;
      batchScrap: number;
      inFactoryWip: number;
    }
  >();
  for (const b of rawBatches) {
    const bAllocOut = allocOutByBatch.get(b.id) ?? 0;
    const bAllocIn = allocInByBatch.get(b.id) ?? 0;
    const intake = Math.max(0, b.qty_received - bAllocOut + bAllocIn);
    const bMoves = movementsByBatch.get(b.id) ?? [];

    let forwardOutFromRaw = 0;
    let reversalsBackToRaw = 0;
    let batchScrap = 0;
    for (const m of bMoves) {
      if (m.from_stage?.sequence_no === 1 && m.to_stage?.sequence_no !== 1) {
        forwardOutFromRaw += m.qty_moved;
      } else if (m.to_stage?.sequence_no === 1 && m.from_stage && m.from_stage.sequence_no > 1) {
        reversalsBackToRaw += m.qty_moved;
      }
      if (m.to_stage?.name === 'Scrap / Defect') {
        batchScrap += m.qty_moved;
      } else if (m.from_stage?.name === 'Scrap / Defect') {
        batchScrap = Math.max(0, batchScrap - m.qty_moved);
      }
    }

    const netMovedOutOfRaw = Math.max(0, forwardOutFromRaw - reversalsBackToRaw);
    const rawStockRemaining = Math.max(0, intake - netMovedOutOfRaw);
    const bDisps = dispatchesByBatch.get(b.id);
    let batchDispatched = 0;
    if (bDisps) {
      for (const d of bDisps) batchDispatched += d.qty;
    }
    const inFactoryWip = Math.max(0, intake - rawStockRemaining - batchDispatched - batchScrap);
    batchBottleStats.set(b.id, {
      intake,
      netMovedOutOfRaw,
      rawStockRemaining,
      batchScrap,
      inFactoryWip,
    });
  }

  return [...unifiedItemMap.values()].map((item) => {
    const itemCat = (item.category || 'Bottle').trim();
    const itemCatLower = itemCat.toLowerCase();
    const isBottle = itemCatLower === 'bottle';
    const isCap = itemCatLower === 'cap';
    const isAtomizer = itemCatLower === 'atomizer';
    const isPackaging = itemCatLower === 'packaging';
    const itemNameNorm = item.name.toLowerCase().trim();

    let totalScrapped = 0;
    const usedBatchesMap = new Map<string, { qty: number; latestDate: string }>();
    let latestUsedDate: string | null = null;

    // 1. Candidate batches that match this component in movementsByBatch
    const candidateBatchIds = new Set<string>();
    addAllFromSet(candidateBatchIds, directMoveBatchIdsByItemId.get(item.id));
    addAllFromSet(candidateBatchIds, directMoveBatchIdsByName.get(itemNameNorm));
    if (isCap) {
      addAllFromSet(candidateBatchIds, capMoveBatchIdsById.get(item.id));
      addAllFromSet(candidateBatchIds, capMoveBatchIdsByName.get(itemNameNorm));
    } else if (isAtomizer) {
      addAllFromSet(candidateBatchIds, atomMoveBatchIdsById.get(item.id));
      addAllFromSet(candidateBatchIds, atomMoveBatchIdsByName.get(itemNameNorm));
    } else if (isPackaging) {
      addAllFromSet(candidateBatchIds, boxMoveBatchIdsById.get(item.id));
      addAllFromSet(candidateBatchIds, boxMoveBatchIdsByName.get(itemNameNorm));
    } else if (!isBottle) {
      addAllFromSet(candidateBatchIds, elseMoveBatchIdsById.get(item.id));
      addAllFromSet(candidateBatchIds, elseMoveBatchIdsByName.get(itemNameNorm));
    }

    for (const batchId of candidateBatchIds) {
      const bMoves = movementsByBatch.get(batchId);
      if (!bMoves) continue;
      const b = batchMap.get(batchId);
      const batchIntakeQty = b?.qty_received ?? 0;

      let batchComponentIntake = batchIntakeQty;
      if (isCap && b?.cap_qty && b.cap_qty > 0) batchComponentIntake = b.cap_qty;
      else if (isAtomizer && b?.atomizer_qty && b.atomizer_qty > 0) batchComponentIntake = b.atomizer_qty;
      else if (isPackaging && b?.box_qty && b.box_qty > 0) batchComponentIntake = b.box_qty;

      let assemblyStageUsage = 0;
      let hasAssemblyMoves = false;
      let batchScrap = 0;
      let maxMovementDate = b?.received_on || '';

      for (const m of bMoves) {
        let isMoveMatch = false;
        let explicitQty = 0;

        if (
          isCap &&
          ((m.cap_item_id &&
            (m.cap_item_id === item.id || itemNameNormMap.get(m.cap_item_id) === itemNameNorm)) ||
            (m.cap_name && m.cap_name.toLowerCase().trim() === itemNameNorm))
        ) {
          isMoveMatch = true;
          if (m.cap_qty_used > 0) explicitQty = m.cap_qty_used;
        } else if (
          isAtomizer &&
          ((m.atomizer_item_id &&
            (m.atomizer_item_id === item.id ||
              itemNameNormMap.get(m.atomizer_item_id) === itemNameNorm)) ||
            (m.atomizer_name && m.atomizer_name.toLowerCase().trim() === itemNameNorm))
        ) {
          isMoveMatch = true;
          if (m.atomizer_qty_used > 0) explicitQty = m.atomizer_qty_used;
        } else if (
          isPackaging &&
          ((m.box_item_id &&
            (m.box_item_id === item.id || itemNameNormMap.get(m.box_item_id) === itemNameNorm)) ||
            (m.box_name && m.box_name.toLowerCase().trim() === itemNameNorm))
        ) {
          isMoveMatch = true;
          if (m.box_qty_used > 0) explicitQty = m.box_qty_used;
        } else if (
          !isBottle &&
          (m.cap_item_id === item.id ||
            m.atomizer_item_id === item.id ||
            m.box_item_id === item.id ||
            m.cap_name?.toLowerCase().trim() === itemNameNorm ||
            m.atomizer_name?.toLowerCase().trim() === itemNameNorm ||
            m.box_name?.toLowerCase().trim() === itemNameNorm)
        ) {
          isMoveMatch = true;
        }

        if (isMoveMatch) {
          const isReversal =
            Boolean(m.remarks && m.remarks.toUpperCase().includes('[REVERSAL')) ||
            Boolean(
              m.to_stage &&
                m.from_stage &&
                (m.from_stage.sequence_no > m.to_stage.sequence_no ||
                  m.from_stage.name === 'Scrap / Defect')
            );

          const effectiveMoveQty = explicitQty > 0 ? explicitQty : m.qty_moved;

          if (m.to_stage?.name === 'Scrap / Defect') {
            batchScrap += effectiveMoveQty;
          } else if (m.from_stage?.name === 'Scrap / Defect') {
            batchScrap = Math.max(0, batchScrap - effectiveMoveQty);
          } else {
            const isForwardMilestone = isPackaging
              ? m.from_stage?.name === 'Packaging' ||
                (m.from_stage &&
                  m.from_stage.sequence_no <= 5 &&
                  m.to_stage &&
                  m.to_stage.sequence_no > 5)
              : isCap || isAtomizer
              ? m.from_stage?.name === 'Filling' ||
                (m.from_stage &&
                  m.from_stage.sequence_no <= 4 &&
                  m.to_stage &&
                  m.to_stage.sequence_no > 4)
              : m.from_stage?.sequence_no === 1 && m.to_stage && m.to_stage.sequence_no > 1;

            const isReverseMilestone = isPackaging
              ? m.to_stage?.name === 'Packaging' ||
                (m.from_stage &&
                  m.from_stage.sequence_no > 5 &&
                  m.to_stage &&
                  m.to_stage.sequence_no <= 5)
              : isCap || isAtomizer
              ? m.to_stage?.name === 'Filling' ||
                (m.from_stage &&
                  m.from_stage.sequence_no > 4 &&
                  m.to_stage &&
                  m.to_stage.sequence_no <= 4)
              : m.to_stage?.sequence_no === 1 && m.from_stage && m.from_stage.sequence_no > 1;

            if (isReversal && (isReverseMilestone || isForwardMilestone)) {
              hasAssemblyMoves = true;
              assemblyStageUsage = Math.max(0, assemblyStageUsage - effectiveMoveQty);
            } else if (!isReversal && isForwardMilestone) {
              hasAssemblyMoves = true;
              assemblyStageUsage += effectiveMoveQty;
            }
          }

          if (m.moved_on && m.moved_on > maxMovementDate) {
            maxMovementDate = m.moved_on;
          }
        }
      }

      let effectiveBatchUsage = 0;
      if (hasAssemblyMoves && assemblyStageUsage > 0) {
        effectiveBatchUsage = Math.min(batchComponentIntake, assemblyStageUsage);
      } else if (bMoves.length > 0) {
        let forwardOutFromRaw = 0;
        let reversalsBackToRaw = 0;
        for (const m of bMoves) {
          if (m.from_stage?.sequence_no === 1 && m.to_stage?.sequence_no !== 1) {
            forwardOutFromRaw += m.qty_moved;
          } else if (
            m.to_stage?.sequence_no === 1 &&
            m.from_stage &&
            m.from_stage.sequence_no > 1
          ) {
            reversalsBackToRaw += m.qty_moved;
          }
        }
        const netMovedOutOfRaw = Math.max(0, forwardOutFromRaw - reversalsBackToRaw);
        effectiveBatchUsage = Math.min(
          batchComponentIntake,
          Math.max(0, netMovedOutOfRaw - batchScrap)
        );
      }

      if (effectiveBatchUsage > 0) {
        usedBatchesMap.set(batchId, {
          qty: effectiveBatchUsage,
          latestDate: maxMovementDate || b?.received_on || '',
        });
        if (!latestUsedDate || (maxMovementDate && maxMovementDate > latestUsedDate)) {
          latestUsedDate = maxMovementDate;
        }
      }
      totalScrapped += batchScrap;
    }

    // Calculate exact Bottle Raw Stock vs In Factory WIP (matches item_id OR normalized name across ALL categories)
    let bottleAvailableRawStock = 0;
    let bottleInFactoryWip = 0;
    let bottleTotalMovedFromRaw = 0;
    let bottleScrapTotal = 0;
    let bottleBatchesInProdCount = 0;

    const seenDirectOrNameBatches = new Set<string>();
    const byIdBatches = batchesByItemId.get(item.id);
    const byNameBatches = batchesByItemName.get(itemNameNorm);

    if (isBottle) {
      const visitBottleBatch = (b: NormalizedBatchForStock) => {
        if (seenDirectOrNameBatches.has(b.id)) return;
        seenDirectOrNameBatches.add(b.id);
        const st = batchBottleStats.get(b.id);
        if (!st) return;
        if (st.netMovedOutOfRaw > 0) bottleBatchesInProdCount += 1;
        bottleScrapTotal += st.batchScrap;
        bottleAvailableRawStock += st.rawStockRemaining;
        bottleInFactoryWip += st.inFactoryWip;
        bottleTotalMovedFromRaw += st.netMovedOutOfRaw;
      };
      if (byIdBatches) for (const b of byIdBatches) visitBottleBatch(b);
      if (byNameBatches) for (const b of byNameBatches) visitBottleBatch(b);
      totalScrapped = bottleScrapTotal;
    }

    const totalUsed = isBottle
      ? bottleTotalMovedFromRaw
      : [...usedBatchesMap.values()].reduce((sum, b) => sum + b.qty, 0);

    // 2. Trace exact Customer Dispatches / Orders using pre-indexed dispatch sets
    const matchedDispatchIndices = new Set<number>();
    if (isBottle) {
      addAllNumsFromSet(matchedDispatchIndices, bottleDispatchesByItemId.get(item.id));
    } else if (isCap) {
      addAllNumsFromSet(matchedDispatchIndices, capDispatchesById.get(item.id));
      addAllNumsFromSet(matchedDispatchIndices, capDispatchesByName.get(itemNameNorm));
    } else if (isAtomizer) {
      addAllNumsFromSet(matchedDispatchIndices, atomDispatchesById.get(item.id));
      addAllNumsFromSet(matchedDispatchIndices, atomDispatchesByName.get(itemNameNorm));
    } else if (isPackaging) {
      addAllNumsFromSet(matchedDispatchIndices, boxDispatchesById.get(item.id));
      addAllNumsFromSet(matchedDispatchIndices, boxDispatchesByName.get(itemNameNorm));
    } else {
      addAllNumsFromSet(matchedDispatchIndices, elseDispatchesById.get(item.id));
      addAllNumsFromSet(matchedDispatchIndices, elseDispatchesByName.get(itemNameNorm));
    }

    const orderUsageList: ComponentStockSummary['orderUsageList'] = [];
    let totalDispatchedInOrders = 0;
    for (const idx of matchedDispatchIndices) {
      const d = rawDispatches[idx];
      totalDispatchedInOrders += d.qty;
      const b = batchMap.get(d.batch_id);
      const bottleItem = b?.item_id ? itemMap.get(b.item_id) : null;
      orderUsageList.push({
        dispatchId: d.id,
        invoiceNo: d.invoice_no,
        customerName: d.customer_name,
        batchId: d.batch_id,
        batchNo: b?.batch_no ?? 'Unknown',
        itemName: bottleItem?.name ?? 'Finished Product',
        dispatchedOn: d.dispatched_on,
        qtyUsed: d.qty,
      });
    }

    const batchUsageList: ComponentStockSummary['batchUsageList'] = [];
    for (const [bId, bData] of usedBatchesMap.entries()) {
      if (bData.qty <= 0) continue;
      const b = batchMap.get(bId);
      const bottleItem = b?.item_id ? itemMap.get(b.item_id) : null;
      batchUsageList.push({
        batchId: bId,
        batchNo: b?.batch_no ?? 'Unknown',
        itemName: bottleItem?.name ?? 'Product Batch',
        qtyUsed: bData.qty,
        movedOn: bData.latestDate,
      });
    }

    orderUsageList.sort((a, b) => b.dispatchedOn.localeCompare(a.dispatchedOn));
    batchUsageList.sort((a, b) => (b.movedOn ?? '').localeCompare(a.movedOn ?? ''));

    // 3. Multi-Channel Inward Intake Reconciliation (deduplicated via accountedBatchIds)
    const accountedBatchIds = new Set<string>();

    // A. Direct Inward Batches (item_id match, OR normalized name match with matching category)
    let directInwardQty = 0;
    let directCount = 0;
    const visitDirectInwardBatch = (b: NormalizedBatchForStock) => {
      if (accountedBatchIds.has(b.id)) return;
      const isDirectMatch =
        b.item_id === item.id ||
        (itemNameNormMap.get(b.item_id) === itemNameNorm &&
          (itemMap.get(b.item_id)?.category || '').toLowerCase() === itemCatLower);
      if (!isDirectMatch) return;
      const bAllocOut = allocOutByBatch.get(b.id) ?? 0;
      const bAllocIn = allocInByBatch.get(b.id) ?? 0;
      directInwardQty += Math.max(0, b.qty_received - bAllocOut + bAllocIn);
      directCount += 1;
      accountedBatchIds.add(b.id);
    };
    if (byIdBatches) for (const b of byIdBatches) visitDirectInwardBatch(b);
    if (byNameBatches) for (const b of byNameBatches) visitDirectInwardBatch(b);

    // B. Attached Inward Batches
    let attachedInwardQty = 0;
    let attachedCount = 0;
    const visitAttachedBatch = (b: NormalizedBatchForStock, qtyOverride: number | null | undefined) => {
      if (accountedBatchIds.has(b.id)) return;
      attachedInwardQty += qtyOverride ?? b.qty_received;
      attachedCount += 1;
      accountedBatchIds.add(b.id);
    };
    if (isCap) {
      const capIdList = batchesByCapId.get(item.id);
      const capNameList = batchesByCapName.get(itemNameNorm);
      if (capIdList) for (const b of capIdList) visitAttachedBatch(b, b.cap_qty);
      if (capNameList) for (const b of capNameList) visitAttachedBatch(b, b.cap_qty);
    } else if (isAtomizer) {
      const atomIdList = batchesByAtomizerId.get(item.id);
      const atomNameList = batchesByAtomizerName.get(itemNameNorm);
      if (atomIdList) for (const b of atomIdList) visitAttachedBatch(b, b.atomizer_qty);
      if (atomNameList) for (const b of atomNameList) visitAttachedBatch(b, b.atomizer_qty);
    } else if (isPackaging) {
      const boxIdList = batchesByBoxId.get(item.id);
      const boxNameList = batchesByBoxName.get(itemNameNorm);
      if (boxIdList) for (const b of boxIdList) visitAttachedBatch(b, b.box_qty);
      if (boxNameList) for (const b of boxNameList) visitAttachedBatch(b, b.box_qty);
    }

    // C. Direct Item Receipts
    const directReceiptsQty = receiptsByItem.get(item.id) ?? 0;
    const directReceiptsCount = receiptCountByItem.get(item.id) ?? 0;

    const recordedInwardQty = directInwardQty + attachedInwardQty + directReceiptsQty;
    const unrecordedFloorUsage = Math.max(0, totalUsed - recordedInwardQty);
    const totalInwarded = recordedInwardQty + unrecordedFloorUsage;
    const inwardBatchCount =
      directCount + attachedCount + directReceiptsCount + (unrecordedFloorUsage > 0 ? 1 : 0);

    const unallocatedWarehouseStock = isBottle
      ? directReceiptsQty
      : Math.max(0, totalInwarded - totalUsed - totalScrapped);

    const availableStock = isBottle
      ? unallocatedWarehouseStock + bottleAvailableRawStock
      : Math.max(0, totalInwarded - totalUsed - totalScrapped);

    const totalInFactoryAssembled = isBottle
      ? bottleInFactoryWip
      : Math.max(0, totalUsed - totalDispatchedInOrders);

    return {
      item,
      category: itemCat,
      totalInwarded,
      unallocatedWarehouseStock,
      inwardBatchCount,
      totalUsedInBatches: totalUsed,
      totalInFactoryAssembled,
      usedInBatchCount: isBottle
        ? bottleBatchesInProdCount
        : [...usedBatchesMap.values()].filter((b) => b.qty > 0).length,
      totalDispatchedInOrders,
      totalScrapped,
      availableStock,
      stockDeficit: 0,
      latestUsedDate,
      orderUsageList,
      batchUsageList,
    };
  });
}

export async function fetchComponentStockSummary(
  asOfDate?: string | null,
  preloaded?: PreloadedComponentEntities
): Promise<ComponentStockSummary[]> {
  const [items, stages, batchesData, movementsData, dispatchesData, receiptsData, allocationsData] = await Promise.all([
    preloaded?.items ?? fetchItems().catch(() => []),
    preloaded?.stages ?? fetchStages().catch(() => []),
    preloaded?.batches ?? fetchBatches().catch(() => []),
    preloaded?.movements ?? fetchMovements().catch(() => []),
    preloaded?.dispatches ?? fetchDispatches().catch(() => []),
    preloaded?.receipts ?? fetchItemStockReceipts().catch(() => []),
    preloaded?.allocations ?? fetchBatchAllocations().catch(() => []),
  ]);

  const normalized = normalizeComponentEntities({
    items,
    stages,
    batches: batchesData,
    movements: movementsData,
    dispatches: dispatchesData,
    receipts: receiptsData,
    allocations: allocationsData,
  });

  return computeComponentStockSummary(asOfDate, normalized);
}
