import { describe, it, expect, vi, beforeEach } from 'vitest';

const { rpcMock, fromMock, resilientInsertMock, resilientBatchInsertMock } = vi.hoisted(() => ({
  rpcMock: vi.fn(),
  fromMock: vi.fn(),
  resilientInsertMock: vi.fn(),
  resilientBatchInsertMock: vi.fn(),
}));

vi.mock('../supabase', () => ({
  supabase: {
    rpc: (...args: unknown[]) => rpcMock(...args),
    from: (...args: unknown[]) => fromMock(...args),
  },
}));

vi.mock('../queries/core', async () => {
  const actual = await vi.importActual<typeof import('../queries/core')>('../queries/core');
  return {
    ...actual,
    resilientInsert: (...args: unknown[]) => resilientInsertMock(...args),
    resilientBatchInsert: (...args: unknown[]) => resilientBatchInsertMock(...args),
  };
});

import { invalidateCache } from '../cache';
import { fetchUsedBatchIds } from '../queries/batches';
import {
  insertMultiBatchStageMovement,
  insertMultiVariantStageMovements,
  insertSplitStageMovementAndScrap,
} from '../queries/movements';
import { insertMultiBatchDispatches } from '../queries/dispatches';
import { fetchGlobalSearchResults, sanitizeSearchPattern } from '../queries/search';

describe('Phase 2 & 3 query hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateCache();
  });

  describe('fetchUsedBatchIds', () => {
    it('always protects order-linked batches in material_allocations even when movements and dispatches are preloaded', async () => {
      fromMock.mockImplementation((table: string) => {
        const rows =
          table === 'material_allocations'
            ? [{ inward_batch_id: 'batch-linked-by-order' }]
            : [];
        const queryChain: Record<string, unknown> = {};
        queryChain.select = vi.fn(() => queryChain);
        queryChain.not = vi.fn(() => queryChain);
        queryChain.order = vi.fn(() => queryChain);
        queryChain.eq = vi.fn(() => queryChain);
        queryChain.range = vi.fn(() => queryChain);
        queryChain.then = (resolve: (val: unknown) => unknown) =>
          Promise.resolve({ data: rows, error: null }).then(resolve);
        return queryChain;
      });

      const used = await fetchUsedBatchIds({
        movements: [{ batch_id: 'batch-moved' }] as never,
        dispatches: [{ batch_id: 'batch-dispatched' }] as never,
      });

      expect(used.has('batch-moved')).toBe(true);
      expect(used.has('batch-dispatched')).toBe(true);
      expect(used.has('batch-linked-by-order')).toBe(true);
    });
  });

  describe('movements RPC error vs missing-RPC fallback', () => {
    it('propagates business/RBAC P0001 errors immediately instead of silently falling back', async () => {
      rpcMock.mockResolvedValue({
        data: null,
        error: { code: 'P0001', message: 'Insufficient stage balance' },
      });

      await expect(
        insertSplitStageMovementAndScrap({
          batch_id: 'b-1',
          from_stage_id: 's-1',
          to_stage_id: 's-2',
          qty_forward: 100,
          qty_scrapped: 0,
          scrap_reason: 'Defect',
          stages: [],
        })
      ).rejects.toMatchObject({ code: 'P0001' });

      expect(resilientInsertMock).not.toHaveBeenCalled();

      await expect(
        insertMultiBatchStageMovement({
          splits: [{ batch_id: 'b-1', batch_no: 'BAT-1', qty: 50 }],
          from_stage_id: 's-1',
          to_stage_id: 's-2',
          stages: [],
        })
      ).rejects.toMatchObject({ code: 'P0001' });

      expect(resilientBatchInsertMock).not.toHaveBeenCalled();

      await expect(
        insertMultiVariantStageMovements({
          batch_id: 'b-1',
          from_stage_id: 's-1',
          to_stage_id: 's-2',
          variants: [{ qty: 20, variant_name: 'Rose' }],
        })
      ).rejects.toMatchObject({ code: 'P0001' });
    });

    it('falls back only when the RPC function is genuinely missing (PGRST202)', async () => {
      rpcMock.mockResolvedValue({
        data: null,
        error: { code: 'PGRST202', message: 'Could not find the function public.execute_multi_batch_stage_movement' },
      });
      resilientInsertMock.mockResolvedValue({ data: { id: 'mv-1' }, error: null });

      const result = await insertMultiBatchStageMovement({
        splits: [{ batch_id: 'b-1', batch_no: 'BAT-1', qty: 50 }],
        from_stage_id: 's-1',
        to_stage_id: 's-2',
        stages: [],
      });

      expect(resilientInsertMock).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ success: true, movements: [{ id: 'mv-1' }] });
    });
  });

  describe('insertMultiBatchDispatches', () => {
    it('calls execute_multi_batch_dispatch first and throws P0001 stock errors without fallback', async () => {
      rpcMock.mockResolvedValueOnce({
        data: { success: true, total_dispatched: 50, dispatch_ids: ['d-1'] },
        error: null,
      });

      const okRes = await insertMultiBatchDispatches({
        splits: [{ batch_id: 'b-1', batch_no: 'BAT-1', qty: 50 }],
        customer_name: 'Aurora',
        invoice_no: 'INV-101',
        box_item_id: 'box-1',
      });

      expect(rpcMock).toHaveBeenCalledWith(
        'execute_multi_batch_dispatch',
        expect.objectContaining({
          p_customer_name: 'Aurora',
          p_invoice_no: 'INV-101',
          p_box_item_id: 'box-1',
        })
      );
      expect(okRes).toEqual({ success: true, total_dispatched: 50, dispatch_ids: ['d-1'] });

      rpcMock.mockResolvedValueOnce({
        data: null,
        error: { code: 'P0001', message: 'Insufficient component stock' },
      });

      await expect(
        insertMultiBatchDispatches({
          splits: [{ batch_id: 'b-1', batch_no: 'BAT-1', qty: 50 }],
          customer_name: 'Aurora',
          invoice_no: 'INV-102',
        })
      ).rejects.toMatchObject({ code: 'P0001' });
      expect(resilientBatchInsertMock).not.toHaveBeenCalled();
    });
  });

  describe('server-side search sanitization and RBAC scoping', () => {
    it('escapes ILIKE wildcards and strips PostgREST filter delimiters', () => {
      expect(sanitizeSearchPattern(' 100%_bottle(50ml),v2 ')).toBe('100\\%\\_bottle 50ml v2');
      expect(sanitizeSearchPattern('   ')).toBe('');
    });

    it('only queries domains permitted by access flags', async () => {
      const queriedTables: string[] = [];
      const chain: Record<string, unknown> = {};
      chain.select = vi.fn(() => chain);
      chain.or = vi.fn(() => chain);
      chain.order = vi.fn(() => chain);
      chain.limit = vi.fn(async () => ({ data: [], error: null }));

      fromMock.mockImplementation((table: string) => {
        queriedTables.push(table);
        return chain;
      });

      await fetchGlobalSearchResults('PO-2026', 'ALL', {
        orders: true,
        clients: false,
        dashboard: false,
        items: false,
        outward: false,
        suppliers: false,
      });

      expect(queriedTables).toEqual(['production_orders']);
    });
  });
});
