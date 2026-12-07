// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ReceiveAllocationModal } from '../ReceiveAllocationModal';
import type { InwardBatch, Item, MaterialAllocation, Supplier, UnifiedProductionOrder } from '@/lib/types/database';

const toastMock = {
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
};

const fetchUnassignedBottleBatchesMock = vi.fn<() => Promise<InwardBatch[]>>();

vi.mock('@/components/Toast', () => ({
  useToast: () => toastMock,
}));

vi.mock('@/lib/queries', () => ({
  fetchUnassignedBottleBatches: (...args: unknown[]) =>
    fetchUnassignedBottleBatchesMock(...(args as [])),
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    canPerform: () => true,
    canAccessView: () => true,
    user: { id: 'u-1', name: 'Admin', role: 'admin', is_active: true, email: 'admin@ffstock.internal' },
  }),
}));

vi.mock('../../items/AddItemModal', () => ({
  AddItemModal: () => null,
}));

const ITEMS: Item[] = [
  {
    id: 'item-bottle-1',
    name: '100ml Clear Glass Bottle',
    category: 'Bottles',
    unit: 'pcs',
    description: null,
    created_at: '2026-12-01T00:00:00Z',
  },
  {
    id: 'item-cap-1',
    name: 'Black Crimp Cap',
    category: 'Caps',
    unit: 'pcs',
    description: null,
    created_at: '2026-12-01T00:00:00Z',
  },
];

const SUPPLIERS: Supplier[] = [
  {
    id: 'sup-1',
    name: 'Shree Glass Works',
    contact: '9999999999',
    phone: '9999999999',
    created_at: '2026-12-01T00:00:00Z',
  },
];

function makeOrder(overrides: Partial<UnifiedProductionOrder> = {}): UnifiedProductionOrder {
  return {
    id: 'ord-1',
    order_no: 'ORD-101',
    client_id: 'cli-1',
    product_name: 'Oud Royale 100ml',
    variants: [],
    total_qty: 1000,
    due_date: null,
    status: 'in_progress',
    notes: null,
    completed_at: null,
    created_at: '2026-12-01T00:00:00Z',
    client: {
      id: 'cli-1',
      name: 'Aurora Perfumes',
      company_name: null,
      email: null,
      phone: null,
      preferences: null,
      status: 'active',
      created_at: '2026-12-01T00:00:00Z',
    },
    material_allocations: [],
    follow_up_steps: [],
    ...overrides,
  };
}

function makeAlloc(overrides: Partial<MaterialAllocation> = {}): MaterialAllocation {
  return {
    id: 'alloc-1',
    order_id: 'ord-1',
    component_name: 'Caps',
    sort_order: 2,
    source: 'vendor',
    description: null,
    vendor_id: 'sup-1',
    stock_item_id: 'item-cap-1',
    timeline: null,
    status: 'pending',
    received_at: null,
    remarks: null,
    created_at: '2026-12-01T00:00:00Z',
    qty: 500,
    qty_received: null,
    inward_batch_id: null,
    receipt_id: null,
    location: 'Raw Stock Bay A',
    inward_batch: null,
    ...overrides,
  };
}

