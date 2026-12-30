import { describe, it, expect } from 'vitest';
import {
  CANONICAL_FOLLOW_UP_PHASES,
  sortFollowUpSteps,
  groupStepsByPhase,
  computeOrderFollowUpStats,
  computeGlobalFollowUpKpis,
  filterFollowUpOrders,
  buildWhatsAppFollowUpMessage,
  sanitizeCsvCell,
  buildFollowUpCsvRows,
} from '../followUpUtils';
import type { OrderFollowUpStep, ProductionOrderWithFollowUp } from '@/lib/types/database';

function makeStep(
  sortOrder: number,
  overrides: Partial<OrderFollowUpStep> = {}
): OrderFollowUpStep {
  return {
    id: `step-${sortOrder}`,
    order_id: 'ord-1',
    step_key: `step_${sortOrder}`,
    label: `Step ${sortOrder}`,
    group_name: CANONICAL_FOLLOW_UP_PHASES[0],
    sort_order: sortOrder,
    party_type: 'client',
    status: 'pending',
    custom_message: null,
    updated_by: null,
    updated_by_user_id: null,
    updated_at: '2026-11-30T10:00:00Z',
    created_at: '2026-11-30T10:00:00Z',
    ...overrides,
  };
}

function makeFull9Steps(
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

  return defs.map(([sort_order, step_key, label, group_name, party_type]) =>
    makeStep(sort_order, {
      step_key,
      label,
      group_name,
      party_type,
      status: statusOverrides[step_key] ?? 'pending',
      custom_message: messageOverrides[step_key] ?? null,
    })
  );
}

function makeOrder(
  id: string,
  overrides: Partial<ProductionOrderWithFollowUp> = {}
): ProductionOrderWithFollowUp {
  return {
    id,
    order_no: `PO-2026-${id}`,
    client_id: 'c-1',
    product_name: 'Royal Amber EDP',
    variants: ['50ml', '100ml'],
    total_qty: 2000,
    order_date: '2026-11-30',
    due_date: '2026-12-20',
    status: 'planning',
    notes: null,
    completed_at: null,
    created_at: '2026-11-30T10:00:00Z',
    client: {
      id: 'c-1',
      name: 'Rohan Sharma',
      company_name: 'Luxe Parfums',
      email: null,
      phone: '9876543210',
      preferences: null,
      status: 'active',
      created_at: '2026-11-01T00:00:00Z',
    },
    follow_up_steps: makeFull9Steps(),
    ...overrides,
  };
}

