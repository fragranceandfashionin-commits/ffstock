import { describe, it, expect } from 'vitest';
import {
  CONTEXTUAL_SECTIONS,
  buildOrderComponentSlices,
  buildUnifiedOrdersCsvRows,
  computeClientOrderCounts,
  computeComponentCategorySummaries,
  computeOrdersViewFacets,
  computePendingBomOrderCount,
  computeReadinessQuickCounts,
  computeStepBottleneckCounts,
  computeUnifiedOrderKpis,
  extractMatchedOrderContext,
  filterUnifiedOrders,
  groupOrderIntoContextualSections,
} from '../orderContextualSections';
import type {
  FollowUpStage,
  MaterialAllocation,
  OrderBatchDetail,
  OrderFollowUpStep,
  UnifiedProductionOrder,
} from '@/lib/types/database';

function makeAlloc(
  id: string,
  component_name: string,
  sort_order: number,
  overrides: Partial<MaterialAllocation> = {}
): MaterialAllocation {
  return {
    id,
    order_id: 'ord-1',
    component_name,
    sort_order,
    source: 'vendor',
    description: null,
    vendor_id: null,
    stock_item_id: null,
    timeline: null,
    status: 'pending',
    received_at: null,
    remarks: null,
    created_at: '2026-12-01T10:00:00Z',
    qty: 1000,
    qty_received: null,
    inward_batch_id: null,
    receipt_id: null,
    location: 'Raw Stock Bay A',
    inward_batch: null,
    ...overrides,
  };
}

function make10CanonicalAllocs(): MaterialAllocation[] {
  const defs: Array<[string, number]> = [
    ['Bottles', 1],
    ['Raw Material', 2],
    ['Sticker', 3],
    ['Box', 4],
    ['Atomizer', 5],
    ['Cap', 6],
    ['Coating', 7],
    ['Printing', 8],
    ['Inner Outer', 9],
    ['Cellophane', 10],
  ];
  return defs.map(([name, sort]) => makeAlloc(`alloc-${sort}`, name, sort));
}

function make9CanonicalSteps(
  statusOverrides: Partial<Record<string, OrderFollowUpStep['status']>> = {},
  messageOverrides: Partial<Record<string, string | null>> = {}
): OrderFollowUpStep[] {
  const defs: Array<[number, string, string, string, OrderFollowUpStep['party_type']]> = [
    [1, 'order_confirmed', 'Order Confirmed', 'Order Confirmation', 'client'],
    [2, 'box_keyline_received', 'Box Keyline Received', 'Box & Keyline', 'vendor'],
    [3, 'box_keyline_sent_to_party', 'Send Box Keyline to Party', 'Box & Keyline', 'client'],
    [4, 'box_design_received', 'Box Design Received', 'Box & Keyline', 'client'],
    [5, 'bottle_colour_approval', 'Bottle Colour Approval', 'Bottles & Bottle Finish', 'client'],
    [6, 'bottle_design_status', 'Bottle Design Status', 'Bottles & Bottle Finish', 'client'],
    [7, 'bottle_printing_positive', 'Bottle Printing (+Positive)', 'Bottles & Bottle Finish', 'internal'],
    [8, 'sticker_dimension_to_party', 'Sticker Dimension to Party', 'Sticker & Labels', 'client'],
    [9, 'sticker_design_received', 'Sticker Design Received', 'Sticker & Labels', 'client'],
  ];

  return defs.map(([sort_order, step_key, label, group_name, party_type]) => ({
    id: `step-${sort_order}`,
    order_id: 'ord-1',
    step_key,
    label,
    group_name,
    sort_order,
    party_type,
    status: statusOverrides[step_key] ?? 'pending',
    custom_message: messageOverrides[step_key] ?? null,
    updated_by: null,
    updated_by_user_id: null,
    updated_at: '2026-12-01T10:00:00Z',
    created_at: '2026-12-01T10:00:00Z',
  }));
}

function makeLegacy15CanonicalSteps(): OrderFollowUpStep[] {
  const defs: Array<[number, string, string, string, OrderFollowUpStep['party_type']]> = [
    [1, 'order_confirmed', 'Order Confirmed', 'Order & Box Keyline', 'client'],
    [2, 'box_keyline_received', 'Box Keyline Received', 'Order & Box Keyline', 'vendor'],
    [3, 'box_keyline_sent_to_party', 'Send Box Keyline to Party', 'Order & Box Keyline', 'client'],
    [4, 'box_design_received', 'Box Design Received', 'Box & Bottle Orders', 'client'],
    [5, 'box_order_status', 'Box Order Status', 'Box & Bottle Orders', 'vendor'],
    [6, 'bottle_order_status', 'Bottle Order Status', 'Box & Bottle Orders', 'vendor'],
    [7, 'bottle_colour_approval', 'Bottle Colour Approval', 'Bottle Colour & Printing', 'client'],
    [8, 'bottle_colour_order_status', 'Bottle Colour Order Status', 'Bottle Colour & Printing', 'vendor'],
    [9, 'bottle_design_status', 'Bottle Design Status', 'Bottle Colour & Printing', 'client'],
    [10, 'bottle_printing_positive', 'Bottle Printing (+Positive)', 'Bottle Colour & Printing', 'internal'],
    [11, 'bottle_printing_status', 'Bottle Printing Status', 'Bottle Colour & Printing', 'vendor'],
    [12, 'cap_status', 'Cap Status', 'Caps, Cards & Stickers', 'vendor'],
    [13, 'card_design_status', 'Card Design Status', 'Caps, Cards & Stickers', 'client'],
    [14, 'card_order_status', 'Card Order Status', 'Caps, Cards & Stickers', 'vendor'],
    [15, 'sticker_order_status', 'Sticker Order Status', 'Caps, Cards & Stickers', 'vendor'],
  ];

  return defs.map(([sort_order, step_key, label, group_name, party_type]) => ({
    id: `legacy-step-${sort_order}`,
    order_id: 'ord-1',
    step_key,
    label,
    group_name,
    sort_order,
    party_type,
    status: 'pending',
    custom_message: null,
    updated_by: null,
    updated_by_user_id: null,
    updated_at: '2026-12-01T10:00:00Z',
    created_at: '2026-12-01T10:00:00Z',
  }));
}

