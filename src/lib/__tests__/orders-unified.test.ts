/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  UNIFIED_ORDER_ARCHIVE_LIMIT,
  UNIFIED_ORDER_CHUNK_SIZE,
  checkOrdersSchemaReadiness,
  fetchUnifiedOrders,
} from '../queries/orders-unified';
import { supabase } from '../supabase';
import type {
  Client,
  MaterialAllocation,
  OrderBatchDetail,
  OrderFollowUpStep,
  ProductionOrder,
} from '../types/database';

vi.mock('../supabase', () => ({
  supabase: {
    from: vi.fn(),
  },
}));

function makeOrder(
  id: string,
  overrides: Partial<ProductionOrder & { client: Client | null }> = {}
): ProductionOrder & { client: Client | null } {
  return {
    id,
    order_no: `PO-2026-${id}`,
    client_id: 'client-1',
    product_name: 'Oud Royale',
    variants: ['50ml'],
    total_qty: 1000,
    due_date: '2026-12-15',
    status: 'planning',
    notes: null,
    completed_at: null,
    created_at: '2026-11-30T10:00:00Z',
    client: {
      id: 'client-1',
      name: 'Aarav',
      company_name: 'Aura Scents',
      email: null,
      phone: '9876543210',
      preferences: null,
      status: 'active',
      created_at: '2026-11-01T00:00:00Z',
    },
    ...overrides,
  };
}

function makeAlloc(orderId: string, sortOrder: number): MaterialAllocation {
  return {
    id: `alloc-${orderId}-${sortOrder}`,
    order_id: orderId,
    component_name: sortOrder === 1 ? 'Bottles' : 'Box',
    sort_order: sortOrder,
    source: 'vendor',
    description: null,
    vendor_id: null,
    stock_item_id: null,
    timeline: null,
    status: 'pending',
    received_at: null,
    remarks: null,
    created_at: '2026-11-30T10:00:00Z',
    inward_batch: null,
  };
}

function makeStep(orderId: string, sortOrder: number): OrderFollowUpStep {
  return {
    id: `step-${orderId}-${sortOrder}`,
    order_id: orderId,
    step_key: `step_${sortOrder}`,
    label: `Step ${sortOrder}`,
    group_name: 'Order Confirmation',
    sort_order: sortOrder,
    party_type: 'client',
    status: 'pending',
    custom_message: null,
    updated_by: null,
    updated_by_user_id: null,
    updated_at: '2026-11-30T10:00:00Z',
    created_at: '2026-11-30T10:00:00Z',
  };
}

function makeBatchDetail(orderId: string, sortOrder: number): OrderBatchDetail {
  return {
    id: `bd-${orderId}-${sortOrder}`,
    order_id: orderId,
    sort_order: sortOrder,
    fragrance_name: 'Royal Oud',
    party_name: 'Aarav',
    variants: [{ variant: '50ml', qty: 1000 }],
    total_qty: 1000,
    updated_by: null,
    updated_by_user_id: null,
    updated_at: '2026-11-30T10:00:00Z',
    created_at: '2026-11-30T10:00:00Z',
  };
}

