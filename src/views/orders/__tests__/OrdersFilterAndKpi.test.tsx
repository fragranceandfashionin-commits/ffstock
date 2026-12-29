// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import {
  CLIENTS,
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
import type { ReceiveModalTarget, useUnifiedOrdersData } from '../useUnifiedOrdersData';
import type {
  MaterialAllocationWithVendorRelations,
  OrderFollowUpStep,
  UnifiedProductionOrder,
} from '@/lib/types/database';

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

describe('OrdersView — Filter & KPI flows', () => {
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

    expect(
      await screen.findByRole('heading', { name: 'Shree Glass Works' }, { timeout: 3000 })
    ).toBeInTheDocument();
    const overdueFilterBtn = screen.getByRole('button', { name: /Overdue \(1\)/i });
    expect(overdueFilterBtn.className).toContain('text-rose-700');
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
    expect(
      await screen.findByRole('heading', { name: 'Shree Glass Works' }, { timeout: 3000 })
    ).toBeInTheDocument();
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
      handleStepStatusChange: vi.fn(async (orderId: string, stepId: string, nextStatus: 'yes' | 'no' | 'pending') => {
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
        makeAlloc({ id: 'a-coat', order_id: 'ord-f', component_name: 'Foil Stamping', source: 'vendor', status: 'pending' }),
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
    hookVal.handleInitiateReceive = vi.fn(async (alloc) => {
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
});

