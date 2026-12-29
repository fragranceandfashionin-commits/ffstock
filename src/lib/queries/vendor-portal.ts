import { supabase } from '../supabase';
import { fetchWithCache, invalidateCache, CACHE_TTL } from '../cache';
import { getErrorMessage, getTodayDateString, isValidIsoDateString } from '../utils';
import { normalizePrintingDetails, sortAllocations } from '@/views/orders/orderBomUtils';
import { sortFollowUpSteps } from '@/views/follow-up/followUpUtils';
import { sortBatchDetails } from '@/lib/orderSorting';
import type {
  Client,
  BomCategory,
  InwardBatch,
  OrderBatchDetail,
  OrderBatchDetailVariant,
  OrderFollowUpStep,
  OrderReservedStockRow,
  PrintingBottleEntry,
  ProductionOrder,
  ProductionOrderWithRelations,
  MaterialAllocation,
  MaterialAllocationWithVendorRelations,
  UnifiedProductionOrder,
} from '../types/database';

import { fetchPagedRows } from './core';

export class OptimisticConcurrencyError extends Error {
  constructor(message = 'This record was just updated by another operator — refreshed with latest data.') {
    super(message);
    this.name = 'OptimisticConcurrencyError';
  }
}

function isMissingUpdatedAtColumnError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: unknown; message?: unknown };
  const code = typeof errObj.code === 'string' ? errObj.code : '';
  const msg = typeof errObj.message === 'string' ? errObj.message : '';
  return (code === 'PGRST204' || code === '42703') && msg.includes('updated_at');
}

// --------------- CLIENTS ---------------

export async function fetchClients(): Promise<Client[]> {
  return fetchWithCache('clients', async () => {
    return await fetchPagedRows<Client>('clients', {
      select: '*',
      order: [
        { column: 'name', ascending: true },
        { column: 'id', ascending: true },
      ],
    });
  }, CACHE_TTL.SHORT);
}

export async function createClient(payload: {
  name: string;
  company_name?: string | null;
  email?: string | null;
  phone?: string | null;
  preferences?: string | null;
  status?: 'active' | 'inactive';
}): Promise<Client> {
  const { data, error } = await supabase
    .from('clients')
    .insert({
      name: payload.name.trim(),
      company_name: payload.company_name?.trim() || null,
      email: payload.email?.trim() || null,
      phone: payload.phone?.trim() || null,
      preferences: payload.preferences?.trim() || null,
      status: payload.status || 'active',
    })
    .select()
    .single();
  if (error) throw error;
  invalidateCache('clients');
  return data as Client;
}

export async function updateClient(
  id: string,
  payload: Partial<Omit<Client, 'id' | 'created_at'>>
): Promise<Client> {
  const { data, error } = await supabase
    .from('clients')
    .update(payload)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  invalidateCache('clients');
  return data as Client;
}

export async function deleteClient(id: string): Promise<void> {
  const { error } = await supabase.from('clients').delete().eq('id', id);
  if (error) throw error;
  invalidateCache('clients');
}

// --------------- BOM CATEGORIES ---------------

export async function fetchBomCategories(): Promise<BomCategory[]> {
  return fetchWithCache('bom_categories', async () => {
    const { data, error } = await supabase
      .from('bom_categories')
      .select('*')
      .order('sort_order');
    if (error) throw error;
    return (data ?? []) as BomCategory[];
  }, CACHE_TTL.STAGES);
}

// --------------- PRODUCTION ORDERS ---------------

export async function fetchProductionOrders(
  statusFilter?: string
): Promise<ProductionOrderWithRelations[]> {
  return await fetchPagedRows<ProductionOrderWithRelations>('production_orders', {
    select: '*, client:clients(*), material_allocations(*)',
    order: [
      { column: 'created_at', ascending: false },
      { column: 'id', ascending: false },
    ],
    ...(statusFilter && statusFilter !== 'all'
      ? { eq: { column: 'status', value: statusFilter } }
      : {}),
  });
}

function isMissingOrderDateSchemaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: unknown; message?: unknown };
  const code = typeof errObj.code === 'string' ? errObj.code : '';
  const msg = typeof errObj.message === 'string' ? errObj.message : '';
  return (
    (code === 'PGRST202' && msg.includes('create_production_order_with_allocations')) ||
    ((code === 'PGRST204' || code === '42703') && msg.includes('order_date'))
  );
}

export async function createProductionOrder(payload: {
  client_id: string;
  product_name: string;
  variants?: unknown[];
  total_qty?: number;
  order_date?: string | null;
  due_date?: string | null;
  notes?: string | null;
}): Promise<ProductionOrder> {
  const orderDate = (payload.order_date ?? '').trim() || getTodayDateString();
  if (!isValidIsoDateString(orderDate)) {
    throw new Error('Order date must be a valid date.');
  }
  const dueDate = (payload.due_date ?? '').trim();
  if (!dueDate || !isValidIsoDateString(dueDate)) {
    throw new Error('Target due date is required.');
  }
  if (dueDate < orderDate) {
    throw new Error('Target due date cannot be earlier than order date.');
  }

  const { data, error } = await supabase.rpc('create_production_order_with_allocations', {
    p_client_id: payload.client_id,
    p_product_name: payload.product_name.trim(),
    p_variants: JSON.stringify(payload.variants || []),
    p_total_qty: payload.total_qty || 0,
    p_due_date: dueDate,
    p_notes: payload.notes?.trim() || null,
    p_order_date: orderDate,
  });
  if (error) {
    if (isMissingOrderDateSchemaError(error)) {
      throw new Error(
        'Database migration 20261210000000_add_order_date_and_mandatory_due_date.sql is required before creating orders.'
      );
    }
    throw error;
  }
  return data as ProductionOrder;
}

export async function createMultipleProductionOrders(
  payloads: Array<Parameters<typeof createProductionOrder>[0]>,
  onProgress?: (index: number, total: number, item: Parameters<typeof createProductionOrder>[0]) => void
): Promise<{
  succeeded: ProductionOrder[];
  failed: Array<{ payload: Parameters<typeof createProductionOrder>[0]; error: string; index: number }>;
}> {
  const succeeded: ProductionOrder[] = [];
  const failed: Array<{ payload: Parameters<typeof createProductionOrder>[0]; error: string; index: number }> = [];

  for (let i = 0; i < payloads.length; i++) {
    const payload = payloads[i];
    onProgress?.(i, payloads.length, payload);
    try {
      const order = await createProductionOrder(payload);
      succeeded.push(order);
    } catch (err) {
      failed.push({
        payload,
        error: getErrorMessage(err, 'Failed to create order'),
        index: i,
      });
    }
  }

  return { succeeded, failed };
}

