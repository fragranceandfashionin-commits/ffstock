/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as vendorPortal from '../queries/vendor-portal';
import { supabase } from '../supabase';
import { invalidateCache } from '../cache';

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

describe('vendor-portal query functions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('createMultipleProductionOrders', () => {
    it('creates multiple orders sequentially and invokes onProgress', async () => {
      const mockOrder1 = { id: 'ord-1', order_no: 'PO-2026-001', product_name: 'Product 1' };
      const mockOrder2 = { id: 'ord-2', order_no: 'PO-2026-002', product_name: 'Product 2' };

      (supabase.rpc as any)
        .mockResolvedValueOnce({ data: mockOrder1, error: null })
        .mockResolvedValueOnce({ data: mockOrder2, error: null });

      const payloads = [
        { client_id: 'c1', product_name: 'Product 1', total_qty: 100, due_date: '2026-12-25' },
        { client_id: 'c1', product_name: 'Product 2', total_qty: 200, due_date: '2026-12-26' },
      ];

      const progressSteps: Array<{ index: number; total: number }> = [];

      const result = await vendorPortal.createMultipleProductionOrders(payloads, (idx, tot) => {
        progressSteps.push({ index: idx, total: tot });
      });

      expect(result.succeeded).toHaveLength(2);
      expect(result.failed).toHaveLength(0);
      expect(result.succeeded[0]).toEqual(mockOrder1);
      expect(result.succeeded[1]).toEqual(mockOrder2);
      expect(progressSteps).toEqual([
        { index: 0, total: 2 },
        { index: 1, total: 2 },
      ]);
    });

    it('handles partial failures gracefully without throwing', async () => {
      const mockOrder1 = { id: 'ord-1', order_no: 'PO-2026-001', product_name: 'Product 1' };

      (supabase.rpc as any)
        .mockResolvedValueOnce({ data: mockOrder1, error: null })
        .mockResolvedValueOnce({ data: null, error: new Error('PostgreSQL RPC Constraint Error') });

      const payloads = [
        { client_id: 'c1', product_name: 'Product 1', total_qty: 100, due_date: '2026-12-25' },
        { client_id: 'c1', product_name: 'Product 2', total_qty: 200, due_date: '2026-12-26' },
      ];

      const result = await vendorPortal.createMultipleProductionOrders(payloads);

      expect(result.succeeded).toHaveLength(1);
      expect(result.failed).toHaveLength(1);
      expect(result.succeeded[0].id).toBe('ord-1');
      expect(result.failed[0].index).toBe(1);
      expect(result.failed[0].error).toContain('PostgreSQL RPC Constraint Error');
    });
  });

  describe('createProductionOrder & updateProductionOrder date validation', () => {
    it('passes p_order_date and mandatory p_due_date to create_production_order_with_allocations', async () => {
      const mockOrder = {
        id: 'ord-10',
        order_no: 'PO-2026-010',
        product_name: 'Royal Amber',
        order_date: '2026-12-09',
        due_date: '2026-12-24',
      };
      (supabase.rpc as any).mockResolvedValueOnce({ data: mockOrder, error: null });

      const created = await vendorPortal.createProductionOrder({
        client_id: 'cli-1',
        product_name: '  Royal Amber  ',
        variants: ['50ml'],
        total_qty: 500,
        order_date: '2026-12-09',
        due_date: '2026-12-24',
        notes: '  Priority  ',
      });

      expect(supabase.rpc).toHaveBeenCalledWith('create_production_order_with_allocations', {
        p_client_id: 'cli-1',
        p_product_name: 'Royal Amber',
        p_variants: '["50ml"]',
        p_total_qty: 500,
        p_due_date: '2026-12-24',
        p_notes: 'Priority',
        p_order_date: '2026-12-09',
      });
      expect(created).toEqual(mockOrder);
    });

    it('rejects missing due_date, due_date earlier than order_date, and blank order_date on update', async () => {
      await expect(
        vendorPortal.createProductionOrder({
          client_id: 'cli-1',
          product_name: 'Royal Amber',
          total_qty: 500,
          order_date: '2026-12-09',
          due_date: null,
        })
      ).rejects.toThrow('Target due date is required.');

      await expect(
        vendorPortal.createProductionOrder({
          client_id: 'cli-1',
          product_name: 'Royal Amber',
          total_qty: 500,
          order_date: '2026-12-10',
          due_date: '2026-12-09',
        })
      ).rejects.toThrow('Target due date cannot be earlier than order date.');

      await expect(
        vendorPortal.updateProductionOrder('ord-1', { order_date: '' })
      ).rejects.toThrow('Order date must be a valid date.');

      await expect(
        vendorPortal.updateProductionOrder('ord-1', { due_date: '2026-02-30' })
      ).rejects.toThrow('Target due date must be a valid date.');

      await expect(
        vendorPortal.updateProductionOrder('ord-1', {
          order_date: '2026-12-10',
          due_date: '2026-12-09',
        })
      ).rejects.toThrow('Target due date cannot be earlier than order date.');

      (supabase.rpc as any).mockResolvedValueOnce({
        data: null,
        error: {
          code: 'PGRST202',
          message: 'Could not find the function public.create_production_order_with_allocations',
        },
      });
      await expect(
        vendorPortal.createProductionOrder({
          client_id: 'cli-1',
          product_name: 'Royal Amber',
          total_qty: 500,
          order_date: '2026-12-09',
          due_date: '2026-12-20',
        })
      ).rejects.toThrow(
        'Database migration 20261210000000_add_order_date_and_mandatory_due_date.sql is required'
      );
    });
  });

  describe('markAllocationReceived', () => {
    it('invokes receive_material_allocation_rpc with options', async () => {
      const mockResponse = {
        success: true,
        batch_no: 'BAT-2026-001',
        inward_batch_id: 'batch-1',
        order_status: 'planning',
      };
      (supabase.rpc as any).mockResolvedValueOnce({ data: mockResponse, error: null });

      const res = await vendorPortal.markAllocationReceived('alloc-1', {
        stockItemId: 'item-1',
        qtyReceived: 500,
        location: 'Bay B',
      });

      expect(supabase.rpc).toHaveBeenCalledWith('receive_material_allocation_rpc', {
        p_allocation_id: 'alloc-1',
        p_stock_item_id: 'item-1',
        p_qty_received: 500,
        p_vendor_id: null,
        p_location: 'Bay B',
        p_inward_batch_id: null,
      });
      expect(res).toEqual(mockResponse);
      expect(invalidateCache).toHaveBeenCalledWith('batches');
      expect(invalidateCache).not.toHaveBeenCalledWith('clients');
      expect(invalidateCache).toHaveBeenCalledWith('item_stock_receipts');
      expect(invalidateCache).toHaveBeenCalledWith('location_stock');
    });
  });

  describe('revertAllocationToPending', () => {
    it('invokes revert_material_allocation_rpc', async () => {
      const mockResponse = { success: true, allocation_id: 'alloc-1', status: 'pending', order_status: 'planning' };
      (supabase.rpc as any).mockResolvedValueOnce({ data: mockResponse, error: null });

      const res = await vendorPortal.revertAllocationToPending('alloc-1');

      expect(supabase.rpc).toHaveBeenCalledWith('revert_material_allocation_rpc', {
        p_allocation_id: 'alloc-1',
      });
      expect(res).toEqual(mockResponse);
      expect(invalidateCache).toHaveBeenCalledWith('batches');
      expect(invalidateCache).not.toHaveBeenCalledWith('clients');
      expect(invalidateCache).toHaveBeenCalledWith('item_stock_receipts');
      expect(invalidateCache).toHaveBeenCalledWith('location_stock');
    });
  });

  describe('batchMarkAllocationsReceived', () => {
    it('returns empty count when no IDs provided', async () => {
      const res = await vendorPortal.batchMarkAllocationsReceived([]);
      expect(res).toEqual({ success: true, received_count: 0, batch_numbers: [], allocations: [] });
    });

    it('invokes batch_receive_material_allocations_rpc with parameters and skuMappings', async () => {
      const mockRpcResponse = {
        success: true,
        received_count: 2,
        batch_numbers: ['BAT-2026-001'],
        allocations: [{ allocation_id: 'alloc-1', batch_no: 'BAT-2026-001' }],
      };
      (supabase.rpc as any).mockResolvedValueOnce({ data: mockRpcResponse, error: null });

      const res = await vendorPortal.batchMarkAllocationsReceived(
        ['alloc-1', 'alloc-2'],
        'Raw Stock Bay B',
        { 'alloc-1': 'sku-1' }
      );

      expect(supabase.rpc).toHaveBeenCalledWith('batch_receive_material_allocations_rpc', {
        p_allocation_ids: ['alloc-1', 'alloc-2'],
        p_location: 'Raw Stock Bay B',
        p_sku_mappings: { 'alloc-1': 'sku-1' },
      });
      expect(res).toEqual(mockRpcResponse);
      expect(invalidateCache).toHaveBeenCalledWith('batches');
      expect(invalidateCache).not.toHaveBeenCalledWith('clients');
      expect(invalidateCache).toHaveBeenCalledWith('item_stock_receipts');
      expect(invalidateCache).toHaveBeenCalledWith('location_stock');
    });
  });

  describe('cancelProductionOrder & reopenProductionOrder', () => {
    it('cancels an order and clears completed_at without invalidating clients cache', async () => {
      const mockCancelled = { id: 'ord-1', status: 'cancelled', completed_at: null };
      const chain: any = {};
      chain.update = vi.fn().mockReturnValue(chain);
      chain.eq = vi.fn().mockReturnValue(chain);
      chain.select = vi.fn().mockReturnValue(chain);
      chain.single = vi.fn().mockResolvedValue({ data: mockCancelled, error: null });
      (supabase.from as any).mockReturnValue(chain);

      const res = await vendorPortal.cancelProductionOrder('ord-1');

      expect(supabase.from).toHaveBeenCalledWith('production_orders');
      expect(chain.update).toHaveBeenCalledWith({ status: 'cancelled', completed_at: null });
      expect(chain.eq).toHaveBeenCalledWith('id', 'ord-1');
      expect(invalidateCache).not.toHaveBeenCalledWith('clients');
      expect(res).toEqual(mockCancelled);
    });

    it('reopens an order via reopen_production_order_rpc without invalidating clients cache', async () => {
      const mockReopened = { id: 'ord-1', status: 'planning', completed_at: null };
      (supabase.rpc as any).mockResolvedValueOnce({ data: mockReopened, error: null });

      const res = await vendorPortal.reopenProductionOrder('ord-1');

      expect(supabase.rpc).toHaveBeenCalledWith('reopen_production_order_rpc', {
        p_order_id: 'ord-1',
      });
      expect(invalidateCache).not.toHaveBeenCalledWith('clients');
      expect(res).toEqual(mockReopened);
    });
  });

  describe('batchRevertAllocationsToPending', () => {
    it('returns zero count when no IDs provided', async () => {
      const res = await vendorPortal.batchRevertAllocationsToPending([]);
      expect(res).toEqual({ success: true, reverted_count: 0 });
    });

    it('invokes batch_revert_material_allocations_rpc with parameters', async () => {
      const mockRpcResponse = { success: true, reverted_count: 1 };
      (supabase.rpc as any).mockResolvedValueOnce({ data: mockRpcResponse, error: null });

      const res = await vendorPortal.batchRevertAllocationsToPending(['alloc-1']);

      expect(supabase.rpc).toHaveBeenCalledWith('batch_revert_material_allocations_rpc', {
        p_allocation_ids: ['alloc-1'],
      });
      expect(res).toEqual(mockRpcResponse);
      expect(invalidateCache).toHaveBeenCalledWith('batches');
      expect(invalidateCache).not.toHaveBeenCalledWith('clients');
      expect(invalidateCache).toHaveBeenCalledWith('item_stock_receipts');
      expect(invalidateCache).toHaveBeenCalledWith('location_stock');
    });
  });

  describe('fetchVendorPendingList', () => {
    it('filters active parent orders via !inner join and excludes completed/cancelled rows', async () => {
      const mockRows = [
        {
          id: 'alloc-active',
          component_name: 'Box',
          order: { id: 'ord-1', status: 'planning', client: { id: 'c1', name: 'Brand A' } },
        },
        {
          id: 'alloc-completed',
          component_name: 'Cap',
          order: { id: 'ord-2', status: 'completed', client: { id: 'c1', name: 'Brand A' } },
        },
      ];

      const chain: any = {};
      chain.select = vi.fn().mockReturnValue(chain);
      chain.eq = vi.fn().mockReturnValue(chain);
      chain.in = vi.fn().mockReturnValue(chain);
      chain.order = vi.fn().mockResolvedValue({ data: mockRows, error: null });
      (supabase.from as any).mockReturnValue(chain);

      const res = await vendorPortal.fetchVendorPendingList();

      expect(chain.select).toHaveBeenCalledWith(expect.stringContaining('production_orders!inner'));
      expect(chain.eq).toHaveBeenCalledWith('status', 'pending');
      expect(chain.eq).toHaveBeenCalledWith('source', 'vendor');
      expect(chain.in).toHaveBeenCalledWith('order.status', ['planning', 'in_progress']);
      expect(res).toHaveLength(1);
      expect(res[0].id).toBe('alloc-active');
      expect(res[0].client).toEqual({ id: 'c1', name: 'Brand A' });
    });
  });

  describe('fetchRecentlyReceivedAllocations', () => {
    it('queries received allocations with disambiguated relation syntax and proper filter chaining', async () => {
      const mockData = [
        {
          id: 'alloc-1',
          component_name: 'Amber 100ml',
          order: { id: 'ord-1', order_no: 'PO-2026-001', client: { name: 'Client A' } },
          inward_batch: { id: 'batch-1', batch_no: 'BAT-2026-001', location: 'Bay A' },
        },
      ];

      const chain: any = {};
      chain.select = vi.fn().mockReturnValue(chain);
      chain.eq = vi.fn().mockReturnValue(chain);
      chain.order = vi.fn().mockReturnValue(chain);
      chain.limit = vi.fn().mockResolvedValue({ data: mockData, error: null });
      (supabase.from as any).mockReturnValue(chain);

      const res = await vendorPortal.fetchRecentlyReceivedAllocations('vendor', 10);

      expect(supabase.from).toHaveBeenCalledWith('material_allocations');
      expect(chain.select).toHaveBeenCalledWith(expect.stringContaining('inward_batches!inward_batch_id'));
      expect(chain.eq).toHaveBeenCalledWith('status', 'received');
      expect(chain.eq).toHaveBeenCalledWith('source', 'vendor');
      expect(chain.order).toHaveBeenCalledWith('received_at', { ascending: false });
      expect(chain.limit).toHaveBeenCalledWith(10);
      expect(res[0].client).toEqual({ name: 'Client A' });
    });
  });

  describe('updateProductionOrder', () => {
    it('syncs pending BOM quantities when syncPendingBomQty is enabled', async () => {
      const updatedOrder = { id: 'ord-1', order_no: 'PO-2026-001', product_name: 'Oud', total_qty: 1200 };
      const orderChain: any = {};
      orderChain.update = vi.fn().mockReturnValue(orderChain);
      orderChain.eq = vi.fn().mockReturnValue(orderChain);
      orderChain.select = vi.fn().mockReturnValue(orderChain);
      orderChain.single = vi.fn().mockResolvedValue({ data: updatedOrder, error: null });

      const allocChain: any = {};
      allocChain.update = vi.fn().mockReturnValue(allocChain);
      allocChain.eq = vi.fn().mockReturnValueOnce(allocChain).mockResolvedValueOnce({ error: null });

      (supabase.from as any).mockImplementation((table: string) =>
        table === 'production_orders' ? orderChain : allocChain
      );

      const res = await vendorPortal.updateProductionOrder(
        'ord-1',
        { product_name: ' Oud ', total_qty: 1200 },
        { syncPendingBomQty: true }
      );

      expect(res).toEqual(updatedOrder);
      expect(allocChain.update).toHaveBeenCalledWith({ qty: 1200 });
      expect(allocChain.eq).toHaveBeenNthCalledWith(1, 'order_id', 'ord-1');
      expect(allocChain.eq).toHaveBeenNthCalledWith(2, 'status', 'pending');
    });

    it('validates partial updates where only due_date or order_date is provided', async () => {
      const selectChain: any = {};
      selectChain.select = vi.fn().mockReturnValue(selectChain);
      selectChain.eq = vi.fn().mockReturnValue(selectChain);
      selectChain.maybeSingle = vi.fn().mockResolvedValue({
        data: { order_date: '2026-12-10', due_date: '2026-12-12' },
        error: null,
      });
      (supabase.from as any).mockReturnValue(selectChain);

      await expect(
        vendorPortal.updateProductionOrder('ord-1', { due_date: '2026-12-09' })
      ).rejects.toThrow('Target due date cannot be earlier than order date.');

      await expect(
        vendorPortal.updateProductionOrder('ord-1', { order_date: '2026-12-15' })
      ).rejects.toThrow('Target due date cannot be earlier than order date.');
    });
  });

  describe('fetchUnassignedBottleBatches', () => {
    it('excludes unassigned batches that already have movements, dispatches, or allocations', async () => {
      const candidates = [
        { id: 'b-pristine', batch_no: 'BAT-2026-001', item_id: 'item-1', qty_received: 500 },
        { id: 'b-moved', batch_no: 'BAT-2026-002', item_id: 'item-1', qty_received: 500 },
      ];
      const batchChain: any = {};
      batchChain.select = vi.fn().mockReturnValue(batchChain);
      batchChain.eq = vi.fn().mockReturnValue(batchChain);
      batchChain.is = vi.fn().mockReturnValue(batchChain);
      batchChain.order = vi.fn().mockResolvedValue({ data: candidates, error: null });

      const makeInChain = (rows: unknown[]) => ({
        select: vi.fn().mockReturnValue({
          in: vi.fn().mockResolvedValue({ data: rows, error: null }),
        }),
      });

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'inward_batches') return batchChain;
        if (table === 'stage_movements') return makeInChain([{ batch_id: 'b-moved' }]);
        return makeInChain([]);
      });

      const res = await vendorPortal.fetchUnassignedBottleBatches('item-1');
      expect(res).toHaveLength(1);
      expect(res[0].id).toBe('b-pristine');
    });
  });

  describe('fetchCompletedOrders', () => {
    it('loads completed orders with chunked allocations, inward_batch, SKU, vendor, and follow-up steps', async () => {
      const mockOrders = [
        { id: 'ord-1', order_no: 'PO-2026-001', status: 'completed', client: { id: 'c1', name: 'Brand' } },
      ];
      const ordersChain: any = {};
      ordersChain.select = vi.fn().mockReturnValue(ordersChain);
      ordersChain.eq = vi.fn().mockReturnValue(ordersChain);
      ordersChain.order = vi.fn().mockReturnValue(ordersChain);
      ordersChain.limit = vi.fn().mockResolvedValue({ data: mockOrders, error: null });

      const allocChain: any = {};
      allocChain.select = vi.fn().mockReturnValue(allocChain);
      allocChain.in = vi.fn().mockReturnValue(allocChain);
      allocChain.order = vi.fn().mockReturnValueOnce(allocChain).mockResolvedValueOnce({
        data: [
          {
            id: 'a1',
            order_id: 'ord-1',
            component_name: 'Bottles',
            sort_order: 1,
            created_at: '2026-12-01T00:00:00Z',
            inward_batch: { id: 'b1', batch_no: 'BAT-2026-001', location: 'Bay A' },
          },
        ],
        error: null,
      });

      const stepsChain: any = {};
      stepsChain.select = vi.fn().mockReturnValue(stepsChain);
      stepsChain.in = vi.fn().mockReturnValue(stepsChain);
      stepsChain.order = vi.fn().mockResolvedValue({
        data: [
          { id: 's1', order_id: 'ord-1', step_key: 'order_confirmed', sort_order: 1, status: 'yes' },
        ],
        error: null,
      });

      const batchChain: any = {};
      batchChain.select = vi.fn().mockReturnValue(batchChain);
      batchChain.in = vi.fn().mockReturnValue(batchChain);
      batchChain.order = vi.fn().mockReturnValueOnce(batchChain).mockResolvedValueOnce({
        data: [
          {
            id: 'bd-1',
            order_id: 'ord-1',
            sort_order: 1,
            fragrance_name: 'Royal Oud',
            party_name: 'Brand',
            variants: [{ variant: '100ml', qty: 500 }],
            total_qty: 500,
          },
        ],
        error: null,
      });

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'production_orders') return ordersChain;
        if (table === 'material_allocations') return allocChain;
        if (table === 'order_batch_details') return batchChain;
        return stepsChain;
      });

      const res = await vendorPortal.fetchCompletedOrders(50);

      expect(ordersChain.limit).toHaveBeenCalledWith(50);
      expect(allocChain.select).toHaveBeenCalledWith(expect.stringContaining('inward_batches!inward_batch_id'));
      expect(res).toHaveLength(1);
      expect(res[0].material_allocations[0].inward_batch?.batch_no).toBe('BAT-2026-001');
      expect(res[0].follow_up_steps).toHaveLength(1);
      expect(res[0].batch_details).toHaveLength(1);
      expect(res[0].batch_details?.[0].fragrance_name).toBe('Royal Oud');
    });
  });

  describe('order_batch_details CRUD', () => {
    it('validates and inserts batch detail with computed total_qty', async () => {
      const created = {
        id: 'bd-new',
        order_id: 'ord-1',
        sort_order: 1,
        fragrance_name: 'Amber Musk',
        party_name: 'Client A',
        variants: [
          { variant: '50ml', qty: 300 },
          { variant: '100ml', qty: 700 },
        ],
        total_qty: 1000,
      };
      const chain: any = {};
      let insertedPayload: Record<string, unknown> | null = null;
      chain.insert = vi.fn((payload: Record<string, unknown>) => {
        insertedPayload = payload;
        return chain;
      });
      chain.select = vi.fn().mockReturnValue(chain);
      chain.single = vi.fn().mockResolvedValue({ data: created, error: null });
      (supabase.from as any).mockReturnValue(chain);

      const res = await vendorPortal.addOrderBatchDetail({
        order_id: 'ord-1',
        fragrance_name: '  Amber Musk  ',
        party_name: '  Client A ',
        variants: [
          { variant: ' 50ml ', qty: 300 },
          { variant: '100ml', qty: 700 },
        ],
      });

      expect(insertedPayload).toEqual({
        order_id: 'ord-1',
        sort_order: 1,
        fragrance_name: 'Amber Musk',
        party_name: 'Client A',
        variants: [
          { variant: '50ml', qty: 300 },
          { variant: '100ml', qty: 700 },
        ],
        total_qty: 1000,
      });
      expect(res.total_qty).toBe(1000);
    });

    it('rejects empty fragrance_name and invalid variant quantities before hitting Supabase', async () => {
      await expect(
        vendorPortal.addOrderBatchDetail({
          order_id: 'ord-1',
          fragrance_name: '   ',
          variants: [{ variant: '50ml', qty: 10 }],
        })
      ).rejects.toThrow('Fragrance name');

      await expect(
        vendorPortal.addOrderBatchDetail({
          order_id: 'ord-1',
          fragrance_name: 'Oud',
          variants: [{ variant: '50ml', qty: 0 }],
        })
      ).rejects.toThrow('at least 1');
    });

    it('updates and deletes order_batch_details rows', async () => {
      const updated = { id: 'bd-1', fragrance_name: 'Rose Oud', total_qty: 500 };
      const updateChain: any = {};
      updateChain.update = vi.fn().mockReturnValue(updateChain);
      updateChain.eq = vi.fn().mockReturnValue(updateChain);
      updateChain.select = vi.fn().mockReturnValue(updateChain);
      updateChain.single = vi.fn().mockResolvedValue({ data: updated, error: null });

      const deleteChain: any = {};
      deleteChain.delete = vi.fn().mockReturnValue(deleteChain);
      deleteChain.eq = vi.fn().mockResolvedValue({ error: null });

      (supabase.from as any)
        .mockReturnValueOnce(updateChain)
        .mockReturnValueOnce(deleteChain);

      const res = await vendorPortal.updateOrderBatchDetail('bd-1', {
        fragrance_name: ' Rose Oud ',
        variants: [{ variant: '100ml', qty: 500 }],
      });
      expect(res.fragrance_name).toBe('Rose Oud');
      expect(updateChain.update).toHaveBeenCalledWith({
        fragrance_name: 'Rose Oud',
        variants: [{ variant: '100ml', qty: 500 }],
        total_qty: 500,
      });

      await vendorPortal.deleteOrderBatchDetail('bd-1');
      expect(deleteChain.eq).toHaveBeenCalledWith('id', 'bd-1');
    });
  });
});
