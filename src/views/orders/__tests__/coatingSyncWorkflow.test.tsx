// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { canPerformAction } from '@/lib/auth/permissions';
import type {
  FinishingLotStatus,
  MaterialAllocation,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { isCoatingComponent, isServiceComponent } from '../orderBomUtils';
import { CoatingStatusBadge } from '../CoatingStatusBadge';
import { CoatingSendModal } from '../CoatingSendModal';
import { CoatingReceiveModal } from '../CoatingReceiveModal';
import { initiateAllocationReceiveWorkflow } from '../ordersAllocationWorkflows';
import type { OrdersMutationRuntime } from '../ordersStoreTypes';

function makeOrder(overrides: Partial<UnifiedProductionOrder> = {}): UnifiedProductionOrder {
  return {
    id: 'ord-1',
    order_no: 'ORD-042',
    client_id: 'cli-1',
    product_name: 'Velvet Oud',
    variants: [],
    total_qty: 1000,
    order_date: '2026-12-01',
    due_date: '2026-12-30',
    status: 'planning',
    notes: null,
    completed_at: null,
    created_at: '2026-12-01T00:00:00Z',
    client: {
      id: 'cli-1',
      name: 'Acme',
      company_name: 'Acme Corp',
      email: null,
      phone: null,
      preferences: null,
      status: 'active',
      created_at: '2026-01-01T00:00:00Z',
    },
    material_allocations: [],
    follow_up_steps: [],
    ...overrides,
  };
}

function makeAlloc(overrides: Partial<MaterialAllocation> = {}): MaterialAllocation {
  return {
    id: 'alloc-coat-1',
    order_id: 'ord-1',
    component_name: 'Coating',
    sort_order: 2,
    source: 'vendor',
    description: 'Matte Black',
    vendor_id: 'sup-1',
    stock_item_id: null,
    timeline: null,
    status: 'pending',
    received_at: null,
    remarks: null,
    qty: 1000,
    qty_received: null,
    inward_batch_id: null,
    receipt_id: null,
    location: null,
    created_at: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

function makeLot(overrides: Partial<FinishingLotStatus> = {}): FinishingLotStatus {
  return {
    order_id: 'ord-1',
    allocation_id: 'alloc-coat-1',
    batch_id: 'bat-1',
    stage_id: 'stage-2',
    process_type: 'coating',
    qty_sent: 1000,
    qty_received_stored_gross: 0,
    qty_stored_forwarded: 0,
    qty_received_stored: 0,
    qty_received_forwarded: 0,
    qty_scrapped: 0,
    qty_at_vendor: 1000,
    vendor_id: 'sup-1',
    vendor_name: 'Apex Coatings',
    color: 'Matte Black',
    stored_locations: [],
    order_no: 'ORD-042',
    product_name: 'Velvet Oud',
    client_name: 'Acme',
    batch_no: 'BAT-014',
    item_name: '100ml Clear Bottle',
    last_event_on: '2026-12-10',
    last_event_at: '2026-12-10T10:00:00Z',
    ...overrides,
  };
}

const SUPPLIERS: Supplier[] = [
  {
    id: 'sup-1',
    name: 'Apex Coatings',
    contact: '9999999999',
    categories_supplied: ['Coating'],
    created_at: '2026-01-01T00:00:00Z',
  },
];

describe('Coating sync workflow & permissions', () => {
  it('matches both US coloring and British colouring while excluding printing rows', () => {
    expect(isCoatingComponent('Coating')).toBe(true);
    expect(isCoatingComponent('Bottle Coloring')).toBe(true);
    expect(isCoatingComponent('Bottle Colouring')).toBe(true);
    expect(isCoatingComponent('Coating + Printing')).toBe(false);
    expect(isCoatingComponent('Printing')).toBe(false);
    expect(isServiceComponent('Bottle Colouring')).toBe(true);
  });

  it('grants send/receive coating to stock_manager & vendor_manager and revert only to admin/stock_manager', () => {
    expect(canPerformAction('stock_manager', 'send_order_coating')).toBe(true);
    expect(canPerformAction('stock_manager', 'receive_order_coating')).toBe(true);
    expect(canPerformAction('stock_manager', 'revert_finishing_event')).toBe(true);
    expect(canPerformAction('vendor_manager', 'send_order_coating')).toBe(true);
    expect(canPerformAction('vendor_manager', 'receive_order_coating')).toBe(true);
    expect(canPerformAction('vendor_manager', 'revert_finishing_event')).toBe(false);
    expect(canPerformAction('coloring_operator', 'send_order_coating')).toBe(false);
  });

  it('routes stock_manager vendor Coating clicks into Coating modal instead of denying or calling generic fast-path', async () => {
    const setReceiveModalTarget = vi.fn();
    const runtime: OrdersMutationRuntime = {
      isMounted: () => true,
      isOffline: () => false,
      canEditOrders: () => false, // stock_manager cannot edit general orders
      canEditFollowUps: () => false,
      canAllocateStockBom: () => true,
      canReverseAllocation: () => true,
      canSendOrderCoating: () => true,
      canReceiveOrderCoating: () => true,
      canRevertFinishingEvent: () => true,
      beginMutation: () => () => {},
      markLocalIds: () => {},
      drainPendingSilentReload: () => {},
      getOrders: () => [],
      updateOrders: () => {},
      patchStep: () => {},
      patchAllocation: () => {},
      patchBatchDetail: () => {},
      getItems: () => [],
      getSuppliers: () => SUPPLIERS,
      prependRecentlyReceived: () => {},
      removeRecentlyReceived: () => {},
      toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    };

    await initiateAllocationReceiveWorkflow(
      runtime,
      vi.fn(async (a) => ({ ok: true, alloc: a })),
      setReceiveModalTarget,
      {
        alloc: makeAlloc({ source: 'vendor', component_name: 'Bottle Colouring' }),
        order: makeOrder(),
        forceModal: false,
      }
    );

    expect(setReceiveModalTarget).toHaveBeenCalledTimes(1);
    expect(runtime.toast.error).not.toHaveBeenCalled();
  });

  it('blocks CoatingSendModal submit when no bottle batch is linked', () => {
    render(
      <CoatingSendModal
        isOpen
        onClose={vi.fn()}
        alloc={makeAlloc()}
        order={makeOrder()}
        linkedBatches={[]}
        suppliers={SUPPLIERS}
        onSubmit={vi.fn(async () => true)}
      />
    );

    expect(screen.getByText(/No Bottle Batch Linked/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Send to Coloring/i })).toBeDisabled();
  });

  it('defaults CoatingReceiveModal to Store in Room and requires room location', async () => {
    const onSubmit = vi.fn(async () => true);
    render(
      <CoatingReceiveModal
        isOpen
        onClose={vi.fn()}
        alloc={makeAlloc()}
        order={makeOrder()}
        lots={[makeLot()]}
        onSubmit={onSubmit}
      />
    );

    const qtyInput = screen.getByPlaceholderText('0');
    fireEvent.change(qtyInput, { target: { value: '600' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Coating Receipt/i }));

    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText(/Room 2 - Rack B/i), {
      target: { value: 'Room 2 - Rack B' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Save Coating Receipt/i }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          qtyGood: 600,
          destination: 'stored',
          location: 'Room 2 - Rack B',
          qtyScrap: 0,
        })
      );
    });
  });

  it('allows scrap-only delivery (0 good + 20 scrap) and shows short-close checkbox only on partial sends', async () => {
    const onSubmit = vi.fn(async () => true);
    render(
      <CoatingReceiveModal
        isOpen
        onClose={vi.fn()}
        alloc={makeAlloc({ qty: 1000 })}
        order={makeOrder()}
        lots={[makeLot({ qty_sent: 400, qty_at_vendor: 400 })]}
        onSubmit={onSubmit}
      />
    );

    fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '0' } });
    fireEvent.click(screen.getByLabelText(/Mark remaining as Scrap/i));
    expect(screen.getByText(/Mark Coating Complete \(short close at 400 \/ 1,000 pcs\)/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Save Coating Receipt/i }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          qtyGood: 0,
          qtyScrap: 400,
          closeAllocation: false,
        })
      );
    });
  });

  it('renders clear status chips via CoatingStatusBadge', () => {
    const { rerender } = render(<CoatingStatusBadge alloc={makeAlloc()} lots={[]} />);
    expect(screen.getByText('Not Sent')).toBeInTheDocument();

    rerender(
      <CoatingStatusBadge
        alloc={makeAlloc()}
        lots={[
          makeLot({
            qty_sent: 1000,
            qty_received_stored_gross: 600,
            qty_received_stored: 600,
            qty_at_vendor: 400,
            stored_locations: [{ location: 'Room 2 - Rack B', color: 'Matte Black', vendor_name: 'Apex Coatings', qty: 600 }],
          }),
        ]}
      />
    );
    expect(screen.getByText(/Partial · 600 Stored/i)).toBeInTheDocument();

    rerender(
      <CoatingStatusBadge
        alloc={makeAlloc()}
        lots={[
          makeLot({
            qty_sent: 1000,
            qty_received_stored_gross: 0,
            qty_received_stored: 0,
            qty_received_forwarded: 0,
            qty_scrapped: 1000,
            qty_at_vendor: 0,
          }),
        ]}
      />
    );
    expect(screen.getByText(/Scrapped at Coating \(1,000\)/i)).toBeInTheDocument();
  });

  it('preserves CoatingReceiveModal draft values across background Realtime prop updates', () => {
    const onSubmit = vi.fn(async () => true);
    const { rerender } = render(
      <CoatingReceiveModal
        isOpen
        onClose={vi.fn()}
        alloc={makeAlloc()}
        order={makeOrder()}
        lots={[makeLot()]}
        onSubmit={onSubmit}
      />
    );

    const qtyInput = screen.getByPlaceholderText('0');
    const locationInput = screen.getByPlaceholderText(/Room 2 - Rack B/i);
    fireEvent.change(qtyInput, { target: { value: '350' } });
    fireEvent.change(locationInput, { target: { value: 'Coated Bay A' } });

    // Simulate background Realtime refresh returning new object/array references for the same allocation
    rerender(
      <CoatingReceiveModal
        isOpen
        onClose={vi.fn()}
        alloc={makeAlloc({ updated_at: '2026-12-02T01:00:00Z' })}
        order={makeOrder()}
        lots={[makeLot({ qty_at_vendor: 950 })]}
        onSubmit={onSubmit}
      />
    );

    expect(qtyInput).toHaveValue('350');
    expect(locationInput).toHaveValue('Coated Bay A');
  });

  it('seeds CoatingSendModal once when async batches arrive and preserves edits on refresh', () => {
    const onSubmit = vi.fn(async () => true);
    const batchOpt = {
      batch: {
        id: 'bat-1',
        batch_no: 'BAT-100',
        item_id: 'itm-1',
        supplier_id: null,
        order_id: 'ord-1',
        allocation_id: null,
        qty_received: 1000,
        received_on: '2026-12-01',
        color: 'Matte Black',
        location: 'Raw Bay',
        remarks: null,
        created_at: '2026-12-01T00:00:00Z',
      },
      rawAvailable: 800,
    } as unknown as Parameters<typeof CoatingSendModal>[0]['linkedBatches'][number];

    const { rerender } = render(
      <CoatingSendModal
        isOpen
        onClose={vi.fn()}
        alloc={makeAlloc({ qty: 1000 })}
        order={makeOrder()}
        linkedBatches={[]}
        loadingBatches
        suppliers={SUPPLIERS}
        onSubmit={onSubmit}
      />
    );

    // Async batches arrive -> auto-seeds default qty (min(planned 1000, available 800) = 800)
    rerender(
      <CoatingSendModal
        isOpen
        onClose={vi.fn()}
        alloc={makeAlloc({ qty: 1000 })}
        order={makeOrder()}
        linkedBatches={[batchOpt]}
        loadingBatches={false}
        suppliers={SUPPLIERS}
        onSubmit={onSubmit}
      />
    );

    const qtyInput = screen.getByPlaceholderText('Enter qty');
    expect(qtyInput).toHaveValue('800');

    // User edits qty -> subsequent Realtime refresh must NOT overwrite it
    fireEvent.change(qtyInput, { target: { value: '250' } });
    rerender(
      <CoatingSendModal
        isOpen
        onClose={vi.fn()}
        alloc={makeAlloc({ qty: 1000 })}
        order={makeOrder()}
        linkedBatches={[{ ...batchOpt, rawAvailable: 750 }]}
        loadingBatches={false}
        suppliers={SUPPLIERS}
        onSubmit={onSubmit}
      />
    );

    expect(qtyInput).toHaveValue('250');
  });
});
