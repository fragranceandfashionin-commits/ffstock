/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  FOLLOW_UP_ARCHIVE_LIMIT,
  FOLLOW_UP_STEP_CHUNK_SIZE,
  fetchFollowUpStages,
  fetchOrdersWithFollowUps,
  initOrderFollowUp,
  updateFollowUpStep,
} from '../queries/follow-up';
import { supabase } from '../supabase';
import type { OrderFollowUpStep, ProductionOrderWithFollowUp } from '../types/database';

vi.mock('../supabase', () => ({
  supabase: {
    rpc: vi.fn(),
    from: vi.fn(),
  },
}));

vi.mock('../cache', () => ({
  fetchWithCache: vi.fn((_key, fn) => fn()),
  invalidateCache: vi.fn(),
  CACHE_TTL: { SHORT: 1000, STAGES: 5000 },
}));

function makeOrder(
  id: string,
  overrides: Partial<ProductionOrderWithFollowUp> = {}
): ProductionOrderWithFollowUp {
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

function makeStep(orderId: string, sortOrder: number): OrderFollowUpStep {
  return {
    id: `step-${orderId}-${sortOrder}`,
    order_id: orderId,
    step_key: `step_${sortOrder}`,
    label: `Step ${sortOrder}`,
    group_name: 'Order & Box Keyline',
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

describe('follow-up query layer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('fetchFollowUpStages', () => {
    it('fetches active follow-up stages sorted by sort_order', async () => {
      const mockStages = [
        {
          id: 'st-1',
          step_key: 'order_confirmed',
          label: 'Order Confirmed',
          group_name: 'Order & Box Keyline',
          sort_order: 1,
          party_type: 'client',
          is_active: true,
          created_at: '2026-11-30T00:00:00Z',
        },
      ];

      const chain: any = {};
      chain.select = vi.fn().mockReturnValue(chain);
      chain.eq = vi.fn().mockReturnValue(chain);
      chain.order = vi.fn().mockResolvedValue({ data: mockStages, error: null });
      (supabase.from as any).mockReturnValue(chain);

      const stages = await fetchFollowUpStages();
      expect(supabase.from).toHaveBeenCalledWith('follow_up_stages');
      expect(chain.eq).toHaveBeenCalledWith('is_active', true);
      expect(chain.order).toHaveBeenCalledWith('sort_order', { ascending: true });
      expect(stages).toEqual(mockStages);
    });

    it('filters out all deprecated step keys and normalizes sort_order', async () => {
      const mockStages = [
        {
          id: 'st-1',
          step_key: 'order_confirmed',
          label: 'Order Confirmed',
          group_name: 'Order Confirmation',
          sort_order: 1,
          party_type: 'client',
          is_active: true,
          created_at: '2026-11-30T00:00:00Z',
        },
        {
          id: 'st-5',
          step_key: 'box_order_status',
          label: 'Box Order Status',
          group_name: 'Box & Bottle Orders',
          sort_order: 5,
          party_type: 'vendor',
          is_active: true,
          created_at: '2026-11-30T00:00:00Z',
        },
        {
          id: 'st-6',
          step_key: 'bottle_order_status',
          label: 'Bottle Order Status',
          group_name: 'Box & Bottle Orders',
          sort_order: 6,
          party_type: 'vendor',
          is_active: true,
          created_at: '2026-11-30T00:00:00Z',
        },
        {
          id: 'st-7',
          step_key: 'bottle_colour_approval',
          label: 'Bottle Colour Approval',
          group_name: 'Bottles & Bottle Finish',
          sort_order: 7,
          party_type: 'client',
          is_active: true,
          created_at: '2026-11-30T00:00:00Z',
        },
        {
          id: 'st-10',
          step_key: 'cap_status',
          label: 'Cap Status',
          group_name: 'Caps, Cards & Stickers',
          sort_order: 10,
          party_type: 'vendor',
          is_active: true,
          created_at: '2026-11-30T00:00:00Z',
        },
        {
          id: 'st-13',
          step_key: 'sticker_order_status',
          label: 'Sticker Order Status',
          group_name: 'Caps, Cards & Stickers',
          sort_order: 13,
          party_type: 'vendor',
          is_active: true,
          created_at: '2026-11-30T00:00:00Z',
        },
      ];

      const chain: any = {};
      chain.select = vi.fn().mockReturnValue(chain);
      chain.eq = vi.fn().mockReturnValue(chain);
      chain.order = vi.fn().mockResolvedValue({ data: mockStages, error: null });
      (supabase.from as any).mockReturnValue(chain);

      const stages = await fetchFollowUpStages();
      expect(stages.map((s) => [s.step_key, s.sort_order])).toEqual([
        ['order_confirmed', 1],
        ['bottle_colour_approval', 5],
      ]);
    });

    it('propagates PGRST205 migration errors clearly', async () => {
      const chain: any = {};
      chain.select = vi.fn().mockReturnValue(chain);
      chain.eq = vi.fn().mockReturnValue(chain);
      chain.order = vi.fn().mockResolvedValue({
        data: null,
        error: { code: 'PGRST205', message: "Could not find table 'follow_up_stages'" },
      });
      (supabase.from as any).mockReturnValue(chain);

      await expect(fetchFollowUpStages()).rejects.toThrow('20261130000000_add_order_follow_ups.sql');
    });
  });

  describe('fetchOrdersWithFollowUps', () => {
    it('short-circuits and returns empty array without calling .in() when no orders exist', async () => {
      const orderChain: any = {};
      orderChain.select = vi.fn().mockReturnValue(orderChain);
      orderChain.in = vi.fn().mockReturnValue(orderChain);
      orderChain.order = vi.fn().mockResolvedValue({ data: [], error: null });
      (supabase.from as any).mockReturnValue(orderChain);

      const res = await fetchOrdersWithFollowUps();
      expect(res).toEqual([]);
      expect(supabase.from).toHaveBeenCalledTimes(1);
      expect(supabase.from).toHaveBeenCalledWith('production_orders');
    });

    it('chunks order_follow_up_steps queries at 40 orders per batch', async () => {
      expect(FOLLOW_UP_STEP_CHUNK_SIZE).toBe(40);
      const orders = Array.from({ length: 85 }, (_, i) =>
        makeOrder(`ord-${String(i + 1).padStart(3, '0')}`, {
          created_at: `2026-11-${String((i % 28) + 1).padStart(2, '0')}T10:00:00Z`,
        })
      );

      const stepInCalls: string[][] = [];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'production_orders') {
          const chain: any = {};
          chain.select = vi.fn().mockReturnValue(chain);
          chain.in = vi.fn().mockReturnValue(chain);
          chain.order = vi.fn().mockResolvedValue({ data: orders, error: null });
          return chain;
        }
        if (table === 'order_follow_up_steps') {
          let currentChunk: string[] = [];
          const chain: any = {};
          chain.select = vi.fn().mockReturnValue(chain);
          chain.in = vi.fn((_col: string, ids: string[]) => {
            currentChunk = ids;
            stepInCalls.push(ids);
            return chain;
          });
          chain.order = vi.fn(async () => ({
            data: currentChunk.map((id) => makeStep(id, 1)),
            error: null,
          }));
          return chain;
        }
        throw new Error(`Unexpected table ${table}`);
      });

      const res = await fetchOrdersWithFollowUps();
      expect(res).toHaveLength(85);
      expect(stepInCalls).toHaveLength(3);
      expect(stepInCalls[0]).toHaveLength(40);
      expect(stepInCalls[1]).toHaveLength(40);
      expect(stepInCalls[2]).toHaveLength(5);
      expect(res[0].follow_up_steps).toHaveLength(1);
    });

    it('separates active orders from archive limit(100), handles includeCancelled, and sorts active first', async () => {
      const activeOrder = makeOrder('active-1', {
        status: 'in_progress',
        created_at: '2026-11-10T10:00:00Z',
      });
      const completedOrder = makeOrder('comp-1', {
        status: 'completed',
        created_at: '2026-11-29T10:00:00Z',
      });
      const cancelledOrder = makeOrder('canc-1', {
        status: 'cancelled',
        created_at: '2026-11-28T10:00:00Z',
      });

      const orderQueries: Array<{ statuses: string[]; limitCalled: number | null }> = [];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'production_orders') {
          const state = { statuses: [] as string[], limitCalled: null as number | null };
          const chain: any = {};
          chain.select = vi.fn().mockReturnValue(chain);
          chain.in = vi.fn((_col: string, statuses: string[]) => {
            state.statuses = statuses;
            return chain;
          });
          chain.order = vi.fn().mockImplementation(() => {
            if (state.statuses.includes('planning')) {
              orderQueries.push(state);
              return Promise.resolve({ data: [activeOrder], error: null });
            }
            return chain;
          });
          chain.limit = vi.fn((n: number) => {
            state.limitCalled = n;
            orderQueries.push(state);
            return Promise.resolve({ data: [completedOrder, cancelledOrder], error: null });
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
        throw new Error(`Unexpected table ${table}`);
      });

      const res = await fetchOrdersWithFollowUps({
        includeCompleted: true,
        includeCancelled: true,
      });

      expect(orderQueries).toHaveLength(2);
      expect(orderQueries[0].statuses).toEqual(['planning', 'in_progress']);
      expect(orderQueries[1].statuses).toEqual(['completed', 'cancelled']);
      expect(orderQueries[1].limitCalled).toBe(FOLLOW_UP_ARCHIVE_LIMIT);
      // Active order must come first despite older created_at than archived orders
      expect(res.map((o) => o.id)).toEqual(['active-1', 'comp-1', 'canc-1']);
    });

    it('queries pinnedOrderId conditionally only when missing and handles deleted pinned order cleanly', async () => {
      const activeOrder = makeOrder('active-1');
      let maybeSingleCalls = 0;

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'production_orders') {
          const chain: any = {};
          chain.select = vi.fn().mockReturnValue(chain);
          chain.in = vi.fn().mockReturnValue(chain);
          chain.eq = vi.fn().mockReturnValue(chain);
          chain.order = vi.fn().mockResolvedValue({ data: [activeOrder], error: null });
          chain.maybeSingle = vi.fn(() => {
            maybeSingleCalls += 1;
            return Promise.resolve({ data: null, error: null });
          });
          return chain;
        }
        const stepChain: any = {};
        stepChain.select = vi.fn().mockReturnValue(stepChain);
        stepChain.in = vi.fn().mockReturnValue(stepChain);
        stepChain.order = vi.fn().mockResolvedValue({ data: [], error: null });
        return stepChain;
      });

      // Already present -> no extra pinned query
      const resPresent = await fetchOrdersWithFollowUps({ pinnedOrderId: 'active-1' });
      expect(resPresent).toHaveLength(1);
      expect(maybeSingleCalls).toBe(0);

      // Missing/deleted -> queries maybeSingle once and does not throw
      const resDeleted = await fetchOrdersWithFollowUps({ pinnedOrderId: 'deleted-order' });
      expect(resDeleted).toHaveLength(1);
      expect(maybeSingleCalls).toBe(1);
    });

    it('deduplicates pinnedOrderId when returned alongside archive orders', async () => {
      const compOrder = makeOrder('comp-1', { status: 'completed' });

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'production_orders') {
          let isArchive = false;
          const chain: any = {};
          chain.select = vi.fn().mockReturnValue(chain);
          chain.in = vi.fn((_col: string, statuses: string[]) => {
            isArchive = statuses.includes('completed');
            return chain;
          });
          chain.order = vi.fn().mockImplementation(() => {
            if (!isArchive) return Promise.resolve({ data: [], error: null });
            return chain;
          });
          chain.limit = vi.fn().mockResolvedValue({ data: [compOrder], error: null });
          chain.eq = vi.fn().mockReturnValue(chain);
          chain.maybeSingle = vi.fn().mockResolvedValue({ data: compOrder, error: null });
          return chain;
        }
        const stepChain: any = {};
        stepChain.select = vi.fn().mockReturnValue(stepChain);
        stepChain.in = vi.fn().mockReturnValue(stepChain);
        stepChain.order = vi.fn().mockResolvedValue({ data: [makeStep('comp-1', 1)], error: null });
        return stepChain;
      });

      const res = await fetchOrdersWithFollowUps({
        includeCompleted: true,
        pinnedOrderId: 'comp-1',
      });
      expect(res).toHaveLength(1);
      expect(res[0].id).toBe('comp-1');
    });
  });

  describe('initOrderFollowUp', () => {
    it('calls init_order_follow_up RPC and returns steps', async () => {
      const steps = [makeStep('ord-1', 1)];
      (supabase.rpc as any).mockResolvedValueOnce({ data: steps, error: null });

      const res = await initOrderFollowUp('ord-1');
      expect(supabase.rpc).toHaveBeenCalledWith('init_order_follow_up', { p_order_id: 'ord-1' });
      expect(res).toEqual(steps);
    });
  });

  describe('updateFollowUpStep', () => {
    it('rejects empty payloads and messages exceeding 1000 chars', async () => {
      await expect(updateFollowUpStep('step-1', {})).rejects.toThrow('At least one field');
      await expect(
        updateFollowUpStep('step-1', { custom_message: 'x'.repeat(1001) })
      ).rejects.toThrow('1000 characters');
    });

    it('trims custom_message, converts whitespace-only to null, and omits client updated_by', async () => {
      const savedStep = {
        ...makeStep('ord-1', 1),
        status: 'yes' as const,
        custom_message: null,
        updated_by: 'Procurement Officer',
      };

      let sentPayload: Record<string, unknown> | null = null;
      const chain: any = {};
      chain.update = vi.fn((payload: Record<string, unknown>) => {
        sentPayload = payload;
        return chain;
      });
      chain.eq = vi.fn().mockReturnValue(chain);
      chain.select = vi.fn().mockReturnValue(chain);
      chain.single = vi.fn().mockResolvedValue({ data: savedStep, error: null });
      (supabase.from as any).mockReturnValue(chain);

      const res = await updateFollowUpStep('step-1', {
        status: 'yes',
        custom_message: '   ',
      });

      expect(sentPayload).toEqual({
        status: 'yes',
        custom_message: null,
      });
      expect(sentPayload).not.toHaveProperty('updated_by');
      expect(sentPayload).not.toHaveProperty('updated_by_user_id');
      expect(res.updated_by).toBe('Procurement Officer');
    });

    it('trims valid custom_message surrounding whitespace before persisting', async () => {
      const savedStep = {
        ...makeStep('ord-1', 1),
        custom_message: 'Shade approved by party',
      };

      let sentPayload: Record<string, unknown> | null = null;
      const chain: any = {};
      chain.update = vi.fn((payload: Record<string, unknown>) => {
        sentPayload = payload;
        return chain;
      });
      chain.eq = vi.fn().mockReturnValue(chain);
      chain.select = vi.fn().mockReturnValue(chain);
      chain.single = vi.fn().mockResolvedValue({ data: savedStep, error: null });
      (supabase.from as any).mockReturnValue(chain);

      await updateFollowUpStep('step-1', {
        custom_message: '  Shade approved by party  ',
      });

      expect(sentPayload).toEqual({
        custom_message: 'Shade approved by party',
      });
    });

    it('translates PGRST116 and 42501 RLS rejections into actionable dual-cause messages', async () => {
      const chain: any = {};
      chain.update = vi.fn().mockReturnValue(chain);
      chain.eq = vi.fn().mockReturnValue(chain);
      chain.select = vi.fn().mockReturnValue(chain);
      chain.single = vi
        .fn()
        .mockResolvedValueOnce({ data: null, error: { code: 'PGRST116', message: '0 rows' } })
        .mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'permission denied' } });
      (supabase.from as any).mockReturnValue(chain);

      await expect(updateFollowUpStep('step-1', { status: 'yes' })).rejects.toThrow(
        'archived (completed/cancelled)'
      );
      await expect(updateFollowUpStep('step-1', { status: 'no' })).rejects.toThrow(
        'Admin / Procurement Officer'
      );
    });
  });
});
