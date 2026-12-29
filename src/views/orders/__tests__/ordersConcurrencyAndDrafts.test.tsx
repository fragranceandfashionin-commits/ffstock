// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import type {
  Client,
  Item,
  MaterialAllocationWithVendorRelations,
  OrderFollowUpStep,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import {
  applyRealtimeAllocationEvent,
  applyRealtimeBatchDetailEvent,
  applyRealtimeFollowUpStepEvent,
  applyRealtimeOrderEvent,
  shouldHydrateAllocation,
} from '../ordersRealtimePatch';
import { BulkVendorReceiveModal } from '../BulkVendorReceiveModal';
import { PendingBySupplierPanel } from '../PendingBySupplierPanel';
import { FollowUpStepRow } from '../../follow-up/FollowUpStepRow';
import { executeSetAllocationNotApplicableWorkflow } from '../ordersAllocationWorkflows';
import type { OrdersMutationRuntime } from '../ordersStoreTypes';

const { setAllocationNotApplicableMock } = vi.hoisted(() => ({
  setAllocationNotApplicableMock: vi.fn(),
}));

vi.mock('@/lib/queries', async () => {
  const actual = await vi.importActual<typeof import('@/lib/queries')>('@/lib/queries');
  return {
    ...actual,
    setAllocationNotApplicable: setAllocationNotApplicableMock,
  };
});

vi.mock('@/components/Toast', () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    showToast: vi.fn(),
    removeToast: vi.fn(),
  }),
}));

