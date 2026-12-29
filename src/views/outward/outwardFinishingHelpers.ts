import type {
  BatchWithRelations,
  FinishingLotStatus,
  Stage,
  StoredLocationEntry,
} from '@/lib/types/database';
import type { BatchStock } from '@/lib/types';
import type { BatchSplit } from './types';

/**
 * Returns true when a movement or scrap touches Coloring (seq 2) on an order-linked batch
 * and therefore MUST execute through an atomic finishing-sync RPC.
 */
export function requiresFinishingSyncRpc(params: {
  batch?: Pick<BatchWithRelations, 'order_id'> | null;
  batches?: Array<Pick<BatchWithRelations, 'order_id'>>;
  fromStage?: Pick<Stage, 'sequence_no'> | null;
  toStage?: Pick<Stage, 'sequence_no'> | null;
}): boolean {
  const fromSeq = params.fromStage?.sequence_no;
  const toSeq = params.toStage?.sequence_no;
  const isEnteringColoring = fromSeq === 1 && toSeq === 2;
  const isLeavingColoring = fromSeq === 2 && toSeq !== 2;
  if (!isEnteringColoring && !isLeavingColoring) return false;

  if (params.batch?.order_id) return true;
  if (params.batches?.some((b) => Boolean(b.order_id))) return true;
  return false;
}

/**
 * Aggregates stored room buckets across active coating lots for a batch at Coloring.
 */
export function getStoredRoomsForBatch(
  lots: FinishingLotStatus[] | undefined
): StoredLocationEntry[] {
  const merged = new Map<string, StoredLocationEntry>();
  for (const lot of lots ?? []) {
    for (const entry of lot.stored_locations) {
      if (entry.qty <= 0) continue;
      const key = `${entry.location.trim().toLowerCase()}|${(entry.color ?? '').trim().toLowerCase()}|${(entry.vendor_name ?? '').trim().toLowerCase()}`;
      const existing = merged.get(key);
      if (existing) {
        existing.qty += entry.qty;
      } else {
        merged.set(key, { ...entry });
      }
    }
  }
  return Array.from(merged.values());
}

/**
 * Computes stored, unlinked non-vendor, and at-vendor quantities for a batch at Coloring.
 */
export function getColoringLotBreakdown(params: {
  stageAvailableQty: number;
  lots?: FinishingLotStatus[];
}) {
  const lots = (params.lots ?? []).filter((l) => l.process_type === 'coating');
  const qtyStored = lots.reduce((sum, l) => sum + l.qty_received_stored, 0);
  const qtyAtVendor = lots.reduce((sum, l) => sum + l.qty_at_vendor, 0);
  const nonVendorStageQty = Math.max(0, params.stageAvailableQty - qtyAtVendor);
  const unlinkedNonVendorQty = Math.max(0, nonVendorStageQty - qtyStored);
  const storedRooms = getStoredRoomsForBatch(lots);
  const vendorLotsPending = lots.filter((l) => l.qty_at_vendor > 0);
  const primaryVendorName = vendorLotsPending[0]?.vendor_name || 'Vendor';

  return {
    qtyStored,
    qtyAtVendor,
    nonVendorStageQty,
    unlinkedNonVendorQty,
    storedRooms,
    vendorLotsPending,
    primaryVendorName,
    needsVendorReceiptForQty: (qty: number) => Math.max(0, qty - nonVendorStageQty),
  };
}

/**
 * Auto-FIFO split helper for Stage 2 (`Coloring`) that prioritizes non-vendor / Stored
 * stock ahead of `At Vendor` WIP so multi-batch moves never silently pull an `At Vendor`
 * batch while another batch has `Stored` stock available.
 */
export function prioritizeStoredBatchesForColoringFIFO(params: {
  qtyNeeded: number;
  fromStageId: string;
  itemBatches: BatchWithRelations[];
  perBatchStock: Map<string, BatchStock[]>;
  finishingLotsByBatchId: Map<string, FinishingLotStatus[]>;
  fallbackSplits: BatchSplit[];
}): BatchSplit[] {
  const { qtyNeeded, fromStageId, itemBatches, perBatchStock, finishingLotsByBatchId, fallbackSplits } = params;
  if (qtyNeeded <= 0 || itemBatches.length === 0) return fallbackSplits;

  const hasAnyVendorWip = itemBatches.some((b) =>
    (finishingLotsByBatchId.get(b.id) ?? []).some((l) => l.qty_at_vendor > 0)
  );
  if (!hasAnyVendorWip) return fallbackSplits;

  const entries = itemBatches.map((b) => {
    const avail = perBatchStock.get(b.id)?.find((s) => s.stage_id === fromStageId)?.qty ?? 0;
    const atVendor = (finishingLotsByBatchId.get(b.id) ?? []).reduce(
      (sum, l) => sum + l.qty_at_vendor,
      0
    );
    const nonVendorAvail = Math.max(0, avail - atVendor);
    return {
      batch: b,
      avail,
      nonVendorAvail,
      vendorAvail: Math.max(0, avail - nonVendorAvail),
    };
  });

  const splits: BatchSplit[] = [];
  let remaining = qtyNeeded;

  // Pass 1: consume stored / non-vendor stock first (FIFO order preserved)
  for (const e of entries) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, e.nonVendorAvail);
    if (take > 0) {
      splits.push({
        batch_id: e.batch.id,
        batch_no: e.batch.batch_no,
        location: e.batch.location || '',
        qty: take,
      });
      remaining -= take;
    }
  }

  // Pass 2: only touch At Vendor WIP if non-vendor stock wasn't enough
  if (remaining > 0) {
    for (const e of entries) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, e.vendorAvail);
      if (take > 0) {
        const existing = splits.find((s) => s.batch_id === e.batch.id);
        if (existing) {
          existing.qty += take;
        } else {
          splits.push({
            batch_id: e.batch.id,
            batch_no: e.batch.batch_no,
            location: e.batch.location || '',
            qty: take,
          });
        }
        remaining -= take;
      }
    }
  }

  return splits.length > 0 ? splits : fallbackSplits;
}

/**
 * Returns true when an error came from `_apply_outward_finishing_sync` requesting
 * vendor receipt confirmation before advancing bottles from Coloring.
 */
export function isVendorReceiptRequiredError(err: unknown): boolean {
  const msg = err && typeof err === 'object' && 'message' in err ? String((err as { message?: unknown }).message ?? '') : '';
  return msg.includes('VENDOR_RECEIPT_REQUIRED');
}
