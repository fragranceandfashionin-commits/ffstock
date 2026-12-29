import { supabase } from '../supabase';
import { fetchWithCache, invalidateCache, CACHE_TTL } from '../cache';
import type { FinishingLotStatus, FinishingReceipt, StoredLocationEntry } from '../types/database';
import { getTodayDateString } from '../utils';
import { fetchPagedRows, type FetchPagedInFilter } from './core';

export const FINISHING_ID_CHUNK_SIZE = 40;

const LOT_STATUS_ORDER = [
  { column: 'last_event_at', ascending: false },
  { column: 'order_id', ascending: true },
  { column: 'allocation_id', ascending: true },
  { column: 'batch_id', ascending: true },
  { column: 'stage_id', ascending: true },
  { column: 'process_type', ascending: true },
];

const RECEIPTS_ORDER = [
  { column: 'recorded_on', ascending: false },
  { column: 'created_at', ascending: false },
  { column: 'id', ascending: false },
];

function chunkUniqueIds(ids: string[], chunkSize = FINISHING_ID_CHUNK_SIZE): string[][] {
  const unique = Array.from(new Set(ids.filter((id) => Boolean(id))));
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += chunkSize) {
    chunks.push(unique.slice(i, i + chunkSize));
  }
  return chunks;
}

function lotCompositeKey(row: FinishingLotStatus): string {
  return `${row.order_id}:${row.allocation_id}:${row.batch_id}:${row.stage_id}:${row.process_type}`;
}

function compareDescString(a: string, b: string): number {
  if (a === b) return 0;
  return a > b ? -1 : 1;
}

function compareDescTimestamp(a: string, b: string): number {
  if (a === b) return 0;
  const timeA = Date.parse(a);
  const timeB = Date.parse(b);
  const validA = Number.isFinite(timeA);
  const validB = Number.isFinite(timeB);
  if (validA && validB && timeA !== timeB) {
    return timeB - timeA;
  }
  if (validA !== validB) {
    return validA ? -1 : 1;
  }
  // Sub-millisecond or unparseable tie-breaker
  return compareDescString(a, b);
}

function compareAscString(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function sortLotStatuses(rows: FinishingLotStatus[]): FinishingLotStatus[] {
  return rows.sort(
    (a, b) =>
      compareDescTimestamp(a.last_event_at, b.last_event_at) ||
      compareAscString(a.order_id, b.order_id) ||
      compareAscString(a.allocation_id, b.allocation_id) ||
      compareAscString(a.batch_id, b.batch_id) ||
      compareAscString(a.stage_id, b.stage_id) ||
      compareAscString(a.process_type, b.process_type)
  );
}

function sortFinishingReceipts(rows: FinishingReceipt[]): FinishingReceipt[] {
  return rows.sort(
    (a, b) =>
      compareDescString(a.recorded_on, b.recorded_on) ||
      compareDescTimestamp(a.created_at, b.created_at) ||
      compareDescString(a.id, b.id)
  );
}

function isMissingFinishingObjectError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; message?: unknown };
  const code = typeof e.code === 'string' ? e.code : '';
  if (code === 'PGRST205' || code === '42P01') return true;
  if (code === '42703' || code === 'PGRST204' || code === '42501') return false;
  const msg = typeof e.message === 'string' ? e.message.toLowerCase() : '';
  if (msg.includes('column ')) return false;
  const referencesFinishingObject =
    msg.includes('v_finishing_lot_status') || msg.includes('finishing_receipts');
  const indicatesMissingRelation =
    (msg.includes('relation ') && msg.includes('does not exist')) ||
    msg.includes('could not find the table') ||
    msg.includes('could not find the view');
  return referencesFinishingObject && indicatesMissingRelation;
}

function normalizeStoredLocations(raw: unknown): StoredLocationEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry) => ({
      location: typeof entry.location === 'string' ? entry.location : '',
      color: typeof entry.color === 'string' ? entry.color : null,
      vendor_name: typeof entry.vendor_name === 'string' ? entry.vendor_name : null,
      qty: Number(entry.qty) || 0,
    }))
    .filter((entry) => entry.qty > 0);
}

