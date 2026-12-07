// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { OrdersView } from '../../OrdersView';
import type {
  Client,
  Item,
  MaterialAllocation,
  MaterialAllocationWithVendorRelations,
  OrderFollowUpStep,
  Stage,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';

const toastMock = {
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
};

const useUnifiedOrdersDataMock = vi.fn();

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

vi.mock('@/lib/useMediaQuery', () => ({
  useMediaQuery: () => true,
}));

vi.mock('@/lib/queries', () => ({
  fetchUnassignedBottleBatches: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../items/AddItemModal', () => ({
  AddItemModal: () => null,
}));

vi.mock('../OrderPrintSheet', () => ({
  OrderPrintSheet: () => null,
}));

vi.mock('../useUnifiedOrdersData', () => ({
  useUnifiedOrdersData: (...args: unknown[]) => useUnifiedOrdersDataMock(...args),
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

const SUPPLIERS: Supplier[] = [
  {
    id: 'sup-1',
    name: 'Shree Glass Works',
    contact: '9999999999',
    created_at: '2026-12-01T00:00:00Z',
  },
];

const ITEMS: Item[] = [
  {
    id: 'item-1',
    name: '100ml Clear Glass Bottle',
    category: 'Bottles',
    unit: 'pcs',
    created_at: '2026-12-01T00:00:00Z',
  },
];

const STAGES: Stage[] = [];

function makeStep(status: 'yes' | 'no' | 'pending'): OrderFollowUpStep {
  return {
    id: `step-${Math.random()}`,
    order_id: 'ord-1',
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
    id: 'alloc-bottles',
    order_id: 'ord-1',
    component_name: 'Bottles',
    sort_order: 1,
    source: 'vendor',
    description: null,
    vendor_id: 'sup-1',
    stock_item_id: 'item-1',
    timeline: '2020-01-01',
    status: 'pending',
    received_at: null,
    remarks: null,
    created_at: '2026-12-01T00:00:00Z',
    qty: 1000,
    qty_received: null,
    inward_batch_id: null,
    receipt_id: null,
    location: 'Raw Stock Bay A',
    inward_batch: null,
    ...overrides,
  };
}

function makeOrder(overrides: Partial<UnifiedProductionOrder> = {}): UnifiedProductionOrder {
  return {
    id: 'ord-1',
    order_no: 'ORD-101',
    client_id: 'cli-1',
    product_name: 'Midnight Oud 100ml',
    variants: [],
    total_qty: 1000,
    due_date: null,
    status: 'in_progress',
    notes: 'Rush export order',
    completed_at: null,
    created_at: '2026-12-01T00:00:00Z',
    client: CLIENTS[0],
    material_allocations: [
      makeAlloc({ id: 'alloc-bottles', component_name: 'Bottles', sort_order: 1 }),
      makeAlloc({ id: 'alloc-coating', component_name: 'Coating', sort_order: 7, timeline: null }),
    ],
    follow_up_steps: [makeStep('pending')],
    batch_details: [],
    ...overrides,
  };
}

function buildHookValue(orders: UnifiedProductionOrder[]) {
  const overdueAlloc: MaterialAllocationWithVendorRelations = {
    ...makeAlloc({ id: 'alloc-bottles', timeline: '2020-01-01' }),
    order: { ...orders[0], client: CLIENTS[0] },
    vendor: SUPPLIERS[0],
    stock_item: ITEMS[0],
  };

  return {
    orders,
    recentlyReceived: [],
    recentSourceFilter: 'all' as const,
    setRecentSourceFilter: vi.fn(),
    pendingVendorAllocations: [overdueAlloc],
    orderReservedByItem: new Map<string, number>(),
    clients: CLIENTS,
    suppliers: SUPPLIERS,
    items: ITEMS,
    stages: STAGES,
    loading: false,
    error: null,
    includeCompleted: false,
    setIncludeCompleted: vi.fn(),
    includeCancelled: false,
    setIncludeCancelled: vi.fn(),
    expandedOrderIds: new Set(['ord-1']),
    setExpandedOrderIds: vi.fn(),
    setPinnedOrderId: vi.fn(),
    hasInitializedExpansionRef: { current: true },
    duplicatingAllocId: null,
    receiveModalTarget: null,
    setReceiveModalTarget: vi.fn(),
    loadData: vi.fn().mockResolvedValue(undefined),
    registerCreatedItems: vi.fn(),
    handleStepStatusChange: vi.fn().mockResolvedValue(true),
    handleStepMessageSave: vi.fn().mockResolvedValue(true),
    handleAllocationFieldChange: vi.fn().mockResolvedValue(true),
    handleInitiateReceive: vi.fn(),
    handleOpenCustomReceive: vi.fn(),
    executeReceiveAllocation: vi.fn().mockResolvedValue(true),
    executeRevertAllocation: vi.fn().mockResolvedValue(true),
    executeBulkVendorReceive: vi.fn().mockResolvedValue(true),
    handleDuplicateAllocationRow: vi.fn().mockResolvedValue(true),
    handleAddCustomAllocationRow: vi.fn().mockResolvedValue(true),
    handleDeleteAllocationRow: vi.fn().mockResolvedValue(true),
    handleAddBatchDetail: vi.fn().mockResolvedValue(true),
    handleUpdateBatchDetail: vi.fn().mockResolvedValue(true),
    handleDeleteBatchDetail: vi.fn().mockResolvedValue(true),
    handleCompleteOrder: vi.fn().mockResolvedValue(true),
    handleUpdateOrder: vi.fn().mockResolvedValue(true),
    handleCancelOrder: vi.fn().mockResolvedValue(true),
    handleReopenOrder: vi.fn().mockResolvedValue(true),
    handleRepeatOrder: vi.fn().mockResolvedValue(null),
    handleInitFollowUpSteps: vi.fn().mockResolvedValue(true),
    handleDeleteOrder: vi.fn().mockResolvedValue(true),
    handleCreateBatchOrders: vi.fn().mockResolvedValue({ createdOrders: [], failed: [] }),
    handleCreateQuickClient: vi.fn().mockResolvedValue(CLIENTS[0]),
    toggleOrderExpand: vi.fn(),
    expandOrders: vi.fn(),
    collapseAllOrders: vi.fn(),
  };
}

describe('OrdersView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('routes Overdue Vendor KPI directly to Pending by Supplier with overdue filter', async () => {
    const hookVal = buildHookValue([makeOrder()]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    const overdueBtn = screen.getByRole('button', { name: /Overdue Vendor/i });
    fireEvent.click(overdueBtn);

    expect(await screen.findByRole('heading', { name: 'Shree Glass Works' })).toBeInTheDocument();
    const overdueFilterBtn = screen.getByRole('button', { name: /Overdue \(1\)/i });
    expect(overdueFilterBtn.className).toContain('text-rose-700');
  });

  it('warns about pending follow-up steps before completing an order', async () => {
    const hookVal = buildHookValue([makeOrder()]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    const completeBtn = await screen.findByTitle(/Complete order and move to Order History/i);
    fireEvent.click(completeBtn);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Complete Order ORD-101?')).toBeInTheDocument();
    expect(within(dialog).getByText(/follow-up checkpoint\(s\)/i)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, Complete Order' }));

    await waitFor(() => {
      expect(hookVal.handleCompleteOrder).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'ord-1' })
      );
    });
  });

  it('exposes Sync pending BOM quantities toggle inside Edit Order modal', async () => {
    const hookVal = buildHookValue([makeOrder()]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    const editBtn = await screen.findByTitle(/Edit product name, target quantity/i);
    fireEvent.click(editBtn);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Edit Order ORD-101')).toBeInTheDocument();

    const syncCheckbox = within(dialog).getByRole('checkbox');
    fireEvent.click(syncCheckbox);

    fireEvent.submit(dialog.querySelector('form')!);

    await waitFor(() => {
      expect(hookVal.handleUpdateOrder).toHaveBeenCalledWith(
        'ord-1',
        expect.objectContaining({
          product_name: 'Midnight Oud 100ml',
          total_qty: 1000,
          syncPendingBomQty: true,
        })
      );
    });
  });

  it('shows OD-03 confirmation warning before marking finishing service done while Bottles are pending', async () => {
    const hookVal = buildHookValue([makeOrder()]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    const markDoneButtons = await screen.findAllByRole('button', { name: /Mark Done/i });
    fireEvent.click(markDoneButtons[0]);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Mark Coating Done Early?')).toBeInTheDocument();
    expect(hookVal.handleInitiateReceive).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, Proceed Anyway' }));

    await waitFor(() => {
      expect(hookVal.handleInitiateReceive).toHaveBeenCalledTimes(1);
    });
  });

  it('does not render any of the 8 deprecated follow-up steps and renders interleaved Section 1, 2, 4 & Batch Details order', async () => {
    const orderWithFullContext = makeOrder({
      material_allocations: [
        makeAlloc({ id: 'alloc-bottles', component_name: 'Bottles', sort_order: 1 }),
        makeAlloc({ id: 'alloc-raw', component_name: 'Raw Material', sort_order: 2, timeline: null }),
        makeAlloc({ id: 'alloc-sticker', component_name: 'Sticker', sort_order: 3, timeline: null }),
        makeAlloc({ id: 'alloc-box', component_name: 'Box', sort_order: 4, timeline: null }),
        makeAlloc({ id: 'alloc-atomizer', component_name: 'Atomizer', sort_order: 5, timeline: null }),
        makeAlloc({ id: 'alloc-cap', component_name: 'Cap', sort_order: 6, timeline: null }),
        makeAlloc({ id: 'alloc-coating', component_name: 'Coating', sort_order: 7, timeline: null }),
        makeAlloc({ id: 'alloc-printing', component_name: 'Printing', sort_order: 8, timeline: null }),
        makeAlloc({ id: 'alloc-inner', component_name: 'Inner Outer', sort_order: 9, timeline: null }),
        makeAlloc({ id: 'alloc-cello', component_name: 'Cellophane', sort_order: 10, timeline: null }),
      ],
      follow_up_steps: [
        makeStep('pending'),
        {
          ...makeStep('pending'),
          id: 'step-box-kl',
          step_key: 'box_keyline_received',
          label: 'Box Keyline Received',
          group_name: 'Box & Keyline',
          sort_order: 2,
          party_type: 'vendor',
        },
        {
          ...makeStep('pending'),
          id: 'step-box-sent',
          step_key: 'box_keyline_sent_to_party',
          label: 'Send Box Keyline to Party',
          group_name: 'Box & Keyline',
          sort_order: 3,
          party_type: 'client',
        },
        {
          ...makeStep('pending'),
          id: 'step-box-design',
          step_key: 'box_design_received',
          label: 'Box Design Received',
          group_name: 'Box & Keyline',
          sort_order: 4,
          party_type: 'client',
        },
        {
          ...makeStep('pending'),
          id: 'step-colour',
          step_key: 'bottle_colour_approval',
          label: 'Bottle Colour Approval',
          group_name: 'Bottles & Bottle Finish',
          sort_order: 5,
          party_type: 'client',
        },
        {
          ...makeStep('pending'),
          id: 'step-bdesign',
          step_key: 'bottle_design_status',
          label: 'Bottle Design Status',
          group_name: 'Bottles & Bottle Finish',
          sort_order: 6,
          party_type: 'client',
        },
        {
          ...makeStep('pending'),
          id: 'step-pos',
          step_key: 'bottle_printing_positive',
          label: 'Bottle Printing (+Positive)',
          group_name: 'Bottles & Bottle Finish',
          sort_order: 7,
          party_type: 'internal',
        },
        {
          ...makeStep('pending'),
          id: 'step-stk-dim',
          step_key: 'sticker_dimension_to_party',
          label: 'Sticker Dimension to Party',
          group_name: 'Sticker & Labels',
          sort_order: 8,
          party_type: 'client',
        },
        {
          ...makeStep('pending'),
          id: 'step-stk-des',
          step_key: 'sticker_design_received',
          label: 'Sticker Design Received',
          group_name: 'Sticker & Labels',
          sort_order: 9,
          party_type: 'client',
        },
        // Legacy removed steps that must stay hidden
        {
          ...makeStep('pending'),
          id: 'step-box-ord',
          step_key: 'box_order_status',
          label: 'Box Order Status',
          sort_order: 5,
        },
        {
          ...makeStep('pending'),
          id: 'step-bot-ord',
          step_key: 'bottle_order_status',
          label: 'Bottle Order Status',
          sort_order: 6,
        },
        {
          ...makeStep('pending'),
          id: 'step-col-ord',
          step_key: 'bottle_colour_order_status',
          label: 'Bottle Colour Order Status',
          sort_order: 6,
        },
        {
          ...makeStep('pending'),
          id: 'step-prt-st',
          step_key: 'bottle_printing_status',
          label: 'Bottle Printing Status',
          sort_order: 9,
        },
        {
          ...makeStep('pending'),
          id: 'step-cap',
          step_key: 'cap_status',
          label: 'Cap Status',
          sort_order: 10,
        },
        {
          ...makeStep('pending'),
          id: 'step-cd',
          step_key: 'card_design_status',
          label: 'Card Design Status',
          sort_order: 11,
        },
        {
          ...makeStep('pending'),
          id: 'step-co',
          step_key: 'card_order_status',
          label: 'Card Order Status',
          sort_order: 12,
        },
        {
          ...makeStep('pending'),
          id: 'step-so',
          step_key: 'sticker_order_status',
          label: 'Sticker Order Status',
          sort_order: 13,
        },
      ],
    });
    const hookVal = buildHookValue([orderWithFullContext]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    expect(await screen.findByText('Bottle Colour Approval')).toBeInTheDocument();
    expect(screen.getByText('Sticker Dimension to Party')).toBeInTheDocument();
    expect(screen.getByText('Sticker Design Received')).toBeInTheDocument();
    expect(screen.getByText('Batch Details')).toBeInTheDocument();

    for (const removedLabel of [
      'Box Order Status',
      'Bottle Order Status',
      'Bottle Colour Order Status',
      'Bottle Printing Status',
      'Cap Status',
      'Card Design Status',
      'Card Order Status',
      'Sticker Order Status',
    ]) {
      expect(screen.queryByText(removedLabel)).not.toBeInTheDocument();
    }

    const assertBefore = (first: HTMLElement, second: HTMLElement) => {
      expect(
        Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)
      ).toBe(true);
    };

    // Section 1: Bottles -> Bottle Colour Approval -> Coating -> Bottle Design Status -> Bottle Printing (+Positive) -> Printing
    const bottlesCell = screen.getByText('Bottles');
    const colourApproval = screen.getByText('Bottle Colour Approval');
    const coatingCell = screen.getByText('Coating');
    const designStatus = screen.getByText('Bottle Design Status');
    const positiveStep = screen.getByText('Bottle Printing (+Positive)');
    const printingCell = screen.getByText('Printing');

    assertBefore(bottlesCell, colourApproval);
    assertBefore(colourApproval, coatingCell);
    assertBefore(coatingCell, designStatus);
    assertBefore(designStatus, positiveStep);
    assertBefore(positiveStep, printingCell);

    // Section 2: Keyline/Design steps before Box BOM
    const boxKeyline = screen.getByText('Box Keyline Received');
    const boxDesign = screen.getByText('Box Design Received');
    const boxCell = screen.getByText('Box');
    assertBefore(boxKeyline, boxDesign);
    assertBefore(boxDesign, boxCell);

    // Section 4: Sticker Dimension -> Sticker Design -> Sticker BOM
    const stkDim = screen.getByText('Sticker Dimension to Party');
    const stkDes = screen.getByText('Sticker Design Received');
    const stkCell = screen.getByText('Sticker');
    assertBefore(stkDim, stkDes);
    assertBefore(stkDes, stkCell);

    // Section 6: Raw Material -> Batch Details
    const rawMatCell = screen.getByText('Raw Material');
    const batchDetailsHeader = screen.getByText('Batch Details');
    assertBefore(rawMatCell, batchDetailsHeader);
  });
});
