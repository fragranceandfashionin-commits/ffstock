import { ITEM_CATEGORIES } from '@/lib/constants';
import type { MaterialAllocation } from '@/lib/supabase';

export const PRESET_SIZES = ['30ml', '50ml', '100ml', '200ml'] as const;

export function isServiceComponent(componentName: string): boolean {
  return /(printing|coating|stamping|metalliz|emboss|coloring|frosting|lacquer|etching)/i.test(
    componentName || ''
  );
}

export function hasPendingBottles(allocations: MaterialAllocation[]): boolean {
  return allocations.some(
    (a) =>
      a.status === 'pending' &&
      (a.component_name || '').toLowerCase().includes('bottle')
  );
}

/**
 * Intelligent category mapper to pre-select the appropriate inventory category
 * based on BOM component name (e.g. Bottles -> Bottle, Cap -> Cap, Box -> Packaging)
 */
export function getCategoryForComponent(componentName: string): string {
  const comp = (componentName || '').toLowerCase().trim();
  if (comp.includes('bottle') || comp.includes('flask') || comp.includes('vial')) return 'Bottle';
  if (comp.includes('cap') || comp.includes('closure') || comp.includes('lid') || comp.includes('collar')) return 'Cap';
  if (comp.includes('atomizer') || comp.includes('pump') || comp.includes('spray') || comp.includes('nozzle') || comp.includes('crimper')) return 'Atomizer';
  if (comp.includes('box') || comp.includes('pack') || comp.includes('inner outer') || comp.includes('cellophane') || comp.includes('carton')) return 'Packaging';
  if (comp.includes('sticker') || comp.includes('label') || comp.includes('tag')) return 'Label';
  if (comp.includes('fragrance') || comp.includes('perfume') || comp.includes('oil') || comp.includes('scent') || comp.includes('essence')) return 'Fragrance';
  if (comp.includes('raw') || comp.includes('alcohol') || comp.includes('ethanol') || comp.includes('chemical') || comp.includes('solvent')) return 'Raw Material';

  // Direct match with ITEM_CATEGORIES
  const matched = ITEM_CATEGORIES.find((c) => c.toLowerCase() === comp);
  if (matched) return matched;

  return 'Other';
}

/**
 * Deterministic compound comparator for Bill of Materials (BOM) allocations.
 * Groups duplicate component lines contiguously under their parent component
 * by sort_order ascending, breaking ties deterministically with created_at ascending.
 */
export function sortAllocations(allocations: MaterialAllocation[]): MaterialAllocation[] {
  return [...allocations].sort((a, b) => {
    if (a.sort_order !== b.sort_order) {
      return a.sort_order - b.sort_order;
    }
    const timeA = a.created_at ? new Date(a.created_at).getTime() : 0;
    const timeB = b.created_at ? new Date(b.created_at).getTime() : 0;
    return timeA - timeB;
  });
}

/**
 * Evaluates whether a BOM component line is eligible for deletion.
 * - Received allocations cannot be deleted (must revert to pending first).
 * - Ad-hoc custom components (sort_order > 10) can be deleted if pending.
 * - Duplicated canonical components (count > 1 for same component_name) can be deleted if pending.
 * - Solitary base canonical components (count === 1) are protected from accidental deletion.
 */
export function isAllocationDeletable(
  alloc: MaterialAllocation,
  allAllocations: MaterialAllocation[]
): boolean {
  if (alloc.status === 'received') return false;

  // Custom rows (sort_order > 10) are always deletable when pending
  if (alloc.sort_order > 10) return true;

  // For canonical rows, allow deletion only if there is more than one row with this component_name
  const duplicateCount = allAllocations.filter(
    (a) => a.component_name.toLowerCase().trim() === alloc.component_name.toLowerCase().trim()
  ).length;

  return duplicateCount > 1;
}

export type BatchOrderLineDraft = {
  tempId: string;
  product_name: string;
  total_qty: number | '';
  variants: string[];
  variantInput: string;
  due_date: string;
  notes: string;
  status: 'idle' | 'creating' | 'success' | 'error';
  error?: string;
};

/**
 * Merges any uncommitted comma-separated text in variantInput into variants.
 */
export function commitVariantTokens(variants: string[], variantInput: string): string[] {
  const cleaned = variantInput.trim().replace(/^,+|,+$/g, '');
  if (!cleaned) return variants;
  const tokens = cleaned
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  const additions = tokens.filter((t) => !variants.includes(t));
  return additions.length > 0 ? [...variants, ...additions] : variants;
}

/**
 * Validates multi-order batch lines and returns normalized RPC payloads or the first error.
 */
export function validateAndBuildBatchOrderPayloads(
  clientId: string,
  items: BatchOrderLineDraft[]
):
  | {
      ok: true;
      normalizedItems: BatchOrderLineDraft[];
      payloads: Array<{
        client_id: string;
        product_name: string;
        variants: string[];
        total_qty: number;
        due_date: string | null;
        notes: string | null;
      }>;
    }
  | { ok: false; error: string } {
  if (!clientId) {
    return { ok: false, error: 'Please select a client for this batch' };
  }
  if (items.length === 0) {
    return { ok: false, error: 'Add at least one order line before submitting' };
  }

  const normalizedItems: BatchOrderLineDraft[] = [];
  const payloads: Array<{
    client_id: string;
    product_name: string;
    variants: string[];
    total_qty: number;
    due_date: string | null;
    notes: string | null;
  }> = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const trimmedName = item.product_name.trim();
    if (!trimmedName) {
      return { ok: false, error: `Order Line #${i + 1}: Product name is required` };
    }
    const qty = typeof item.total_qty === 'number' ? item.total_qty : Number(item.total_qty);
    if (!Number.isFinite(qty) || qty < 1 || !Number.isInteger(qty)) {
      return { ok: false, error: `Order Line #${i + 1}: Total units must be a whole number of at least 1` };
    }

    const mergedVariants = commitVariantTokens(item.variants, item.variantInput);
    normalizedItems.push({
      ...item,
      product_name: trimmedName,
      total_qty: qty,
      variants: mergedVariants,
      variantInput: '',
    });
    payloads.push({
      client_id: clientId,
      product_name: trimmedName,
      variants: mergedVariants,
      total_qty: qty,
      due_date: item.due_date || null,
      notes: item.notes.trim() || null,
    });
  }

  return { ok: true, normalizedItems, payloads };
}

/**
 * Retains only failed batch order lines matched strictly by original submission index.
 */
export function mapFailedBatchOrderLines(
  items: BatchOrderLineDraft[],
  failed: Array<{ index: number; error: string }>
): BatchOrderLineDraft[] {
  const failureByIndex = new Map<number, string>();
  for (const f of failed) {
    failureByIndex.set(f.index, f.error || 'Failed to create order');
  }

  const remaining: BatchOrderLineDraft[] = [];
  items.forEach((item, idx) => {
    if (failureByIndex.has(idx)) {
      remaining.push({
        ...item,
        status: 'error',
        error: failureByIndex.get(idx),
      });
    }
  });
  return remaining;
}