function normalizeLotRow(row: Record<string, unknown>): FinishingLotStatus {
  return {
    order_id: String(row.order_id ?? ''),
    allocation_id: String(row.allocation_id ?? ''),
    batch_id: String(row.batch_id ?? ''),
    stage_id: String(row.stage_id ?? ''),
    process_type: row.process_type === 'printing' ? 'printing' : 'coating',
    qty_sent: Number(row.qty_sent) || 0,
    qty_received_stored_gross: Number(row.qty_received_stored_gross) || 0,
    qty_stored_forwarded: Number(row.qty_stored_forwarded) || 0,
    qty_received_stored: Number(row.qty_received_stored) || 0,
    qty_received_forwarded: Number(row.qty_received_forwarded) || 0,
    qty_scrapped: Number(row.qty_scrapped) || 0,
    qty_at_vendor: Number(row.qty_at_vendor) || 0,
    vendor_id: typeof row.vendor_id === 'string' ? row.vendor_id : null,
    vendor_name: typeof row.vendor_name === 'string' ? row.vendor_name : null,
    color: typeof row.color === 'string' ? row.color : null,
    stored_locations: normalizeStoredLocations(row.stored_locations),
    order_no: typeof row.order_no === 'string' ? row.order_no : '',
    product_name: typeof row.product_name === 'string' ? row.product_name : '',
    client_name: typeof row.client_name === 'string' ? row.client_name : null,
    batch_no: typeof row.batch_no === 'string' ? row.batch_no : '',
    item_name: typeof row.item_name === 'string' ? row.item_name : null,
    last_event_on: typeof row.last_event_on === 'string' ? row.last_event_on : '',
    last_event_at: typeof row.last_event_at === 'string' ? row.last_event_at : '',
  };
}

export async function fetchFinishingLotStatuses(filters?: {
  orderIds?: string[];
  batchIds?: string[];
  allocationId?: string;
}): Promise<FinishingLotStatus[]> {
  const uniqueOrderIds = filters?.orderIds
    ? Array.from(new Set(filters.orderIds.filter(Boolean)))
    : [];
  const uniqueBatchIds = filters?.batchIds
    ? Array.from(new Set(filters.batchIds.filter(Boolean)))
    : [];
  const isGlobal =
    uniqueOrderIds.length === 0 && uniqueBatchIds.length === 0 && !filters?.allocationId;

  const runner = async (): Promise<FinishingLotStatus[]> => {
    try {
      const eq = filters?.allocationId
        ? { column: 'allocation_id', value: filters.allocationId }
        : undefined;

      if (uniqueOrderIds.length === 0 && uniqueBatchIds.length === 0) {
        const rows = await fetchPagedRows<Record<string, unknown>>('v_finishing_lot_status', {
          select: '*',
          order: LOT_STATUS_ORDER,
          eq,
        });
        return sortLotStatuses(rows.map(normalizeLotRow));
      }

      const useOrderPrimary = uniqueOrderIds.length > 0;
      const primaryColumn = useOrderPrimary ? 'order_id' : 'batch_id';
      const primaryIds = useOrderPrimary ? uniqueOrderIds : uniqueBatchIds;
      const secondaryColumn = useOrderPrimary ? 'batch_id' : 'order_id';
      const secondaryIds = useOrderPrimary ? uniqueBatchIds : uniqueOrderIds;

      const passSecondaryInQuery =
        secondaryIds.length > 0 && secondaryIds.length <= FINISHING_ID_CHUNK_SIZE;
      const secondaryIdSet =
        secondaryIds.length > FINISHING_ID_CHUNK_SIZE ? new Set(secondaryIds) : null;

      const chunks = chunkUniqueIds(primaryIds);
      const chunkResults = await Promise.all(
        chunks.map((chunk) => {
          const inFilters: FetchPagedInFilter[] = [{ column: primaryColumn, values: chunk }];
          if (passSecondaryInQuery) {
            inFilters.push({ column: secondaryColumn, values: secondaryIds });
          }
          return fetchPagedRows<Record<string, unknown>>('v_finishing_lot_status', {
            select: '*',
            order: LOT_STATUS_ORDER,
            eq,
            inFilters,
          });
        })
      );

      const deduped = new Map<string, FinishingLotStatus>();
      for (const rows of chunkResults) {
        for (const raw of rows) {
          const lot = normalizeLotRow(raw);
          if (secondaryIdSet && !secondaryIdSet.has(lot[secondaryColumn])) continue;
          deduped.set(lotCompositeKey(lot), lot);
        }
      }
      return sortLotStatuses(Array.from(deduped.values()));
    } catch (error) {
      if (isMissingFinishingObjectError(error)) return [];
      throw error;
    }
  };

  if (isGlobal) {
    return fetchWithCache('finishing_lots', runner, CACHE_TTL.SHORT);
  }
  return runner();
}

