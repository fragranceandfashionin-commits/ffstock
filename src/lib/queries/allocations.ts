import { supabase } from '../supabase';
import { buildCompactIdListKey, fetchWithCache, invalidateCache, CACHE_TTL } from '../cache';
import type { BatchAllocation, BatchAllocationWithRelations, BatchWithRelations, Item } from '../types/database';
import { getTodayDateString } from '../utils';
import { fetchPagedRows } from './core';
import { fetchBatches } from './batches';

/**
 * Executes an atomic stock allocation from one batch to another.
 */
export async function allocateStockBetweenBatches(payload: {
  source_batch_id: string;
  destination_batch_id: string;
  qty: number;
  allocation_type?: string;
  item_id?: string | null;
  remarks?: string | null;
  allocated_by?: string | null;
  allocated_on?: string;
}): Promise<{
  allocation_id: string;
  source_batch_id: string;
  source_batch_no: string;
  destination_batch_id: string;
  destination_batch_no: string;
  qty_allocated: number;
  source_new_raw_qty: number;
  destination_new_raw_qty: number;
  allocated_on: string;
}> {
  // 1. Try atomic database RPC
  const { data, error } = await supabase.rpc('allocate_stock_between_batches', {
    p_source_batch_id: payload.source_batch_id,
    p_destination_batch_id: payload.destination_batch_id,
    p_qty: payload.qty,
    p_allocation_type: payload.allocation_type || 'primary',
    p_item_id: payload.item_id || null,
    p_remarks: payload.remarks?.trim() || null,
    p_allocated_by: payload.allocated_by?.trim() || null,
    p_allocated_on: payload.allocated_on || getTodayDateString(),
  });

  if (!error && data) {
    invalidateCache('allocations');
    invalidateCache('batches');
    return data as {
      allocation_id: string;
      source_batch_id: string;
      source_batch_no: string;
      destination_batch_id: string;
      destination_batch_no: string;
      qty_allocated: number;
      source_new_raw_qty: number;
      destination_new_raw_qty: number;
      allocated_on: string;
    };
  }

  if (error && error.code !== 'PGRST202') {
    throw error;
  }

  // 2. Fallback: direct table insert
  const { data: insertData, error: insertError } = await supabase
    .from('batch_allocations')
    .insert({
      source_batch_id: payload.source_batch_id,
      destination_batch_id: payload.destination_batch_id,
      qty: payload.qty,
      allocation_type: payload.allocation_type || 'primary',
      item_id: payload.item_id || null,
      remarks: payload.remarks?.trim() || null,
      allocated_by: payload.allocated_by?.trim() || null,
      allocated_on: payload.allocated_on || getTodayDateString(),
    })
    .select('id')
    .single();

  if (insertError) throw insertError;
  invalidateCache('allocations');
  invalidateCache('batches');

  return {
    allocation_id: insertData?.id || '',
    source_batch_id: payload.source_batch_id,
    source_batch_no: '',
    destination_batch_id: payload.destination_batch_id,
    destination_batch_no: '',
    qty_allocated: payload.qty,
    source_new_raw_qty: 0,
    destination_new_raw_qty: 0,
    allocated_on: payload.allocated_on || getTodayDateString(),
  };
}

/**
 * Fetches all stock allocations, optionally filtered by a specific batch (source or destination).
 */
