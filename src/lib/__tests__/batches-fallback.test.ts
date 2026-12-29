import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { fetchBatches } from '../queries/batches';
import { invalidateCache } from '../cache';
import { supabase } from '../supabase';

vi.mock('../supabase', () => ({
  supabase: {
    from: vi.fn(),
  },
}));

type QueryResult = { data: unknown[] | null; error: { code?: string; status?: number; message?: string } | null };

const mockFrom = supabase.from as unknown as Mock<(table: string) => unknown>;

function setupSequence(results: QueryResult[]) {
  const selects: string[] = [];
  let idx = 0;

  mockFrom.mockImplementation(() => {
    const current = results[Math.min(idx, results.length - 1)];
    idx += 1;
    const chain = {
      select: vi.fn((cols?: string) => {
        selects.push(cols ?? '*');
        return chain;
      }),
      range: vi.fn(() => chain),
      order: vi.fn(() => chain),
      eq: vi.fn(() => chain),
      in: vi.fn(() => chain),
      not: vi.fn(() => chain),
      then: <TResult>(resolve: (val: QueryResult) => TResult | PromiseLike<TResult>) =>
        Promise.resolve(current).then(resolve),
    };
    return chain;
  });

  return selects;
}

describe('queries/batches fetchBatches fallback guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateCache('batches');
  });

  it.each(['PGRST200', 'PGRST201', 'PGRST204', 'PGRST205', '42703', '42P01'])(
    'falls back cleanly when PostgREST/Postgres returns schema/relation code %s',
    async (code) => {
      const selects = setupSequence([
        { data: null, error: { code, message: 'schema mismatch' } },
        { data: [{ id: 'b-1', item_id: 'i-1', supplier_id: 's-1' }], error: null },
      ]);

      const rows = await fetchBatches();
      expect(rows).toHaveLength(1);
      expect(selects).toHaveLength(2);
      expect(selects[0]).toContain('order:production_orders');
      expect(selects[1]).not.toContain('order:production_orders');
    }
  );

  it.each([
    { label: 'auth 401', error: { code: '401', status: 401, message: 'Unauthorized' } },
    { label: 'auth 403', error: { code: '403', status: 403, message: 'Forbidden' } },
    { label: 'JWT expired PGRST301', error: { code: 'PGRST301', message: 'JWT expired' } },
    { label: 'timeout 57014', error: { code: '57014', message: 'statement timeout' } },
    { label: 'network failure', error: { message: 'Failed to fetch' } },
  ])('throws immediately without redundant fallback queries on $label', async ({ error }) => {
    const selects = setupSequence([{ data: null, error }]);

    await expect(fetchBatches()).rejects.toMatchObject(error);
    expect(selects).toHaveLength(1);
  });
});
