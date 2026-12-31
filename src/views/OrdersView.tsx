import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ClipboardList,
  Download,
  Lock,
  Plus,
  RefreshCw,
} from 'lucide-react';
import {
  Button,
  EmptyState,
  ErrorBanner,
  PageHeader,
  TableSkeleton,
} from '@/components/ui';
import { useToast } from '@/components/Toast';
import { useAuth } from '@/lib/auth';
import type { View } from '@/lib/types';
import type { NavigationContext } from '@/components/AppShell';
import type {
  BatchWithRelations,
  FinishingReceipt,
  MaterialAllocation,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import {
  fetchBatches,
  fetchBatchesStock,
  fetchFinishingReceiptsForOrders,
} from '@/lib/queries';
import { classNames, downloadCSV, getTodayDateString, isValidIsoDateString } from '@/lib/utils';
import {
  computeOrderFollowUpStats,
  normalizeFollowUpItems,
} from './follow-up/followUpUtils';
import type { FollowUpReadinessFilter } from './follow-up/followUpUtils';
import type { OrderPrintJob } from './orders/OrderPrintSheet';
import type { CoatingBatchOption } from './orders/CoatingSendModal';
import { UnifiedOrderCard, type OrderCardUiState } from './orders/UnifiedOrderCard';
import { OrdersKpiStrip } from './orders/OrdersKpiStrip';
import { OrdersFilterToolbar, type OrderViewLayout } from './orders/OrdersFilterToolbar';

const loadComponentTrackerPanel = () => import('./orders/ComponentTrackerPanel');
const loadPendingBySupplierPanel = () => import('./orders/PendingBySupplierPanel');
const loadRecentlyInwardedPanel = () => import('./orders/RecentlyInwardedPanel');
const loadOrdersChecklistView = () => import('./orders/OrdersChecklistView');

function preloadOrdersPanelForMode(mode: OrdersWorkspaceMode) {
  if (mode === 'by-component') {
    void loadComponentTrackerPanel();
  } else if (mode === 'supplier-pending') {
    void loadPendingBySupplierPanel();
  } else if (mode === 'recent-inward') {
    void loadRecentlyInwardedPanel();
  }
}

function preloadOrdersLayout(layout: OrderViewLayout) {
  if (layout === 'checklist') {
    void loadOrdersChecklistView();
  }
}

const AddItemModal = lazy(() =>
  import('./items/AddItemModal').then((m) => ({ default: m.AddItemModal }))
);
const OrderPrintSheet = lazy(() =>
  import('./orders/OrderPrintSheet').then((m) => ({ default: m.OrderPrintSheet }))
);
const ComponentTrackerPanel = lazy(() =>
  loadComponentTrackerPanel().then((m) => ({ default: m.ComponentTrackerPanel }))
);
const PendingBySupplierPanel = lazy(() =>
  loadPendingBySupplierPanel().then((m) => ({ default: m.PendingBySupplierPanel }))
);
const ReceiveAllocationModal = lazy(() =>
  import('./orders/ReceiveAllocationModal').then((m) => ({ default: m.ReceiveAllocationModal }))
);
const CoatingSendModal = lazy(() =>
  import('./orders/CoatingSendModal').then((m) => ({ default: m.CoatingSendModal }))
);
const CoatingReceiveModal = lazy(() =>
  import('./orders/CoatingReceiveModal').then((m) => ({ default: m.CoatingReceiveModal }))
);
const RecentlyInwardedPanel = lazy(() =>
  loadRecentlyInwardedPanel().then((m) => ({ default: m.RecentlyInwardedPanel }))
);
const OrdersChecklistView = lazy(() =>
  loadOrdersChecklistView().then((m) => ({ default: m.OrdersChecklistView }))
);
const CreateOrderBatchModal = lazy(() =>
  import('./orders/CreateOrderBatchModal').then((m) => ({ default: m.CreateOrderBatchModal }))
);
const EditOrderModal = lazy(() =>
  import('./orders/EditOrderModal').then((m) => ({ default: m.EditOrderModal }))
);
const QuickClientModal = lazy(() =>
  import('./orders/QuickClientModal').then((m) => ({ default: m.QuickClientModal }))
);
const OrderLifecycleModals = lazy(() =>
  import('./orders/OrderLifecycleModals').then((m) => ({ default: m.OrderLifecycleModals }))
);
import {
  buildSkuOptionsByCategoryMap,
  buildSupplierOptions,
  commitVariantTokens,
  getDefaultDueDateFromOrderDate,
  hasPendingBottles,
  isCoatingComponent,
  isServiceComponent,
  type PrintingTrackEntry,
  mapFailedBatchOrderLines,
  validateAndBuildBatchOrderPayloads,
  type BatchOrderLineDraft,
} from './orders/orderBomUtils';
import {
  CONTEXTUAL_SECTIONS,
  buildUnifiedOrdersCsvRows,
  computeOrdersViewFacets,
  computeUnifiedOrderKpis,
  extractMatchedOrderContext,
  type ComponentCategoryStatusFilter,
  type ContextualSectionId,
  type MatchedOrderContext,
  type RetainedOrderTargets,
  type UnifiedOrderBomFilter,
  type UnifiedOrderStatusFilter,
} from './orders/orderContextualSections';
import { useUnifiedOrdersData, type AllocationDraftOverride } from './orders/useUnifiedOrdersData';

export type OrderBatchItem = BatchOrderLineDraft;

export type OrdersWorkspaceMode = 'orders' | 'by-component' | 'supplier-pending' | 'recent-inward';

const createEmptyBatchItem = (): OrderBatchItem => {
  const orderDate = getTodayDateString();
  return {
    tempId: crypto.randomUUID(),
    product_name: '',
    total_qty: '',
    variants: [],
    variantInput: '',
    order_date: orderDate,
    due_date: getDefaultDueDateFromOrderDate(orderDate),
    notes: '',
    status: 'idle',
  };
};

const DEFAULT_ORDER_CARD_UI: OrderCardUiState = {
  actionNeededOnly: false,
  focusedSectionId: null,
  collapsedSections: new Set(),
};

/**
 * Applies active filter match context to an order card's UI state while
 * preserving manual (non-filter-seeded) section isolation and collapses.
 */
function applyMatchedContextToOrderCardUi(
  prev: OrderCardUiState,
  ctx: MatchedOrderContext | undefined
): OrderCardUiState {
  if (ctx?.suggestedSectionId) {
    if (!prev.focusedSectionId || prev.isFilterSeededFocus) {
      const nextCollapsed = prev.isFilterSeededCollapse
        ? new Set<ContextualSectionId>()
        : new Set(prev.collapsedSections);
      nextCollapsed.delete(ctx.suggestedSectionId);
      if (
        prev.focusedSectionId === ctx.suggestedSectionId &&
        prev.isFilterSeededFocus &&
        !prev.isFilterSeededCollapse &&
        nextCollapsed.size === prev.collapsedSections.size
      ) {
        return prev;
      }
      return {
        ...prev,
        focusedSectionId: ctx.suggestedSectionId,
        collapsedSections: nextCollapsed,
        isFilterSeededFocus: true,
        isFilterSeededCollapse: false,
      };
    }
    return prev;
  }

  if (ctx && ctx.matchedSectionIds.length > 1) {
    const baseFocused = prev.isFilterSeededFocus ? null : prev.focusedSectionId;
    if (prev.collapsedSections.size === 0 || prev.isFilterSeededCollapse) {
      const matchedSet = new Set(ctx.matchedSectionIds);
      const nonMatching = CONTEXTUAL_SECTIONS.map((s) => s.id).filter(
        (id) => !matchedSet.has(id)
      );
      if (nonMatching.length > 0) {
        return {
          ...prev,
          focusedSectionId: baseFocused,
          collapsedSections: new Set(nonMatching),
          isFilterSeededFocus: false,
          isFilterSeededCollapse: true,
        };
      }
    }
    if (prev.isFilterSeededFocus || prev.isFilterSeededCollapse) {
      return {
        ...prev,
        focusedSectionId: baseFocused,
        collapsedSections: prev.isFilterSeededCollapse ? new Set() : prev.collapsedSections,
        isFilterSeededFocus: false,
        isFilterSeededCollapse: false,
      };
    }
    return prev;
  }

  if (prev.isFilterSeededFocus || prev.isFilterSeededCollapse) {
    return {
      ...prev,
      focusedSectionId: prev.isFilterSeededFocus ? null : prev.focusedSectionId,
      collapsedSections: prev.isFilterSeededCollapse ? new Set() : prev.collapsedSections,
      isFilterSeededFocus: false,
      isFilterSeededCollapse: false,
    };
  }

  return prev;
}

export type OrdersViewProps = {
  initialOrderId?: string;
  initialClientId?: string;
  initialVendorId?: string;
  initialOrdersMode?: OrdersWorkspaceMode;
  navKey?: number;
  onViewChange?: (view: View, context?: NavigationContext) => void;
};

export function OrdersView({
  initialOrderId,
  initialClientId,
  initialVendorId,
  initialOrdersMode,
  navKey,
  onViewChange,
}: OrdersViewProps) {
  const { canPerform, canAccessView, operatorName, canForceDelete } = useAuth();
  const canEditOrders = canPerform('manage_orders');
  const canEditFollowUps = canPerform('manage_follow_ups');
  const canAllocateStockBom = canPerform('allocate_stock_bom');
  const canReverseAllocation = canPerform('revert_bom_allocation');
  const canSendCoating = canPerform('send_order_coating');
  const canReceiveCoating = canPerform('receive_order_coating');
  const canRevertFinishing = canPerform('revert_finishing_event');
  const canManageClients = canPerform('manage_clients');
  const toast = useToast();

  const {
    orders,
    finishingLotsByAllocationId,
    handleSendOrderCoating,
    handleReceiveOrderCoating,
    handleRevertFinishingEvent,
    recentlyReceived,
    recentSourceFilter,
    setRecentSourceFilter,
    recentLimit = 50,
    loadMoreRecent,
    pendingVendorAllocations,
    orderReservedByItem,
    clients,
    suppliers,
    items,
    stages,
    schemaReadiness,
    loading,
    refreshing = false,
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
    ordersRef: hookOrdersRef,
    printingTrackByAllocRef: hookPrintingTrackRef,
  } = useUnifiedOrdersData(initialOrderId);

  const fallbackOrdersRef = useRef(orders);
  fallbackOrdersRef.current = orders;
  const resolvedOrdersRef = hookOrdersRef ?? fallbackOrdersRef;

  const fallbackPrintingTrackRef = useRef(
    new Map<string, PrintingTrackEntry>()
  );
  const resolvedPrintingTrackRef = hookPrintingTrackRef ?? fallbackPrintingTrackRef;

  // Active sub-workspace mode & lifted panel filters
  const [activeMode, setActiveMode] = useState<OrdersWorkspaceMode>(
    initialOrdersMode ?? 'orders'
  );
  const [supplierSearchQuery, setSupplierSearchQuery] = useState('');
  const [supplierSelectedVendorId, setSupplierSelectedVendorId] = useState<string>(
    initialVendorId || 'all'
  );
  const [supplierSelectedClientId, setSupplierSelectedClientId] = useState<string>(
    initialClientId || 'all'
  );
  const [supplierUrgencyFilter, setSupplierUrgencyFilter] = useState<
    'all' | 'overdue' | 'upcoming' | 'no_timeline'
  >('all');
  const [supplierUrgencyNonce, setSupplierUrgencyNonce] = useState(0);
  const [supplierExpansionNonce, setSupplierExpansionNonce] = useState(0);
  const [componentCategory, setComponentCategory] = useState<ContextualSectionId>('sticker_labels');
  const [componentStatusFilter, setComponentStatusFilter] =
    useState<ComponentCategoryStatusFilter>('all');
  const [componentSearchQuery, setComponentSearchQuery] = useState('');
  const [componentClientId, setComponentClientId] = useState('all');
  const [componentViewLayout, setComponentViewLayout] = useState<'edit' | 'summary'>('edit');

  // Lifted OrderCard UI state (preserved across mode switches)
  const [orderCardUiMap, setOrderCardUiMap] = useState<Map<string, OrderCardUiState>>(
    () => new Map()
  );
  const handleOrderCardUiChange = useCallback(
    (orderId: string, updater: (prev: OrderCardUiState) => OrderCardUiState) => {
      setOrderCardUiMap((prev) => {
        const next = new Map(prev);
        const current = next.get(orderId) ?? DEFAULT_ORDER_CARD_UI;
        next.set(orderId, updater(current));
        return next;
      });
    },
    []
  );

  // Unified Order Filters & Focus Breadcrumb
  const [orderViewLayout, setOrderViewLayout] = useState<OrderViewLayout>('cards');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<UnifiedOrderStatusFilter>('all');
  const [activeOnly, setActiveOnly] = useState(false);
  const [selectedClientId, setSelectedClientId] = useState<string>(initialClientId || 'all');
  const [readinessFilter, setReadinessFilter] = useState<FollowUpReadinessFilter>('all');
  const [stepFilter, setStepFilter] = useState('all');
  const [bomFilter, setBomFilter] = useState<UnifiedOrderBomFilter>('all');
  const [showMobileSecondaryFilters, setShowMobileSecondaryFilters] = useState(false);
  const [focusedOrderId, setFocusedOrderId] = useState<string | null>(null);
  const [returnMode, setReturnMode] = useState<OrdersWorkspaceMode>('orders');
  const [recentlyResolvedTargets, setRecentlyResolvedTargets] = useState<
    Map<string, { stepIds: Set<string>; allocIds: Set<string> }>
  >(() => new Map());
  const pendingReceiveTargetRef = useRef<{ orderId: string; allocId: string } | null>(null);
  const savedOrderFiltersRef = useRef<{
    orderViewLayout: OrderViewLayout;
    searchQuery: string;
    statusFilter: UnifiedOrderStatusFilter;
    activeOnly: boolean;
    selectedClientId: string;
    readinessFilter: FollowUpReadinessFilter;
    stepFilter: string;
    bomFilter: UnifiedOrderBomFilter;
  } | null>(null);

  // Modals & Print
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showQuickClientModal, setShowQuickClientModal] = useState(false);
  const [editModalOrder, setEditModalOrder] = useState<UnifiedProductionOrder | null>(null);
  const [editProductName, setEditProductName] = useState('');
  const [editTotalQty, setEditTotalQty] = useState<number | ''>('');
  const [editOrderDate, setEditOrderDate] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [editVariants, setEditVariants] = useState<string[]>([]);
  const [editVariantInput, setEditVariantInput] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editSyncPendingBomQty, setEditSyncPendingBomQty] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  const [finishingConfirmTarget, setFinishingConfirmTarget] = useState<{
    alloc: MaterialAllocation;
    order: UnifiedProductionOrder | null;
    drafts?: AllocationDraftOverride;
    mode: 'initiate' | 'custom';
  } | null>(null);

  const [completeModalOrder, setCompleteModalOrder] = useState<UnifiedProductionOrder | null>(null);
  const [completing, setCompleting] = useState(false);
  const [cancelModalOrder, setCancelModalOrder] = useState<UnifiedProductionOrder | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [reopenModalOrder, setReopenModalOrder] = useState<UnifiedProductionOrder | null>(null);
  const [reopening, setReopening] = useState(false);
  const [repeatModalOrder, setRepeatModalOrder] = useState<UnifiedProductionOrder | null>(null);
  const [repeating, setRepeating] = useState(false);
  const [deleteModalOrder, setDeleteModalOrder] = useState<UnifiedProductionOrder | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [revertModalTarget, setRevertModalTarget] = useState<{
    alloc: MaterialAllocation;
    orderStatus?: UnifiedProductionOrder['status'];
    orderNo?: string;
  } | null>(null);
  const [reverting, setReverting] = useState(false);
  const [deleteAllocTarget, setDeleteAllocTarget] = useState<{
    allocationId: string;
    componentName: string;
  } | null>(null);
  const [deletingAlloc, setDeletingAlloc] = useState(false);
  const [deleteBatchTarget, setDeleteBatchTarget] = useState<{
    orderId: string;
    batchDetailId: string;
    fragranceName: string;
    orderNo?: string;
    resolve: (ok: boolean) => void;
  } | null>(null);
  const [deletingBatch, setDeletingBatch] = useState(false);
  const [printJob, setPrintJob] = useState<OrderPrintJob | null>(null);

  // Inline SKU creation directly from BOM table row
  const [skuTargetAllocation, setSkuTargetAllocation] = useState<{
    id: string;
    component_name: string;
    initialCategory: string;
    initialName: string;
  } | null>(null);

  // Batch Order Builder State
  const [batchClientId, setBatchClientId] = useState<string>(
    initialClientId && initialClientId !== 'all' ? initialClientId : ''
  );
  const [batchItems, setBatchItems] = useState<OrderBatchItem[]>([createEmptyBatchItem()]);
  const [creatingBatch, setCreatingBatch] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number } | null>(null);

  // Quick Client Form State
  const [quickClientName, setQuickClientName] = useState('');
  const [quickClientCompany, setQuickClientCompany] = useState('');
  const [quickClientPhone, setQuickClientPhone] = useState('');
  const [quickClientEmail, setQuickClientEmail] = useState('');
  const [quickClientPref, setQuickClientPref] = useState('');
  const [creatingClient, setCreatingClient] = useState(false);

  const printRafRef = useRef<{ raf1: number | null; raf2: number | null }>({
    raf1: null,
    raf2: null,
  });

  // Ensure window.print fires only after lazy OrderPrintSheet has committed to the DOM
  const handlePrintSheetReady = useCallback(() => {
    if (printRafRef.current.raf1 !== null) window.cancelAnimationFrame(printRafRef.current.raf1);
    if (printRafRef.current.raf2 !== null) window.cancelAnimationFrame(printRafRef.current.raf2);
    printRafRef.current.raf1 = window.requestAnimationFrame(() => {
      printRafRef.current.raf2 = window.requestAnimationFrame(() => {
        printRafRef.current.raf1 = null;
        printRafRef.current.raf2 = null;
        window.print();
      });
    });
  }, []);

  useEffect(() => {
    const refs = printRafRef.current;
    return () => {
      if (refs.raf1 !== null) window.cancelAnimationFrame(refs.raf1);
      if (refs.raf2 !== null) window.cancelAnimationFrame(refs.raf2);
    };
  }, []);

  // Clean up print sheet after print dialog closes
  useEffect(() => {
    const handleAfterPrint = () => setPrintJob(null);
    window.addEventListener('afterprint', handleAfterPrint);
    return () => window.removeEventListener('afterprint', handleAfterPrint);
  }, []);

  const lastNavKeyRef = useRef<number | undefined>(navKey);

  // Sync navigation context on navKey / initial props
  useEffect(() => {
    setActiveMode(initialOrdersMode ?? 'orders');
    setFocusedOrderId(null);
    setReturnMode('orders');
    savedOrderFiltersRef.current = null;

    const navChanged = navKey !== undefined && navKey !== lastNavKeyRef.current;
    if (navChanged) {
      lastNavKeyRef.current = navKey;
      setSupplierSearchQuery('');
      setSupplierSelectedVendorId(initialVendorId || 'all');
      setSupplierSelectedClientId(initialClientId || 'all');
      setSupplierUrgencyFilter('all');
      setSupplierExpansionNonce((n) => n + 1);
    } else {
      if (initialVendorId) {
        setSupplierSelectedVendorId(initialVendorId);
        setSupplierExpansionNonce((n) => n + 1);
      }
      if (initialClientId && initialClientId !== 'all') {
        setSupplierSelectedClientId(initialClientId);
      }
      if (initialOrderId) {
        setSupplierExpansionNonce((n) => n + 1);
      }
    }

    if (initialOrderId) {
      hasInitializedExpansionRef.current = true;
      setOrderViewLayout('cards');
      setSearchQuery('');
      setStatusFilter('all');
      setActiveOnly(false);
      setSelectedClientId('all');
      setReadinessFilter('all');
      setStepFilter('all');
      setBomFilter('all');
      setExpandedOrderIds(new Set([initialOrderId]));
    } else if (initialClientId && initialClientId !== 'all') {
      setSearchQuery('');
      setStatusFilter('all');
      setActiveOnly(false);
      setReadinessFilter('all');
      setStepFilter('all');
      setBomFilter('all');
      setSelectedClientId(initialClientId);
      setBatchClientId(initialClientId);
    } else if (navKey !== undefined) {
      setSearchQuery('');
      setStatusFilter('all');
      setActiveOnly(false);
      setSelectedClientId('all');
      setReadinessFilter('all');
      setStepFilter('all');
      setBomFilter('all');
    }
  }, [
    initialOrdersMode,
    initialOrderId,
    initialClientId,
    initialVendorId,
    navKey,
    hasInitializedExpansionRef,
    setExpandedOrderIds,
  ]);

  const hasCompletedLoaded = useMemo(
    () => includeCompleted || orders.some((o) => o.status === 'completed'),
    [includeCompleted, orders]
  );
  const hasCancelledLoaded = useMemo(
    () => includeCancelled || orders.some((o) => o.status === 'cancelled'),
    [includeCancelled, orders]
  );
  const hasArchivedLoaded = hasCompletedLoaded || hasCancelledLoaded;

  useEffect(() => {
    if (statusFilter === 'completed' && !hasCompletedLoaded) {
      setStatusFilter('all');
    } else if (statusFilter === 'cancelled' && !hasCancelledLoaded) {
      setStatusFilter('all');
    }
  }, [statusFilter, hasCompletedLoaded, hasCancelledLoaded]);

  const triggerPrint = useCallback(
    async (job: OrderPrintJob) => {
      if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      await flushPendingFieldSaves?.();
      setPrintJob(job);
    },
    [flushPendingFieldSaves]
  );

  const resolvedPrintJob = useMemo<OrderPrintJob | null>(() => {
    if (!printJob) return null;
    if (printJob.mode === 'vendor_pending') return printJob;
    const latestOrder = orders.find((o) => o.id === printJob.order.id) ?? printJob.order;
    return { mode: printJob.mode, order: latestOrder };
  }, [printJob, orders]);

  const clearFocusIsolation = useCallback(() => {
    setFocusedOrderId(null);
    setReturnMode('orders');
    savedOrderFiltersRef.current = null;
  }, []);

  const restoreSavedOrderFilters = useCallback(() => {
    const snap = savedOrderFiltersRef.current;
    if (snap) {
      setOrderViewLayout(snap.orderViewLayout);
      setSearchQuery(snap.searchQuery);
      setStatusFilter(snap.statusFilter);
      setActiveOnly(snap.activeOnly);
      setSelectedClientId(snap.selectedClientId);
      setReadinessFilter(snap.readinessFilter);
      setStepFilter(snap.stepFilter);
      setBomFilter(snap.bomFilter);
    }
    clearFocusIsolation();
  }, [clearFocusIsolation]);

  const handleModeSwitch = useCallback(
    (nextMode: OrdersWorkspaceMode) => {
      preloadOrdersPanelForMode(nextMode);
      if (focusedOrderId !== null) {
        restoreSavedOrderFilters();
      }
      setActiveMode(nextMode);
    },
    [focusedOrderId, restoreSavedOrderFilters]
  );

  const handleOrderViewLayoutChange = useCallback((nextLayout: OrderViewLayout) => {
    preloadOrdersLayout(nextLayout);
    setOrderViewLayout(nextLayout);
  }, []);

  useEffect(() => {
    if (loading) return;
    const warmPanels = () => {
      void loadComponentTrackerPanel();
      void loadPendingBySupplierPanel();
      void loadRecentlyInwardedPanel();
      void loadOrdersChecklistView();
    };
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(warmPanels);
      return () => {
        win.cancelIdleCallback?.(idleId);
      };
    }
    const timerId = window.setTimeout(warmPanels, 150);
    return () => {
      window.clearTimeout(timerId);
    };
  }, [loading]);

  const handleFocusOrder = useCallback(
    (orderId: string) => {
      if (focusedOrderId === null) {
        savedOrderFiltersRef.current = {
          orderViewLayout,
          searchQuery,
          statusFilter,
          activeOnly,
          selectedClientId,
          readinessFilter,
          stepFilter,
          bomFilter,
        };
      }
      setReturnMode(activeMode);
      setFocusedOrderId(orderId);
      setActiveMode('orders');
      setOrderViewLayout('cards');
      setSearchQuery('');
      setStatusFilter('all');
      setActiveOnly(false);
      setSelectedClientId('all');
      setReadinessFilter('all');
      setStepFilter('all');
      setBomFilter('all');
      setPinnedOrderId(orderId);
      hasInitializedExpansionRef.current = true;
      setExpandedOrderIds(new Set([orderId]));
    },
    [
      activeMode,
      activeOnly,
      bomFilter,
      focusedOrderId,
      hasInitializedExpansionRef,
      orderViewLayout,
      readinessFilter,
      searchQuery,
      selectedClientId,
      setExpandedOrderIds,
      setPinnedOrderId,
      statusFilter,
      stepFilter,
    ]
  );

  const handleJumpToCategory = useCallback((sectionId: ContextualSectionId) => {
    setComponentCategory(sectionId);
    setComponentStatusFilter('all');
    setActiveMode('by-component');
  }, []);

  const clearRecentlyResolved = useCallback(() => {
    pendingReceiveTargetRef.current = null;
    setRecentlyResolvedTargets((prev) => (prev.size > 0 ? new Map() : prev));
  }, []);

  const recordResolvedStep = useCallback((orderId: string, stepId: string) => {
    setRecentlyResolvedTargets((prev) => {
      const next = new Map(prev);
      const existing = next.get(orderId);
      const stepIds = new Set(existing?.stepIds ?? []);
      stepIds.add(stepId);
      next.set(orderId, { stepIds, allocIds: new Set(existing?.allocIds ?? []) });
      return next;
    });
  }, []);

  const recordResolvedAlloc = useCallback((orderId: string, allocId: string) => {
    setRecentlyResolvedTargets((prev) => {
      const next = new Map(prev);
      const existing = next.get(orderId);
      const allocIds = new Set(existing?.allocIds ?? []);
      allocIds.add(allocId);
      next.set(orderId, { stepIds: new Set(existing?.stepIds ?? []), allocIds });
      return next;
    });
  }, []);

  const handleOrderStepStatusChange = useCallback(
    (orderId: string, stepId: string, nextStatus: 'yes' | 'no' | 'pending') => {
      if (
        activeMode === 'orders' &&
        (stepFilter !== 'all' || readinessFilter !== 'all') &&
        canEditFollowUps
      ) {
        const order = resolvedOrdersRef.current.find((o) => o.id === orderId);
        const targetStep = order?.follow_up_steps.find((s) => s.id === stepId);
        if (targetStep && targetStep.status !== nextStatus) {
          recordResolvedStep(orderId, stepId);
        }
      }
      handleStepStatusChange(orderId, stepId, nextStatus);
    },
    [
      activeMode,
      canEditFollowUps,
      handleStepStatusChange,
      readinessFilter,
      recordResolvedStep,
      resolvedOrdersRef,
      stepFilter,
    ]
  );

  const [coatingSendBatches, setCoatingSendBatches] = useState<CoatingBatchOption[]>([]);
  const [coatingSendBatchesLoading, setCoatingSendBatchesLoading] = useState(false);
  const [coatingModalReceipts, setCoatingModalReceipts] = useState<FinishingReceipt[]>([]);
  const [coatingModalMode, setCoatingModalMode] = useState<'auto' | 'history'>('auto');

  const isCoatingTarget = Boolean(
    receiveModalTarget && isCoatingComponent(receiveModalTarget.alloc.component_name)
  );
  const coatingTargetLots = isCoatingTarget && receiveModalTarget
    ? finishingLotsByAllocationId?.get(receiveModalTarget.alloc.id) ?? []
    : [];
  const shouldShowCoatingReceive =
    isCoatingTarget &&
    (coatingModalMode === 'history' || coatingTargetLots.some((l) => l.qty_at_vendor > 0));

  useEffect(() => {
    if (!receiveModalTarget || !isCoatingTarget || !receiveModalTarget.order) {
      setCoatingSendBatches([]);
      setCoatingModalReceipts([]);
      return;
    }
    let cancelled = false;
    const orderId = receiveModalTarget.order.id;

    if (shouldShowCoatingReceive) {
      void fetchFinishingReceiptsForOrders([orderId])
        .then((rows) => {
          if (!cancelled) setCoatingModalReceipts(rows);
        })
        .catch(() => {
          if (!cancelled) setCoatingModalReceipts([]);
        });
    } else {
      setCoatingSendBatchesLoading(true);
      void fetchBatches()
        .then(async (allBatches: BatchWithRelations[]) => {
          const linked = allBatches.filter((b) => b.order_id === orderId);
          if (linked.length === 0) return [] as CoatingBatchOption[];
          const stockMap = await fetchBatchesStock(linked.map((b) => b.id));
          return linked.map((batch) => ({
            batch,
            rawAvailable:
              stockMap.get(batch.id)?.find((s) => s.sequence_no === 1)?.qty ?? 0,
          }));
        })
        .then((options) => {
          if (!cancelled) setCoatingSendBatches(options);
        })
        .catch(() => {
          if (!cancelled) setCoatingSendBatches([]);
        })
        .finally(() => {
          if (!cancelled) setCoatingSendBatchesLoading(false);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [receiveModalTarget, isCoatingTarget, shouldShowCoatingReceive]);

  const handleRequestReceive = useCallback(
    (
      alloc: MaterialAllocation,
      order: UnifiedProductionOrder | null,
      drafts: AllocationDraftOverride | undefined,
      mode: 'initiate' | 'custom'
    ) => {
      const isCoating = isCoatingComponent(alloc.component_name);
      if (isCoating) {
        setCoatingModalMode(mode === 'custom' ? 'history' : 'auto');
      }
      if (
        activeMode === 'orders' &&
        bomFilter === 'pending_bom' &&
        order &&
        (canEditOrders ||
          (alloc.source === 'stock' && canAllocateStockBom) ||
          (isCoating && (canSendCoating || canReceiveCoating)))
      ) {
        pendingReceiveTargetRef.current = { orderId: order.id, allocId: alloc.id };
      }
      if (
        isServiceComponent(alloc.component_name) &&
        !isCoating &&
        order &&
        hasPendingBottles(order.material_allocations)
      ) {
        setFinishingConfirmTarget({ alloc, order, drafts, mode });
        return;
      }
      if (mode === 'initiate') {
        void handleInitiateReceive(alloc, order, drafts);
      } else {
        void handleOpenCustomReceive(alloc, order, drafts);
      }
    },
    [
      activeMode,
      bomFilter,
      canAllocateStockBom,
      canEditOrders,
      canReceiveCoating,
      canSendCoating,
      handleInitiateReceive,
      handleOpenCustomReceive,
    ]
  );

  const requestDeleteAllocationRow = useCallback(
    (allocationId: string, componentName: string) => {
      setDeleteAllocTarget({ allocationId, componentName });
    },
    []
  );

  const requestDeleteBatchDetail = useCallback(
    (orderId: string, batchDetailId: string): Promise<boolean> => {
      const targetOrder = resolvedOrdersRef.current.find((o) => o.id === orderId);
      const targetBatch = targetOrder?.batch_details?.find((b) => b.id === batchDetailId);
      return new Promise((resolve) => {
        setDeleteBatchTarget({
          orderId,
          batchDetailId,
          fragranceName: targetBatch?.fragrance_name || 'this fragrance',
          orderNo: targetOrder?.order_no,
          resolve,
        });
      });
    },
    [resolvedOrdersRef]
  );

  const handleCardInitiateReceive = useCallback(
    (
      alloc: MaterialAllocation,
      order: UnifiedProductionOrder,
      drafts?: AllocationDraftOverride
    ) => {
      handleRequestReceive(alloc, order, drafts, 'initiate');
    },
    [handleRequestReceive]
  );

  const handleCardOpenCustomReceive = useCallback(
    (
      alloc: MaterialAllocation,
      order: UnifiedProductionOrder,
      drafts?: AllocationDraftOverride
    ) => {
      handleRequestReceive(alloc, order, drafts, 'custom');
    },
    [handleRequestReceive]
  );

  const handleCardRevertAllocation = useCallback(
    (alloc: MaterialAllocation, orderStatus: UnifiedProductionOrder['status']) => {
      const matchingOrder = resolvedOrdersRef.current.find((o) => o.id === alloc.order_id);
      setRevertModalTarget({
        alloc,
        orderStatus,
        orderNo: matchingOrder?.order_no,
      });
    },
    [resolvedOrdersRef]
  );

  const handleMarkAllocationNotApplicable = useCallback(
    (alloc: MaterialAllocation, ord: UnifiedProductionOrder) =>
      handleSetAllocationNotApplicable(alloc, ord, true),
    [handleSetAllocationNotApplicable]
  );

  const handleRestoreAllocationNotApplicable = useCallback(
    (alloc: MaterialAllocation, ord: UnifiedProductionOrder) =>
      handleSetAllocationNotApplicable(alloc, ord, false),
    [handleSetAllocationNotApplicable]
  );

  const handleCardPrintOrder = useCallback(
    (targetOrder: UnifiedProductionOrder, mode: 'job_card' | 'follow_up' | 'combined') => {
      void triggerPrint({ mode, order: targetOrder });
    },
    [triggerPrint]
  );

  const handleCopySummary = useCallback(
    async (message: string) => {
      try {
        await navigator.clipboard.writeText(message);
        toast.success('Follow-up summary copied to clipboard.');
      } catch {
        toast.error('Unable to access clipboard. Please copy manually.');
      }
    },
    [toast]
  );

  const today = useMemo(() => getTodayDateString(), []);
  const canAccessItems = canAccessView('items');
  const precomputedSupplierOptions = useMemo(
    () => buildSupplierOptions(suppliers),
    [suppliers]
  );
  const precomputedSkuOptionsByCategory = useMemo(
    () => buildSkuOptionsByCategoryMap(items),
    [items]
  );
  const normalizedStages = useMemo(
    () =>
      normalizeFollowUpItems(stages).sort((a, b) => {
        if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
        return a.step_key.localeCompare(b.step_key);
      }),
    [stages]
  );
  const missingStickerStagesInDb = useMemo(
    () =>
      !loading &&
      !error &&
      stages.length > 0 &&
      (!stages.some((s) => s.step_key === 'sticker_dimension_to_party') ||
        !stages.some((s) => s.step_key === 'sticker_design_received')),
    [loading, error, stages]
  );
  const kpis = useMemo(() => computeUnifiedOrderKpis(orders, today), [orders, today]);
  const blockedOrdersCount = useMemo(
    () =>
      orders.filter(
        (o) =>
          (o.status === 'planning' || o.status === 'in_progress') &&
          computeOrderFollowUpStats(o.follow_up_steps, o.material_allocations).isBlocked
      ).length,
    [orders]
  );

  // Clear transient retention when filters change
  useEffect(() => {
    clearRecentlyResolved();
  }, [
    searchQuery,
    statusFilter,
    activeOnly,
    selectedClientId,
    readinessFilter,
    stepFilter,
    bomFilter,
    includeCompleted,
    includeCancelled,
    clearRecentlyResolved,
  ]);

  const deferredSearchQuery = useDeferredValue(searchQuery);

  const deferredHasFocusedFilter = Boolean(
    deferredSearchQuery.trim() ||
      readinessFilter !== 'all' ||
      stepFilter !== 'all' ||
      bomFilter !== 'all'
  );

  // Detect 1-click BOM receive completion (or test state updates) for vanishing-row retention
  useEffect(() => {
    const pending = pendingReceiveTargetRef.current;
    if (!pending) return;
    if (activeMode !== 'orders' || bomFilter !== 'pending_bom') {
      pendingReceiveTargetRef.current = null;
      return;
    }
    const order = orders.find((o) => o.id === pending.orderId);
    const alloc = order?.material_allocations.find((a) => a.id === pending.allocId);
    if (alloc && alloc.status === 'received') {
      recordResolvedAlloc(pending.orderId, pending.allocId);
      pendingReceiveTargetRef.current = null;
    }
  }, [orders, activeMode, bomFilter, recordResolvedAlloc]);

  const {
    filteredOrders,
    stepBottleneckCounts,
    readinessQuickCounts,
    pendingBomOrderCount,
    clientOrderCounts,
  } = useMemo(
    () =>
      computeOrdersViewFacets(orders, normalizedStages, {
        searchQuery: deferredSearchQuery,
        statusFilter,
        activeOnly,
        clientId: selectedClientId,
        readiness: readinessFilter,
        stepKey: stepFilter,
        bomFilter,
      }),
    [
      orders,
      normalizedStages,
      deferredSearchQuery,
      statusFilter,
      activeOnly,
      selectedClientId,
      readinessFilter,
      stepFilter,
      bomFilter,
    ]
  );

  const rawFilteredIds = useMemo(
    () => new Set(filteredOrders.map((o) => o.id)),
    [filteredOrders]
  );

  const focusedTargetOrder = useMemo(
    () => (focusedOrderId ? orders.find((o) => o.id === focusedOrderId) ?? null : null),
    [focusedOrderId, orders]
  );

  const displayedOrders = useMemo(() => {
    if (focusedTargetOrder) return [focusedTargetOrder];
    if (recentlyResolvedTargets.size === 0) return filteredOrders;
    const baseClientId = selectedClientId && selectedClientId !== 'all' ? selectedClientId : '';
    return orders.filter((order) => {
      if (rawFilteredIds.has(order.id)) return true;
      if (!recentlyResolvedTargets.has(order.id)) return false;
      if (activeOnly && order.status !== 'planning' && order.status !== 'in_progress') {
        return false;
      }
      if (statusFilter !== 'all' && order.status !== statusFilter) return false;
      if (baseClientId && order.client_id !== baseClientId) return false;
      return true;
    });
  }, [
    focusedTargetOrder,
    recentlyResolvedTargets,
    filteredOrders,
    selectedClientId,
    orders,
    rawFilteredIds,
    activeOnly,
    statusFilter,
  ]);

  const matchedContextCacheRef = useRef<{
    filterKey: string;
    entries: Map<
      string,
      {
        order: UnifiedProductionOrder;
        retained: RetainedOrderTargets | undefined;
        context: MatchedOrderContext;
      }
    >;
  }>({ filterKey: '', entries: new Map() });

  const matchedContextByOrderId = useMemo(() => {
    const filterKey = `${deferredSearchQuery}\0${readinessFilter}\0${stepFilter}\0${bomFilter}`;
    const prevCache = matchedContextCacheRef.current;
    const prevEntries = prevCache.filterKey === filterKey ? prevCache.entries : new Map();
    const nextEntries = new Map<
      string,
      {
        order: UnifiedProductionOrder;
        retained: RetainedOrderTargets | undefined;
        context: MatchedOrderContext;
      }
    >();
    const map = new Map<string, MatchedOrderContext>();

    for (const order of displayedOrders) {
      const retained = recentlyResolvedTargets.get(order.id);
      const cached = prevEntries.get(order.id);
      let context: MatchedOrderContext;
      if (cached && cached.order === order && cached.retained === retained) {
        context = cached.context;
      } else {
        context = extractMatchedOrderContext(
          order,
          {
            searchQuery: deferredSearchQuery,
            readiness: readinessFilter,
            stepKey: stepFilter,
            bomFilter,
          },
          retained
        );
      }
      nextEntries.set(order.id, { order, retained, context });
      map.set(order.id, context);
    }

    matchedContextCacheRef.current = { filterKey, entries: nextEntries };
    return map;
  }, [
    displayedOrders,
    deferredSearchQuery,
    readinessFilter,
    stepFilter,
    bomFilter,
    recentlyResolvedTargets,
  ]);

  const matchedContextByOrderIdRef = useRef(matchedContextByOrderId);
  matchedContextByOrderIdRef.current = matchedContextByOrderId;
  const expandedOrderIdsRef = useRef(expandedOrderIds);
  expandedOrderIdsRef.current = expandedOrderIds;

  // Sync filter-seeded section focus/collapse across already-expanded cards whenever focused filters change
  useEffect(() => {
    if (focusedOrderId !== null) return;
    const currentExpanded = expandedOrderIdsRef.current;
    const currentContexts = matchedContextByOrderIdRef.current;

    setOrderCardUiMap((prev) => {
      let changed = false;
      const next = new Map(prev);

      for (const [id, state] of prev.entries()) {
        const updated =
          deferredHasFocusedFilter && currentExpanded.has(id)
            ? applyMatchedContextToOrderCardUi(state, currentContexts.get(id))
            : applyMatchedContextToOrderCardUi(state, undefined);
        if (updated !== state) {
          changed = true;
          next.set(id, updated);
        }
      }

      if (deferredHasFocusedFilter) {
        for (const id of currentExpanded) {
          if (next.has(id)) continue;
          const seeded = applyMatchedContextToOrderCardUi(
            DEFAULT_ORDER_CARD_UI,
            currentContexts.get(id)
          );
          if (seeded !== DEFAULT_ORDER_CARD_UI) {
            changed = true;
            next.set(id, seeded);
          }
        }
      }

      return changed ? next : prev;
    });
  }, [
    stepFilter,
    readinessFilter,
    bomFilter,
    deferredSearchQuery,
    focusedOrderId,
    deferredHasFocusedFilter,
  ]);

  const seedOrderCardUiForExpand = useCallback(
    (orderId: string, explicitSectionId?: ContextualSectionId) => {
      const ctx = matchedContextByOrderId.get(orderId);
      handleOrderCardUiChange(orderId, (prev) => {
        if (explicitSectionId) {
          const nextCollapsed = new Set(prev.collapsedSections);
          nextCollapsed.delete(explicitSectionId);
          return {
            ...prev,
            focusedSectionId: explicitSectionId,
            collapsedSections: nextCollapsed,
            isFilterSeededFocus: true,
            isFilterSeededCollapse: false,
          };
        }
        return applyMatchedContextToOrderCardUi(prev, ctx);
      });
    },
    [handleOrderCardUiChange, matchedContextByOrderId]
  );

  const handleToggleOrderExpand = useCallback(
    (orderId: string) => {
      if (!expandedOrderIds.has(orderId)) {
        seedOrderCardUiForExpand(orderId);
      }
      toggleOrderExpand(orderId);
    },
    [expandedOrderIds, seedOrderCardUiForExpand, toggleOrderExpand]
  );

  const handleExpandAllOrders = useCallback(() => {
    for (const o of displayedOrders) {
      if (!expandedOrderIds.has(o.id)) {
        seedOrderCardUiForExpand(o.id);
      }
    }
    expandOrders(displayedOrders.map((o) => o.id));
  }, [displayedOrders, expandOrders, expandedOrderIds, seedOrderCardUiForExpand]);

  const handleOpenOrderCardFromChecklist = useCallback(
    (orderId: string, sectionId?: ContextualSectionId) => {
      if (sectionId) {
        seedOrderCardUiForExpand(orderId, sectionId);
      } else {
        seedOrderCardUiForExpand(orderId);
      }
      handleFocusOrder(orderId);
    },
    [handleFocusOrder, seedOrderCardUiForExpand]
  );

  const hasActiveFilters = Boolean(
    searchQuery.trim() ||
      statusFilter !== 'all' ||
      activeOnly ||
      selectedClientId !== 'all' ||
      readinessFilter !== 'all' ||
      stepFilter !== 'all' ||
      bomFilter !== 'all' ||
      includeCompleted ||
      includeCancelled
  );

  const activeSecondaryFilterCount =
    (selectedClientId !== 'all' ? 1 : 0) +
    (readinessFilter !== 'all' ? 1 : 0) +
    (stepFilter !== 'all' ? 1 : 0) +
    (bomFilter !== 'all' ? 1 : 0) +
    (includeCompleted ? 1 : 0) +
    (includeCancelled ? 1 : 0);

  const clearAllFilters = () => {
    clearRecentlyResolved();
    clearFocusIsolation();
    setSearchQuery('');
    setStatusFilter('all');
    setActiveOnly(false);
    setSelectedClientId('all');
    setReadinessFilter('all');
    setStepFilter('all');
    setBomFilter('all');
    setIncludeCompleted(false);
    setIncludeCancelled(false);
  };

  const sortedClients = useMemo(
    () =>
      [...clients].sort((a, b) => {
        if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
        return a.name.localeCompare(b.name);
      }),
    [clients]
  );

  const handleExportCsv = () => {
    if (filteredOrders.length === 0) return;
    const { headers, rows } = buildUnifiedOrdersCsvRows(filteredOrders, suppliers, items);
    downloadCSV(`orders-unified-${today}.csv`, headers, rows);
    toast.success(`Exported ${filteredOrders.length} order(s) to CSV.`);
  };

  // Batch Modal Handlers
  const commitBatchItemVariants = (idx: number) => {
    setBatchItems((prev) =>
      prev.map((it, i) => {
        if (i !== idx) return it;
        const cleaned = it.variantInput.trim().replace(/^,+|,+$/g, '');
        if (!cleaned) return it;
        return {
          ...it,
          variants: commitVariantTokens(it.variants, it.variantInput),
          variantInput: '',
        };
      })
    );
  };

  const handleOpenCreateModal = () => {
    if (!batchClientId) {
      if (selectedClientId && selectedClientId !== 'all') {
        setBatchClientId(selectedClientId);
      } else if (initialClientId && initialClientId !== 'all') {
        setBatchClientId(initialClientId);
      }
    }
    const currentToday = getTodayDateString();
    if (batchItems.length === 0) {
      setBatchItems([createEmptyBatchItem()]);
    } else if (
      batchItems.length === 1 &&
      !batchItems[0].product_name.trim() &&
      batchItems[0].total_qty === '' &&
      batchItems[0].variants.length === 0 &&
      !batchItems[0].variantInput.trim() &&
      (!batchItems[0].due_date ||
        batchItems[0].due_date === getDefaultDueDateFromOrderDate(batchItems[0].order_date)) &&
      !batchItems[0].notes.trim() &&
      batchItems[0].order_date !== currentToday
    ) {
      setBatchItems([createEmptyBatchItem()]);
    }
    setShowCreateModal(true);
  };

  const handleCreateBatchOrderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateAndBuildBatchOrderPayloads(batchClientId, batchItems);
    if (!validation.ok) {
      toast.error(validation.error);
      return;
    }

    setBatchItems(validation.normalizedItems);
    setCreatingBatch(true);
    setBatchProgress({ current: 0, total: validation.payloads.length });

    try {
      const { succeeded, failed } = await handleCreateBatchOrders(
        validation.payloads,
        (current, total) => setBatchProgress({ current: current + 1, total })
      );

      if (failed.length === 0) {
        toast.success(
          succeeded.length === 1
            ? `Order ${succeeded[0].order_no} created with materials & follow-up steps!`
            : `Created ${succeeded.length} production orders!`
        );
        setShowCreateModal(false);
        setBatchItems([createEmptyBatchItem()]);
        clearAllFilters();
        setActiveMode('orders');
      } else {
        setBatchItems(mapFailedBatchOrderLines(validation.normalizedItems, failed));
        if (succeeded.length > 0) {
          toast.error(
            `Created ${succeeded.length} order(s). ${failed.length} failed: ${failed[0].error}`
          );
        } else {
          toast.error(`Failed to create orders: ${failed[0].error}`);
        }
      }
    } finally {
      setCreatingBatch(false);
      setBatchProgress(null);
    }
  };

  const openEditOrderModal = useCallback((order: UnifiedProductionOrder) => {
    setEditModalOrder(order);
    setEditProductName(order.product_name);
    setEditTotalQty(order.total_qty > 0 ? order.total_qty : 1);
    setEditOrderDate(
      order.order_date || (order.created_at ? order.created_at.slice(0, 10) : getTodayDateString())
    );
    setEditDueDate(order.due_date || '');
    setEditVariants(Array.isArray(order.variants) ? order.variants.map((v) => String(v)) : []);
    setEditVariantInput('');
    setEditNotes(order.notes || '');
    setEditSyncPendingBomQty(false);
  }, []);

  const handleSaveEditOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editModalOrder) return;
    const trimmedName = editProductName.trim();
    if (!trimmedName) {
      toast.error('Product name is required');
      return;
    }
    const qty = typeof editTotalQty === 'number' ? editTotalQty : Number(editTotalQty);
    if (!Number.isFinite(qty) || qty < 1 || !Number.isInteger(qty)) {
      toast.error('Total units must be a whole number of at least 1');
      return;
    }
    const trimmedOrderDate = editOrderDate.trim();
    if (!trimmedOrderDate || !isValidIsoDateString(trimmedOrderDate)) {
      toast.error('Order date must be a valid date');
      return;
    }
    const trimmedDueDate = editDueDate.trim();
    if (trimmedDueDate) {
      if (!isValidIsoDateString(trimmedDueDate)) {
        toast.error('Target due date must be a valid date');
        return;
      }
      if (trimmedDueDate < trimmedOrderDate) {
        toast.error('Target due date cannot be earlier than order date');
        return;
      }
    }

    const finalVariants = commitVariantTokens(editVariants, editVariantInput);
    setSavingEdit(true);
    try {
      const ok = await handleUpdateOrder(editModalOrder.id, {
        product_name: trimmedName,
        total_qty: qty,
        order_date: trimmedOrderDate,
        due_date: trimmedDueDate || null,
        variants: finalVariants,
        notes: editNotes.trim() || null,
        syncPendingBomQty: editSyncPendingBomQty,
      });
      if (ok) {
        setEditModalOrder(null);
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmCancel = async () => {
    if (!cancelModalOrder) return;
    setCancelling(true);
    try {
      const ok = await handleCancelOrder(cancelModalOrder);
      if (ok) setCancelModalOrder(null);
    } finally {
      setCancelling(false);
    }
  };

  const handleConfirmReopen = async () => {
    if (!reopenModalOrder) return;
    setReopening(true);
    try {
      const reopened = await handleReopenOrder(reopenModalOrder);
      if (reopened) {
        setReopenModalOrder(null);
        handleFocusOrder(reopened.id);
      }
    } finally {
      setReopening(false);
    }
  };

  const handleConfirmRepeat = async () => {
    if (!repeatModalOrder) return;
    setRepeating(true);
    try {
      const cloned = await handleRepeatOrder(repeatModalOrder);
      if (cloned) {
        setRepeatModalOrder(null);
        handleFocusOrder(cloned.id);
      }
    } finally {
      setRepeating(false);
    }
  };

  const handleConfirmRevert = async () => {
    if (!revertModalTarget) return;
    setReverting(true);
    try {
      const ok = await executeRevertAllocation(
        revertModalTarget.alloc,
        revertModalTarget.orderStatus
      );
      if (ok) setRevertModalTarget(null);
    } finally {
      setReverting(false);
    }
  };

  const handleConfirmDeleteAlloc = async () => {
    if (!deleteAllocTarget) return;
    setDeletingAlloc(true);
    try {
      await handleDeleteAllocationRow(
        deleteAllocTarget.allocationId,
        deleteAllocTarget.componentName
      );
      setDeleteAllocTarget(null);
    } finally {
      setDeletingAlloc(false);
    }
  };

  const handleConfirmDeleteBatch = async () => {
    if (!deleteBatchTarget) return;
    setDeletingBatch(true);
    try {
      const ok = await handleDeleteBatchDetail(
        deleteBatchTarget.orderId,
        deleteBatchTarget.batchDetailId
      );
      deleteBatchTarget.resolve(ok);
      setDeleteBatchTarget(null);
    } finally {
      setDeletingBatch(false);
    }
  };

  const handleCancelDeleteBatch = () => {
    if (!deleteBatchTarget || deletingBatch) return;
    deleteBatchTarget.resolve(false);
    setDeleteBatchTarget(null);
  };

  const handleCreateQuickClientSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickClientName.trim()) {
      toast.error('Client name is required');
      return;
    }
    setCreatingClient(true);
    try {
      const created = await handleCreateQuickClient({
        name: quickClientName.trim(),
        company_name: quickClientCompany.trim() || null,
        phone: quickClientPhone.trim() || null,
        email: quickClientEmail.trim() || null,
        preferences: quickClientPref.trim() || null,
      });
      if (created) {
        setBatchClientId(created.id);
        setShowQuickClientModal(false);
        setQuickClientName('');
        setQuickClientCompany('');
        setQuickClientPhone('');
        setQuickClientEmail('');
        setQuickClientPref('');
      }
    } finally {
      setCreatingClient(false);
    }
  };

  const handleConfirmComplete = async () => {
    if (!completeModalOrder) return;
    setCompleting(true);
    try {
      const ok = await handleCompleteOrder(completeModalOrder);
      if (ok) setCompleteModalOrder(null);
    } finally {
      setCompleting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteModalOrder) return;
    setDeleting(true);
    try {
      const ok = await handleDeleteOrder(deleteModalOrder);
      if (ok) setDeleteModalOrder(null);
    } finally {
      setDeleting(false);
    }
  };

  const hideZeroedKpisOnFatalError = Boolean(error && orders.length === 0);

  return (
    <>
      <div
        className={classNames(
          'space-y-3 min-w-0',
          printJob ? 'print:hidden' : undefined
        )}
      >
        <PageHeader
          compact
          title="Orders"
          subtitle="Track production orders, component approvals, supplier deliveries, and stock inwarding."
          action={
            <div className="flex flex-wrap items-center gap-2">
              {!canEditOrders && !canEditFollowUps && (
                <span className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-700">
                  <Lock className="h-3.5 w-3.5" />
                  {canAllocateStockBom ? 'Stock Allocation & Audit Mode' : 'Read-Only Mode'}
                </span>
              )}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={refreshing}
                onClick={() => {
                  clearRecentlyResolved();
                  void loadData(false);
                }}
                title="Refresh all order & inventory sync records"
              >
                <RefreshCw className={classNames('h-4 w-4', refreshing && 'animate-spin')} />
                <span>{refreshing ? 'Syncing...' : 'Refresh'}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={filteredOrders.length === 0}
                onClick={handleExportCsv}
              >
                <Download className="h-4 w-4" />
                <span>Export CSV</span>
              </Button>
              {canEditOrders && (
                <Button type="button" variant="primary" size="sm" onClick={handleOpenCreateModal}>
                  <Plus className="h-4 w-4" />
                  <span>New Orders</span>
                </Button>
              )}
            </div>
          }
        />

        {error && (
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="flex-1">
              <ErrorBanner message={error} />
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={refreshing}
              onClick={() => void loadData(false)}
            >
              Retry
            </Button>
          </div>
        )}

        {!hideZeroedKpisOnFatalError && (
          <>
            <OrdersKpiStrip
              kpis={kpis}
              blockedOrdersCount={blockedOrdersCount}
              activeMode={activeMode}
              hasActiveFilters={hasActiveFilters}
              hasFocusedOrder={Boolean(focusedTargetOrder)}
              readinessFilter={readinessFilter}
              bomFilter={bomFilter}
              onSelectActiveOrders={() => {
                setActiveMode('orders');
                clearAllFilters();
              }}
              onToggleConfirmed={() => {
                clearFocusIsolation();
                setActiveMode('orders');
                if (activeMode === 'orders' && readinessFilter === 'confirmed') {
                  setReadinessFilter('all');
                  setActiveOnly(false);
                  return;
                }
                setSearchQuery('');
                setStatusFilter('all');
                setActiveOnly(true);
                setStepFilter('all');
                setReadinessFilter('confirmed');
                setBomFilter('all');
              }}
              onToggleBlocked={() => {
                clearFocusIsolation();
                setActiveMode('orders');
                if (activeMode === 'orders' && readinessFilter === 'blocked') {
                  setReadinessFilter('all');
                  setActiveOnly(false);
                  return;
                }
                setSearchQuery('');
                setStatusFilter('all');
                setActiveOnly(true);
                setStepFilter('all');
                setReadinessFilter('blocked');
                setBomFilter('all');
              }}
              onTogglePendingMaterials={() => {
                clearFocusIsolation();
                setActiveMode('orders');
                if (activeMode === 'orders' && bomFilter === 'pending_bom') {
                  setBomFilter('all');
                  return;
                }
                setSearchQuery('');
                setStatusFilter('all');
                setActiveOnly(false);
                setStepFilter('all');
                setBomFilter('pending_bom');
                setReadinessFilter('all');
              }}
              onSelectOverdueVendor={() => {
                preloadOrdersPanelForMode('supplier-pending');
                clearFocusIsolation();
                setSupplierSearchQuery('');
                setSupplierSelectedVendorId('all');
                setSupplierSelectedClientId('all');
                setSupplierUrgencyFilter('overdue');
                setSupplierUrgencyNonce((n) => n + 1);
                setSupplierExpansionNonce((n) => n + 1);
                setActiveMode('supplier-pending');
              }}
              onPreloadOverdueVendor={() => preloadOrdersPanelForMode('supplier-pending')}
            />

            <OrdersFilterToolbar
              activeMode={activeMode}
              onModeSwitch={handleModeSwitch}
              onPreloadMode={preloadOrdersPanelForMode}
              orderViewLayout={orderViewLayout}
              onOrderViewLayoutChange={handleOrderViewLayoutChange}
              onPreloadLayout={preloadOrdersLayout}
              loading={loading}
              orders={orders}
              displayedOrdersCount={displayedOrders.length}
              pendingVendorCount={pendingVendorAllocations.length}
              overdueVendorItems={kpis.overdueVendorItems}
              recentlyReceivedCount={recentlyReceived.length}
              clients={sortedClients}
              clientOrderCounts={clientOrderCounts}
              readinessQuickCounts={readinessQuickCounts}
              pendingBomOrderCount={pendingBomOrderCount}
              stepBottleneckCounts={stepBottleneckCounts}
              searchQuery={searchQuery}
              onSearchQueryChange={setSearchQuery}
              statusFilter={statusFilter}
              onStatusFilterChange={(next) => {
                setStatusFilter(next);
                if (next === 'all' || next === 'completed' || next === 'cancelled') {
                  setActiveOnly(false);
                }
              }}
              activeOnly={activeOnly}
              onClearActiveOnly={() => setActiveOnly(false)}
              selectedClientId={selectedClientId}
              onSelectedClientIdChange={setSelectedClientId}
              readinessFilter={readinessFilter}
              onReadinessFilterChange={(next) => {
                setReadinessFilter(next);
                if (next === 'all') setActiveOnly(false);
              }}
              stepFilter={stepFilter}
              onStepFilterChange={setStepFilter}
              bomFilter={bomFilter}
              onBomFilterChange={setBomFilter}
              includeCompleted={includeCompleted}
              onIncludeCompletedChange={setIncludeCompleted}
              includeCancelled={includeCancelled}
              onIncludeCancelledChange={setIncludeCancelled}
              hasCompletedLoaded={hasCompletedLoaded}
              hasCancelledLoaded={hasCancelledLoaded}
              hasArchivedLoaded={hasArchivedLoaded}
              hasActiveFilters={hasActiveFilters}
              activeSecondaryFilterCount={activeSecondaryFilterCount}
              showMobileSecondaryFilters={showMobileSecondaryFilters}
              onToggleMobileSecondaryFilters={() => setShowMobileSecondaryFilters((v) => !v)}
              onClearAllFilters={clearAllFilters}
              onExpandAll={handleExpandAllOrders}
              onCollapseAll={collapseAllOrders}
              onClearFocusIsolation={clearFocusIsolation}
            />
          </>
        )}

        {missingStickerStagesInDb && (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 shadow-2xs"
          >
            <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-bold">
                Database Migration Required for New Sticker &amp; Batch Details Rows
              </p>
              <p className="text-amber-900">
                Your connected Supabase database is still on the legacy follow-up schema, so{' '}
                <strong>Sticker Dimension to Party</strong>,{' '}
                <strong>Sticker Design Received</strong>, and Section 6{' '}
                <strong>Batch Details</strong> cannot appear or save until{' '}
                <code className="font-mono bg-amber-100 px-1 py-0.5 rounded">
                  20261206000000
                </code>
                ,{' '}
                <code className="font-mono bg-amber-100 px-1 py-0.5 rounded">
                  20261207000000
                </code>
                , and{' '}
                <code className="font-mono bg-amber-100 px-1 py-0.5 rounded">
                  20261208000000_update_order_sections_and_batch_details.sql
                </code>{' '}
                are executed in Supabase SQL Editor.
              </p>
            </div>
          </div>
        )}

        {!loading &&
          !error &&
          (schemaReadiness?.missingPrintingDetails ||
            schemaReadiness?.missingOrderDate ||
            schemaReadiness?.missingFinishingReceipts ||
            (!missingStickerStagesInDb && schemaReadiness?.missingBatchDetails)) && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-2xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-950 shadow-2xs"
            >
              <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold">
                  {schemaReadiness?.missingFinishingReceipts
                    ? 'Database Migration Required for Orders Schema Updates'
                    : 'Database Migration Required for Printing Details & Order Dates'}
                </p>
                <p className="text-rose-900">
                  Your connected Supabase database is missing required schema updates (
                  {[
                    schemaReadiness?.missingBatchDetails && !missingStickerStagesInDb
                      ? 'Batch Details table'
                      : null,
                    schemaReadiness?.missingPrintingDetails
                      ? 'Structured Printing Details column'
                      : null,
                    schemaReadiness?.missingOrderDate ? 'Order Date column & RPC' : null,
                    schemaReadiness?.missingFinishingReceipts
                      ? 'Coating / Finishing Receipts sync table'
                      : null,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  ). Run{' '}
                  {[
                    schemaReadiness?.missingBatchDetails && !missingStickerStagesInDb
                      ? '20261208000000_update_order_sections_and_batch_details.sql'
                      : null,
                    schemaReadiness?.missingPrintingDetails
                      ? '20261209000000_add_printing_details_to_allocations.sql'
                      : null,
                    schemaReadiness?.missingOrderDate
                      ? '20261210000000_add_order_date_and_mandatory_due_date.sql'
                      : null,
                    schemaReadiness?.missingFinishingReceipts
                      ? '20261229000000_orders_coating_outward_sync.sql'
                      : null,
                    schemaReadiness?.missingPrintingDetails || schemaReadiness?.missingOrderDate
                      ? '20261210120000_fix_orders_printing_and_date_constraints.sql'
                      : null,
                  ]
                    .filter(Boolean)
                    .map((file, idx, arr) => (
                      <span key={file}>
                        <code className="font-mono bg-rose-100 px-1 py-0.5 rounded">{file}</code>
                        {idx < arr.length - 1 ? ', ' : ''}
                      </span>
                    ))}{' '}
                  in Supabase SQL Editor before{' '}
                  {schemaReadiness?.missingPrintingDetails || schemaReadiness?.missingOrderDate
                    ? 'editing Printing rows or creating orders.'
                    : 'using Coating / Outward sync actions.'}
                </p>
              </div>
            </div>
          )}

        {/* Workspace Mode Body */}
        <Suspense fallback={<TableSkeleton rows={6} cols={5} />}>
        {loading ? (
          <TableSkeleton rows={6} cols={5} />
        ) : hideZeroedKpisOnFatalError ? null : activeMode === 'by-component' ? (
          <ComponentTrackerPanel
            orders={orders}
            clients={sortedClients}
            items={items}
            suppliers={suppliers}
            canEditOrders={canEditOrders}
            canEditFollowUps={canEditFollowUps}
            canAllocateStockBom={canAllocateStockBom}
            canReverseAllocation={canReverseAllocation}
            canSendCoating={canSendCoating}
            canReceiveCoating={canReceiveCoating}
            finishingLotsByAllocationId={finishingLotsByAllocationId}
            canAccessView={canAccessView}
            duplicatingAllocId={duplicatingAllocId}
            missingStickerStagesInDb={missingStickerStagesInDb}
            hasArchivedLoaded={hasArchivedLoaded}
            selectedCategory={componentCategory}
            onSelectedCategoryChange={setComponentCategory}
            statusFilter={componentStatusFilter}
            onStatusFilterChange={setComponentStatusFilter}
            searchQuery={componentSearchQuery}
            onSearchQueryChange={setComponentSearchQuery}
            selectedClientId={componentClientId}
            onSelectedClientIdChange={setComponentClientId}
            viewLayout={componentViewLayout}
            onViewLayoutChange={setComponentViewLayout}
            onFocusOrder={handleFocusOrder}
            onViewChange={onViewChange}
            onStepStatusChange={handleStepStatusChange}
            onStepMessageSave={handleStepMessageSave}
            onAllocationFieldChange={handleAllocationFieldChange}
            onDuplicateAllocationRow={handleDuplicateAllocationRow}
            onAddCustomRow={handleAddCustomAllocationRow}
            onDeleteAllocationRow={requestDeleteAllocationRow}
            onAddBatchDetail={handleAddBatchDetail}
            onUpdateBatchDetail={handleUpdateBatchDetail}
            onDeleteBatchDetail={requestDeleteBatchDetail}
            onInitiateReceive={(alloc, ord, drafts) =>
              handleRequestReceive(alloc, ord, drafts, 'initiate')
            }
            onOpenCustomReceive={(alloc, ord, drafts) =>
              handleRequestReceive(alloc, ord, drafts, 'custom')
            }
            onRevertAllocation={(alloc, status) =>
              setRevertModalTarget({
                alloc,
                orderStatus: status,
                orderNo: orders.find((o) => o.id === alloc.order_id)?.order_no,
              })
            }
            onMarkNotApplicable={handleMarkAllocationNotApplicable}
            onOpenNewSkuModal={setSkuTargetAllocation}
            onInitFollowUpSteps={handleInitFollowUpSteps}
            sharedPrintingTrackRef={resolvedPrintingTrackRef}
          />
        ) : activeMode === 'supplier-pending' ? (
          <PendingBySupplierPanel
            items={pendingVendorAllocations}
            finishingLotsByAllocationId={finishingLotsByAllocationId}
            suppliers={suppliers}
            clients={sortedClients}
            itemsCatalog={items}
            canEditOrders={canEditOrders}
            canSendCoating={canSendCoating}
            canReceiveCoating={canReceiveCoating}
            canAccessClients={canAccessView('clients')}
            searchQuery={supplierSearchQuery}
            onSearchQueryChange={setSupplierSearchQuery}
            selectedVendorId={supplierSelectedVendorId}
            onSelectedVendorIdChange={setSupplierSelectedVendorId}
            selectedClientId={supplierSelectedClientId}
            onSelectedClientIdChange={setSupplierSelectedClientId}
            urgencyFilter={supplierUrgencyFilter}
            onUrgencyFilterChange={setSupplierUrgencyFilter}
            initialOrderId={initialOrderId}
            expansionResetNonce={supplierUrgencyNonce + supplierExpansionNonce}
            onFocusOrder={handleFocusOrder}
            onOpenClient={(clientId) => onViewChange?.('clients', { clientId })}
            onInitiateReceive={(alloc) => {
              const parentOrder = orders.find((o) => o.id === alloc.order_id) ?? null;
              handleRequestReceive(alloc, parentOrder, undefined, 'initiate');
            }}
            onOpenCustomReceive={(alloc) => {
              const parentOrder = orders.find((o) => o.id === alloc.order_id) ?? null;
              handleRequestReceive(alloc, parentOrder, undefined, 'custom');
            }}
            onBulkReceive={executeBulkVendorReceive}
            onReassignVendor={(allocationId, vendorId) =>
              handleAllocationFieldChange(allocationId, 'vendor_id', vendorId)
            }
            onMarkNotApplicable={(alloc) => {
              const parentOrder = orders.find((o) => o.id === alloc.order_id) ?? null;
              return handleSetAllocationNotApplicable(alloc, parentOrder, true);
            }}
            onItemsCreated={registerCreatedItems}
            onPrintVendorSheet={(groups, totalPendingCount) =>
              triggerPrint({ mode: 'vendor_pending', groups, totalPendingCount })
            }
          />
        ) : activeMode === 'recent-inward' ? (
          <RecentlyInwardedPanel
            items={recentlyReceived}
            finishingLotsByAllocationId={finishingLotsByAllocationId}
            clients={sortedClients}
            sourceFilter={recentSourceFilter}
            onSourceFilterChange={setRecentSourceFilter}
            limit={recentLimit}
            onLoadMore={loadMoreRecent}
            canReverseAllocation={canReverseAllocation}
            canAccessItems={canAccessView('items')}
            onFocusOrder={handleFocusOrder}
            onNavigateToBatch={(batchNo) =>
              onViewChange?.('items', { batchId: batchNo, activeTab: 'batches' })
            }
            onRevert={(alloc) =>
              setRevertModalTarget({
                alloc,
                orderStatus: alloc.order?.status,
                orderNo: alloc.order?.order_no,
              })
            }
          />
        ) : (
          /* Mode 1: Orders & Contextual Follow-Ups */
          <div className="space-y-3">
            {/* Focused Order Breadcrumb */}
            {focusedTargetOrder && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/80 px-3 py-2 text-xs text-indigo-950">
                <div className="flex items-center gap-2 font-semibold">
                  <span>
                    Focused on <strong className="font-mono">{focusedTargetOrder.order_no}</strong>
                  </span>
                  <span className="text-indigo-700 font-normal hidden sm:inline">
                    &bull; {focusedTargetOrder.product_name}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {returnMode !== 'orders' && (
                    <button
                      type="button"
                      onClick={() => {
                        const target = returnMode;
                        restoreSavedOrderFilters();
                        setActiveMode(target);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-white border border-indigo-200 px-2.5 py-1 font-bold text-indigo-700 hover:bg-indigo-100 transition cursor-pointer"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      Back to Tracker
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={restoreSavedOrderFilters}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 font-bold text-white hover:bg-indigo-700 transition cursor-pointer"
                  >
                    Show All Orders
                  </button>
                </div>
              </div>
            )}

            {/* Orders List */}
            {displayedOrders.length === 0 ? (
              <EmptyState
                icon={ClipboardList}
                title="No production orders found"
                description={
                  hasActiveFilters
                    ? 'No orders match your filter criteria. Try clearing filters.'
                    : 'Create your first production order to track materials, approvals, and direct stock inwarding.'
                }
                action={
                  hasActiveFilters ? (
                    <Button variant="secondary" onClick={clearAllFilters}>
                      Clear All Filters
                    </Button>
                  ) : canEditOrders ? (
                    <Button variant="primary" onClick={handleOpenCreateModal}>
                      <Plus className="h-4 w-4" />
                      Create Production Order
                    </Button>
                  ) : undefined
                }
              />
            ) : orderViewLayout === 'checklist' && !focusedTargetOrder ? (
              <OrdersChecklistView
                orders={displayedOrders}
                allOrdersForColumns={orders}
                normalizedStages={normalizedStages}
                suppliers={suppliers}
                today={today}
                searchQuery={deferredSearchQuery}
                readinessFilter={readinessFilter}
                stepFilter={stepFilter}
                bomFilter={bomFilter}
                canEditOrders={canEditOrders}
                canEditFollowUps={canEditFollowUps}
                canAllocateStockBom={canAllocateStockBom}
                canSendCoating={canSendCoating}
                canReceiveCoating={canReceiveCoating}
                finishingLotsByAllocationId={finishingLotsByAllocationId}
                missingStickerStagesInDb={missingStickerStagesInDb}
                matchedContextByOrderId={matchedContextByOrderId}
                recentlyResolvedTargets={recentlyResolvedTargets}
                rawFilteredIds={rawFilteredIds}
                onStepStatusChange={handleOrderStepStatusChange}
                onStepMessageSave={handleStepMessageSave}
                onInitFollowUpSteps={handleInitFollowUpSteps}
                onInitiateReceive={handleCardInitiateReceive}
                onMarkNotApplicable={handleMarkAllocationNotApplicable}
                onOpenOrderCard={handleOpenOrderCardFromChecklist}
              />
            ) : (
              <div className="space-y-3">
                {displayedOrders.map((order) => (
                  <UnifiedOrderCard
                    key={order.id}
                    order={order}
                    isExpanded={expandedOrderIds.has(order.id)}
                    uiState={orderCardUiMap.get(order.id)}
                    onUiStateChange={handleOrderCardUiChange}
                    matchedContext={matchedContextByOrderId.get(order.id)}
                    retainedTargets={recentlyResolvedTargets.get(order.id)}
                    readinessFilter={readinessFilter}
                    isRecentlyResolved={
                      recentlyResolvedTargets.has(order.id) && !rawFilteredIds.has(order.id)
                    }
                    items={items}
                    suppliers={suppliers}
                    canEditOrders={canEditOrders}
                    canEditFollowUps={canEditFollowUps}
                    canAllocateStockBom={canAllocateStockBom}
                    canReverseAllocation={canReverseAllocation}
                    canSendCoating={canSendCoating}
                    canReceiveCoating={canReceiveCoating}
                    finishingLotsByAllocationId={finishingLotsByAllocationId}
                    canAccessItems={canAccessItems}
                    canAccessView={canAccessView}
                    today={today}
                    sharedPrintingTrackRef={resolvedPrintingTrackRef}
                    precomputedSupplierOptions={precomputedSupplierOptions}
                    precomputedSkuOptionsByCategory={precomputedSkuOptionsByCategory}
                    duplicatingAllocId={duplicatingAllocId}
                    onToggleExpand={handleToggleOrderExpand}
                    onViewChange={onViewChange}
                    onStepStatusChange={handleOrderStepStatusChange}
                    onStepMessageSave={handleStepMessageSave}
                    onAllocationFieldChange={handleAllocationFieldChange}
                    onDuplicateAllocationRow={handleDuplicateAllocationRow}
                    onAddCustomRow={handleAddCustomAllocationRow}
                    onDeleteAllocationRow={requestDeleteAllocationRow}
                    onAddBatchDetail={handleAddBatchDetail}
                    onUpdateBatchDetail={handleUpdateBatchDetail}
                    onDeleteBatchDetail={requestDeleteBatchDetail}
                    onInitiateReceive={handleCardInitiateReceive}
                    onOpenCustomReceive={handleCardOpenCustomReceive}
                    onRevertAllocation={handleCardRevertAllocation}
                    onMarkNotApplicable={handleMarkAllocationNotApplicable}
                    onRestoreNotApplicable={handleRestoreAllocationNotApplicable}
                    onOpenNewSkuModal={setSkuTargetAllocation}
                    onCopySummary={handleCopySummary}
                    onPrintOrder={handleCardPrintOrder}
                    onInitFollowUpSteps={handleInitFollowUpSteps}
                    missingStickerStagesInDb={missingStickerStagesInDb}
                    onJumpToCategory={handleJumpToCategory}
                    onRequestEditOrder={openEditOrderModal}
                    onRequestCompleteOrder={setCompleteModalOrder}
                    onRequestCancelOrder={setCancelModalOrder}
                    onRequestReopenOrder={setReopenModalOrder}
                    onRequestRepeatOrder={setRepeatModalOrder}
                    onRequestDeleteOrder={setDeleteModalOrder}
                  />
                ))}
              </div>
            )}
          </div>
        )}
        </Suspense>

        <Suspense fallback={null}>
        {showCreateModal && (
        <CreateOrderBatchModal
          isOpen={showCreateModal}
          onClose={() => setShowCreateModal(false)}
          creatingBatch={creatingBatch}
          batchProgress={batchProgress}
          batchClientId={batchClientId}
          onBatchClientIdChange={setBatchClientId}
          batchItems={batchItems}
          onBatchItemsChange={setBatchItems}
          createEmptyLine={createEmptyBatchItem}
          onCommitVariants={commitBatchItemVariants}
          onResetForm={() => setBatchItems([createEmptyBatchItem()])}
          onSubmit={handleCreateBatchOrderSubmit}
          clients={sortedClients}
          canManageClients={canManageClients}
          onOpenQuickClient={() => {
            setQuickClientName('');
            setQuickClientCompany('');
            setQuickClientPhone('');
            setQuickClientEmail('');
            setQuickClientPref('');
            setShowQuickClientModal(true);
          }}
        />
        )}

        {showQuickClientModal && (
        <QuickClientModal
          isOpen={showQuickClientModal}
          onClose={() => setShowQuickClientModal(false)}
          creatingClient={creatingClient}
          name={quickClientName}
          onNameChange={setQuickClientName}
          company={quickClientCompany}
          onCompanyChange={setQuickClientCompany}
          phone={quickClientPhone}
          onPhoneChange={setQuickClientPhone}
          email={quickClientEmail}
          onEmailChange={setQuickClientEmail}
          preferences={quickClientPref}
          onPreferencesChange={setQuickClientPref}
          onSubmit={handleCreateQuickClientSubmit}
        />
        )}

        {editModalOrder && (
        <EditOrderModal
          order={editModalOrder}
          onClose={() => setEditModalOrder(null)}
          savingEdit={savingEdit}
          productName={editProductName}
          onProductNameChange={setEditProductName}
          totalQty={editTotalQty}
          onTotalQtyChange={setEditTotalQty}
          orderDate={editOrderDate}
          onOrderDateChange={setEditOrderDate}
          dueDate={editDueDate}
          onDueDateChange={setEditDueDate}
          variants={editVariants}
          onVariantsChange={setEditVariants}
          variantInput={editVariantInput}
          onVariantInputChange={setEditVariantInput}
          notes={editNotes}
          onNotesChange={setEditNotes}
          syncPendingBomQty={editSyncPendingBomQty}
          onSyncPendingBomQtyChange={setEditSyncPendingBomQty}
          onSubmit={handleSaveEditOrder}
        />
        )}

        {/* RECEIVE / LINK SKU MODAL (non-coating) */}
        {!isCoatingTarget && receiveModalTarget && (
        <ReceiveAllocationModal
          target={isCoatingTarget ? null : receiveModalTarget}
          itemsCatalog={items}
          suppliers={suppliers}
          orderReservedByItem={orderReservedByItem}
          onClose={() => {
            pendingReceiveTargetRef.current = null;
            setReceiveModalTarget(null);
          }}
          onItemsCreated={registerCreatedItems}
          onConfirm={async (opts) => {
            if (!receiveModalTarget) return false;
            const targetOrderId = receiveModalTarget.alloc.order_id;
            const targetAllocId = receiveModalTarget.alloc.id;
            const ok = await executeReceiveAllocation(
              receiveModalTarget.alloc,
              receiveModalTarget.order,
              opts
            );
            if (ok && activeMode === 'orders' && bomFilter === 'pending_bom') {
              recordResolvedAlloc(targetOrderId, targetAllocId);
              pendingReceiveTargetRef.current = null;
            }
            return ok;
          }}
        />
        )}

        {/* COATING SEND MODAL */}
        {isCoatingTarget && !shouldShowCoatingReceive && receiveModalTarget && (
        <CoatingSendModal
          isOpen={Boolean(isCoatingTarget && !shouldShowCoatingReceive && receiveModalTarget)}
          onClose={() => {
            pendingReceiveTargetRef.current = null;
            setReceiveModalTarget(null);
            setCoatingModalMode('auto');
          }}
          alloc={receiveModalTarget?.alloc ?? null}
          order={receiveModalTarget?.order ?? null}
          linkedBatches={coatingSendBatches}
          loadingBatches={coatingSendBatchesLoading}
          suppliers={suppliers}
          defaultOperator={operatorName || ''}
          onSubmit={async (payload) => {
            const ok = await handleSendOrderCoating(payload, receiveModalTarget?.order?.id);
            if (ok) pendingReceiveTargetRef.current = null;
            return ok;
          }}
        />
        )}

        {/* COATING RECEIVE MODAL */}
        {isCoatingTarget && shouldShowCoatingReceive && receiveModalTarget && (
        <CoatingReceiveModal
          isOpen={Boolean(isCoatingTarget && shouldShowCoatingReceive && receiveModalTarget)}
          onClose={() => {
            pendingReceiveTargetRef.current = null;
            setReceiveModalTarget(null);
            setCoatingModalMode('auto');
          }}
          alloc={receiveModalTarget?.alloc ?? null}
          order={receiveModalTarget?.order ?? null}
          lots={coatingTargetLots}
          receipts={coatingModalReceipts}
          canRevertFinishing={canRevertFinishing}
          defaultOperator={operatorName || ''}
          onSubmit={async (payload) => {
            const ok = await handleReceiveOrderCoating(payload, receiveModalTarget?.order?.id);
            if (ok && activeMode === 'orders' && bomFilter === 'pending_bom' && receiveModalTarget) {
              recordResolvedAlloc(receiveModalTarget.alloc.order_id, receiveModalTarget.alloc.id);
              pendingReceiveTargetRef.current = null;
            }
            return ok;
          }}
          onRevertReceipt={async (receiptId, reason) => {
            const ok = await handleRevertFinishingEvent(
              { receiptId, reason, doneBy: operatorName || null },
              receiveModalTarget?.alloc.id,
              receiveModalTarget?.order?.id
            );
            if (ok && receiveModalTarget?.order?.id) {
              const refreshed = await fetchFinishingReceiptsForOrders([receiveModalTarget.order.id]).catch(
                () => coatingModalReceipts
              );
              setCoatingModalReceipts(refreshed);
            }
            return ok;
          }}
        />
        )}

        {/* INLINE ADD SKU FROM BOM ROW */}
        {skuTargetAllocation && (
          <AddItemModal
            isOpen={Boolean(skuTargetAllocation)}
            onClose={() => setSkuTargetAllocation(null)}
            existingItems={items}
            initialCategory={skuTargetAllocation.initialCategory}
            initialName={skuTargetAllocation.initialName}
            disableSuccessToast={true}
            title={`Create & Link SKU for ${skuTargetAllocation.component_name}`}
            submitButtonText="Save & Link SKU"
            hideAddAnother={true}
            onItemCreated={(newItem, allCreated) => {
              if (!newItem || !skuTargetAllocation) {
                setSkuTargetAllocation(null);
                return;
              }
              const itemsToAdd =
                allCreated && allCreated.length > 0 ? allCreated : [newItem];
              registerCreatedItems(itemsToAdd);
              void handleAllocationFieldChange(
                skuTargetAllocation.id,
                'stock_item_id',
                newItem.id
              );
              toast.success(
                `New SKU created and linked to ${skuTargetAllocation.component_name}`
              );
              setSkuTargetAllocation(null);
            }}
          />
        )}

        {(finishingConfirmTarget ||
          completeModalOrder ||
          cancelModalOrder ||
          reopenModalOrder ||
          repeatModalOrder ||
          revertModalTarget ||
          deleteModalOrder ||
          deleteAllocTarget ||
          deleteBatchTarget) && (
        <OrderLifecycleModals
          finishingConfirmTarget={finishingConfirmTarget}
          onCloseFinishing={() => {
            pendingReceiveTargetRef.current = null;
            setFinishingConfirmTarget(null);
          }}
          onConfirmFinishing={() => {
            if (!finishingConfirmTarget) return;
            const target = finishingConfirmTarget;
            if (
              activeMode === 'orders' &&
              bomFilter === 'pending_bom' &&
              target.order
            ) {
              pendingReceiveTargetRef.current = {
                orderId: target.order.id,
                allocId: target.alloc.id,
              };
            }
            setFinishingConfirmTarget(null);
            if (target.mode === 'initiate') {
              void handleInitiateReceive(target.alloc, target.order, target.drafts);
            } else {
              void handleOpenCustomReceive(target.alloc, target.order, target.drafts);
            }
          }}
          completeModalOrder={completeModalOrder}
          completing={completing}
          onCloseComplete={() => setCompleteModalOrder(null)}
          onConfirmComplete={() => void handleConfirmComplete()}
          cancelModalOrder={cancelModalOrder}
          cancelling={cancelling}
          onCloseCancel={() => setCancelModalOrder(null)}
          onConfirmCancel={() => void handleConfirmCancel()}
          reopenModalOrder={reopenModalOrder}
          reopening={reopening}
          onCloseReopen={() => setReopenModalOrder(null)}
          onConfirmReopen={() => void handleConfirmReopen()}
          repeatModalOrder={repeatModalOrder}
          repeating={repeating}
          onCloseRepeat={() => setRepeatModalOrder(null)}
          onConfirmRepeat={() => void handleConfirmRepeat()}
          revertModalTarget={revertModalTarget}
          reverting={reverting}
          onCloseRevert={() => setRevertModalTarget(null)}
          onConfirmRevert={() => void handleConfirmRevert()}
          deleteModalOrder={deleteModalOrder}
          deleting={deleting}
          onCloseDeleteOrder={() => setDeleteModalOrder(null)}
          onConfirmDeleteOrder={() => void handleConfirmDelete()}
          onSwitchDeleteToCancel={(target) => setCancelModalOrder(target)}
          deleteAllocTarget={deleteAllocTarget}
          deletingAlloc={deletingAlloc}
          onCloseDeleteAlloc={() => setDeleteAllocTarget(null)}
          onConfirmDeleteAlloc={() => void handleConfirmDeleteAlloc()}
          deleteBatchTarget={deleteBatchTarget}
          deletingBatch={deletingBatch}
          onCloseDeleteBatch={handleCancelDeleteBatch}
          onConfirmDeleteBatch={() => void handleConfirmDeleteBatch()}
          canForceDelete={canForceDelete}
        />
        )}
        </Suspense>
      </div>

      {/* Sibling Print Sheet (Outside print:hidden wrapper) */}
      {resolvedPrintJob && (
        <Suspense fallback={null}>
          <OrderPrintSheet
            printJob={resolvedPrintJob}
            suppliers={suppliers}
            items={items}
            onReady={handlePrintSheetReady}
          />
        </Suspense>
      )}
    </>
  );
}