export async function fetchFinishingReceiptsForOrders(orderIds: string[]): Promise<FinishingReceipt[]> {
  const chunks = chunkUniqueIds(orderIds);
  if (chunks.length === 0) return [];

  try {
    const chunkResults = await Promise.all(
      chunks.map((chunk) =>
        fetchPagedRows<FinishingReceipt>('finishing_receipts', {
          select: '*',
          order: RECEIPTS_ORDER,
          inFilters: [{ column: 'order_id', values: chunk }],
        })
      )
    );

    const deduped = new Map<string, FinishingReceipt>();
    for (const rows of chunkResults) {
      for (const row of rows) {
        deduped.set(row.id, row);
      }
    }
    return sortFinishingReceipts(Array.from(deduped.values()));
  } catch (error) {
    if (isMissingFinishingObjectError(error)) return [];
    throw error;
  }
}

export type SendOrderCoatingResult = {
  success: boolean;
  allocation_id: string;
  batch_id: string;
  stage_movement_id: string;
  receipt_id: string;
  qty_sent: number;
  location: string;
  updated_at?: string;
  order_status?: string;
};

export async function sendOrderCoatingToColoring(payload: {
  allocationId: string;
  batchId: string;
  qty: number;
  vendorId?: string | null;
  vendorName?: string | null;
  color?: string | null;
  remarks?: string | null;
  doneBy?: string | null;
  sentOn?: string;
}): Promise<SendOrderCoatingResult> {
  const { data, error } = await supabase.rpc('send_order_coating_to_coloring_rpc', {
    p_allocation_id: payload.allocationId,
    p_batch_id: payload.batchId,
    p_qty: payload.qty,
    p_vendor_id: payload.vendorId || null,
    p_vendor_name: payload.vendorName?.trim() || null,
    p_color: payload.color?.trim() || null,
    p_remarks: payload.remarks?.trim() || null,
    p_done_by: payload.doneBy?.trim() || null,
    p_sent_on: payload.sentOn || getTodayDateString(),
  });

  if (error) throw error;
  invalidateCache('finishing_lots');
  invalidateCache('movements');
  invalidateCache('location_stock');
  return data as SendOrderCoatingResult;
}

export type ReceiveOrderCoatingResult = {
  success: boolean;
  allocation_id: string;
  batch_id: string;
  status: 'pending' | 'received';
  good_receipt_id: string | null;
  scrap_receipt_id: string | null;
  forward_movement_id: string | null;
  scrap_movement_id: string | null;
  total_at_vendor: number;
  total_good_received?: number;
  location?: string | null;
  updated_at?: string;
  order_status?: string;
};

