import { describe, it, expect } from 'vitest';
import {
  commitVariantTokens,
  formatPrintingSummary,
  getDefaultDueDateFromOrderDate,
  getSpecPlaceholderForComponent,
  isAllocationApplicable,
  isAllocationDeletable,
  isPrintingComponent,
  mapFailedBatchOrderLines,
  matchesPrintingDetailsQuery,
  normalizePrintingDetails,
  sumPrintingDetailsQty,
  validateAndBuildBatchOrderPayloads,
  type BatchOrderLineDraft,
} from '../orderBomUtils';

function makeLine(overrides: Partial<BatchOrderLineDraft> = {}): BatchOrderLineDraft {
  return {
    tempId: 'line-1',
    product_name: 'Oud Royale',
    total_qty: 1000,
    variants: [],
    variantInput: '',
    order_date: '2026-12-09',
    due_date: '2026-12-20',
    notes: '',
    status: 'idle',
    ...overrides,
  };
}

describe('orderBomUtils batch validation & helpers', () => {
  it('computes default Target Due Date 45 days after Order Date', () => {
    expect(getDefaultDueDateFromOrderDate('2026-12-15')).toBe('2027-01-29');
    expect(getDefaultDueDateFromOrderDate(' 2025-01-15 ')).toBe('2025-03-01');
    expect(getDefaultDueDateFromOrderDate('')).toBe('');
    expect(getDefaultDueDateFromOrderDate('2026-02-30')).toBe('');
  });

  it('commits comma-separated variant tokens cleanly without duplicates', () => {
    expect(commitVariantTokens(['30ml'], '50ml, 100ml, 30ml, ')).toEqual([
      '30ml',
      '50ml',
      '100ml',
    ]);
    expect(commitVariantTokens(['50ml'], '   ')).toEqual(['50ml']);
  });

  it('validates client, product name, and finite positive integer qty while auto-committing variantInput', () => {
    const missingClient = validateAndBuildBatchOrderPayloads('', [makeLine()]);
    expect(missingClient.ok).toBe(false);

    const nanQty = validateAndBuildBatchOrderPayloads('c-1', [
      makeLine({ total_qty: Number.NaN }),
    ]);
    expect(nanQty.ok).toBe(false);

    const zeroQty = validateAndBuildBatchOrderPayloads('c-1', [makeLine({ total_qty: 0 })]);
    expect(zeroQty.ok).toBe(false);

    const valid = validateAndBuildBatchOrderPayloads('c-1', [
      makeLine({
        product_name: '  Saffron Gold  ',
        variants: ['30ml'],
        variantInput: '50ml, 100ml',
        notes: '  Matte cap  ',
      }),
    ]);
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.payloads[0]).toEqual({
        client_id: 'c-1',
        product_name: 'Saffron Gold',
        variants: ['30ml', '50ml', '100ml'],
        total_qty: 1000,
        order_date: '2026-12-09',
        due_date: '2026-12-20',
        notes: 'Matte cap',
      });
      expect(valid.normalizedItems[0].variantInput).toBe('');
    }
  });

  it('requires valid order_date and due_date and rejects due_date earlier than order_date', () => {
    const missingOrderDate = validateAndBuildBatchOrderPayloads('c-1', [
      makeLine({ order_date: '' }),
    ]);
    expect(missingOrderDate).toEqual({
      ok: false,
      error: 'Order Line #1: Order date is required',
    });

    const invalidOrderDate = validateAndBuildBatchOrderPayloads('c-1', [
      makeLine({ order_date: '2026-02-30' }),
    ]);
    expect(invalidOrderDate).toEqual({
      ok: false,
      error: 'Order Line #1: Order date must be a valid date',
    });

    const missingDueDate = validateAndBuildBatchOrderPayloads('c-1', [
      makeLine({ due_date: '' }),
    ]);
    expect(missingDueDate).toEqual({
      ok: false,
      error: 'Order Line #1: Target due date is required',
    });

    const earlierDueDate = validateAndBuildBatchOrderPayloads('c-1', [
      makeLine({ order_date: '2026-12-10', due_date: '2026-12-09' }),
    ]);
    expect(earlierDueDate).toEqual({
      ok: false,
      error: 'Order Line #1: Target due date cannot be earlier than order date',
    });

    const sameDay = validateAndBuildBatchOrderPayloads('c-1', [
      makeLine({ order_date: '2026-12-10', due_date: '2026-12-10' }),
    ]);
    expect(sameDay.ok).toBe(true);
    if (sameDay.ok) {
      expect(sameDay.payloads[0].order_date).toBe('2026-12-10');
      expect(sameDay.payloads[0].due_date).toBe('2026-12-10');
    }
  });

  it('maps partial creation failures strictly by original row index even with duplicate product names', () => {
    const items: BatchOrderLineDraft[] = [
      makeLine({ tempId: 'a', product_name: 'Oud Royale', total_qty: 500 }),
      makeLine({ tempId: 'b', product_name: 'Oud Royale', total_qty: 1000 }),
      makeLine({ tempId: 'c', product_name: 'Rose Musk', total_qty: 250 }),
    ];

    const remaining = mapFailedBatchOrderLines(items, [
      { index: 1, error: 'Duplicate SKU conflict on line 2' },
    ]);

    expect(remaining).toHaveLength(1);
    expect(remaining[0].tempId).toBe('b');
    expect(remaining[0].status).toBe('error');
    expect(remaining[0].error).toBe('Duplicate SKU conflict on line 2');
  });

  it('normalizes, sums, formats, and searches printing_details and resolves component placeholders', () => {
    expect(isPrintingComponent('Printing')).toBe(true);
    expect(isPrintingComponent('Coating')).toBe(false);
    expect(getSpecPlaceholderForComponent('Cap')).toMatch(/cap/i);
    expect(getSpecPlaceholderForComponent('Sticker')).toMatch(/label/i);

    const normalized = normalizePrintingDetails([
      {
        bottle_name: '  100ml Clear  ',
        variants: [
          { variant_name: ' 50ml ', process: ' Gold Foil ', qty: 300 },
          { variant_name: '', process: '', qty: 100 }, // still kept because bottle_name is present
          { variant_name: 'Bad', process: 'X', qty: 0 }, // dropped (qty < 1)
        ],
      },
      {
        bottle_name: '   ',
        variants: [{ variant_name: '  ', process: '  ', qty: 50 }], // dropped (all text empty)
      },
    ]);

    expect(normalized).toEqual([
      {
        bottle_name: '100ml Clear',
        variants: [
          { variant_name: '50ml', process: 'Gold Foil', qty: 300 },
          { variant_name: '', process: '', qty: 100 },
        ],
      },
    ]);
    expect(sumPrintingDetailsQty(normalized)).toBe(400);
    expect(formatPrintingSummary(normalized)).toBe('100ml Clear (50ml — Gold Foil: 300, 100)');
    expect(matchesPrintingDetailsQuery(normalized, 'gold foil')).toBe(true);
    expect(matchesPrintingDetailsQuery(normalized, 'silver')).toBe(false);
  });

  it('ignores not_applicable rows in isAllocationApplicable and isAllocationDeletable duplicate counting', () => {
    const base = {
      order_id: 'ord-1',
      source: 'vendor' as const,
      description: null,
      vendor_id: null,
      stock_item_id: null,
      timeline: null,
      received_at: null,
      remarks: null,
      created_at: '2026-12-01T00:00:00Z',
    };
    const bot1 = { ...base, id: 'b1', component_name: 'Bottles', sort_order: 1, status: 'pending' as const };
    const bot2 = { ...base, id: 'b2', component_name: 'Bottles', sort_order: 1, status: 'not_applicable' as const };
    const custom = { ...base, id: 'c1', component_name: 'Ribbon', sort_order: 99, status: 'pending' as const };

    expect(isAllocationApplicable(bot1)).toBe(true);
    expect(isAllocationApplicable(bot2)).toBe(false);

    // Since bot2 is not_applicable, bot1 is the only visible Bottles row and must remain protected
    expect(isAllocationDeletable(bot1, [bot1, bot2])).toBe(false);
    expect(isAllocationDeletable(bot2, [bot1, bot2])).toBe(false);
    expect(isAllocationDeletable(custom, [bot1, bot2, custom])).toBe(true);
  });
});
