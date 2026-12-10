import type {
  MaterialAllocation,
  OrderBatchDetail,
  OrderFollowUpStep,
  ProductionOrder,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { sortFollowUpSteps } from '../follow-up/followUpUtils';
import { sortAllocations } from './orderBomUtils';
import { sortBatchDetails } from './orderContextualSections';

export type RealtimeEventType = 'INSERT' | 'UPDATE' | 'DELETE';

function isStaleRealtimeTimestamp(
  prevUpdatedAt?: string | null,
  incomingUpdatedAt?: string | null
): boolean {
  if (!prevUpdatedAt || !incomingUpdatedAt) return false;
  const prevMs = Date.parse(prevUpdatedAt);
  const incomingMs = Date.parse(incomingUpdatedAt);
  if (!Number.isFinite(prevMs) || !Number.isFinite(incomingMs)) return false;
  return incomingMs < prevMs;
}

function isOrderVisible(
  status: ProductionOrder['status'],
  orderId: string,
  options: { includeCompleted: boolean; includeCancelled: boolean; pinnedOrderId?: string }
): boolean {
  if (orderId === options.pinnedOrderId) return true;
  if (status === 'planning' || status === 'in_progress') return true;
  if (status === 'completed' && options.includeCompleted) return true;
  if (status === 'cancelled' && options.includeCancelled) return true;
  return false;
}

export function applyRealtimeOrderEvent(
  orders: UnifiedProductionOrder[],
  eventType: RealtimeEventType,
  newRow: Partial<ProductionOrder> | null,
  oldRow: Partial<ProductionOrder> | null,
  options: { includeCompleted: boolean; includeCancelled: boolean; pinnedOrderId?: string }
): { orders: UnifiedProductionOrder[]; needsFullSync: boolean } {
  if (eventType === 'DELETE') {
    const id = oldRow?.id;
    if (!id) return { orders, needsFullSync: false };
    const next = orders.filter((o) => o.id !== id);
    return { orders: next, needsFullSync: false };
  }

  if (!newRow?.id) return { orders, needsFullSync: false };

  if (eventType === 'INSERT') {
    const exists = orders.some((o) => o.id === newRow.id);
    if (exists) return { orders, needsFullSync: false };
    if (newRow.status && !isOrderVisible(newRow.status, newRow.id, options)) {
      return { orders, needsFullSync: false };
    }
    return { orders, needsFullSync: true };
  }

  // UPDATE
  const existingIdx = orders.findIndex((o) => o.id === newRow.id);
  if (existingIdx === -1) {
    if (newRow.status && isOrderVisible(newRow.status, newRow.id, options)) {
      return { orders, needsFullSync: true };
    }
    return { orders, needsFullSync: false };
  }

  const existing = orders[existingIdx];
  const nextStatus = newRow.status ?? existing.status;
  if (!isOrderVisible(nextStatus, existing.id, options)) {
    return {
      orders: orders.filter((o) => o.id !== existing.id),
      needsFullSync: false,
    };
  }

  const updated: UnifiedProductionOrder = {
    ...existing,
    ...newRow,
    client: existing.client,
    material_allocations: existing.material_allocations,
    follow_up_steps: existing.follow_up_steps,
    batch_details: existing.batch_details,
  };

  const next = [...orders];
  next[existingIdx] = updated;
  return { orders: next, needsFullSync: false };
}

export function shouldHydrateAllocation(
  existing: MaterialAllocation | undefined,
  eventType: RealtimeEventType,
  newRow: Partial<MaterialAllocation> | null,
  knownItemIds: Set<string>,
  knownSupplierIds: Set<string>
): { hydrateRow: boolean; refreshRecentlyReceived: boolean } {
  if (eventType === 'DELETE') {
    const wasReceived = existing?.status === 'received';
    return { hydrateRow: false, refreshRecentlyReceived: wasReceived };
  }
  if (!newRow) return { hydrateRow: false, refreshRecentlyReceived: false };

  const statusTransition =
    (newRow.status === 'received' && existing?.status !== 'received') ||
    (newRow.status === 'pending' && existing?.status === 'received');
  const batchChanged =
    Boolean(newRow.inward_batch_id) && newRow.inward_batch_id !== existing?.inward_batch_id;
  const missingItem = Boolean(newRow.stock_item_id && !knownItemIds.has(newRow.stock_item_id));
  const missingVendor = Boolean(newRow.vendor_id && !knownSupplierIds.has(newRow.vendor_id));
  const insertedWithRelations =
    eventType === 'INSERT' && Boolean(newRow.inward_batch_id || newRow.status === 'received');

  return {
    hydrateRow: statusTransition || batchChanged || missingItem || missingVendor || insertedWithRelations,
    refreshRecentlyReceived: statusTransition || insertedWithRelations,
  };
}

export function applyRealtimeAllocationEvent(
  orders: UnifiedProductionOrder[],
  eventType: RealtimeEventType,
  newRow: Partial<MaterialAllocation> | null,
  oldRow: Partial<MaterialAllocation> | null
): UnifiedProductionOrder[] {
  if (eventType === 'DELETE') {
    const allocId = oldRow?.id;
    if (!allocId) return orders;
    let changed = false;
    const next = orders.map((order) => {
      if (!order.material_allocations.some((a) => a.id === allocId)) return order;
      changed = true;
      return {
        ...order,
        material_allocations: order.material_allocations.filter((a) => a.id !== allocId),
      };
    });
    return changed ? next : orders;
  }

  if (!newRow?.id || !newRow.order_id) return orders;

  const targetOrderIdx = orders.findIndex((o) => o.id === newRow.order_id);
  if (targetOrderIdx === -1) return orders;

  const targetOrder = orders[targetOrderIdx];
  const existingIdx = targetOrder.material_allocations.findIndex((a) => a.id === newRow.id);

  let nextAllocs: MaterialAllocation[];
  if (existingIdx === -1) {
    nextAllocs = sortAllocations([
      ...targetOrder.material_allocations,
      {
        ...(newRow as MaterialAllocation),
        inward_batch: newRow.inward_batch ?? null,
      },
    ]);
  } else {
    const prev = targetOrder.material_allocations[existingIdx];
    if (isStaleRealtimeTimestamp(prev.updated_at, newRow.updated_at)) {
      return orders;
    }
    const nextInwardBatchId =
      newRow.inward_batch_id !== undefined ? newRow.inward_batch_id : prev.inward_batch_id;
    const preservedInwardBatch =
      newRow.inward_batch !== undefined
        ? newRow.inward_batch
        : nextInwardBatchId && nextInwardBatchId === prev.inward_batch_id
        ? prev.inward_batch
        : null;

    const merged: MaterialAllocation = {
      ...prev,
      ...newRow,
      inward_batch: preservedInwardBatch,
    };

    const updatedList = [...targetOrder.material_allocations];
    updatedList[existingIdx] = merged;
    nextAllocs =
      newRow.sort_order !== undefined && newRow.sort_order !== prev.sort_order
        ? sortAllocations(updatedList)
        : updatedList;
  }

  const next = [...orders];
  next[targetOrderIdx] = {
    ...targetOrder,
    material_allocations: nextAllocs,
  };
  return next;
}

export function applyRealtimeFollowUpStepEvent(
  orders: UnifiedProductionOrder[],
  eventType: RealtimeEventType,
  newRow: Partial<OrderFollowUpStep> | null,
  oldRow: Partial<OrderFollowUpStep> | null
): UnifiedProductionOrder[] {
  if (eventType === 'DELETE') {
    const stepId = oldRow?.id;
    if (!stepId) return orders;
    let changed = false;
    const next = orders.map((order) => {
      if (!order.follow_up_steps.some((s) => s.id === stepId)) return order;
      changed = true;
      return {
        ...order,
        follow_up_steps: order.follow_up_steps.filter((s) => s.id !== stepId),
      };
    });
    return changed ? next : orders;
  }

  if (!newRow?.id || !newRow.order_id) return orders;

  const targetOrderIdx = orders.findIndex((o) => o.id === newRow.order_id);
  if (targetOrderIdx === -1) return orders;

  const targetOrder = orders[targetOrderIdx];
  const existingIdx = targetOrder.follow_up_steps.findIndex((s) => s.id === newRow.id);

  let nextSteps: OrderFollowUpStep[];
  if (existingIdx === -1) {
    nextSteps = sortFollowUpSteps([
      ...targetOrder.follow_up_steps,
      newRow as OrderFollowUpStep,
    ]);
  } else {
    const prevStep = targetOrder.follow_up_steps[existingIdx];
    if (isStaleRealtimeTimestamp(prevStep.updated_at, newRow.updated_at)) {
      return orders;
    }
    const merged = {
      ...prevStep,
      ...newRow,
    } as OrderFollowUpStep;
    const updatedList = [...targetOrder.follow_up_steps];
    updatedList[existingIdx] = merged;
    nextSteps =
      newRow.sort_order !== undefined &&
      newRow.sort_order !== targetOrder.follow_up_steps[existingIdx].sort_order
        ? sortFollowUpSteps(updatedList)
        : updatedList;
  }

  const next = [...orders];
  next[targetOrderIdx] = {
    ...targetOrder,
    follow_up_steps: nextSteps,
  };
  return next;
}

export function applyRealtimeBatchDetailEvent(
  orders: UnifiedProductionOrder[],
  eventType: RealtimeEventType,
  newRow: Partial<OrderBatchDetail> | null,
  oldRow: Partial<OrderBatchDetail> | null
): UnifiedProductionOrder[] {
  if (eventType === 'DELETE') {
    const bdId = oldRow?.id;
    if (!bdId) return orders;
    let changed = false;
    const next = orders.map((order) => {
      if (!(order.batch_details ?? []).some((b) => b.id === bdId)) return order;
      changed = true;
      return {
        ...order,
        batch_details: (order.batch_details ?? []).filter((b) => b.id !== bdId),
      };
    });
    return changed ? next : orders;
  }

  if (!newRow?.id || !newRow.order_id) return orders;

  const targetOrderIdx = orders.findIndex((o) => o.id === newRow.order_id);
  if (targetOrderIdx === -1) return orders;

  const targetOrder = orders[targetOrderIdx];
  const currentList = targetOrder.batch_details ?? [];
  const existingIdx = currentList.findIndex((b) => b.id === newRow.id);

  let nextDetails: OrderBatchDetail[];
  if (existingIdx === -1) {
    nextDetails = sortBatchDetails([...currentList, newRow as OrderBatchDetail]);
  } else {
    const prevDetail = currentList[existingIdx];
    if (isStaleRealtimeTimestamp(prevDetail.updated_at, newRow.updated_at)) {
      return orders;
    }
    const merged = {
      ...prevDetail,
      ...newRow,
    } as OrderBatchDetail;
    const updatedList = [...currentList];
    updatedList[existingIdx] = merged;
    nextDetails = sortBatchDetails(updatedList);
  }

  const next = [...orders];
  next[targetOrderIdx] = {
    ...targetOrder,
    batch_details: nextDetails,
  };
  return next;
}