export async function updateProductionOrder(
  id: string,
  payload: Partial<Omit<ProductionOrder, 'id' | 'order_no' | 'created_at'>>,
  options?: { syncPendingBomQty?: boolean }
): Promise<ProductionOrder> {
  const normalized: Partial<Omit<ProductionOrder, 'id' | 'order_no' | 'created_at'>> = {
    ...payload,
  };
  if (typeof payload.product_name === 'string') {
    const trimmedName = payload.product_name.trim();
    if (!trimmedName) {
      throw new Error('Product name is required.');
    }
    normalized.product_name = trimmedName;
  }
  if (payload.notes !== undefined) {
    normalized.notes = payload.notes?.trim() || null;
  }
  if (payload.order_date !== undefined) {
    const trimmedOrderDate = (payload.order_date ?? '').trim();
    if (!trimmedOrderDate || !isValidIsoDateString(trimmedOrderDate)) {
      throw new Error('Order date must be a valid date.');
    }
    normalized.order_date = trimmedOrderDate;
  }
  if (payload.due_date !== undefined) {
    const trimmedDueDate = (payload.due_date ?? '').trim();
    if (!trimmedDueDate) {
      normalized.due_date = null;
    } else {
      if (!isValidIsoDateString(trimmedDueDate)) {
        throw new Error('Target due date must be a valid date.');
      }
      if (normalized.order_date && trimmedDueDate < normalized.order_date) {
        throw new Error('Target due date cannot be earlier than order date.');
      }
      normalized.due_date = trimmedDueDate;
    }
  }

  // Validate date ordering on partial updates where only order_date or only due_date was sent
  const needsCrossDateCheck =
    (normalized.order_date !== undefined && normalized.due_date === undefined) ||
    (typeof normalized.due_date === 'string' && normalized.order_date === undefined);

  if (needsCrossDateCheck) {
    const { data: existingDates, error: fetchDatesErr } = await supabase
      .from('production_orders')
      .select('order_date, due_date')
      .eq('id', id)
      .maybeSingle();

    if (fetchDatesErr) {
      if (isMissingOrderDateSchemaError(fetchDatesErr)) {
        if (normalized.order_date !== undefined) {
          throw new Error(
            'Database migration 20261210000000_add_order_date_and_mandatory_due_date.sql is required before updating order dates.'
          );
        }
      } else {
        throw fetchDatesErr;
      }
    } else if (existingDates) {
      const existingRow = existingDates as { order_date?: string | null; due_date?: string | null };
      const effectiveOrderDate = normalized.order_date ?? existingRow.order_date ?? null;
      const effectiveDueDate =
        normalized.due_date !== undefined ? normalized.due_date : (existingRow.due_date ?? null);
      if (effectiveOrderDate && effectiveDueDate && effectiveDueDate < effectiveOrderDate) {
        throw new Error('Target due date cannot be earlier than order date.');
      }
    }
  }

  const { data, error } = await supabase
    .from('production_orders')
    .update(normalized)
    .eq('id', id)
    .select()
    .single();
  if (error) {
    if (isMissingOrderDateSchemaError(error)) {
      throw new Error(
        'Database migration 20261210000000_add_order_date_and_mandatory_due_date.sql is required before updating order dates.'
      );
    }
    const errMsg = typeof (error as { message?: unknown }).message === 'string'
      ? (error as { message: string }).message
      : '';
    if (errMsg.includes('production_orders_due_date_after_order_date_check')) {
      throw new Error('Target due date cannot be earlier than order date.');
    }
    throw error;
  }

  if (options?.syncPendingBomQty && typeof normalized.total_qty === 'number' && normalized.total_qty >= 1) {
    const { error: bomSyncErr } = await supabase
      .from('material_allocations')
      .update({ qty: normalized.total_qty })
      .eq('order_id', id)
      .eq('status', 'pending');
    if (bomSyncErr) throw bomSyncErr;
  }

  return data as ProductionOrder;
}

export async function completeProductionOrder(id: string): Promise<ProductionOrder> {
  const { data, error } = await supabase
    .from('production_orders')
    .update({ status: 'completed', completed_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data as ProductionOrder;
}

export async function cancelProductionOrder(id: string): Promise<ProductionOrder> {
  const { data, error } = await supabase
    .from('production_orders')
    .update({ status: 'cancelled', completed_at: null })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data as ProductionOrder;
}

export async function reopenProductionOrder(id: string): Promise<ProductionOrder> {
  const { data, error } = await supabase.rpc('reopen_production_order_rpc', {
    p_order_id: id,
  });
  if (error) throw error;
  return data as ProductionOrder;
}

export async function deleteProductionOrder(id: string): Promise<void> {
  const { error } = await supabase.from('production_orders').delete().eq('id', id);
  if (error) {
    if ((error as { code?: string }).code === '23503') {
      throw new Error(
        'Cannot delete order with coating ledger history — cancel or archive it instead.'
      );
    }
    throw error;
  }
}

// --------------- MATERIAL ALLOCATIONS ---------------

function isMissingPrintingDetailsColumnError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: unknown; message?: unknown };
  const code = typeof errObj.code === 'string' ? errObj.code : '';
  const msg = typeof errObj.message === 'string' ? errObj.message : '';
  return (
    (code === 'PGRST204' || code === '42703') &&
    msg.includes('printing_details')
  );
}

