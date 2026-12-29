import { supabase } from '../supabase';
import { buildCompactIdListKey, fetchWithCache, invalidateCache, CACHE_TTL } from '../cache';
import type { Dispatch } from '../types/database';
import { getTodayDateString } from '../utils';
import {
  fetchPagedRows,
  resilientInsert,
  resilientBatchInsert,
  normalizeRawDispatchRecord,
} from './core';
import type { BatchSplit } from './movements';

export async function insertDispatch(payload: {
  batch_id: string;
  customer_name: string;
  invoice_no: string;
  qty: number;
  dispatched_on?: string;
  variant_name?: string | null;
  color?: string | null;
  printing_design?: string | null;
  cap_name?: string | null;
  atomizer_name?: string | null;
  box_name?: string | null;
  box_item_id?: string | null;
  product_specs?: string | null;
}) {
  const fullPayload: Record<string, unknown> = {
    batch_id: payload.batch_id,
    customer_name: payload.customer_name.trim(),
    invoice_no: payload.invoice_no.trim(),
    qty: payload.qty,
    dispatched_on: payload.dispatched_on || getTodayDateString(),
    variant_name: payload.variant_name?.trim() || null,
    color: payload.color?.trim() || null,
    printing_design: payload.printing_design?.trim() || null,
    cap_name: payload.cap_name?.trim() || null,
    atomizer_name: payload.atomizer_name?.trim() || null,
    box_name: payload.box_name?.trim() || null,
    box_item_id: payload.box_item_id || null,
    product_specs: payload.product_specs?.trim() || null,
  };

  const res = await resilientInsert(
    'dispatches',
    fullPayload,
    ['batch_id', 'customer_name', 'invoice_no', 'qty', 'dispatched_on']
  );

  if (res.error) {
    throw res.error;
  }
  invalidateCache('dispatches');
  invalidateCache('location_stock');
  return res.data;
}

export type VariantDispatchItem = {
  qty: number;
  variant_name?: string | null;
  color?: string | null;
  printing_design?: string | null;
  cap_name?: string | null;
  atomizer_name?: string | null;
  box_name?: string | null;
  box_item_id?: string | null;
  product_specs?: string | null;
};

/**
 * Inserts multiple variant dispatch records (e.g. 200 Ruby Red + 200 Emerald Green) in a coordinated atomic batch.
 */
export async function insertMultiVariantDispatches(payload: {
  batch_id: string;
  customer_name: string;
  invoice_no: string;
  dispatched_on?: string;
  variants: VariantDispatchItem[];
}) {
  const dispatchedOn = payload.dispatched_on || getTodayDateString();
  const validVariants = payload.variants.filter((v) => v.qty && v.qty > 0);
  if (validVariants.length === 0) return [];

  const dispatchRows = validVariants.map((v) => ({
    batch_id: payload.batch_id,
    customer_name: payload.customer_name.trim(),
    invoice_no: payload.invoice_no.trim(),
    qty: v.qty,
    dispatched_on: dispatchedOn,
    variant_name: v.variant_name?.trim() || null,
    color: v.color?.trim() || null,
    printing_design: v.printing_design?.trim() || null,
    cap_name: v.cap_name?.trim() || null,
    atomizer_name: v.atomizer_name?.trim() || null,
    box_name: v.box_name?.trim() || null,
    box_item_id: v.box_item_id || null,
    product_specs: v.product_specs?.trim() || null,
  }));

  const res = await resilientBatchInsert(
    'dispatches',
    dispatchRows,
    ['batch_id', 'customer_name', 'invoice_no', 'qty', 'dispatched_on']
  );

  if (res.error) {
    throw res.error;
  }
  invalidateCache('dispatches');
  invalidateCache('location_stock');
  return res.data;
}

export async function fetchDispatches(batchId?: string): Promise<Dispatch[]> {
  const cacheKey = batchId ? `dispatches_${batchId}` : 'dispatches';
  return fetchWithCache(cacheKey, async () => {
    const data = await fetchPagedRows<Record<string, unknown>>('dispatches', {
      select: '*',
      order: [
        { column: 'dispatched_on', ascending: false },
        { column: 'created_at', ascending: false },
        { column: 'id', ascending: false },
      ],
      ...(batchId ? { eq: { column: 'batch_id', value: batchId } } : {}),
    });
    return data.map((d) => normalizeRawDispatchRecord(d)) as Dispatch[];
  }, CACHE_TTL.SHORT);
}

