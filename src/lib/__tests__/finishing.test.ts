import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import {
  FINISHING_ID_CHUNK_SIZE,
  fetchFinishingLotStatuses,
  fetchFinishingReceiptsForOrders,
  summarizeCoatingAllocation,
} from '../queries/finishing';
import type { FinishingLotStatus, FinishingReceipt } from '../types/database';
import { invalidateCache } from '../cache';
import { supabase } from '../supabase';

vi.mock('../supabase', () => ({
  supabase: {
    from: vi.fn(),
  },
}));

type RecordedCall = {
  table: string;
  range: [number, number];
  orders: Array<[string, boolean]>;
  eqs: Array<[string, unknown]>;
  ins: Array<[string, unknown[]]>;
};

type QueryResult<T = unknown> = { data: T | null; error: { code?: string; message?: string } | null };

function makeLotRow(overrides: Partial<FinishingLotStatus> = {}): FinishingLotStatus {
  return {
    order_id: 'ord-1',
    allocation_id: 'alloc-1',
    batch_id: 'batch-1',
    stage_id: 'stage-1',
    process_type: 'coating',
    qty_sent: 100,
    qty_received_stored_gross: 20,
    qty_stored_forwarded: 0,
    qty_received_stored: 20,
    qty_received_forwarded: 10,
    qty_scrapped: 5,
    qty_at_vendor: 65,
    vendor_id: null,
    vendor_name: null,
    color: null,
    stored_locations: [],
    order_no: 'ORD-1',
    product_name: 'Bottle A',
    client_name: null,
    batch_no: 'B-1',
    item_name: null,
    last_event_on: '2026-12-20',
    last_event_at: '2026-12-20T10:00:00Z',
    ...overrides,
  };
}

function makeReceiptRow(overrides: Partial<FinishingReceipt> = {}): FinishingReceipt {
  return {
    id: 'rec-1',
    order_id: 'ord-1',
    allocation_id: 'alloc-1',
    batch_id: 'batch-1',
    stage_id: 'stage-1',
    process_type: 'coating',
    event_type: 'sent',
    qty: 50,
    color: null,
    vendor_id: null,
    vendor_name: null,
    location: null,
    stage_movement_id: null,
    reversal_of_id: null,
    remarks: null,
    recorded_by: null,
    recorded_on: '2026-12-20',
    created_at: '2026-12-20T10:00:00Z',
    ...overrides,
  };
}

const mockFrom = supabase.from as unknown as Mock<(table: string) => unknown>;

function setupMock(handler: (call: RecordedCall) => QueryResult<unknown[]>) {
  const calls: RecordedCall[] = [];
  mockFrom.mockImplementation((table: string) => {
    const rec: RecordedCall = { table, range: [0, 999], orders: [], eqs: [], ins: [] };
    const chain = {
      select: vi.fn(() => chain),
      range: vi.fn((from: number, to: number) => {
        rec.range = [from, to];
        return chain;
      }),
      order: vi.fn((column: string, opts?: { ascending?: boolean }) => {
        rec.orders.push([column, opts?.ascending ?? true]);
        return chain;
      }),
      eq: vi.fn((column: string, value: unknown) => {
        rec.eqs.push([column, value]);
        return chain;
      }),
      in: vi.fn((column: string, values: unknown[]) => {
        rec.ins.push([column, values]);
        return chain;
      }),
      not: vi.fn(() => chain),
      then: <TResult>(
        resolve: (value: QueryResult<unknown[]>) => TResult | PromiseLike<TResult>
      ) => {
        calls.push({
          ...rec,
          orders: [...rec.orders],
          eqs: [...rec.eqs],
          ins: rec.ins.map(([c, v]) => [c, [...v]]),
        });
        return Promise.resolve(handler(rec)).then(resolve);
      },
    };
    return chain;
  });
  return calls;
}