function makeBatchDetail(overrides: Partial<OrderBatchDetail> = {}): OrderBatchDetail {
  return {
    id: 'bd-1',
    order_id: 'ord-1',
    sort_order: 1,
    fragrance_name: 'Royal Oud Oil',
    party_name: 'Rohan',
    variants: [
      { variant: '50ml', qty: 400 },
      { variant: '100ml', qty: 600 },
    ],
    total_qty: 1000,
    updated_by: 'Admin',
    updated_by_user_id: null,
    updated_at: '2026-12-01T11:00:00Z',
    created_at: '2026-12-01T10:00:00Z',
    ...overrides,
  };
}

function makeUnifiedOrder(
  id: string,
  overrides: Partial<UnifiedProductionOrder> = {}
): UnifiedProductionOrder {
  return {
    id,
    order_no: `PO-2026-${id}`,
    client_id: 'c-1',
    product_name: 'Oud Imperial',
    variants: ['50ml', '100ml'],
    total_qty: 1000,
    order_date: '2026-12-01',
    due_date: '2026-12-25',
    status: 'planning',
    notes: null,
    completed_at: null,
    created_at: '2026-12-01T10:00:00Z',
    client: {
      id: 'c-1',
      name: 'Rohan',
      company_name: 'Maison Royale',
      email: null,
      phone: '9876543210',
      preferences: null,
      status: 'active',
      created_at: '2026-11-01T00:00:00Z',
    },
    material_allocations: make10CanonicalAllocs(),
    follow_up_steps: make9CanonicalSteps(),
    batch_details: [],
    ...overrides,
  };
}

