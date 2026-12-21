import {
  batchMarkAllocationsReceived,
  batchRevertAllocationsToPending,
  markAllocationReceived,
  revertAllocationToPending,
  setAllocationNotApplicable,
} from '@/lib/queries';
import type {
  MaterialAllocation,
  MaterialAllocationWithVendorRelations,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { getErrorMessage } from '@/lib/utils';
import { isServiceComponent } from './orderBomUtils';
import type {
  AllocationDraftOverride,
  OrdersMutationRuntime,
  ReceiveModalTarget,
} from './ordersStoreTypes';

function guardReceiveAccess(
  runtime: OrdersMutationRuntime,
  alloc: MaterialAllocation,
  order: UnifiedProductionOrder | null,
  permissionMessage: string,
  archivedMessage: string
): boolean {
  const canReceiveThis =
    runtime.canEditOrders() || (alloc.source === 'stock' && runtime.canAllocateStockBom());
  if (!canReceiveThis) {
    runtime.toast.error(permissionMessage);
    return false;
  }
  if (order && (order.status === 'completed' || order.status === 'cancelled')) {
    runtime.toast.error(archivedMessage);
    return false;
  }
  return true;
}

function buildPendingAllocationPatch(updatedAt?: string): Partial<MaterialAllocation> {
  return {
    status: 'pending',
    received_at: null,
    qty_received: null,
    inward_batch_id: null,
    receipt_id: null,
    inward_batch: null,
    ...(updatedAt !== undefined ? { updated_at: updatedAt } : {}),
  };
}

function buildBatchSummary(
  isService: boolean,
  inwardBatchId: string | null | undefined,
  batchNo: string | null | undefined,
  location: string,
  fallbackBatch: MaterialAllocation['inward_batch'] = null
) {
  if (isService) return null;
  if (inwardBatchId) {
    return {
      id: inwardBatchId,
      batch_no: batchNo || 'BAT-LOT',
      location,
    };
  }
  return fallbackBatch ?? null;
}

function buildReceivedAllocationPatch(params: {
  isService: boolean;
  receivedAt: string;
  plannedQty: number;
  actualQty: number;
  stockItemId: string | null;
  vendorId: string | null;
  location: string;
  inwardBatchId: string | null;
  receiptId: string | null;
  inwardBatch: MaterialAllocation['inward_batch'];
  updatedAt?: string;
}): Partial<MaterialAllocation> {
  return {
    status: 'received',
    received_at: params.receivedAt,
    qty: params.plannedQty,
    qty_received: params.actualQty,
    stock_item_id: params.stockItemId,
    vendor_id: params.vendorId,
    location: params.location,
    inward_batch_id: params.isService ? null : params.inwardBatchId,
    receipt_id: params.isService ? null : params.receiptId,
    inward_batch: params.inwardBatch,
    ...(params.updatedAt !== undefined ? { updated_at: params.updatedAt } : {}),
  };
}

function createUndoAction(
  runtime: OrdersMutationRuntime,
  mutationIds: Array<string | null | undefined>,
  onUndo: () => Promise<void>
) {
  if (!runtime.canReverseAllocation()) return undefined;
  return {
    action: {
      label: 'UNDO',
      onClick: () => {
        void (async () => {
          const undoRelease = runtime.beginMutation(mutationIds);
          try {
            await onUndo();
          } finally {
            undoRelease();
          }
        })();
      },
    },
  };
}

export function buildReceiveModalTarget(
  flushed: MaterialAllocation,
  order: UnifiedProductionOrder | null,
  runtime: Pick<OrdersMutationRuntime, 'getItems'>
): ReceiveModalTarget {
  const searchTarget = (flushed.description || flushed.component_name).trim().toLowerCase();
  const exactMatch = !flushed.stock_item_id
    ? runtime.getItems().find((i) => i.name.trim().toLowerCase() === searchTarget)
    : undefined;

  return {
    alloc: {
      ...flushed,
      order,
      client: order?.client ?? null,
    },
    order,
    initialSkuId: flushed.stock_item_id || exactMatch?.id || '',
    initialQty: flushed.qty || order?.total_qty || 1,
    initialLocation: flushed.location || 'Raw Stock Bay A',
    initialVendorId: flushed.vendor_id || '',
  };
}

export async function executeAllocationReceiveWorkflow(
  runtime: OrdersMutationRuntime,
  alloc: MaterialAllocation,
  order: UnifiedProductionOrder | null,
  options?: {
    stockItemId?: string | null;
    qtyReceived?: number | null;
    vendorId?: string | null;
    location?: string;
    inwardBatchId?: string | null;
  }
): Promise<boolean> {
  if (
    !guardReceiveAccess(
      runtime,
      alloc,
      order,
      'Permission denied: You do not have permission to receive components.',
      `Cannot receive components for archived order ${order?.order_no ?? ''}.`
    )
  ) {
    return false;
  }

  const release = runtime.beginMutation([alloc.id, order?.id]);
  const isService = isServiceComponent(alloc.component_name);
  const effectiveLocation = options?.location?.trim() || alloc.location || 'Raw Stock Bay A';
  const effectiveQty = options?.qtyReceived ?? (alloc.qty || order?.total_qty || 1);
  const effectiveStockItemId = isService ? null : (options?.stockItemId ?? alloc.stock_item_id);
  const effectiveVendorId =
    alloc.source === 'stock' ? null : (options?.vendorId ?? alloc.vendor_id);

  try {
    if (runtime.isOffline()) {
      throw new Error('Workstation is offline. Reconnect before inwarding stock.');
    }

    const res = await markAllocationReceived(alloc.id, {
      stockItemId: effectiveStockItemId,
      qtyReceived: effectiveQty,
      vendorId: effectiveVendorId,
      location: effectiveLocation,
      inwardBatchId: options?.inwardBatchId ?? null,
    });

    if (!runtime.isMounted()) return false;
    runtime.markLocalIds([alloc.id, order?.id]);

    const actualReceivedQty = res.qty_received ?? effectiveQty;
    const preservedPlannedQty = alloc.qty && alloc.qty > 0 ? alloc.qty : actualReceivedQty;
    const nextStatus = (res.order_status as UnifiedProductionOrder['status']) || order?.status;
    const batchSummary = buildBatchSummary(
      isService,
      res.inward_batch_id,
      res.batch_no,
      effectiveLocation
    );

    const receivedPatch = buildReceivedAllocationPatch({
      isService,
      receivedAt: new Date().toISOString(),
      plannedQty: preservedPlannedQty,
      actualQty: actualReceivedQty,
      stockItemId: effectiveStockItemId ?? null,
      vendorId: effectiveVendorId ?? null,
      location: effectiveLocation,
      inwardBatchId: res.inward_batch_id || null,
      receiptId: res.receipt_id || null,
      inwardBatch: batchSummary,
      updatedAt: res.updated_at,
    });

    runtime.patchAllocation(alloc.id, receivedPatch, nextStatus);

    const supplierMap = new Map(runtime.getSuppliers().map((s) => [s.id, s]));
    const itemMap = new Map(runtime.getItems().map((i) => [i.id, i]));
    runtime.prependRecentlyReceived([
      {
        ...alloc,
        ...receivedPatch,
        order: order ? { ...order, status: nextStatus || order.status } : null,
        client: order?.client ?? null,
        vendor: effectiveVendorId ? supplierMap.get(effectiveVendorId) ?? null : null,
        stock_item: effectiveStockItemId ? itemMap.get(effectiveStockItemId) ?? null : null,
      },
    ]);

    const undoAction = createUndoAction(runtime, [alloc.id, order?.id], async () => {
      try {
        const revRes = await revertAllocationToPending(alloc.id);
        if (!runtime.isMounted()) return;
        runtime.markLocalIds([alloc.id, order?.id]);
        runtime.toast.success(`Reverted ${alloc.component_name} back to pending`);
        runtime.patchAllocation(
          alloc.id,
          buildPendingAllocationPatch(revRes.updated_at),
          (revRes.order_status as UnifiedProductionOrder['status']) || undefined
        );
        runtime.removeRecentlyReceived((p) => p.id === alloc.id);
      } catch (revErr) {
        if (!runtime.isMounted()) return;
        runtime.toast.error(getErrorMessage(revErr, 'Failed to revert component'));
      }
    });

    const batchNote = res.batch_no ? ` (${res.batch_no})` : '';
    const isStockNonBottle =
      !isService && alloc.source === 'stock' && !res.inward_batch_id && !res.receipt_id;
    runtime.toast.success(
      isService
        ? `Marked ${alloc.component_name} done for ${order?.order_no || 'order'} (uses order bottles — no duplicate inward).`
        : isStockNonBottle
        ? `Stock verified for ${alloc.component_name} on ${order?.order_no || 'order'} (consumed on floor move).`
        : `Inwarded ${alloc.component_name}${batchNote} for ${order?.order_no || 'order'}!`,
      undoAction
    );
    if (res.stock_warning) {
      runtime.toast.warning(res.stock_warning);
    }

    return true;
  } catch (err) {
    runtime.toast.error(getErrorMessage(err, 'Failed to receive and inward component'));
    return false;
  } finally {
    release();
  }
}

export async function executeAllocationRevertWorkflow(
  runtime: OrdersMutationRuntime,
  alloc: MaterialAllocation,
  orderStatus?: UnifiedProductionOrder['status']
): Promise<boolean> {
  if (!runtime.canReverseAllocation()) {
    runtime.toast.error(
      'Permission denied: Only Admin and Inventory Controller can revert received allocations.'
    );
    return false;
  }
  if (orderStatus === 'completed' || orderStatus === 'cancelled') {
    runtime.toast.error('Cannot revert allocations on completed or cancelled orders.');
    return false;
  }

  const release = runtime.beginMutation([alloc.id, alloc.order_id]);

  try {
    if (runtime.isOffline()) {
      throw new Error('Workstation is offline. Reconnect before reverting allocations.');
    }

    const res = await revertAllocationToPending(alloc.id);
    if (!runtime.isMounted()) return false;
    runtime.markLocalIds([alloc.id, alloc.order_id]);

    runtime.patchAllocation(
      alloc.id,
      buildPendingAllocationPatch(res.updated_at),
      (res.order_status as UnifiedProductionOrder['status']) || undefined
    );
    runtime.removeRecentlyReceived((p) => p.id === alloc.id);
    runtime.toast.info(`Reverted ${alloc.component_name} back to pending`);
    return true;
  } catch (err) {
    runtime.toast.error(getErrorMessage(err, 'Failed to revert component'));
    return false;
  } finally {
    release();
  }
}

export async function initiateAllocationReceiveWorkflow(
  runtime: OrdersMutationRuntime,
  flushDrafts: (
    alloc: MaterialAllocation,
    drafts?: AllocationDraftOverride
  ) => Promise<{ ok: boolean; alloc: MaterialAllocation }>,
  setReceiveModalTarget: (target: ReceiveModalTarget | null) => void,
  params: {
    alloc: MaterialAllocation;
    order: UnifiedProductionOrder | null;
    drafts?: AllocationDraftOverride;
    forceModal: boolean;
  }
): Promise<void> {
  const { alloc, order, drafts, forceModal } = params;
  if (
    !guardReceiveAccess(
      runtime,
      alloc,
      order,
      forceModal
        ? 'Permission denied: You do not have permission to receive components.'
        : 'Permission denied: You do not have permission to mark components received.',
      `Order ${order?.order_no ?? ''} is ${order?.status ?? ''} and locked.`
    )
  ) {
    return;
  }

  const { ok, alloc: flushed } = runtime.canEditOrders()
    ? await flushDrafts(alloc, drafts)
    : { ok: true, alloc };
  if (!ok) return;

  if (!forceModal) {
    const isService = isServiceComponent(flushed.component_name);
    if (isService) {
      await executeAllocationReceiveWorkflow(runtime, flushed, order, {
        stockItemId: null,
        qtyReceived: flushed.qty || order?.total_qty || 1,
        location: flushed.location || 'Raw Stock Bay A',
        vendorId: flushed.vendor_id,
      });
      return;
    }

    const linkedItem = flushed.stock_item_id
      ? runtime.getItems().find((i) => i.id === flushed.stock_item_id)
      : undefined;
    const isStockBottle =
      flushed.source === 'stock' &&
      (flushed.component_name.toLowerCase().includes('bottle') ||
        Boolean(linkedItem?.category?.toLowerCase().includes('bottle')) ||
        Boolean(linkedItem?.category?.toLowerCase().includes('glass')));

    if (flushed.stock_item_id && !isStockBottle) {
      await executeAllocationReceiveWorkflow(runtime, flushed, order, {
        stockItemId: flushed.stock_item_id,
        qtyReceived: flushed.qty || order?.total_qty || 1,
        location: flushed.location || 'Raw Stock Bay A',
        vendorId: flushed.vendor_id,
      });
      return;
    }
  }

  setReceiveModalTarget(buildReceiveModalTarget(flushed, order, runtime));
}

export async function executeBulkVendorReceiveWorkflow(
  runtime: OrdersMutationRuntime,
  vendor: Supplier,
  targetItems: MaterialAllocationWithVendorRelations[],
  skuMappings: Record<string, string>,
  location?: string
): Promise<boolean> {
  if (!runtime.canEditOrders()) {
    runtime.toast.error(
      'Permission denied: You do not have permission to bulk receive components.'
    );
    return false;
  }

  const mutationIds = targetItems.flatMap((ti) => [ti.id, ti.order_id]);
  const release = runtime.beginMutation(mutationIds);

  try {
    if (runtime.isOffline()) {
      throw new Error('Workstation is offline. Reconnect before bulk inwarding stock.');
    }

    const sanitizedMappings: Record<string, string> = {};
    for (const item of targetItems) {
      if (isServiceComponent(item.component_name)) continue;
      const selectedSku = skuMappings[item.id];
      if (selectedSku) {
        sanitizedMappings[item.id] = selectedSku;
      }
    }

    const ids = targetItems.map((i) => i.id);
    const result = await batchMarkAllocationsReceived(ids, location, sanitizedMappings);

    if (!runtime.isMounted()) return false;
    runtime.markLocalIds(mutationIds);

    const allocResultMap = new Map(
      (result.allocations || []).map((a) => [a.allocation_id, a])
    );
    const itemMap = new Map(runtime.getItems().map((i) => [i.id, i]));
    const effectiveLoc = location?.trim() || 'Raw Stock Bay A';
    const receivedAt = new Date().toISOString();

    const enrichedRecent: MaterialAllocationWithVendorRelations[] = [];

    for (const ti of targetItems) {
      const isService = isServiceComponent(ti.component_name);
      const resItem = allocResultMap.get(ti.id);
      const skuId = isService ? null : (sanitizedMappings[ti.id] || ti.stock_item_id || null);
      const actualQty = resItem?.qty_received ?? (ti.qty || ti.order?.total_qty || 1);
      const plannedQty = ti.qty && ti.qty > 0 ? ti.qty : actualQty;
      const batchSummary = buildBatchSummary(
        isService,
        resItem?.inward_batch_id,
        resItem?.batch_no,
        effectiveLoc,
        ti.inward_batch ?? null
      );
      const receivedPatch = buildReceivedAllocationPatch({
        isService,
        receivedAt,
        plannedQty,
        actualQty,
        stockItemId: skuId,
        vendorId: ti.vendor_id,
        location: effectiveLoc,
        inwardBatchId: resItem?.inward_batch_id || ti.inward_batch_id || null,
        receiptId: resItem?.receipt_id || ti.receipt_id || null,
        inwardBatch: batchSummary,
        updatedAt: resItem?.updated_at,
      });

      runtime.patchAllocation(
        ti.id,
        receivedPatch,
        (resItem?.order_status as UnifiedProductionOrder['status']) || undefined
      );

      enrichedRecent.push({
        ...ti,
        ...receivedPatch,
        stock_item: skuId ? itemMap.get(skuId) ?? ti.stock_item ?? null : null,
      });
    }

    runtime.prependRecentlyReceived(enrichedRecent);

    const targetIdSet = new Set(ids);
    const undoAction = createUndoAction(runtime, mutationIds, async () => {
      try {
        const revertRes = await batchRevertAllocationsToPending(ids);
        if (!runtime.isMounted()) return;
        runtime.markLocalIds(mutationIds);
        const revMap = new Map(
          (revertRes.allocations || []).map((a) => [a.allocation_id, a])
        );
        for (const ti of targetItems) {
          const revItem = revMap.get(ti.id);
          runtime.patchAllocation(
            ti.id,
            buildPendingAllocationPatch(revItem?.updated_at),
            (revItem?.order_status as UnifiedProductionOrder['status']) || undefined
          );
        }
        runtime.removeRecentlyReceived((p) => targetIdSet.has(p.id));
        runtime.toast.info(`Reverted ${targetItems.length} components back to pending`);
      } catch (revErr) {
        if (!runtime.isMounted()) return;
        runtime.toast.error(getErrorMessage(revErr, 'Failed to undo bulk receiving'));
      }
    });

    const allService = targetItems.every((ti) => isServiceComponent(ti.component_name));
    runtime.toast.success(
      allService
        ? `Marked ${result.received_count} finishing job(s) done from ${vendor.name} (no duplicate inward)!`
        : `Inwarded ${result.received_count} components from ${vendor.name}!`,
      undoAction
    );
    return true;
  } catch (err) {
    runtime.toast.error(getErrorMessage(err, 'Failed to bulk receive components'));
    return false;
  } finally {
    release();
  }
}

export async function executeSetAllocationNotApplicableWorkflow(
  runtime: OrdersMutationRuntime,
  alloc: MaterialAllocation,
  order: UnifiedProductionOrder | null,
  notApplicable = true
): Promise<boolean> {
  if (!runtime.canEditOrders()) {
    runtime.toast.error(
      'Permission denied: You do not have permission to change component applicability.'
    );
    return false;
  }
  if (order && (order.status === 'completed' || order.status === 'cancelled')) {
    runtime.toast.error(
      `Cannot modify components for archived order ${order.order_no}.`
    );
    return false;
  }
  if (notApplicable && alloc.status === 'received') {
    runtime.toast.error(
      `Revert ${alloc.component_name} to pending before marking it Not Applicable.`
    );
    return false;
  }

  const release = runtime.beginMutation([alloc.id, order?.id]);

  try {
    if (runtime.isOffline()) {
      throw new Error('Workstation is offline. Reconnect before updating component status.');
    }

    const res = await setAllocationNotApplicable(alloc.id, notApplicable);
    if (!runtime.isMounted()) return false;
    runtime.markLocalIds([alloc.id, order?.id]);

    const nextOrderStatus =
      (res.order_status as UnifiedProductionOrder['status']) || order?.status;

    runtime.patchAllocation(
      alloc.id,
      {
        status: res.status,
        received_at: null,
        qty_received: null,
        ...(res.updated_at !== undefined ? { updated_at: res.updated_at } : {}),
      },
      nextOrderStatus
    );

    if (notApplicable) {
      const undoAction = {
        action: {
          label: 'UNDO',
          onClick: () => {
            void executeSetAllocationNotApplicableWorkflow(runtime, { ...alloc, status: 'not_applicable' }, order, false);
          },
        },
      };
      runtime.toast.success(
        `Marked ${alloc.component_name} as Not Applicable${order?.order_no ? ` on ${order.order_no}` : ''}.`,
        undoAction
      );
    } else {
      runtime.toast.success(`Restored ${alloc.component_name} to pending`);
    }

    return true;
  } catch (err) {
    runtime.toast.error(getErrorMessage(err, 'Failed to update component applicability'));
    return false;
  } finally {
    release();
  }
}
