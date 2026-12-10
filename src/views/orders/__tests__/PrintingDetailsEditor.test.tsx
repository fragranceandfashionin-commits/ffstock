// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BomAllocationList } from '../BomAllocationList';
import type {
  Item,
  MaterialAllocation,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';

const SUPPLIERS: Supplier[] = [
  { id: 'sup-1', name: 'Shree Print Works', contact: '9999999999', created_at: '2026-12-01T00:00:00Z' },
];

const ITEMS: Item[] = [
  { id: 'item-1', name: '100ml Clear Glass', category: 'Bottles', unit: 'pcs', created_at: '2026-12-01T00:00:00Z' },
  { id: 'item-2', name: '50ml Amber Glass', category: 'Bottle', unit: 'pcs', created_at: '2026-12-01T00:00:00Z' },
];

function makePrintingAlloc(overrides: Partial<MaterialAllocation> = {}): MaterialAllocation {
  return {
    id: 'alloc-print',
    order_id: 'ord-1',
    component_name: 'Printing',
    sort_order: 8,
    source: 'vendor',
    description: null,
    printing_details: [],
    vendor_id: 'sup-1',
    stock_item_id: null,
    timeline: null,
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
    order_no: 'PO-2026-200',
    client_id: 'cli-1',
    product_name: 'Royal Oud',
    variants: ['50ml', '100ml'],
    total_qty: 1000,
    due_date: null,
    status: 'in_progress',
    notes: null,
    completed_at: null,
    created_at: '2026-12-01T00:00:00Z',
    client: {
      id: 'cli-1',
      name: 'Aurora',
      company_name: null,
      email: null,
      phone: null,
      preferences: null,
      status: 'active',
      created_at: '2026-12-01T00:00:00Z',
    },
    material_allocations: [makePrintingAlloc()],
    follow_up_steps: [],
    batch_details: [],
    ...overrides,
  };
}

describe('Printing single-row UI & PrintingDetailsEditor', () => {
  it('renders dedicated desktop Printing table headers in exact sequential order', () => {
    const alloc = makePrintingAlloc();
    render(
      <BomAllocationList
        allocations={[alloc]}
        allAllocations={[alloc]}
        order={makeOrder()}
        items={ITEMS}
        suppliers={SUPPLIERS}
        today="2026-12-08"
        isDesktopLayout={true}
        canEditOrders={true}
        canAllocateStockBom={true}
        canReverseAllocation={true}
        canAccessItems={true}
        isArchived={false}
        duplicatingAllocId={null}
        onFieldChange={vi.fn().mockResolvedValue(true)}
        onDuplicateRow={vi.fn()}
        onDeleteRow={vi.fn()}
        onInitiateReceive={vi.fn()}
        onOpenCustomReceive={vi.fn()}
        onRevertAllocation={vi.fn()}
        onOpenNewSkuModal={vi.fn()}
      />
    );

    const headers = screen.getAllByRole('columnheader').map((th) => th.textContent?.trim());
    expect(headers).toEqual([
      '#',
      'Component & Source',
      'Bottle Name',
      'Variant Name',
      'Process',
      'Quantity',
      'Supplier & Due',
      'Status & Actions',
    ]);
    expect(screen.queryByText('Uses Order Bottles')).not.toBeInTheDocument();
  });

  it('supports multi-bottle and multi-variant additions and commits structured printing_details', async () => {
    const onFieldChange = vi.fn().mockResolvedValue(true);
    const alloc = makePrintingAlloc();
    render(
      <BomAllocationList
        allocations={[alloc]}
        allAllocations={[alloc]}
        order={makeOrder()}
        items={ITEMS}
        suppliers={SUPPLIERS}
        today="2026-12-08"
        isDesktopLayout={true}
        canEditOrders={true}
        canAllocateStockBom={true}
        canReverseAllocation={true}
        canAccessItems={true}
        isArchived={false}
        duplicatingAllocId={null}
        onFieldChange={onFieldChange}
        onDuplicateRow={vi.fn()}
        onDeleteRow={vi.fn()}
        onInitiateReceive={vi.fn()}
        onOpenCustomReceive={vi.fn()}
        onRevertAllocation={vi.fn()}
        onOpenNewSkuModal={vi.fn()}
      />
    );

    fireEvent.change(screen.getByLabelText('Printing bottle name 1'), {
      target: { value: '100ml Clear Glass' },
    });
    fireEvent.change(screen.getByLabelText('Printing variant name 1-1'), {
      target: { value: '50ml' },
    });
    fireEvent.change(screen.getByLabelText('Printing process 1-1'), {
      target: { value: 'Gold Foil Stamping' },
    });
    fireEvent.change(screen.getByLabelText('Printing quantity 1-1'), {
      target: { value: '400' },
    });

    // Add 2nd variant under Bottle 1
    fireEvent.click(screen.getByLabelText('Add variant for bottle 1'));
    fireEvent.change(screen.getByLabelText('Printing variant name 1-2'), {
      target: { value: '100ml' },
    });
    fireEvent.change(screen.getByLabelText('Printing process 1-2'), {
      target: { value: 'Silk Screen White Logo' },
    });
    fireEvent.change(screen.getByLabelText('Printing quantity 1-2'), {
      target: { value: '600' },
    });

    // Add 2nd bottle
    fireEvent.click(screen.getAllByLabelText('Add bottle')[0]);
    fireEvent.change(screen.getByLabelText('Printing bottle name 2'), {
      target: { value: '50ml Amber Glass' },
    });
    fireEvent.change(screen.getByLabelText('Printing variant name 2-1'), {
      target: { value: '50ml' },
    });
    fireEvent.change(screen.getByLabelText('Printing process 2-1'), {
      target: { value: 'UV Spot Varnish Artwork' },
    });
    const qty2 = screen.getByLabelText('Printing quantity 2-1');
    fireEvent.change(qty2, { target: { value: '250' } });
    fireEvent.blur(qty2);

    await waitFor(() => {
      expect(screen.getByText('Saved')).toBeInTheDocument();
    });

    expect(onFieldChange).toHaveBeenLastCalledWith('alloc-print', 'printing_details', [
      {
        bottle_name: '100ml Clear Glass',
        variants: [
          { variant_name: '50ml', process: 'Gold Foil Stamping', qty: 400 },
          { variant_name: '100ml', process: 'Silk Screen White Logo', qty: 600 },
        ],
      },
      {
        bottle_name: '50ml Amber Glass',
        variants: [{ variant_name: '50ml', process: 'UV Spot Varnish Artwork', qty: 250 }],
      },
    ]);
    expect(screen.getByText('Total: 1,250')).toBeInTheDocument();
    expect(screen.getByText('Qty ≠ Order')).toBeInTheDocument();
  });

  it('reverts unsaved edits on Escape, flushes dirty valid draft on unmount, and passes draft on Mark Done', () => {
    const onFieldChange = vi.fn().mockResolvedValue(true);
    const onInitiateReceive = vi.fn();
    const alloc = makePrintingAlloc({
      printing_details: [
        {
          bottle_name: '100ml Clear Glass',
          variants: [{ variant_name: '100ml', process: 'Gold Foil Stamping', qty: 1000 }],
        },
      ],
    });
    const order = makeOrder({ material_allocations: [alloc] });

    const { unmount } = render(
      <BomAllocationList
        allocations={[alloc]}
        allAllocations={[alloc]}
        order={order}
        items={ITEMS}
        suppliers={SUPPLIERS}
        today="2026-12-08"
        isDesktopLayout={true}
        canEditOrders={true}
        canAllocateStockBom={true}
        canReverseAllocation={true}
        canAccessItems={true}
        isArchived={false}
        duplicatingAllocId={null}
        onFieldChange={onFieldChange}
        onDuplicateRow={vi.fn()}
        onDeleteRow={vi.fn()}
        onInitiateReceive={onInitiateReceive}
        onOpenCustomReceive={vi.fn()}
        onRevertAllocation={vi.fn()}
        onOpenNewSkuModal={vi.fn()}
      />
    );

    const procInput = screen.getByLabelText('Printing process 1-1') as HTMLInputElement;
    fireEvent.focus(procInput);
    fireEvent.change(procInput, { target: { value: 'Temp Edit' } });
    fireEvent.keyDown(procInput, { key: 'Escape' });
    expect(procInput.value).toBe('Gold Foil Stamping');
    expect(onFieldChange).not.toHaveBeenCalled();

    // Edit without blur and click Mark Done
    fireEvent.focus(procInput);
    fireEvent.change(procInput, { target: { value: 'Silver Foil Stamping' } });
    fireEvent.click(screen.getByRole('button', { name: /Mark Done/i }));

    expect(onInitiateReceive).toHaveBeenCalledWith(
      alloc,
      order,
      expect.objectContaining({
        printing_details: [
          {
            bottle_name: '100ml Clear Glass',
            variants: [{ variant_name: '100ml', process: 'Silver Foil Stamping', qty: 1000 }],
          },
        ],
      })
    );

    // Unmount flushes dirty valid state
    unmount();
    expect(onFieldChange).toHaveBeenCalledWith('alloc-print', 'printing_details', [
      {
        bottle_name: '100ml Clear Glass',
        variants: [{ variant_name: '100ml', process: 'Silver Foil Stamping', qty: 1000 }],
      },
    ]);
  });

  it('locks printing inputs when received or archived and hides Location on mobile service cards', () => {
    const alloc = makePrintingAlloc({
      status: 'received',
      printing_details: [
        {
          bottle_name: '100ml Clear Glass',
          variants: [{ variant_name: '100ml', process: 'Gold Foil Stamping', qty: 1000 }],
        },
      ],
    });
    render(
      <BomAllocationList
        allocations={[alloc]}
        allAllocations={[alloc]}
        order={makeOrder()}
        items={ITEMS}
        suppliers={SUPPLIERS}
        today="2026-12-08"
        isDesktopLayout={false}
        canEditOrders={true}
        canAllocateStockBom={true}
        canReverseAllocation={true}
        canAccessItems={true}
        isArchived={false}
        duplicatingAllocId={null}
        onFieldChange={vi.fn().mockResolvedValue(true)}
        onDuplicateRow={vi.fn()}
        onDeleteRow={vi.fn()}
        onInitiateReceive={vi.fn()}
        onOpenCustomReceive={vi.fn()}
        onRevertAllocation={vi.fn()}
        onOpenNewSkuModal={vi.fn()}
      />
    );

    expect(screen.getByLabelText('Printing bottle name 1')).toBeDisabled();
    expect(screen.getByLabelText('Printing variant name 1-1')).toBeDisabled();
    expect(screen.getByLabelText('Printing process 1-1')).toBeDisabled();
    expect(screen.getByLabelText('Printing quantity 1-1')).toBeDisabled();
    expect(screen.queryByLabelText('Add bottle')).not.toBeInTheDocument();
    expect(screen.queryByText('Uses Order Batch')).not.toBeInTheDocument();
  });

  it('does not show a premature quantity error when moving focus inside the editor before qty is entered', () => {
    const alloc = makePrintingAlloc();
    render(
      <BomAllocationList
        allocations={[alloc]}
        allAllocations={[alloc]}
        order={makeOrder()}
        items={ITEMS}
        suppliers={SUPPLIERS}
        today="2026-12-08"
        isDesktopLayout={true}
        canEditOrders={true}
        canAllocateStockBom={true}
        canReverseAllocation={true}
        canAccessItems={true}
        isArchived={false}
        duplicatingAllocId={null}
        onFieldChange={vi.fn().mockResolvedValue(true)}
        onDuplicateRow={vi.fn()}
        onDeleteRow={vi.fn()}
        onInitiateReceive={vi.fn()}
        onOpenCustomReceive={vi.fn()}
        onRevertAllocation={vi.fn()}
        onOpenNewSkuModal={vi.fn()}
      />
    );

    fireEvent.click(screen.getByLabelText('Add bottle'));
    const bottle2Input = screen.getByLabelText('Printing bottle name 2');
    const variant2Input = screen.getByLabelText('Printing variant name 2-1');

    fireEvent.focus(bottle2Input);
    fireEvent.change(bottle2Input, { target: { value: '50ml Amber Glass' } });
    fireEvent.blur(bottle2Input, { relatedTarget: variant2Input });

    expect(
      screen.queryByText(/Enter a valid whole number quantity/i)
    ).not.toBeInTheDocument();

    // Leaving editor completely with an incomplete line triggers validation guidance
    fireEvent.blur(variant2Input, { relatedTarget: null });
    expect(
      screen.getByText(/Enter a valid whole number quantity/i)
    ).toBeInTheDocument();
  });

  it('shows inline error on failed save and does not re-submit the failed payload on unmount', async () => {
    const onFieldChange = vi.fn().mockResolvedValue(false);
    const alloc = makePrintingAlloc();
    const { unmount } = render(
      <BomAllocationList
        allocations={[alloc]}
        allAllocations={[alloc]}
        order={makeOrder()}
        items={ITEMS}
        suppliers={SUPPLIERS}
        today="2026-12-08"
        isDesktopLayout={true}
        canEditOrders={true}
        canAllocateStockBom={true}
        canReverseAllocation={true}
        canAccessItems={true}
        isArchived={false}
        duplicatingAllocId={null}
        onFieldChange={onFieldChange}
        onDuplicateRow={vi.fn()}
        onDeleteRow={vi.fn()}
        onInitiateReceive={vi.fn()}
        onOpenCustomReceive={vi.fn()}
        onRevertAllocation={vi.fn()}
        onOpenNewSkuModal={vi.fn()}
      />
    );

    const bottleInput = screen.getByLabelText('Printing bottle name 1') as HTMLInputElement;
    fireEvent.focus(bottleInput);
    fireEvent.change(bottleInput, { target: { value: '100ml Clear Glass' } });
    fireEvent.blur(bottleInput, { relatedTarget: null });

    await waitFor(() => {
      expect(screen.getByText(/Save failed — please retry or check database migrations/i)).toBeInTheDocument();
    });
    expect(bottleInput.value).toBe('100ml Clear Glass');
    expect(onFieldChange).toHaveBeenCalledTimes(1);

    unmount();
    expect(onFieldChange).toHaveBeenCalledTimes(1);
  });

  it('blocks Mark Done and shows validation error when any printing line has text without valid quantity', () => {
    const onInitiateReceive = vi.fn();
    const alloc = makePrintingAlloc({
      printing_details: [
        {
          bottle_name: '100ml Clear Glass',
          variants: [{ variant_name: '100ml', process: 'Gold Foil Stamping', qty: 1000 }],
        },
      ],
    });

    render(
      <BomAllocationList
        allocations={[alloc]}
        allAllocations={[alloc]}
        order={makeOrder({ material_allocations: [alloc] })}
        items={ITEMS}
        suppliers={SUPPLIERS}
        today="2026-12-08"
        isDesktopLayout={true}
        canEditOrders={true}
        canAllocateStockBom={true}
        canReverseAllocation={true}
        canAccessItems={true}
        isArchived={false}
        duplicatingAllocId={null}
        onFieldChange={vi.fn().mockResolvedValue(true)}
        onDuplicateRow={vi.fn()}
        onDeleteRow={vi.fn()}
        onInitiateReceive={onInitiateReceive}
        onOpenCustomReceive={vi.fn()}
        onRevertAllocation={vi.fn()}
        onOpenNewSkuModal={vi.fn()}
      />
    );

    fireEvent.click(screen.getAllByLabelText('Add bottle')[0]);
    const bottle2 = screen.getByLabelText('Printing bottle name 2');
    fireEvent.focus(bottle2);
    fireEvent.change(bottle2, { target: { value: '50ml Amber Glass' } });

    fireEvent.click(screen.getByRole('button', { name: /Mark Done/i }));

    expect(onInitiateReceive).not.toHaveBeenCalled();
    expect(screen.getByText(/Enter a valid whole number quantity/i)).toBeInTheDocument();
    expect(screen.getByText('Fix incomplete printing line')).toBeInTheDocument();
  });
});
