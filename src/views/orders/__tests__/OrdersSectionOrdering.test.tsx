// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { Card } from '@/components/ui';
import { addDaysToIsoDate, getTodayDateString } from '@/lib/utils';
import {
  ITEMS,
  SUPPLIERS,
  buildHookValue,
  canPerformMock,
  makeAlloc,
  makeOrder,
  makeStep,
  ordersAuthMock,
  toastMock,
  useUnifiedOrdersDataMock,
} from './ordersViewFixtures';
import { OrdersView } from '../../OrdersView';
import { BomAllocationRow } from '../BomAllocationRow';
import type { useUnifiedOrdersData } from '../useUnifiedOrdersData';
import type { FollowUpStage } from '@/lib/types/database';

vi.mock('../orderExcelExports', async () => (await import('./ordersViewFixtures')).mockOrderExcelExports());
vi.mock('@/components/Toast', () => ({ useToast: () => toastMock }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ordersAuthMock }));
vi.mock('@/lib/useMediaQuery', () => ({ useMediaQuery: () => true }));
vi.mock('@/lib/queries', () => ({ fetchUnassignedBottleBatches: vi.fn().mockResolvedValue([]) }));
vi.mock('../../items/AddItemModal', () => ({ AddItemModal: () => null }));
vi.mock('../OrderPrintSheet', () => ({ OrderPrintSheet: () => null }));
vi.mock('../useUnifiedOrdersData', () => ({
  useUnifiedOrdersData: (...args: Parameters<typeof useUnifiedOrdersData>) => useUnifiedOrdersDataMock(...args),
}));