describe('orderContextualSections', () => {
  describe('groupOrderIntoContextualSections', () => {
    it('maps all 9 steps and 10 canonical BOM rows into Order Gate + 6 sections with exact interleaved orderedSlots', () => {
      const grouped = groupOrderIntoContextualSections(
        make10CanonicalAllocs(),
        make9CanonicalSteps()
      );

      expect(grouped.orderConfirmationStep?.step_key).toBe('order_confirmed');
      expect(grouped.sections).toHaveLength(CONTEXTUAL_SECTIONS.length);

      const byId = Object.fromEntries(grouped.sections.map((s) => [s.id, s]));

      // Section 1: 1 (Bottles) -> 5 (Bottle Colour Approval) -> 2 (Coating) -> 7 (Bottle Design) -> 8 (Positive) -> 3 (Printing)
      expect(
        byId.bottles_finish.orderedSlots.map((sl) =>
          sl.kind === 'bom_group'
            ? `bom:${sl.componentKey}@${sl.displayIndexStart}`
            : sl.kind === 'follow_up_step'
            ? `step:${sl.step.step_key}`
            : sl.kind
        )
      ).toEqual([
        'bom:bottles@0',
        'step:bottle_colour_approval',
        'bom:coating@1',
        'step:bottle_design_status',
        'step:bottle_printing_positive',
        'bom:printing@2',
      ]);

      // Section 2: 2, 3, 4, 1 (Keyline & Design before Box BOM)
      expect(
        byId.box_keyline.orderedSlots.map((sl) =>
          sl.kind === 'bom_group'
            ? `bom:${sl.componentKey}@${sl.displayIndexStart}`
            : sl.kind === 'follow_up_step'
            ? `step:${sl.step.step_key}`
            : sl.kind
        )
      ).toEqual([
        'step:box_keyline_received',
        'step:box_keyline_sent_to_party',
        'step:box_design_received',
        'bom:box@0',
      ]);

      // Section 3: Atomizer & Cap BOM only (no Cap Status)
      expect(
        byId.cap_atomizer.orderedSlots.map((sl) =>
          sl.kind === 'bom_group' ? sl.allocations.map((a) => a.component_name) : sl.kind
        )
      ).toEqual([['Atomizer', 'Cap']]);
      expect(byId.cap_atomizer.steps).toEqual([]);

      // Section 4: Sticker Dimension -> Sticker Design -> Sticker BOM
      expect(
        byId.sticker_labels.orderedSlots.map((sl) =>
          sl.kind === 'bom_group'
            ? `bom:${sl.componentKey}@${sl.displayIndexStart}`
            : sl.kind === 'follow_up_step'
            ? `step:${sl.step.step_key}`
            : sl.kind
        )
      ).toEqual([
        'step:sticker_dimension_to_party',
        'step:sticker_design_received',
        'bom:sticker@0',
      ]);

      // Section 5: Inner Outer & Cellophane BOM only (no Card Design/Order Status)
      expect(
        byId.cards_packaging.orderedSlots.map((sl) =>
          sl.kind === 'bom_group' ? sl.allocations.map((a) => a.component_name) : sl.kind
        )
      ).toEqual([['Inner Outer', 'Cellophane']]);
      expect(byId.cards_packaging.steps).toEqual([]);

      // Section 6: Raw Material -> Batch Details
      expect(
        byId.raw_material_custom.orderedSlots.map((sl) =>
          sl.kind === 'bom_group'
            ? `bom:${sl.componentKey}@${sl.displayIndexStart}`
            : sl.kind
        )
      ).toEqual(['bom:raw_material@0', 'batch_details_slot']);

      const totalMappedAllocs = grouped.sections.reduce((sum, s) => sum + s.allocations.length, 0);
      const totalMappedSteps =
        (grouped.orderConfirmationStep ? 1 : 0) +
        grouped.sections.reduce((sum, s) => sum + s.steps.length, 0);
      expect(totalMappedAllocs).toBe(10);
      expect(totalMappedSteps).toBe(9);
    });

    it('keeps duplicated BOM rows contiguous with 0-based displayIndexStart', () => {
      const allocs = [
        ...make10CanonicalAllocs(),
        makeAlloc('dup-bottle', 'Bottles', 1, { created_at: '2026-12-01T10:05:00Z' }),
      ];
      const grouped = groupOrderIntoContextualSections(allocs, make9CanonicalSteps());
      const sec1 = grouped.sections.find((s) => s.id === 'bottles_finish')!;
      const bomSlots = sec1.orderedSlots.filter((sl) => sl.kind === 'bom_group');
      expect(bomSlots).toHaveLength(3);
      expect(bomSlots[0]).toMatchObject({ componentKey: 'bottles', displayIndexStart: 0 });
      expect(bomSlots[0].kind === 'bom_group' && bomSlots[0].allocations).toHaveLength(2);
      expect(bomSlots[1]).toMatchObject({ componentKey: 'coating', displayIndexStart: 2 });
      expect(bomSlots[2]).toMatchObject({ componentKey: 'printing', displayIndexStart: 3 });
    });

    it('excludes all 8 deprecated step keys from legacy 15-step data and remaps sort_order cleanly', () => {
      const grouped = groupOrderIntoContextualSections(
        make10CanonicalAllocs(),
        makeLegacy15CanonicalSteps()
      );
      const byId = Object.fromEntries(grouped.sections.map((s) => [s.id, s]));
      const allKeys = [
        grouped.orderConfirmationStep?.step_key,
        ...grouped.sections.flatMap((s) => s.steps.map((st) => st.step_key)),
      ];

      for (const removed of [
        'box_order_status',
        'bottle_order_status',
        'bottle_colour_order_status',
        'bottle_printing_status',
        'cap_status',
        'card_design_status',
        'card_order_status',
        'sticker_order_status',
      ]) {
        expect(allKeys).not.toContain(removed);
      }

      expect(byId.box_keyline.steps.map((s) => s.sort_order)).toEqual([2, 3, 4]);
      expect(byId.bottles_finish.steps.map((s) => s.sort_order)).toEqual([5, 6, 7]);
      expect(byId.cap_atomizer.steps).toEqual([]);
      expect(byId.cards_packaging.steps).toEqual([]);
      expect(byId.sticker_labels.steps).toEqual([]);
      expect(byId.raw_material_custom.steps).toEqual([]);
    });

    it('routes custom BOM rows (sort_order > 10, even if named Bottle Pouch) after Batch Details in Section 6', () => {
      const allocs = [
        ...make10CanonicalAllocs(),
        makeAlloc('custom-1', 'Velvet Bottle Pouch', 99),
      ];
      const steps: OrderFollowUpStep[] = [
        ...make9CanonicalSteps(),
        {
          id: 'step-16',
          order_id: 'ord-1',
          step_key: 'final_qc_signoff',
          label: 'Final QC Sign-Off',
          group_name: 'QC',
          sort_order: 16,
          party_type: 'internal',
          status: 'yes',
          custom_message: null,
          updated_by: null,
          updated_by_user_id: null,
          updated_at: '2026-12-01T10:00:00Z',
          created_at: '2026-12-01T10:00:00Z',
        },
      ];

      const grouped = groupOrderIntoContextualSections(allocs, steps);
      const section6 = grouped.sections.find((s) => s.id === 'raw_material_custom')!;
      expect(section6.orderedSlots.map((sl) => sl.kind)).toEqual([
        'bom_group',
        'batch_details_slot',
        'custom_allocations',
        'follow_up_step',
      ]);
      expect(section6.allocations.map((a) => a.component_name)).toEqual([
        'Raw Material',
        'Velvet Bottle Pouch',
      ]);
      expect(section6.steps.map((s) => s.step_key)).toEqual(['final_qc_signoff']);
    });
  });

  describe('computeUnifiedOrderKpis', () => {
    it('scopes KPIs strictly to active planning/in_progress orders and counts overdue vendor items', () => {
      const active1 = makeUnifiedOrder('1', {
        status: 'planning',
        follow_up_steps: make9CanonicalSteps({
          order_confirmed: 'yes',
          bottle_colour_approval: 'no',
          sticker_design_received: 'no',
        }),
        material_allocations: [
          makeAlloc('a1', 'Bottles', 1, { status: 'received' }),
          makeAlloc('a2', 'Box', 4, { status: 'pending', source: 'vendor', timeline: '2026-12-01' }),
          makeAlloc('a3', 'Cap', 6, { status: 'pending', source: 'stock', timeline: '2026-12-01' }),
        ],
      });
      const completed = makeUnifiedOrder('2', {
        status: 'completed',
        follow_up_steps: make9CanonicalSteps({ order_confirmed: 'yes', box_design_received: 'no' }),
        material_allocations: [
          makeAlloc('a4', 'Box', 4, { status: 'pending', source: 'vendor', timeline: '2026-11-01' }),
        ],
      });

      const kpis = computeUnifiedOrderKpis([active1, completed], '2026-12-04');
      expect(kpis).toEqual({
        activeOrders: 1,
        confirmedOrders: 1,
        blockedStepsCount: 2,
        pendingBomItems: 2,
        overdueVendorItems: 1,
      });
    });
  });

  describe('filterUnifiedOrders', () => {
    const active = makeUnifiedOrder('101', {
      status: 'in_progress',
      material_allocations: [
        makeAlloc('a1', 'Bottles', 1, { description: 'Frosted Amber 100ml' }),
      ],
      follow_up_steps: make9CanonicalSteps(
        { order_confirmed: 'yes', bottle_design_status: 'no' },
        { bottle_design_status: 'Foil alignment pending' }
      ),
      batch_details: [
        makeBatchDetail({
          fragrance_name: 'Damask Rose Absolute',
          party_name: 'Atelier Noor',
          variants: [{ variant: '30ml', qty: 500 }],
          total_qty: 500,
        }),
      ],
    });
    const archived = makeUnifiedOrder('102', {
      status: 'completed',
      product_name: 'Velvet Rose',
      client_id: 'c-2',
      follow_up_steps: make9CanonicalSteps(),
    });

    it('preserves archived/pinned orders when statusFilter is all and filters by status when narrowed', () => {
      const cancelled = makeUnifiedOrder('103', { status: 'cancelled' });
      expect(filterUnifiedOrders([active, archived, cancelled], { statusFilter: 'all' })).toHaveLength(3);
      expect(filterUnifiedOrders([active, archived, cancelled], { statusFilter: 'in_progress' }).map((o) => o.id)).toEqual(['101']);
      expect(filterUnifiedOrders([active, archived, cancelled], { statusFilter: 'completed' }).map((o) => o.id)).toEqual(['102']);
      expect(filterUnifiedOrders([active, archived, cancelled], { statusFilter: 'cancelled' }).map((o) => o.id)).toEqual(['103']);
      expect(filterUnifiedOrders([active, archived], { statusFilter: 'planning' })).toHaveLength(0);
    });

    it('filters by confirmed readiness and pending_bom filter accurately', () => {
      const unconfirmedActive = makeUnifiedOrder('104', {
        status: 'planning',
        material_allocations: [makeAlloc('a1', 'Bottles', 1, { status: 'received' })],
        follow_up_steps: make9CanonicalSteps({ order_confirmed: 'pending' }),
      });

      expect(
        filterUnifiedOrders([active, unconfirmedActive, archived], { readiness: 'confirmed' }).map(
          (o) => o.id
        )
      ).toEqual(['101']);

      expect(
        filterUnifiedOrders([active, unconfirmedActive, archived], {
          bomFilter: 'pending_bom',
        }).map((o) => o.id)
      ).toEqual(['101']);
    });

    it('searches across BOM specs, follow-up notes, product, client, and batch_details', () => {
      expect(filterUnifiedOrders([active, archived], { searchQuery: 'Frosted Amber' }).map((o) => o.id)).toEqual(['101']);
      expect(filterUnifiedOrders([active, archived], { searchQuery: 'Foil alignment' }).map((o) => o.id)).toEqual(['101']);
      expect(filterUnifiedOrders([active, archived], { searchQuery: 'Velvet Rose' }).map((o) => o.id)).toEqual(['102']);
      expect(filterUnifiedOrders([active, archived], { searchQuery: 'Damask Rose' }).map((o) => o.id)).toEqual(['101']);
      expect(filterUnifiedOrders([active, archived], { searchQuery: 'Atelier Noor' }).map((o) => o.id)).toEqual(['101']);
    });
  });

  describe('buildUnifiedOrdersCsvRows', () => {
    it('exports BOM, BATCH_DETAIL, and FOLLOW_UP rows with Excel formula-injection neutralization', () => {
      const ord = makeUnifiedOrder('1', {
        product_name: '=CMD()',
        material_allocations: [
          makeAlloc('a1', 'Bottles', 1, { description: '+100ml Amber' }),
        ],
        follow_up_steps: make9CanonicalSteps(
          { order_confirmed: 'yes' },
          { order_confirmed: '@PartyConfirmed' }
        ).slice(0, 1),
        batch_details: [
          makeBatchDetail({
            fragrance_name: '=OudMalicious',
            party_name: '@SubParty',
            variants: [{ variant: '+50ml', qty: 300 }],
            total_qty: 300,
          }),
        ],
      });

      const { headers, rows } = buildUnifiedOrdersCsvRows([ord]);
      expect(headers.length).toBeGreaterThan(10);
      expect(headers[7]).toBe('Order Date');
      expect(headers[8]).toBe('Due Date');
      expect(rows).toHaveLength(3);
      expect(rows[0][7]).toBe('2026-12-01');
      expect(rows[0][8]).toBe('2026-12-25');
      expect(rows[0][9]).toBe('BOM');
      expect(rows[0][4]).toBe("'=CMD()");
      expect(rows[0][16]).toBe("'+100ml Amber");
      expect(rows[1][9]).toBe('BATCH_DETAIL');
      expect(rows[1][11]).toBe("'=OudMalicious");
      expect(rows[1][12]).toBe("'@SubParty");
      expect(rows[1][16]).toBe("'+50ml: 300");
      expect(rows[2][9]).toBe('FOLLOW_UP');
      expect(rows[2][16]).toBe("'@PartyConfirmed");
    });

    it('emits ORDER placeholder only when allocations, steps, and batch_details are all empty', () => {
      const batchOnlyOrd = makeUnifiedOrder('2', {
        material_allocations: [],
        follow_up_steps: [],
        batch_details: [makeBatchDetail({ party_name: null })],
      });
      const { rows } = buildUnifiedOrdersCsvRows([batchOnlyOrd]);
      expect(rows).toHaveLength(1);
      expect(rows[0][9]).toBe('BATCH_DETAIL');
      expect(rows[0][12]).toBe('');
    });
  });

  describe('section labels & cross-order component slicing', () => {
    it('removes obsolete Cards and Raw Material labels from section titles', () => {
      const titles = CONTEXTUAL_SECTIONS.map((s) => s.title);
      expect(titles).toEqual([
        'Bottles & Bottle Finish',
        'Box & Keyline',
        'Cap & Atomizer',
        'Sticker & Labels',
        'Inner/Outer & Cellophane',
        'Batch Details & Custom',
      ]);
      for (const title of titles) {
        expect(title).not.toMatch(/cards/i);
        expect(title).not.toMatch(/raw material/i);
      }
    });

    it('computes category summaries and slices across orders for Sticker, Bottles, and Box', () => {
      const ordReadySticker = makeUnifiedOrder('1', {
        status: 'in_progress',
        material_allocations: [
          makeAlloc('s1', 'Sticker', 3, { status: 'received' }),
          makeAlloc('b1', 'Bottles', 1, { status: 'pending', description: 'Amber 50ml' }),
        ],
        follow_up_steps: make9CanonicalSteps({
          sticker_dimension_to_party: 'yes',
          sticker_design_received: 'yes',
          bottle_colour_approval: 'no',
        }),
      });
      const ordPendingSticker = makeUnifiedOrder('2', {
        status: 'planning',
        material_allocations: [
          makeAlloc('s2', 'Sticker', 3, { status: 'pending', description: 'Gold foil sticker' }),
        ],
        follow_up_steps: make9CanonicalSteps({
          sticker_dimension_to_party: 'yes',
          sticker_design_received: 'pending',
        }),
      });

      const summaries = computeComponentCategorySummaries([ordReadySticker, ordPendingSticker]);
      expect(summaries.sticker_labels.actionOrdersCount).toBe(1);
      expect(summaries.sticker_labels.doneOrdersCount).toBe(1);
      expect(summaries.bottles_finish.blockedOrdersCount).toBe(1);

      const allStickers = buildOrderComponentSlices(
        [ordReadySticker, ordPendingSticker],
        'sticker_labels'
      );
      expect(allStickers.map((sl) => sl.order.id)).toEqual(['1', '2']);

      const pendingStickers = buildOrderComponentSlices(
        [ordReadySticker, ordPendingSticker],
        'sticker_labels',
        { status: 'action_needed' }
      );
      expect(pendingStickers.map((sl) => sl.order.id)).toEqual(['2']);

      const searchGold = buildOrderComponentSlices(
        [ordReadySticker, ordPendingSticker],
        'sticker_labels',
        { searchQuery: 'Gold foil' }
      );
      expect(searchGold.map((sl) => sl.order.id)).toEqual(['2']);

      const blockedBottles = buildOrderComponentSlices(
        [ordReadySticker, ordPendingSticker],
        'bottles_finish',
        { status: 'blocked' }
      );
      expect(blockedBottles.map((sl) => sl.order.id)).toEqual(['1']);

      const completedOrder = makeUnifiedOrder('3', {
        status: 'completed',
        material_allocations: [makeAlloc('s3', 'Sticker', 3, { status: 'pending' })],
      });
      expect(
        buildOrderComponentSlices([ordReadySticker, completedOrder], 'sticker_labels').map(
          (sl) => sl.order.id
        )
      ).toEqual(['1']);
      expect(
        buildOrderComponentSlices([ordReadySticker, completedOrder], 'sticker_labels', {
          includeArchived: true,
        }).map((sl) => sl.order.id)
      ).toEqual(['1', '3']);
    });

    it('matches printing_details across search, component slices, and CSV export', () => {
      const ordWithPrinting = makeUnifiedOrder('p1', {
        material_allocations: [
          makeAlloc('print-1', 'Printing', 8, {
            qty: 900,
            printing_details: [
              {
                bottle_name: '100ml Fluted Clear',
                variants: [
                  { variant_name: '50ml', process: 'Gold Foil Stamping', qty: 400 },
                  { variant_name: '100ml', process: 'Silk Screen Black', qty: 500 },
                ],
              },
            ],
          }),
        ],
      });

      expect(filterUnifiedOrders([ordWithPrinting], { searchQuery: 'Fluted Clear' })).toHaveLength(1);
      expect(filterUnifiedOrders([ordWithPrinting], { searchQuery: 'Gold Foil Stamping' })).toHaveLength(1);
      expect(
        buildOrderComponentSlices([ordWithPrinting], 'bottles_finish', {
          searchQuery: 'Silk Screen Black',
        })
      ).toHaveLength(1);

      const { rows } = buildUnifiedOrdersCsvRows([ordWithPrinting]);
      const printingRow = rows.find((r) => r[11] === 'Printing');
      expect(printingRow?.[16]).toContain('100ml Fluted Clear');
      expect(printingRow?.[16]).toContain('Gold Foil Stamping: 400');
    });
  });

  describe('faceted counts & extractMatchedOrderContext', () => {
    it('computes single-axis faceted step, readiness, pending-BOM, and client counts', () => {
      const stages: FollowUpStage[] = make9CanonicalSteps().map((s) => ({
        id: `st-${s.sort_order}`,
        step_key: s.step_key,
        label: s.label,
        group_name: s.group_name,
        sort_order: s.sort_order,
        party_type: s.party_type,
        is_active: true,
        created_at: '2026-12-01T00:00:00Z',
      }));

      const ord1 = makeUnifiedOrder('1', {
        order_no: 'ORD-1',
        client_id: 'cli-1',
        status: 'in_progress',
        material_allocations: [makeAlloc('a1', 'Box', 4, { status: 'pending' })],
        follow_up_steps: make9CanonicalSteps({
          order_confirmed: 'yes',
          box_keyline_received: 'no',
          box_keyline_sent_to_party: 'pending',
        }),
      });

      // Duplicate box_keyline_received row (first is 'no', second is 'yes') must not double-count
      const ord1WithDup = {
        ...ord1,
        follow_up_steps: [
          ...ord1.follow_up_steps,
          {
            ...ord1.follow_up_steps[1],
            id: 'dup-step-2',
            status: 'yes' as const,
          },
        ],
      };

      const ord2 = makeUnifiedOrder('2', {
        order_no: 'ORD-2',
        client_id: 'cli-2',
        status: 'planning',
        material_allocations: [makeAlloc('a2', 'Box', 4, { status: 'received' })],
        follow_up_steps: make9CanonicalSteps({
          order_confirmed: 'yes',
          box_keyline_received: 'yes',
          box_keyline_sent_to_party: 'yes',
          box_design_received: 'yes',
          bottle_colour_approval: 'yes',
          bottle_design_status: 'yes',
          bottle_printing_positive: 'yes',
          sticker_dimension_to_party: 'yes',
          sticker_design_received: 'yes',
        }),
      });

      const ordArchived = makeUnifiedOrder('3', {
        order_no: 'ORD-3',
        client_id: 'cli-1',
        status: 'completed',
        material_allocations: [makeAlloc('a3', 'Box', 4, { status: 'pending' })],
        follow_up_steps: make9CanonicalSteps({
          order_confirmed: 'pending',
          box_keyline_received: 'pending',
        }),
      });

      const allOrders = [ord1WithDup, ord2, ordArchived];

      // Step bottleneck counts exclude stepKey so selecting box_keyline_received still shows other steps
      const stepCounts = computeStepBottleneckCounts(allOrders, stages, {
        statusFilter: 'all',
        activeOnly: false,
        clientId: 'all',
        readiness: 'all',
        bomFilter: 'pending_bom',
        searchQuery: '',
      });
      const boxKl = stepCounts.find((s) => s.stepKey === 'box_keyline_received');
      const boxSent = stepCounts.find((s) => s.stepKey === 'box_keyline_sent_to_party');
      expect(boxKl?.blockedCount).toBe(1);
      expect(boxKl?.pendingOrBlockedCount).toBe(1);
      expect(boxKl?.doneCount).toBe(0);
      expect(boxSent?.pendingOrBlockedCount).toBe(1);

      // Empty stages fallback derives metadata from orders cleanly
      const fallbackStepCounts = computeStepBottleneckCounts(allOrders, [], {
        statusFilter: 'all',
      });
      expect(fallbackStepCounts).toHaveLength(9);
      expect(computeStepBottleneckCounts([makeUnifiedOrder('empty', { follow_up_steps: [] })], [], {})).toEqual([]);

      // Readiness counts exclude readiness while honoring bomFilter
      const readinessWithBom = computeReadinessQuickCounts(allOrders, {
        bomFilter: 'pending_bom',
      });
      expect(readinessWithBom).toEqual({
        all: 1,
        confirmed: 1,
        unconfirmed: 0,
        blocked: 1,
        pending: 1,
        ready: 0,
      });

      // Pending BOM count excludes bomFilter and scopes strictly to active orders
      expect(computePendingBomOrderCount(allOrders, { readiness: 'all' })).toBe(1);
      expect(computePendingBomOrderCount(allOrders, { readiness: 'ready' })).toBe(0);

      // Client counts exclude clientId so selecting cli-1 still shows cli-2's count
      const clientCounts = computeClientOrderCounts(allOrders, {
        readiness: 'all',
        bomFilter: 'all',
      });
      expect(clientCounts.totalCount).toBe(3);
      expect(clientCounts.countsByClientId.get('cli-1')).toBe(2);
      expect(clientCounts.countsByClientId.get('cli-2')).toBe(1);
    });

    it('extracts deduplicated matched context, retained targets, and suggestedSectionId accurately', () => {
      const steps = make9CanonicalSteps(
        {
          order_confirmed: 'pending',
          box_keyline_received: 'yes',
          sticker_design_received: 'no',
        },
        {
          box_keyline_received: 'Approved gold keyline',
        }
      );
      const order = makeUnifiedOrder('ord-ctx', {
        status: 'in_progress',
        notes: 'Deliver before Friday rush',
        material_allocations: [
          makeAlloc('a-box', 'Box', 4, { status: 'received', description: 'Gold foil carton' }),
          makeAlloc('a-stk', 'Sticker', 3, { status: 'pending', description: 'Matte label' }),
        ],
        follow_up_steps: steps,
        batch_details: [makeBatchDetail({ fragrance_name: 'Amber Oud' })],
      });

      // 1. Order confirmation gate step -> suggestedSectionId must be null
      const gateMatch = extractMatchedOrderContext(order, { readiness: 'unconfirmed' });
      expect(gateMatch.matchedSteps.map((s) => s.step_key)).toEqual(['order_confirmed']);
      expect(gateMatch.hasOrderGateMatch).toBe(true);
      expect(gateMatch.suggestedSectionId).toBeNull();

      // 2. Single-section step match -> suggestedSectionId resolves to exact ContextualSectionId
      const stickerMatch = extractMatchedOrderContext(order, { readiness: 'blocked' });
      expect(stickerMatch.matchedSteps.map((s) => s.step_key)).toEqual(['sticker_design_received']);
      expect(stickerMatch.suggestedSectionId).toBe('sticker_labels');

      // 3. Retained target keeps resolved step & received allocation visible even when filter no longer matches
      const retainedMatch = extractMatchedOrderContext(
        order,
        { stepKey: 'box_keyline_received', bomFilter: 'pending_bom' },
        { stepIds: new Set(['step-2']), allocIds: new Set(['a-box']) }
      );
      expect(retainedMatch.matchedSteps.map((s) => s.id)).toEqual(['step-2']);
      expect(retainedMatch.matchedAllocations.map((a) => a.id)).toEqual(['a-stk', 'a-box']);
      expect(retainedMatch.matchedSectionIds).toEqual(['box_keyline', 'sticker_labels']);
      expect(retainedMatch.suggestedSectionId).toBeNull();

      // 4. Received BOM search + order notes match -> note snippet extracted and suggestedSectionId null
      const noteMatch = extractMatchedOrderContext(order, { searchQuery: 'Friday' });
      expect(noteMatch.matchedNoteSnippet).toContain('Friday');
      expect(noteMatch.suggestedSectionId).toBeNull();

      const receivedBomSearch = extractMatchedOrderContext(order, { searchQuery: 'Gold foil carton' });
      expect(receivedBomSearch.matchedAllocations.map((a) => a.id)).toEqual(['a-box']);
      expect(receivedBomSearch.suggestedSectionId).toBe('box_keyline');

      // 5. Batch detail search maps to raw_material_custom
      const batchMatch = extractMatchedOrderContext(order, { searchQuery: 'Amber Oud' });
      expect(batchMatch.matchedBatchDetails).toHaveLength(1);
      expect(batchMatch.suggestedSectionId).toBe('raw_material_custom');
    });

    it('excludes not_applicable allocations from sections, KPIs, pending_bom, search, By Component, and CSV export', () => {
      const order = makeUnifiedOrder('ord-na', {
        status: 'planning',
        material_allocations: [
          makeAlloc('a-bot', 'Bottles', 1, { status: 'received', description: 'Amber Bottle' }),
          makeAlloc('a-coat', 'Coating', 7, {
            status: 'not_applicable',
            description: 'Matte Gold Coating',
            timeline: '2020-01-01',
          }),
          makeAlloc('a-prt', 'Printing', 8, {
            status: 'not_applicable',
            description: 'Silk Screen Foil',
            timeline: '2020-01-01',
          }),
          makeAlloc('a-cap', 'Cap', 6, { status: 'not_applicable', description: 'Magnetic Cap' }),
          makeAlloc('a-atom', 'Atomizer', 5, { status: 'not_applicable', description: 'Crimp Pump' }),
        ],
        follow_up_steps: make9CanonicalSteps({
          order_confirmed: 'yes',
          bottle_colour_approval: 'yes',
          bottle_design_status: 'yes',
          bottle_printing_positive: 'yes',
        }),
      });

      const grouped = groupOrderIntoContextualSections(
        order.material_allocations,
        order.follow_up_steps
      );
      const sec1 = grouped.sections.find((s) => s.id === 'bottles_finish')!;
      expect(sec1.allocations.map((a) => a.component_name)).toEqual(['Bottles']);
      expect(sec1.bomTotalCount).toBe(1);
      expect(sec1.bomReceivedCount).toBe(1);
      expect(sec1.bomPendingCount).toBe(0);
      expect(sec1.hasActionNeeded).toBe(false);

      const sec3 = grouped.sections.find((s) => s.id === 'cap_atomizer')!;
      expect(sec3.allocations).toHaveLength(0);
      expect(sec3.bomTotalCount).toBe(0);

      // KPIs ignore not_applicable items (even with past timelines)
      const kpis = computeUnifiedOrderKpis([order], '2026-12-21');
      expect(kpis.pendingBomItems).toBe(0);
      expect(kpis.overdueVendorItems).toBe(0);

      // pending_bom & search filters ignore not_applicable items
      expect(filterUnifiedOrders([order], { bomFilter: 'pending_bom' })).toHaveLength(0);
      expect(filterUnifiedOrders([order], { searchQuery: 'Matte Gold Coating' })).toHaveLength(0);
      expect(filterUnifiedOrders([order], { searchQuery: 'Amber Bottle' })).toHaveLength(1);

      const matched = extractMatchedOrderContext(order, {
        bomFilter: 'pending_bom',
        searchQuery: 'Matte Gold Coating',
      });
      expect(matched.matchedAllocations).toHaveLength(0);
      expect(matched.hasMatch).toBe(false);

      // By Component summaries & slices omit sections whose only items are not_applicable
      const summaries = computeComponentCategorySummaries([order]);
      expect(summaries.cap_atomizer.actionOrdersCount).toBe(0);
      expect(summaries.cap_atomizer.doneOrdersCount).toBe(0);
      expect(buildOrderComponentSlices([order], 'cap_atomizer')).toHaveLength(0);

      // CSV export omits not_applicable rows
      const csv = buildUnifiedOrdersCsvRows([order]);
      const bomCsvRows = csv.rows.filter((r) => r[9] === 'BOM');
      expect(bomCsvRows).toHaveLength(1);
      expect(bomCsvRows[0][11]).toBe('Bottles');
    });

    it('derives N/A follow-up steps across sections, KPIs, filters, facets, matched context, and CSV export', () => {
      const order = makeUnifiedOrder('ord-na-steps', {
        material_allocations: [
          makeAlloc('a-bot', 'Bottles', 1, { status: 'received' }),
          makeAlloc('a-coat', 'Coating', 7, { status: 'not_applicable' }),
          makeAlloc('a-prt', 'Printing', 8, { status: 'not_applicable' }),
          makeAlloc('a-box', 'Box', 4, { status: 'not_applicable' }),
          makeAlloc('a-stk', 'Sticker', 3, { status: 'not_applicable' }),
        ],
        follow_up_steps: make9CanonicalSteps({
          order_confirmed: 'yes',
          box_keyline_received: 'no',
          box_keyline_sent_to_party: 'pending',
          box_design_received: 'yes',
          bottle_colour_approval: 'no',
          bottle_design_status: 'pending',
          bottle_printing_positive: 'no',
          sticker_dimension_to_party: 'pending',
          sticker_design_received: 'no',
        }),
      });

      const grouped = groupOrderIntoContextualSections(
        order.material_allocations,
        order.follow_up_steps
      );
      const sec1 = grouped.sections.find((s) => s.id === 'bottles_finish')!;
      expect(sec1.stepsTotalCount).toBe(0);
      expect(sec1.stepsNotApplicableCount).toBe(3);
      expect(sec1.stepsNoCount).toBe(0);
      expect(sec1.hasActionNeeded).toBe(false);

      const sec2 = grouped.sections.find((s) => s.id === 'box_keyline')!;
      expect(sec2.stepsTotalCount).toBe(0);
      expect(sec2.stepsNotApplicableCount).toBe(3);
      expect(sec2.hasActionNeeded).toBe(false);

      // KPIs & readiness filters treat order as fully ready (only order_confirmed is applicable and 'yes')
      const kpis = computeUnifiedOrderKpis([order], '2026-12-21');
      expect(kpis.blockedStepsCount).toBe(0);

      expect(filterUnifiedOrders([order], { readiness: 'blocked' })).toHaveLength(0);
      expect(filterUnifiedOrders([order], { readiness: 'pending' })).toHaveLength(0);
      expect(filterUnifiedOrders([order], { readiness: 'ready' })).toHaveLength(1);
      expect(filterUnifiedOrders([order], { stepKey: 'box_keyline_received' })).toHaveLength(0);

      const stages: FollowUpStage[] = make9CanonicalSteps().map((s) => ({
        id: `st-${s.sort_order}`,
        step_key: s.step_key,
        label: s.label,
        group_name: s.group_name,
        sort_order: s.sort_order,
        party_type: s.party_type,
        is_active: true,
        created_at: '2026-12-01T00:00:00Z',
      }));

      const bottlenecks = computeStepBottleneckCounts([order], stages, {});
      expect(bottlenecks.find((b) => b.stepKey === 'box_keyline_received')!.totalWithStepCount).toBe(0);
      expect(bottlenecks.find((b) => b.stepKey === 'order_confirmed')!.doneCount).toBe(1);

      const readiness = computeReadinessQuickCounts([order], {});
      expect(readiness.blocked).toBe(0);
      expect(readiness.pending).toBe(0);
      expect(readiness.ready).toBe(1);

      const facets = computeOrdersViewFacets([order], stages, { stepKey: 'box_keyline_received' });
      expect(facets.filteredOrders).toHaveLength(0);
      expect(facets.readinessQuickCounts.blocked).toBe(0);
      expect(
        facets.stepBottleneckCounts.find((b) => b.stepKey === 'sticker_design_received')!
          .totalWithStepCount
      ).toBe(0);

      const matched = extractMatchedOrderContext(order, {
        readiness: 'blocked',
        stepKey: 'box_keyline_received',
      });
      expect(matched.matchedSteps).toHaveLength(0);

      const matchedPending = extractMatchedOrderContext(order, {
        readiness: 'pending',
      });
      expect(matchedPending.matchedSteps).toHaveLength(0);

      // CSV emits 'not_applicable' for derived-N/A steps while keeping order_confirmed as 'yes'
      const csv = buildUnifiedOrdersCsvRows([order]);
      const stepRows = csv.rows.filter((r) => r[9] === 'FOLLOW_UP');
      expect(stepRows.find((r) => r[11] === 'Order Confirmed')![13]).toBe('yes');
      expect(stepRows.find((r) => r[11] === 'Box Keyline Received')![13]).toBe('not_applicable');
      expect(stepRows.find((r) => r[11] === 'Bottle Colour Approval')![13]).toBe('not_applicable');
      expect(stepRows.find((r) => r[11] === 'Sticker Design Received')![13]).toBe('not_applicable');
    });
  });
});
