import type { OrderBatchDetail } from '@/lib/types/database';

/**
 * Pure leaf comparator extracted out of `orderContextualSections.ts` so query
 * modules (`orders-unified.ts`, `vendor-portal.ts`) never pull Orders UI
 * section metadata into the entry chunk.
 */
export function sortBatchDetails(details?: OrderBatchDetail[] | null): OrderBatchDetail[] {
  if (!details || details.length === 0) return [];
  return [...details].sort((a, b) => {
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    const tA = a.created_at ? Date.parse(a.created_at) || 0 : 0;
    const tB = b.created_at ? Date.parse(b.created_at) || 0 : 0;
    return tA - tB;
  });
}
