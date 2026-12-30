import type { SearchSelectOption } from '@/components/ui';
import { ITEM_CATEGORIES } from '@/lib/constants';
import type { Item, MaterialAllocation, PrintingBottleEntry, PrintingVariantEntry, Supplier } from '@/lib/types/database';
import { addDaysToIsoDate, isValidIsoDateString } from '@/lib/utils';

export const PRESET_SIZES = ['30ml', '50ml', '100ml', '200ml'] as const;
export const DEFAULT_TARGET_DUE_DATE_OFFSET_DAYS = 45;

/**
 * Returns the default Target Due Date (45 days after `orderDate`) as YYYY-MM-DD,
 * or `''` if `orderDate` is not a valid ISO calendar date.
 */
export function getDefaultDueDateFromOrderDate(orderDate: string): string {
  return addDaysToIsoDate(orderDate.trim(), DEFAULT_TARGET_DUE_DATE_OFFSET_DAYS);
}

export type PrintingTrackEntry = {
  inFlight: string | null;
  failed: string | null;
  dirty?: boolean;
};

export function isServiceComponent(componentName: string): boolean {
  return /(printing|coating|stamping|metalliz|emboss|colou?ring|frosting|lacquer|etching)/i.test(
    componentName || ''
  );
}

export type StepLinkedComponentLabel = 'Box' | 'Coating' | 'Printing' | 'Sticker';

export type StepApplicableAllocation = Pick<MaterialAllocation, 'component_name' | 'status'> & {
  sort_order?: number;
};

export function isCoatingComponent(componentName: string): boolean {
  const name = componentName || '';
  return /(coating|colou?ring)/i.test(name) && !/printing/i.test(name);
}

export function isPrintingComponent(componentName: string): boolean {
  return /printing/i.test(componentName || '');
}

export function isBottlesFinishComponent(componentName: string): boolean {
  const name = (componentName || '').toLowerCase().trim();
  return (
    name === 'bottles' ||
    name === 'bottle' ||
    name === 'coating' ||
    name === 'coloring' ||
    name === 'colouring' ||
    name === 'printing' ||
    name.includes('bottle') ||
    name.includes('flask') ||
    name.includes('vial') ||
    /(coating|colou?ring)/i.test(name) ||
    name.includes('printing')
  );
}

export function isCardsPackagingComponent(componentName: string): boolean {
  const name = (componentName || '').toLowerCase().trim();
  return (
    name === 'inner outer' ||
    name === 'cellophane' ||
    name.includes('inner outer') ||
    name.includes('cellophane') ||
    name.includes('card')
  );
}

export function isCapAtomizerComponent(componentName: string): boolean {
  const name = (componentName || '').toLowerCase().trim();
  return (
    name === 'cap' ||
    name === 'atomizer' ||
    name.includes('cap') ||
    name.includes('closure') ||
    name.includes('atomizer') ||
    name.includes('pump')
  );
}

export function isBoxComponent(componentName: string): boolean {
  const name = (componentName || '').toLowerCase().trim();
  if (isBottlesFinishComponent(name) || isCardsPackagingComponent(name)) return false;
  return name === 'box' || name.includes('box') || name.includes('carton');
}

export function isStickerComponent(componentName: string): boolean {
  const name = (componentName || '').toLowerCase().trim();
  if (isBoxComponent(name) || isCapAtomizerComponent(name)) {
    return false;
  }
  if (isBottlesFinishComponent(name) || isCardsPackagingComponent(name)) {
    return false;
  }
  return name === 'sticker' || name.includes('sticker') || name.includes('label');
}

const STEP_LINKED_COMPONENT_MATCHER: Readonly<
  Record<string, { label: StepLinkedComponentLabel; match: (name: string) => boolean }>
> = {
  box_keyline_received: { label: 'Box', match: isBoxComponent },
  box_keyline_sent_to_party: { label: 'Box', match: isBoxComponent },
  box_design_received: { label: 'Box', match: isBoxComponent },
  bottle_colour_approval: { label: 'Coating', match: isCoatingComponent },
  bottle_design_status: { label: 'Printing', match: isPrintingComponent },
  bottle_printing_positive: { label: 'Printing', match: isPrintingComponent },
  sticker_dimension_to_party: { label: 'Sticker', match: isStickerComponent },
  sticker_design_received: { label: 'Sticker', match: isStickerComponent },
};

/**
 * Returns the linked BOM component label ('Box' | 'Coating' | 'Printing' | 'Sticker')
 * when at least one canonical allocation (sort_order <= 10) matches `stepKey` and
 * every matching allocation is marked `not_applicable`; otherwise returns `null`.
 */