describe('OrdersView — Section Ordering & Order Modals', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canPerformMock.mockImplementation(() => true);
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

  it('shows OD-03 confirmation warning before marking non-coating finishing service done while Bottles are pending', async () => {
    const baseOrder = makeOrder();
    const hookVal = buildHookValue([
      {
        ...baseOrder,
        material_allocations: baseOrder.material_allocations.map((a) =>
          a.component_name === 'Coating' ? { ...a, component_name: 'Foil Stamping' } : a
        ),
      },
    ]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    const markDoneButtons = await screen.findAllByRole('button', { name: /Mark Done/i });
    fireEvent.click(markDoneButtons[0]);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Mark Foil Stamping Done Early?')).toBeInTheDocument();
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
        missingFinishingReceipts: false,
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

  it('renders Not Applicable button on every pending component line, hides N/A components everywhere, and allows optional restore', async () => {
    const order = makeOrder({
      material_allocations: [
        makeAlloc({ id: 'a-bot', component_name: 'Bottles', sort_order: 1, status: 'received' }),
        makeAlloc({ id: 'a-coat', component_name: 'Coating', sort_order: 7, status: 'pending', timeline: null }),
        makeAlloc({ id: 'a-prt', component_name: 'Printing', sort_order: 8, status: 'pending', timeline: null }),
        makeAlloc({ id: 'a-cap', component_name: 'Cap', sort_order: 6, status: 'not_applicable', timeline: null }),
      ],
    });
    const hookVal = buildHookValue([order]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    // Cap was marked not_applicable -> completely hidden from active sections, counts, and Section 3 disappears
    expect(screen.queryByText('Cap')).not.toBeInTheDocument();
    expect(screen.queryByText('Cap & Atomizer')).not.toBeInTheDocument();
    // Materials meter excludes not_applicable Cap: 1/3 and shows subtle 1 N/A badge
    expect(screen.getByText('Materials 1/3')).toBeInTheDocument();
    expect(screen.getByText('1 N/A')).toBeInTheDocument();

    // Every pending component line (Coating, Printing) has a Not Applicable button; received Bottles does not
    expect(screen.getByRole('button', { name: 'Mark Coating as Not Applicable' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark Printing as Not Applicable' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark Bottles as Not Applicable' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Mark Printing as Not Applicable' }));

    await waitFor(() => {
      expect(hookVal.handleSetAllocationNotApplicable).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'a-prt', component_name: 'Printing' }),
        expect.objectContaining({ id: 'ord-1' }),
        true
      );
    });

    // Single canonical top toolbar toggle lets operator inspect and restore hidden N/A items
    const naDrawerButtons = screen.getAllByRole('button', { name: /Not Applicable \(1\)/i });
    expect(naDrawerButtons).toHaveLength(1);
    fireEvent.click(naDrawerButtons[0]);
    expect(screen.getByText('Hidden Not Applicable Components (1)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Restore Cap' }));

    await waitFor(() => {
      expect(hookVal.handleSetAllocationNotApplicable).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'a-cap', component_name: 'Cap' }),
        expect.objectContaining({ id: 'ord-1' }),
        false
      );
    });
  });

  it('shows Materials All N/A, accurate empty state, and read-only N/A drawer on archived orders', async () => {
    const allNaOrder = makeOrder({
      status: 'completed',
      completed_at: '2026-12-20T00:00:00Z',
      follow_up_steps: [],
      material_allocations: [
        makeAlloc({ id: 'a-coat', component_name: 'Coating', sort_order: 7, status: 'not_applicable', description: 'Amber Matte' }),
        makeAlloc({ id: 'a-cap', component_name: 'Cap', sort_order: 6, status: 'not_applicable', description: '' }),
      ],
    });
    const hookVal = buildHookValue([allNaOrder]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    expect(screen.getByText('Materials All N/A')).toBeInTheDocument();
    const naToggle = screen.getByRole('button', { name: /Not Applicable \(2\)/i });
    fireEvent.click(naToggle);
    expect(screen.getByText('Hidden Not Applicable Components (2)')).toBeInTheDocument();
    expect(screen.getByText('(Amber Matte)')).toBeInTheDocument();
    // Read-only on archived orders: no Restore buttons
    expect(screen.queryByRole('button', { name: /Restore/i })).not.toBeInTheDocument();
  });

  it('resets Not Applicable drawer closed when last N/A item is restored', async () => {
    const naOrder = makeOrder({
      material_allocations: [
        makeAlloc({ id: 'a-coat', component_name: 'Coating', sort_order: 7, status: 'not_applicable' }),
        makeAlloc({ id: 'a-prt', component_name: 'Printing', sort_order: 8, status: 'pending' }),
      ],
    });
    const restoredOrder = makeOrder({
      material_allocations: [
        makeAlloc({ id: 'a-coat', component_name: 'Coating', sort_order: 7, status: 'pending' }),
        makeAlloc({ id: 'a-prt', component_name: 'Printing', sort_order: 8, status: 'pending' }),
      ],
    });
    const reMarkedOrder = makeOrder({
      material_allocations: [
        makeAlloc({ id: 'a-coat', component_name: 'Coating', sort_order: 7, status: 'pending' }),
        makeAlloc({ id: 'a-prt', component_name: 'Printing', sort_order: 8, status: 'not_applicable' }),
      ],
    });

    const hookVal = buildHookValue([naOrder]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);
    const { rerender } = render(<OrdersView />);

    fireEvent.click(screen.getByRole('button', { name: /Not Applicable \(1\)/i }));
    expect(screen.getByText('Hidden Not Applicable Components (1)')).toBeInTheDocument();

    useUnifiedOrdersDataMock.mockReturnValue(buildHookValue([restoredOrder]));
    rerender(<OrdersView />);
    expect(screen.queryByText('Hidden Not Applicable Components (1)')).not.toBeInTheDocument();

    useUnifiedOrdersDataMock.mockReturnValue(buildHookValue([reMarkedOrder]));
    rerender(<OrdersView />);
    expect(screen.getByRole('button', { name: /Not Applicable \(1\)/i })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    expect(screen.queryByText('Hidden Not Applicable Components (1)')).not.toBeInTheDocument();
  });

  it('skips unmount draft flush when marking a dirty component row Not Applicable', async () => {
    const order = makeOrder({
      material_allocations: [
        makeAlloc({ id: 'a-coat', component_name: 'Coating', sort_order: 7, status: 'pending', description: '' }),
      ],
    });
    const hookVal = buildHookValue([order]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    const { unmount } = render(<OrdersView />);

    const specInput = await screen.findByLabelText('Spec / Notes for Coating');
    fireEvent.focus(specInput);
    fireEvent.change(specInput, { target: { value: 'Unsaved draft text' } });

    fireEvent.click(screen.getByRole('button', { name: 'Mark Coating as Not Applicable' }));
    await waitFor(() => {
      expect(hookVal.handleSetAllocationNotApplicable).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'a-coat' }),
        expect.objectContaining({ id: 'ord-1' }),
        true
      );
    });

    unmount();
    expect(hookVal.handleAllocationFieldChange).not.toHaveBeenCalled();
  });

  it('shows N/A on derived-N/A follow-up rows, excludes them from Steps X/Y and Action Needed Only, and suppresses Complete Order warnings', async () => {
    const order = makeOrder({
      material_allocations: [
        makeAlloc({ id: 'a-bot', component_name: 'Bottles', sort_order: 1, status: 'received' }),
        makeAlloc({ id: 'a-coat', component_name: 'Coating', sort_order: 7, status: 'not_applicable' }),
      ],
      follow_up_steps: [
        {
          ...makeStep('yes'),
          id: 's-1',
          step_key: 'order_confirmed',
          label: 'Order Confirmed',
          group_name: 'Order Confirmation',
          sort_order: 1,
          party_type: 'client',
        },
        {
          ...makeStep('no'),
          id: 's-5',
          step_key: 'bottle_colour_approval',
          label: 'Bottle Colour Approval',
          group_name: 'Bottles & Bottle Finish',
          sort_order: 5,
          party_type: 'client',
        },
      ],
    });

    const hookVal = buildHookValue([order]);
    useUnifiedOrdersDataMock.mockReturnValue(hookVal);

    render(<OrdersView />);

    // Only order_confirmed is applicable -> Steps 1/1
    expect(await screen.findByText('Steps 1/1')).toBeInTheDocument();
    expect(screen.getByText('Steps N/A')).toBeInTheDocument();
    expect(screen.getByLabelText('Bottle Colour Approval status: Not Applicable (Coating)')).toBeInTheDocument();

    // Action Needed Only hides derived-N/A step row
    fireEvent.click(screen.getByRole('button', { name: /Action Needed Only/i }));
    expect(
      screen.queryByLabelText('Bottle Colour Approval status: Not Applicable (Coating)')
    ).not.toBeInTheDocument();

    // Complete Order modal reports everything complete with no warning about N/A step
    fireEvent.click(screen.getByRole('button', { name: /Complete Order/i }));
    const confirmDialog = await screen.findByRole('dialog');
    expect(
      within(confirmDialog).getByText(/All materials and follow-up steps are complete!/i)
    ).toBeInTheDocument();
  });
});