export async function updateMaterialAllocation(
  id: string,
  payload: Partial<Omit<MaterialAllocation, 'id' | 'order_id' | 'created_at'>>,
  options?: { expectedUpdatedAt?: string | null }
): Promise<MaterialAllocation> {
  const body = { ...payload };
  if (body.printing_details !== undefined) {
    body.printing_details = normalizePrintingDetails(body.printing_details);
  }

  if (options?.expectedUpdatedAt) {
    const { data, error } = await supabase
      .from('material_allocations')
      .update(body)
      .eq('id', id)
      .eq('updated_at', options.expectedUpdatedAt)
      .select()
      .maybeSingle();

    if (error) {
      if (isMissingPrintingDetailsColumnError(error)) {
        throw new Error(
          'Database migration 20261209000000_add_printing_details_to_allocations.sql is required before saving structured printing details.'
        );
      }
      if (!isMissingUpdatedAtColumnError(error)) {
        throw error;
      }
      // Fallback if updated_at migration is pending
    } else {
      if (!data) {
        throw new OptimisticConcurrencyError();
      }
      return data as MaterialAllocation;
    }
  }

  const { data, error } = await supabase
    .from('material_allocations')
    .update(body)
    .eq('id', id)
    .select()
    .single();
  if (error) {
    if (isMissingPrintingDetailsColumnError(error)) {
      throw new Error(
        'Database migration 20261209000000_add_printing_details_to_allocations.sql is required before saving structured printing details.'
      );
    }
    throw error;
  }
  return data as MaterialAllocation;
}

export async function fetchMaterialAllocationById(
  id: string
): Promise<MaterialAllocationWithVendorRelations | null> {
  const { data, error } = await supabase
    .from('material_allocations')
    .select(`
      *,
      inward_batch:inward_batches!inward_batch_id(id, batch_no, location),
      stock_item:items(*),
      vendor:suppliers(*)
    `)
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return (data as MaterialAllocationWithVendorRelations | null) ?? null;
}

export async function markAllocationReceived(
  id: string,
  options?: {
    stockItemId?: string | null;
    qtyReceived?: number | null;
    vendorId?: string | null;
    location?: string;
    inwardBatchId?: string | null;
  }
): Promise<{
  success: boolean;
  qty_received?: number;
  batch_no?: string;
  inward_batch_id?: string;
  receipt_id?: string;
  stock_warning?: string | null;
  order_status?: string;
  updated_at?: string;
}> {
  const { data, error } = await supabase.rpc('receive_material_allocation_rpc', {
    p_allocation_id: id,
    p_stock_item_id: options?.stockItemId || null,
    p_qty_received: options?.qtyReceived || null,
    p_vendor_id: options?.vendorId || null,
    p_location: options?.location || null,
    p_inward_batch_id: options?.inwardBatchId || null,
  });
  if (error) throw error;

  invalidateCache('batches');
  invalidateCache('item_stock_receipts');
  invalidateCache('location_stock');
  return data;
}

export async function revertAllocationToPending(id: string): Promise<{
  success: boolean;
  allocation_id: string;
  status: string;
  order_status?: string;
  updated_at?: string;
}> {
  const { data, error } = await supabase.rpc('revert_material_allocation_rpc', {
    p_allocation_id: id,
  });
  if (error) throw error;

  invalidateCache('batches');
  invalidateCache('item_stock_receipts');
  invalidateCache('location_stock');
  return data;
}