export function resolveStepNotApplicableComponent(
  stepKey: string,
  allocations?: ReadonlyArray<StepApplicableAllocation> | null
): StepLinkedComponentLabel | null {
  if (!allocations || allocations.length === 0) return null;
  const spec = STEP_LINKED_COMPONENT_MATCHER[stepKey];
  if (!spec) return null;

  let matchedCount = 0;
  for (const alloc of allocations) {
    if (alloc.sort_order !== undefined && alloc.sort_order > 10) continue;
    if (!spec.match(alloc.component_name)) continue;
    matchedCount += 1;
    if (alloc.status !== 'not_applicable') return null;
  }
  return matchedCount > 0 ? spec.label : null;
}

/**
 * Returns true when a BOM component line is applicable to the order (not marked N/A).
 */
export function isAllocationApplicable(alloc: Pick<MaterialAllocation, 'status'>): boolean {
  return alloc.status !== 'not_applicable';
}

/**
 * Normalizes raw printing_details from DB or UI state into canonical trimmed entries,
 * dropping malformed/empty rows while preserving valid multi-bottle & multi-variant lines.
 */
export function normalizePrintingDetails(
  raw?: PrintingBottleEntry[] | unknown[] | null
): PrintingBottleEntry[] {
  if (!Array.isArray(raw)) return [];
  const normalized: PrintingBottleEntry[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rawEntry = entry as Record<string, unknown>;
    const bottleName = typeof rawEntry.bottle_name === 'string' ? rawEntry.bottle_name.trim().slice(0, 120) : '';
    const rawVariants = Array.isArray(rawEntry.variants) ? rawEntry.variants : [];
    const variants: PrintingVariantEntry[] = [];

    for (const v of rawVariants) {
      if (!v || typeof v !== 'object') continue;
      const rawVar = v as Record<string, unknown>;
      const variantName =
        typeof rawVar.variant_name === 'string' ? rawVar.variant_name.trim().slice(0, 60) : '';
      const process =
        typeof rawVar.process === 'string' ? rawVar.process.trim().slice(0, 120) : '';
      const qtyNum = Number(rawVar.qty);
      if (!Number.isInteger(qtyNum) || qtyNum < 1) continue;
      if (!bottleName && !variantName && !process) continue;
      variants.push({
        variant_name: variantName,
        process,
        qty: Math.min(99_999_999, qtyNum),
      });
    }

    if (variants.length > 0) {
      normalized.push({
        bottle_name: bottleName,
        variants,
      });
    }
  }

  return normalized;
}

export function serializePrintingDetails(details?: PrintingBottleEntry[] | null): string {
  return JSON.stringify(normalizePrintingDetails(details));
}

export function sumPrintingDetailsQty(details?: PrintingBottleEntry[] | null): number {
  let total = 0;
  for (const bottle of normalizePrintingDetails(details)) {
    for (const variant of bottle.variants) {
      total += variant.qty;
    }
  }
  return total;
}

export function formatPrintingSummary(details?: PrintingBottleEntry[] | null): string {
  const normalized = normalizePrintingDetails(details);
  if (normalized.length === 0) return '';

  return normalized
    .map((bottle) => {
      const varStr = bottle.variants
        .map((v) => {
          const head = [v.variant_name, v.process].filter(Boolean).join(' — ');
          return head ? `${head}: ${v.qty.toLocaleString()}` : v.qty.toLocaleString();
        })
        .join(', ');
      return bottle.bottle_name ? `${bottle.bottle_name} (${varStr})` : varStr;
    })
    .join(' | ');
}

export function matchesPrintingDetailsQuery(
  details: PrintingBottleEntry[] | null | undefined,
  normalizedQuery: string
): boolean {
  if (!normalizedQuery) return false;
  return normalizePrintingDetails(details).some(
    (bottle) =>
      bottle.bottle_name.toLowerCase().includes(normalizedQuery) ||
      bottle.variants.some(
        (v) =>
          v.variant_name.toLowerCase().includes(normalizedQuery) ||
          v.process.toLowerCase().includes(normalizedQuery)
      )
  );
}

