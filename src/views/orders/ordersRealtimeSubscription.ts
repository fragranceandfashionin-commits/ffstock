import {
  fetchMaterialAllocationById,
  fetchRecentlyReceivedAllocations,
} from '@/lib/queries';
import { supabase } from '@/lib/supabase';
import type {
  Item,
  MaterialAllocation,
  MaterialAllocationWithVendorRelations,
  OrderBatchDetail,
  OrderFollowUpStep,
  ProductionOrder,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import {
  applyRealtimeAllocationEvent,
  applyRealtimeBatchDetailEvent,
  applyRealtimeFollowUpStepEvent,
  applyRealtimeOrderEvent,
  shouldHydrateAllocation,
  type RealtimeEventType,
} from './ordersRealtimePatch';

export type RealtimeSubscriptionDeps = {
  isMounted: () => boolean;
  isRecentLocalEcho: (id: string | null | undefined) => boolean;
  hasInFlightAllocationField: (allocationId: string) => boolean;
  getOrders: () => UnifiedProductionOrder[];
  updateOrders: (
    updater: (prev: UnifiedProductionOrder[]) => UnifiedProductionOrder[]
  ) => void;
  setRecentlyReceived: (
    updater:
      | MaterialAllocationWithVendorRelations[]
      | ((prev: MaterialAllocationWithVendorRelations[]) => MaterialAllocationWithVendorRelations[])
  ) => void;
  getItems: () => Item[];
  addHydratedItem: (item: Item) => void;
  getSuppliers: () => Supplier[];
  addHydratedSupplier: (supplier: Supplier) => void;
  getQueryFlags: () => {
    includeCompleted: boolean;
    includeCancelled: boolean;
    pinnedOrderId?: string;
  };
  getRecentQueryArgs: () => {
    sourceFilter: 'all' | 'vendor' | 'stock';
    limit: number;
  };
  nextRecentLoadSeq: () => number;
  isCurrentRecentLoadSeq: (seq: number) => boolean;
  refreshFinishingLotsSilent?: () => void;
  triggerSilentReload: () => void;
};

/**
 * Attaches surgical 5-table Supabase Realtime listeners for Unified Orders
 * and returns a cleanup callback.
 */
export function subscribeUnifiedOrdersRealtime(deps: RealtimeSubscriptionDeps): () => void {
  let realtimeTimer: number | null = null;
  let cachedItemsRef: Item[] | null = null;
  let cachedItemIds = new Set<string>();
  let cachedSuppliersRef: Supplier[] | null = null;
  let cachedSupplierIds = new Set<string>();

  const scheduleSilentReload = (delayMs = 800) => {
    if (realtimeTimer !== null) {
      window.clearTimeout(realtimeTimer);
    }
    realtimeTimer = window.setTimeout(() => {
      realtimeTimer = null;
      if (deps.isMounted()) {
        deps.triggerSilentReload();
      }
    }, delayMs);
  };

  const refreshRecentlyReceivedSilent = () => {
    const seq = deps.nextRecentLoadSeq();
    const { sourceFilter, limit } = deps.getRecentQueryArgs();
    void fetchRecentlyReceivedAllocations(sourceFilter, limit)
      .then((recentData) => {
        if (!deps.isMounted() || !deps.isCurrentRecentLoadSeq(seq)) return;
        deps.setRecentlyReceived(recentData);
      })
      .catch(() => {});
  };

  const hydrateAllocationRow = (allocationId: string, refreshRecent: boolean) => {
    void fetchMaterialAllocationById(allocationId)
      .then((hydrated) => {
        if (!deps.isMounted() || !hydrated) return;
        if (hydrated.stock_item) {
          deps.addHydratedItem(hydrated.stock_item);
        }
        if (hydrated.vendor) {
          deps.addHydratedSupplier(hydrated.vendor);
        }
        deps.updateOrders((prev) =>
          applyRealtimeAllocationEvent(prev, 'UPDATE', hydrated, null)
        );
        if (refreshRecent) {
          refreshRecentlyReceivedSilent();
        }
      })
      .catch(() => {
        scheduleSilentReload(800);
      });
  };

  const channel = supabase
    .channel('orders_unified_realtime_changes')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'production_orders' },
      (payload) => {
        if (payload.errors?.length) {
          scheduleSilentReload(800);
          return;
        }
        const newRow = (payload.new || null) as Partial<ProductionOrder> | null;
        const oldRow = (payload.old || null) as Partial<ProductionOrder> | null;
        const id = newRow?.id ?? oldRow?.id;
        if (deps.isRecentLocalEcho(id)) return;

        const eventType = payload.eventType as RealtimeEventType;
        let needsFullSync = false;
        deps.updateOrders((prev) => {
          const res = applyRealtimeOrderEvent(prev, eventType, newRow, oldRow, deps.getQueryFlags());
          needsFullSync = res.needsFullSync;
          return res.orders;
        });
        if (eventType === 'DELETE' && oldRow?.id) {
          deps.setRecentlyReceived((prev) => prev.filter((r) => r.order_id !== oldRow.id));
        }
        if (needsFullSync) {
          scheduleSilentReload(800);
        }
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'material_allocations' },
      (payload) => {
        if (payload.errors?.length) {
          scheduleSilentReload(800);
          return;
        }
        const newRow = (payload.new || null) as Partial<MaterialAllocation> | null;
        const oldRow = (payload.old || null) as Partial<MaterialAllocation> | null;
        const id = newRow?.id ?? oldRow?.id;
        if (deps.isRecentLocalEcho(id)) return;

        const eventType = payload.eventType as RealtimeEventType;
        let existingAlloc: MaterialAllocation | undefined;
        if (id) {
          for (const order of deps.getOrders()) {
            const match = order.material_allocations.find((a) => a.id === id);
            if (match) {
              existingAlloc = match;
              break;
            }
          }
        }

        if (id && eventType === 'UPDATE' && deps.hasInFlightAllocationField(id)) {
          return;
        }

        const currentItems = deps.getItems();
        if (currentItems !== cachedItemsRef) {
          cachedItemsRef = currentItems;
          cachedItemIds = new Set(currentItems.map((i) => i.id));
        }
        const currentSuppliers = deps.getSuppliers();
        if (currentSuppliers !== cachedSuppliersRef) {
          cachedSuppliersRef = currentSuppliers;
          cachedSupplierIds = new Set(currentSuppliers.map((s) => s.id));
        }
        const { hydrateRow, refreshRecentlyReceived } = shouldHydrateAllocation(
          existingAlloc,
          eventType,
          newRow,
          cachedItemIds,
          cachedSupplierIds
        );

        deps.updateOrders((prev) =>
          applyRealtimeAllocationEvent(prev, eventType, newRow, oldRow)
        );

        if (eventType === 'DELETE' && oldRow?.id) {
          deps.setRecentlyReceived((prev) => prev.filter((r) => r.id !== oldRow.id));
          return;
        }

        if (hydrateRow && newRow?.id) {
          hydrateAllocationRow(newRow.id, refreshRecentlyReceived);
        } else if (refreshRecentlyReceived) {
          refreshRecentlyReceivedSilent();
        }
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'order_follow_up_steps' },
      (payload) => {
        if (payload.errors?.length) {
          scheduleSilentReload(800);
          return;
        }
        const newRow = (payload.new || null) as Partial<OrderFollowUpStep> | null;
        const oldRow = (payload.old || null) as Partial<OrderFollowUpStep> | null;
        const id = newRow?.id ?? oldRow?.id;
        if (deps.isRecentLocalEcho(id)) return;

        const eventType = payload.eventType as RealtimeEventType;
        deps.updateOrders((prev) =>
          applyRealtimeFollowUpStepEvent(prev, eventType, newRow, oldRow)
        );
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'order_batch_details' },
      (payload) => {
        if (payload.errors?.length) {
          scheduleSilentReload(800);
          return;
        }
        const newRow = (payload.new || null) as Partial<OrderBatchDetail> | null;
        const oldRow = (payload.old || null) as Partial<OrderBatchDetail> | null;
        const id = newRow?.id ?? oldRow?.id;
        if (deps.isRecentLocalEcho(id)) return;

        const eventType = payload.eventType as RealtimeEventType;
        deps.updateOrders((prev) =>
          applyRealtimeBatchDetailEvent(prev, eventType, newRow, oldRow)
        );
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'finishing_receipts' },
      (payload) => {
        if (payload.errors?.length) {
          scheduleSilentReload(800);
          return;
        }
        if (deps.refreshFinishingLotsSilent) {
          deps.refreshFinishingLotsSilent();
        } else {
          scheduleSilentReload(500);
        }
      }
    )
    .subscribe((status) => {
      if (status === 'CHANNEL_ERROR') {
        scheduleSilentReload(800);
      }
    });

  return () => {
    if (realtimeTimer !== null) {
      window.clearTimeout(realtimeTimer);
      realtimeTimer = null;
    }
    supabase.removeChannel(channel);
  };
}