export async function setAllocationNotApplicable(
  id: string,
  notApplicable = true
): Promise<{
  success: boolean;
  allocation_id: string;
  status: 'pending' | 'not_applicable';
  order_status?: string;
  updated_at?: string;
}> {
  const { data, error } = await supabase.rpc('set_allocation_not_applicable_rpc', {
    p_allocation_id: id,
    p_not_applicable: notApplicable,
  });
  if (error) {
    const errObj = error as { code?: unknown; message?: unknown };
    const code = typeof errObj.code === 'string' ? errObj.code : '';
    const msg = typeof errObj.message === 'string' ? errObj.message : '';
    if (
      code === 'PGRST202' ||
      code === '42883' ||
      msg.includes('set_allocation_not_applicable_rpc')
    ) {
      throw new Error(
        'Database migration 20261212000000_add_not_applicable_to_allocations.sql is required before marking components Not Applicable.'
      );
    }
    throw error;
  }
  return data;
}

export async function batchMarkAllocationsReceived(
  allocationIds: string[],
  location?: string,
  skuMappings?: Record<string, string>
): Promise<{
  success: boolean;
  received_count: number;
  batch_numbers: string[];
  allocations: Array<{
    allocation_id: string;
    qty_received?: number;
    inward_batch_id?: string;
    batch_no?: string;
    receipt_id?: string;
    component_name?: string;
    order_status?: string;
    updated_at?: string;
  }>;
}> {
  if (!allocationIds || allocationIds.length === 0) {
    return { success: true, received_count: 0, batch_numbers: [], allocations: [] };
  }
  const { data, error } = await supabase.rpc('batch_receive_material_allocations_rpc', {
    p_allocation_ids: allocationIds,
    p_location: location || null,
    p_sku_mappings: skuMappings ?? {},
  });
  if (error) throw error;

  invalidateCache('batches');
  invalidateCache('item_stock_receipts');
  invalidateCache('location_stock');
  return data;
}

export async function batchRevertAllocationsToPending(
  allocationIds: string[]
): Promise<{
  success: boolean;
  reverted_count: number;
  allocations?: Array<{
    allocation_id: string;
    order_status?: string;
    updated_at?: string;
  }>;
}> {
  if (!allocationIds || allocationIds.length === 0) {
    return { success: true, reverted_count: 0 };
  }
  const { data, error } = await supabase.rpc('batch_revert_material_allocations_rpc', {
    p_allocation_ids: allocationIds,
  });
  if (error) throw error;

  invalidateCache('batches');
  invalidateCache('item_stock_receipts');
  invalidateCache('location_stock');
  return data;
}

export async function fetchRecentlyReceivedAllocations(
  sourceFilter: 'vendor' | 'stock' | 'all' = 'vendor',
  limit = 50
): Promise<MaterialAllocationWithVendorRelations[]> {
  // Plan v14 Fix: Filters are applied BEFORE order and limit chaining
  let query = supabase
    .from('material_allocations')
    .select(`
      *,
      order:production_orders(*, client:clients(*)),
      vendor:suppliers(*),
      stock_item:items(*),
      inward_batch:inward_batches!inward_batch_id(id, batch_no, location)
    `)
    .eq('status', 'received');

  if (sourceFilter !== 'all') {
    query = query.eq('source', sourceFilter);
  }

  const { data, error } = await query
    .order('received_at', { ascending: false })
    .limit(limit);

  if (error) throw error;

  return (data ?? []).map((row: Record<string, unknown>) => ({
    ...row,
    client: (row.order as { client?: Client | null } | undefined)?.client || null,
  })) as MaterialAllocationWithVendorRelations[];
}

export async function deleteAllocation(id: string): Promise<void> {
  const { error } = await supabase.from('material_allocations').delete().eq('id', id);
  if (error) throw error;
}

