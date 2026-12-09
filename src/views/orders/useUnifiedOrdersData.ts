import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '@/components/Toast';
import { useAuth } from '@/lib/auth';
import { invalidateCache } from '@/lib/cache';
import {
  addAllocationRow,
  addOrderBatchDetail,
  batchMarkAllocationsReceived,
  batchRevertAllocationsToPending,
  cancelProductionOrder,
  completeProductionOrder,
  createClient,
  createMultipleProductionOrders,
  deleteAllocation,
  deleteOrderBatchDetail,
  deleteProductionOrder,
  fetchClients,
  fetchFollowUpStages,
  fetchItems,
  fetchRecentlyReceivedAllocations,
  fetchSuppliers,
  fetchUnifiedOrders,
  initOrderFollowUp,
  markAllocationReceived,
  reopenProductionOrder,
  repeatOrder,
  revertAllocationToPending,
  updateFollowUpStep,
  updateMaterialAllocation,
  updateOrderBatchDetail,
  updateProductionOrder,
} from '@/lib/queries';
import { supabase } from '@/lib/supabase';
import type {
  Client,
  FollowUpStage,
  FollowUpStatus,
  Item,
  MaterialAllocation,
  MaterialAllocationWithVendorRelations,
  OrderBatchDetail,
  OrderBatchDetailVariant,
  OrderFollowUpStep,
  PrintingBottleEntry,
  ProductionOrder,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { getErrorMessage } from '@/lib/utils';
import {
  isServiceComponent,
  normalizePrintingDetails,
  serializePrintingDetails,
  sortAllocations,
  sumPrintingDetailsQty,
} from './orderBomUtils';
import { sortBatchDetails } from './orderContextualSections';

export type AllocationDraftOverride = {
  qty?: number;
  description?: string | null;
  printing_details?: PrintingBottleEntry[] | null;
  timeline?: string | null;
  location?: string | null;
};

export type ReceiveModalTarget = {
  alloc: MaterialAllocationWithVendorRelations;
  order: UnifiedProductionOrder | null;
  initialSkuId: string;
  initialQty: number;
  initialLocation: string;
  initialVendorId: string;
};

export function useUnifiedOrdersData(initialOrderId?: string) {
  const { canPerform } = useAuth();
  const canEditOrders = canPerform('manage_orders');
  const canEditFollowUps = canPerform('manage_follow_ups');
  const canAllocateStockBom = canPerform('allocate_stock_bom');
  const canReverseAllocation = canPerform('revert_bom_allocation');
  const toast = useToast();

  const [pinnedOrderId, setPinnedOrderId] = useState<string | undefined>(initialOrderId);
  const [orders, setOrders] = useState<UnifiedProductionOrder[]>([]);
  const [recentlyReceived, setRecentlyReceived] = useState<MaterialAllocationWithVendorRelations[]>([]);
  const [recentSourceFilter, setRecentSourceFilter] = useState<'all' | 'vendor' | 'stock'>('all');
  const [clients, setClients] = useState<Client[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [stages, setStages] = useState<FollowUpStage[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recentLimit, setRecentLimit] = useState(50);

  const [includeCompleted, setIncludeCompleted] = useState(false);
  const [includeCancelled, setIncludeCancelled] = useState(false);
  const [expandedOrderIds, setExpandedOrderIds] = useState<Set<string>>(() =>
    initialOrderId ? new Set([initialOrderId]) : new Set()
  );
  const [duplicatingAllocId, setDuplicatingAllocId] = useState<string | null>(null);
  const [receiveModalTarget, setReceiveModalTarget] = useState<ReceiveModalTarget | null>(null);

  // Concurrency & lifecycle refs
  const isMountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const recentLoadSeqRef = useRef(0);
  const recentSourceFilterRef = useRef<'all' | 'vendor' | 'stock'>(recentSourceFilter);
  const recentLimitRef = useRef(recentLimit);
  const hasMountedRecentFilterRef = useRef(false);
  const hasLoadedOnceRef = useRef(false);
  const activeNonSilentLoadsRef = useRef(0);
  const activeRefreshLoadsRef = useRef(0);
  const inFlightMutationsRef = useRef(0);
  const pendingSilentReloadRef = useRef(false);
  const hasInitializedExpansionRef = useRef(Boolean(initialOrderId));
  const attemptedInitOrderIdsRef = useRef<Set<string>>(new Set());
  const stepFieldSeqRef = useRef<Map<string, number>>(new Map());
  const allocFieldSeqRef = useRef<Map<string, number>>(new Map());
  const batchFieldSeqRef = useRef<Map<string, number>>(new Map());
  const inflightBaselineRef = useRef<Map<string, unknown>>(new Map());
  const inFlightFieldTargetRef = useRef<Map<string, unknown>>(new Map());
  const inFlightFieldPromiseRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const itemsRef = useRef<Item[]>(items);
  const suppliersRef = useRef<Supplier[]>(suppliers);
  const stagesRef = useRef<FollowUpStage[]>(stages);
  const realtimeTimerRef = useRef<number | null>(null);
  const loadDataRef = useRef<(isSilent?: boolean) => Promise<void>>(async () => {});

  useEffect(() => {
    setPinnedOrderId(initialOrderId);
  }, [initialOrderId]);

  useEffect(() => {
    stagesRef.current = stages;
  }, [stages]);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    suppliersRef.current = suppliers;
  }, [suppliers]);

  useEffect(() => {
    recentSourceFilterRef.current = recentSourceFilter;
  }, [recentSourceFilter]);

  useEffect(() => {
    recentLimitRef.current = recentLimit;
  }, [recentLimit]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (realtimeTimerRef.current !== null) {
        window.clearTimeout(realtimeTimerRef.current);
      }
    };
  }, []);

  const loadData = useCallback(
    async (isSilent = false) => {
      if (isSilent && inFlightMutationsRef.current > 0) {
        pendingSilentReloadRef.current = true;
        return;
      }

      const seq = ++loadSeqRef.current;
      const isInitialBlockingLoad = !isSilent && !hasLoadedOnceRef.current;

      if (!isSilent) {
        activeRefreshLoadsRef.current += 1;
        setRefreshing(true);
        if (isInitialBlockingLoad) {
          activeNonSilentLoadsRef.current += 1;
          setLoading(true);
        }
        setError(null);
      }

      try {
        if (!isSilent) {
          invalidateCache('items');
          invalidateCache('suppliers');
          invalidateCache('clients');
        }

        const [ordersData, recentData, clientsData, suppliersData, itemsData, stagesData] =
          await Promise.all([
            fetchUnifiedOrders({
              includeCompleted,
              includeCancelled,
              pinnedOrderId,
            }),
            fetchRecentlyReceivedAllocations(recentSourceFilterRef.current, recentLimitRef.current),
            fetchClients(),
            fetchSuppliers(),
            fetchItems(),
            isSilent && stagesRef.current.length > 0
              ? Promise.resolve(stagesRef.current)
              : fetchFollowUpStages(),
          ]);

        if (!isMountedRef.current) return;

        if (seq !== loadSeqRef.current || inFlightMutationsRef.current > 0) {
          if (!isSilent) {
            pendingSilentReloadRef.current = true;
          }
          return;
        }

        // Gated fallback provisioning for unseeded or partially-seeded active orders on non-silent loads
        let finalOrders = ordersData;
        if (!isSilent && canEditFollowUps) {
          const activeStageKeys = stagesData
            .filter((s) => s.is_active)
            .map((s) => s.step_key);

          const missingActive = ordersData.filter((o) => {
            if (o.status !== 'planning' && o.status !== 'in_progress') return false;
            if (attemptedInitOrderIdsRef.current.has(o.id)) return false;
            const existingSteps = o.follow_up_steps ?? [];
            if (existingSteps.length === 0) return true;
            if (activeStageKeys.length === 0) return false;
            const existingKeys = new Set(existingSteps.map((st) => st.step_key));
            return activeStageKeys.some((key) => !existingKeys.has(key));
          });

          if (missingActive.length > 0) {
            missingActive.forEach((o) => attemptedInitOrderIdsRef.current.add(o.id));
            const seededResults = await Promise.allSettled(
              missingActive.map((o) => initOrderFollowUp(o.id))
            );
            if (!isMountedRef.current) return;
            if (seq !== loadSeqRef.current || inFlightMutationsRef.current > 0) {
              pendingSilentReloadRef.current = true;
              return;
            }
            const seededMap = new Map<string, OrderFollowUpStep[]>();
            missingActive.forEach((o, idx) => {
              const res = seededResults[idx];
              if (res.status === 'fulfilled') {
                seededMap.set(o.id, res.value);
              }
            });
            if (seededMap.size > 0) {
              finalOrders = ordersData.map((o) =>
                seededMap.has(o.id)
                  ? { ...o, follow_up_steps: seededMap.get(o.id)! }
                  : o
              );
            }
          }
        }

        setOrders(finalOrders);
        setRecentlyReceived(recentData);
        setClients(clientsData);
        suppliersRef.current = suppliersData;
        setSuppliers(suppliersData);
        itemsRef.current = itemsData;
        setItems(itemsData);
        setStages(stagesData);
        inflightBaselineRef.current.clear();
        hasLoadedOnceRef.current = true;

        if (!isSilent && !hasInitializedExpansionRef.current && finalOrders.length > 0) {
          hasInitializedExpansionRef.current = true;
          setExpandedOrderIds(new Set([finalOrders[0].id]));
        }
      } catch (err) {
        if (!isMountedRef.current) return;
        if (!isSilent) {
          setError(getErrorMessage(err, 'Failed to load unified orders workspace'));
        }
      } finally {
        if (!isSilent) {
          activeRefreshLoadsRef.current = Math.max(0, activeRefreshLoadsRef.current - 1);
          if (isMountedRef.current && activeRefreshLoadsRef.current === 0) {
            setRefreshing(false);
          }
          if (isInitialBlockingLoad) {
            activeNonSilentLoadsRef.current = Math.max(0, activeNonSilentLoadsRef.current - 1);
            if (isMountedRef.current && activeNonSilentLoadsRef.current === 0) {
              setLoading(false);
            }
          }
        }
      }
    },
    [includeCompleted, includeCancelled, pinnedOrderId, canEditFollowUps]
  );

  useEffect(() => {
    loadDataRef.current = loadData;
  }, [loadData]);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  // Refresh only recentlyReceived when switching Recent Inward source filter or limit
  useEffect(() => {
    if (!hasMountedRecentFilterRef.current) {
      hasMountedRecentFilterRef.current = true;
      return;
    }
    const seq = ++recentLoadSeqRef.current;
    void (async () => {
      try {
        const recentData = await fetchRecentlyReceivedAllocations(recentSourceFilter, recentLimit);
        if (!isMountedRef.current || seq !== recentLoadSeqRef.current) return;
        setRecentlyReceived(recentData);
      } catch (err) {
        if (!isMountedRef.current || seq !== recentLoadSeqRef.current) return;
        toast.error(getErrorMessage(err, 'Failed to filter recently inwarded records'));
      }
    })();
  }, [recentSourceFilter, recentLimit, toast]);

  const loadMoreRecent = useCallback(() => {
    setRecentLimit((prev) => prev + 50);
  }, []);

  // Debounced 3-table Realtime synchronization
  useEffect(() => {
    const scheduleSilentReload = () => {
      if (realtimeTimerRef.current !== null) {
        window.clearTimeout(realtimeTimerRef.current);
      }
      realtimeTimerRef.current = window.setTimeout(() => {
        realtimeTimerRef.current = null;
        if (isMountedRef.current) {
          void loadDataRef.current(true);
        }
      }, 250);
    };

    const channel = supabase
      .channel('orders_unified_realtime_changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'production_orders' },
        scheduleSilentReload
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'material_allocations' },
        scheduleSilentReload
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'order_follow_up_steps' },
        scheduleSilentReload
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'order_batch_details' },
        scheduleSilentReload
      )
      .subscribe();

    return () => {
      if (realtimeTimerRef.current !== null) {
        window.clearTimeout(realtimeTimerRef.current);
        realtimeTimerRef.current = null;
      }
      supabase.removeChannel(channel);
    };
  }, []);

  const drainPendingSilentReload = useCallback(() => {
    if (inFlightMutationsRef.current === 0 && pendingSilentReloadRef.current) {
      pendingSilentReloadRef.current = false;
      void loadDataRef.current(true);
    }
  }, []);

  // Derive active pending vendor allocations directly from active orders
  const pendingVendorAllocations = useMemo<MaterialAllocationWithVendorRelations[]>(() => {
    const supplierMap = new Map(suppliers.map((s) => [s.id, s]));
    const itemMap = new Map(items.map((i) => [i.id, i]));
    const list: MaterialAllocationWithVendorRelations[] = [];

    for (const order of orders) {
      if (order.status !== 'planning' && order.status !== 'in_progress') continue;
      for (const alloc of order.material_allocations ?? []) {
        if (alloc.source === 'vendor' && alloc.status === 'pending') {
          list.push({
            ...alloc,
            order,
            client: order.client,
            vendor: alloc.vendor_id ? supplierMap.get(alloc.vendor_id) ?? null : null,
            stock_item: alloc.stock_item_id ? itemMap.get(alloc.stock_item_id) ?? null : null,
          });
        }
      }
    }

    return list.sort((a, b) => a.sort_order - b.sort_order);
  }, [orders, suppliers, items]);

  // Informational non-bottle in-house stock verification summary (OD-02)
  const orderReservedByItem = useMemo(() => {
    const map = new Map<string, number>();
    for (const order of orders) {
      if (order.status !== 'planning' && order.status !== 'in_progress') continue;
      for (const alloc of order.material_allocations ?? []) {
        if (
          alloc.source === 'stock' &&
          alloc.status === 'received' &&
          alloc.stock_item_id &&
          !alloc.inward_batch_id &&
          !alloc.receipt_id
        ) {
          const qty = Math.max(0, alloc.qty_received ?? alloc.qty ?? order.total_qty ?? 0);
          map.set(alloc.stock_item_id, (map.get(alloc.stock_item_id) ?? 0) + qty);
        }
      }
    }
    return map;
  }, [orders]);

  const registerCreatedItems = useCallback((createdItems: Item[]) => {
    if (createdItems.length === 0) return;
    setItems((prev) => {
      const additions = createdItems.filter((item) => !prev.some((existing) => existing.id === item.id));
      const next = additions.length > 0 ? [...additions, ...prev] : prev;
      itemsRef.current = next;
      return next;
    });
  }, []);

  const patchOrderStepField = useCallback(
    (orderId: string, stepId: string, patch: Partial<OrderFollowUpStep>) => {
      setOrders((prev) =>
        prev.map((order) => {
          if (order.id !== orderId) return order;
          return {
            ...order,
            follow_up_steps: order.follow_up_steps.map((step) =>
              step.id === stepId ? { ...step, ...patch } : step
            ),
          };
        })
      );
    },
    []
  );

  const patchAllocationField = useCallback(
    (allocationId: string, patch: Partial<MaterialAllocation>, nextOrderStatus?: UnifiedProductionOrder['status']) => {
      setOrders((prev) =>
        prev.map((order) => {
          const hasAlloc = order.material_allocations.some((a) => a.id === allocationId);
          if (!hasAlloc) return order;
          return {
            ...order,
            status: nextOrderStatus ?? order.status,
            material_allocations: order.material_allocations.map((alloc) =>
              alloc.id === allocationId ? { ...alloc, ...patch } : alloc
            ),
          };
        })
      );
    },
    []
  );

  // Follow-Up Step Status Change
  const handleStepStatusChange = useCallback(
    async (orderId: string, stepId: string, nextStatus: FollowUpStatus) => {
      if (!canEditFollowUps) {
        toast.error('Permission denied: Only Admin and Procurement Officer can update follow-up steps.');
        return;
      }
      const targetOrder = orders.find((o) => o.id === orderId);
      const targetStep = targetOrder?.follow_up_steps.find((s) => s.id === stepId);
      if (!targetStep || targetStep.status === nextStatus) return;

      const prevStatus = targetStep.status;
      const fieldKey = `${stepId}:status`;
      if (!inflightBaselineRef.current.has(fieldKey)) {
        inflightBaselineRef.current.set(fieldKey, prevStatus);
      }
      const seq = (stepFieldSeqRef.current.get(fieldKey) ?? 0) + 1;
      stepFieldSeqRef.current.set(fieldKey, seq);

      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;
      patchOrderStepField(orderId, stepId, { status: nextStatus });

      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw new Error('Workstation is offline. Reconnect before updating follow-up status.');
        }

        const saved = await updateFollowUpStep(stepId, { status: nextStatus });
        if (!isMountedRef.current) return;
        if (stepFieldSeqRef.current.get(fieldKey) === seq) {
          inflightBaselineRef.current.delete(fieldKey);
          patchOrderStepField(orderId, stepId, {
            status: saved.status,
            updated_by: saved.updated_by,
            updated_by_user_id: saved.updated_by_user_id,
            updated_at: saved.updated_at,
          });
        }
      } catch (err) {
        if (!isMountedRef.current) return;
        if (stepFieldSeqRef.current.get(fieldKey) === seq) {
          const rollbackStatus =
            (inflightBaselineRef.current.get(fieldKey) as FollowUpStatus | undefined) ?? prevStatus;
          inflightBaselineRef.current.delete(fieldKey);
          patchOrderStepField(orderId, stepId, { status: rollbackStatus });
        }
        toast.error(getErrorMessage(err, 'Failed to update follow-up step status'));
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        drainPendingSilentReload();
      }
    },
    [canEditFollowUps, orders, patchOrderStepField, toast, drainPendingSilentReload]
  );

  // Follow-Up Step Message Save
  const handleStepMessageSave = useCallback(
    async (orderId: string, stepId: string, nextMessage: string): Promise<boolean> => {
      if (!canEditFollowUps) {
        toast.error('Permission denied: Only Admin and Procurement Officer can update follow-up notes.');
        return false;
      }
      const targetOrder = orders.find((o) => o.id === orderId);
      const targetStep = targetOrder?.follow_up_steps.find((s) => s.id === stepId);
      if (!targetStep) return false;

      const prevMessage = targetStep.custom_message;
      const normalized = nextMessage.trim() || null;

      const fieldKey = `${stepId}:custom_message`;
      if (!inflightBaselineRef.current.has(fieldKey)) {
        inflightBaselineRef.current.set(fieldKey, prevMessage);
      }
      const seq = (stepFieldSeqRef.current.get(fieldKey) ?? 0) + 1;
      stepFieldSeqRef.current.set(fieldKey, seq);

      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;
      patchOrderStepField(orderId, stepId, { custom_message: normalized });

      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw new Error('Workstation is offline. Your unsaved draft is preserved locally.');
        }

        const saved = await updateFollowUpStep(stepId, { custom_message: normalized });
        if (!isMountedRef.current) return false;
        if (stepFieldSeqRef.current.get(fieldKey) === seq) {
          inflightBaselineRef.current.delete(fieldKey);
          patchOrderStepField(orderId, stepId, {
            custom_message: saved.custom_message,
            updated_by: saved.updated_by,
            updated_by_user_id: saved.updated_by_user_id,
            updated_at: saved.updated_at,
          });
        }
        return true;
      } catch (err) {
        if (!isMountedRef.current) return false;
        if (stepFieldSeqRef.current.get(fieldKey) === seq) {
          const rollbackMessage = inflightBaselineRef.current.has(fieldKey)
            ? (inflightBaselineRef.current.get(fieldKey) as string | null)
            : prevMessage;
          inflightBaselineRef.current.delete(fieldKey);
          patchOrderStepField(orderId, stepId, { custom_message: rollbackMessage });
        }
        toast.error(getErrorMessage(err, 'Failed to save follow-up message'));
        return false;
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        drainPendingSilentReload();
      }
    },
    [canEditFollowUps, orders, patchOrderStepField, toast, drainPendingSilentReload]
  );

  // BOM Field Update (with field-scoped sequence & rollback)
  const handleAllocationFieldChange = useCallback(
    async (
      allocationId: string,
      field: keyof MaterialAllocation,
      value: string | number | PrintingBottleEntry[] | null
    ): Promise<boolean> => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to modify order allocations.');
        return false;
      }

      const targetOrder = orders.find((o) =>
        o.material_allocations.some((a) => a.id === allocationId)
      );
      if (targetOrder && (targetOrder.status === 'completed' || targetOrder.status === 'cancelled')) {
        toast.error(`Order ${targetOrder.order_no} is ${targetOrder.status} and locked in read-only mode.`);
        return false;
      }

      const targetAlloc = targetOrder?.material_allocations.find((a) => a.id === allocationId);
      const fieldKey = `${allocationId}:${String(field)}`;

      let updatePayload: Partial<MaterialAllocation>;
      let rollbackPatch: Partial<MaterialAllocation>;
      let trackedTarget: unknown = value;

      if (field === 'printing_details') {
        const normalizedDetails = normalizePrintingDetails(
          Array.isArray(value) ? (value as PrintingBottleEntry[]) : []
        );
        const derivedQty = sumPrintingDetailsQty(normalizedDetails);
        updatePayload =
          derivedQty > 0
            ? { printing_details: normalizedDetails, qty: derivedQty }
            : { printing_details: normalizedDetails };
        rollbackPatch = {
          printing_details: targetAlloc?.printing_details ?? [],
          qty: targetAlloc?.qty,
        };
        trackedTarget = serializePrintingDetails(normalizedDetails);
      } else {
        updatePayload = { [field]: value } as Partial<MaterialAllocation>;
        rollbackPatch = {
          [field]: targetAlloc ? targetAlloc[field] : undefined,
        } as Partial<MaterialAllocation>;
      }

      if (!inflightBaselineRef.current.has(fieldKey)) {
        inflightBaselineRef.current.set(fieldKey, rollbackPatch);
      }
      const seq = (allocFieldSeqRef.current.get(fieldKey) ?? 0) + 1;
      allocFieldSeqRef.current.set(fieldKey, seq);

      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;
      inFlightFieldTargetRef.current.set(fieldKey, trackedTarget);
      patchAllocationField(allocationId, updatePayload);

      const promise = (async (): Promise<boolean> => {
        try {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            throw new Error('Workstation is offline. Reconnect before modifying material details.');
          }
          await updateMaterialAllocation(allocationId, updatePayload);
          if (!isMountedRef.current) return false;
          if (allocFieldSeqRef.current.get(fieldKey) === seq) {
            inflightBaselineRef.current.delete(fieldKey);
          }
          return true;
        } catch (err) {
          if (!isMountedRef.current) return false;
          if (allocFieldSeqRef.current.get(fieldKey) === seq) {
            const baselinePatch = inflightBaselineRef.current.has(fieldKey)
              ? (inflightBaselineRef.current.get(fieldKey) as Partial<MaterialAllocation>)
              : rollbackPatch;
            inflightBaselineRef.current.delete(fieldKey);
            patchAllocationField(allocationId, baselinePatch);
          }
          toast.error(getErrorMessage(err, 'Failed to update allocation'));
          return false;
        } finally {
          if (allocFieldSeqRef.current.get(fieldKey) === seq) {
            inFlightFieldTargetRef.current.delete(fieldKey);
            inFlightFieldPromiseRef.current.delete(fieldKey);
          }
          inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
          drainPendingSilentReload();
        }
      })();

      inFlightFieldPromiseRef.current.set(fieldKey, promise);
      return promise;
    },
    [canEditOrders, orders, patchAllocationField, toast, drainPendingSilentReload]
  );

  // Execute Direct Inventory Inwarding for a single allocation
  const executeReceiveAllocation = useCallback(
    async (
      alloc: MaterialAllocation,
      order: UnifiedProductionOrder | null,
      options?: {
        stockItemId?: string | null;
        qtyReceived?: number | null;
        vendorId?: string | null;
        location?: string;
        inwardBatchId?: string | null;
      }
    ): Promise<boolean> => {
      const canReceiveThis =
        canEditOrders || (alloc.source === 'stock' && canAllocateStockBom);
      if (!canReceiveThis) {
        toast.error('Permission denied: You do not have permission to receive components.');
        return false;
      }
      if (order && (order.status === 'completed' || order.status === 'cancelled')) {
        toast.error(`Cannot receive components for archived order ${order.order_no}.`);
        return false;
      }

      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;

      const isService = isServiceComponent(alloc.component_name);
      const effectiveLocation = options?.location?.trim() || alloc.location || 'Raw Stock Bay A';
      const effectiveQty = options?.qtyReceived ?? (alloc.qty || order?.total_qty || 1);
      const effectiveStockItemId = isService ? null : (options?.stockItemId ?? alloc.stock_item_id);
      const effectiveVendorId =
        alloc.source === 'stock' ? null : (options?.vendorId ?? alloc.vendor_id);

      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw new Error('Workstation is offline. Reconnect before inwarding stock.');
        }

        const res = await markAllocationReceived(alloc.id, {
          stockItemId: effectiveStockItemId,
          qtyReceived: effectiveQty,
          vendorId: effectiveVendorId,
          location: effectiveLocation,
          inwardBatchId: options?.inwardBatchId ?? null,
        });

        if (!isMountedRef.current) return false;

        const actualReceivedQty = res.qty_received ?? effectiveQty;
        const preservedPlannedQty = alloc.qty && alloc.qty > 0 ? alloc.qty : actualReceivedQty;
        const nextStatus = (res.order_status as UnifiedProductionOrder['status']) || order?.status;
        const batchSummary =
          !isService && res.inward_batch_id
            ? {
                id: res.inward_batch_id,
                batch_no: res.batch_no || 'BAT-LOT',
                location: effectiveLocation,
              }
            : null;

        patchAllocationField(
          alloc.id,
          {
            status: 'received',
            received_at: new Date().toISOString(),
            qty: preservedPlannedQty,
            qty_received: actualReceivedQty,
            stock_item_id: effectiveStockItemId ?? null,
            vendor_id: effectiveVendorId ?? null,
            location: effectiveLocation,
            inward_batch_id: isService ? null : res.inward_batch_id || null,
            receipt_id: isService ? null : res.receipt_id || null,
            inward_batch: batchSummary,
          },
          nextStatus
        );

        const supplierMap = new Map(suppliersRef.current.map((s) => [s.id, s]));
        const itemMap = new Map(itemsRef.current.map((i) => [i.id, i]));
        const enrichedRecent: MaterialAllocationWithVendorRelations = {
          ...alloc,
          status: 'received',
          received_at: new Date().toISOString(),
          qty: preservedPlannedQty,
          qty_received: actualReceivedQty,
          stock_item_id: effectiveStockItemId ?? null,
          vendor_id: effectiveVendorId ?? null,
          location: effectiveLocation,
          inward_batch_id: isService ? null : res.inward_batch_id || null,
          receipt_id: isService ? null : res.receipt_id || null,
          inward_batch: batchSummary,
          order: order ? { ...order, status: nextStatus || order.status } : null,
          client: order?.client ?? null,
          vendor: effectiveVendorId ? supplierMap.get(effectiveVendorId) ?? null : null,
          stock_item: effectiveStockItemId ? itemMap.get(effectiveStockItemId) ?? null : null,
        };

        setRecentlyReceived((prev) => [
          enrichedRecent,
          ...prev.filter((p) => p.id !== alloc.id),
        ]);

        const undoAction = canReverseAllocation
          ? {
              action: {
                label: 'UNDO',
                onClick: () => {
                  void (async () => {
                    loadSeqRef.current += 1;
                    inFlightMutationsRef.current += 1;
                    try {
                      const revRes = await revertAllocationToPending(alloc.id);
                      if (!isMountedRef.current) return;
                      toast.success(`Reverted ${alloc.component_name} back to pending`);
                      patchAllocationField(
                        alloc.id,
                        {
                          status: 'pending',
                          received_at: null,
                          qty_received: null,
                          inward_batch_id: null,
                          receipt_id: null,
                          inward_batch: null,
                        },
                        (revRes.order_status as UnifiedProductionOrder['status']) || undefined
                      );
                      setRecentlyReceived((prev) => prev.filter((p) => p.id !== alloc.id));
                      pendingSilentReloadRef.current = true;
                    } catch (revErr) {
                      if (!isMountedRef.current) return;
                      toast.error(getErrorMessage(revErr, 'Failed to revert component'));
                    } finally {
                      inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
                      drainPendingSilentReload();
                    }
                  })();
                },
              },
            }
          : undefined;

        const batchNote = res.batch_no ? ` (${res.batch_no})` : '';
        const isStockNonBottle =
          !isService && alloc.source === 'stock' && !res.inward_batch_id && !res.receipt_id;
        toast.success(
          isService
            ? `Marked ${alloc.component_name} done for ${order?.order_no || 'order'} (uses order bottles — no duplicate inward).`
            : isStockNonBottle
            ? `Stock verified for ${alloc.component_name} on ${order?.order_no || 'order'} (consumed on floor move).`
            : `Inwarded ${alloc.component_name}${batchNote} for ${order?.order_no || 'order'}!`,
          undoAction
        );
        if (res.stock_warning) {
          toast.warning(res.stock_warning);
        }

        pendingSilentReloadRef.current = true;
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to receive and inward component'));
        pendingSilentReloadRef.current = true;
        return false;
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        drainPendingSilentReload();
      }
    },
    [
      canEditOrders,
      canAllocateStockBom,
      canReverseAllocation,
      patchAllocationField,
      toast,
      drainPendingSilentReload,
    ]
  );

  // Revert a received allocation back to pending
  const executeRevertAllocation = useCallback(
    async (
      alloc: MaterialAllocation,
      orderStatus?: UnifiedProductionOrder['status']
    ): Promise<boolean> => {
      if (!canReverseAllocation) {
        toast.error('Permission denied: Only Admin and Inventory Controller can revert received allocations.');
        return false;
      }
      if (orderStatus === 'completed' || orderStatus === 'cancelled') {
        toast.error('Cannot revert allocations on completed or cancelled orders.');
        return false;
      }

      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;

      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw new Error('Workstation is offline. Reconnect before reverting allocations.');
        }

        const res = await revertAllocationToPending(alloc.id);
        if (!isMountedRef.current) return false;

        patchAllocationField(
          alloc.id,
          {
            status: 'pending',
            received_at: null,
            qty_received: null,
            inward_batch_id: null,
            receipt_id: null,
            inward_batch: null,
          },
          (res.order_status as UnifiedProductionOrder['status']) || undefined
        );
        setRecentlyReceived((prev) => prev.filter((p) => p.id !== alloc.id));
        toast.info(`Reverted ${alloc.component_name} back to pending`);
        pendingSilentReloadRef.current = true;
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to revert component'));
        return false;
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        drainPendingSilentReload();
      }
    },
    [canReverseAllocation, patchAllocationField, toast, drainPendingSilentReload]
  );

  // Flush dirty drafts on an allocation before receiving or opening modal
  const flushAllocationDrafts = useCallback(
    async (
      alloc: MaterialAllocation,
      drafts?: AllocationDraftOverride
    ): Promise<{ ok: boolean; alloc: MaterialAllocation }> => {
      if (!drafts) return { ok: true, alloc };
      let nextAlloc = { ...alloc };

      const commitOrAwaitField = async (
        field: 'description' | 'qty' | 'location' | 'timeline' | 'printing_details',
        desiredVal: string | number | PrintingBottleEntry[] | null,
        currentSavedVal: string | number | PrintingBottleEntry[] | null
      ): Promise<boolean> => {
        const fieldKey = `${alloc.id}:${field}`;
        const inFlightPromise = inFlightFieldPromiseRef.current.get(fieldKey);
        const inFlightTarget = inFlightFieldTargetRef.current.get(fieldKey);
        const targetComparable =
          field === 'printing_details'
            ? serializePrintingDetails(desiredVal as PrintingBottleEntry[] | null)
            : desiredVal;
        const currentComparable =
          field === 'printing_details'
            ? serializePrintingDetails(currentSavedVal as PrintingBottleEntry[] | null)
            : currentSavedVal;

        if (inFlightPromise && inFlightTarget === targetComparable) {
          return await inFlightPromise;
        }
        if (targetComparable === currentComparable) {
          return true;
        }
        return await handleAllocationFieldChange(alloc.id, field, desiredVal);
      };

      let flushedPrinting = false;
      if (drafts.printing_details !== undefined) {
        const normalizedDetails = normalizePrintingDetails(drafts.printing_details);
        const ok = await commitOrAwaitField(
          'printing_details',
          normalizedDetails,
          alloc.printing_details ?? []
        );
        if (!ok) return { ok: false, alloc: nextAlloc };
        const derivedQty = sumPrintingDetailsQty(normalizedDetails);
        nextAlloc = {
          ...nextAlloc,
          printing_details: normalizedDetails,
          ...(derivedQty > 0 ? { qty: derivedQty } : {}),
        };
        flushedPrinting = derivedQty > 0;
      }

      if (drafts.description !== undefined) {
        const normalizedDesc = drafts.description?.trim() || null;
        const ok = await commitOrAwaitField('description', normalizedDesc, alloc.description ?? null);
        if (!ok) return { ok: false, alloc: nextAlloc };
        nextAlloc = { ...nextAlloc, description: normalizedDesc };
      }

      if (!flushedPrinting && drafts.qty !== undefined && drafts.qty > 0) {
        const ok = await commitOrAwaitField('qty', drafts.qty, alloc.qty ?? null);
        if (!ok) return { ok: false, alloc: nextAlloc };
        nextAlloc = { ...nextAlloc, qty: drafts.qty };
      }

      if (drafts.location !== undefined) {
        const normalizedLoc = drafts.location?.trim() || null;
        const ok = await commitOrAwaitField('location', normalizedLoc, alloc.location ?? null);
        if (!ok) return { ok: false, alloc: nextAlloc };
        nextAlloc = { ...nextAlloc, location: normalizedLoc ?? 'Raw Stock Bay A' };
      }

      if (drafts.timeline !== undefined) {
        const normalizedTimeline = drafts.timeline || null;
        const ok = await commitOrAwaitField('timeline', normalizedTimeline, alloc.timeline ?? null);
        if (!ok) return { ok: false, alloc: nextAlloc };
        nextAlloc = { ...nextAlloc, timeline: normalizedTimeline };
      }

      return { ok: true, alloc: nextAlloc };
    },
    [handleAllocationFieldChange]
  );

  // Initiate Receive (1-click if SKU linked or service, otherwise open ReceiveAllocationModal)
  const handleInitiateReceive = useCallback(
    async (
      alloc: MaterialAllocation,
      order: UnifiedProductionOrder | null,
      drafts?: AllocationDraftOverride
    ) => {
      const canInitiateThis =
        canEditOrders || (alloc.source === 'stock' && canAllocateStockBom);
      if (!canInitiateThis) {
        toast.error('Permission denied: You do not have permission to mark components received.');
        return;
      }
      if (order && (order.status === 'completed' || order.status === 'cancelled')) {
        toast.error(`Order ${order.order_no} is ${order.status} and locked.`);
        return;
      }

      const { ok, alloc: flushed } = canEditOrders
        ? await flushAllocationDrafts(alloc, drafts)
        : { ok: true, alloc };
      if (!ok) return;
      const isService = isServiceComponent(flushed.component_name);

      if (isService) {
        await executeReceiveAllocation(flushed, order, {
          stockItemId: null,
          qtyReceived: flushed.qty || order?.total_qty || 1,
          location: flushed.location || 'Raw Stock Bay A',
          vendorId: flushed.vendor_id,
        });
        return;
      }

      const linkedItem = flushed.stock_item_id
        ? itemsRef.current.find((i) => i.id === flushed.stock_item_id)
        : undefined;
      const isStockBottle =
        flushed.source === 'stock' &&
        (flushed.component_name.toLowerCase().includes('bottle') ||
          Boolean(linkedItem?.category?.toLowerCase().includes('bottle')) ||
          Boolean(linkedItem?.category?.toLowerCase().includes('glass')));

      if (flushed.stock_item_id && !isStockBottle) {
        await executeReceiveAllocation(flushed, order, {
          stockItemId: flushed.stock_item_id,
          qtyReceived: flushed.qty || order?.total_qty || 1,
          location: flushed.location || 'Raw Stock Bay A',
          vendorId: flushed.vendor_id,
        });
        return;
      }

      const searchTarget = (flushed.description || flushed.component_name).trim().toLowerCase();
      const exactMatch = !flushed.stock_item_id
        ? itemsRef.current.find((i) => i.name.trim().toLowerCase() === searchTarget)
        : undefined;

      setReceiveModalTarget({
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
      });
    },
    [canEditOrders, canAllocateStockBom, executeReceiveAllocation, flushAllocationDrafts, toast]
  );

  // Explicit modal trigger for partial qty / custom bay / SKU link
  const handleOpenCustomReceive = useCallback(
    async (
      alloc: MaterialAllocation,
      order: UnifiedProductionOrder | null,
      drafts?: AllocationDraftOverride
    ) => {
      const canCustomThis =
        canEditOrders || (alloc.source === 'stock' && canAllocateStockBom);
      if (!canCustomThis) {
        toast.error('Permission denied: You do not have permission to receive components.');
        return;
      }
      if (order && (order.status === 'completed' || order.status === 'cancelled')) {
        toast.error(`Order ${order.order_no} is ${order.status} and locked.`);
        return;
      }

      const { ok, alloc: flushed } = canEditOrders
        ? await flushAllocationDrafts(alloc, drafts)
        : { ok: true, alloc };
      if (!ok) return;
      const searchTarget = (flushed.description || flushed.component_name).trim().toLowerCase();
      const exactMatch = !flushed.stock_item_id
        ? itemsRef.current.find((i) => i.name.trim().toLowerCase() === searchTarget)
        : undefined;

      setReceiveModalTarget({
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
      });
    },
    [canEditOrders, canAllocateStockBom, flushAllocationDrafts, toast]
  );

  // Bulk Receive from PendingBySupplierPanel (atomic single RPC with skuMappings)
  const executeBulkVendorReceive = useCallback(
    async (
      vendor: Supplier,
      targetItems: MaterialAllocationWithVendorRelations[],
      skuMappings: Record<string, string>,
      location?: string
    ): Promise<boolean> => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to bulk receive components.');
        return false;
      }

      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;

      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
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

        if (!isMountedRef.current) return false;

        const allocResultMap = new Map(
          (result.allocations || []).map((a) => [a.allocation_id, a])
        );
        const itemMap = new Map(itemsRef.current.map((i) => [i.id, i]));
        const effectiveLoc = location?.trim() || 'Raw Stock Bay A';
        const receivedAt = new Date().toISOString();

        for (const ti of targetItems) {
          const isService = isServiceComponent(ti.component_name);
          const resItem = allocResultMap.get(ti.id);
          const skuId = isService ? null : (sanitizedMappings[ti.id] || ti.stock_item_id || null);
          const actualQty = resItem?.qty_received ?? (ti.qty || ti.order?.total_qty || 1);
          const plannedQty = ti.qty && ti.qty > 0 ? ti.qty : actualQty;
          const batchSummary =
            !isService && resItem?.inward_batch_id
              ? {
                  id: resItem.inward_batch_id,
                  batch_no: resItem.batch_no || 'BAT-LOT',
                  location: effectiveLoc,
                }
              : !isService
              ? ti.inward_batch ?? null
              : null;

          patchAllocationField(
            ti.id,
            {
              status: 'received',
              received_at: receivedAt,
              qty: plannedQty,
              qty_received: actualQty,
              stock_item_id: skuId,
              location: effectiveLoc,
              inward_batch_id: isService ? null : resItem?.inward_batch_id || ti.inward_batch_id || null,
              receipt_id: isService ? null : resItem?.receipt_id || ti.receipt_id || null,
              inward_batch: batchSummary,
            },
            (resItem?.order_status as UnifiedProductionOrder['status']) || undefined
          );
        }

        const targetIdSet = new Set(ids);
        const enrichedRecent: MaterialAllocationWithVendorRelations[] = targetItems.map((ti) => {
          const isService = isServiceComponent(ti.component_name);
          const resItem = allocResultMap.get(ti.id);
          const skuId = isService ? null : (sanitizedMappings[ti.id] || ti.stock_item_id || null);
          const resolvedStockItem = skuId ? itemMap.get(skuId) ?? ti.stock_item ?? null : null;
          const actualQty = resItem?.qty_received ?? (ti.qty || ti.order?.total_qty || 1);
          return {
            ...ti,
            stock_item_id: skuId,
            stock_item: resolvedStockItem,
            status: 'received',
            received_at: receivedAt,
            qty: ti.qty && ti.qty > 0 ? ti.qty : actualQty,
            qty_received: actualQty,
            location: effectiveLoc,
            inward_batch_id: isService ? null : resItem?.inward_batch_id || ti.inward_batch_id || null,
            receipt_id: isService ? null : resItem?.receipt_id || ti.receipt_id || null,
            inward_batch:
              !isService && resItem?.inward_batch_id
                ? {
                    id: resItem.inward_batch_id,
                    batch_no: resItem.batch_no || 'BAT-LOT',
                    location: effectiveLoc,
                  }
                : !isService
                ? ti.inward_batch ?? null
                : null,
          };
        });

        setRecentlyReceived((prev) => [
          ...enrichedRecent,
          ...prev.filter((p) => !targetIdSet.has(p.id)),
        ]);

        const undoAction = canReverseAllocation
          ? {
              action: {
                label: 'UNDO',
                onClick: () => {
                  void (async () => {
                    loadSeqRef.current += 1;
                    inFlightMutationsRef.current += 1;
                    try {
                      await batchRevertAllocationsToPending(ids);
                      if (!isMountedRef.current) return;
                      for (const ti of targetItems) {
                        patchAllocationField(ti.id, {
                          status: 'pending',
                          received_at: null,
                          qty_received: null,
                          inward_batch_id: null,
                          receipt_id: null,
                          inward_batch: null,
                        });
                      }
                      setRecentlyReceived((prev) => prev.filter((p) => !targetIdSet.has(p.id)));
                      toast.info(`Reverted ${targetItems.length} components back to pending`);
                      pendingSilentReloadRef.current = true;
                    } catch (revErr) {
                      if (!isMountedRef.current) return;
                      toast.error(getErrorMessage(revErr, 'Failed to undo bulk receiving'));
                    } finally {
                      inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
                      drainPendingSilentReload();
                    }
                  })();
                },
              },
            }
          : undefined;

        const allService = targetItems.every((ti) => isServiceComponent(ti.component_name));
        toast.success(
          allService
            ? `Marked ${result.received_count} finishing job(s) done from ${vendor.name} (no duplicate inward)!`
            : `Inwarded ${result.received_count} components from ${vendor.name}!`,
          undoAction
        );
        pendingSilentReloadRef.current = true;
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to bulk receive components'));
        return false;
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        drainPendingSilentReload();
      }
    },
    [canEditOrders, canReverseAllocation, patchAllocationField, toast, drainPendingSilentReload]
  );

  // Duplicate a BOM component row
  const handleDuplicateAllocationRow = useCallback(
    async (orderId: string, sourceAlloc: MaterialAllocation) => {
      if (duplicatingAllocId) return;
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to add component rows.');
        return;
      }
      const order = orders.find((o) => o.id === orderId);
      if (order && (order.status === 'completed' || order.status === 'cancelled')) {
        toast.error(`Cannot modify archived order ${order.order_no}.`);
        return;
      }

      setDuplicatingAllocId(sourceAlloc.id);
      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;

      try {
        const created = await addAllocationRow({
          order_id: orderId,
          component_name: sourceAlloc.component_name,
          sort_order: sourceAlloc.sort_order,
          source: sourceAlloc.source,
          qty: sourceAlloc.qty || order?.total_qty || 0,
          description: null,
          printing_details: [],
          location: sourceAlloc.location || 'Raw Stock Bay A',
        });
        if (!isMountedRef.current) return;

        toast.success(`Added another line for "${sourceAlloc.component_name}"`);
        setOrders((prev) =>
          prev.map((ord) =>
            ord.id === orderId
              ? {
                  ...ord,
                  material_allocations: sortAllocations([
                    ...ord.material_allocations,
                    { ...created, inward_batch: null },
                  ]),
                }
              : ord
          )
        );
        pendingSilentReloadRef.current = true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to add component line'));
      } finally {
        setDuplicatingAllocId(null);
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        drainPendingSilentReload();
      }
    },
    [canEditOrders, duplicatingAllocId, orders, toast, drainPendingSilentReload]
  );

  // Add Custom Component Row
  const handleAddCustomAllocationRow = useCallback(
    async (orderId: string, componentName: string): Promise<boolean> => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to add component rows.');
        return false;
      }
      const trimmed = componentName.trim();
      if (!trimmed) return false;

      const order = orders.find((o) => o.id === orderId);
      if (order && (order.status === 'completed' || order.status === 'cancelled')) {
        toast.error(`Cannot modify archived order ${order.order_no}.`);
        return false;
      }

      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;

      try {
        const created = await addAllocationRow({
          order_id: orderId,
          component_name: trimmed,
          qty: order?.total_qty || 0,
        });
        if (!isMountedRef.current) return false;

        toast.success(`Added component "${trimmed}"`);
        setOrders((prev) =>
          prev.map((ord) =>
            ord.id === orderId
              ? {
                  ...ord,
                  material_allocations: sortAllocations([
                    ...ord.material_allocations,
                    { ...created, inward_batch: null },
                  ]),
                }
              : ord
          )
        );
        pendingSilentReloadRef.current = true;
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to add component'));
        return false;
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        drainPendingSilentReload();
      }
    },
    [canEditOrders, orders, toast, drainPendingSilentReload]
  );

  // Delete Pending Allocation Row
  const handleDeleteAllocationRow = useCallback(
    async (allocationId: string, componentName: string) => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to delete component rows.');
        return;
      }
      const order = orders.find((o) => o.material_allocations.some((a) => a.id === allocationId));
      if (order && (order.status === 'completed' || order.status === 'cancelled')) {
        toast.error(`Cannot modify archived order ${order.order_no}.`);
        return;
      }

      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;

      try {
        await deleteAllocation(allocationId);
        if (!isMountedRef.current) return;
        toast.info(`Removed component "${componentName}"`);
        setOrders((prev) =>
          prev.map((ord) => ({
            ...ord,
            material_allocations: ord.material_allocations.filter((a) => a.id !== allocationId),
          }))
        );
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to remove component'));
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        drainPendingSilentReload();
      }
    },
    [canEditOrders, orders, toast, drainPendingSilentReload]
  );

  // Section 6 Batch Details CRUD
  const handleAddBatchDetail = useCallback(
    async (
      orderId: string,
      payload: {
        fragrance_name: string;
        party_name?: string | null;
        variants: OrderBatchDetailVariant[];
      }
    ): Promise<boolean> => {
      if (!canEditOrders) {
        toast.error('Permission denied: Only Admin and Procurement Officer can add batch details.');
        return false;
      }
      const targetOrder = orders.find((o) => o.id === orderId);
      if (targetOrder && (targetOrder.status === 'completed' || targetOrder.status === 'cancelled')) {
        toast.error(`Cannot modify archived order ${targetOrder.order_no}.`);
        return false;
      }

      const existing = targetOrder?.batch_details ?? [];
      const nextSortOrder =
        existing.reduce((max, row) => Math.max(max, row.sort_order || 0), 0) + 1;

      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;

      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw new Error('Workstation is offline. Reconnect before saving batch details.');
        }
        const created = await addOrderBatchDetail({
          order_id: orderId,
          fragrance_name: payload.fragrance_name,
          party_name: payload.party_name,
          variants: payload.variants,
          sort_order: nextSortOrder,
        });
        if (!isMountedRef.current) return false;

        setOrders((prev) =>
          prev.map((ord) =>
            ord.id === orderId
              ? {
                  ...ord,
                  batch_details: sortBatchDetails([...(ord.batch_details ?? []), created]),
                }
              : ord
          )
        );
        toast.success(`Added fragrance "${created.fragrance_name}" to Batch Details`);
        pendingSilentReloadRef.current = true;
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to add fragrance batch detail'));
        return false;
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        drainPendingSilentReload();
      }
    },
    [canEditOrders, orders, toast, drainPendingSilentReload]
  );

  const handleUpdateBatchDetail = useCallback(
    async (
      orderId: string,
      batchDetailId: string,
      patch: Partial<Pick<OrderBatchDetail, 'fragrance_name' | 'party_name' | 'variants'>>
    ): Promise<boolean> => {
      if (!canEditOrders) {
        toast.error('Permission denied: Only Admin and Procurement Officer can update batch details.');
        return false;
      }
      const targetOrder = orders.find((o) => o.id === orderId);
      if (targetOrder && (targetOrder.status === 'completed' || targetOrder.status === 'cancelled')) {
        toast.error(`Order ${targetOrder.order_no} is ${targetOrder.status} and locked.`);
        return false;
      }
      const existingRow = targetOrder?.batch_details?.find((b) => b.id === batchDetailId);
      if (!existingRow) return false;

      const patchKeys = Object.keys(patch).sort().join(',');
      const seqKey = `${batchDetailId}:${patchKeys}`;
      if (!inflightBaselineRef.current.has(seqKey)) {
        inflightBaselineRef.current.set(seqKey, {
          fragrance_name: existingRow.fragrance_name,
          party_name: existingRow.party_name,
          variants: existingRow.variants,
          total_qty: existingRow.total_qty,
        });
      }
      const seq = (batchFieldSeqRef.current.get(seqKey) ?? 0) + 1;
      batchFieldSeqRef.current.set(seqKey, seq);

      const optimisticPatch: Partial<OrderBatchDetail> = { ...patch };
      if (patch.fragrance_name !== undefined) {
        optimisticPatch.fragrance_name = patch.fragrance_name.trim();
      }
      if (patch.party_name !== undefined) {
        optimisticPatch.party_name = patch.party_name?.trim() || null;
      }
      if (patch.variants !== undefined) {
        optimisticPatch.total_qty = patch.variants.reduce((sum, v) => sum + (Number(v.qty) || 0), 0);
      }

      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;
      setOrders((prev) =>
        prev.map((ord) =>
          ord.id === orderId
            ? {
                ...ord,
                batch_details: (ord.batch_details ?? []).map((b) =>
                  b.id === batchDetailId ? { ...b, ...optimisticPatch } : b
                ),
              }
            : ord
        )
      );

      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw new Error('Workstation is offline. Reconnect before updating batch details.');
        }
        const saved = await updateOrderBatchDetail(batchDetailId, patch);
        if (!isMountedRef.current) return false;
        if (batchFieldSeqRef.current.get(seqKey) === seq) {
          inflightBaselineRef.current.delete(seqKey);
          setOrders((prev) =>
            prev.map((ord) =>
              ord.id === orderId
                ? {
                    ...ord,
                    batch_details: (ord.batch_details ?? []).map((b) =>
                      b.id === batchDetailId ? saved : b
                    ),
                  }
                : ord
            )
          );
        }
        return true;
      } catch (err) {
        if (!isMountedRef.current) return false;
        if (batchFieldSeqRef.current.get(seqKey) === seq) {
          const baseline = inflightBaselineRef.current.get(seqKey) as Partial<OrderBatchDetail> | undefined;
          inflightBaselineRef.current.delete(seqKey);
          if (baseline) {
            setOrders((prev) =>
              prev.map((ord) =>
                ord.id === orderId
                  ? {
                      ...ord,
                      batch_details: (ord.batch_details ?? []).map((b) =>
                        b.id === batchDetailId ? { ...b, ...baseline } : b
                      ),
                    }
                  : ord
              )
            );
          }
        }
        toast.error(getErrorMessage(err, 'Failed to update batch detail'));
        return false;
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        drainPendingSilentReload();
      }
    },
    [canEditOrders, orders, toast, drainPendingSilentReload]
  );

  const handleDeleteBatchDetail = useCallback(
    async (orderId: string, batchDetailId: string): Promise<boolean> => {
      if (!canEditOrders) {
        toast.error('Permission denied: Only Admin and Procurement Officer can remove batch details.');
        return false;
      }
      const targetOrder = orders.find((o) => o.id === orderId);
      if (targetOrder && (targetOrder.status === 'completed' || targetOrder.status === 'cancelled')) {
        toast.error(`Cannot modify archived order ${targetOrder.order_no}.`);
        return false;
      }
      const previousList = targetOrder?.batch_details ?? [];
      const removed = previousList.find((b) => b.id === batchDetailId);
      if (!removed) return false;

      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;
      setOrders((prev) =>
        prev.map((ord) =>
          ord.id === orderId
            ? {
                ...ord,
                batch_details: (ord.batch_details ?? []).filter((b) => b.id !== batchDetailId),
              }
            : ord
        )
      );

      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw new Error('Workstation is offline. Reconnect before removing batch details.');
        }
        await deleteOrderBatchDetail(batchDetailId);
        if (!isMountedRef.current) return false;
        toast.info(`Removed fragrance "${removed.fragrance_name}"`);
        pendingSilentReloadRef.current = true;
        return true;
      } catch (err) {
        if (!isMountedRef.current) return false;
        setOrders((prev) =>
          prev.map((ord) =>
            ord.id === orderId
              ? {
                  ...ord,
                  batch_details: sortBatchDetails([...(ord.batch_details ?? []), removed]),
                }
              : ord
          )
        );
        toast.error(getErrorMessage(err, 'Failed to remove batch detail'));
        return false;
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        drainPendingSilentReload();
      }
    },
    [canEditOrders, orders, toast, drainPendingSilentReload]
  );

  // Complete Order
  const handleCompleteOrder = useCallback(
    async (order: UnifiedProductionOrder): Promise<boolean> => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to complete orders.');
        return false;
      }
      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;
      let released = false;
      const release = () => {
        if (!released) {
          released = true;
          inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        }
      };
      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw new Error('Workstation is offline. Reconnect before completing orders.');
        }
        await completeProductionOrder(order.id);
        if (!isMountedRef.current) return false;
        toast.success(`Order ${order.order_no} marked completed! Moved to Order History.`);
        release();
        await loadData(false);
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to complete order'));
        return false;
      } finally {
        release();
        drainPendingSilentReload();
      }
    },
    [canEditOrders, loadData, toast, drainPendingSilentReload]
  );

  // Update Active Order Header (with optional pending BOM qty sync)
  const handleUpdateOrder = useCallback(
    async (
      orderId: string,
      payload: {
        product_name: string;
        total_qty: number;
        order_date?: string;
        due_date: string | null;
        variants: string[];
        notes: string | null;
        syncPendingBomQty?: boolean;
      }
    ): Promise<boolean> => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to edit production orders.');
        return false;
      }
      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;
      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw new Error('Workstation is offline. Reconnect before saving order changes.');
        }
        const updated = await updateProductionOrder(
          orderId,
          {
            product_name: payload.product_name,
            total_qty: payload.total_qty,
            ...(payload.order_date !== undefined ? { order_date: payload.order_date } : {}),
            due_date: payload.due_date,
            variants: payload.variants,
            notes: payload.notes,
          },
          { syncPendingBomQty: payload.syncPendingBomQty }
        );
        if (!isMountedRef.current) return false;
        setOrders((prev) =>
          prev.map((o) =>
            o.id === orderId
              ? {
                  ...o,
                  product_name: updated.product_name,
                  total_qty: updated.total_qty,
                  order_date: updated.order_date ?? o.order_date,
                  due_date: updated.due_date,
                  variants: updated.variants,
                  notes: updated.notes,
                  material_allocations: payload.syncPendingBomQty
                    ? o.material_allocations.map((a) =>
                        a.status === 'pending' && !(a.printing_details && a.printing_details.length > 0)
                          ? { ...a, qty: updated.total_qty }
                          : a
                      )
                    : o.material_allocations,
                }
              : o
          )
        );
        toast.success(
          payload.syncPendingBomQty
            ? `Updated order ${updated.order_no} & synced pending material quantities`
            : `Updated order ${updated.order_no}`
        );
        pendingSilentReloadRef.current = true;
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to update order'));
        return false;
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        drainPendingSilentReload();
      }
    },
    [canEditOrders, toast, drainPendingSilentReload]
  );

  // Cancel Order
  const handleCancelOrder = useCallback(
    async (order: UnifiedProductionOrder): Promise<boolean> => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to cancel orders.');
        return false;
      }
      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;
      let released = false;
      const release = () => {
        if (!released) {
          released = true;
          inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        }
      };
      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw new Error('Workstation is offline. Reconnect before cancelling orders.');
        }
        await cancelProductionOrder(order.id);
        if (!isMountedRef.current) return false;
        toast.info(`Order ${order.order_no} cancelled.`);
        release();
        await loadData(false);
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to cancel order'));
        return false;
      } finally {
        release();
        drainPendingSilentReload();
      }
    },
    [canEditOrders, loadData, toast, drainPendingSilentReload]
  );

  // Reopen Archived Order (Completed or Cancelled)
  const handleReopenOrder = useCallback(
    async (order: UnifiedProductionOrder): Promise<ProductionOrder | null> => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to reopen orders.');
        return null;
      }
      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;
      let released = false;
      const release = () => {
        if (!released) {
          released = true;
          inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        }
      };
      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw new Error('Workstation is offline. Reconnect before reopening orders.');
        }
        const reopened = await reopenProductionOrder(order.id);
        if (!isMountedRef.current) return null;
        setPinnedOrderId(undefined);
        hasInitializedExpansionRef.current = true;
        setExpandedOrderIds(new Set([reopened.id]));
        toast.success(`Order ${reopened.order_no} reopened (${reopened.status.replace('_', ' ')}).`);
        release();
        await loadData(false);
        return reopened;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to reopen order'));
        return null;
      } finally {
        release();
        drainPendingSilentReload();
      }
    },
    [canEditOrders, loadData, toast, drainPendingSilentReload]
  );

  // Repeat Archived Order inside OrdersView
  const handleRepeatOrder = useCallback(
    async (order: UnifiedProductionOrder): Promise<ProductionOrder | null> => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to repeat orders.');
        return null;
      }
      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;
      let released = false;
      const release = () => {
        if (!released) {
          released = true;
          inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        }
      };
      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw new Error('Workstation is offline. Reconnect before cloning orders.');
        }
        const cloned = await repeatOrder(order.id);
        if (!isMountedRef.current) return null;
        setPinnedOrderId(undefined);
        hasInitializedExpansionRef.current = true;
        setExpandedOrderIds(new Set([cloned.id]));
        toast.success(`Order cloned as ${cloned.order_no} with all material rows reset to pending.`);
        release();
        await loadData(false);
        return cloned;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to repeat order'));
        return null;
      } finally {
        release();
        drainPendingSilentReload();
      }
    },
    [canEditOrders, loadData, toast, drainPendingSilentReload]
  );

  // Manual Follow-Up Initialization for Active Orders with Missing Steps
  const handleInitFollowUpSteps = useCallback(
    async (orderId: string): Promise<boolean> => {
      if (!canEditFollowUps) {
        toast.error('Permission denied: Only Admin and Procurement Officer can initialize checkpoints.');
        return false;
      }
      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;
      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw new Error('Workstation is offline. Reconnect before initializing checkpoints.');
        }
        const seeded = await initOrderFollowUp(orderId);
        if (!isMountedRef.current) return false;
        setOrders((prev) =>
          prev.map((o) => (o.id === orderId ? { ...o, follow_up_steps: seeded } : o))
        );
        toast.success('Initialized follow-up checkpoints.');
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to initialize follow-up checkpoints'));
        return false;
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        drainPendingSilentReload();
      }
    },
    [canEditFollowUps, toast, drainPendingSilentReload]
  );

  // Delete Order
  const handleDeleteOrder = useCallback(
    async (order: UnifiedProductionOrder): Promise<boolean> => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to delete production orders.');
        return false;
      }
      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;
      try {
        await deleteProductionOrder(order.id);
        if (!isMountedRef.current) return false;
        toast.success(`Order ${order.order_no} deleted`);
        setOrders((prev) => prev.filter((o) => o.id !== order.id));
        setRecentlyReceived((prev) => prev.filter((r) => r.order_id !== order.id));
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to delete order'));
        return false;
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        drainPendingSilentReload();
      }
    },
    [canEditOrders, toast, drainPendingSilentReload]
  );

  // Batch Create Production Orders
  const handleCreateBatchOrders = useCallback(
    async (
      payloads: Array<{
        client_id: string;
        product_name: string;
        variants?: unknown[];
        total_qty?: number;
        order_date?: string;
        due_date?: string | null;
        notes?: string | null;
      }>,
      onProgress?: (index: number, total: number) => void
    ): Promise<{
      succeeded: ProductionOrder[];
      failed: Array<{ index: number; error: string; product_name: string }>;
    }> => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to create production orders.');
        return { succeeded: [], failed: [] };
      }

      loadSeqRef.current += 1;
      inFlightMutationsRef.current += 1;
      let released = false;
      const release = () => {
        if (!released) {
          released = true;
          inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        }
      };

      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw new Error('Workstation is offline. Reconnect before creating production orders.');
        }
        const { succeeded, failed } = await createMultipleProductionOrders(
          payloads,
          (idx, total) => onProgress?.(idx, total)
        );
        if (succeeded.length > 0) {
          setPinnedOrderId(undefined);
          hasInitializedExpansionRef.current = true;
          setExpandedOrderIds((prev) =>
            succeeded.length === 1
              ? new Set([succeeded[0].id])
              : new Set([...prev, ...succeeded.map((s) => s.id)])
          );
          release();
          await loadData(false);
        }
        return {
          succeeded,
          failed: failed.map((f) => ({
            index: f.index,
            error: f.error,
            product_name: f.payload.product_name,
          })),
        };
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to create production orders'));
        return { succeeded: [], failed: [] };
      } finally {
        release();
        drainPendingSilentReload();
      }
    },
    [canEditOrders, loadData, toast, drainPendingSilentReload]
  );

  // Quick Create Client
  const handleCreateQuickClient = useCallback(
    async (payload: {
      name: string;
      company_name?: string | null;
      phone?: string | null;
      email?: string | null;
      preferences?: string | null;
    }): Promise<Client | null> => {
      if (!canPerform('manage_clients')) {
        toast.error('Permission denied: You do not have permission to create clients.');
        return null;
      }
      try {
        const created = await createClient(payload);
        setClients((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
        toast.success(`Client "${created.name}" created and selected!`);
        return created;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to create client'));
        return null;
      }
    },
    [canPerform, toast]
  );

  const toggleOrderExpand = useCallback((orderId: string) => {
    hasInitializedExpansionRef.current = true;
    setExpandedOrderIds((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  }, []);

  const expandOrders = useCallback((orderIds: string[]) => {
    hasInitializedExpansionRef.current = true;
    setExpandedOrderIds(new Set(orderIds));
  }, []);

  const collapseAllOrders = useCallback(() => {
    hasInitializedExpansionRef.current = true;
    setExpandedOrderIds(new Set());
  }, []);

  return {
    orders,
    recentlyReceived,
    recentSourceFilter,
    setRecentSourceFilter,
    recentLimit,
    loadMoreRecent,
    pendingVendorAllocations,
    orderReservedByItem,
    clients,
    suppliers,
    items,
    stages,
    loading,
    refreshing,
    error,
    includeCompleted,
    setIncludeCompleted,
    includeCancelled,
    setIncludeCancelled,
    expandedOrderIds,
    setExpandedOrderIds,
    setPinnedOrderId,
    hasInitializedExpansionRef,
    duplicatingAllocId,
    receiveModalTarget,
    setReceiveModalTarget,
    loadData,
    registerCreatedItems,
    handleStepStatusChange,
    handleStepMessageSave,
    handleAllocationFieldChange,
    handleInitiateReceive,
    handleOpenCustomReceive,
    executeReceiveAllocation,
    executeRevertAllocation,
    executeBulkVendorReceive,
    handleDuplicateAllocationRow,
    handleAddCustomAllocationRow,
    handleDeleteAllocationRow,
    handleAddBatchDetail,
    handleUpdateBatchDetail,
    handleDeleteBatchDetail,
    handleCompleteOrder,
    handleUpdateOrder,
    handleCancelOrder,
    handleReopenOrder,
    handleRepeatOrder,
    handleInitFollowUpSteps,
    handleDeleteOrder,
    handleCreateBatchOrders,
    handleCreateQuickClient,
    toggleOrderExpand,
    expandOrders,
    collapseAllOrders,
  };
}
