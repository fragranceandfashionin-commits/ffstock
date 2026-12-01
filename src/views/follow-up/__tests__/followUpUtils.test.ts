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

function makeFull15Steps(
  statusOverrides: Partial<Record<string, OrderFollowUpStep['status']>> = {},
  messageOverrides: Partial<Record<string, string | null>> = {}
): OrderFollowUpStep[] {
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
    follow_up_steps: makeFull15Steps(),
    ...overrides,
  };
}

describe('followUpUtils', () => {
  describe('sortFollowUpSteps', () => {
    it('sorts steps 1..15 deterministically regardless of input order', () => {
      const steps = [makeStep(15), makeStep(2), makeStep(7), makeStep(1)];
      const sorted = sortFollowUpSteps(steps);
      expect(sorted.map((s) => s.sort_order)).toEqual([1, 2, 7, 15]);
      expect(sortFollowUpSteps(undefined)).toEqual([]);
    });
  });

  describe('groupStepsByPhase', () => {
    it('groups 15 steps into all 4 canonical phases in sequence', () => {
      const grouped = groupStepsByPhase(makeFull15Steps().reverse());
      expect(grouped).toHaveLength(4);
      expect(grouped.map((g) => g.phase)).toEqual([...CANONICAL_FOLLOW_UP_PHASES]);
      expect(grouped.map((g) => g.phaseNumber)).toEqual([1, 2, 3, 4]);
      expect(grouped.map((g) => g.steps.length)).toEqual([3, 3, 5, 4]);
    });

    it('dynamically appends future unseen group_name phases without dropping steps', () => {
      const steps = [
        ...makeFull15Steps(),
        makeStep(16, { step_key: 'qc_release', label: 'QC Release', group_name: 'Dispatch & QC' }),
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

    it('computes yes/no/pending counts, confirmation, blocked, and ready flags', () => {
      const allYesSteps = makeFull15Steps(
        Object.fromEntries(makeFull15Steps().map((s) => [s.step_key, 'yes' as const]))
      );
      const readyStats = computeOrderFollowUpStats(allYesSteps);
      expect(readyStats.yesCount).toBe(15);
      expect(readyStats.isConfirmed).toBe(true);
      expect(readyStats.isBlocked).toBe(false);
      expect(readyStats.isFullyReady).toBe(true);
      expect(readyStats.completionPct).toBe(100);

      const partialSteps = makeFull15Steps({
        order_confirmed: 'yes',
        bottle_colour_approval: 'no',
      });
      const partialStats = computeOrderFollowUpStats(partialSteps);
      expect(partialStats.yesCount).toBe(1);
      expect(partialStats.noCount).toBe(1);
      expect(partialStats.pendingCount).toBe(13);
      expect(partialStats.isConfirmed).toBe(true);
      expect(partialStats.isBlocked).toBe(true);
      expect(partialStats.isFullyReady).toBe(false);
    });
  });

  describe('computeGlobalFollowUpKpis', () => {
    it('scopes KPI counts strictly to active (planning/in_progress) orders', () => {
      const allYesMap = Object.fromEntries(
        makeFull15Steps().map((s) => [s.step_key, 'yes' as const])
      );
      const activeReady = makeOrder('1', {
        status: 'in_progress',
        follow_up_steps: makeFull15Steps(allYesMap),
      });
      const activeBlocked = makeOrder('2', {
        status: 'planning',
        follow_up_steps: makeFull15Steps({ order_confirmed: 'yes', cap_status: 'no' }),
      });
      const completedOrder = makeOrder('3', {
        status: 'completed',
        follow_up_steps: makeFull15Steps(allYesMap),
      });
      const cancelledOrder = makeOrder('4', {
        status: 'cancelled',
        follow_up_steps: makeFull15Steps({ bottle_order_status: 'no' }),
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
      makeFull15Steps().map((s) => [s.step_key, 'yes' as const])
    );
    const orders = [
      makeOrder('101', {
        client_id: 'c-1',
        follow_up_steps: makeFull15Steps(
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
        follow_up_steps: makeFull15Steps(allYesMap),
      }),
    ];

    it('matches search query across order_no, product, client, company, and custom_message', () => {
      expect(filterFollowUpOrders(orders, { searchQuery: 'Shade too dark' })).toHaveLength(1);
      expect(filterFollowUpOrders(orders, { searchQuery: 'ScentHouse' })).toHaveLength(1);
      expect(filterFollowUpOrders(orders, { searchQuery: 'PO-2026-102' })).toHaveLength(1);
    });

    it('filters by clientId, readiness bucket, and specific stalled stepKey', () => {
      expect(filterFollowUpOrders(orders, { clientId: 'c-2' })).toHaveLength(1);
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
        follow_up_steps: makeFull15Steps(
          { order_confirmed: 'yes', bottle_colour_approval: 'no' },
          { bottle_colour_approval: 'Need matte amber sample' }
        ),
      });
      const msg = buildWhatsAppFollowUpMessage(order);
      expect(msg).toContain('PO-2026-101');
      expect(msg).toContain('Blocked / Action Needed (No)');
      expect(msg).toContain('7. Bottle Colour Approval — Need matte amber sample');
      expect(msg).toContain('Pending Confirmation / Updates');
      expect(msg).not.toContain('null');
      expect(msg).not.toContain('undefined');
    });

    it('includes ready fallback message when all steps are yes', () => {
      const allYesMap = Object.fromEntries(
        makeFull15Steps().map((s) => [s.step_key, 'yes' as const])
      );
      const order = makeOrder('102', {
        client: null,
        follow_up_steps: makeFull15Steps(allYesMap),
      });
      const msg = buildWhatsAppFollowUpMessage(order);
      expect(msg).toContain('All 15 follow-up milestones are marked Yes');
      expect(msg).toContain('Party: Partner');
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

    it('exports all 15 steps and neutralizes formula payloads across every text column', () => {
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
        follow_up_steps: makeFull15Steps(
          { bottle_printing_positive: 'yes' },
          { bottle_printing_positive: '+Positive approved by printer' }
        ).map((s) =>
          s.step_key === 'bottle_printing_positive'
            ? { ...s, updated_by: '  =AdminSpoof', updated_at: '2026-11-30T12:00:00Z' }
            : s
        ),
      });

      const { headers, rows } = buildFollowUpCsvRows([order]);
      expect(headers).toHaveLength(16);
      expect(rows).toHaveLength(15);

      const positiveRow = rows[9];
      expect(positiveRow[2]).toBe("'@EvilClient");
      expect(positiveRow[3]).toBe("'-NegativeCorp");
      expect(positiveRow[4]).toBe("'=MALICIOUS()");
      expect(positiveRow[5]).toBe("'+50ml");
      expect(positiveRow[13]).toBe("'+Positive approved by printer");
      expect(positiveRow[14]).toBe("'  =AdminSpoof");
      // Untouched step has empty updated_at
      expect(rows[0][15]).toBe('');
    });
  });
});