export async function addAllocationRow(payload: {
  order_id: string;
  component_name: string;
  sort_order?: number;
  source?: 'vendor' | 'stock';
  qty?: number;
  description?: string | null;
  printing_details?: PrintingBottleEntry[];
  location?: string | null;
  stock_item_id?: string | null;
  vendor_id?: string | null;
}): Promise<MaterialAllocation> {
  const insertBody: Record<string, unknown> = {
    order_id: payload.order_id,
    component_name: payload.component_name.trim(),
    sort_order: payload.sort_order ?? 99,
    source: payload.source || 'vendor',
    status: 'pending',
    qty: payload.qty ?? 0,
    description: payload.description?.trim() || null,
    location: payload.location?.trim() || 'Raw Stock Bay A',
    stock_item_id: payload.stock_item_id || null,
    vendor_id: payload.vendor_id || null,
  };
  const normalizedPrinting = normalizePrintingDetails(payload.printing_details);
  if (normalizedPrinting.length > 0) {
    insertBody.printing_details = normalizedPrinting;
  }
  const { data, error } = await supabase
    .from('material_allocations')
    .insert(insertBody)
    .select()
    .single();
  if (error) throw error;
  return data as MaterialAllocation;
}

// --------------- VENDOR PENDING BOARD ---------------

export async function fetchVendorPendingList(): Promise<MaterialAllocationWithVendorRelations[]> {
  const { data, error } = await supabase
    .from('material_allocations')
    .select(`
      *,
      order:production_orders!inner(*, client:clients(*)),
      vendor:suppliers(*),
      stock_item:items(*),
      inward_batch:inward_batches!inward_batch_id(id, batch_no, location)
    `)
    .eq('status', 'pending')
    .eq('source', 'vendor')
    .in('order.status', ['planning', 'in_progress'])
    .order('sort_order');
  if (error) throw error;

  const enriched = (data ?? [])
    .filter((row: Record<string, unknown>) => {
      const ordStatus = (row.order as { status?: string } | undefined)?.status;
      return ordStatus === 'planning' || ordStatus === 'in_progress';
    })
    .map((row: Record<string, unknown>) => ({
      ...row,
      client: (row.order as { client?: Client | null } | undefined)?.client || null,
    })) as MaterialAllocationWithVendorRelations[];

  return enriched;
}

// --------------- WAREHOUSE STOCK & BOTTLE BATCH PICKER ---------------

export async function fetchUnassignedBottleBatches(itemId: string): Promise<InwardBatch[]> {
  if (!itemId) return [];
  const { data, error } = await supabase
    .from('inward_batches')
    .select('*')
    .eq('item_id', itemId)
    .is('order_id', null)
    .order('received_on', { ascending: true });

  if (error) throw error;
  const candidates = (data ?? []) as InwardBatch[];
  if (candidates.length === 0) return [];

  const candidateIds = candidates.map((b) => b.id);
  const [movesRes, dispRes, allocOutRes, allocInRes] = await Promise.all([
    supabase.from('stage_movements').select('batch_id').in('batch_id', candidateIds),
    supabase.from('dispatches').select('batch_id').in('batch_id', candidateIds),
    supabase.from('batch_allocations').select('source_batch_id').in('source_batch_id', candidateIds),
    supabase.from('batch_allocations').select('destination_batch_id').in('destination_batch_id', candidateIds),
  ]);

  const busyIds = new Set<string>();
  for (const r of (movesRes.data ?? []) as Array<{ batch_id: string }>) busyIds.add(r.batch_id);
  for (const r of (dispRes.data ?? []) as Array<{ batch_id: string }>) busyIds.add(r.batch_id);
  for (const r of (allocOutRes.data ?? []) as Array<{ source_batch_id: string }>) busyIds.add(r.source_batch_id);
  for (const r of (allocInRes.data ?? []) as Array<{ destination_batch_id: string }>) busyIds.add(r.destination_batch_id);

  return candidates.filter((b) => !busyIds.has(b.id));
}

export async function fetchOrderReservedStock(): Promise<OrderReservedStockRow[]> {
  try {
    const { data, error } = await supabase
      .from('v_order_reserved_stock')
      .select('item_id, order_reserved_qty, reserved_order_count');
    if (error) return [];
    return (data ?? []) as OrderReservedStockRow[];
  } catch {
    return [];
  }
}

// --------------- ORDER HISTORY ---------------

const COMPLETED_ORDER_CHUNK_SIZE = 40;

