import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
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
  fetchWithCache: vi.fn((_key: string, fn: () => unknown) => fn()),
  invalidateCache: vi.fn(),
  CACHE_TTL: { SHORT: 1000, STAGES: 5000 },
}));

type QueryResult<T = unknown> = {
  data: T | null;
  error: { code?: string; message: string } | Error | null;
};

type QueryChain = {
  select: Mock<(columns?: string) => QueryChain>;
  insert: Mock<(payload: Record<string, unknown>) => QueryChain>;
  update: Mock<(payload: Record<string, unknown>) => QueryChain>;
  delete: Mock<() => QueryChain>;
  eq: Mock<(column: string, value: unknown) => QueryChain | Promise<QueryResult>>;
  in: Mock<(column: string, values: string[]) => QueryChain | Promise<QueryResult>>;
  is: Mock<(column: string, value: unknown) => QueryChain>;
  order: Mock<(column: string, opts?: { ascending?: boolean }) => QueryChain | Promise<QueryResult>>;
  limit: Mock<(count: number) => QueryChain | Promise<QueryResult>>;
  single: Mock<() => Promise<QueryResult>>;
  maybeSingle: Mock<() => Promise<QueryResult>>;
};

function createChain(): QueryChain {
  const chain = {} as QueryChain;
  chain.select = vi.fn(() => chain);
  chain.insert = vi.fn(() => chain);
  chain.update = vi.fn(() => chain);
  chain.delete = vi.fn(() => chain);
  chain.eq = vi.fn(() => chain);
  chain.in = vi.fn(() => chain);
  chain.is = vi.fn(() => chain);
  chain.order = vi.fn(() => chain);
  chain.limit = vi.fn(() => chain);
  chain.single = vi.fn(() => Promise.resolve({ data: null, error: null }));
  chain.maybeSingle = vi.fn(() => Promise.resolve({ data: null, error: null }));
  return chain;
}

const mockFrom = supabase.from as unknown as Mock<(table: string) => Partial<QueryChain>>;
const mockRpc = supabase.rpc as unknown as Mock<
  (fn: string, params?: Record<string, unknown>) => Promise<QueryResult>
>;

