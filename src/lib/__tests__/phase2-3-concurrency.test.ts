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
  insertReversalMovement,
  insertSplitStageMovementAndScrap,
} from '../queries/movements';
import { extractRemarksMetadata, normalizeRawMovementRecord } from '../queries/core';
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

  describe('coloring vendor persistence, fallback normalization, and search fallback', () => {
    it('extractRemarksMetadata and normalizeRawMovementRecord hydrate pipe-delimited coloring vendor fields', () => {
      const meta = extractRemarksMetadata(
        'Check sample • [coloring_vendor_id: sup-1 | coloring_vendor_name: Elite Coat]'
      );
      expect(meta).toEqual({
        coloring_vendor_id: 'sup-1',
        coloring_vendor_name: 'Elite Coat',
      });

      const rec = normalizeRawMovementRecord({
        id: 'm-1',
        remarks: '[coloring_vendor_id: sup-1 | coloring_vendor_name: Elite Coat]',
      });
      expect(rec.coloring_vendor_id).toBe('sup-1');
      expect(rec.coloring_vendor_name).toBe('Elite Coat');
    });

    it('forwards coloring_vendor_id and coloring_vendor_name across split, multi-batch, multi-variant, and reversal flows', async () => {
      rpcMock.mockResolvedValue({ data: { success: true, forward_id: 'f-1' }, error: null });

      await insertSplitStageMovementAndScrap({
        batch_id: 'b-1',
        from_stage_id: 's-1',
        to_stage_id: 's-2',
        qty_forward: 50,
        qty_scrapped: 2,
        scrap_reason: 'Defect',
        coloring_vendor_id: 'sup-1',
        coloring_vendor_name: 'Elite Coat',
        stages: [{ id: 's-scrap', name: 'Scrap / Defect', sequence_no: 8, created_at: '2026-01-01' }],
      });

      expect(rpcMock).toHaveBeenCalledWith(
        'record_split_movement_and_scrap',
        expect.objectContaining({
          p_coloring_vendor_id: 'sup-1',
          p_coloring_vendor_name: 'Elite Coat',
        })
      );

      await insertMultiBatchStageMovement({
        splits: [{ batch_id: 'b-1', batch_no: 'B1', qty: 40 }],
        from_stage_id: 's-1',
        to_stage_id: 's-2',
        coloring_vendor_id: null,
        coloring_vendor_name: 'In-House / Internal',
        stages: [],
      });

      expect(rpcMock).toHaveBeenCalledWith(
        'execute_multi_batch_stage_movement',
        expect.objectContaining({
          p_coloring_vendor_id: null,
          p_coloring_vendor_name: 'In-House / Internal',
        })
      );

      await insertMultiVariantStageMovements({
        batch_id: 'b-1',
        from_stage_id: 's-1',
        to_stage_id: 's-2',
        variants: [
          {
            qty: 25,
            variant_name: 'Red',
            color: 'Red',
            coloring_vendor_id: 'sup-2',
            coloring_vendor_name: 'Spectrum Coat',
          },
        ],
      });

      expect(rpcMock).toHaveBeenCalledWith(
        'record_multi_variant_movements',
        expect.objectContaining({
          p_variants: [
            expect.objectContaining({
              coloring_vendor_id: 'sup-2',
              coloring_vendor_name: 'Spectrum Coat',
            }),
          ],
        })
      );

      resilientInsertMock.mockResolvedValue({ data: { id: 'rev-1' }, error: null });
      await insertReversalMovement(
        {
          id: 'orig-12345678',
          batch_id: 'b-1',
          from_stage_id: 's-1',
          to_stage_id: 's-2',
          qty_moved: 25,
          coloring_vendor_id: 'sup-2',
          coloring_vendor_name: 'Spectrum Coat',
        },
        'Wrong batch'
      );

      expect(resilientInsertMock).toHaveBeenCalledWith(
        'stage_movements',
        expect.objectContaining({
          coloring_vendor_id: 'sup-2',
          coloring_vendor_name: 'Spectrum Coat',
        }),
        expect.any(Array)
      );
    });

    it('falls back cleanly in global movement search when coloring_vendor_name column does not exist yet', async () => {
      const orFilters: string[] = [];
      let callIdx = 0;

      fromMock.mockImplementation(() => {
        const chain: Record<string, unknown> = {};
        chain.select = vi.fn(() => chain);
        chain.or = vi.fn((filter: string) => {
          orFilters.push(filter);
          return chain;
        });
        chain.order = vi.fn(() => chain);
        chain.limit = vi.fn(async () => {
          callIdx += 1;
          if (callIdx === 1) {
            return {
              data: null,
              error: { code: '42703', message: 'column stage_movements.coloring_vendor_name does not exist' },
            };
          }
          return {
            data: [
              {
                id: 'mv-legacy',
                batch_id: 'b-1',
                from_stage_id: 's-1',
                to_stage_id: 's-2',
                qty_moved: 10,
                moved_on: '2026-12-11',
                remarks: '[coloring_vendor_name: Legacy Coater]',
                from_stage: { id: 's-1', name: 'Raw Stock', sequence_no: 1, created_at: '2026-01-01' },
                to_stage: { id: 's-2', name: 'Coloring', sequence_no: 2, created_at: '2026-01-01' },
              },
            ],
            error: null,
          };
        });
        return chain;
      });

      const results = await fetchGlobalSearchResults('Legacy', 'movement', {
        orders: false,
        clients: false,
        dashboard: false,
        items: false,
        outward: true,
        suppliers: false,
      });

      expect(orFilters).toHaveLength(2);
      expect(orFilters[0]).toContain('coloring_vendor_name.ilike.%Legacy%');
      expect(orFilters[1]).not.toContain('coloring_vendor_name');
      expect(results).toHaveLength(1);
      expect(results[0].subtitle).toContain('Vendor: Legacy Coater');
    });
  });
});
