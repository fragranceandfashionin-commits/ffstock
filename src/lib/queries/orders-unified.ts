import { supabase } from '../supabase';
import { getErrorMessage } from '../utils';
import { sortAllocations } from '@/views/orders/orderBomUtils';
import { sortFollowUpSteps } from '@/views/follow-up/followUpUtils';
import { sortBatchDetails } from '@/views/orders/orderContextualSections';
import type {
  MaterialAllocation,
  OrderBatchDetail,
  OrderFollowUpStep,
  ProductionOrder,
  Client,
  UnifiedProductionOrder,
} from '../types/database';

export const UNIFIED_ORDER_CHUNK_SIZE = 40;
export const UNIFIED_ORDER_ARCHIVE_LIMIT = 100;

export type FetchUnifiedOrdersOptions = {
  includeCompleted?: boolean;
  includeCancelled?: boolean;
  pinnedOrderId?: string;
};

type RawOrderRow = ProductionOrder & { client: Client | null };

function isActiveOrderStatus(status: ProductionOrder['status']): boolean {
  return status === 'planning' || status === 'in_progress';
}

export async function fetchUnifiedOrders(
  options: FetchUnifiedOrdersOptions = {}
): Promise<UnifiedProductionOrder[]> {
  const { includeCompleted = false, includeCancelled = false, pinnedOrderId } = options;

  // 1. Always fetch all active orders separately so archive limits never drop active work
  const activeQuery = supabase
    .from('production_orders')
    .select('*, client:clients(*)')
    .in('status', ['planning', 'in_progress'])
    .order('created_at', { ascending: false });

  const archiveStatuses: Array<'completed' | 'cancelled'> = [];
  if (includeCompleted) archiveStatuses.push('completed');
  if (includeCancelled) archiveStatuses.push('cancelled');

  const archivePromise =
    archiveStatuses.length > 0
      ? supabase
          .from('production_orders')
          .select('*, client:clients(*)')
          .in('status', archiveStatuses)
          .order('created_at', { ascending: false })
          .limit(UNIFIED_ORDER_ARCHIVE_LIMIT)
      : Promise.resolve({ data: [], error: null });

  const [activeRes, archiveRes] = await Promise.all([activeQuery, archivePromise]);

  if (activeRes.error) {
    throw new Error(getErrorMessage(activeRes.error, 'Failed to load active production orders'));
  }
  if (archiveRes.error) {
    throw new Error(getErrorMessage(archiveRes.error, 'Failed to load archived production orders'));
  }

  const orderMap = new Map<string, RawOrderRow>();
  for (const row of (activeRes.data ?? []) as RawOrderRow[]) {
    orderMap.set(row.id, row);
  }
  for (const row of (archiveRes.data ?? []) as RawOrderRow[]) {
    if (!orderMap.has(row.id)) {
      orderMap.set(row.id, row);
    }
  }

  // 2. Conditional pinnedOrderId fallback if deep-linked order isn't already loaded
  if (pinnedOrderId && !orderMap.has(pinnedOrderId)) {
    const { data: pinnedData, error: pinnedErr } = await supabase
      .from('production_orders')
      .select('*, client:clients(*)')
      .eq('id', pinnedOrderId)
      .maybeSingle();

    if (pinnedErr) {
      throw new Error(getErrorMessage(pinnedErr, 'Failed to load requested production order'));
    }
    if (pinnedData) {
      const pinnedOrder = pinnedData as RawOrderRow;
      orderMap.set(pinnedOrder.id, pinnedOrder);
    }
  }

  // 3. Deterministic sort: active orders first (created_at DESC), then archived (created_at DESC)
  const mergedOrders = Array.from(orderMap.values()).sort((a, b) => {
    const aActive = isActiveOrderStatus(a.status);
    const bActive = isActiveOrderStatus(b.status);
    if (aActive !== bActive) return aActive ? -1 : 1;

    const aTime = Date.parse(a.created_at) || 0;
    const bTime = Date.parse(b.created_at) || 0;
    if (bTime !== aTime) return bTime - aTime;
    return b.order_no.localeCompare(a.order_no);
  });

  if (mergedOrders.length === 0) {
    return [];
  }

function isMissingBatchDetailsTableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: unknown; message?: unknown };
  const code = typeof errObj.code === 'string' ? errObj.code : '';
  const msg = typeof errObj.message === 'string' ? errObj.message : '';
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    msg.includes('order_batch_details') && (msg.includes('Could not find') || msg.includes('does not exist'))
  );
}

  // 4. Chunked child fetching (<= 40 order IDs per call to stay safely under PostgREST 1,000-row cap)
  const orderIds = mergedOrders.map((o) => o.id);
  const allocsByOrder = new Map<string, MaterialAllocation[]>();
  const stepsByOrder = new Map<string, OrderFollowUpStep[]>();
  const batchesByOrder = new Map<string, OrderBatchDetail[]>();

  for (let i = 0; i < orderIds.length; i += UNIFIED_ORDER_CHUNK_SIZE) {
    const chunk = orderIds.slice(i, i + UNIFIED_ORDER_CHUNK_SIZE);

    const [allocRes, stepsRes, batchRes] = await Promise.all([
      supabase
        .from('material_allocations')
        .select('*, inward_batch:inward_batches!inward_batch_id(id, batch_no, location)')
        .in('order_id', chunk)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true }),
      supabase
        .from('order_follow_up_steps')
        .select('*')
        .in('order_id', chunk)
        .order('sort_order', { ascending: true }),
      supabase
        .from('order_batch_details')
        .select('*')
        .in('order_id', chunk)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true }),
    ]);

    if (allocRes.error) {
      throw new Error(getErrorMessage(allocRes.error, 'Failed to load order BOM allocations'));
    }
    if (stepsRes.error) {
      throw new Error(getErrorMessage(stepsRes.error, 'Failed to load order follow-up steps'));
    }
    if (batchRes.error && !isMissingBatchDetailsTableError(batchRes.error)) {
      throw new Error(getErrorMessage(batchRes.error, 'Failed to load order batch details'));
    }

    for (const alloc of (allocRes.data ?? []) as MaterialAllocation[]) {
      const existing = allocsByOrder.get(alloc.order_id);
      if (existing) existing.push(alloc);
      else allocsByOrder.set(alloc.order_id, [alloc]);
    }

    for (const step of (stepsRes.data ?? []) as OrderFollowUpStep[]) {
      const existing = stepsByOrder.get(step.order_id);
      if (existing) existing.push(step);
      else stepsByOrder.set(step.order_id, [step]);
    }

    if (!batchRes.error) {
      for (const bd of (batchRes.data ?? []) as OrderBatchDetail[]) {
        const existing = batchesByOrder.get(bd.order_id);
        if (existing) existing.push(bd);
        else batchesByOrder.set(bd.order_id, [bd]);
      }
    }
  }

  return mergedOrders.map((order) => ({
    ...order,
    material_allocations: sortAllocations(allocsByOrder.get(order.id) ?? []),
    follow_up_steps: sortFollowUpSteps(stepsByOrder.get(order.id) ?? []),
    batch_details: sortBatchDetails(batchesByOrder.get(order.id) ?? []),
  }));
}
