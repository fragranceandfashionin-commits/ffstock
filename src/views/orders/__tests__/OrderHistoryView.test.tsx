// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { OrderHistoryView } from '../../OrderHistoryView';
import type { Client, MaterialAllocation, OrderFollowUpStep, UnifiedProductionOrder } from '@/lib/types/database';

const toastMock = {
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
};

const fetchCompletedOrdersMock = vi.fn<() => Promise<UnifiedProductionOrder[]>>();
const fetchClientsMock = vi.fn<() => Promise<Client[]>>();
const reopenProductionOrderMock = vi.fn();
const deleteProductionOrderMock = vi.fn();
const repeatOrderMock = vi.fn();

vi.mock('@/components/Toast', () => ({
  useToast: () => toastMock,
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    canPerform: () => true,
    canAccessView: () => true,
    role: 'admin',
    user: { id: 'u-1', name: 'Admin', role: 'admin', is_active: true, email: 'admin@ffstock.internal' },
  }),
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    channel: () => ({
      on: function () {
        return this;
      },
      subscribe: () => ({}),
    }),
    removeChannel: vi.fn(),
  },
}));

vi.mock('@/lib/useMediaQuery', () => ({
  useMediaQuery: () => true,
}));

vi.mock('@/lib/queries', () => ({
  fetchCompletedOrders: (...args: unknown[]) => fetchCompletedOrdersMock(...(args as [])),
  fetchClients: (...args: unknown[]) => fetchClientsMock(...(args as [])),
  reopenProductionOrder: (...args: unknown[]) => reopenProductionOrderMock(...args),
  deleteProductionOrder: (...args: unknown[]) => deleteProductionOrderMock(...args),
  repeatOrder: (...args: unknown[]) => repeatOrderMock(...args),
}));

const CLIENTS: Client[] = [
  {
    id: 'cli-1',
    name: 'Aurora Perfumes',
    company_name: null,
    email: null,
    phone: null,
    preferences: null,
    status: 'active',
    created_at: '2026-12-01T00:00:00Z',
  },
];

function makeStep(status: 'yes' | 'no' | 'pending'): OrderFollowUpStep {
  return {
    id: `step-${Math.random()}`,
    order_id: 'ord-hist-1',
    step_key: 'order_confirmed',
    label: 'Order Confirmed',
    group_name: 'Order',
    sort_order: 1,
    party_type: 'client',
    status,
    custom_message: null,
    updated_by: 'Admin',
    updated_by_user_id: null,
    updated_at: '2026-12-01T00:00:00Z',
    created_at: '2026-12-01T00:00:00Z',
  };
}

function makeAlloc(overrides: Partial<MaterialAllocation> = {}): MaterialAllocation {
  return {
    id: 'alloc-1',
    order_id: 'ord-hist-1',
    component_name: 'Bottles',
    sort_order: 1,
    source: 'vendor',
    description: null,
    vendor_id: 'sup-1',
    stock_item_id: 'item-1',
    timeline: null,
    status: 'received',
    received_at: '2026-12-02T00:00:00Z',
    remarks: null,
    created_at: '2026-12-01T00:00:00Z',
    qty: 1000,
    qty_received: 1000,
    inward_batch_id: 'bat-1',
    receipt_id: null,
    location: 'Raw Stock Bay A',
    inward_batch: { id: 'bat-1', batch_no: 'BAT-2026-099', location: 'Raw Stock Bay A' },
    stock_item: { id: 'item-1', name: '100ml Clear Glass Bottle', category: 'Bottles', created_at: '2026-12-01T00:00:00Z' },
    vendor: { id: 'sup-1', name: 'Shree Glass Works', contact: null, created_at: '2026-12-01T00:00:00Z' },
    ...overrides,
  };
}

