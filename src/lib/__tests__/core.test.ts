import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { fetchPagedRows } from '../queries/core';
import { supabase } from '../supabase';

vi.mock('../supabase', () => ({
  supabase: {
    from: vi.fn(),
  },
}));

type QueryResult<T = unknown> = { data: T | null; error: Error | null };

type PagedQueryChain = {
  select: Mock<(columns?: string) => PagedQueryChain>;
  range: Mock<(from: number, to: number) => PagedQueryChain>;
  order: Mock<(column: string, opts?: { ascending?: boolean }) => PagedQueryChain>;
  eq: Mock<(column: string, value: unknown) => PagedQueryChain>;
  not: Mock<(column: string, operator: string, value: unknown) => PagedQueryChain>;
  then: <TResult>(
    resolve: (val: QueryResult<Array<{ id: string }>>) => TResult | PromiseLike<TResult>
  ) => Promise<TResult>;
};

const mockFrom = supabase.from as unknown as Mock<(table: string) => Partial<PagedQueryChain>>;

describe('queries/core fetchPagedRows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('paginates across multiple 1,000-row pages until a partial final page is returned', async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => ({ id: `row-${i}` }));
    const page2 = Array.from({ length: 250 }, (_, i) => ({ id: `row-${1000 + i}` }));
    const ranges: Array<[number, number]> = [];
    const orders: Array<[string, boolean]> = [];

    mockFrom.mockImplementation(() => {
      let currentRange: [number, number] = [0, 999];
      const chain: PagedQueryChain = {
        select: vi.fn(() => chain),
        range: vi.fn((from: number, to: number) => {
          currentRange = [from, to];
          ranges.push(currentRange);
          return chain;
        }),
        order: vi.fn((col: string, opts?: { ascending?: boolean }) => {
          orders.push([col, opts?.ascending ?? true]);
          return chain;
        }),
        eq: vi.fn(() => chain),
        not: vi.fn(() => chain),
        then: (resolve) => {
          const data = currentRange[0] === 0 ? page1 : page2;
          return Promise.resolve({ data, error: null }).then(resolve);
        },
      };
      return chain;
    });

    const rows = await fetchPagedRows<{ id: string }>('inward_batches', {
      select: 'id',
      order: [
        { column: 'received_on', ascending: false },
        { column: 'id', ascending: false },
      ],
      eq: { column: 'supplier_id', value: 'sup-1' },
      notNull: 'item_id',
    });

    expect(rows).toHaveLength(1250);
    expect(ranges).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    expect(orders).toEqual([
      ['received_on', false],
      ['id', false],
      ['received_on', false],
      ['id', false],
    ]);
  });

  it('stops cleanly when limit cap is reached and propagates Supabase errors', async () => {
    mockFrom.mockImplementation(() => {
      let requestedCount = 1000;
      const chain: Pick<PagedQueryChain, 'select' | 'range' | 'order' | 'then'> = {
        select: vi.fn(() => chain as PagedQueryChain),
        range: vi.fn((from: number, to: number) => {
          requestedCount = Math.max(0, to - from + 1);
          return chain as PagedQueryChain;
        }),
        order: vi.fn(() => chain as PagedQueryChain),
        then: (resolve) =>
          Promise.resolve({
            data: Array.from({ length: requestedCount }, (_, i) => ({ id: `r-${i}` })),
            error: null,
          }).then(resolve),
      };
      return chain;
    });

    const capped = await fetchPagedRows<{ id: string }>('items', { limit: 1500 });
    expect(capped).toHaveLength(1500);

    mockFrom.mockImplementationOnce(() => {
      const chain: Pick<PagedQueryChain, 'select' | 'range' | 'then'> = {
        select: vi.fn(() => chain as PagedQueryChain),
        range: vi.fn(() => chain as PagedQueryChain),
        then: (resolve) =>
          Promise.resolve({ data: null, error: new Error('RLS denied') }).then(resolve),
      };
      return chain;
    });

    await expect(fetchPagedRows('items')).rejects.toThrow('RLS denied');
  });
});
