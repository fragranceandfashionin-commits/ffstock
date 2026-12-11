import { supabase } from '../supabase';
import type {
  BatchWithRelations,
  Client,
  Dispatch,
  Item,
  MovementWithRelations,
  ProductionOrderWithRelations,
  Supplier,
} from '../types/database';
import { formatDate, formatNumber } from '../utils';
import { normalizeRawDispatchRecord, normalizeRawMovementRecord } from './core';
import { fetchItems } from './items';

export type SearchFilterCategory =
  | 'ALL'
  | 'batch'
  | 'order'
  | 'item'
  | 'client'
  | 'dispatch'
  | 'supplier'
  | 'movement';

export type SearchAccessFlags = {
  orders: boolean;
  clients: boolean;
  dashboard: boolean;
  items: boolean;
  outward: boolean;
  suppliers: boolean;
};

export type GlobalSearchResult =
  | {
      type: 'batch';
      id: string;
      title: string;
      subtitle: string;
      tag?: string;
      meta?: string;
      batch: BatchWithRelations;
    }
  | {
      type: 'item';
      id: string;
      title: string;
      subtitle: string;
      tag?: string;
      meta?: string;
      item: Item;
    }
  | {
      type: 'order';
      id: string;
      title: string;
      subtitle: string;
      tag?: string;
      meta?: string;
      order: ProductionOrderWithRelations;
    }
  | {
      type: 'client';
      id: string;
      title: string;
      subtitle: string;
      tag?: string;
      meta?: string;
      client: Client;
    }
  | {
      type: 'dispatch';
      id: string;
      title: string;
      subtitle: string;
      tag?: string;
      meta?: string;
      dispatch: Dispatch;
    }
  | {
      type: 'supplier';
      id: string;
      title: string;
      subtitle: string;
      tag?: string;
      meta?: string;
      supplier: Supplier;
    }
  | {
      type: 'movement';
      id: string;
      title: string;
      subtitle: string;
      tag?: string;
      meta?: string;
      movement: MovementWithRelations;
    };

export type GlobalSearchSuggestions = {
  orders: Array<{ id: string; order_no: string }>;
  batches: Array<{ id: string; batch_no: string }>;
  clients: Array<{ id: string; name: string }>;
};

/**
 * Escapes ILIKE wildcards and strips PostgREST `.or()` separator characters so user input is safe in filter strings.
 */
