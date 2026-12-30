// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import {
  CLIENTS,
  SUPPLIERS,
  buildHookValue,
  canPerformMock,
  downloadPrintingExcelMock,
  makeAlloc,
  makeOrder,
  makeStep,
  ordersAuthMock,
  toastMock,
  useUnifiedOrdersDataMock,
} from './ordersViewFixtures';
import { OrdersView } from '../../OrdersView';
import type { useUnifiedOrdersData } from '../useUnifiedOrdersData';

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

describe('OrdersView — By Component & Checklist Matrix modes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canPerformMock.mockImplementation(() => true);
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
    expect(
      await screen.findByDisplayValue('Matte Black Sticker', {}, { timeout: 5000 })
    ).toBeInTheDocument();
    expect(screen.getByText('ORD-101')).toBeInTheDocument();
    expect(screen.getByText('ORD-102')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Front Gold Sticker')).toBeInTheDocument();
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
    expect(await screen.findByRole('button', { name: 'Init Steps' }, { timeout: 3000 })).toBeInTheDocument();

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
    vi.mocked(hookVal.handleStepMessageSave).mockClear();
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

  it('renders derived N/A cells, BOM All N/A / X N/A, missing-step N/A, and explanatory popover in Checklist Matrix', async () => {
    const partialOrder = makeOrder({
      id: 'ord-partial',
      order_no: 'PO-2026-040',
      material_allocations: [
        makeAlloc({ id: 'p-bot', order_id: 'ord-partial', component_name: 'Bottles', sort_order: 1, status: 'pending' }),
        makeAlloc({ id: 'p-box', order_id: 'ord-partial', component_name: 'Box', sort_order: 4, status: 'not_applicable' }),
        makeAlloc({ id: 'p-stk', order_id: 'ord-partial', component_name: 'Sticker', sort_order: 3, status: 'not_applicable' }),
      ],
      follow_up_steps: [
        {
          ...makeStep('yes'),
          id: 'p-s1',
          order_id: 'ord-partial',
          step_key: 'order_confirmed',
          label: 'Order Confirmed',
          group_name: 'Order Confirmation',
          sort_order: 1,
          party_type: 'client',
        },
        {
          ...makeStep('no'),
          id: 'p-s2',
          order_id: 'ord-partial',
          step_key: 'box_keyline_received',
          label: 'Box Keyline Received',
          group_name: 'Box & Keyline',
          sort_order: 2,
          party_type: 'vendor',
          custom_message: 'Old keyline note',
        },
        // sticker_dimension_to_party (#8) intentionally omitted while Sticker is N/A -> renders N/A instead of Sync Steps
      ],
    });

    const allNaOrder = makeOrder({
      id: 'ord-all-na',
      order_no: 'PO-2026-039',
      material_allocations: [
        makeAlloc({ id: 'n-box', order_id: 'ord-all-na', component_name: 'Box', sort_order: 4, status: 'not_applicable' }),
      ],
      follow_up_steps: [
        {
          ...makeStep('pending'),
          id: 'n-s2',
          order_id: 'ord-all-na',
          step_key: 'box_keyline_received',
          label: 'Box Keyline Received',
          group_name: 'Box & Keyline',
          sort_order: 2,
          party_type: 'vendor',
        },
      ],
    });

    const hookVal = {
      ...buildHookValue([partialOrder, allNaOrder]),
      expandedOrderIds: new Set<string>(),
      stages: [
        {
          id: 'st-1',
          step_key: 'order_confirmed',
          label: 'Order Confirmed',
          group_name: 'Order Confirmation',
          sort_order: 1,
          party_type: 'client' as const,
          is_active: true,
          created_at: '2026-12-01T00:00:00Z',
        },
        {
          id: 'st-2',
          step_key: 'box_keyline_received',
          label: 'Box Keyline Received',
          group_name: 'Box & Keyline',
          sort_order: 2,
          party_type: 'vendor' as const,
          is_active: true,
          created_at: '2026-12-01T00:00:00Z',
        },
        {
          id: 'st-8',
          step_key: 'sticker_dimension_to_party',
          label: 'Sticker Dimension to Party',
          group_name: 'Sticker & Labels',
          sort_order: 8,
          party_type: 'client' as const,
          is_active: true,
          created_at: '2026-12-01T00:00:00Z',
        },
      ],
    };
    useUnifiedOrdersDataMock.mockImplementation(() => hookVal);

    render(<OrdersView />);

    fireEvent.click(await screen.findByRole('button', { name: /Checklist/i }));

    // Partial order shows 0/1 with "2 N/A"; all-excluded order shows "All N/A"
    expect(await screen.findByText('2 N/A')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '0/1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All N/A' })).toBeInTheDocument();

    // Non-N/A step keeps its Yes chip
    expect(
      screen.getByRole('button', { name: /PO-2026-040 · #1 Order Confirmed: Yes/i })
    ).toBeInTheDocument();

    // Missing step row whose component is N/A renders N/A badge instead of Sync Steps
    expect(
      screen.getByLabelText('PO-2026-040 · #8 Sticker Dimension to Party: N/A (Sticker marked Not Applicable)')
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sync Steps' })).not.toBeInTheDocument();

    // Clicking derived-N/A cell opens popover explaining why + read-only historical note + Open Order Card button
    const naBoxCell = screen.getByRole('button', {
      name: /PO-2026-040 · #2 Box Keyline Received: N\/A \(Box marked Not Applicable\)/i,
    });
    fireEvent.click(naBoxCell);

    const dialog = await screen.findByRole('dialog', {
      name: 'Edit Box Keyline Received for PO-2026-040',
    });
    expect(
      within(dialog).getByText(/Auto-marked/i)
    ).toBeInTheDocument();
    expect(within(dialog).getByText('Old keyline note')).toBeInTheDocument();
    expect(within(dialog).queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Open Order Card' })).toBeInTheDocument();
  });
});