function makeArchivedOrder(overrides: Partial<UnifiedProductionOrder> = {}): UnifiedProductionOrder {
  return {
    id: 'ord-hist-1',
    order_no: 'ORD-501',
    client_id: 'cli-1',
    product_name: 'Velvet Amber 100ml',
    variants: ['50ml', '100ml'],
    total_qty: 1000,
    due_date: null,
    status: 'completed',
    notes: 'Priority export dispatch with shrink wrap',
    completed_at: '2026-12-03T00:00:00Z',
    created_at: '2026-12-01T00:00:00Z',
    client: CLIENTS[0],
    material_allocations: [makeAlloc()],
    follow_up_steps: [makeStep('yes'), makeStep('pending')],
    batch_details: [
      {
        id: 'bd-hist-1',
        order_id: 'ord-hist-1',
        sort_order: 1,
        fragrance_name: 'Royal Oud Extrait',
        party_name: 'Aurora Perfumes',
        variants: [
          { variant: '50ml', qty: 400 },
          { variant: '100ml', qty: 600 },
        ],
        total_qty: 1000,
        updated_by: 'Admin',
        updated_by_user_id: null,
        updated_at: '2026-12-02T00:00:00Z',
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
    ...overrides,
  };
}

describe('OrderHistoryView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchClientsMock.mockResolvedValue(CLIENTS);
  });

  it('shows order notes, follow-up summary, batch details, BOM qty, SKU, vendor, and clickable batch deep-link', async () => {
    const onViewChange = vi.fn();
    fetchCompletedOrdersMock.mockResolvedValue([makeArchivedOrder()]);

    render(<OrderHistoryView onViewChange={onViewChange} />);

    expect(await screen.findByText('ORD-501')).toBeInTheDocument();
    expect(screen.getByText('Follow-Ups 1/2 Yes')).toBeInTheDocument();

    // Expand the order card
    fireEvent.click(screen.getByRole('button', { name: 'Toggle details for ORD-501' }));

    expect(await screen.findByText('Priority export dispatch with shrink wrap')).toBeInTheDocument();
    expect(screen.getByText('100ml Clear Glass Bottle')).toBeInTheDocument();
    expect(screen.getByText('Shree Glass Works')).toBeInTheDocument();
    expect(screen.getByText('#1 Royal Oud Extrait')).toBeInTheDocument();
    expect(screen.getByText(/Variants Name:/i)).toBeInTheDocument();
    expect(screen.getByText('50ml:')).toBeInTheDocument();
    expect(screen.getByText('400')).toBeInTheDocument();

    const batchBtn = screen.getByRole('button', { name: /BAT-2026-099/i });
    fireEvent.click(batchBtn);
    expect(onViewChange).toHaveBeenCalledWith('items', {
      activeTab: 'batches',
      batchId: 'BAT-2026-099',
    });
  });

  it('prevents deleting orders with received allocations and offers Reopen Order Instead', async () => {
    const onViewChange = vi.fn();
    fetchCompletedOrdersMock.mockResolvedValue([makeArchivedOrder()]);
    reopenProductionOrderMock.mockResolvedValue({
      ...makeArchivedOrder(),
      status: 'in_progress',
    });

    render(<OrderHistoryView onViewChange={onViewChange} />);
    await screen.findByText('ORD-501');

    fireEvent.click(screen.getByText('Velvet Amber 100ml'));
    fireEvent.click(await screen.findByRole('button', { name: /Delete Order/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/cannot be cascade-deleted/i)).toBeInTheDocument();

    // Clicking "Reopen Order Instead" transitions into Reopen confirm modal instead of deleteProductionOrder
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reopen Order Instead' }));
    expect(deleteProductionOrderMock).not.toHaveBeenCalled();

    const reopenDialog = await screen.findByRole('dialog');
    expect(within(reopenDialog).getByText('Reopen Order ORD-501?')).toBeInTheDocument();
    fireEvent.click(within(reopenDialog).getByRole('button', { name: 'Yes, Reopen Order' }));

    await waitFor(() => {
      expect(reopenProductionOrderMock).toHaveBeenCalledWith('ord-hist-1');
    });
    expect(onViewChange).toHaveBeenCalledWith('orders', { orderId: 'ord-hist-1' });
  });

  it('allows permanent deletion when an archived order has zero received/linked allocations', async () => {
    fetchCompletedOrdersMock.mockResolvedValue([
      makeArchivedOrder({
        id: 'ord-hist-clean',
        order_no: 'ORD-502',
        status: 'cancelled',
        material_allocations: [
          makeAlloc({
            id: 'alloc-pending',
            status: 'pending',
            inward_batch_id: null,
            receipt_id: null,
            inward_batch: null,
            received_at: null,
            qty_received: null,
          }),
        ],
      }),
    ]);
    deleteProductionOrderMock.mockResolvedValue(undefined);

    render(<OrderHistoryView />);
    await screen.findByText('ORD-502');

    fireEvent.click(screen.getByText('Velvet Amber 100ml'));
    fireEvent.click(await screen.findByRole('button', { name: /Delete Order/i }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete Order' }));

    await waitFor(() => {
      expect(deleteProductionOrderMock).toHaveBeenCalledWith('ord-hist-clean');
    });
  });

  it('renders Variants Name as "-" without falling back to client name in expanded and print views', async () => {
    fetchCompletedOrdersMock.mockResolvedValue([
      makeArchivedOrder({
        batch_details: [
          {
            id: 'bd-hist-empty',
            order_id: 'ord-hist-1',
            sort_order: 1,
            fragrance_name: 'Royal Oud Extrait',
            party_name: null,
            variants: [{ variant: '100ml', qty: 1000 }],
            total_qty: 1000,
            updated_by: 'Admin',
            updated_by_user_id: null,
            updated_at: '2026-12-02T00:00:00Z',
            created_at: '2026-12-01T00:00:00Z',
          },
        ],
      }),
    ]);

    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    const { container } = render(<OrderHistoryView />);

    expect(await screen.findByText('ORD-501')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Toggle details for ORD-501' }));

    const labelEl = await screen.findByText(/Variants Name:/i);
    expect(labelEl).toHaveTextContent('Variants Name: -');
    expect(labelEl).not.toHaveTextContent('Aurora Perfumes');

    fireEvent.click(screen.getByRole('button', { name: /Print/i }));

    await waitFor(() => {
      expect(container.querySelector('[data-print-sheet]')).toBeInTheDocument();
    });
    const printSheet = container.querySelector('[data-print-sheet]') as HTMLElement;
    const variantsHeader = within(printSheet).getByRole('columnheader', { name: 'Variants Name' });
    const batchTable = variantsHeader.closest('table')!;
    expect(within(batchTable).getByText('Royal Oud Extrait')).toBeInTheDocument();
    expect(within(batchTable).getByText('-')).toBeInTheDocument();
    expect(within(batchTable).queryByText('Aurora Perfumes')).not.toBeInTheDocument();

    printSpy.mockRestore();
  });

  it('displays read-only Not Applicable badge and excluded component drawer on archived orders', async () => {
    fetchCompletedOrdersMock.mockResolvedValue([
      makeArchivedOrder({
        material_allocations: [
          makeAlloc(),
          makeAlloc({
            id: 'alloc-na-coat',
            component_name: 'Coating',
            sort_order: 7,
            status: 'not_applicable',
            description: 'No exterior coating',
            inward_batch_id: null,
            inward_batch: null,
            received_at: null,
            qty_received: null,
          }),
        ],
      }),
    ]);

    render(<OrderHistoryView />);

    expect(await screen.findByText('BOM 1/1')).toBeInTheDocument();
    expect(screen.getByText('1 N/A')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Toggle details for ORD-501' }));

    expect(await screen.findByText('Excluded Not Applicable Components (1)')).toBeInTheDocument();
    expect(screen.getByText('Coating')).toBeInTheDocument();
    expect(screen.getByText('(No exterior coating)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Restore/i })).not.toBeInTheDocument();
  });
});