describe('ReceiveAllocationModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchUnassignedBottleBatchesMock.mockResolvedValue([]);
  });

  it('allows clearing the quantity input with Backspace without snapping back and rejects invalid submit', async () => {
    const onConfirm = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();

    render(
      <ReceiveAllocationModal
        target={{
          alloc: makeAlloc(),
          order: makeOrder(),
          initialSkuId: 'item-cap-1',
          initialQty: 500,
          initialLocation: 'Raw Stock Bay A',
          initialVendorId: 'sup-1',
        }}
        itemsCatalog={ITEMS}
        suppliers={SUPPLIERS}
        onClose={onClose}
        onItemsCreated={vi.fn()}
        onConfirm={onConfirm}
      />
    );

    const qtyInput = screen.getByLabelText(/Quantity/i) as HTMLInputElement;
    expect(qtyInput.value).toBe('500');

    // Simulates Backspace clearing to empty string
    fireEvent.change(qtyInput, { target: { value: '' } });
    expect(qtyInput.value).toBe('');

    // Submitting invalid empty qty triggers validation toast and does not call onConfirm
    fireEvent.submit(qtyInput.closest('form')!);
    expect(toastMock.error).toHaveBeenCalledWith('Quantity must be a whole number of at least 1.');
    expect(onConfirm).not.toHaveBeenCalled();

    // Entering valid whole number submits cleanly
    fireEvent.change(qtyInput, { target: { value: '250' } });
    fireEvent.submit(qtyInput.closest('form')!);

    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledWith({
        stockItemId: 'item-cap-1',
        qtyReceived: 250,
        location: 'Raw Stock Bay A',
        vendorId: 'sup-1',
        inwardBatchId: null,
      });
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('fetches and passes selected unassigned bottle batch when linking source=stock Bottles', async () => {
    fetchUnassignedBottleBatchesMock.mockResolvedValue([
      {
        id: 'bat-unassigned-1',
        batch_no: 'BAT-2026-088',
        item_id: 'item-bottle-1',
        supplier_id: 'sup-1',
        qty_received: 1200,
        received_on: '2026-12-02',
        image_url: null,
        location: 'Raw Stock Bay A',
        created_at: '2026-12-02T00:00:00Z',
      },
    ]);

    const onConfirm = vi.fn().mockResolvedValue(true);

    render(
      <ReceiveAllocationModal
        target={{
          alloc: makeAlloc({
            component_name: 'Bottles',
            source: 'stock',
            stock_item_id: 'item-bottle-1',
            vendor_id: null,
            qty: 1000,
          }),
          order: makeOrder(),
          initialSkuId: 'item-bottle-1',
          initialQty: 1000,
          initialLocation: 'Raw Stock Bay A',
          initialVendorId: '',
        }}
        itemsCatalog={ITEMS}
        suppliers={SUPPLIERS}
        onClose={vi.fn()}
        onItemsCreated={vi.fn()}
        onConfirm={onConfirm}
      />
    );

    await waitFor(() => {
      expect(fetchUnassignedBottleBatchesMock).toHaveBeenCalledWith('item-bottle-1');
    });

    await screen.findByRole('option', { name: /BAT-2026-088/i });
    const batchSelect = screen.getByLabelText('Warehouse Bottle Batch', {
      selector: 'select',
    });
    fireEvent.change(batchSelect, { target: { value: 'bat-unassigned-1' } });
    fireEvent.submit(batchSelect.closest('form')!);

    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledWith({
        stockItemId: 'item-bottle-1',
        qtyReceived: 1000,
        location: 'Raw Stock Bay A',
        vendorId: null,
        inwardBatchId: 'bat-unassigned-1',
      });
    });
  });

  it('displays ledger-pure stock verification copy and verified active-order reserved qty (OD-02)', () => {
    render(
      <ReceiveAllocationModal
        target={{
          alloc: makeAlloc({
            component_name: 'Caps',
            source: 'stock',
            stock_item_id: 'item-cap-1',
            vendor_id: null,
          }),
          order: makeOrder(),
          initialSkuId: 'item-cap-1',
          initialQty: 500,
          initialLocation: 'Raw Stock Bay A',
          initialVendorId: '',
        }}
        itemsCatalog={ITEMS}
        suppliers={SUPPLIERS}
        orderReservedByItem={new Map([['item-cap-1', 1500]])}
        onClose={vi.fn()}
        onItemsCreated={vi.fn()}
        onConfirm={vi.fn().mockResolvedValue(true)}
      />
    );

    expect(screen.getByText('Stock Verified (Consumed on Floor Move)')).toBeInTheDocument();
    expect(screen.getByText(/Stock Verification Mode:/i)).toBeInTheDocument();
    expect(screen.getByText('1,500')).toBeInTheDocument();
  });

  it('closes on Escape keypress via Modal LIFO listener', () => {
    const onClose = vi.fn();
    render(
      <ReceiveAllocationModal
        target={{
          alloc: makeAlloc(),
          order: makeOrder(),
          initialSkuId: 'item-cap-1',
          initialQty: 500,
          initialLocation: 'Raw Stock Bay A',
          initialVendorId: 'sup-1',
        }}
        itemsCatalog={ITEMS}
        suppliers={SUPPLIERS}
        onClose={onClose}
        onItemsCreated={vi.fn()}
        onConfirm={vi.fn().mockResolvedValue(true)}
      />
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