describe('orders-unified query layer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('short-circuits cleanly when zero orders exist without querying child tables', async () => {
    const orderChain: any = {};
    orderChain.select = vi.fn().mockReturnValue(orderChain);
    orderChain.in = vi.fn().mockReturnValue(orderChain);
    orderChain.order = vi.fn().mockResolvedValue({ data: [], error: null });
    (supabase.from as any).mockReturnValue(orderChain);

    const res = await fetchUnifiedOrders();
    expect(res).toEqual([]);
    expect(supabase.from).toHaveBeenCalledTimes(1);
    expect(supabase.from).toHaveBeenCalledWith('production_orders');
  });

  it('chunks material_allocations, order_follow_up_steps, and order_batch_details in slices of 40 orders', async () => {
    const orders = Array.from({ length: 85 }, (_, idx) => makeOrder(`o-${idx + 1}`));
    const allocChunks: string[][] = [];
    const stepChunks: string[][] = [];
    const batchChunks: string[][] = [];

    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'production_orders') {
        const chain: any = {};
        chain.select = vi.fn().mockReturnValue(chain);
        chain.in = vi.fn().mockReturnValue(chain);
        chain.order = vi.fn().mockResolvedValue({ data: orders, error: null });
        return chain;
      }
      if (table === 'material_allocations') {
        let capturedChunk: string[] = [];
        let orderCalls = 0;
        const chain: any = {};
        chain.select = vi.fn().mockReturnValue(chain);
        chain.in = vi.fn((_col: string, chunk: string[]) => {
          capturedChunk = chunk;
          allocChunks.push(chunk);
          return chain;
        });
        chain.order = vi.fn(() => {
          orderCalls += 1;
          if (orderCalls >= 2) {
            return Promise.resolve({
              data: capturedChunk.map((id) => makeAlloc(id, 1)),
              error: null,
            });
          }
          return chain;
        });
        return chain;
      }
      if (table === 'order_follow_up_steps') {
        let capturedChunk: string[] = [];
        const chain: any = {};
        chain.select = vi.fn().mockReturnValue(chain);
        chain.in = vi.fn((_col: string, chunk: string[]) => {
          capturedChunk = chunk;
          stepChunks.push(chunk);
          return chain;
        });
        chain.order = vi.fn(() =>
          Promise.resolve({
            data: capturedChunk.map((id) => makeStep(id, 1)),
            error: null,
          })
        );
        return chain;
      }
      if (table === 'order_batch_details') {
        let capturedChunk: string[] = [];
        let orderCalls = 0;
        const chain: any = {};
        chain.select = vi.fn().mockReturnValue(chain);
        chain.in = vi.fn((_col: string, chunk: string[]) => {
          capturedChunk = chunk;
          batchChunks.push(chunk);
          return chain;
        });
        chain.order = vi.fn(() => {
          orderCalls += 1;
          if (orderCalls >= 2) {
            return Promise.resolve({
              data: capturedChunk.map((id) => makeBatchDetail(id, 1)),
              error: null,
            });
          }
          return chain;
        });
        return chain;
      }
      throw new Error(`Unexpected table ${table}`);
    });

    const result = await fetchUnifiedOrders();
    expect(UNIFIED_ORDER_CHUNK_SIZE).toBe(40);
    expect(result).toHaveLength(85);
    expect(allocChunks).toHaveLength(3);
    expect(stepChunks).toHaveLength(3);
    expect(batchChunks).toHaveLength(3);
    expect(allocChunks.map((c) => c.length)).toEqual([40, 40, 5]);
    expect(stepChunks.map((c) => c.length)).toEqual([40, 40, 5]);
    expect(batchChunks.map((c) => c.length)).toEqual([40, 40, 5]);
    expect(result[0].material_allocations).toHaveLength(1);
    expect(result[0].follow_up_steps).toHaveLength(1);
    expect(result[0].batch_details).toHaveLength(1);
  });

  it('falls back to empty batch_details when order_batch_details returns PGRST205', async () => {
    const activeOrd = makeOrder('act-pgrst');
    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'production_orders') {
        const chain: any = {};
        chain.select = vi.fn().mockReturnValue(chain);
        chain.in = vi.fn().mockReturnValue(chain);
        chain.order = vi.fn().mockResolvedValue({ data: [activeOrd], error: null });
        return chain;
      }
      if (table === 'material_allocations') {
        let orderCalls = 0;
        const chain: any = {};
        chain.select = vi.fn().mockReturnValue(chain);
        chain.in = vi.fn().mockReturnValue(chain);
        chain.order = vi.fn(() => {
          orderCalls += 1;
          return orderCalls >= 2 ? Promise.resolve({ data: [], error: null }) : chain;
        });
        return chain;
      }
      if (table === 'order_follow_up_steps') {
        const chain: any = {};
        chain.select = vi.fn().mockReturnValue(chain);
        chain.in = vi.fn().mockReturnValue(chain);
        chain.order = vi.fn().mockResolvedValue({ data: [], error: null });
        return chain;
      }
      if (table === 'order_batch_details') {
        let orderCalls = 0;
        const chain: any = {};
        chain.select = vi.fn().mockReturnValue(chain);
        chain.in = vi.fn().mockReturnValue(chain);
        chain.order = vi.fn(() => {
          orderCalls += 1;
          return orderCalls >= 2
            ? Promise.resolve({ data: null, error: { code: 'PGRST205', message: 'table missing' } })
            : chain;
        });
        return chain;
      }
      throw new Error(`Unexpected table ${table}`);
    });

    const result = await fetchUnifiedOrders();
    expect(result).toHaveLength(1);
    expect(result[0].batch_details).toEqual([]);
  });

  it('caps archive query at 100, deduplicates pinnedOrderId, and sorts active orders first', async () => {
    const activeOrd = makeOrder('act-1', { status: 'in_progress', created_at: '2026-11-28T10:00:00Z' });
    const archivedOrd = makeOrder('arch-1', { status: 'completed', created_at: '2026-11-29T10:00:00Z' });
    const pinnedOrd = makeOrder('pin-1', { status: 'cancelled', created_at: '2026-11-30T10:00:00Z' });

    let orderCallIdx = 0;
    let capturedLimit = 0;

    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'production_orders') {
        orderCallIdx += 1;
        const callNum = orderCallIdx;
        const chain: any = {};
        chain.select = vi.fn().mockReturnValue(chain);
        chain.in = vi.fn().mockReturnValue(chain);
        chain.eq = vi.fn().mockReturnValue(chain);
        chain.limit = vi.fn((lim: number) => {
          capturedLimit = lim;
          return Promise.resolve({ data: [archivedOrd], error: null });
        });
        chain.order = vi.fn(() => {
          if (callNum === 1) {
            return Promise.resolve({ data: [activeOrd], error: null });
          }
          return chain;
        });
        chain.maybeSingle = vi.fn().mockResolvedValue({ data: pinnedOrd, error: null });
        return chain;
      }
      if (table === 'material_allocations') {
        let orderCalls = 0;
        const chain: any = {};
        chain.select = vi.fn().mockReturnValue(chain);
        chain.in = vi.fn().mockReturnValue(chain);
        chain.order = vi.fn(() => {
          orderCalls += 1;
          return orderCalls >= 2
            ? Promise.resolve({ data: [makeAlloc('act-1', 1)], error: null })
            : chain;
        });
        return chain;
      }
      if (table === 'order_follow_up_steps') {
        const chain: any = {};
        chain.select = vi.fn().mockReturnValue(chain);
        chain.in = vi.fn().mockReturnValue(chain);
        chain.order = vi.fn().mockResolvedValue({ data: [makeStep('act-1', 1)], error: null });
        return chain;
      }
      if (table === 'order_batch_details') {
        let orderCalls = 0;
        const chain: any = {};
        chain.select = vi.fn().mockReturnValue(chain);
        chain.in = vi.fn().mockReturnValue(chain);
        chain.order = vi.fn(() => {
          orderCalls += 1;
          return orderCalls >= 2
            ? Promise.resolve({ data: [makeBatchDetail('act-1', 1)], error: null })
            : chain;
        });
        return chain;
      }
      throw new Error(`Unexpected table ${table}`);
    });

    const result = await fetchUnifiedOrders({
      includeCompleted: true,
      pinnedOrderId: 'pin-1',
    });

    expect(capturedLimit).toBe(UNIFIED_ORDER_ARCHIVE_LIMIT);
    expect(result.map((o) => o.id)).toEqual(['act-1', 'pin-1', 'arch-1']);
  });

  it('checkOrdersSchemaReadiness detects missing printing_details, order_date, and order_batch_details even with zero rows', async () => {
    const makeProbeChain = (err: unknown) => ({
      select: vi.fn().mockReturnValue({
        limit: vi.fn().mockResolvedValue({ data: [], error: err }),
      }),
    });

    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'material_allocations') {
        return makeProbeChain({ code: 'PGRST204', message: "Could not find the 'printing_details' column" });
      }
      if (table === 'production_orders') {
        return makeProbeChain({ code: '42703', message: 'column production_orders.order_date does not exist' });
      }
      if (table === 'order_batch_details') {
        return makeProbeChain({ code: 'PGRST205', message: "Could not find the table 'public.order_batch_details'" });
      }
      throw new Error(`Unexpected table ${table}`);
    });

    const missing = await checkOrdersSchemaReadiness();
    expect(missing).toEqual({
      missingPrintingDetails: true,
      missingOrderDate: true,
      missingBatchDetails: true,
    });

    (supabase.from as any).mockImplementation(() => makeProbeChain(null));
    const ready = await checkOrdersSchemaReadiness();
    expect(ready).toEqual({
      missingPrintingDetails: false,
      missingOrderDate: false,
      missingBatchDetails: false,
    });
  });
});