function isMissingBatchDetailsError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: unknown; message?: unknown };
  const code = typeof errObj.code === 'string' ? errObj.code : '';
  const msg = typeof errObj.message === 'string' ? errObj.message : '';
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    (msg.includes('order_batch_details') && (msg.includes('Could not find') || msg.includes('does not exist')))
  );
}

export async function fetchCompletedOrders(limit = 100): Promise<UnifiedProductionOrder[]> {
  const { data: ordersData, error } = await supabase
    .from('production_orders')
    .select('*, client:clients(*)')
    .eq('status', 'completed')
    .order('completed_at', { ascending: false })
    .limit(limit);
  if (error) throw error;

  const completedOrders = (ordersData ?? []) as Array<ProductionOrder & { client: Client | null }>;
  if (completedOrders.length === 0) return [];

  const orderIds = completedOrders.map((o) => o.id);
  const allocsByOrder = new Map<string, MaterialAllocation[]>();
  const stepsByOrder = new Map<string, OrderFollowUpStep[]>();
  const batchesByOrder = new Map<string, OrderBatchDetail[]>();

  const chunks: string[][] = [];
  for (let i = 0; i < orderIds.length; i += COMPLETED_ORDER_CHUNK_SIZE) {
    chunks.push(orderIds.slice(i, i + COMPLETED_ORDER_CHUNK_SIZE));
  }

  const chunkResults = await Promise.all(
    chunks.map(async (chunk) => {
      const [allocRes, stepsRes, batchRes] = await Promise.all([
        supabase
          .from('material_allocations')
          .select('*, inward_batch:inward_batches!inward_batch_id(id, batch_no, location), stock_item:items(*), vendor:suppliers(*)')
          .in('order_id', chunk)
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true }),
        supabase
          .from('order_follow_up_steps')
          .select('*')
          .in('order_id', chunk)
          .order('sort_order', { ascending: true }),
        supabase
          .from('order_batch_details')
          .select('*')
          .in('order_id', chunk)
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true }),
      ]);

      if (allocRes.error) throw allocRes.error;
      if (stepsRes.error) throw stepsRes.error;
      if (batchRes.error && !isMissingBatchDetailsError(batchRes.error)) {
        throw batchRes.error;
      }

      return {
        allocs: (allocRes.data ?? []) as MaterialAllocation[],
        steps: (stepsRes.data ?? []) as OrderFollowUpStep[],
        batches: !batchRes.error ? ((batchRes.data ?? []) as OrderBatchDetail[]) : [],
      };
    })
  );

  for (const res of chunkResults) {
    for (const alloc of res.allocs) {
      const list = allocsByOrder.get(alloc.order_id);
      if (list) list.push(alloc);
      else allocsByOrder.set(alloc.order_id, [alloc]);
    }
    for (const step of res.steps) {
      const list = stepsByOrder.get(step.order_id);
      if (list) list.push(step);
      else stepsByOrder.set(step.order_id, [step]);
    }
    for (const bd of res.batches) {
      const list = batchesByOrder.get(bd.order_id);
      if (list) list.push(bd);
      else batchesByOrder.set(bd.order_id, [bd]);
    }
  }

  return completedOrders.map((order) => ({
    ...order,
    material_allocations: sortAllocations(allocsByOrder.get(order.id) ?? []),
    follow_up_steps: sortFollowUpSteps(stepsByOrder.get(order.id) ?? []),
    batch_details: sortBatchDetails(batchesByOrder.get(order.id) ?? []),
  }));
}

// --------------- SECTION 6 BATCH DETAILS ---------------