export async function fetchDispatchesForBatches(batchIds: string[]): Promise<Dispatch[]> {
  if (!batchIds || batchIds.length === 0) return [];
  const uniqueIds = Array.from(new Set(batchIds)).sort();
  const cacheKey = buildCompactIdListKey('dispatches_batches_', uniqueIds);

  return fetchWithCache(cacheKey, async () => {
    const CHUNK_SIZE = 100;
    const chunks: string[][] = [];
    for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
      chunks.push(uniqueIds.slice(i, i + CHUNK_SIZE));
    }

    const results = await Promise.all(
      chunks.map(async (chunk) => {
        const { data, error } = await supabase
          .from('dispatches')
          .select('*')
          .in('batch_id', chunk)
          .order('dispatched_on', { ascending: false })
          .order('created_at', { ascending: false })
          .order('id', { ascending: false });
        if (error) throw error;
        return (data ?? []) as Record<string, unknown>[];
      })
    );
    return results.flat().map((d) => normalizeRawDispatchRecord(d)) as Dispatch[];
  }, CACHE_TTL.SHORT);
}

export async function insertMultiBatchDispatches(payload: {
  splits: BatchSplit[];
  customer_name: string;
  invoice_no: string;
  dispatched_on?: string;
  variant_name?: string | null;
  color?: string | null;
  printing_design?: string | null;
  cap_name?: string | null;
  atomizer_name?: string | null;
  box_name?: string | null;
  box_item_id?: string | null;
  product_specs?: string | null;
}) {
  const dispatchedOn = payload.dispatched_on || getTodayDateString();

  // 1. Try atomic PostgreSQL RPC with deterministic batch/box locks
  const { data: rpcData, error: rpcError } = await supabase.rpc('execute_multi_batch_dispatch', {
    p_batch_splits: payload.splits.map((s) => ({ batch_id: s.batch_id, qty: s.qty })),
    p_customer_name: payload.customer_name.trim(),
    p_invoice_no: payload.invoice_no.trim(),
    p_dispatched_on: dispatchedOn,
    p_variant_name: payload.variant_name?.trim() || null,
    p_color: payload.color?.trim() || null,
    p_printing_design: payload.printing_design?.trim() || null,
    p_cap_name: payload.cap_name?.trim() || null,
    p_atomizer_name: payload.atomizer_name?.trim() || null,
    p_box_name: payload.box_name?.trim() || null,
    p_box_item_id: payload.box_item_id || null,
    p_product_specs: payload.product_specs?.trim() || null,
  });

  if (!rpcError && rpcData) {
    invalidateCache('dispatches');
    invalidateCache('location_stock');
    return rpcData;
  }

  if (rpcError) {
    const code = (rpcError as { code?: string }).code || '';
    const msg = ((rpcError as { message?: string }).message || '').toLowerCase();
    const isMissingRpc =
      code === 'PGRST202' ||
      code === '42883' ||
      msg.includes('could not find the function') ||
      msg.includes('function public.execute_multi_batch_dispatch');
    if (!isMissingRpc) {
      throw rpcError;
    }
  }

  // 2. Fallback to resilientBatchInsert if migration is not yet applied
  const dispatchRows = payload.splits.map((s) => ({
    batch_id: s.batch_id,
    customer_name: payload.customer_name.trim(),
    invoice_no: payload.invoice_no.trim(),
    qty: s.qty,
    dispatched_on: dispatchedOn,
    variant_name: payload.variant_name?.trim() || null,
    color: payload.color?.trim() || null,
    printing_design: payload.printing_design?.trim() || null,
    cap_name: payload.cap_name?.trim() || null,
    atomizer_name: payload.atomizer_name?.trim() || null,
    box_name: payload.box_name?.trim() || null,
    box_item_id: payload.box_item_id || null,
    product_specs: payload.product_specs?.trim() || null,
  }));

  const res = await resilientBatchInsert(
    'dispatches',
    dispatchRows,
    ['batch_id', 'customer_name', 'invoice_no', 'qty', 'dispatched_on']
  );

  if (res.error) throw res.error;
  invalidateCache('dispatches');
  invalidateCache('location_stock');
  return res.data;
}