describe('queries/finishing chunking, pagination, and error handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateCache('finishing_lots');
  });

  it('deduplicates and chunks orderIds > 40, deduplicates merged rows, and re-sorts globally', async () => {
    const orderIds = Array.from({ length: 85 }, (_, i) => `ord-${String(i).padStart(3, '0')}`);
    // Add duplicate IDs to verify dedup before chunking
    const withDupes = [...orderIds, 'ord-001', 'ord-042'];

    const calls = setupMock((call) => {
      const ids = (call.ins[0]?.[1] ?? []) as string[];
      if (ids.includes('ord-000')) {
        return {
          data: [
            makeLotRow({ order_id: 'ord-000', allocation_id: 'a-old', last_event_at: '2026-12-01T00:00:00Z' }),
            makeLotRow({ order_id: 'ord-001', allocation_id: 'a-dup', last_event_at: '2026-12-15T00:00:00Z' }),
          ],
          error: null,
        };
      }
      if (ids.includes('ord-040')) {
        return {
          data: [
            // Duplicate composite key from another chunk should collapse
            makeLotRow({ order_id: 'ord-001', allocation_id: 'a-dup', last_event_at: '2026-12-15T00:00:00Z' }),
            makeLotRow({ order_id: 'ord-040', allocation_id: 'a-mid', last_event_at: '2026-12-10T00:00:00Z' }),
          ],
          error: null,
        };
      }
      return {
        data: [
          makeLotRow({ order_id: 'ord-080', allocation_id: 'a-new', last_event_at: '2026-12-25T00:00:00Z' }),
        ],
        error: null,
      };
    });

    const result = await fetchFinishingLotStatuses({ orderIds: withDupes });

    expect(calls).toHaveLength(3);
    for (const c of calls) {
      expect(c.ins[0][0]).toBe('order_id');
      expect(c.ins[0][1].length).toBeLessThanOrEqual(FINISHING_ID_CHUNK_SIZE);
      expect(c.orders).toEqual([
        ['last_event_at', false],
        ['order_id', true],
        ['allocation_id', true],
        ['batch_id', true],
        ['stage_id', true],
        ['process_type', true],
      ]);
    }
    expect(result.map((r) => r.allocation_id)).toEqual(['a-new', 'a-dup', 'a-mid', 'a-old']);
  });

  it('chunks batchIds-only calls > 40 and handles combined orderIds + large batchIds filter in memory', async () => {
    const batchIds = Array.from({ length: 45 }, (_, i) => `b-${i}`);

    const batchOnlyCalls = setupMock(() => ({ data: [], error: null }));
    await fetchFinishingLotStatuses({ batchIds });
    expect(batchOnlyCalls).toHaveLength(2);
    expect(batchOnlyCalls[0].ins[0][0]).toBe('batch_id');
    expect(batchOnlyCalls[0].ins[0][1]).toHaveLength(40);
    expect(batchOnlyCalls[1].ins[0][1]).toHaveLength(5);

    const combinedCalls = setupMock(() => ({
      data: [
        makeLotRow({ order_id: 'ord-1', batch_id: 'b-2', allocation_id: 'keep' }),
        makeLotRow({ order_id: 'ord-1', batch_id: 'b-not-in-set', allocation_id: 'drop' }),
      ],
      error: null,
    }));
    const combined = await fetchFinishingLotStatuses({ orderIds: ['ord-1'], batchIds });
    // Only primary order_id .in() passed because secondary batchIds > 40
    expect(combinedCalls).toHaveLength(1);
    expect(combinedCalls[0].ins).toHaveLength(1);
    expect(combinedCalls[0].ins[0][0]).toBe('order_id');
    expect(combined.map((r) => r.allocation_id)).toEqual(['keep']);
  });

  it('paginates beyond 1,000 rows with deterministic tie-breaker ordering on global fetch', async () => {
    const calls = setupMock((call) => {
      if (call.range[0] === 0) {
        return {
          data: Array.from({ length: 1000 }, (_, i) =>
            makeLotRow({ order_id: `ord-${i}`, allocation_id: `alloc-${i}` })
          ),
          error: null,
        };
      }
      return {
        data: Array.from({ length: 15 }, (_, i) =>
          makeLotRow({ order_id: `ord-${1000 + i}`, allocation_id: `alloc-${1000 + i}` })
        ),
        error: null,
      };
    });

    const rows = await fetchFinishingLotStatuses();
    expect(rows).toHaveLength(1015);
    expect(calls.map((c) => c.range)).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });

  it('chunks, deduplicates, and globally re-sorts fetchFinishingReceiptsForOrders', async () => {
    const orderIds = Array.from({ length: 42 }, (_, i) => `ord-${i}`);
    const calls = setupMock((call) => {
      const ids = (call.ins[0]?.[1] ?? []) as string[];
      if (ids.includes('ord-0')) {
        return {
          data: [
            makeReceiptRow({ id: 'r-old', order_id: 'ord-0', recorded_on: '2026-12-01', created_at: '2026-12-01T00:00:00Z' }),
            makeReceiptRow({ id: 'r-mid', order_id: 'ord-1', recorded_on: '2026-12-10', created_at: '2026-12-10T00:00:00Z' }),
          ],
          error: null,
        };
      }
      return {
        data: [
          makeReceiptRow({ id: 'r-mid', order_id: 'ord-1', recorded_on: '2026-12-10', created_at: '2026-12-10T00:00:00Z' }),
          makeReceiptRow({ id: 'r-new', order_id: 'ord-41', recorded_on: '2026-12-25', created_at: '2026-12-25T00:00:00Z' }),
        ],
        error: null,
      };
    });

    const receipts = await fetchFinishingReceiptsForOrders(orderIds);
    expect(calls).toHaveLength(2);
    expect(calls[0].orders).toEqual([
      ['recorded_on', false],
      ['created_at', false],
      ['id', false],
    ]);
    expect(receipts.map((r) => r.id)).toEqual(['r-new', 'r-mid', 'r-old']);
  });

  it('returns [] on missing finishing object errors and throws on other errors', async () => {
    setupMock(() => ({
      data: null,
      error: { code: 'PGRST205', message: 'relation not found' },
    }));
    await expect(fetchFinishingLotStatuses({ orderIds: ['ord-1'] })).resolves.toEqual([]);
    await expect(fetchFinishingReceiptsForOrders(['ord-1'])).resolves.toEqual([]);

    setupMock(() => ({
      data: null,
      error: { code: '42P01', message: 'undefined table' },
    }));
    await expect(fetchFinishingLotStatuses({ orderIds: ['ord-1'] })).resolves.toEqual([]);

    setupMock(() => ({
      data: null,
      error: { code: '57014', message: 'canceling statement due to statement timeout' },
    }));
    await expect(fetchFinishingLotStatuses({ orderIds: ['ord-1'] })).rejects.toMatchObject({
      code: '57014',
    });
    await expect(fetchFinishingReceiptsForOrders(['ord-1'])).rejects.toMatchObject({
      code: '57014',
    });

    // Must NOT swallow permission denied, column drift, or timeout errors that mention the relation name
    setupMock(() => ({
      data: null,
      error: { code: '42501', message: 'permission denied for table finishing_receipts' },
    }));
    await expect(fetchFinishingReceiptsForOrders(['ord-1'])).rejects.toMatchObject({
      code: '42501',
    });
    await expect(fetchFinishingLotStatuses({ orderIds: ['ord-1'] })).rejects.toMatchObject({
      code: '42501',
    });

    setupMock(() => ({
      data: null,
      error: { code: '42703', message: 'column v_finishing_lot_status.color does not exist' },
    }));
    await expect(fetchFinishingLotStatuses({ orderIds: ['ord-1'] })).rejects.toMatchObject({
      code: '42703',
    });
  });

  it('excludes non-coating lots from summarizeCoatingAllocation including qty_stored_forwarded', () => {
    const summary = summarizeCoatingAllocation([
      makeLotRow({
        process_type: 'coating',
        qty_sent: 100,
        qty_received_stored: 30,
        qty_stored_forwarded: 20,
        qty_received_forwarded: 10,
        qty_scrapped: 5,
        qty_at_vendor: 35,
      }),
      makeLotRow({
        process_type: 'printing',
        qty_sent: 50,
        qty_received_stored: 15,
        qty_stored_forwarded: 25,
        qty_received_forwarded: 10,
        qty_scrapped: 0,
        qty_at_vendor: 0,
      }),
    ]);

    expect(summary.qtySent).toBe(100);
    expect(summary.qtyStored).toBe(30);
    expect(summary.qtyForwarded).toBe(10);
    expect(summary.qtyScrapped).toBe(5);
    expect(summary.qtyAtVendor).toBe(35);
    // 30 (stored) + 10 (received_forwarded) + 20 (stored_forwarded) = 60, NOT 85
    expect(summary.qtyGoodReceived).toBe(60);
  });

  it('sorts mixed ISO timezone and fractional-second timestamps chronologically', async () => {
    setupMock(() => ({
      data: [
        // 10:00:00Z (oldest)
        makeLotRow({ allocation_id: 'utc-exact', last_event_at: '2026-12-20T10:00:00Z' }),
        // 15:35:00+05:30 === 10:05:00Z (newest)
        makeLotRow({ allocation_id: 'ist-plus-5m', last_event_at: '2026-12-20T15:35:00+05:30' }),
        // 10:00:00.500+00:00 (middle — would misorder under ASCII string sort because '.' < 'Z')
        makeLotRow({ allocation_id: 'frac-half-sec', last_event_at: '2026-12-20T10:00:00.500+00:00' }),
      ],
      error: null,
    }));

    const rows = await fetchFinishingLotStatuses({ orderIds: ['ord-1'] });
    expect(rows.map((r) => r.allocation_id)).toEqual(['ist-plus-5m', 'frac-half-sec', 'utc-exact']);
  });
});
