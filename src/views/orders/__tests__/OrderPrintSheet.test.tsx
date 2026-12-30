// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { OrderPrintSheet } from '../OrderPrintSheet';
import type {
  Item,
  MaterialAllocation,
  OrderFollowUpStep,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';

const SUPPLIERS: Supplier[] = [
  { id: 'sup-1', name: 'Glass Masters', contact: '9999999999', created_at: '2026-12-01T00:00:00Z' },
];

const ITEMS: Item[] = [
  { id: 'item-1', name: '100ml Amber Bottle', category: 'Bottle', created_at: '2026-12-01T00:00:00Z' },
];

function makeAlloc(id: string, component_name: string, sort_order: number): MaterialAllocation {
  return {
    id,
    order_id: 'ord-1',
    component_name,
    sort_order,
    source: 'vendor',
    description: null,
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
  };
}

function makeStep(
  sort_order: number,
  step_key: string,
  label: string,
  group_name: string
): OrderFollowUpStep {
  return {
    id: `step-${sort_order}`,
    order_id: 'ord-1',
    step_key,
    label,
    group_name,
    sort_order,
    party_type: 'client',
    status: 'pending',
    custom_message: null,
    updated_by: null,
    updated_by_user_id: null,
    updated_at: '2026-12-01T00:00:00Z',
    created_at: '2026-12-01T00:00:00Z',
  };
}

function makeOrder(): UnifiedProductionOrder {
  return {
    id: 'ord-1',
    order_no: 'PO-2026-055',
    client_id: 'cli-1',
    product_name: 'Imperial Oud',
    variants: ['50ml', '100ml'],
    total_qty: 1000,
    order_date: '2026-12-01',
    due_date: '2026-12-25',
    status: 'planning',
    notes: 'Check matte finish',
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
    material_allocations: [
      makeAlloc('a1', 'Bottles', 1),
      makeAlloc('a2', 'Raw Material', 2),
      makeAlloc('a3', 'Sticker', 3),
      makeAlloc('a4', 'Box', 4),
      makeAlloc('a7', 'Coating', 7),
      makeAlloc('a8', 'Printing', 8),
    ],
    follow_up_steps: [
      makeStep(1, 'order_confirmed', 'Order Confirmed', 'Order Confirmation'),
      makeStep(2, 'box_keyline_received', 'Box Keyline Received', 'Box & Keyline'),
      makeStep(3, 'box_keyline_sent_to_party', 'Send Box Keyline to Party', 'Box & Keyline'),
      makeStep(4, 'box_design_received', 'Box Design Received', 'Box & Keyline'),
      makeStep(5, 'bottle_colour_approval', 'Bottle Colour Approval', 'Bottles & Bottle Finish'),
      makeStep(6, 'bottle_design_status', 'Bottle Design Status', 'Bottles & Bottle Finish'),
      makeStep(7, 'bottle_printing_positive', 'Bottle Printing (+Positive)', 'Bottles & Bottle Finish'),
      makeStep(8, 'sticker_dimension_to_party', 'Sticker Dimension to Party', 'Sticker & Labels'),
      makeStep(9, 'sticker_design_received', 'Sticker Design Received', 'Sticker & Labels'),
      makeStep(10, 'cap_status', 'Cap Status', 'Caps, Cards & Stickers'),
      makeStep(13, 'sticker_order_status', 'Sticker Order Status', 'Caps, Cards & Stickers'),
    ],
    batch_details: [
      {
        id: 'bd-1',
        order_id: 'ord-1',
        sort_order: 1,
        fragrance_name: 'Royal Oud Oil',
        party_name: 'Aurora Perfumes',
        variants: [{ variant: '100ml', qty: 1000 }],
        total_qty: 1000,
        updated_by: 'Admin',
        updated_by_user_id: null,
        updated_at: '2026-12-01T00:00:00Z',
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
  };
}

describe('OrderPrintSheet', () => {
  it('renders combined dossier with interleaved Section 1, Section 2, Section 4, Batch Details, and excludes deprecated steps', () => {
    render(
      <OrderPrintSheet
        printJob={{ mode: 'combined', order: makeOrder() }}
        suppliers={SUPPLIERS}
        items={ITEMS}
      />
    );

    expect(screen.getByText('PO-2026-055')).toBeInTheDocument();
    expect(screen.getByText(/Order Date:/i)).toBeInTheDocument();
    expect(screen.getByText('Royal Oud Oil')).toBeInTheDocument();
    expect(screen.getByText('Variants Name')).toBeInTheDocument();
    expect(screen.getByText('100ml: 1,000')).toBeInTheDocument();
    expect(screen.queryByText('Cap Status')).not.toBeInTheDocument();
    expect(screen.queryByText('Sticker Order Status')).not.toBeInTheDocument();

    const assertBefore = (first: HTMLElement, second: HTMLElement) => {
      expect(
        Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)
      ).toBe(true);
    };

    assertBefore(screen.getByText('Bottles'), screen.getByText('Bottle Colour Approval'));
    assertBefore(screen.getByText('Bottle Colour Approval'), screen.getByText('Coating'));
    assertBefore(screen.getByText('Coating'), screen.getByText('Bottle Design Status'));
    assertBefore(screen.getByText('Bottle Printing (+Positive)'), screen.getByText('Printing'));
    assertBefore(screen.getByText('Box Keyline Received'), screen.getByText('Box'));
    assertBefore(screen.getByText('Sticker Dimension to Party'), screen.getByText('Sticker'));
    assertBefore(screen.getByText('Raw Material'), screen.getByText('Royal Oud Oil'));
  });

  it('renders job_card with section-grouped BOM and Batch Details without follow-up steps', () => {
    render(
      <OrderPrintSheet
        printJob={{ mode: 'job_card', order: makeOrder() }}
        suppliers={SUPPLIERS}
        items={ITEMS}
      />
    );

    expect(screen.getByText('1. Bottles & Bottle Finish')).toBeInTheDocument();
    expect(screen.getByText('Royal Oud Oil')).toBeInTheDocument();
    expect(screen.queryByText('Bottle Colour Approval')).not.toBeInTheDocument();
  });

  it('renders follow_up sheet with Order Confirmation Gate and canonical 9 steps only', () => {
    render(
      <OrderPrintSheet
        printJob={{ mode: 'follow_up', order: makeOrder() }}
        suppliers={SUPPLIERS}
        items={ITEMS}
      />
    );

    expect(screen.getByText(/Order Confirmed/i)).toBeInTheDocument();
    expect(screen.getByText('Sticker Dimension to Party')).toBeInTheDocument();
    expect(screen.getByText('Sticker Design Received')).toBeInTheDocument();
    expect(screen.queryByText('Cap Status')).not.toBeInTheDocument();
    expect(screen.queryByText('Sticker Order Status')).not.toBeInTheDocument();
  });

  it('renders structured printing_details breakdown on combined and job_card sheets', () => {
    const order = makeOrder();
    order.material_allocations = order.material_allocations.map((a) =>
      a.component_name === 'Printing'
        ? {
            ...a,
            printing_details: [
              {
                bottle_name: '100ml Amber Bottle',
                variants: [
                  { variant_name: '50ml', process: 'Gold Foil Stamping', qty: 400 },
                  { variant_name: '100ml', process: 'Silk Screen White', qty: 600 },
                ],
              },
            ],
          }
        : a
    );

    render(
      <OrderPrintSheet
        printJob={{ mode: 'job_card', order }}
        suppliers={SUPPLIERS}
        items={ITEMS}
      />
    );

    expect(screen.getByText(/100ml Amber Bottle:/)).toBeInTheDocument();
    expect(screen.getByText(/50ml — Gold Foil Stamping \(400\)/)).toBeInTheDocument();
    expect(screen.getByText(/100ml — Silk Screen White \(600\)/)).toBeInTheDocument();
  });

  it('handles nullish quantities safely and avoids outer section break-inside-avoid clipping', () => {
    const order = makeOrder();
    const partialOrder = {
      ...order,
      total_qty: undefined as unknown as number,
      batch_details: [
        {
          ...order.batch_details![0],
          total_qty: undefined as unknown as number,
          variants: [{ variant: '100ml', qty: undefined as unknown as number }],
        },
      ],
    };

    const { container } = render(
      <OrderPrintSheet
        printJob={{ mode: 'combined', order: partialOrder }}
        suppliers={SUPPLIERS}
        items={ITEMS}
      />
    );

    expect(screen.getByText('100ml: 0')).toBeInTheDocument();
    const sectionHeader = screen.getByText('1. Bottles & Bottle Finish');
    const headerBar = sectionHeader.parentElement;
    const outerSection = headerBar?.parentElement;
    expect(headerBar).toHaveClass('break-inside-avoid');
    expect(outerSection).not.toHaveClass('break-inside-avoid');
    expect(container.querySelector('[data-print-sheet]')).toBeInTheDocument();
  });

  it('renders Variants Name without falling back to order client name when party_name is null', () => {
    const order = makeOrder();
    order.batch_details = [
      {
        ...order.batch_details![0],
        party_name: null,
      },
    ];

    const { rerender } = render(
      <OrderPrintSheet
        printJob={{ mode: 'combined', order }}
        suppliers={SUPPLIERS}
        items={ITEMS}
      />
    );

    const checkBatchTable = () => {
      const header = screen.getByRole('columnheader', { name: 'Variants Name' });
      const table = header.closest('table')!;
      expect(within(table).getByText('Royal Oud Oil')).toBeInTheDocument();
      expect(within(table).getByText('-')).toBeInTheDocument();
      expect(within(table).queryByText('Aurora Perfumes')).not.toBeInTheDocument();
    };

    checkBatchTable();

    rerender(
      <OrderPrintSheet
        printJob={{ mode: 'job_card', order }}
        suppliers={SUPPLIERS}
        items={ITEMS}
      />
    );

    checkBatchTable();
  });

  it('omits not_applicable components and empty sections on combined and job_card print sheets', () => {
    const order = makeOrder();
    order.material_allocations = [
      ...order.material_allocations.map((a) =>
        a.component_name === 'Coating' ? { ...a, status: 'not_applicable' as const } : a
      ),
      {
        id: 'a-cap',
        order_id: 'ord-1',
        component_name: 'Cap',
        sort_order: 6,
        source: 'vendor',
        description: null,
        vendor_id: null,
        stock_item_id: null,
        timeline: null,
        status: 'not_applicable',
        received_at: null,
        remarks: null,
        created_at: '2026-12-01T10:00:00Z',
        qty: 1000,
        qty_received: null,
        inward_batch_id: null,
        receipt_id: null,
        location: 'Raw Stock Bay A',
        inward_batch: null,
      },
    ];

    const { rerender } = render(
      <OrderPrintSheet
        printJob={{ mode: 'combined', order }}
        suppliers={SUPPLIERS}
        items={ITEMS}
      />
    );

    expect(screen.queryByText('Coating')).not.toBeInTheDocument();
    expect(screen.queryByText('Cap')).not.toBeInTheDocument();
    expect(screen.queryByText('3. Cap & Atomizer')).not.toBeInTheDocument();
    expect(screen.getByText('Bottles')).toBeInTheDocument();

    rerender(
      <OrderPrintSheet
        printJob={{ mode: 'job_card', order }}
        suppliers={SUPPLIERS}
        items={ITEMS}
      />
    );

    expect(screen.queryByText('Coating')).not.toBeInTheDocument();
    expect(screen.queryByText('Cap')).not.toBeInTheDocument();
    expect(screen.getByText('Bottles')).toBeInTheDocument();
  });

  it('prints N/A for derived-N/A follow-up steps in both combined and follow_up modes', () => {
    const order = makeOrder();
    order.material_allocations = order.material_allocations.map((a) =>
      a.component_name === 'Box' ? { ...a, status: 'not_applicable' as const } : a
    );
    order.follow_up_steps = order.follow_up_steps.map((s) =>
      s.step_key === 'box_keyline_received' ? { ...s, status: 'no' as const } : s
    );

    const { rerender } = render(
      <OrderPrintSheet
        printJob={{ mode: 'combined', order }}
        suppliers={SUPPLIERS}
        items={ITEMS}
      />
    );

    const combinedBoxRow = screen.getByText('Box Keyline Received').closest('div')!.parentElement!;
    expect(within(combinedBoxRow).getByText('N/A')).toBeInTheDocument();
    expect(within(combinedBoxRow).queryByText('NO')).not.toBeInTheDocument();

    rerender(
      <OrderPrintSheet
        printJob={{ mode: 'follow_up', order }}
        suppliers={SUPPLIERS}
        items={ITEMS}
      />
    );

    const followUpBoxRow = screen.getByText('Box Keyline Received').closest('tr')!;
    expect(within(followUpBoxRow).getByText('N/A')).toBeInTheDocument();
    expect(within(followUpBoxRow).queryByText('NO')).not.toBeInTheDocument();
  });
});
