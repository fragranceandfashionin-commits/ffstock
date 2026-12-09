import { describe, it, expect } from 'vitest';
import {
  commitVariantTokens,
  formatPrintingSummary,
  getSpecPlaceholderForComponent,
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
    due_date: '',
    notes: '',
    status: 'idle',
    ...overrides,
  };
}

describe('orderBomUtils batch validation & helpers', () => {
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
        due_date: null,
        notes: 'Matte cap',
      });
      expect(valid.normalizedItems[0].variantInput).toBe('');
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
});