export async function fetchBatchAllocations(
  batchId?: string,
  preloadedBatches?: BatchWithRelations[]
): Promise<BatchAllocationWithRelations[]> {
  const cacheKey = batchId ? `allocations_${batchId}` : 'allocations';
  return fetchWithCache(cacheKey, async () => {
    try {
      let data: Array<BatchAllocation & { item: Item | null }>;
      if (batchId) {
        const res = await supabase
          .from('batch_allocations')
          .select('*, item:items(*)')
          .or(`source_batch_id.eq.${batchId},destination_batch_id.eq.${batchId}`)
          .order('allocated_on', { ascending: false })
          .order('created_at', { ascending: false });
        if (res.error) {
          if (res.error.code === 'PGRST205' || res.error.code === '42P01') return [];
          throw res.error;
        }
        data = (res.data ?? []) as Array<BatchAllocation & { item: Item | null }>;
      } else {
        try {
          data = await fetchPagedRows<BatchAllocation & { item: Item | null }>('batch_allocations', {
            select: '*, item:items(*)',
            order: [
              { column: 'allocated_on', ascending: false },
              { column: 'created_at', ascending: false },
              { column: 'id', ascending: false },
            ],
          });
        } catch (err: unknown) {
          const code = err && typeof err === 'object' ? (err as { code?: string }).code : undefined;
          if (code === 'PGRST205' || code === '42P01') return [];
          throw err;
        }
      }

      if (!data || data.length === 0) return [];

      const batches = preloadedBatches ?? (await fetchBatches().catch(() => []));
      const batchMap = new Map(batches.map((b) => [b.id, b]));

      return data.map((alloc) => ({
        ...alloc,
        source_batch: batchMap.get(alloc.source_batch_id) || null,
        destination_batch: batchMap.get(alloc.destination_batch_id) || null,
      }));
    } catch (err) {
      console.warn('Failed to fetch batch allocations:', err);
      return [];
    }
  }, CACHE_TTL.SHORT);
}

export async function fetchAllocationsForBatches(
  batchIds: string[],
  preloadedBatches?: BatchWithRelations[]
): Promise<BatchAllocationWithRelations[]> {
  if (!batchIds || batchIds.length === 0) return [];
  const uniqueIds = Array.from(new Set(batchIds)).sort();
  const cacheKey = buildCompactIdListKey('allocations_batches_', uniqueIds);

  return fetchWithCache(cacheKey, async () => {
    try {
      const CHUNK_SIZE = 50;
      const chunks: string[][] = [];
      for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
        chunks.push(uniqueIds.slice(i, i + CHUNK_SIZE));
      }

      const rawLists = await Promise.all(
        chunks.map(async (chunk) => {
          const idList = chunk.join(',');
          const res = await supabase
            .from('batch_allocations')
            .select('*, item:items(*)')
            .or(`source_batch_id.in.(${idList}),destination_batch_id.in.(${idList})`)
            .order('allocated_on', { ascending: false })
            .order('created_at', { ascending: false });
          if (res.error) {
            if (res.error.code === 'PGRST205' || res.error.code === '42P01') return [];
            throw res.error;
          }
          return (res.data ?? []) as Array<BatchAllocation & { item: Item | null }>;
        })
      );

      const deduped = new Map<string, BatchAllocation & { item: Item | null }>();
      for (const row of rawLists.flat()) {
        deduped.set(row.id, row);
      }
      if (deduped.size === 0) return [];

      const batches = preloadedBatches ?? (await fetchBatches().catch(() => []));
      const batchMap = new Map(batches.map((b) => [b.id, b]));

      return Array.from(deduped.values()).map((alloc) => ({
        ...alloc,
        source_batch: batchMap.get(alloc.source_batch_id) || null,
        destination_batch: batchMap.get(alloc.destination_batch_id) || null,
      }));
    } catch (err) {
      console.warn('Failed to fetch batch allocations for batches:', err);
      return [];
    }
  }, CACHE_TTL.SHORT);
}

export async function reverseBatchAllocation(payload: {
  allocationId: string;
  reversedBy?: string;
  reason?: string;
}): Promise<string> {
  const { data, error } = await supabase.rpc('reverse_batch_allocation', {
    p_allocation_id: payload.allocationId,
    p_reversed_by: payload.reversedBy || null,
    p_reason: payload.reason || null,
  });
  if (error) throw error;
  invalidateCache('allocations');
  invalidateCache('batches');
  return data as string;
}