function normalizeBatchVariantsPayload(variants: OrderBatchDetailVariant[]): {
  variants: OrderBatchDetailVariant[];
  total_qty: number;
} {
  if (!Array.isArray(variants) || variants.length === 0) {
    throw new Error('Add at least one variant and quantity entry.');
  }
  const normalized: OrderBatchDetailVariant[] = [];
  let totalQty = 0;
  for (const row of variants) {
    const variant = (row?.variant ?? '').trim();
    const qty = Number(row?.qty);
    if (!variant || variant.length > 60) {
      throw new Error('Each variant label must be between 1 and 60 characters.');
    }
    if (!Number.isInteger(qty) || qty < 1) {
      throw new Error(`Variant "${variant}" quantity must be a whole number of at least 1.`);
    }
    normalized.push({ variant, qty });
    totalQty += qty;
  }
  return { variants: normalized, total_qty: totalQty };
}

function normalizeBatchVariantsName(value?: string | null): string | null {
  const trimmed = value?.trim() || null;
  if (trimmed && trimmed.length > 120) {
    throw new Error('Variants name cannot exceed 120 characters.');
  }
  return trimmed;
}

export async function addOrderBatchDetail(payload: {
  order_id: string;
  fragrance_name: string;
  party_name?: string | null;
  variants: OrderBatchDetailVariant[];
  sort_order?: number;
}): Promise<OrderBatchDetail> {
  const fragranceName = payload.fragrance_name.trim();
  if (!fragranceName || fragranceName.length > 120) {
    throw new Error('Fragrance name must be between 1 and 120 characters.');
  }
  const partyName = normalizeBatchVariantsName(payload.party_name);
  const { variants, total_qty } = normalizeBatchVariantsPayload(payload.variants);

  const { data, error } = await supabase
    .from('order_batch_details')
    .insert({
      order_id: payload.order_id,
      sort_order: payload.sort_order ?? 1,
      fragrance_name: fragranceName,
      party_name: partyName,
      variants,
      total_qty,
    })
    .select()
    .single();
  if (error) throw error;
  return data as OrderBatchDetail;
}

export async function updateOrderBatchDetail(
  id: string,
  payload: Partial<Pick<OrderBatchDetail, 'fragrance_name' | 'party_name' | 'variants' | 'sort_order'>>,
  options?: { expectedUpdatedAt?: string | null }
): Promise<OrderBatchDetail> {
  const updateBody: Record<string, unknown> = {};

  if (payload.fragrance_name !== undefined) {
    const trimmed = payload.fragrance_name.trim();
    if (!trimmed || trimmed.length > 120) {
      throw new Error('Fragrance name must be between 1 and 120 characters.');
    }
    updateBody.fragrance_name = trimmed;
  }

  if (payload.party_name !== undefined) {
    updateBody.party_name = normalizeBatchVariantsName(payload.party_name);
  }

  if (payload.variants !== undefined) {
    const { variants, total_qty } = normalizeBatchVariantsPayload(payload.variants);
    updateBody.variants = variants;
    updateBody.total_qty = total_qty;
  }

  if (payload.sort_order !== undefined) {
    updateBody.sort_order = payload.sort_order;
  }

  if (Object.keys(updateBody).length === 0) {
    throw new Error('No batch detail changes provided.');
  }

  if (options?.expectedUpdatedAt) {
    const { data, error } = await supabase
      .from('order_batch_details')
      .update(updateBody)
      .eq('id', id)
      .eq('updated_at', options.expectedUpdatedAt)
      .select()
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      throw new OptimisticConcurrencyError();
    }
    return data as OrderBatchDetail;
  }

  const { data, error } = await supabase
    .from('order_batch_details')
    .update(updateBody)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data as OrderBatchDetail;
}

export async function fetchOrderBatchDetailById(id: string): Promise<OrderBatchDetail | null> {
  const { data, error } = await supabase
    .from('order_batch_details')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return (data as OrderBatchDetail | null) ?? null;
}

export async function deleteOrderBatchDetail(id: string): Promise<void> {
  const { error } = await supabase.from('order_batch_details').delete().eq('id', id);
  if (error) throw error;
}

export async function repeatOrder(sourceOrderId: string): Promise<ProductionOrder> {
  const { data, error } = await supabase.rpc('repeat_production_order', {
    p_source_order_id: sourceOrderId,
  });
  if (error) throw error;
  return data as ProductionOrder;
}