export function sanitizeSearchPattern(rawQuery: string): string {
  return rawQuery
    .trim()
    .replace(/[\\%_]/g, (ch) => `\\${ch}`)
    .replace(/[(),]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Fetches at most 2 lightweight recent suggestions per enabled domain without pulling full tables.
 */
export async function fetchGlobalSearchSuggestions(
  access: Pick<SearchAccessFlags, 'orders' | 'dashboard' | 'clients'>
): Promise<GlobalSearchSuggestions> {
  const [ordersRes, batchesRes, clientsRes] = await Promise.all([
    access.orders
      ? supabase
          .from('production_orders')
          .select('id, order_no')
          .order('created_at', { ascending: false })
          .limit(2)
      : Promise.resolve({ data: [], error: null }),
    access.dashboard
      ? supabase
          .from('inward_batches')
          .select('id, batch_no')
          .order('received_on', { ascending: false })
          .order('id', { ascending: false })
          .limit(2)
      : Promise.resolve({ data: [], error: null }),
    access.clients
      ? supabase
          .from('clients')
          .select('id, name')
          .order('created_at', { ascending: false })
          .limit(2)
      : Promise.resolve({ data: [], error: null }),
  ]);

  return {
    orders: (ordersRes.data ?? []) as Array<{ id: string; order_no: string }>,
    batches: (batchesRes.data ?? []) as Array<{ id: string; batch_no: string }>,
    clients: (clientsRes.data ?? []) as Array<{ id: string; name: string }>,
  };
}

async function safeSearchQuery<T>(fn: () => PromiseLike<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

async function queryBatchesByTerm(pattern: string, limit: number): Promise<BatchWithRelations[]> {
  const filter = `batch_no.ilike.${pattern},brand_name.ilike.${pattern},location.ilike.${pattern},color.ilike.${pattern}`;
  let rows: Record<string, unknown>[] = [];

  const primary = await supabase
    .from('inward_batches')
    .select('*, supplier:suppliers(*), item:items!item_id(*)')
    .or(filter)
    .order('received_on', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit);

  if (!primary.error) {
    rows = (primary.data ?? []) as Record<string, unknown>[];
  } else {
    const fallback = await supabase
      .from('inward_batches')
      .select('*, supplier:suppliers(*), item:items(*)')
      .or(filter)
      .order('received_on', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit);
    if (fallback.error) return [];
    rows = (fallback.data ?? []) as Record<string, unknown>[];
  }

  const hasComponentRefs = rows.some(
    (b) => b.cap_item_id || b.atomizer_item_id || b.box_item_id
  );
  if (!hasComponentRefs) return rows as unknown as BatchWithRelations[];

  try {
    const items = await fetchItems();
    const itemMap = new Map(items.map((i) => [i.id, i]));
    return rows.map((b) => ({
      ...b,
      cap_item: b.cap_item_id ? itemMap.get(b.cap_item_id as string) ?? null : null,
      atomizer_item: b.atomizer_item_id ? itemMap.get(b.atomizer_item_id as string) ?? null : null,
      box_item: b.box_item_id ? itemMap.get(b.box_item_id as string) ?? null : null,
    })) as unknown as BatchWithRelations[];
  } catch {
    return rows as unknown as BatchWithRelations[];
  }
}

/**
 * Executes bounded server-side `.ilike()` searches for global omni-search without downloading entire tables.
 */
export async function fetchGlobalSearchResults(
  rawQuery: string,
  category: SearchFilterCategory,
  access: SearchAccessFlags
): Promise<GlobalSearchResult[]> {
  const safe = sanitizeSearchPattern(rawQuery);
  if (!safe) return [];

  const pattern = `%${safe}%`;
  const perLimit = category === 'ALL' ? 12 : 25;
  const need = (cat: Exclude<SearchFilterCategory, 'ALL'>) =>
    category === 'ALL' || category === cat;

  const [orders, clients, batches, items, dispatches, suppliers, movements] =
    await Promise.all([
      need('order') && access.orders
        ? safeSearchQuery(
            async () => {
              const r = await supabase
                .from('production_orders')
                .select('*, client:clients(*)')
                .or(`order_no.ilike.${pattern},product_name.ilike.${pattern},notes.ilike.${pattern}`)
                .order('created_at', { ascending: false })
                .limit(perLimit);
              return r.error ? [] : ((r.data ?? []) as ProductionOrderWithRelations[]);
            },
            [] as ProductionOrderWithRelations[]
          )
        : Promise.resolve([] as ProductionOrderWithRelations[]),

      need('client') && access.clients
        ? safeSearchQuery(
            async () => {
              const r = await supabase
                .from('clients')
                .select('*')
                .or(
                  `name.ilike.${pattern},company_name.ilike.${pattern},email.ilike.${pattern},phone.ilike.${pattern},preferences.ilike.${pattern}`
                )
                .order('created_at', { ascending: false })
                .limit(perLimit);
              return r.error ? [] : ((r.data ?? []) as Client[]);
            },
            [] as Client[]
          )
        : Promise.resolve([] as Client[]),

      need('batch') && access.dashboard
        ? safeSearchQuery(
            () => queryBatchesByTerm(pattern, perLimit),
            [] as BatchWithRelations[]
          )
        : Promise.resolve([] as BatchWithRelations[]),

      need('item') && access.items
        ? safeSearchQuery(
            async () => {
              const r = await supabase
                .from('items')
                .select('*')
                .or(
                  `name.ilike.${pattern},category.ilike.${pattern},color.ilike.${pattern},description.ilike.${pattern}`
                )
                .order('name', { ascending: true })
                .limit(perLimit);
              return r.error ? [] : ((r.data ?? []) as Item[]);
            },
            [] as Item[]
          )
        : Promise.resolve([] as Item[]),

      need('dispatch') && (access.dashboard || access.outward)
        ? safeSearchQuery(
            async () => {
              const r = await supabase
                .from('dispatches')
                .select('*')
                .or(
                  `invoice_no.ilike.${pattern},customer_name.ilike.${pattern},variant_name.ilike.${pattern},product_specs.ilike.${pattern},color.ilike.${pattern}`
                )
                .order('dispatched_on', { ascending: false })
                .order('id', { ascending: false })
                .limit(perLimit);
              return r.error
                ? []
                : (((r.data ?? []) as Record<string, unknown>[]).map(
                    normalizeRawDispatchRecord
                  ) as Dispatch[]);
            },
            [] as Dispatch[]
          )
        : Promise.resolve([] as Dispatch[]),

      need('supplier') && access.suppliers
        ? safeSearchQuery(
            async () => {
              const r = await supabase
                .from('suppliers')
                .select('*')
                .or(`name.ilike.${pattern},contact.ilike.${pattern}`)
                .order('name', { ascending: true })
                .limit(perLimit);
              return r.error ? [] : ((r.data ?? []) as Supplier[]);
            },
            [] as Supplier[]
          )
        : Promise.resolve([] as Supplier[]),

      need('movement') && access.outward
        ? safeSearchQuery(
            async () => {
              const baseFilter = `variant_name.ilike.${pattern},remarks.ilike.${pattern},done_by.ilike.${pattern},cap_name.ilike.${pattern},atomizer_name.ilike.${pattern},box_name.ilike.${pattern}`;
              const runMovementSearch = (orFilter: string) =>
                supabase
                  .from('stage_movements')
                  .select('*, from_stage:stages!from_stage_id(*), to_stage:stages!to_stage_id(*)')
                  .or(orFilter)
                  .order('moved_on', { ascending: false })
                  .order('created_at', { ascending: false })
                  .order('id', { ascending: false })
                  .limit(perLimit);

              let r = await runMovementSearch(`${baseFilter},coloring_vendor_name.ilike.${pattern}`);
              if (r.error) {
                const err = r.error as { code?: string; message?: string };
                const msg = (err.message || '').toLowerCase();
                const isMissingColumn =
                  err.code === '42703' ||
                  err.code === 'PGRST204' ||
                  msg.includes('column') ||
                  msg.includes('schema cache');
                if (isMissingColumn) {
                  r = await runMovementSearch(baseFilter);
                }
              }
              return r.error
                ? []
                : (((r.data ?? []) as Record<string, unknown>[]).map(
                    normalizeRawMovementRecord
                  ) as MovementWithRelations[]);
            },
            [] as MovementWithRelations[]
          )
        : Promise.resolve([] as MovementWithRelations[]),
    ]);

  const res: GlobalSearchResult[] = [];

  for (const ord of orders) {
    res.push({
      type: 'order',
      id: `order-${ord.id}`,
      title: `${ord.order_no} • ${ord.product_name}`,
      subtitle: `Client: ${ord.client?.name || '—'} • Qty: ${formatNumber(ord.total_qty)} pcs • Status: ${ord.status}`,
      tag: `📋 ${ord.status === 'completed' ? 'Completed Order' : 'Order'}`,
      meta: ord.due_date ? `Due ${formatDate(ord.due_date)}` : undefined,
      order: ord,
    });
  }

  for (const c of clients) {
    res.push({
      type: 'client',
      id: `client-${c.id}`,
      title: `${c.name}${c.company_name ? ` (${c.company_name})` : ''}`,
      subtitle: `${c.phone ? `Ph: ${c.phone} • ` : ''}${c.email || 'Client Profile'}${c.preferences ? ` • ${c.preferences}` : ''}`,
      tag: `👥 ${c.status === 'active' ? 'Active Client' : 'Inactive Client'}`,
      meta: `Registered ${formatDate(c.created_at)}`,
      client: c,
    });
  }

  for (const b of batches) {
    res.push({
      type: 'batch',
      id: `batch-${b.id}`,
      title: b.brand_name ? `${b.brand_name} • Batch ${b.batch_no}` : `Batch ${b.batch_no}`,
      subtitle: `${b.item?.name || 'Product'} • Supplier: ${b.supplier?.name || '—'} • ${formatNumber(b.qty_received)} pcs`,
      tag: b.brand_name ? `🏢 ${b.brand_name}` : (b.color || b.location),
      meta: `Received ${formatDate(b.received_on)} • Bay ${b.location}`,
      batch: b,
    });
  }

  for (const itm of items) {
    res.push({
      type: 'item',
      id: `item-${itm.id}`,
      title: itm.name,
      subtitle: `Category: ${itm.category || 'Bottle'} • Unit: ${itm.unit || 'pcs'}${itm.description ? ` • ${itm.description}` : ''}`,
      tag: itm.category || 'Item',
      meta: itm.color ? `Color: ${itm.color}` : undefined,
      item: itm,
    });
  }

  for (const d of dispatches) {
    res.push({
      type: 'dispatch',
      id: `dispatch-${d.id}`,
      title: `Invoice #${d.invoice_no || '—'}${d.variant_name ? ` • 🏷️ ${d.variant_name}` : ''}`,
      subtitle: `Customer: ${d.customer_name} • Shipped: ${formatNumber(d.qty)} pcs`,
      tag: d.variant_name ? `🏷️ ${d.variant_name}` : 'Customer Order',
      meta: `Dispatched ${formatDate(d.dispatched_on)}`,
      dispatch: d,
    });
  }

  for (const s of suppliers) {
    res.push({
      type: 'supplier',
      id: `supplier-${s.id}`,
      title: s.name,
      subtitle: s.contact ? `Contact: ${s.contact}` : 'Supplier Partner',
      tag: 'Supplier',
      meta: `Registered ${formatDate(s.created_at)}`,
      supplier: s,
    });
  }

  for (const m of movements) {
    const vendorLabel = m.coloring_vendor_name || m.coloring_vendor?.name || '';
    res.push({
      type: 'movement',
      id: `movement-${m.id}`,
      title: `Movement: ${formatNumber(m.qty_moved)} pcs (${m.from_stage?.name ?? 'Stage'} → ${m.to_stage?.name ?? 'Stage'})${m.variant_name ? ` • 🏷️ ${m.variant_name}` : ''}`,
      subtitle: [
        vendorLabel ? `Vendor: ${vendorLabel}` : '',
        m.remarks ? `Remarks: "${m.remarks}"` : '',
      ]
        .filter(Boolean)
        .join(' • ') || `Logged on ${formatDate(m.moved_on)}`,
      tag: m.variant_name
        ? `🏷️ ${m.variant_name}`
        : vendorLabel
        ? `🏭 ${vendorLabel}`
        : m.done_by
        ? `By: ${m.done_by}`
        : 'Movement',
      meta: `${formatDate(m.moved_on)}`,
      movement: m,
    });
  }

  return res.slice(0, 50);
}
