import { supabase } from '../supabase';
import { fetchWithCache, CACHE_TTL } from '../cache';
import { getErrorMessage } from '../utils';
import { normalizeFollowUpItems, sortFollowUpSteps } from '@/views/follow-up/followUpUtils';
import { OptimisticConcurrencyError } from './vendor-portal';
import type {
  FollowUpStage,
  FollowUpStatus,
  OrderFollowUpStep,
  ProductionOrderWithFollowUp,
} from '../types/database';

export const FOLLOW_UP_STEP_CHUNK_SIZE = 40;
export const FOLLOW_UP_ARCHIVE_LIMIT = 100;

export type FetchOrdersWithFollowUpsOptions = {
  includeCompleted?: boolean;
  includeCancelled?: boolean;
  pinnedOrderId?: string;
};

function isActiveOrderStatus(status: ProductionOrderWithFollowUp['status']): boolean {
  return status === 'planning' || status === 'in_progress';
}

export async function fetchFollowUpStages(): Promise<FollowUpStage[]> {
  return fetchWithCache(
    'follow_up_stages',
    async () => {
      const { data, error } = await supabase
        .from('follow_up_stages')
        .select('*')
        .eq('is_active', true)
        .order('sort_order', { ascending: true });

      if (error) {
        throw new Error(getErrorMessage(error, 'Failed to load follow-up stages'));
      }

      return normalizeFollowUpItems((data ?? []) as FollowUpStage[]).sort((a, b) => {
        if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
        return a.step_key.localeCompare(b.step_key);
      });
    },
    CACHE_TTL.STAGES
  );
}

export async function fetchOrdersWithFollowUps(
  options: FetchOrdersWithFollowUpsOptions = {}
): Promise<ProductionOrderWithFollowUp[]> {
  const { includeCompleted = false, includeCancelled = false, pinnedOrderId } = options;

  // 1. Always fetch active orders separately so archive limits never drop active orders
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
          .limit(FOLLOW_UP_ARCHIVE_LIMIT)
      : Promise.resolve({ data: [], error: null });

  const [activeRes, archiveRes] = await Promise.all([activeQuery, archivePromise]);

  if (activeRes.error) {
    throw new Error(getErrorMessage(activeRes.error, 'Failed to load active production orders'));
  }
  if (archiveRes.error) {
    throw new Error(getErrorMessage(archiveRes.error, 'Failed to load archived production orders'));
  }

  const orderMap = new Map<string, ProductionOrderWithFollowUp>();
  for (const row of (activeRes.data ?? []) as ProductionOrderWithFollowUp[]) {
    orderMap.set(row.id, row);
  }
  for (const row of (archiveRes.data ?? []) as ProductionOrderWithFollowUp[]) {
    if (!orderMap.has(row.id)) {
      orderMap.set(row.id, row);
    }
  }

  // 2. Conditional pinnedOrderId fallback only if not already loaded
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
      const pinnedOrder = pinnedData as ProductionOrderWithFollowUp;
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

  // 4. Parallel chunked step fetching (<= 40 order IDs per query to stay safely under PostgREST 1000-row cap)
  const orderIds = mergedOrders.map((o) => o.id);
  const stepsByOrder = new Map<string, OrderFollowUpStep[]>();

  const chunks: string[][] = [];
  for (let i = 0; i < orderIds.length; i += FOLLOW_UP_STEP_CHUNK_SIZE) {
    chunks.push(orderIds.slice(i, i + FOLLOW_UP_STEP_CHUNK_SIZE));
  }

  const stepChunks = await Promise.all(
    chunks.map(async (chunk) => {
      const { data: stepRows, error: stepsErr } = await supabase
        .from('order_follow_up_steps')
        .select('*')
        .in('order_id', chunk)
        .order('sort_order', { ascending: true });

      if (stepsErr) {
        throw new Error(getErrorMessage(stepsErr, 'Failed to load follow-up steps'));
      }
      return (stepRows ?? []) as OrderFollowUpStep[];
    })
  );

  for (const stepRows of stepChunks) {
    for (const step of stepRows) {
      const existing = stepsByOrder.get(step.order_id);
      if (existing) {
        existing.push(step);
      } else {
        stepsByOrder.set(step.order_id, [step]);
      }
    }
  }

  return mergedOrders.map((order) => ({
    ...order,
    follow_up_steps: sortFollowUpSteps(stepsByOrder.get(order.id) ?? []),
  }));
}

export async function initOrderFollowUp(orderId: string): Promise<OrderFollowUpStep[]> {
  const { data, error } = await supabase.rpc('init_order_follow_up', {
    p_order_id: orderId,
  });

  if (error) {
    throw new Error(getErrorMessage(error, 'Failed to initialize order follow-up steps'));
  }

  return sortFollowUpSteps((data ?? []) as OrderFollowUpStep[]);
}

export async function updateFollowUpStep(
  stepId: string,
  payload: {
    status?: FollowUpStatus;
    custom_message?: string | null;
  },
  options?: { expectedUpdatedAt?: string | null }
): Promise<OrderFollowUpStep> {
  if (payload.status === undefined && payload.custom_message === undefined) {
    throw new Error('At least one field (status or custom_message) must be provided.');
  }

  const updatePayload: {
    status?: FollowUpStatus;
    custom_message?: string | null;
  } = {};

  if (payload.status !== undefined) {
    updatePayload.status = payload.status;
  }

  if (payload.custom_message !== undefined) {
    const trimmed = payload.custom_message === null ? null : payload.custom_message.trim();
    const normalized = trimmed && trimmed.length > 0 ? trimmed : null;
    if (normalized !== null && normalized.length > 1000) {
      throw new Error('Custom message cannot exceed 1000 characters.');
    }
    updatePayload.custom_message = normalized;
  }

  if (options?.expectedUpdatedAt) {
    const { data, error } = await supabase
      .from('order_follow_up_steps')
      .update(updatePayload)
      .eq('id', stepId)
      .eq('updated_at', options.expectedUpdatedAt)
      .select()
      .maybeSingle();

    if (error) {
      const errCode = (error as { code?: unknown }).code;
      if (errCode === 'PGRST116' || errCode === '42501' || errCode === 42501) {
        throw new Error(
          'Cannot update follow-up step: this order may be archived (completed/cancelled), or your account lacks active Admin / Procurement Officer permissions.'
        );
      }
      throw new Error(getErrorMessage(error, 'Failed to update follow-up step'));
    }

    if (!data) {
      throw new OptimisticConcurrencyError();
    }
    return data as OrderFollowUpStep;
  }

  const { data, error } = await supabase
    .from('order_follow_up_steps')
    .update(updatePayload)
    .eq('id', stepId)
    .select()
    .single();

  if (error) {
    const errCode = (error as { code?: unknown }).code;
    if (errCode === 'PGRST116' || errCode === '42501' || errCode === 42501) {
      throw new Error(
        'Cannot update follow-up step: this order may be archived (completed/cancelled), or your account lacks active Admin / Procurement Officer permissions.'
      );
    }
    throw new Error(getErrorMessage(error, 'Failed to update follow-up step'));
  }

  return data as OrderFollowUpStep;
}

export async function fetchFollowUpStepById(stepId: string): Promise<OrderFollowUpStep | null> {
  const { data, error } = await supabase
    .from('order_follow_up_steps')
    .select('*')
    .eq('id', stepId)
    .maybeSingle();
  if (error) throw error;
  return (data as OrderFollowUpStep | null) ?? null;
}