function makeBaseOrder(): UnifiedProductionOrder {
  return {
    id: 'ord-1',
    order_no: 'PO-2026-001',
    client_id: 'cli-1',
    product_name: 'Oud Royale',
    variants: ['50ml'],
    total_qty: 500,
    due_date: '2026-12-20',
    status: 'planning',
    notes: null,
    completed_at: null,
    created_at: '2026-12-01T00:00:00Z',
    client: {
      id: 'cli-1',
      name: 'Aurora',
      company_name: 'Aurora Perfume Co',
      email: null,
      phone: null,
      preferences: null,
      status: 'active',
      created_at: '2026-12-01T00:00:00Z',
    },
    material_allocations: [
      {
        id: 'alloc-1',
        order_id: 'ord-1',
        component_name: 'Caps',
        source: 'vendor',
        status: 'pending',
        qty: 500,
        qty_received: null,
        vendor_id: 'sup-1',
        stock_item_id: null,
        inward_batch_id: null,
        receipt_id: null,
        description: null,
        timeline: '2026-12-15',
        location: 'Raw Stock Bay A',
        remarks: null,
        received_at: null,
        sort_order: 2,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-10T10:00:00Z',
      },
    ],
    follow_up_steps: [
      {
        id: 'step-1',
        order_id: 'ord-1',
        step_key: 'order_confirmed',
        label: 'Order Confirmation',
        group_name: 'Order Initiation',
        party_type: 'client',
        sort_order: 1,
        status: 'pending',
        custom_message: 'Original note',
        updated_by: null,
        updated_by_user_id: null,
        updated_at: '2026-12-10T10:00:00Z',
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
    batch_details: [],
  };
}

describe('ordersRealtimePatch row-level patching', () => {
  it('patches order updates in-place while preserving nested joins and removing archived orders when hidden', () => {
    const ord = makeBaseOrder();
    const updatedRes = applyRealtimeOrderEvent(
      [ord],
      'UPDATE',
      { id: 'ord-1', status: 'in_progress', notes: 'Updated note' },
      null,
      { includeCompleted: false, includeCancelled: false }
    );
    expect(updatedRes.needsFullSync).toBe(false);
    expect(updatedRes.orders[0].status).toBe('in_progress');
    expect(updatedRes.orders[0].notes).toBe('Updated note');
    expect(updatedRes.orders[0].material_allocations).toHaveLength(1);

    const archivedRes = applyRealtimeOrderEvent(
      updatedRes.orders,
      'UPDATE',
      { id: 'ord-1', status: 'completed' },
      null,
      { includeCompleted: false, includeCancelled: false }
    );
    expect(archivedRes.orders).toHaveLength(0);
    expect(archivedRes.needsFullSync).toBe(false);
  });

  it('rejects out-of-order stale updates on allocations, steps, and batch details based on updated_at', () => {
    const ord = makeBaseOrder();
    const staleAlloc = applyRealtimeAllocationEvent(
      [ord],
      'UPDATE',
      {
        id: 'alloc-1',
        order_id: 'ord-1',
        description: 'Stale change',
        updated_at: '2026-12-10T09:59:00Z',
      },
      null
    );
    expect(staleAlloc).toBe(staleAlloc);
    expect(staleAlloc[0].material_allocations[0].description).toBeNull();

    const newerAlloc = applyRealtimeAllocationEvent(
      [ord],
      'UPDATE',
      {
        id: 'alloc-1',
        order_id: 'ord-1',
        description: 'Fresh change',
        updated_at: '2026-12-10T10:05:00Z',
      },
      null
    );
    expect(newerAlloc[0].material_allocations[0].description).toBe('Fresh change');

    const staleStep = applyRealtimeFollowUpStepEvent(
      [ord],
      'UPDATE',
      {
        id: 'step-1',
        order_id: 'ord-1',
        custom_message: 'Older',
        updated_at: '2026-12-10T09:00:00Z',
      },
      null
    );
    expect(staleStep[0].follow_up_steps[0].custom_message).toBe('Original note');

    const addedBatch = applyRealtimeBatchDetailEvent(
      [ord],
      'INSERT',
      {
        id: 'bd-1',
        order_id: 'ord-1',
        fragrance_name: 'Royal Oud',
        party_name: 'Aurora',
        variants: [{ variant: '50ml', qty: 500 }],
        sort_order: 1,
        created_at: '2026-12-10T10:00:00Z',
        updated_at: '2026-12-10T10:00:00Z',
      },
      null
    );
    const staleBatch = applyRealtimeBatchDetailEvent(
      addedBatch,
      'UPDATE',
      {
        id: 'bd-1',
        order_id: 'ord-1',
        fragrance_name: 'Stale Fragrance',
        updated_at: '2026-12-10T09:30:00Z',
      },
      null
    );
    expect(staleBatch[0].batch_details?.[0].fragrance_name).toBe('Royal Oud');
  });

  it('requests single-row hydration only on receive/revert transitions, batch links, or missing relations', () => {
    const existing = makeBaseOrder().material_allocations[0];
    const knownItems = new Set(['item-1']);
    const knownSuppliers = new Set(['sup-1']);

    expect(
      shouldHydrateAllocation(
        existing,
        'UPDATE',
        { id: 'alloc-1', description: 'Spec update', status: 'pending' },
        knownItems,
        knownSuppliers
      )
    ).toEqual({ hydrateRow: false, refreshRecentlyReceived: false });

    expect(
      shouldHydrateAllocation(
        existing,
        'UPDATE',
        { id: 'alloc-1', status: 'received', inward_batch_id: 'bat-1' },
        knownItems,
        knownSuppliers
      )
    ).toEqual({ hydrateRow: true, refreshRecentlyReceived: true });
  });
});

describe('Draft preservation under background Realtime refreshes', () => {
  it('BulkVendorReceiveModal preserves user location and SKU edits when itemsCatalog refreshes', () => {
    const vendor: Supplier = {
      id: 'sup-1',
      name: 'GlassWorks',
      contact: null,
      created_at: '2026-12-01T00:00:00Z',
    };
    const itemA: Item = {
      id: 'item-1',
      name: 'Amber Bottle 50ml',
      category: 'Bottle',
      unit: 'pcs',
      created_at: '2026-12-01T00:00:00Z',
    };
    const alloc: MaterialAllocationWithVendorRelations = {
      ...makeBaseOrder().material_allocations[0],
      id: 'alloc-bulk-1',
      component_name: 'Bottles',
      vendor,
    };

    const { rerender } = render(
      <BulkVendorReceiveModal
        target={{ vendor, items: [alloc] }}
        itemsCatalog={[itemA]}
        onClose={vi.fn()}
        onItemsCreated={vi.fn()}
        onConfirm={vi.fn().mockResolvedValue(true)}
      />
    );

    const bayInput = screen.getByDisplayValue('Raw Stock Bay A') as HTMLInputElement;
    fireEvent.change(bayInput, { target: { value: 'Shelf C-4' } });

    const itemB: Item = {
      id: 'item-2',
      name: 'Clear Bottle 100ml',
      category: 'Bottle',
      unit: 'pcs',
      created_at: '2026-12-02T00:00:00Z',
    };

    // Background Realtime refresh updates itemsCatalog array reference
    rerender(
      <BulkVendorReceiveModal
        target={{ vendor, items: [{ ...alloc }] }}
        itemsCatalog={[itemA, itemB]}
        onClose={vi.fn()}
        onItemsCreated={vi.fn()}
        onConfirm={vi.fn().mockResolvedValue(true)}
      />
    );

    expect((screen.getByDisplayValue('Shelf C-4') as HTMLInputElement).value).toBe('Shelf C-4');
  });

  it('PendingBySupplierPanel preserves manually collapsed group state when items refresh during active search', () => {
    const vendor: Supplier = {
      id: 'sup-1',
      name: 'GlassWorks',
      contact: null,
      created_at: '2026-12-01T00:00:00Z',
    };
    const client: Client = {
      id: 'cli-1',
      name: 'Aurora',
      company_name: null,
      email: null,
      phone: null,
      preferences: null,
      status: 'active',
      created_at: '2026-12-01T00:00:00Z',
    };
    const alloc: MaterialAllocationWithVendorRelations = {
      ...makeBaseOrder().material_allocations[0],
      vendor,
      order: {
        id: 'ord-1',
        order_no: 'PO-2026-001',
        client_id: 'cli-1',
        product_name: 'Oud Royale',
        variants: [],
        total_qty: 500,
        due_date: '2026-12-20',
        status: 'planning',
        notes: null,
        completed_at: null,
        created_at: '2026-12-01T00:00:00Z',
        client,
      },
    };

    const { rerender } = render(
      <PendingBySupplierPanel
        items={[alloc]}
        suppliers={[vendor]}
        clients={[client]}
        itemsCatalog={[]}
        canEditOrders={true}
        canAccessClients={true}
        searchQuery="PO-2026"
        onSearchQueryChange={vi.fn()}
        selectedVendorId="all"
        onSelectedVendorIdChange={vi.fn()}
        selectedClientId="all"
        onSelectedClientIdChange={vi.fn()}
        urgencyFilter="all"
        onUrgencyFilterChange={vi.fn()}
        onFocusOrder={vi.fn()}
        onOpenClient={vi.fn()}
        onInitiateReceive={vi.fn()}
        onOpenCustomReceive={vi.fn()}
        onBulkReceive={vi.fn().mockResolvedValue(true)}
        onReassignVendor={vi.fn().mockResolvedValue(true)}
        onItemsCreated={vi.fn()}
        onPrintVendorSheet={vi.fn()}
      />
    );

    // Search auto-expands the PO-2026-001 order group initially so allocation component row is visible
    expect(screen.getByText('Caps')).toBeTruthy();

    // User manually collapses PO-2026-001 group
    fireEvent.click(screen.getByRole('button', { name: /PO-2026-001/i }));
    expect(screen.queryByText('Caps')).toBeNull();

    // Simulate background Realtime items array update with same search query
    rerender(
      <PendingBySupplierPanel
        items={[{ ...alloc, remarks: 'Refreshed in background' }]}
        suppliers={[vendor]}
        clients={[client]}
        itemsCatalog={[]}
        canEditOrders={true}
        canAccessClients={true}
        searchQuery="PO-2026"
        onSearchQueryChange={vi.fn()}
        selectedVendorId="all"
        onSelectedVendorIdChange={vi.fn()}
        selectedClientId="all"
        onSelectedClientIdChange={vi.fn()}
        urgencyFilter="all"
        onUrgencyFilterChange={vi.fn()}
        onFocusOrder={vi.fn()}
        onOpenClient={vi.fn()}
        onInitiateReceive={vi.fn()}
        onOpenCustomReceive={vi.fn()}
        onBulkReceive={vi.fn().mockResolvedValue(true)}
        onReassignVendor={vi.fn().mockResolvedValue(true)}
        onItemsCreated={vi.fn()}
        onPrintVendorSheet={vi.fn()}
      />
    );

    // Group remains collapsed despite background Realtime array refresh
    expect(screen.queryByText('Caps')).toBeNull();
  });

  it('FollowUpStepRow preserves focused unsaved draft across remote step updates and flushes trimmed message on unmount', () => {
    const step: OrderFollowUpStep = makeBaseOrder().follow_up_steps[0];
    const onStatusChange = vi.fn();
    const onMessageSave = vi.fn().mockResolvedValue(true);

    const { rerender, unmount } = render(
      <FollowUpStepRow
        step={step}
        isReadOnly={false}
        onStatusChange={onStatusChange}
        onMessageSave={onMessageSave}
      />
    );

    const noteInput = screen.getByDisplayValue('Original note') as HTMLInputElement;
    fireEvent.focus(noteInput);
    fireEvent.change(noteInput, { target: { value: '  Urgent bottle confirmation  ' } });

    // Background update changes status while user is typing a message
    rerender(
      <FollowUpStepRow
        step={{ ...step, status: 'yes', custom_message: 'Remote overwrote' }}
        isReadOnly={false}
        onStatusChange={onStatusChange}
        onMessageSave={onMessageSave}
      />
    );

    expect(noteInput.value).toBe('  Urgent bottle confirmation  ');

    // Unmount flushes trimmed unsaved draft before destroying component
    unmount();
    expect(onMessageSave).toHaveBeenCalledWith('step-1', 'Urgent bottle confirmation');
  });

  it('FollowUpStepRow renders full non-truncating Yes/No/Pending controls across row, compact, and popover variants', () => {
    const step: OrderFollowUpStep = {
      ...makeBaseOrder().follow_up_steps[0],
      label: 'Box Keyline Received',
      party_type: 'vendor',
      updated_by: 'Plant General Manager',
    };
    const onStatusChange = vi.fn();
    const onMessageSave = vi.fn().mockResolvedValue(true);

    const { rerender, container } = render(
      <FollowUpStepRow
        step={step}
        orderId="ord-1"
        variant="popover"
        isReadOnly={false}
        onStatusChange={onStatusChange}
        onMessageSave={onMessageSave}
      />
    );

    const popoverRadios = screen.getByRole('radiogroup', { name: 'Box Keyline Received status' });
    expect(popoverRadios.className).toContain('grid-cols-3');
    expect(popoverRadios.className).toContain('w-full');
    expect(container.firstElementChild?.className).not.toContain('border-slate-200/80');

    for (const label of ['Yes', 'No', 'Pending'] as const) {
      const btn = within(popoverRadios).getByRole('radio', { name: label });
      expect(btn.className).toContain('whitespace-nowrap');
      expect(btn.innerHTML).not.toContain('truncate');
    }

    fireEvent.click(within(popoverRadios).getByRole('radio', { name: 'Yes' }));
    expect(onStatusChange).toHaveBeenCalledWith('step-1', 'yes', 'ord-1');

    // Compact variant uses 2-tier non-cramped layout with shrink-0 radiogroup
    rerender(
      <FollowUpStepRow
        step={step}
        orderId="ord-1"
        compact
        isReadOnly={false}
        onStatusChange={onStatusChange}
        onMessageSave={onMessageSave}
      />
    );
    const compactRadios = screen.getByRole('radiogroup', { name: 'Box Keyline Received status' });
    expect(compactRadios.className).toContain('shrink-0');
    expect(compactRadios.className).toContain('grid-cols-3');

    // Read-only disables buttons cleanly
    rerender(
      <FollowUpStepRow
        step={step}
        orderId="ord-1"
        variant="popover"
        isReadOnly={true}
        onStatusChange={onStatusChange}
        onMessageSave={onMessageSave}
      />
    );
    expect(within(screen.getByRole('radiogroup')).getByRole('radio', { name: 'No' })).toBeDisabled();
  });

  it('executeSetAllocationNotApplicableWorkflow enforces guards, patches allocation & order status, and supports UNDO', async () => {
    const baseOrder = makeBaseOrder();
    const alloc = { ...baseOrder.material_allocations[0], id: 'alloc-coat', component_name: 'Coating' };
    const patchAllocation = vi.fn();
    const toastSuccess = vi.fn();
    const toastError = vi.fn();
    const beginRelease = vi.fn();

    const runtime: OrdersMutationRuntime = {
      isMounted: () => true,
      isOffline: () => false,
      canEditOrders: () => true,
      canEditFollowUps: () => true,
      canAllocateStockBom: () => true,
      canReverseAllocation: () => true,
      canSendOrderCoating: () => true,
      canReceiveOrderCoating: () => true,
      canRevertFinishingEvent: () => true,
      beginMutation: () => beginRelease,
      markLocalIds: vi.fn(),
      drainPendingSilentReload: vi.fn(),
      getOrders: () => [baseOrder],
      updateOrders: vi.fn(),
      patchStep: vi.fn(),
      patchAllocation,
      patchBatchDetail: vi.fn(),
      getItems: () => [],
      getSuppliers: () => [],
      prependRecentlyReceived: vi.fn(),
      removeRecentlyReceived: vi.fn(),
      toast: {
        success: toastSuccess,
        error: toastError,
        info: vi.fn(),
        warning: vi.fn(),
      },
    };

    // 1. Received allocation cannot be marked N/A directly
    const blockedReceived = await executeSetAllocationNotApplicableWorkflow(
      runtime,
      { ...alloc, status: 'received' },
      baseOrder,
      true
    );
    expect(blockedReceived).toBe(false);
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('Revert Coating to pending'));

    // 2. Marking pending allocation N/A calls RPC, patches state, and offers UNDO
    setAllocationNotApplicableMock.mockResolvedValueOnce({
      success: true,
      allocation_id: 'alloc-coat',
      status: 'not_applicable',
      order_status: 'in_progress',
      updated_at: '2026-12-21T12:00:00Z',
    });

    const ok = await executeSetAllocationNotApplicableWorkflow(runtime, alloc, baseOrder, true);
    expect(ok).toBe(true);
    expect(setAllocationNotApplicableMock).toHaveBeenCalledWith('alloc-coat', true);
    expect(patchAllocation).toHaveBeenCalledWith(
      'alloc-coat',
      expect.objectContaining({ status: 'not_applicable', updated_at: '2026-12-21T12:00:00Z' }),
      'in_progress'
    );
    expect(beginRelease).toHaveBeenCalledTimes(1);

    const toastCall = toastSuccess.mock.calls[0];
    expect(toastCall[0]).toContain('Marked Coating as Not Applicable');
    expect(toastCall[1]?.action?.label).toBe('UNDO');

    // 3. Clicking UNDO restores back to pending
    setAllocationNotApplicableMock.mockResolvedValueOnce({
      success: true,
      allocation_id: 'alloc-coat',
      status: 'pending',
      order_status: 'planning',
      updated_at: '2026-12-21T12:00:05Z',
    });
    toastCall[1].action.onClick();
    await vi.waitFor(() => {
      expect(setAllocationNotApplicableMock).toHaveBeenCalledWith('alloc-coat', false);
    });
  });

  it('PendingBySupplierPanel exposes Not Applicable button on both assigned and unassigned pending lines', async () => {
    const vendor: Supplier = {
      id: 'sup-1',
      name: 'GlassWorks',
      contact: null,
      created_at: '2026-12-01T00:00:00Z',
    };
    const assignedAlloc: MaterialAllocationWithVendorRelations = {
      ...makeBaseOrder().material_allocations[0],
      id: 'a-sup',
      component_name: 'Coating',
      vendor_id: 'sup-1',
      vendor,
      order: makeBaseOrder(),
    };
    const unassignedAlloc: MaterialAllocationWithVendorRelations = {
      ...makeBaseOrder().material_allocations[0],
      id: 'a-un',
      component_name: 'Printing',
      vendor_id: null,
      vendor: null,
      order: makeBaseOrder(),
    };
    const onMarkNotApplicable = vi.fn().mockResolvedValue(true);

    render(
      <PendingBySupplierPanel
        items={[assignedAlloc, unassignedAlloc]}
        suppliers={[vendor]}
        clients={[]}
        itemsCatalog={[]}
        canEditOrders={true}
        canAccessClients={true}
        searchQuery=""
        onSearchQueryChange={vi.fn()}
        selectedVendorId="all"
        onSelectedVendorIdChange={vi.fn()}
        selectedClientId="all"
        onSelectedClientIdChange={vi.fn()}
        urgencyFilter="all"
        onUrgencyFilterChange={vi.fn()}
        onFocusOrder={vi.fn()}
        onOpenClient={vi.fn()}
        onInitiateReceive={vi.fn()}
        onOpenCustomReceive={vi.fn()}
        onBulkReceive={vi.fn().mockResolvedValue(true)}
        onReassignVendor={vi.fn().mockResolvedValue(true)}
        onMarkNotApplicable={onMarkNotApplicable}
        onItemsCreated={vi.fn()}
        onPrintVendorSheet={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Expand All' }));

    const coatBtn = screen.getByRole('button', { name: 'Mark Coating as Not Applicable' });
    await act(async () => {
      fireEvent.click(coatBtn);
    });
    expect(onMarkNotApplicable).toHaveBeenCalledWith(assignedAlloc);

    const printBtn = screen.getByRole('button', { name: 'Mark Printing as Not Applicable' });
    await act(async () => {
      fireEvent.click(printBtn);
    });
    expect(onMarkNotApplicable).toHaveBeenCalledWith(unassignedAlloc);
  });
});