describe('followUpUtils', () => {
  describe('sortFollowUpSteps', () => {
    it('sorts steps deterministically, excludes all 8 removed step keys, and remaps legacy sort_order values', () => {
      const steps = [
        makeStep(15, { step_key: 'sticker_order_status', label: 'Sticker Order Status' }),
        makeStep(14, { step_key: 'card_order_status', label: 'Card Order Status' }),
        makeStep(13, { step_key: 'card_design_status', label: 'Card Design Status' }),
        makeStep(12, { step_key: 'cap_status', label: 'Cap Status' }),
        makeStep(11, { step_key: 'bottle_printing_status', label: 'Bottle Printing Status' }),
        makeStep(10, { step_key: 'bottle_printing_positive', label: 'Bottle Printing (+Positive)' }),
        makeStep(9, { step_key: 'bottle_design_status', label: 'Bottle Design Status' }),
        makeStep(8, { step_key: 'bottle_colour_order_status', label: 'Bottle Colour Order Status' }),
        makeStep(7, { step_key: 'bottle_colour_approval', label: 'Bottle Colour Approval' }),
        makeStep(6, { step_key: 'bottle_order_status', label: 'Bottle Order Status' }),
        makeStep(5, { step_key: 'box_order_status', label: 'Box Order Status' }),
        makeStep(2, { step_key: 'box_keyline_received', label: 'Box Keyline Received' }),
        makeStep(1, { step_key: 'order_confirmed', label: 'Order Confirmed' }),
      ];
      const sorted = sortFollowUpSteps(steps);
      expect(sorted.map((s) => s.step_key)).toEqual([
        'order_confirmed',
        'box_keyline_received',
        'bottle_colour_approval',
        'bottle_design_status',
        'bottle_printing_positive',
      ]);
      expect(sorted.map((s) => s.sort_order)).toEqual([1, 2, 5, 6, 7]);
      expect(sortFollowUpSteps(undefined)).toEqual([]);
    });

    it('remaps 13-step schema sort_order values (7 -> 6, 8 -> 7) idempotently', () => {
      const steps13 = [
        makeStep(5, { step_key: 'bottle_colour_approval', label: 'Bottle Colour Approval' }),
        makeStep(7, { step_key: 'bottle_design_status', label: 'Bottle Design Status' }),
        makeStep(8, { step_key: 'bottle_printing_positive', label: 'Bottle Printing (+Positive)' }),
      ];
      const sorted = sortFollowUpSteps(steps13);
      expect(sorted.map((s) => [s.step_key, s.sort_order])).toEqual([
        ['bottle_colour_approval', 5],
        ['bottle_design_status', 6],
        ['bottle_printing_positive', 7],
      ]);
    });
  });

  describe('groupStepsByPhase', () => {
    it('groups 9 canonical steps into all 4 aligned canonical phases in sequence', () => {
      const grouped = groupStepsByPhase(makeFull9Steps().reverse());
      expect(grouped).toHaveLength(4);
      expect(grouped.map((g) => g.phase)).toEqual([...CANONICAL_FOLLOW_UP_PHASES]);
      expect(grouped.map((g) => g.phaseNumber)).toEqual([1, 2, 3, 4]);
      expect(grouped.map((g) => g.steps.length)).toEqual([1, 3, 3, 2]);
    });

    it('dynamically appends future unseen group_name phases without dropping steps', () => {
      const steps = [
        ...makeFull9Steps(),
        makeStep(10, { step_key: 'qc_release', label: 'QC Release', group_name: 'Dispatch & QC' }),
      ];
      const grouped = groupStepsByPhase(steps);
      expect(grouped).toHaveLength(5);
      expect(grouped[4].phase).toBe('Dispatch & QC');
      expect(grouped[4].phaseNumber).toBe(5);
      expect(grouped[4].steps).toHaveLength(1);
    });
  });

  describe('computeOrderFollowUpStats', () => {
    it('handles undefined and empty step arrays safely', () => {
      const emptyStats = computeOrderFollowUpStats([]);
      expect(emptyStats.totalSteps).toBe(0);
      expect(emptyStats.isFullyReady).toBe(false);
      expect(emptyStats.completionPct).toBe(0);
      expect(computeOrderFollowUpStats(undefined).totalSteps).toBe(0);
    });

    it('computes yes/no/pending counts, confirmation, blocked, and ready flags while ignoring removed steps', () => {
      const allYesSteps = makeFull9Steps(
        Object.fromEntries(makeFull9Steps().map((s) => [s.step_key, 'yes' as const]))
      );
      const readyStats = computeOrderFollowUpStats([
        ...allYesSteps,
        makeStep(5, { step_key: 'box_order_status', status: 'no' }),
        makeStep(6, { step_key: 'bottle_order_status', status: 'pending' }),
        makeStep(10, { step_key: 'cap_status', status: 'no' }),
        makeStep(13, { step_key: 'sticker_order_status', status: 'pending' }),
      ]);
      expect(readyStats.totalSteps).toBe(9);
      expect(readyStats.yesCount).toBe(9);
      expect(readyStats.isConfirmed).toBe(true);
      expect(readyStats.isBlocked).toBe(false);
      expect(readyStats.isFullyReady).toBe(true);
      expect(readyStats.completionPct).toBe(100);

      const partialSteps = makeFull9Steps({
        order_confirmed: 'yes',
        bottle_colour_approval: 'no',
      });
      const partialStats = computeOrderFollowUpStats(partialSteps);
      expect(partialStats.yesCount).toBe(1);
      expect(partialStats.noCount).toBe(1);
      expect(partialStats.pendingCount).toBe(7);
      expect(partialStats.isConfirmed).toBe(true);
      expect(partialStats.isBlocked).toBe(true);
      expect(partialStats.isFullyReady).toBe(false);
    });

    it('excludes derived N/A steps based on allocations and respects sort_order > 10', () => {
      const steps = makeFull9Steps({
        order_confirmed: 'yes',
        box_keyline_received: 'no',
        box_keyline_sent_to_party: 'pending',
        box_design_received: 'pending',
        bottle_colour_approval: 'yes',
        bottle_design_status: 'yes',
        bottle_printing_positive: 'yes',
        sticker_dimension_to_party: 'no',
        sticker_design_received: 'pending',
      });
      const stats = computeOrderFollowUpStats(steps, [
        { component_name: 'Box', status: 'not_applicable', sort_order: 4 },
        { component_name: 'Sticker', status: 'not_applicable', sort_order: 3 },
        { component_name: 'Box', status: 'pending', sort_order: 15 },
      ]);
      expect(stats.notApplicableCount).toBe(5);
      expect(stats.totalSteps).toBe(4);
      expect(stats.yesCount).toBe(4);
      expect(stats.noCount).toBe(0);
      expect(stats.pendingCount).toBe(0);
      expect(stats.completionPct).toBe(100);
      expect(stats.isBlocked).toBe(false);
      expect(stats.isFullyReady).toBe(true);
    });
  });

  describe('computeGlobalFollowUpKpis', () => {
    it('scopes KPI counts strictly to active (planning/in_progress) orders', () => {
      const allYesMap = Object.fromEntries(
        makeFull9Steps().map((s) => [s.step_key, 'yes' as const])
      );
      const activeReady = makeOrder('1', {
        status: 'in_progress',
        follow_up_steps: makeFull9Steps(allYesMap),
      });
      const activeBlocked = makeOrder('2', {
        status: 'planning',
        follow_up_steps: makeFull9Steps({ order_confirmed: 'yes', sticker_design_received: 'no' }),
      });
      const completedOrder = makeOrder('3', {
        status: 'completed',
        follow_up_steps: makeFull9Steps(allYesMap),
      });
      const cancelledOrder = makeOrder('4', {
        status: 'cancelled',
        follow_up_steps: makeFull9Steps({ bottle_colour_approval: 'no' }),
      });

      const kpis = computeGlobalFollowUpKpis([
        activeReady,
        activeBlocked,
        completedOrder,
        cancelledOrder,
      ]);

      expect(kpis).toEqual({
        activeOrders: 2,
        confirmedOrders: 2,
        blockedOrders: 1,
        readyOrders: 1,
      });
      expect(computeGlobalFollowUpKpis([])).toEqual({
        activeOrders: 0,
        confirmedOrders: 0,
        blockedOrders: 0,
        readyOrders: 0,
      });
    });
  });

  describe('filterFollowUpOrders', () => {
    const allYesMap = Object.fromEntries(
      makeFull9Steps().map((s) => [s.step_key, 'yes' as const])
    );
    const orders = [
      makeOrder('101', {
        client_id: 'c-1',
        follow_up_steps: makeFull9Steps(
          { order_confirmed: 'yes', bottle_colour_approval: 'no' },
          { bottle_colour_approval: 'Shade too dark, resending sample' }
        ),
      }),
      makeOrder('102', {
        client_id: 'c-2',
        product_name: 'Velvet Musk',
        client: {
          id: 'c-2',
          name: 'Meera',
          company_name: 'ScentHouse',
          email: null,
          phone: null,
          preferences: null,
          status: 'active',
          created_at: '2026-11-01T00:00:00Z',
        },
        follow_up_steps: makeFull9Steps(allYesMap),
      }),
    ];

    it('matches search query across order_no, product, client, company, and custom_message', () => {
      expect(filterFollowUpOrders(orders, { searchQuery: 'Shade too dark' })).toHaveLength(1);
      expect(filterFollowUpOrders(orders, { searchQuery: 'ScentHouse' })).toHaveLength(1);
      expect(filterFollowUpOrders(orders, { searchQuery: 'PO-2026-102' })).toHaveLength(1);
    });

    it('filters by clientId, readiness bucket, and specific stalled stepKey', () => {
      expect(filterFollowUpOrders(orders, { clientId: 'c-2' })).toHaveLength(1);
      expect(filterFollowUpOrders(orders, { readiness: 'confirmed' }).map((o) => o.id)).toEqual(['101', '102']);
      expect(filterFollowUpOrders(orders, { readiness: 'blocked' }).map((o) => o.id)).toEqual(['101']);
      expect(filterFollowUpOrders(orders, { readiness: 'ready' }).map((o) => o.id)).toEqual(['102']);
      expect(filterFollowUpOrders(orders, { readiness: 'pending' }).map((o) => o.id)).toEqual(['101']);
      expect(
        filterFollowUpOrders(orders, { stepKey: 'bottle_colour_approval' }).map((o) => o.id)
      ).toEqual(['101']);
    });
  });

  describe('buildWhatsAppFollowUpMessage', () => {
    it('formats blocked and pending items cleanly with zero null/undefined leaks', () => {
      const order = makeOrder('101', {
        follow_up_steps: makeFull9Steps(
          { order_confirmed: 'yes', bottle_colour_approval: 'no' },
          { bottle_colour_approval: 'Need matte amber sample' }
        ),
      });
      const msg = buildWhatsAppFollowUpMessage(order);
      expect(msg).toContain('PO-2026-101');
      expect(msg).toContain('Blocked / Action Needed (No)');
      expect(msg).toContain('5. Bottle Colour Approval — Need matte amber sample');
      expect(msg).toContain('Pending Confirmation / Updates');
      expect(msg).not.toContain('null');
      expect(msg).not.toContain('undefined');
    });

    it('includes ready fallback message when all steps are yes', () => {
      const allYesMap = Object.fromEntries(
        makeFull9Steps().map((s) => [s.step_key, 'yes' as const])
      );
      const order = makeOrder('102', {
        client: null,
        follow_up_steps: makeFull9Steps(allYesMap),
      });
      const msg = buildWhatsAppFollowUpMessage(order);
      expect(msg).toContain('All 9 follow-up milestones are marked Yes');
      expect(msg).toContain('Party: Partner');
    });

    it('excludes derived N/A steps from WhatsApp blocked/pending lists and all-ready count', () => {
      const order = {
        ...makeOrder('103', {
          follow_up_steps: makeFull9Steps({
            order_confirmed: 'yes',
            box_keyline_received: 'no',
            box_keyline_sent_to_party: 'pending',
            box_design_received: 'pending',
            bottle_colour_approval: 'yes',
            bottle_design_status: 'yes',
            bottle_printing_positive: 'yes',
            sticker_dimension_to_party: 'yes',
            sticker_design_received: 'yes',
          }),
        }),
        material_allocations: [
          { component_name: 'Box', status: 'not_applicable' as const, sort_order: 4 },
        ],
      };
      const msg = buildWhatsAppFollowUpMessage(order);
      expect(msg).toContain('Progress: 6/6 steps completed');
      expect(msg).toContain('All 6 follow-up milestones are marked Yes and ready.');
      expect(msg).not.toContain('Box Keyline Received');
      expect(msg).not.toContain('Blocked / Action Needed');
      expect(msg).not.toContain('Pending Confirmation');
    });
  });

  describe('sanitizeCsvCell & buildFollowUpCsvRows', () => {
    it('neutralizes formula prefixes including leading whitespace, tabs, and carriage returns', () => {
      expect(sanitizeCsvCell('+Positive sent')).toBe("'+Positive sent");
      expect(sanitizeCsvCell('  =SUM(A1:A2)')).toBe("'  =SUM(A1:A2)");
      expect(sanitizeCsvCell('\t@cmd')).toBe("'\t@cmd");
      expect(sanitizeCsvCell('\r-100')).toBe("'\r-100");
      expect(sanitizeCsvCell('Normal note')).toBe('Normal note');
    });

    it('exports all 9 canonical steps and neutralizes formula payloads across every text column', () => {
      const order = makeOrder('101', {
        product_name: '=MALICIOUS()',
        variants: ['+50ml'],
        client: {
          id: 'c-1',
          name: '@EvilClient',
          company_name: '-NegativeCorp',
          email: null,
          phone: null,
          preferences: null,
          status: 'active',
          created_at: '2026-11-01T00:00:00Z',
        },
        follow_up_steps: makeFull9Steps(
          { bottle_printing_positive: 'yes' },
          { bottle_printing_positive: '+Positive approved by printer' }
        ).map((s) =>
          s.step_key === 'bottle_printing_positive'
            ? { ...s, updated_by: '  =AdminSpoof', updated_at: '2026-11-30T12:00:00Z' }
            : s
        ),
      });

      const { headers, rows } = buildFollowUpCsvRows([order]);
      expect(headers).toHaveLength(17);
      expect(headers[7]).toBe('Order Date');
      expect(headers[8]).toBe('Due Date');
      expect(rows).toHaveLength(9);

      const positiveRow = rows[6];
      expect(positiveRow[2]).toBe("'@EvilClient");
      expect(positiveRow[3]).toBe("'-NegativeCorp");
      expect(positiveRow[4]).toBe("'=MALICIOUS()");
      expect(positiveRow[5]).toBe("'+50ml");
      expect(positiveRow[7]).toBe('2026-11-30');
      expect(positiveRow[8]).toBe('2026-12-20');
      expect(positiveRow[14]).toBe("'+Positive approved by printer");
      expect(positiveRow[15]).toBe("'  =AdminSpoof");
      // Untouched step has empty updated_at
      expect(rows[0][16]).toBe('');
    });
  });
});
