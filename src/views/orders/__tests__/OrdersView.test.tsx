// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { Card } from '@/components/ui';
import { addDaysToIsoDate, getTodayDateString } from '@/lib/utils';
import { OrdersView } from '../../OrdersView';
import { BomAllocationRow } from '../BomAllocationRow';
import type { ReceiveModalTarget } from '../useUnifiedOrdersData';
import type {
  Client,
  FollowUpStage,
  Item,
  MaterialAllocation,
  MaterialAllocationWithVendorRelations,
  OrderFollowUpStep,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';

const { downloadBatchExcelMock, downloadPrintingExcelMock } = vi.hoisted(() => ({
  downloadBatchExcelMock: vi.fn().mockResolvedValue('ORD-101_Batch_Details.xlsx'),
  downloadPrintingExcelMock: vi.fn().mockResolvedValue('ORD-101_Printing_Details.xlsx'),
}));

const canPerformMock = vi.fn<(perm?: string) => boolean>(() => true);

vi.mock('../orderExcelExports', async () => {
  const actual = await vi.importActual<typeof import('../orderExcelExports')>('../orderExcelExports');
  return {
    ...actual,
    downloadBatchDetailsExcel: downloadBatchExcelMock,
    downloadPrintingDetailsExcel: downloadPrintingExcelMock,
  };
});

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
    canPerform: (perm?: string) => canPerformMock(perm),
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

const STAGES: FollowUpStage[] = [];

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
    canPerformMock.mockImplementation(() => true);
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

  it('surfaces migration warning in OrdersView and Section 4 when DB stages lack new sticker rows', async () => {
    const legacyStages: FollowUpStage[] = [
      {
        id: 'st-1',
        step_key: 'order_confirmed',
        label: 'Order Confirmed',
        group_name: 'Order & Box Keyline',
        sort_order: 1,
        party_type: 'client',
        is_active: true,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: 'st-15',
        step_key: 'sticker_order_status',
        label: 'Sticker Order Status',
        group_name: 'Caps, Cards & Stickers',
        sort_order: 15,
        party_type: 'vendor',
        is_active: true,
        created_at: '2026-12-01T00:00:00Z',
      },
    ];
    const orderWithoutStickerSteps = makeOrder({
      material_allocations: [makeAlloc({ id: 'alloc-sticker', component_name: 'Sticker', sort_order: 3 })],
      follow_up_steps: [makeStep('pending')],
    });
    const hookVal = { ...buildHookValue([orderWithoutStickerSteps]), stages: legacyStages };
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    expect(
      await screen.findByText('Database Migration Required for New Sticker & Batch Details Rows')
    ).toBeInTheDocument();
    expect(screen.getAllByText(/20261208000000_update_order_sections_and_batch_details\.sql/).length).toBeGreaterThanOrEqual(2);
  });

  it('offers Sync Sticker Checkpoints in Section 4 when DB has sticker stages but order lacks them', async () => {
    const modernStages: FollowUpStage[] = [
      {
        id: 'st-1',
        step_key: 'order_confirmed',
        label: 'Order Confirmed',
        group_name: 'Order Confirmation',
        sort_order: 1,
        party_type: 'client',
        is_active: true,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: 'st-8',
        step_key: 'sticker_dimension_to_party',
        label: 'Sticker Dimension to Party',
        group_name: 'Sticker & Labels',
        sort_order: 8,
        party_type: 'client',
        is_active: true,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: 'st-9',
        step_key: 'sticker_design_received',
        label: 'Sticker Design Received',
        group_name: 'Sticker & Labels',
        sort_order: 9,
        party_type: 'client',
        is_active: true,
        created_at: '2026-12-01T00:00:00Z',
      },
    ];
    const orderMissingStickerSteps = makeOrder({
      material_allocations: [makeAlloc({ id: 'alloc-sticker', component_name: 'Sticker', sort_order: 3 })],
      follow_up_steps: [makeStep('pending')],
    });
    const hookVal = { ...buildHookValue([orderMissingStickerSteps]), stages: modernStages };
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    const syncBtn = await screen.findByRole('button', { name: 'Sync Sticker Checkpoints' });
    fireEvent.click(syncBtn);

    await waitFor(() => {
      expect(hookVal.handleInitFollowUpSteps).toHaveBeenCalledWith('ord-1');
    });
  });

  it('removes cluttered labels (subtitles, Cards, Raw Material section label, gate/section toolbars) from order cards', async () => {
    const hookVal = buildHookValue([
      makeOrder({
        material_allocations: [
          makeAlloc({ id: 'a1', component_name: 'Bottles', sort_order: 1 }),
          makeAlloc({ id: 'a3', component_name: 'Sticker', sort_order: 3 }),
          makeAlloc({ id: 'a4', component_name: 'Box', sort_order: 4 }),
          makeAlloc({ id: 'a9', component_name: 'Inner Outer', sort_order: 9 }),
        ],
      }),
    ]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    expect(await screen.findByText('Inner/Outer & Cellophane')).toBeInTheDocument();
    expect(screen.getByText('Batch Details & Custom')).toBeInTheDocument();

    for (const removedUiText of [
      'Cards, Inner/Outer & Cellophane',
      'Raw Material & Custom Components',
      'Commercial Confirmation Gate',
      'Contextual Component Sections',
      'Bottles, Coating & Printing BOM + Colour, Design & Positive Follow-Ups',
      'Keyline & Box Design Follow-Ups + Box BOM',
      'Atomizer & Cap BOM',
      'Sticker Dimension & Design Follow-Ups + Sticker BOM',
      'Inner Outer & Cellophane BOM',
    ]) {
      expect(screen.queryByText(removedUiText)).not.toBeInTheDocument();
    }
  });

  it('lets users inspect and update Stickers, Bottles, and Boxes across all orders in By Component mode', async () => {
    const order1 = makeOrder({
      id: 'ord-1',
      order_no: 'ORD-101',
      product_name: 'Midnight Oud',
      material_allocations: [
        makeAlloc({ id: 'a1-bot', order_id: 'ord-1', component_name: 'Bottles', sort_order: 1 }),
        makeAlloc({ id: 'a1-stk', order_id: 'ord-1', component_name: 'Sticker', sort_order: 3, description: 'Front Gold Sticker' }),
        makeAlloc({ id: 'a1-box', order_id: 'ord-1', component_name: 'Box', sort_order: 4, description: 'Rigid Magnet Box' }),
      ],
      follow_up_steps: [
        {
          ...makeStep('pending'),
          id: 's1-stk',
          order_id: 'ord-1',
          step_key: 'sticker_design_received',
          label: 'Sticker Design Received',
          group_name: 'Sticker & Labels',
          sort_order: 9,
        },
        {
          ...makeStep('pending'),
          id: 's1-box',
          order_id: 'ord-1',
          step_key: 'box_design_received',
          label: 'Box Design Received',
          group_name: 'Box & Keyline',
          sort_order: 4,
        },
      ],
    });
    const order2 = makeOrder({
      id: 'ord-2',
      order_no: 'ORD-102',
      product_name: 'Velvet Rose',
      material_allocations: [
        makeAlloc({ id: 'a2-bot', order_id: 'ord-2', component_name: 'Bottles', sort_order: 1 }),
        makeAlloc({ id: 'a2-stk', order_id: 'ord-2', component_name: 'Sticker', sort_order: 3, description: 'Matte Black Sticker' }),
        makeAlloc({ id: 'a2-box', order_id: 'ord-2', component_name: 'Box', sort_order: 4 }),
      ],
      follow_up_steps: [
        {
          ...makeStep('yes'),
          id: 's2-stk',
          order_id: 'ord-2',
          step_key: 'sticker_design_received',
          label: 'Sticker Design Received',
          group_name: 'Sticker & Labels',
          sort_order: 9,
        },
      ],
    });

    const hookVal = buildHookValue([order1, order2]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    fireEvent.click(screen.getByRole('button', { name: /By Component/i }));

    // Defaults to Sticker & Labels: both orders' sticker data visible together
    expect(await screen.findByText('ORD-101')).toBeInTheDocument();
    expect(screen.getByText('ORD-102')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Front Gold Sticker')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Matte Black Sticker')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Rigid Magnet Box')).not.toBeInTheDocument();

    // Update a Sticker step inline from By Component
    const stickerRadios = screen.getAllByRole('radio', { name: 'Yes' });
    fireEvent.click(stickerRadios[0]);
    expect(hookVal.handleStepStatusChange).toHaveBeenCalledWith('ord-1', 's1-stk', 'yes');

    // Switch to Box & Keyline in 1 click
    fireEvent.click(screen.getByRole('button', { name: /Box & Keyline/i }));
    expect(await screen.findByDisplayValue('Rigid Magnet Box')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Front Gold Sticker')).not.toBeInTheDocument();

    // Switch to Bottles & Finish in 1 click
    fireEvent.click(screen.getByRole('button', { name: /Bottles & Finish/i }));
    expect(screen.getAllByText('Bottles').length).toBe(2);

    // Toggle Summary Table for 1-row-per-order comparison
    fireEvent.click(screen.getByRole('button', { name: /Summary Table/i }));
    expect(screen.getByRole('columnheader', { name: /Checkpoints/i })).toBeInTheDocument();
    expect(screen.getByText('ORD-101')).toBeInTheDocument();
    expect(screen.getByText('ORD-102')).toBeInTheDocument();
  });

  it('preserves By Component category & Summary Table layout across tab switches and shows step notes in Summary Table', async () => {
    const order = makeOrder({
      id: 'ord-1',
      order_no: 'ORD-101',
      product_name: 'Midnight Oud',
      material_allocations: [
        makeAlloc({ id: 'a1-box', order_id: 'ord-1', component_name: 'Box', sort_order: 4, description: 'Rigid Magnet Box' }),
      ],
      follow_up_steps: [
        {
          ...makeStep('pending'),
          id: 's1-box',
          order_id: 'ord-1',
          step_key: 'box_design_received',
          label: 'Box Design Received',
          group_name: 'Box & Keyline',
          sort_order: 4,
          custom_message: 'Waiting for gold foil die line',
        },
      ],
    });
    const hookVal = buildHookValue([order]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    fireEvent.click(screen.getByRole('button', { name: /By Component/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Box & Keyline/i }));
    fireEvent.click(screen.getByRole('button', { name: /Summary Table/i }));

    expect(await screen.findByText('Note: Waiting for gold foil die line')).toBeInTheDocument();
    // Neutral '0' badge shown for categories with zero active items (e.g. Cap & Atomizer)
    expect(screen.getByRole('button', { name: /Cap & Atomizer/i })).toHaveTextContent('0');

    // Open order -> switches to By Order, then return to By Component -> Box & Keyline + Summary Table stays active
    fireEvent.click(screen.getByRole('button', { name: /^Open$/i }));
    expect(screen.getByPlaceholderText(/Search Order #, product, client, material, or step note/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /By Component/i }));
    expect(await screen.findByText('Note: Waiting for gold foil die line')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Checkpoints/i })).toBeInTheDocument();
  });

  it('jumps directly from a section in By Order mode to that exact category in By Component mode', async () => {
    const order = makeOrder({
      material_allocations: [
        makeAlloc({ id: 'a1', component_name: 'Bottles', sort_order: 1 }),
        makeAlloc({ id: 'a2', component_name: 'Box', sort_order: 4, description: 'Rigid Gold Box' }),
      ],
    });
    const hookVal = buildHookValue([order]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    const jumpBtn = await screen.findByTitle('Compare Box & Keyline across all active orders');
    fireEvent.click(jumpBtn);

    expect(await screen.findByDisplayValue('Rigid Gold Box')).toBeInTheDocument();
  });

  it('Card preserves p-5 for py-12 and sm:p-6 while allowing explicit p-0 and p-3.5 overrides', () => {
    const { container } = render(
      <div>
        <Card className="py-12">Outward</Card>
        <Card className="sm:p-6">Login</Card>
        <Card className="p-0">Bleed</Card>
        <Card className="p-3.5">Compact</Card>
      </div>
    );
    const cards = Array.from(container.firstElementChild?.children ?? []) as HTMLElement[];
    expect(cards[0].className).toContain('p-5');
    expect(cards[1].className).toContain('p-5');
    expect(cards[2].className).not.toContain('p-5');
    expect(cards[3].className).not.toContain('p-5');
  });

  it('toggles KPI filters while preserving client selection and resets supplier filters on Overdue Vendor', async () => {
    const order1 = makeOrder({
      id: 'ord-1',
      order_no: 'ORD-101',
      client_id: 'cli-1',
      follow_up_steps: [makeStep('yes')],
    });
    const order2 = makeOrder({
      id: 'ord-2',
      order_no: 'ORD-102',
      client_id: 'cli-2',
      client: { ...CLIENTS[0], id: 'cli-2', name: 'Maison Noir' },
      follow_up_steps: [makeStep('pending')],
    });
    const hookVal = {
      ...buildHookValue([order1, order2]),
      clients: [CLIENTS[0], { ...CLIENTS[0], id: 'cli-2', name: 'Maison Noir' }],
    };
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    const clientPicker = await screen.findByRole('button', { name: 'Filter by Client' });
    fireEvent.click(clientPicker);
    const clientListbox = await screen.findByRole('listbox', { name: 'Filter by Client' });
    fireEvent.click(within(clientListbox).getByRole('option', { name: /Aurora Perfumes/i }));

    const confirmedCard = screen.getByRole('button', { name: /Confirmed.*Party approved/i });
    fireEvent.click(confirmedCard);
    expect(screen.getByRole('button', { name: 'Filter by Client' })).toHaveTextContent('Aurora Perfumes');
    expect(screen.getByText('ORD-101')).toBeInTheDocument();
    expect(screen.queryByText('ORD-102')).not.toBeInTheDocument();

    // Clicking active KPI card again toggles it back off
    fireEvent.click(confirmedCard);
    const readinessGroup = screen.getByRole('group', { name: 'Follow-up readiness filters' });
    expect(within(readinessGroup).getByRole('button', { name: /^All/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // Stale supplier search in By Supplier is cleared when clicking Overdue Vendor KPI
    fireEvent.click(screen.getByRole('button', { name: /By Supplier/i }));
    const supSearch = await screen.findByPlaceholderText(/Search by supplier, component/i);
    fireEvent.change(supSearch, { target: { value: 'NonExistentVendor' } });
    fireEvent.click(screen.getByRole('button', { name: /Overdue Vendor/i }));
    expect(await screen.findByRole('heading', { name: 'Shree Glass Works' })).toBeInTheDocument();
  });

  it('supports deep-focus Back to Tracker breadcrumb, restores filters, and hides Back button on Reopen', async () => {
    const order1 = makeOrder({ id: 'ord-1', order_no: 'ORD-101', status: 'planning' });
    const order2 = makeOrder({
      id: 'ord-2',
      order_no: 'ORD-102',
      status: 'in_progress',
      material_allocations: [makeAlloc({ id: 'a2', order_id: 'ord-2', component_name: 'Box', sort_order: 4 })],
    });
    const hookVal = {
      ...buildHookValue([order1, order2]),
      handleReopenOrder: vi.fn().mockResolvedValue(order1),
    };
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    // Apply Planning filter in By Order
    fireEvent.click(await screen.findByRole('button', { name: /Planning \(1\)/i }));
    expect(screen.getByText('ORD-101')).toBeInTheDocument();
    expect(screen.queryByText('ORD-102')).not.toBeInTheDocument();

    // Jump to By Component -> Box & Keyline -> Open ORD-102
    fireEvent.click(screen.getByRole('button', { name: /By Component/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Box & Keyline/i }));
    fireEvent.click(screen.getByRole('button', { name: /Summary Table/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Open$/i }));

    expect(await screen.findByText(/Focused on/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Back to Tracker/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /By Component/i })).toBeInTheDocument();

    // Return to Tracker restores By Order filter snapshot on next visit to By Order
    fireEvent.click(screen.getByRole('button', { name: /Back to Tracker/i }));
    expect(await screen.findByRole('columnheader', { name: /Checkpoints/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /By Order/i }));
    expect(screen.getByText('ORD-101')).toBeInTheDocument();
    expect(screen.queryByText('ORD-102')).not.toBeInTheDocument();

    // Reopen from inside By Order focuses without Back to Tracker
    cleanup();
    const archivedOrder = makeOrder({ id: 'ord-arch', order_no: 'ORD-900', status: 'completed' });
    hookVal.orders = [archivedOrder, order2];
    hookVal.handleReopenOrder.mockResolvedValue(archivedOrder);
    render(<OrdersView />);
    const reopenButtons = await screen.findAllByRole('button', { name: /Reopen/i });
    fireEvent.click(reopenButtons[0]);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, Reopen Order' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Show All Orders/i })).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /Back to Tracker/i })).not.toBeInTheDocument();
  });

  it('isolates expanded sections via jump pills and collapses completed sections cleanly', async () => {
    const order = makeOrder({
      material_allocations: [
        makeAlloc({ id: 'a1', component_name: 'Bottles', sort_order: 1, status: 'pending' }),
        makeAlloc({ id: 'a2', component_name: 'Box', sort_order: 4, status: 'received' }),
      ],
      follow_up_steps: [
        makeStep('yes'),
        {
          ...makeStep('yes'),
          id: 's-box',
          step_key: 'box_design_received',
          label: 'Box Design Received',
          group_name: 'Box & Keyline',
          sort_order: 4,
        },
      ],
    });
    useUnifiedOrdersDataMock.mockReturnValue(buildHookValue([order]));

    render(<OrdersView />);

    const bottlesPill = await screen.findByRole('button', { name: '1. Bottles' });
    fireEvent.click(bottlesPill);
    expect(screen.getByText('Bottles')).toBeInTheDocument();
    expect(screen.queryByText('Box')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'All Sections' }));
    expect(screen.getByText('Box')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Collapse Done/i }));
    expect(screen.queryByText('Box')).not.toBeInTheDocument();
    expect(screen.getByText('Bottles')).toBeInTheDocument();
  });

  it('persists By Supplier filters across mode switches and syncs on navKey / initialVendorId changes', async () => {
    const order = makeOrder();
    const hookVal = {
      ...buildHookValue([order]),
      suppliers: [
        SUPPLIERS[0],
        { id: 'sup-2', name: 'Crystal Caps Co', contact: '8888888888', created_at: '2026-12-01T00:00:00Z' },
      ],
    };
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    const { rerender } = render(<OrdersView initialOrdersMode="supplier-pending" navKey={1} />);

    const supplierSelect = await screen.findByLabelText('Filter by Supplier');
    fireEvent.change(supplierSelect, { target: { value: 'sup-1' } });

    fireEvent.click(screen.getByRole('button', { name: /By Order/i }));
    fireEvent.click(screen.getByRole('button', { name: /By Supplier/i }));
    expect((await screen.findByLabelText('Filter by Supplier') as HTMLSelectElement).value).toBe('sup-1');

    rerender(<OrdersView initialOrdersMode="supplier-pending" initialVendorId="sup-2" navKey={2} />);
    expect((await screen.findByLabelText('Filter by Supplier') as HTMLSelectElement).value).toBe('sup-2');
  });

  it('filters RecentlyInwardedPanel rows via SearchInput and flushes draftTimeline on BomAllocationRow unmount', async () => {
    const order = makeOrder();
    const receivedItem: MaterialAllocationWithVendorRelations = {
      ...makeAlloc({ id: 'rec-1', component_name: 'Bottles', status: 'received', received_at: '2026-12-05T00:00:00Z' }),
      order: { ...order, order_no: 'ORD-777', product_name: 'Saffron Velvet', client: CLIENTS[0] },
      stock_item: { ...ITEMS[0], name: 'Crystal Vial 50ml' },
    };
    const hookVal = {
      ...buildHookValue([order]),
      recentlyReceived: [receivedItem],
    };
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView initialOrdersMode="recent-inward" />);
    const recentSearch = await screen.findByPlaceholderText(/Search Order #, product, component, SKU, or batch/i);
    fireEvent.change(recentSearch, { target: { value: 'NoMatchQuery' } });
    await waitFor(() => {
      expect(screen.getByText(/No inwarded records match your search/i)).toBeInTheDocument();
    });

    const onFieldChange = vi.fn().mockResolvedValue(true);
    const { unmount } = render(
      <table>
        <tbody>
          <BomAllocationRow
            index={0}
            alloc={makeAlloc({ id: 'alloc-flush', timeline: '2026-12-10' })}
            allAllocations={[makeAlloc({ id: 'alloc-flush', timeline: '2026-12-10' })]}
            order={order}
            items={ITEMS}
            suppliers={SUPPLIERS}
            canEditOrders={true}
            canAllocateStockBom={true}
            canReverseAllocation={true}
            canAccessItems={true}
            isArchived={false}
            isDuplicating={false}
            onFieldChange={onFieldChange}
            onDuplicateRow={vi.fn()}
            onDeleteRow={vi.fn()}
            onInitiateReceive={vi.fn()}
            onOpenCustomReceive={vi.fn()}
            onRevertAllocation={vi.fn()}
            onOpenNewSkuModal={vi.fn()}
            onNavigateToBatch={vi.fn()}
          />
        </tbody>
      </table>
    );

    const dateInput = screen.getByLabelText('Due date for Bottles') as HTMLInputElement;
    // Simulate typing without triggering valid onChange commit yet, then changing to a valid date directly before unmount
    fireEvent.focus(dateInput);
    fireEvent.change(dateInput, { target: { value: '2026-12-20' } });
    unmount();
    expect(onFieldChange).toHaveBeenCalledWith('alloc-flush', 'timeline', '2026-12-20');
  });

  it('allows clearing active search via SearchInput clear button and Clear All Filters', async () => {
    const hookVal = buildHookValue([makeOrder()]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    const searchInput = await screen.findByPlaceholderText(
      /Search Order #, product, client, material, or step note/i
    ) as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: 'ORD-101' } });

    const clearSearchBtn = await screen.findByRole('button', { name: 'Clear search' });
    expect(await screen.findByRole('button', { name: 'Clear All Filters' })).toBeInTheDocument();
    fireEvent.click(clearSearchBtn);

    await waitFor(() => {
      expect(searchInput.value).toBe('');
      expect(screen.queryByRole('button', { name: 'Clear All Filters' })).not.toBeInTheDocument();
    });
  });

  it('hides zeroed-out KPI strip when initial load fails with an error and zero orders', async () => {
    const hookVal = {
      ...buildHookValue([]),
      orders: [],
      error: 'Network failed while fetching orders',
    };
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    expect(await screen.findByText('Network failed while fetching orders')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Active Orders/i })).not.toBeInTheDocument();
  });

  it('scopes Confirmed KPI drilldown to active orders even when completed orders are loaded', async () => {
    const activeConfirmed = makeOrder({
      id: 'ord-active',
      order_no: 'ORD-201',
      status: 'in_progress',
      follow_up_steps: [makeStep('yes')],
    });
    const archivedConfirmed = makeOrder({
      id: 'ord-archived',
      order_no: 'ORD-200',
      status: 'completed',
      follow_up_steps: [makeStep('yes')],
    });
    const hookVal = {
      ...buildHookValue([activeConfirmed, archivedConfirmed]),
      includeCompleted: true,
    };
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    expect(await screen.findByText('ORD-200')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Confirmed.*Party approved/i }));

    expect(screen.getByText('ORD-201')).toBeInTheDocument();
    expect(screen.queryByText('ORD-200')).not.toBeInTheDocument();
  });

  it('preserves UnifiedOrderCard section isolation across By Order <-> By Component switches', async () => {
    const order = makeOrder({
      material_allocations: [
        makeAlloc({ id: 'a1', component_name: 'Bottles', sort_order: 1, status: 'pending' }),
        makeAlloc({ id: 'a2', component_name: 'Box', sort_order: 4, status: 'pending' }),
      ],
    });
    useUnifiedOrdersDataMock.mockReturnValue(buildHookValue([order]));

    render(<OrdersView />);

    fireEvent.click(await screen.findByRole('button', { name: '1. Bottles' }));
    expect(screen.queryByText('Box')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /By Component/i }));
    fireEvent.click(screen.getByRole('button', { name: /By Order/i }));

    expect(await screen.findByText('Bottles')).toBeInTheDocument();
    expect(screen.queryByText('Box')).not.toBeInTheDocument();
  });

  it('requires ConfirmModal confirmation before deleting BOM rows and batch details', async () => {
    const order = makeOrder({
      material_allocations: [
        makeAlloc({ id: 'a1', component_name: 'Bottles', sort_order: 1, status: 'pending', qty: 500 }),
        makeAlloc({ id: 'a2', component_name: 'Bottles', sort_order: 1, status: 'pending', qty: 500 }),
      ],
      batch_details: [
        {
          id: 'bd-1',
          order_id: 'ord-1',
          sort_order: 1,
          fragrance_name: 'Royal Oud Oil',
          party_name: 'Aurora Perfumes',
          variants: [{ variant: '50ml', qty: 500 }],
          total_qty: 500,
          updated_by: 'Admin',
          updated_by_user_id: null,
          updated_at: '2026-12-01T12:00:00Z',
          created_at: '2026-12-01T10:00:00Z',
        },
      ],
    });
    const hookVal = buildHookValue([order]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    // Split Bottles (500 + 500 = 1,000) shows Split 1,000 instead of Qty != Order
    expect(await screen.findAllByText('Split 1,000')).toHaveLength(2);
    expect(screen.queryByText('Qty ≠ Order')).not.toBeInTheDocument();

    // Delete BOM row opens ConfirmModal first
    const deleteBomButtons = screen.getAllByRole('button', { name: 'Delete Bottles' });
    fireEvent.click(deleteBomButtons[0]);
    expect(hookVal.handleDeleteAllocationRow).not.toHaveBeenCalled();

    const bomDialog = await screen.findByRole('dialog');
    expect(within(bomDialog).getByText('Remove "Bottles" Row?')).toBeInTheDocument();
    fireEvent.click(within(bomDialog).getByRole('button', { name: 'Yes, Remove Row' }));

    await waitFor(() => {
      expect(hookVal.handleDeleteAllocationRow).toHaveBeenCalledWith('a1', 'Bottles');
    });

    // Delete batch detail opens ConfirmModal first
    fireEvent.click(screen.getByRole('button', { name: 'Remove fragrance Royal Oud Oil' }));
    expect(hookVal.handleDeleteBatchDetail).not.toHaveBeenCalled();

    const batchDialog = await screen.findByRole('dialog');
    expect(within(batchDialog).getByText('Remove Fragrance "Royal Oud Oil"?')).toBeInTheDocument();
    fireEvent.click(within(batchDialog).getByRole('button', { name: 'Yes, Remove Fragrance' }));

    await waitFor(() => {
      expect(hookVal.handleDeleteBatchDetail).toHaveBeenCalledWith('ord-1', 'bd-1');
    });
  });

  it('keeps collapsed order card menus unclipped and supports searchable SKU & toggleable batch variants', async () => {
    const order = makeOrder();
    const hookVal = {
      ...buildHookValue([order]),
      expandedOrderIds: new Set<string>(),
      items: [
        ...ITEMS,
        {
          id: 'item-2',
          name: '50ml Amber Vial',
          category: 'Bottles',
          unit: 'pcs',
          created_at: '2026-12-01T00:00:00Z',
        },
      ],
    };
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    const { container } = render(<OrdersView />);

    // Collapsed card must not have overflow-hidden clipping its dropdown menus
    const orderCard = container.querySelector('.rounded-2xl.bg-white') as HTMLElement;
    expect(orderCard.className).not.toContain('overflow-hidden');

    fireEvent.click(await screen.findByTitle(/Print Job Card/i));
    expect(await screen.findByRole('menu', { name: 'Print options' })).toBeInTheDocument();

    // Open New Orders modal and toggle variant chips
    fireEvent.click(screen.getByRole('button', { name: /New Orders/i }));
    const createDialog = await screen.findByRole('dialog');
    const chip50 = within(createDialog).getByRole('button', { name: /\+?\s*50ml/i });
    fireEvent.click(chip50);
    expect(chip50).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(chip50);
    expect(chip50).toHaveAttribute('aria-pressed', 'false');

    // Searchable SKU picker in BomAllocationRow
    const onFieldChange = vi.fn().mockResolvedValue(true);
    render(
      <table>
        <tbody>
          <BomAllocationRow
            index={0}
            alloc={makeAlloc({ id: 'alloc-sku', stock_item_id: null })}
            allAllocations={[makeAlloc({ id: 'alloc-sku', stock_item_id: null })]}
            order={order}
            items={hookVal.items}
            suppliers={SUPPLIERS}
            canEditOrders={true}
            canAllocateStockBom={true}
            canReverseAllocation={true}
            canAccessItems={true}
            isArchived={false}
            isDuplicating={false}
            onFieldChange={onFieldChange}
            onDuplicateRow={vi.fn()}
            onDeleteRow={vi.fn()}
            onInitiateReceive={vi.fn()}
            onOpenCustomReceive={vi.fn()}
            onRevertAllocation={vi.fn()}
            onOpenNewSkuModal={vi.fn()}
            onNavigateToBatch={vi.fn()}
          />
        </tbody>
      </table>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Stock SKU for Bottles' }));
    const skuSearch = await screen.findByPlaceholderText('Search SKU name, color, category...');
    fireEvent.change(skuSearch, { target: { value: 'Amber Vial' } });
    fireEvent.click(await screen.findByRole('option', { name: /50ml Amber Vial/i }));

    await waitFor(() => {
      expect(onFieldChange).toHaveBeenCalledWith('alloc-sku', 'stock_item_id', 'item-2');
    });
  });

  it('auto-fills Order Date with today and Target Due Date +45 days ahead, syncs on Order Date change, and preserves optional due date on edit', async () => {
    const today = getTodayDateString();
    const expectedDefaultDue = addDaysToIsoDate(today, 45);
    const order = makeOrder({ order_date: '2026-12-01', due_date: null });
    const hookVal = {
      ...buildHookValue([order]),
      handleCreateBatchOrders: vi.fn().mockResolvedValue({
        succeeded: [{ id: 'ord-new', order_no: 'ORD-202' }],
        failed: [],
      }),
      handleUpdateOrder: vi.fn().mockResolvedValue(true),
    };
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    expect(await screen.findByText(/Order Date:/i)).toBeInTheDocument();

    // 1. Open New Orders modal and verify Order Date auto-fill & Target Due Date pre-filled +45 days
    fireEvent.click(screen.getByRole('button', { name: /New Orders/i }));
    const createDialog = await screen.findByRole('dialog');

    const orderDateInput = within(createDialog).getByLabelText(/Order Date/i) as HTMLInputElement;
    const dueDateInput = within(createDialog).getByLabelText(/Target Due Date/i) as HTMLInputElement;
    expect(orderDateInput.value).toBe(today);
    expect(orderDateInput).toBeRequired();
    expect(within(createDialog).getByText('Auto-filled (Today)')).toBeInTheDocument();
    expect(dueDateInput).toBeRequired();
    expect(dueDateInput.value).toBe(expectedDefaultDue);
    expect(within(createDialog).getByText('Auto-filled (+45 days)')).toBeInTheDocument();
    expect(within(createDialog).queryByRole('button', { name: /Reset Form/i })).not.toBeInTheDocument();

    // Adding another line also pre-fills Target Due Date (+45 days), then remove it
    fireEvent.click(within(createDialog).getByRole('button', { name: /Add Another Order Line/i }));
    const allDueInputs = within(createDialog).getAllByLabelText(/Target Due Date/i) as HTMLInputElement[];
    expect(allDueInputs).toHaveLength(2);
    expect(allDueInputs[1].value).toBe(expectedDefaultDue);
    const removeButtons = within(createDialog).getAllByRole('button', { name: /Remove/i });
    fireEvent.click(removeButtons[1]);

    // Select client & fill product/qty, then clear Target Due Date -> blocked
    fireEvent.click(within(createDialog).getByRole('button', { name: /Select Client/i }));
    const clientListbox = await screen.findByRole('listbox');
    fireEvent.click(within(clientListbox).getByRole('option', { name: /Aurora Perfumes/i }));
    fireEvent.change(within(createDialog).getByPlaceholderText(/Royal Oud Extrait de Parfum/i), {
      target: { value: 'Amber Dusk' },
    });
    fireEvent.change(within(createDialog).getByPlaceholderText(/e\.g\. 5000/i), {
      target: { value: '500' },
    });
    fireEvent.change(dueDateInput, { target: { value: '' } });

    fireEvent.submit(createDialog.querySelector('form')!);
    expect(toastMock.error).toHaveBeenCalledWith('Order Line #1: Target due date is required');
    expect(hookVal.handleCreateBatchOrders).not.toHaveBeenCalled();

    // Editing Order Date away from today hides Auto-filled (Today) and syncs Target Due Date to +45 days
    fireEvent.change(orderDateInput, { target: { value: '2025-01-15' } });
    expect(within(createDialog).queryByText('Auto-filled (Today)')).not.toBeInTheDocument();
    expect(dueDateInput.value).toBe('2025-03-01');
    expect(within(createDialog).getByText('Auto-filled (+45 days)')).toBeInTheDocument();

    // Rejects earlier Target Due Date when manually set before Order Date
    fireEvent.change(dueDateInput, { target: { value: '2025-01-14' } });
    expect(within(createDialog).queryByText('Auto-filled (+45 days)')).not.toBeInTheDocument();
    fireEvent.submit(createDialog.querySelector('form')!);
    expect(toastMock.error).toHaveBeenCalledWith(
      'Order Line #1: Target due date cannot be earlier than order date'
    );
    expect(hookVal.handleCreateBatchOrders).not.toHaveBeenCalled();

    // Fill valid custom Target Due Date -> preserves it even if Order Date changes slightly, and submits
    fireEvent.change(dueDateInput, { target: { value: '2099-12-31' } });
    fireEvent.change(orderDateInput, { target: { value: '2025-01-16' } });
    expect(dueDateInput.value).toBe('2099-12-31');
    fireEvent.change(orderDateInput, { target: { value: '2025-01-15' } });
    fireEvent.submit(createDialog.querySelector('form')!);

    await waitFor(() => {
      expect(hookVal.handleCreateBatchOrders).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            client_id: 'cli-1',
            product_name: 'Amber Dusk',
            total_qty: 500,
            order_date: '2025-01-15',
            due_date: '2099-12-31',
          }),
        ],
        expect.any(Function)
      );
    });

    // 2. Verify Edit Order modal allows editing order_date, validates due_date >= order_date, and keeps due_date optional for legacy orders
    const editBtn = await screen.findByTitle(/Edit product name, target quantity/i);
    fireEvent.click(editBtn);
    const editDialog = await screen.findByRole('dialog');
    const editOrderDateInput = within(editDialog).getByLabelText(/Order Date/i) as HTMLInputElement;
    const editDueDateInput = within(editDialog).getByLabelText(/Target Due Date/i) as HTMLInputElement;
    expect(editOrderDateInput.value).toBe('2026-12-01');
    expect(editDueDateInput).not.toBeRequired();
    expect(editDueDateInput.value).toBe('');

    fireEvent.change(editOrderDateInput, { target: { value: '2026-12-03' } });
    fireEvent.change(editDueDateInput, { target: { value: '2026-12-02' } });
    fireEvent.submit(editDialog.querySelector('form')!);
    expect(toastMock.error).toHaveBeenCalledWith(
      'Target due date cannot be earlier than order date'
    );
    expect(hookVal.handleUpdateOrder).not.toHaveBeenCalled();

    fireEvent.change(editDueDateInput, { target: { value: '' } });
    fireEvent.submit(editDialog.querySelector('form')!);

    await waitFor(() => {
      expect(hookVal.handleUpdateOrder).toHaveBeenCalledWith(
        'ord-1',
        expect.objectContaining({
          order_date: '2026-12-03',
          due_date: null,
        })
      );
    });
  });

  it('shows proactive migration banner when schemaReadiness detects missing printing_details or order_date', async () => {
    const hookVal = {
      ...buildHookValue([makeOrder()]),
      schemaReadiness: {
        missingPrintingDetails: true,
        missingOrderDate: true,
        missingBatchDetails: false,
      },
    };
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    expect(
      await screen.findByText('Database Migration Required for Printing Details & Order Dates')
    ).toBeInTheDocument();
    expect(
      screen.getByText('20261209000000_add_printing_details_to_allocations.sql')
    ).toBeInTheDocument();
    expect(
      screen.getByText('20261210000000_add_order_date_and_mandatory_due_date.sql')
    ).toBeInTheDocument();
  });

  it('shows Batch Details and Printing Excel buttons on archived orders and warns on incomplete Printing edits in By Component mode', async () => {
    const archivedOrder = makeOrder({
      id: 'ord-arch',
      order_no: 'ORD-ARCH-1',
      status: 'completed',
      material_allocations: [
        makeAlloc({
          id: 'arch-print',
          component_name: 'Printing',
          sort_order: 8,
          status: 'received',
          printing_details: [
            {
              bottle_name: '100ml Clear Glass',
              variants: [{ variant_name: '100ml', process: 'Gold Foil', qty: 1000 }],
            },
          ],
        }),
      ],
      batch_details: [
        {
          id: 'arch-bd',
          order_id: 'ord-arch',
          sort_order: 1,
          fragrance_name: 'Royal Oud',
          party_name: 'Aurora Perfumes',
          variants: [{ variant: '100ml', qty: 1000 }],
          total_qty: 1000,
          updated_by: 'Admin',
          updated_by_user_id: null,
          updated_at: '2026-12-01T12:00:00Z',
          created_at: '2026-12-01T10:00:00Z',
        },
      ],
    });

    const activePrintingOrder = makeOrder({
      id: 'ord-act',
      order_no: 'ORD-ACT-2',
      status: 'in_progress',
      material_allocations: [
        makeAlloc({
          id: 'act-print',
          order_id: 'ord-act',
          component_name: 'Printing',
          sort_order: 8,
          status: 'pending',
          printing_details: [
            {
              bottle_name: '50ml Amber Glass',
              variants: [{ variant_name: '50ml', process: 'Silk Screen', qty: 500 }],
            },
          ],
        }),
      ],
    });

    const hookVal = {
      ...buildHookValue([archivedOrder, activePrintingOrder]),
      expandedOrderIds: new Set(['ord-arch']),
      includeCompleted: true,
    };
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    const archPrintBtn = await screen.findByRole('button', {
      name: /Download Printing Details Excel for ORD-ARCH-1/i,
    });
    const archBatchBtn = screen.getByRole('button', {
      name: /Download Batch Details Excel for ORD-ARCH-1/i,
    });
    expect(archPrintBtn).toBeEnabled();
    expect(archBatchBtn).toBeEnabled();

    fireEvent.click(archPrintBtn);
    await waitFor(() => {
      expect(downloadPrintingExcelMock).toHaveBeenCalledWith(archivedOrder, SUPPLIERS, {
        sectionId: 'bottles_finish',
      });
    });

    // Switch to By Component -> Bottles & Finish (Inline Edit) and edit Printing without qty
    fireEvent.click(screen.getByRole('button', { name: /By Component/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Bottles & Finish/i }));

    fireEvent.click(await screen.findByLabelText('Add bottle'));
    const bottle2 = screen.getByLabelText('Printing bottle name 2');
    fireEvent.focus(bottle2);
    fireEvent.change(bottle2, { target: { value: 'Unsaved Bottle Line' } });

    fireEvent.click(
      screen.getByRole('button', { name: /Download Printing Details Excel for ORD-ACT-2/i })
    );

    await waitFor(() => {
      expect(toastMock.warning).toHaveBeenCalled();
      expect(downloadPrintingExcelMock).toHaveBeenCalledWith(activePrintingOrder, SUPPLIERS, {
        sectionId: 'bottles_finish',
      });
    });
  });

  it('supports CompactSearchSelect client company search, composable triage pills, and step bottleneck chips with Hide 0', async () => {
    const cli1 = { ...CLIENTS[0], id: 'cli-1', name: 'Aurora Perfumes', company_name: 'Aurora Luxe Pvt' };
    const cli2 = { ...CLIENTS[0], id: 'cli-2', name: 'Maison Noir', company_name: 'Noir Fragrances' };
    const ord1 = makeOrder({
      id: 'ord-1',
      order_no: 'ORD-101',
      client_id: 'cli-1',
      client: cli1,
      material_allocations: [makeAlloc({ id: 'a1', order_id: 'ord-1', status: 'pending' })],
      follow_up_steps: [
        makeStep('yes'),
        {
          ...makeStep('no'),
          id: 's1-kl',
          order_id: 'ord-1',
          step_key: 'box_keyline_received',
          label: 'Box Keyline Received',
          group_name: 'Box & Keyline',
          sort_order: 2,
          party_type: 'vendor',
        },
      ],
    });
    const ord2 = makeOrder({
      id: 'ord-2',
      order_no: 'ORD-102',
      client_id: 'cli-2',
      client: cli2,
      material_allocations: [makeAlloc({ id: 'a2', order_id: 'ord-2', status: 'received' })],
      follow_up_steps: [
        makeStep('yes'),
        {
          ...makeStep('yes'),
          id: 's2-kl',
          order_id: 'ord-2',
          step_key: 'box_keyline_received',
          label: 'Box Keyline Received',
          group_name: 'Box & Keyline',
          sort_order: 2,
          party_type: 'vendor',
        },
      ],
    });

    const hookVal = {
      ...buildHookValue([ord1, ord2]),
      clients: [cli1, cli2],
      expandedOrderIds: new Set<string>(),
    };
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    // Search client by company_name and reset back to All Clients cleanly
    fireEvent.click(await screen.findByRole('button', { name: 'Filter by Client' }));
    const clientSearch = await screen.findByPlaceholderText('Search client or company...');
    fireEvent.change(clientSearch, { target: { value: 'Noir Fragrances' } });
    fireEvent.click(await screen.findByRole('option', { name: /Maison Noir/i }));
    expect(screen.getByText('ORD-102')).toBeInTheDocument();
    expect(screen.queryByText('ORD-101')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Filter by Client' }));
    const resetSearch = await screen.findByPlaceholderText('Search client or company...');
    fireEvent.change(resetSearch, { target: { value: '' } });
    fireEvent.click(await screen.findByRole('option', { name: /All Clients \(2\)/i }));
    expect(screen.getByText('ORD-101')).toBeInTheDocument();
    expect(screen.getByText('ORD-102')).toBeInTheDocument();

    // Composable Blocked + Pending Materials pills
    const readinessGroup = screen.getByRole('group', { name: 'Follow-up readiness filters' });
    fireEvent.click(within(readinessGroup).getByRole('button', { name: /Blocked \(1\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /Pending Materials \(1\)/i }));
    expect(screen.getByText('ORD-101')).toBeInTheDocument();
    expect(screen.queryByText('ORD-102')).not.toBeInTheDocument();

    // Clear and test Step Bottleneck chip + Hide 0 keeping selected 0-count chip visible
    fireEvent.click(screen.getByRole('button', { name: 'Clear All Filters' }));
    const stepGroup = screen.getByRole('group', { name: 'Step bottleneck filters' });
    const confirmChip = within(stepGroup).getByRole('button', { name: /#1 Order Confirmed/i });
    fireEvent.click(confirmChip);
    expect(confirmChip).toHaveAttribute('aria-pressed', 'true');
    // Both orders have order_confirmed === 'yes', so 0 matching orders, yet Hide 0 keeps active chip visible
    fireEvent.click(screen.getByRole('button', { name: 'Hide 0' }));
    expect(within(stepGroup).getByRole('button', { name: /#1 Order Confirmed/i })).toBeInTheDocument();
  });

  it('renders inline step controls on collapsed cards, retains resolved rows until filter change, and supports +N more & Initialize Steps', async () => {
    const fourSteps: OrderFollowUpStep[] = [
      makeStep('pending'),
      {
        ...makeStep('pending'),
        id: 's-2',
        step_key: 'box_keyline_received',
        label: 'Box Keyline Received',
        group_name: 'Box & Keyline',
        sort_order: 2,
        party_type: 'vendor',
      },
      {
        ...makeStep('pending'),
        id: 's-3',
        step_key: 'box_keyline_sent_to_party',
        label: 'Send Box Keyline to Party',
        group_name: 'Box & Keyline',
        sort_order: 3,
      },
      {
        ...makeStep('pending'),
        id: 's-4',
        step_key: 'box_design_received',
        label: 'Box Design Received',
        group_name: 'Box & Keyline',
        sort_order: 4,
      },
    ];

    let currentOrders: UnifiedProductionOrder[] = [
      makeOrder({
        id: 'ord-1',
        order_no: 'ORD-101',
        follow_up_steps: fourSteps,
      }),
      makeOrder({
        id: 'ord-uninit',
        order_no: 'ORD-102',
        follow_up_steps: [],
      }),
    ];

    const hookVal = {
      ...buildHookValue(currentOrders),
      expandedOrderIds: new Set<string>(),
      handleStepStatusChange: vi.fn((orderId: string, stepId: string, nextStatus: 'yes' | 'no' | 'pending') => {
        currentOrders = currentOrders.map((o) =>
          o.id !== orderId
            ? o
            : {
                ...o,
                follow_up_steps: o.follow_up_steps.map((s) =>
                  s.id === stepId ? { ...s, status: nextStatus } : s
                ),
              }
        );
        hookVal.orders = currentOrders;
      }),
    };
    useUnifiedOrdersDataMock.mockImplementation(() => hookVal);

    const { rerender } = render(<OrdersView />);

    // Filter Pending Steps -> ord-1 collapsed shows 3 steps + "+1 more step" toggle
    const readinessGroup = await screen.findByRole('group', { name: 'Follow-up readiness filters' });
    fireEvent.click(within(readinessGroup).getByRole('button', { name: /Pending Steps \(1\)/i }));
    expect(screen.getByText('Box Keyline Received')).toBeInTheDocument();
    expect(screen.queryByText('Box Design Received')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /\+1 more step/i }));
    expect(screen.getByText('Box Design Received')).toBeInTheDocument();

    // Filter #2 Box Keyline Received and mark Yes inline -> card & row stay visible with Resolved ✓
    fireEvent.click(screen.getByRole('button', { name: 'Clear All Filters' }));
    const stepGroup = screen.getByRole('group', { name: 'Step bottleneck filters' });
    fireEvent.click(within(stepGroup).getByRole('button', { name: /#2 Box Keyline Received/i }));

    const inlineRowRadios = screen.getByRole('radiogroup', { name: 'Box Keyline Received status' });
    fireEvent.click(within(inlineRowRadios).getByRole('radio', { name: 'Yes' }));
    rerender(<OrdersView />);

    expect(screen.getByText('ORD-101')).toBeInTheDocument();
    expect(screen.getByText('Resolved ✓')).toBeInTheDocument();
    expect(screen.getByLabelText('Custom message for Box Keyline Received')).toBeInTheDocument();

    // Undoing Yes -> Pending clears Resolved ✓ immediately
    fireEvent.click(
      within(screen.getByRole('radiogroup', { name: 'Box Keyline Received status' })).getByRole(
        'radio',
        { name: 'Pending' }
      )
    );
    rerender(<OrdersView />);
    expect(screen.queryByText('Resolved ✓')).not.toBeInTheDocument();

    // Unconfirmed filter surfaces Initialize Steps for uninitialized order
    fireEvent.click(screen.getByRole('button', { name: 'Clear All Filters' }));
    fireEvent.click(within(readinessGroup).getByRole('button', { name: /Unconfirmed/i }));
    const initBtn = await screen.findByRole('button', { name: 'Initialize Steps' });
    fireEvent.click(initBtn);
    await waitFor(() => {
      expect(hookVal.handleInitFollowUpSteps).toHaveBeenCalledWith('ord-uninit');
    });
  });

  it('guards inline BOM actions by permission/status and retains resolved BOM cards across 1-click, finishing, and modal paths', async () => {
    const ordVendor = makeOrder({
      id: 'ord-v',
      order_no: 'ORD-V1',
      material_allocations: [
        makeAlloc({ id: 'a-v', order_id: 'ord-v', component_name: 'Box', source: 'vendor', status: 'pending' }),
        makeAlloc({ id: 'a-s', order_id: 'ord-v', component_name: 'Cap', source: 'stock', status: 'pending' }),
        makeAlloc({ id: 'a-done', order_id: 'ord-v', component_name: 'Sticker', source: 'vendor', status: 'received' }),
      ],
    });
    const ordFinish = makeOrder({
      id: 'ord-f',
      order_no: 'ORD-F1',
      material_allocations: [
        makeAlloc({ id: 'a-bot', order_id: 'ord-f', component_name: 'Bottles', source: 'vendor', status: 'pending' }),
        makeAlloc({ id: 'a-coat', order_id: 'ord-f', component_name: 'Coating', source: 'vendor', status: 'pending' }),
      ],
    });

    const hookVal = {
      ...buildHookValue([ordVendor, ordFinish]),
      expandedOrderIds: new Set<string>(),
      receiveModalTarget: null as ReceiveModalTarget | null,
    };
    useUnifiedOrdersDataMock.mockImplementation(() => hookVal);

    // 1. Read-only user sees no Receive/Allocate/Mark Done buttons on pending BOM pills
    canPerformMock.mockImplementation((perm?: string) => perm !== 'manage_orders' && perm !== 'allocate_stock_bom');
    const { unmount } = render(<OrdersView />);
    fireEvent.click(await screen.findByRole('button', { name: /Pending Materials \(2\)/i }));
    expect(screen.queryByRole('button', { name: /^Receive$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Allocate$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Mark Done$/i })).not.toBeInTheDocument();
    unmount();

    // 2. Stock allocation permission user sees Allocate on stock rows and not Receive on vendor rows
    canPerformMock.mockImplementation((perm?: string) => perm === 'allocate_stock_bom');
    const stockCheckView = render(<OrdersView />);
    fireEvent.click(await screen.findByRole('button', { name: /Pending Materials \(2\)/i }));
    expect(screen.getByRole('button', { name: /^Allocate$/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Receive$/i })).not.toBeInTheDocument();
    stockCheckView.unmount();

    // 3. Full-permission user sees Receive / Allocate / Mark Done and retains card on 1-click, finishing, and modal confirms
    canPerformMock.mockImplementation(() => true);
    let currentList = [
      makeOrder({
        id: 'ord-1',
        order_no: 'ORD-SINGLE',
        material_allocations: [
          makeAlloc({ id: 'a-1', order_id: 'ord-1', component_name: 'Box', source: 'vendor', status: 'pending' }),
        ],
      }),
      ordFinish,
    ];
    hookVal.orders = currentList;
    hookVal.handleInitiateReceive = vi.fn((alloc) => {
      if (alloc.id === 'a-1') {
        currentList = currentList.map((o) =>
          o.id !== 'ord-1'
            ? o
            : {
                ...o,
                material_allocations: o.material_allocations.map((a) =>
                  a.id === 'a-1' ? { ...a, status: 'received' as const } : a
                ),
              }
        );
        hookVal.orders = currentList;
      } else if (alloc.id === 'a-coat') {
        currentList = currentList.map((o) =>
          o.id !== 'ord-f'
            ? o
            : {
                ...o,
                material_allocations: o.material_allocations.map((a) =>
                  a.id === 'a-coat' ? { ...a, status: 'received' as const } : a
                ),
              }
        );
        hookVal.orders = currentList;
      }
    });

    const view2 = render(<OrdersView />);
    fireEvent.click(await screen.findByRole('button', { name: /Pending Materials \(2\)/i }));

    // 1-click Receive on ORD-SINGLE (last pending allocation) retains card with Received ✓
    const receiveBtns = screen.getAllByRole('button', { name: /^Receive$/i });
    fireEvent.click(receiveBtns[0]);
    view2.rerender(<OrdersView />);
    expect(screen.getByText('ORD-SINGLE')).toBeInTheDocument();
    expect(screen.getByText('Received ✓')).toBeInTheDocument();
    expect(screen.getByText('Resolved ✓')).toBeInTheDocument();

    // Finishing confirm modal on ORD-F1: cancelling does not retain, confirming retains
    fireEvent.click(screen.getByRole('button', { name: /Mark Done/i }));
    const cancelWarnDialog = await screen.findByRole('dialog');
    fireEvent.click(within(cancelWarnDialog).getByRole('button', { name: 'Cancel' }));
    expect(hookVal.handleInitiateReceive).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Mark Done/i }));
    const warnDialog = await screen.findByRole('dialog');
    fireEvent.click(within(warnDialog).getByRole('button', { name: 'Yes, Proceed Anyway' }));
    view2.rerender(<OrdersView />);
    expect(hookVal.handleInitiateReceive).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'a-coat' }),
      expect.objectContaining({ id: 'ord-f' }),
      undefined
    );

    // Modal cancel does not retain ORD-MODAL, whereas modal confirm retains it
    const ordModal = makeOrder({
      id: 'ord-m',
      order_no: 'ORD-MODAL',
      material_allocations: [
        makeAlloc({ id: 'a-m', order_id: 'ord-m', component_name: 'Box', stock_item_id: null, status: 'pending' }),
      ],
    });
    hookVal.orders = [ordModal];
    hookVal.executeReceiveAllocation = vi.fn().mockResolvedValue(true);
    hookVal.receiveModalTarget = {
      alloc: { ...ordModal.material_allocations[0], order: ordModal, client: CLIENTS[0] },
      order: ordModal,
      initialSkuId: 'item-1',
      initialQty: 1000,
      initialLocation: 'Raw Stock Bay A',
      initialVendorId: 'sup-1',
    };
    view2.rerender(<OrdersView />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear All Filters' }));
    fireEvent.click(screen.getByRole('button', { name: /Pending Materials \(1\)/i }));

    const cancelledModal = await screen.findByRole('dialog');
    fireEvent.click(within(cancelledModal).getByRole('button', { name: 'Cancel' }));
    expect(hookVal.setReceiveModalTarget).toHaveBeenCalledWith(null);
    hookVal.receiveModalTarget = null;
    hookVal.orders = [
      {
        ...ordModal,
        material_allocations: [{ ...ordModal.material_allocations[0], status: 'received' }],
      },
    ];
    view2.rerender(<OrdersView />);
    expect(screen.queryByText('ORD-MODAL')).not.toBeInTheDocument();

    // Now confirm modal receive -> retains ORD-MODAL with Resolved ✓
    hookVal.orders = [ordModal];
    hookVal.receiveModalTarget = {
      alloc: { ...ordModal.material_allocations[0], order: ordModal, client: CLIENTS[0] },
      order: ordModal,
      initialSkuId: 'item-1',
      initialQty: 1000,
      initialLocation: 'Raw Stock Bay A',
      initialVendorId: 'sup-1',
    };
    view2.rerender(<OrdersView />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear All Filters' }));
    fireEvent.click(screen.getByRole('button', { name: /Pending Materials \(1\)/i }));
    const modal = await screen.findByRole('dialog');
    fireEvent.click(within(modal).getByRole('button', { name: /Confirm & Inward/i }));

    await waitFor(() => {
      expect(hookVal.executeReceiveAllocation).toHaveBeenCalled();
    });
    hookVal.orders = [
      {
        ...ordModal,
        material_allocations: [{ ...ordModal.material_allocations[0], status: 'received' }],
      },
    ];
    hookVal.receiveModalTarget = null;
    view2.rerender(<OrdersView />);
    expect(screen.getByText('ORD-MODAL')).toBeInTheDocument();
    expect(screen.getByText('Resolved ✓')).toBeInTheDocument();
  });

  it('auto-focuses matching section on expand without hiding completed search matches across sections', async () => {
    const order = makeOrder({
      id: 'ord-1',
      order_no: 'ORD-SEARCH',
      material_allocations: [
        makeAlloc({ id: 'a-box', component_name: 'Box', sort_order: 4, status: 'received', description: 'Gold Royal Foil' }),
        makeAlloc({ id: 'a-stk', component_name: 'Sticker', sort_order: 3, status: 'pending', description: 'Gold Royal Sticker' }),
        makeAlloc({ id: 'a-cap', component_name: 'Cap', sort_order: 6, status: 'pending', description: 'Matte Cap' }),
      ],
    });
    const hookVal = {
      ...buildHookValue([order]),
      expandedOrderIds: new Set<string>(),
      toggleOrderExpand: vi.fn((id: string) => {
        hookVal.expandedOrderIds = new Set([id]);
      }),
    };
    useUnifiedOrdersDataMock.mockImplementation(() => hookVal);

    const { rerender } = render(<OrdersView />);
    const searchInput = await screen.findByPlaceholderText(
      /Search Order #, product, client, material, or step note/i
    );
    fireEvent.change(searchInput, { target: { value: 'Gold Royal' } });

    await waitFor(() => {
      expect(screen.getByText(/Box:/)).toBeInTheDocument();
      expect(screen.getByText(/Sticker:/)).toBeInTheDocument();
    });

    // Expand card -> both matching sections (Box + Sticker, including received Box) stay expanded while non-matching Cap section collapses
    fireEvent.click(screen.getByRole('button', { name: /ORD-SEARCH.*Midnight Oud/i }));
    rerender(<OrdersView />);

    expect(await screen.findByDisplayValue('Gold Royal Foil')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Gold Royal Sticker')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Matte Cap')).not.toBeInTheDocument();
  });

  it('supports Checklist view Matrix popover note flush, same-cell toggle close, 2-step Escape cancel, and Show All Orders restore', async () => {
    const order1 = makeOrder({
      id: 'ord-1',
      order_no: 'ORD-101',
      follow_up_steps: [
        { ...makeStep('pending'), id: 's1', custom_message: 'Initial gate note' },
        {
          ...makeStep('no'),
          id: 's2',
          step_key: 'box_keyline_received',
          label: 'Box Keyline Received',
          group_name: 'Box & Keyline',
          sort_order: 2,
          party_type: 'vendor',
          custom_message: 'Waiting vendor PDF',
        },
      ],
    });
    const orderUninit = makeOrder({
      id: 'ord-2',
      order_no: 'ORD-102',
      follow_up_steps: [],
    });

    const hookVal = {
      ...buildHookValue([order1, orderUninit]),
      expandedOrderIds: new Set<string>(),
    };
    useUnifiedOrdersDataMock.mockImplementation(() => hookVal);

    render(<OrdersView />);

    // Switch to Checklist view (defaults to Full Matrix when no focused filter is active)
    fireEvent.click(await screen.findByRole('button', { name: /Checklist/i }));
    expect(await screen.findByRole('button', { name: 'Init Steps' })).toBeInTheDocument();

    // Open step #1 popover, edit note without blurring, then switch directly to step #2 -> flushes step #1 dirty note
    const cell1 = screen.getByRole('button', { name: /ORD-101 · #1 Order Confirmed/i });
    const cell2 = screen.getByRole('button', { name: /ORD-101 · #2 Box Keyline Received/i });
    fireEvent.click(cell1);

    const input1 = await screen.findByLabelText('Custom message for Order Confirmed');
    fireEvent.change(input1, { target: { value: 'Flushed on cell switch' } });
    fireEvent.click(cell2);

    await waitFor(() => {
      expect(hookVal.handleStepMessageSave).toHaveBeenCalledWith(
        'ord-1',
        's1',
        'Flushed on cell switch'
      );
    });

    // Dirty Escape #1 reverts draft without phantom save & keeps popover open; Escape #2 closes popover
    hookVal.handleStepMessageSave.mockClear();
    const input2 = await screen.findByLabelText('Custom message for Box Keyline Received');
    fireEvent.change(input2, { target: { value: 'Cancelled draft' } });
    fireEvent.keyDown(input2, { key: 'Escape' });

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect((screen.getByLabelText('Custom message for Box Keyline Received') as HTMLInputElement).value).toBe(
      'Waiting vendor PDF'
    );
    expect(hookVal.handleStepMessageSave).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(hookVal.handleStepMessageSave).not.toHaveBeenCalled();

    // Clicking same cell opens and then toggles closed
    fireEvent.click(cell2);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(cell2);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Open order card from Checklist switches to Cards; Show All Orders restores Checklist
    fireEvent.click(screen.getByRole('button', { name: 'ORD-101' }));
    expect(await screen.findByRole('button', { name: 'Show All Orders' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cards' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Show All Orders' }));
    expect(screen.getByRole('button', { name: 'Checklist' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('auto-isolates Sticker & Labels on already-expanded cards for #8/#9 step filters, transitions cleanly, and preserves manual isolation', async () => {
    const ord1 = makeOrder({
      id: 'ord-1',
      order_no: 'ORD-101',
      material_allocations: [
        makeAlloc({ id: 'a1-bot', order_id: 'ord-1', component_name: 'Bottles', sort_order: 1, description: '100ml Clear' }),
        makeAlloc({ id: 'a1-box', order_id: 'ord-1', component_name: 'Box', sort_order: 4, description: 'Rigid Box' }),
        makeAlloc({ id: 'a1-stk', order_id: 'ord-1', component_name: 'Sticker', sort_order: 3, description: 'Gold Sticker' }),
      ],
      follow_up_steps: [
        makeStep('yes'),
        {
          ...makeStep('pending'),
          id: 's1-box-kl',
          order_id: 'ord-1',
          step_key: 'box_keyline_received',
          label: 'Box Keyline Received',
          group_name: 'Box & Keyline',
          sort_order: 2,
          party_type: 'vendor',
        },
        {
          ...makeStep('pending'),
          id: 's1-stk-dim',
          order_id: 'ord-1',
          step_key: 'sticker_dimension_to_party',
          label: 'Sticker Dimension to Party',
          group_name: 'Sticker & Labels',
          sort_order: 8,
          party_type: 'client',
        },
        {
          ...makeStep('pending'),
          id: 's1-stk-des',
          order_id: 'ord-1',
          step_key: 'sticker_design_received',
          label: 'Sticker Design Received',
          group_name: 'Sticker & Labels',
          sort_order: 9,
          party_type: 'client',
        },
      ],
    });
    const ord2 = makeOrder({
      id: 'ord-2',
      order_no: 'ORD-102',
      material_allocations: [
        makeAlloc({ id: 'a2-stk', order_id: 'ord-2', component_name: 'Sticker', sort_order: 3, description: 'Matte Sticker' }),
      ],
      follow_up_steps: [
        { ...makeStep('yes'), id: 's2-conf', order_id: 'ord-2' },
        {
          ...makeStep('yes'),
          id: 's2-box-kl',
          order_id: 'ord-2',
          step_key: 'box_keyline_received',
          label: 'Box Keyline Received',
          group_name: 'Box & Keyline',
          sort_order: 2,
          party_type: 'vendor',
        },
        {
          ...makeStep('yes'),
          id: 's2-stk-dim',
          order_id: 'ord-2',
          step_key: 'sticker_dimension_to_party',
          label: 'Sticker Dimension to Party',
          group_name: 'Sticker & Labels',
          sort_order: 8,
          party_type: 'client',
        },
        {
          ...makeStep('pending'),
          id: 's2-stk-des',
          order_id: 'ord-2',
          step_key: 'sticker_design_received',
          label: 'Sticker Design Received',
          group_name: 'Sticker & Labels',
          sort_order: 9,
          party_type: 'client',
        },
      ],
    });

    const hookVal = {
      ...buildHookValue([ord1, ord2]),
      expandedOrderIds: new Set(['ord-1']),
    };
    useUnifiedOrdersDataMock.mockImplementation(() => hookVal);

    render(<OrdersView />);

    // Initially ORD-101 is expanded and displays all sections (Bottles, Box, Sticker)
    expect(await screen.findByDisplayValue('100ml Clear')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Rigid Box')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Gold Sticker')).toBeInTheDocument();

    // 1. Click #8 Sticker Dim -> filters out ORD-102 AND auto-isolates Section 4 on expanded ORD-101
    const stepGroup = screen.getByRole('group', { name: 'Step bottleneck filters' });
    fireEvent.click(within(stepGroup).getByRole('button', { name: /#8 Sticker Dimension to Party/i }));

    expect(screen.getByText('ORD-101')).toBeInTheDocument();
    expect(screen.queryByText('ORD-102')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('Gold Sticker')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('100ml Clear')).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue('Rigid Box')).not.toBeInTheDocument();

    // 2. Switch to #9 Sticker Design -> ORD-102 returns collapsed with inline step, ORD-101 stays isolated on Section 4
    fireEvent.click(within(stepGroup).getByRole('button', { name: /#9 Sticker Design Received/i }));
    expect(screen.getByText('ORD-102')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Gold Sticker')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('100ml Clear')).not.toBeInTheDocument();

    // 3. Switch to #2 Box Keyline -> expanded ORD-101 transitions cleanly from Section 4 to Section 2
    fireEvent.click(within(stepGroup).getByRole('button', { name: /#2 Box Keyline Received/i }));
    expect(screen.queryByText('ORD-102')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('Rigid Box')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Gold Sticker')).not.toBeInTheDocument();

    // 4. Clear All Filters -> restores all sections on ORD-101 and both orders
    fireEvent.click(screen.getByRole('button', { name: 'Clear All Filters' }));
    expect(screen.getByText('ORD-102')).toBeInTheDocument();
    expect(screen.getByDisplayValue('100ml Clear')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Rigid Box')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Gold Sticker')).toBeInTheDocument();

    // 5. Manual section isolation (1. Bottles) is preserved even when #8 Sticker Dim is clicked
    fireEvent.click(screen.getByRole('button', { name: '1. Bottles' }));
    expect(screen.getByDisplayValue('100ml Clear')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Gold Sticker')).not.toBeInTheDocument();

    fireEvent.click(within(stepGroup).getByRole('button', { name: /#8 Sticker Dimension to Party/i }));
    expect(screen.getByDisplayValue('100ml Clear')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Gold Sticker')).not.toBeInTheDocument();
  });

  it('renders Matrix step popover with client context, full Yes/No/Pending controls, viewport clamping, and read-only badge', async () => {
    const orderActive = makeOrder({
      id: 'ord-1',
      order_no: 'PO-2026-013',
      product_name: '100ml perfumes',
      client: { ...CLIENTS[0], name: 'mock' },
      follow_up_steps: [
        {
          ...makeStep('yes'),
          id: 's2',
          step_key: 'box_keyline_received',
          label: 'Box Keyline Received',
          group_name: 'Box & Keyline',
          sort_order: 2,
          party_type: 'vendor',
          updated_by: 'Plant General Manager',
        },
      ],
    });
    const orderDone = makeOrder({
      id: 'ord-2',
      order_no: 'PO-2026-014',
      status: 'completed',
      product_name: '50ml perfumes',
      follow_up_steps: [
        {
          ...makeStep('yes'),
          id: 's2-done',
          order_id: 'ord-2',
          step_key: 'box_keyline_received',
          label: 'Box Keyline Received',
          group_name: 'Box & Keyline',
          sort_order: 2,
          party_type: 'vendor',
        },
      ],
    });

    const hookVal = {
      ...buildHookValue([orderActive, orderDone]),
      expandedOrderIds: new Set<string>(),
    };
    useUnifiedOrdersDataMock.mockImplementation(() => hookVal);

    render(<OrdersView />);

    fireEvent.click(await screen.findByRole('button', { name: /Checklist/i }));

    // Open active step popover
    const activeCell = await screen.findByRole('button', { name: /PO-2026-013 · #2 Box Keyline Received/i });
    vi.spyOn(activeCell, 'getBoundingClientRect').mockReturnValue({
      top: 760,
      bottom: 788,
      left: 1180,
      right: 1260,
      width: 80,
      height: 28,
      x: 1180,
      y: 760,
      toJSON: () => ({}),
    });
    fireEvent.click(activeCell);

    const dialog = await screen.findByRole('dialog', {
      name: 'Edit Box Keyline Received for PO-2026-013',
    });
    expect(within(dialog).getByText('PO-2026-013')).toBeInTheDocument();
    expect(within(dialog).getByText('mock')).toBeInTheDocument();
    expect(within(dialog).getByText('100ml perfumes')).toBeInTheDocument();
    expect(within(dialog).getByText('Plant General Manager')).toBeInTheDocument();

    // Clamped inside viewport horizontally and vertically
    const topPx = parseFloat((dialog as HTMLElement).style.top);
    const leftPx = parseFloat((dialog as HTMLElement).style.left);
    expect(topPx).toBeGreaterThanOrEqual(8);
    expect(leftPx).toBeGreaterThanOrEqual(8);
    expect(leftPx + parseFloat((dialog as HTMLElement).style.width)).toBeLessThanOrEqual(
      window.innerWidth - 8
    );

    const radios = within(dialog).getByRole('radiogroup', { name: 'Box Keyline Received status' });
    fireEvent.click(within(radios).getByRole('radio', { name: 'Pending' }));
    expect(hookVal.handleStepStatusChange).toHaveBeenCalledWith('ord-1', 's2', 'pending');

    // Switch to completed order step -> displays Read-only badge and disabled radio controls
    const doneCell = screen.getByRole('button', { name: /PO-2026-014 · #2 Box Keyline Received/i });
    fireEvent.click(doneCell);
    const doneDialog = await screen.findByRole('dialog', {
      name: 'Edit Box Keyline Received for PO-2026-014',
    });
    expect(within(doneDialog).getByText('Read-only')).toBeInTheDocument();
    expect(
      within(within(doneDialog).getByRole('radiogroup')).getByRole('radio', { name: 'No' })
    ).toBeDisabled();
  });
});