describe('vendor-portal query functions', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 9, 12, 0, 0));
    vi.clearAllMocks();
    mockRpc.mockReset();
    mockFrom.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('createMultipleProductionOrders', () => {
    it('creates multiple orders sequentially and invokes onProgress', async () => {
      const mockOrder1 = { id: 'ord-1', order_no: 'PO-2026-001', product_name: 'Product 1' };
      const mockOrder2 = { id: 'ord-2', order_no: 'PO-2026-002', product_name: 'Product 2' };

      mockRpc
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

      mockRpc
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
      mockRpc.mockResolvedValueOnce({ data: mockOrder, error: null });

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

      mockRpc.mockResolvedValueOnce({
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
      mockRpc.mockResolvedValueOnce({ data: mockResponse, error: null });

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
      mockRpc.mockResolvedValueOnce({ data: mockResponse, error: null });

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
      mockRpc.mockResolvedValueOnce({ data: mockRpcResponse, error: null });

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
      const chain = createChain();
      chain.single = vi.fn().mockResolvedValue({ data: mockCancelled, error: null });
      mockFrom.mockReturnValue(chain);

      const res = await vendorPortal.cancelProductionOrder('ord-1');

      expect(supabase.from).toHaveBeenCalledWith('production_orders');
      expect(chain.update).toHaveBeenCalledWith({ status: 'cancelled', completed_at: null });
      expect(chain.eq).toHaveBeenCalledWith('id', 'ord-1');
      expect(invalidateCache).not.toHaveBeenCalledWith('clients');
      expect(res).toEqual(mockCancelled);
    });

    it('reopens an order via reopen_production_order_rpc without invalidating clients cache', async () => {
      const mockReopened = { id: 'ord-1', status: 'planning', completed_at: null };
      mockRpc.mockResolvedValueOnce({ data: mockReopened, error: null });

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
      mockRpc.mockResolvedValueOnce({ data: mockRpcResponse, error: null });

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

      const chain = createChain();
      chain.order = vi.fn().mockResolvedValue({ data: mockRows, error: null });
      mockFrom.mockReturnValue(chain);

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

      const chain = createChain();
      chain.limit = vi.fn().mockResolvedValue({ data: mockData, error: null });
      mockFrom.mockReturnValue(chain);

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
      const orderChain = createChain();
      orderChain.single = vi.fn().mockResolvedValue({ data: updatedOrder, error: null });

      const allocChain = createChain();
      allocChain.eq = vi.fn().mockReturnValueOnce(allocChain).mockResolvedValueOnce({ data: null, error: null });

      mockFrom.mockImplementation((table: string) =>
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
      const selectChain = createChain();
      selectChain.maybeSingle = vi.fn().mockResolvedValue({
        data: { order_date: '2026-12-10', due_date: '2026-12-12' },
        error: null,
      });
      mockFrom.mockReturnValue(selectChain);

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
      const batchChain = createChain();
      batchChain.order = vi.fn().mockResolvedValue({ data: candidates, error: null });

      const makeInChain = (rows: unknown[]): Pick<QueryChain, 'select'> => ({
        select: vi.fn(() => {
          const inner = createChain();
          inner.in = vi.fn().mockResolvedValue({ data: rows, error: null });
          return inner;
        }),
      });

      mockFrom.mockImplementation((table: string) => {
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
      const ordersChain = createChain();
      ordersChain.limit = vi.fn().mockResolvedValue({ data: mockOrders, error: null });

      const allocChain = createChain();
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

      const stepsChain = createChain();
      stepsChain.order = vi.fn().mockResolvedValue({
        data: [
          { id: 's1', order_id: 'ord-1', step_key: 'order_confirmed', sort_order: 1, status: 'yes' },
        ],
        error: null,
      });

      const batchChain = createChain();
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

      mockFrom.mockImplementation((table: string) => {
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
      const chain = createChain();
      let insertedPayload: Record<string, unknown> | null = null;
      chain.insert = vi.fn((payload: Record<string, unknown>) => {
        insertedPayload = payload;
        return chain;
      });
      chain.single = vi.fn().mockResolvedValue({ data: created, error: null });
      mockFrom.mockReturnValue(chain);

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

      await expect(
        vendorPortal.addOrderBatchDetail({
          order_id: 'ord-1',
          fragrance_name: 'Oud',
          party_name: 'x'.repeat(121),
          variants: [{ variant: '50ml', qty: 10 }],
        })
      ).rejects.toThrow('Variants name cannot exceed 120 characters.');

      await expect(
        vendorPortal.updateOrderBatchDetail('bd-1', {
          party_name: 'x'.repeat(121),
        })
      ).rejects.toThrow('Variants name cannot exceed 120 characters.');
    });

    it('updates and deletes order_batch_details rows', async () => {
      const updated = { id: 'bd-1', fragrance_name: 'Rose Oud', total_qty: 500 };
      const updateChain = createChain();
      updateChain.single = vi.fn().mockResolvedValue({ data: updated, error: null });

      const deleteChain = createChain();
      deleteChain.eq = vi.fn().mockResolvedValue({ data: null, error: null });

      mockFrom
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

  describe('setAllocationNotApplicable', () => {
    it('invokes set_allocation_not_applicable_rpc for marking and restoring', async () => {
      mockRpc
        .mockResolvedValueOnce({
          data: {
            success: true,
            allocation_id: 'alloc-coat',
            status: 'not_applicable',
            order_status: 'planning',
          },
          error: null,
        })
        .mockResolvedValueOnce({
          data: {
            success: true,
            allocation_id: 'alloc-coat',
            status: 'pending',
            order_status: 'planning',
          },
          error: null,
        });

      const marked = await vendorPortal.setAllocationNotApplicable('alloc-coat', true);
      expect(supabase.rpc).toHaveBeenCalledWith('set_allocation_not_applicable_rpc', {
        p_allocation_id: 'alloc-coat',
        p_not_applicable: true,
      });
      expect(marked.status).toBe('not_applicable');

      const restored = await vendorPortal.setAllocationNotApplicable('alloc-coat', false);
      expect(supabase.rpc).toHaveBeenCalledWith('set_allocation_not_applicable_rpc', {
        p_allocation_id: 'alloc-coat',
        p_not_applicable: false,
      });
      expect(restored.status).toBe('pending');
    });

    it('surfaces clear migration message when set_allocation_not_applicable_rpc is missing', async () => {
      mockRpc.mockResolvedValueOnce({
        data: null,
        error: {
          code: 'PGRST202',
          message: 'Could not find the function public.set_allocation_not_applicable_rpc',
        },
      });

      await expect(vendorPortal.setAllocationNotApplicable('alloc-coat', true)).rejects.toThrow(
        '20261212000000_add_not_applicable_to_allocations.sql'
      );
    });
  });
});