export async function receiveOrderCoating(payload: {
  allocationId: string;
  batchId: string;
  qtyGood: number;
  destination: 'stored' | 'printing';
  location?: string | null;
  color?: string | null;
  qtyScrap?: number;
  scrapReason?: string | null;
  remarks?: string | null;
  receivedOn?: string;
  doneBy?: string | null;
  closeAllocation?: boolean;
}): Promise<ReceiveOrderCoatingResult> {
  const { data, error } = await supabase.rpc('receive_order_coating_rpc', {
    p_allocation_id: payload.allocationId,
    p_batch_id: payload.batchId,
    p_qty_good: payload.qtyGood,
    p_destination: payload.destination,
    p_location: payload.location?.trim() || null,
    p_color: payload.color?.trim() || null,
    p_qty_scrap: payload.qtyScrap ?? 0,
    p_scrap_reason: payload.scrapReason?.trim() || null,
    p_remarks: payload.remarks?.trim() || null,
    p_received_on: payload.receivedOn || getTodayDateString(),
    p_done_by: payload.doneBy?.trim() || null,
    p_close_allocation: payload.closeAllocation ?? false,
  });

  if (error) throw error;
  invalidateCache('finishing_lots');
  invalidateCache('movements');
  invalidateCache('location_stock');
  return data as ReceiveOrderCoatingResult;
}

export type RevertFinishingEventResult = {
  success: boolean;
  reversal_receipt_ids: string[];
  reversal_movement_id: string | null;
  allocation_ids: string[];
  status?: 'pending' | 'received' | null;
  total_good_received?: number | null;
  total_at_vendor?: number | null;
  updated_at?: string | null;
  order_status?: string | null;
};

export async function revertFinishingEvent(payload: {
  receiptId?: string | null;
  stageMovementId?: string | null;
  reason?: string | null;
  doneBy?: string | null;
}): Promise<RevertFinishingEventResult> {
  const { data, error } = await supabase.rpc('revert_finishing_event_rpc', {
    p_receipt_id: payload.receiptId || null,
    p_stage_movement_id: payload.stageMovementId || null,
    p_reason: payload.reason?.trim() || null,
    p_done_by: payload.doneBy?.trim() || null,
  });

  if (error) throw error;
  invalidateCache('finishing_lots');
  invalidateCache('movements');
  invalidateCache('location_stock');
  return data as RevertFinishingEventResult;
}

export function groupFinishingLotsByAllocationId(
  lots: FinishingLotStatus[]
): Map<string, FinishingLotStatus[]> {
  const map = new Map<string, FinishingLotStatus[]>();
  for (const lot of lots) {
    if (!lot.allocation_id) continue;
    const list = map.get(lot.allocation_id);
    if (list) list.push(lot);
    else map.set(lot.allocation_id, [lot]);
  }
  return map;
}

export function groupFinishingLotsByBatchId(
  lots: FinishingLotStatus[]
): Map<string, FinishingLotStatus[]> {
  const map = new Map<string, FinishingLotStatus[]>();
  for (const lot of lots) {
    if (!lot.batch_id) continue;
    const list = map.get(lot.batch_id);
    if (list) list.push(lot);
    else map.set(lot.batch_id, [lot]);
  }
  return map;
}

export function summarizeCoatingAllocation(lots: FinishingLotStatus[] | undefined) {
  let qtySent = 0;
  let qtyStored = 0;
  let qtyStoredForwarded = 0;
  let qtyForwarded = 0;
  let qtyScrapped = 0;
  let qtyAtVendor = 0;
  const storedLocations: StoredLocationEntry[] = [];

  for (const lot of lots ?? []) {
    if (lot.process_type !== 'coating') continue;
    qtySent += lot.qty_sent;
    qtyStored += lot.qty_received_stored;
    qtyStoredForwarded += lot.qty_stored_forwarded;
    qtyForwarded += lot.qty_received_forwarded;
    qtyScrapped += lot.qty_scrapped;
    qtyAtVendor += lot.qty_at_vendor;
    storedLocations.push(...lot.stored_locations);
  }

  return {
    hasActiveHistory: qtySent > 0,
    qtySent,
    qtyStored,
    qtyForwarded,
    qtyScrapped,
    qtyAtVendor,
    qtyGoodReceived: qtyStored + qtyForwarded + qtyStoredForwarded,
    storedLocations,
  };
}