export function getSpecPlaceholderForComponent(componentName: string): string {
  const comp = (componentName || '').toLowerCase().trim();
  if (comp.includes('printing')) return 'e.g. Gold Foil Logo';
  if (comp.includes('coating')) return 'e.g. Matte Black UV coating';
  if (comp.includes('bottle') || comp.includes('flask') || comp.includes('vial')) {
    return 'e.g. Amber 100ml bottle';
  }
  if (comp.includes('cap') || comp.includes('closure') || comp.includes('lid')) {
    return 'e.g. Heavy magnetic gold cap';
  }
  if (comp.includes('atomizer') || comp.includes('pump')) {
    return 'e.g. 15mm crimp gold pump';
  }
  if (comp.includes('box') || comp.includes('carton')) return 'e.g. 350gsm rigid mono carton';
  if (comp.includes('inner outer')) return 'e.g. 12-pc master shipper';
  if (comp.includes('cellophane')) return 'e.g. BOPP shrink wrap';
  if (comp.includes('sticker') || comp.includes('label')) return 'e.g. Transparent metallic label';
  if (comp.includes('raw')) return 'e.g. Denatured ethanol 96%';
  return 'e.g. Component spec / notes';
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
 * Partitions warehouse catalog items into category-suggested SKUs (first)
 * and all other SKUs, handling singular/plural category labels cleanly.
 */
export function groupItemsByCategory<T extends { category?: string | null }>(
  items: T[],
  componentName: string
): { expectedCategory: string; suggested: T[]; others: T[] } {
  const expectedCategory = getCategoryForComponent(componentName);
  const suggested: T[] = [];
  const others: T[] = [];
  for (const item of items) {
    const itemCat = item.category || '';
    const matchesCategory =
      itemCat === expectedCategory ||
      (Boolean(itemCat) &&
        expectedCategory !== 'Other' &&
        getCategoryForComponent(itemCat) === expectedCategory);
    if (matchesCategory) {
      suggested.push(item);
    } else {
      others.push(item);
    }
  }
  return { expectedCategory, suggested, others };
}

/**
 * Builds memoizable CompactSearchSelect SKU options grouped by suggested category.
 */
export function buildSkuOptionsForComponent(
  items: Item[],
  componentOrCategory: string
): SearchSelectOption[] {
  const { expectedCategory, suggested, others } = groupItemsByCategory(items, componentOrCategory);
  const formatSku = (i: Item, group?: string): SearchSelectOption => ({
    value: i.id,
    label: `${i.name}${i.color ? ` [${i.color}]` : ''}`,
    sublabel: i.category || 'General',
    group,
    title: `${i.name}${i.color ? ` [${i.color}]` : ''} (${i.category || 'General'})`,
  });
  if (suggested.length === 0) {
    return items.map((i) => formatSku(i));
  }
  return [
    ...suggested.map((i) => formatSku(i, `Suggested (${expectedCategory})`)),
    ...others.map((i) => formatSku(i, 'All Other SKUs')),
  ];
}

/**
 * Precomputes grouped SKU option lists for every known item category plus 'Other'.
 */
export function buildSkuOptionsByCategoryMap(items: Item[]): Map<string, SearchSelectOption[]> {
  const map = new Map<string, SearchSelectOption[]>();
  const categories = new Set<string>([...ITEM_CATEGORIES, 'Other']);
  for (const cat of categories) {
    const resolved = getCategoryForComponent(cat);
    if (!map.has(resolved)) {
      map.set(resolved, buildSkuOptionsForComponent(items, resolved));
    }
  }
  return map;
}

/**
 * Builds memoizable CompactSearchSelect supplier options.
 */
export function buildSupplierOptions(suppliers: Supplier[]): SearchSelectOption[] {
  return suppliers.map((s) => ({
    value: s.id,
    label: s.name,
    sublabel: s.contact || s.phone || undefined,
    title: s.contact ? `${s.name} (${s.contact})` : s.name,
  }));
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
  if (alloc.status !== 'pending') return false;

  // Custom rows (sort_order > 10) are always deletable when pending
  if (alloc.sort_order > 10) return true;

  // For canonical rows, allow deletion only if more than one applicable row shares this component_name
  const duplicateCount = allAllocations.filter(
    (a) =>
      isAllocationApplicable(a) &&
      a.component_name.toLowerCase().trim() === alloc.component_name.toLowerCase().trim()
  ).length;

  return duplicateCount > 1;
}

export type BatchOrderLineDraft = {
  tempId: string;
  product_name: string;
  total_qty: number | '';
  variants: string[];
  variantInput: string;
  order_date: string;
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
        order_date: string;
        due_date: string;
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
    order_date: string;
    due_date: string;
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

    const orderDate = (item.order_date ?? '').trim();
    if (!orderDate) {
      return { ok: false, error: `Order Line #${i + 1}: Order date is required` };
    }
    if (!isValidIsoDateString(orderDate)) {
      return { ok: false, error: `Order Line #${i + 1}: Order date must be a valid date` };
    }

    const dueDate = (item.due_date ?? '').trim();
    if (!dueDate) {
      return { ok: false, error: `Order Line #${i + 1}: Target due date is required` };
    }
    if (!isValidIsoDateString(dueDate)) {
      return { ok: false, error: `Order Line #${i + 1}: Target due date must be a valid date` };
    }
    if (dueDate < orderDate) {
      return {
        ok: false,
        error: `Order Line #${i + 1}: Target due date cannot be earlier than order date`,
      };
    }

    const mergedVariants = commitVariantTokens(item.variants, item.variantInput);
    normalizedItems.push({
      ...item,
      product_name: trimmedName,
      total_qty: qty,
      variants: mergedVariants,
      variantInput: '',
      order_date: orderDate,
      due_date: dueDate,
    });
    payloads.push({
      client_id: clientId,
      product_name: trimmedName,
      variants: mergedVariants,
      total_qty: qty,
      order_date: orderDate,
      due_date: dueDate,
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
