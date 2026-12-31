import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '@/components/Toast';
import { useAuth } from '@/lib/auth';
import { invalidateCache } from '@/lib/cache';
import {
  addAllocationRow,
  addOrderBatchDetail,
  cancelProductionOrder,
  checkOrdersSchemaReadiness,
  completeProductionOrder,
  createClient,
  createMultipleProductionOrders,
  deleteAllocation,
  deleteOrderBatchDetail,
  deleteProductionOrder,
  fetchClients,
  fetchFinishingLotStatuses,
  fetchFollowUpStages,
  fetchItems,
  fetchRecentlyReceivedAllocations,
  fetchSuppliers,
  fetchUnifiedOrders,
  forceDeleteRecord,
  formatForceDeleteCascadeNote,
  groupFinishingLotsByAllocationId,
  initOrderFollowUp,
  reopenProductionOrder,
  repeatOrder,
  updateProductionOrder,
  type OrdersSchemaReadiness,
} from '@/lib/queries';
import type {
  Client,
  FinishingLotStatus,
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
import { sortAllocations, type PrintingTrackEntry } from './orderBomUtils';
import { sortBatchDetails } from './orderContextualSections';
import {
  executeAllocationReceiveWorkflow,
  executeAllocationRevertWorkflow,
  executeBulkVendorReceiveWorkflow,
  executeCoatingReceiveWorkflow,
  executeCoatingSendWorkflow,
  executeFinishingRevertWorkflow,
  executeSetAllocationNotApplicableWorkflow,
  initiateAllocationReceiveWorkflow,
} from './ordersAllocationWorkflows';
import { createFieldMutationController } from './ordersFieldMutationController';
import { subscribeUnifiedOrdersRealtime } from './ordersRealtimeSubscription';
import type {
  AllocationDraftOverride,
  OrdersMutationRuntime,
  ReceiveModalTarget,
} from './ordersStoreTypes';

export type { AllocationDraftOverride, ReceiveModalTarget } from './ordersStoreTypes';

export function useUnifiedOrdersData(initialOrderId?: string) {
  const { canPerform, canForceDelete } = useAuth();
  const canEditOrders = canPerform('manage_orders');
  const canEditFollowUps = canPerform('manage_follow_ups');
  const canAllocateStockBom = canPerform('allocate_stock_bom');
  const canReverseAllocation = canPerform('revert_bom_allocation');
  const canSendOrderCoating = canPerform('send_order_coating');
  const canReceiveOrderCoating = canPerform('receive_order_coating');
  const canRevertFinishingEvent = canPerform('revert_finishing_event');
  const toast = useToast();

  const [pinnedOrderId, setPinnedOrderId] = useState<string | undefined>(initialOrderId);
  const [orders, setOrders] = useState<UnifiedProductionOrder[]>([]);
  const [finishingLots, setFinishingLots] = useState<FinishingLotStatus[]>([]);
  const [recentlyReceived, setRecentlyReceived] = useState<MaterialAllocationWithVendorRelations[]>([]);
  const [recentSourceFilter, setRecentSourceFilter] = useState<'all' | 'vendor' | 'stock'>('all');
  const [clients, setClients] = useState<Client[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [stages, setStages] = useState<FollowUpStage[]>([]);
  const [schemaReadiness, setSchemaReadiness] = useState<OrdersSchemaReadiness>({
    missingPrintingDetails: false,
    missingOrderDate: false,
    missingBatchDetails: false,
    missingFinishingReceipts: false,
  });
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
  const finishingLotsSeqRef = useRef(0);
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
  const ordersRef = useRef<UnifiedProductionOrder[]>(orders);
  const clientsRef = useRef<Client[]>(clients);
  const itemsRef = useRef<Item[]>(items);
  const suppliersRef = useRef<Supplier[]>(suppliers);
  const stagesRef = useRef<FollowUpStage[]>(stages);
  const canEditFollowUpsRef = useRef(canEditFollowUps);
  const canEditOrdersRef = useRef(canEditOrders);
  const canAllocateStockBomRef = useRef(canAllocateStockBom);
  const canReverseAllocationRef = useRef(canReverseAllocation);
  const canSendOrderCoatingRef = useRef(canSendOrderCoating);
  const canReceiveOrderCoatingRef = useRef(canReceiveOrderCoating);
  const canRevertFinishingEventRef = useRef(canRevertFinishingEvent);
  canEditFollowUpsRef.current = canEditFollowUps;
  canEditOrdersRef.current = canEditOrders;
  canAllocateStockBomRef.current = canAllocateStockBom;
  canReverseAllocationRef.current = canReverseAllocation;
  canSendOrderCoatingRef.current = canSendOrderCoating;
  canReceiveOrderCoatingRef.current = canReceiveOrderCoating;
  canRevertFinishingEventRef.current = canRevertFinishingEvent;
  const includeCompletedRef = useRef(includeCompleted);
  const includeCancelledRef = useRef(includeCancelled);
  const pinnedOrderIdRef = useRef(pinnedOrderId);
  const duplicatingAllocIdRef = useRef<string | null>(duplicatingAllocId);
  const schemaReadinessCheckedRef = useRef(false);
  const recentLocalMutationIdsRef = useRef<Map<string, number>>(new Map());
  const printingTrackByAllocRef = useRef<Map<string, PrintingTrackEntry>>(new Map());
  const loadDataRef = useRef<(isSilent?: boolean) => Promise<void>>(async () => {});
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const setOrdersAndRef = useCallback(
    (
      updater:
        | UnifiedProductionOrder[]
        | ((prev: UnifiedProductionOrder[]) => UnifiedProductionOrder[])
    ) => {
      setOrders((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        ordersRef.current = next;
        return next;
      });
    },
    []
  );

  const markLocalMutation = useCallback((id: string | null | undefined) => {
    if (!id) return;
    const now = Date.now();
    recentLocalMutationIdsRef.current.set(id, now + 2000);
    if (recentLocalMutationIdsRef.current.size > 200) {
      for (const [k, exp] of recentLocalMutationIdsRef.current.entries()) {
        if (exp <= now) recentLocalMutationIdsRef.current.delete(k);
      }
    }
  }, []);

  const isRecentLocalEcho = useCallback((id: string | null | undefined): boolean => {
    if (!id) return false;
    const exp = recentLocalMutationIdsRef.current.get(id);
    if (!exp) return false;
    if (exp <= Date.now()) {
      recentLocalMutationIdsRef.current.delete(id);
      return false;
    }
    return inFlightMutationsRef.current > 0;
  }, []);

  const drainPendingSilentReload = useCallback(() => {
    if (inFlightMutationsRef.current === 0 && pendingSilentReloadRef.current) {
      pendingSilentReloadRef.current = false;
      void loadDataRef.current(true);
    }
  }, []);

  useEffect(() => { ordersRef.current = orders; }, [orders]);
  useEffect(() => { clientsRef.current = clients; }, [clients]);
  useEffect(() => { includeCompletedRef.current = includeCompleted; }, [includeCompleted]);
  useEffect(() => { includeCancelledRef.current = includeCancelled; }, [includeCancelled]);
  useEffect(() => { pinnedOrderIdRef.current = pinnedOrderId; }, [pinnedOrderId]);
  useEffect(() => { duplicatingAllocIdRef.current = duplicatingAllocId; }, [duplicatingAllocId]);
  useEffect(() => { setPinnedOrderId(initialOrderId); }, [initialOrderId]);
  useEffect(() => { stagesRef.current = stages; }, [stages]);
  useEffect(() => { itemsRef.current = items; }, [items]);
  useEffect(() => { suppliersRef.current = suppliers; }, [suppliers]);
  useEffect(() => { recentSourceFilterRef.current = recentSourceFilter; }, [recentSourceFilter]);
  useEffect(() => { recentLimitRef.current = recentLimit; }, [recentLimit]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const runtimeRef = useRef<OrdersMutationRuntime | null>(null);
  if (!runtimeRef.current) {
    runtimeRef.current = {
      isMounted: () => isMountedRef.current,
      isOffline: () => typeof navigator !== 'undefined' && navigator.onLine === false,
      canEditOrders: () => canEditOrdersRef.current,
      canEditFollowUps: () => canEditFollowUpsRef.current,
      canAllocateStockBom: () => canAllocateStockBomRef.current,
      canReverseAllocation: () => canReverseAllocationRef.current,
      canSendOrderCoating: () => canSendOrderCoatingRef.current,
      canReceiveOrderCoating: () => canReceiveOrderCoatingRef.current,
      canRevertFinishingEvent: () => canRevertFinishingEventRef.current,
      beginMutation: (ids = []) => {
        loadSeqRef.current += 1;
        inFlightMutationsRef.current += 1;
        for (const id of ids) markLocalMutation(id);
        let released = false;
        return (shouldDrain = true) => {
          if (!released) {
            released = true;
            inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
          }
          if (shouldDrain) {
            drainPendingSilentReload();
          }
        };
      },
      markLocalIds: (ids) => {
        for (const id of ids) markLocalMutation(id);
      },
      drainPendingSilentReload,
      getOrders: () => ordersRef.current,
      updateOrders: setOrdersAndRef,
      patchStep: (orderId, stepId, patch) => {
        setOrdersAndRef((prev) =>
          prev.map((order) =>
            order.id !== orderId
              ? order
              : {
                  ...order,
                  follow_up_steps: order.follow_up_steps.map((step) =>
                    step.id === stepId ? { ...step, ...patch } : step
                  ),
                }
          )
        );
      },
      patchAllocation: (allocationId, patch, nextOrderStatus) => {
        setOrdersAndRef((prev) =>
          prev.map((order) => {
            if (!order.material_allocations.some((a) => a.id === allocationId)) return order;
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
      patchBatchDetail: (orderId, batchDetailId, patch) => {
        setOrdersAndRef((prev) =>
          prev.map((ord) =>
            ord.id !== orderId
              ? ord
              : {
                  ...ord,
                  batch_details: (ord.batch_details ?? []).map((b) =>
                    b.id === batchDetailId ? { ...b, ...patch } : b
                  ),
                }
          )
        );
      },
      getItems: () => itemsRef.current,
      getSuppliers: () => suppliersRef.current,
      prependRecentlyReceived: (rows) => {
        const incomingIds = new Set(rows.map((r) => r.id));
        setRecentlyReceived((prev) => [...rows, ...prev.filter((p) => !incomingIds.has(p.id))]);
      },
      removeRecentlyReceived: (predicate) => {
        setRecentlyReceived((prev) => prev.filter((row) => !predicate(row)));
      },
      toast: {
        success: (msg, titleOrAction) => toastRef.current.success(msg, titleOrAction),
        error: (msg, title) => toastRef.current.error(msg, title),
        info: (msg, title) => toastRef.current.info(msg, title),
        warning: (msg, title) => toastRef.current.warning(msg, title),
      },
    };
  }
  const runtime = runtimeRef.current;

  const fieldControllerRef = useRef<ReturnType<typeof createFieldMutationController> | null>(null);
  if (!fieldControllerRef.current) {
    fieldControllerRef.current = createFieldMutationController(runtime);
  }
  const fieldController = fieldControllerRef.current;

  const seedMissingFollowUpSteps = useCallback(
    async (
      sourceOrders: UnifiedProductionOrder[],
      stagesList: FollowUpStage[]
    ): Promise<UnifiedProductionOrder[]> => {
      if (!canEditFollowUpsRef.current) return sourceOrders;

      const activeStageKeys = stagesList.filter((s) => s.is_active).map((s) => s.step_key);
      const missingActive = sourceOrders.filter((o) => {
        if (o.status !== 'planning' && o.status !== 'in_progress') return false;
        if (attemptedInitOrderIdsRef.current.has(o.id)) return false;
        const existingSteps = o.follow_up_steps ?? [];
        if (existingSteps.length === 0) return true;
        if (activeStageKeys.length === 0) return false;
        const existingKeys = new Set(existingSteps.map((st) => st.step_key));
        return activeStageKeys.some((key) => !existingKeys.has(key));
      });

      if (missingActive.length === 0) return sourceOrders;

      missingActive.forEach((o) => {
        attemptedInitOrderIdsRef.current.add(o.id);
        markLocalMutation(o.id);
      });

      const seededResults = await Promise.allSettled(
        missingActive.map((o) => initOrderFollowUp(o.id))
      );
      if (!isMountedRef.current) return sourceOrders;

      const seededMap = new Map<string, OrderFollowUpStep[]>();
      missingActive.forEach((o, idx) => {
        const res = seededResults[idx];
        if (res.status === 'fulfilled') {
          seededMap.set(o.id, res.value);
        }
      });

      if (seededMap.size === 0) return sourceOrders;

      return sourceOrders.map((o) =>
        seededMap.has(o.id) ? { ...o, follow_up_steps: seededMap.get(o.id)! } : o
      );
    },
    [markLocalMutation]
  );

  const loadData = useCallback(
    async (isSilent = false) => {
      if (isSilent && inFlightMutationsRef.current > 0) {
        pendingSilentReloadRef.current = true;
        return;
      }

      const seq = ++loadSeqRef.current;
      const finishingSeq = finishingLotsSeqRef.current;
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

        const shouldCheckReadiness = !isSilent && !schemaReadinessCheckedRef.current;
        const reuseReferenceData = isSilent && hasLoadedOnceRef.current;

        const [
          ordersData,
          recentData,
          clientsData,
          suppliersData,
          itemsData,
          stagesData,
          readinessData,
          finishingLotsData,
        ] = await Promise.all([
          fetchUnifiedOrders({
            includeCompleted,
            includeCancelled,
            pinnedOrderId,
          }),
          fetchRecentlyReceivedAllocations(recentSourceFilterRef.current, recentLimitRef.current),
          reuseReferenceData && clientsRef.current.length > 0
            ? Promise.resolve(clientsRef.current)
            : fetchClients(),
          reuseReferenceData && suppliersRef.current.length > 0
            ? Promise.resolve(suppliersRef.current)
            : fetchSuppliers(),
          reuseReferenceData && itemsRef.current.length > 0
            ? Promise.resolve(itemsRef.current)
            : fetchItems(),
          (isSilent || reuseReferenceData) && stagesRef.current.length > 0
            ? Promise.resolve(stagesRef.current)
            : fetchFollowUpStages(),
          shouldCheckReadiness ? checkOrdersSchemaReadiness() : Promise.resolve(null),
          fetchFinishingLotStatuses().catch((err) => {
            console.warn('Failed to load finishing lot statuses:', err);
            return null;
          }),
        ]);

        if (!isMountedRef.current) return;

        if (seq !== loadSeqRef.current || inFlightMutationsRef.current > 0) {
          if (!isSilent) {
            pendingSilentReloadRef.current = true;
          }
          return;
        }

        let finalOrders = ordersData;
        if (!isSilent && canEditFollowUpsRef.current) {
          finalOrders = await seedMissingFollowUpSteps(ordersData, stagesData);
          if (!isMountedRef.current) return;
          if (seq !== loadSeqRef.current || inFlightMutationsRef.current > 0) {
            pendingSilentReloadRef.current = true;
            return;
          }
        }

        setOrdersAndRef(finalOrders);
        setRecentlyReceived(recentData);
        clientsRef.current = clientsData;
        setClients(clientsData);
        suppliersRef.current = suppliersData;
        setSuppliers(suppliersData);
        itemsRef.current = itemsData;
        setItems(itemsData);
        stagesRef.current = stagesData;
        setStages(stagesData);
        if (finishingLotsData !== null && finishingSeq === finishingLotsSeqRef.current) {
          setFinishingLots(finishingLotsData);
        }
        if (readinessData) {
          schemaReadinessCheckedRef.current = true;
          setSchemaReadiness(readinessData);
        }

        fieldController.pruneIdleBaselines();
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
    [includeCompleted, includeCancelled, pinnedOrderId, seedMissingFollowUpSteps, setOrdersAndRef, fieldController]
  );

  useEffect(() => { loadDataRef.current = loadData; }, [loadData]);
  useEffect(() => { void loadData(false); }, [loadData]);

  useEffect(() => {
    if (!canEditFollowUps || !hasLoadedOnceRef.current || ordersRef.current.length === 0) return;
    void (async () => {
      const seeded = await seedMissingFollowUpSteps(ordersRef.current, stagesRef.current);
      if (isMountedRef.current && seeded !== ordersRef.current) {
        setOrdersAndRef(seeded);
      }
    })();
  }, [canEditFollowUps, seedMissingFollowUpSteps, setOrdersAndRef]);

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

  const registerCreatedItems = useCallback((createdItems: Item[]) => {
    if (createdItems.length === 0) return;
    setItems((prev) => {
      const additions = createdItems.filter((item) => !prev.some((existing) => existing.id === item.id));
      const next = additions.length > 0 ? [...additions, ...prev] : prev;
      itemsRef.current = next;
      return next;
    });
  }, []);

  useEffect(() => {
    let finishingLotsTimer: ReturnType<typeof setTimeout> | null = null;

    const unsubscribe = subscribeUnifiedOrdersRealtime({
      isMounted: () => isMountedRef.current,
      isRecentLocalEcho,
      hasInFlightAllocationField: fieldController.hasInFlightAllocationField,
      getOrders: () => ordersRef.current,
      updateOrders: setOrdersAndRef,
      setRecentlyReceived,
      getItems: () => itemsRef.current,
      addHydratedItem: (item) => registerCreatedItems([item]),
      getSuppliers: () => suppliersRef.current,
      addHydratedSupplier: (supplier) => {
        setSuppliers((prev) => {
          const next = prev.some((s) => s.id === supplier.id)
            ? prev
            : [...prev, supplier].sort((a, b) => a.name.localeCompare(b.name));
          suppliersRef.current = next;
          return next;
        });
      },
      getQueryFlags: () => ({
        includeCompleted: includeCompletedRef.current,
        includeCancelled: includeCancelledRef.current,
        pinnedOrderId: pinnedOrderIdRef.current,
      }),
      getRecentQueryArgs: () => ({
        sourceFilter: recentSourceFilterRef.current,
        limit: recentLimitRef.current,
      }),
      nextRecentLoadSeq: () => ++recentLoadSeqRef.current,
      isCurrentRecentLoadSeq: (seq) => seq === recentLoadSeqRef.current,
      refreshFinishingLotsSilent: () => {
        if (finishingLotsTimer) clearTimeout(finishingLotsTimer);
        finishingLotsTimer = setTimeout(() => {
          finishingLotsTimer = null;
          if (!isMountedRef.current) return;
          invalidateCache('finishing_lots');
          const seq = ++finishingLotsSeqRef.current;
          void fetchFinishingLotStatuses()
            .then((lots) => {
              if (isMountedRef.current && seq === finishingLotsSeqRef.current) {
                setFinishingLots(lots);
              }
            })
            .catch(() => {});
        }, 250);
      },
      triggerSilentReload: () => {
        void loadDataRef.current(true);
      },
    });

    return () => {
      if (finishingLotsTimer) {
        clearTimeout(finishingLotsTimer);
        finishingLotsTimer = null;
      }
      unsubscribe();
    };
  }, [isRecentLocalEcho, setOrdersAndRef, fieldController, registerCreatedItems]);

  const flushPendingFieldSaves = useCallback(
    () => fieldController.flushPendingFieldSaves(),
    [fieldController]
  );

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

  const handleStepStatusChange = useCallback(
    (orderId: string, stepId: string, nextStatus: FollowUpStatus) =>
      fieldController.saveStepStatus(orderId, stepId, nextStatus),
    [fieldController]
  );

  const handleStepMessageSave = useCallback(
    (orderId: string, stepId: string, nextMessage: string) =>
      fieldController.saveStepMessage(orderId, stepId, nextMessage),
    [fieldController]
  );

  const handleAllocationFieldChange = useCallback(
    (
      allocationId: string,
      field: keyof MaterialAllocation,
      value: string | number | PrintingBottleEntry[] | null
    ) => fieldController.saveAllocationField(allocationId, field, value),
    [fieldController]
  );

  const executeReceiveAllocation = useCallback(
    (
      alloc: MaterialAllocation,
      order: UnifiedProductionOrder | null,
      options?: {
        stockItemId?: string | null;
        qtyReceived?: number | null;
        vendorId?: string | null;
        location?: string;
        inwardBatchId?: string | null;
      }
    ) => executeAllocationReceiveWorkflow(runtime, alloc, order, options),
    [runtime]
  );

  const executeRevertAllocation = useCallback(
    (alloc: MaterialAllocation, orderStatus?: UnifiedProductionOrder['status']) =>
      executeAllocationRevertWorkflow(runtime, alloc, orderStatus),
    [runtime]
  );

  const handleSetAllocationNotApplicable = useCallback(
    (
      alloc: MaterialAllocation,
      order: UnifiedProductionOrder | null,
      notApplicable = true
    ) => executeSetAllocationNotApplicableWorkflow(runtime, alloc, order, notApplicable),
    [runtime]
  );

  const handleInitiateReceive = useCallback(
    (alloc: MaterialAllocation, order: UnifiedProductionOrder | null, drafts?: AllocationDraftOverride) =>
      initiateAllocationReceiveWorkflow(
        runtime,
        fieldController.flushAllocationDrafts,
        setReceiveModalTarget,
        { alloc, order, drafts, forceModal: false }
      ),
    [runtime, fieldController]
  );

  const handleOpenCustomReceive = useCallback(
    (alloc: MaterialAllocation, order: UnifiedProductionOrder | null, drafts?: AllocationDraftOverride) =>
      initiateAllocationReceiveWorkflow(
        runtime,
        fieldController.flushAllocationDrafts,
        setReceiveModalTarget,
        { alloc, order, drafts, forceModal: true }
      ),
    [runtime, fieldController]
  );

  const executeBulkVendorReceive = useCallback(
    (
      vendor: Supplier,
      targetItems: MaterialAllocationWithVendorRelations[],
      skuMappings: Record<string, string>,
      location?: string
    ) => executeBulkVendorReceiveWorkflow(runtime, vendor, targetItems, skuMappings, location),
    [runtime]
  );

  const handleDuplicateAllocationRow = useCallback(
    async (orderId: string, sourceAlloc: MaterialAllocation) => {
      if (duplicatingAllocIdRef.current) return;
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to add component rows.');
        return;
      }
      const order = ordersRef.current.find((o) => o.id === orderId);
      if (order && (order.status === 'completed' || order.status === 'cancelled')) {
        toast.error(`Cannot modify archived order ${order.order_no}.`);
        return;
      }

      duplicatingAllocIdRef.current = sourceAlloc.id;
      setDuplicatingAllocId(sourceAlloc.id);
      const release = runtime.beginMutation([orderId]);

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
        markLocalMutation(created.id);

        toast.success(`Added another line for "${sourceAlloc.component_name}"`);
        setOrdersAndRef((prev) =>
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
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to add component line'));
      } finally {
        duplicatingAllocIdRef.current = null;
        setDuplicatingAllocId(null);
        release();
      }
    },
    [canEditOrders, toast, runtime, markLocalMutation, setOrdersAndRef]
  );

  const handleAddCustomAllocationRow = useCallback(
    async (orderId: string, componentName: string): Promise<boolean> => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to add component rows.');
        return false;
      }
      const trimmed = componentName.trim();
      if (!trimmed) return false;

      const order = ordersRef.current.find((o) => o.id === orderId);
      if (order && (order.status === 'completed' || order.status === 'cancelled')) {
        toast.error(`Cannot modify archived order ${order.order_no}.`);
        return false;
      }

      const release = runtime.beginMutation([orderId]);

      try {
        const created = await addAllocationRow({
          order_id: orderId,
          component_name: trimmed,
          qty: order?.total_qty || 0,
        });
        if (!isMountedRef.current) return false;
        markLocalMutation(created.id);

        toast.success(`Added component "${trimmed}"`);
        setOrdersAndRef((prev) =>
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
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to add component'));
        return false;
      } finally {
        release();
      }
    },
    [canEditOrders, toast, runtime, markLocalMutation, setOrdersAndRef]
  );

  const handleDeleteAllocationRow = useCallback(
    async (allocationId: string, componentName: string) => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to delete component rows.');
        return;
      }
      const order = ordersRef.current.find((o) =>
        o.material_allocations.some((a) => a.id === allocationId)
      );
      if (order && (order.status === 'completed' || order.status === 'cancelled')) {
        toast.error(`Cannot modify archived order ${order.order_no}.`);
        return;
      }

      const release = runtime.beginMutation([allocationId]);

      try {
        await deleteAllocation(allocationId);
        if (!isMountedRef.current) return;
        markLocalMutation(allocationId);
        toast.info(`Removed component "${componentName}"`);
        setOrdersAndRef((prev) =>
          prev.map((ord) => ({
            ...ord,
            material_allocations: ord.material_allocations.filter((a) => a.id !== allocationId),
          }))
        );
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to remove component'));
      } finally {
        release();
      }
    },
    [canEditOrders, toast, runtime, markLocalMutation, setOrdersAndRef]
  );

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
      const targetOrder = ordersRef.current.find((o) => o.id === orderId);
      if (targetOrder && (targetOrder.status === 'completed' || targetOrder.status === 'cancelled')) {
        toast.error(`Cannot modify archived order ${targetOrder.order_no}.`);
        return false;
      }

      const existing = targetOrder?.batch_details ?? [];
      const nextSortOrder =
        existing.reduce((max, row) => Math.max(max, row.sort_order || 0), 0) + 1;

      const release = runtime.beginMutation([orderId]);

      try {
        if (runtime.isOffline()) {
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
        markLocalMutation(created.id);

        setOrdersAndRef((prev) =>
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
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to add fragrance batch detail'));
        return false;
      } finally {
        release();
      }
    },
    [canEditOrders, toast, runtime, markLocalMutation, setOrdersAndRef]
  );

  const handleUpdateBatchDetail = useCallback(
    (
      orderId: string,
      batchDetailId: string,
      patch: Partial<Pick<OrderBatchDetail, 'fragrance_name' | 'party_name' | 'variants'>>
    ) => fieldController.saveBatchDetailUpdate(orderId, batchDetailId, patch),
    [fieldController]
  );

  const handleDeleteBatchDetail = useCallback(
    async (orderId: string, batchDetailId: string): Promise<boolean> => {
      if (!canEditOrders) {
        toast.error('Permission denied: Only Admin and Procurement Officer can remove batch details.');
        return false;
      }
      const targetOrder = ordersRef.current.find((o) => o.id === orderId);
      if (targetOrder && !canForceDelete && (targetOrder.status === 'completed' || targetOrder.status === 'cancelled')) {
        toast.error(`Cannot modify archived order ${targetOrder.order_no}.`);
        return false;
      }
      const previousList = targetOrder?.batch_details ?? [];
      const removed = previousList.find((b) => b.id === batchDetailId);
      if (!removed) return false;

      const release = runtime.beginMutation([batchDetailId]);
      setOrdersAndRef((prev) =>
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
        if (runtime.isOffline()) {
          throw new Error('Workstation is offline. Reconnect before removing batch details.');
        }
        await deleteOrderBatchDetail(batchDetailId);
        if (!isMountedRef.current) return false;
        markLocalMutation(batchDetailId);
        toast.info(`Removed fragrance "${removed.fragrance_name}"`);
        return true;
      } catch (err) {
        if (!isMountedRef.current) return false;
        setOrdersAndRef((prev) =>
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
        release();
      }
    },
    [canEditOrders, canForceDelete, toast, runtime, markLocalMutation, setOrdersAndRef]
  );

  const handleCompleteOrder = useCallback(
    async (order: UnifiedProductionOrder): Promise<boolean> => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to complete orders.');
        return false;
      }
      const release = runtime.beginMutation();
      try {
        if (runtime.isOffline()) {
          throw new Error('Workstation is offline. Reconnect before completing orders.');
        }
        await completeProductionOrder(order.id);
        if (!isMountedRef.current) return false;
        toast.success(`Order ${order.order_no} marked completed! Moved to Order History.`);
        release(false);
        await loadData(false);
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to complete order'));
        return false;
      } finally {
        release();
      }
    },
    [canEditOrders, loadData, toast, runtime]
  );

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
      const release = runtime.beginMutation([orderId]);
      try {
        if (runtime.isOffline()) {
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
        markLocalMutation(orderId);
        setOrdersAndRef((prev) =>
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
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to update order'));
        return false;
      } finally {
        release();
      }
    },
    [canEditOrders, toast, runtime, markLocalMutation, setOrdersAndRef]
  );

  const handleCancelOrder = useCallback(
    async (order: UnifiedProductionOrder): Promise<boolean> => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to cancel orders.');
        return false;
      }
      const release = runtime.beginMutation();
      try {
        if (runtime.isOffline()) {
          throw new Error('Workstation is offline. Reconnect before cancelling orders.');
        }
        await cancelProductionOrder(order.id);
        if (!isMountedRef.current) return false;
        toast.info(`Order ${order.order_no} cancelled.`);
        release(false);
        await loadData(false);
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to cancel order'));
        return false;
      } finally {
        release();
      }
    },
    [canEditOrders, loadData, toast, runtime]
  );

  const handleReopenOrder = useCallback(
    async (order: UnifiedProductionOrder): Promise<ProductionOrder | null> => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to reopen orders.');
        return null;
      }
      const release = runtime.beginMutation();
      try {
        if (runtime.isOffline()) {
          throw new Error('Workstation is offline. Reconnect before reopening orders.');
        }
        const reopened = await reopenProductionOrder(order.id);
        if (!isMountedRef.current) return null;
        setPinnedOrderId(undefined);
        hasInitializedExpansionRef.current = true;
        setExpandedOrderIds(new Set([reopened.id]));
        toast.success(`Order ${reopened.order_no} reopened (${reopened.status.replace('_', ' ')}).`);
        release(false);
        await loadData(false);
        return reopened;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to reopen order'));
        return null;
      } finally {
        release();
      }
    },
    [canEditOrders, loadData, toast, runtime]
  );

  const handleRepeatOrder = useCallback(
    async (order: UnifiedProductionOrder): Promise<ProductionOrder | null> => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to repeat orders.');
        return null;
      }
      const release = runtime.beginMutation();
      try {
        if (runtime.isOffline()) {
          throw new Error('Workstation is offline. Reconnect before cloning orders.');
        }
        const cloned = await repeatOrder(order.id);
        if (!isMountedRef.current) return null;
        setPinnedOrderId(undefined);
        hasInitializedExpansionRef.current = true;
        setExpandedOrderIds(new Set([cloned.id]));
        toast.success(
          `Order cloned as ${cloned.order_no} with applicable material rows reset to pending.`
        );
        release(false);
        await loadData(false);
        return cloned;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to repeat order'));
        return null;
      } finally {
        release();
      }
    },
    [canEditOrders, loadData, toast, runtime]
  );

  const handleInitFollowUpSteps = useCallback(
    async (orderId: string): Promise<boolean> => {
      if (!canEditFollowUps) {
        toast.error('Permission denied: Only Admin and Procurement Officer can initialize checkpoints.');
        return false;
      }
      const release = runtime.beginMutation();
      try {
        if (runtime.isOffline()) {
          throw new Error('Workstation is offline. Reconnect before initializing checkpoints.');
        }
        const seeded = await initOrderFollowUp(orderId);
        if (!isMountedRef.current) return false;
        markLocalMutation(orderId);
        setOrdersAndRef((prev) =>
          prev.map((o) => (o.id === orderId ? { ...o, follow_up_steps: seeded } : o))
        );
        toast.success('Initialized follow-up checkpoints.');
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to initialize follow-up checkpoints'));
        return false;
      } finally {
        release();
      }
    },
    [canEditFollowUps, toast, runtime, markLocalMutation, setOrdersAndRef]
  );

  const handleDeleteOrder = useCallback(
    async (order: UnifiedProductionOrder): Promise<boolean> => {
      if (!canEditOrders) {
        toast.error('Permission denied: You do not have permission to delete production orders.');
        return false;
      }
      const release = runtime.beginMutation([order.id]);
      try {
        if (canForceDelete) {
          const res = await forceDeleteRecord('production_orders', order.id);
          if (!isMountedRef.current) return false;
          markLocalMutation(order.id);
          toast.success(
            `Order ${order.order_no} force-deleted${formatForceDeleteCascadeNote(res)}`
          );
        } else {
          await deleteProductionOrder(order.id);
          if (!isMountedRef.current) return false;
          markLocalMutation(order.id);
          toast.success(`Order ${order.order_no} deleted`);
        }
        setOrdersAndRef((prev) => prev.filter((o) => o.id !== order.id));
        setRecentlyReceived((prev) => prev.filter((r) => r.order_id !== order.id));
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, 'Failed to delete order'));
        return false;
      } finally {
        release();
      }
    },
    [canEditOrders, canForceDelete, toast, runtime, markLocalMutation, setOrdersAndRef]
  );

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

      const release = runtime.beginMutation();

      try {
        if (runtime.isOffline()) {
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
          release(false);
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
      }
    },
    [canEditOrders, loadData, toast, runtime]
  );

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

  const finishingLotsByAllocationId = useMemo(
    () => groupFinishingLotsByAllocationId(finishingLots),
    [finishingLots]
  );

  const refreshFinishingLots = useCallback(async () => {
    invalidateCache('finishing_lots');
    const seq = ++finishingLotsSeqRef.current;
    const lots = await fetchFinishingLotStatuses().catch(() => [] as FinishingLotStatus[]);
    if (isMountedRef.current && seq === finishingLotsSeqRef.current) {
      setFinishingLots(lots);
    }
  }, []);

  const handleSendOrderCoating = useCallback(
    async (
      payload: Parameters<typeof executeCoatingSendWorkflow>[1],
      orderId?: string | null
    ): Promise<boolean> => {
      const ok = await executeCoatingSendWorkflow(runtime, payload, orderId, refreshFinishingLots);
      if (ok) await refreshFinishingLots();
      return ok;
    },
    [runtime, refreshFinishingLots]
  );

  const handleReceiveOrderCoating = useCallback(
    async (
      payload: Parameters<typeof executeCoatingReceiveWorkflow>[1],
      orderId?: string | null
    ): Promise<boolean> => {
      const ok = await executeCoatingReceiveWorkflow(runtime, payload, orderId);
      if (ok) await refreshFinishingLots();
      return ok;
    },
    [runtime, refreshFinishingLots]
  );

  const handleRevertFinishingEvent = useCallback(
    async (
      payload: Parameters<typeof executeFinishingRevertWorkflow>[1],
      allocationId?: string | null,
      orderId?: string | null
    ): Promise<boolean> => {
      const ok = await executeFinishingRevertWorkflow(runtime, payload, allocationId, orderId);
      if (ok) await refreshFinishingLots();
      return ok;
    },
    [runtime, refreshFinishingLots]
  );

  return {
    orders,
    ordersRef,
    finishingLots,
    finishingLotsByAllocationId,
    refreshFinishingLots,
    handleSendOrderCoating,
    handleReceiveOrderCoating,
    handleRevertFinishingEvent,
    printingTrackByAllocRef,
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
    schemaReadiness,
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
    flushPendingFieldSaves,
    registerCreatedItems,
    handleStepStatusChange,
    handleStepMessageSave,
    handleAllocationFieldChange,
    handleInitiateReceive,
    handleOpenCustomReceive,
    executeReceiveAllocation,
    executeRevertAllocation,
    executeBulkVendorReceive,
    handleSetAllocationNotApplicable,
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
