import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ClipboardList,
  Clock,
  Copy,
  Download,
  Lock,
  Plus,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  Button,
  Card,
  ConfirmModal,
  EmptyState,
  ErrorBanner,
  Field,
  Modal,
  PageHeader,
  SearchInput,
  TableSkeleton,
  inputClass,
} from '@/components/ui';
import { useToast } from '@/components/Toast';
import { useAuth } from '@/lib/auth';
import type { View } from '@/lib/types';
import type { NavigationContext } from '@/components/AppShell';
import type { MaterialAllocation, UnifiedProductionOrder } from '@/lib/types/database';
import { classNames, downloadCSV, getTodayDateString } from '@/lib/utils';
import { computeOrderFollowUpStats, normalizeFollowUpItems } from './follow-up/followUpUtils';
import type { FollowUpReadinessFilter } from './follow-up/followUpUtils';
import { AddItemModal } from './items/AddItemModal';
import { OrderPrintSheet, type OrderPrintJob } from './orders/OrderPrintSheet';
import { ComponentTrackerPanel } from './orders/ComponentTrackerPanel';
import { PendingBySupplierPanel } from './orders/PendingBySupplierPanel';
import { ReceiveAllocationModal } from './orders/ReceiveAllocationModal';
import { RecentlyInwardedPanel } from './orders/RecentlyInwardedPanel';
import { UnifiedOrderCard } from './orders/UnifiedOrderCard';
import {
  PRESET_SIZES,
  commitVariantTokens,
  hasPendingBottles,
  isServiceComponent,
  mapFailedBatchOrderLines,
  validateAndBuildBatchOrderPayloads,
  type BatchOrderLineDraft,
} from './orders/orderBomUtils';
import {
  buildUnifiedOrdersCsvRows,
  computeUnifiedOrderKpis,
  filterUnifiedOrders,
  type ComponentCategoryStatusFilter,
  type ContextualSectionId,
  type UnifiedOrderBomFilter,
  type UnifiedOrderStatusFilter,
} from './orders/orderContextualSections';
import { useUnifiedOrdersData, type AllocationDraftOverride } from './orders/useUnifiedOrdersData';

export type OrderBatchItem = BatchOrderLineDraft;

export type OrdersWorkspaceMode = 'orders' | 'by-component' | 'supplier-pending' | 'recent-inward';

const createEmptyBatchItem = (): OrderBatchItem => ({
  tempId: crypto.randomUUID(),
  product_name: '',
  total_qty: '',
  variants: [],
  variantInput: '',
  due_date: '',
  notes: '',
  status: 'idle',
});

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
  const { canPerform, canAccessView } = useAuth();
  const canEditOrders = canPerform('manage_orders');
  const canEditFollowUps = canPerform('manage_follow_ups');
  const canAllocateStockBom = canPerform('allocate_stock_bom');
  const canReverseAllocation = canPerform('revert_bom_allocation');
  const canManageClients = canPerform('manage_clients');
  const toast = useToast();

  const {
    orders,
    recentlyReceived,
    recentSourceFilter,
    setRecentSourceFilter,
    pendingVendorAllocations,
    orderReservedByItem,
    clients,
    suppliers,
    items,
    stages,
    loading,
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
  } = useUnifiedOrdersData(initialOrderId);

  // Active sub-workspace mode & supplier tracker filters (lifted for tab continuity)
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

  // Unified Order Filters & Focus Breadcrumb
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<UnifiedOrderStatusFilter>('all');
  const [selectedClientId, setSelectedClientId] = useState<string>(initialClientId || 'all');
  const [readinessFilter, setReadinessFilter] = useState<FollowUpReadinessFilter>('all');
  const [stepFilter, setStepFilter] = useState('all');
  const [bomFilter, setBomFilter] = useState<UnifiedOrderBomFilter>('all');
  const [showMobileSecondaryFilters, setShowMobileSecondaryFilters] = useState(false);
  const [focusedOrderId, setFocusedOrderId] = useState<string | null>(null);
  const [returnMode, setReturnMode] = useState<OrdersWorkspaceMode>('orders');
  const savedOrderFiltersRef = useRef<{
    searchQuery: string;
    statusFilter: UnifiedOrderStatusFilter;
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

  const printTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (printTimerRef.current !== null) {
        window.clearTimeout(printTimerRef.current);
      }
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
      setSearchQuery('');
      setStatusFilter('all');
      setSelectedClientId('all');
      setReadinessFilter('all');
      setStepFilter('all');
      setBomFilter('all');
      setExpandedOrderIds(new Set([initialOrderId]));
    } else if (initialClientId && initialClientId !== 'all') {
      setSearchQuery('');
      setStatusFilter('all');
      setReadinessFilter('all');
      setStepFilter('all');
      setBomFilter('all');
      setSelectedClientId(initialClientId);
      setBatchClientId(initialClientId);
    } else if (navKey !== undefined) {
      setSearchQuery('');
      setStatusFilter('all');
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

  const triggerPrint = useCallback((job: OrderPrintJob) => {
    setPrintJob(job);
    if (printTimerRef.current !== null) {
      window.clearTimeout(printTimerRef.current);
    }
    printTimerRef.current = window.setTimeout(() => {
      printTimerRef.current = null;
      window.print();
    }, 250);
  }, []);

  const clearFocusIsolation = useCallback(() => {
    setFocusedOrderId(null);
    setReturnMode('orders');
    savedOrderFiltersRef.current = null;
  }, []);

  const restoreSavedOrderFilters = useCallback(() => {
    const snap = savedOrderFiltersRef.current;
    if (snap) {
      setSearchQuery(snap.searchQuery);
      setStatusFilter(snap.statusFilter);
      setSelectedClientId(snap.selectedClientId);
      setReadinessFilter(snap.readinessFilter);
      setStepFilter(snap.stepFilter);
      setBomFilter(snap.bomFilter);
    }
    clearFocusIsolation();
  }, [clearFocusIsolation]);

  const handleModeSwitch = useCallback(
    (nextMode: OrdersWorkspaceMode) => {
      if (focusedOrderId !== null) {
        restoreSavedOrderFilters();
      }
      setActiveMode(nextMode);
    },
    [focusedOrderId, restoreSavedOrderFilters]
  );

  const handleFocusOrder = useCallback(
    (orderId: string) => {
      if (focusedOrderId === null) {
        savedOrderFiltersRef.current = {
          searchQuery,
          statusFilter,
          selectedClientId,
          readinessFilter,
          stepFilter,
          bomFilter,
        };
      }
      setReturnMode(activeMode);
      setFocusedOrderId(orderId);
      setActiveMode('orders');
      setSearchQuery('');
      setStatusFilter('all');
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
      bomFilter,
      focusedOrderId,
      hasInitializedExpansionRef,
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

  const handleRequestReceive = useCallback(
    (
      alloc: MaterialAllocation,
      order: UnifiedProductionOrder | null,
      drafts: AllocationDraftOverride | undefined,
      mode: 'initiate' | 'custom'
    ) => {
      if (
        isServiceComponent(alloc.component_name) &&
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
    [handleInitiateReceive, handleOpenCustomReceive]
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

  const today = getTodayDateString();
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
          o.follow_up_steps.some((s) => s.status === 'no')
      ).length,
    [orders]
  );

  const filteredOrders = useMemo(
    () =>
      filterUnifiedOrders(orders, {
        searchQuery,
        statusFilter,
        clientId: selectedClientId,
        readiness: readinessFilter,
        stepKey: stepFilter,
        bomFilter,
      }),
    [orders, searchQuery, statusFilter, selectedClientId, readinessFilter, stepFilter, bomFilter]
  );

  const focusedTargetOrder = useMemo(
    () => (focusedOrderId ? orders.find((o) => o.id === focusedOrderId) ?? null : null),
    [focusedOrderId, orders]
  );

  const displayedOrders = useMemo(
    () => (focusedTargetOrder ? [focusedTargetOrder] : filteredOrders),
    [focusedTargetOrder, filteredOrders]
  );

  const hasActiveFilters = Boolean(
    searchQuery.trim() ||
      statusFilter !== 'all' ||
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
    clearFocusIsolation();
    setSearchQuery('');
    setStatusFilter('all');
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
    if (batchItems.length === 0) {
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

  const openEditOrderModal = (order: UnifiedProductionOrder) => {
    setEditModalOrder(order);
    setEditProductName(order.product_name);
    setEditTotalQty(order.total_qty > 0 ? order.total_qty : 1);
    setEditDueDate(order.due_date || '');
    setEditVariants(Array.isArray(order.variants) ? order.variants.map((v) => String(v)) : []);
    setEditVariantInput('');
    setEditNotes(order.notes || '');
    setEditSyncPendingBomQty(false);
  };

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

    const finalVariants = commitVariantTokens(editVariants, editVariantInput);
    setSavingEdit(true);
    try {
      const ok = await handleUpdateOrder(editModalOrder.id, {
        product_name: trimmedName,
        total_qty: qty,
        due_date: editDueDate || null,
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

  return (
    <>
      <div
        className={classNames(
          'space-y-3',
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
                onClick={() => void loadData(false)}
                title="Refresh all order & inventory sync records"
              >
                <RefreshCw className="h-4 w-4" />
                <span>Refresh</span>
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

        {/* Compact Single-Row KPI Strip (scrolls above sticky dock) */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-2">
          <button
            type="button"
            onClick={() => {
              setActiveMode('orders');
              clearAllFilters();
            }}
            className={classNames(
              'text-left p-2 sm:px-3 sm:py-2 rounded-xl border bg-white shadow-2xs hover:border-slate-300 transition cursor-pointer flex items-center justify-between gap-2',
              activeMode === 'orders' && !hasActiveFilters && !focusedTargetOrder
                ? 'border-slate-400 ring-2 ring-slate-900/10'
                : 'border-slate-200'
            )}
          >
            <div className="min-w-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block truncate">
                Active Orders
              </span>
              <div className="flex items-baseline gap-1.5 mt-0.5">
                <span className="text-lg font-black text-slate-900 font-mono leading-none">
                  {kpis.activeOrders}
                </span>
                <span className="text-[10px] text-slate-500 truncate">In pipeline</span>
              </div>
            </div>
            <ClipboardList className="h-4 w-4 text-slate-400 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => {
              clearFocusIsolation();
              setActiveMode('orders');
              if (activeMode === 'orders' && readinessFilter === 'confirmed') {
                setReadinessFilter('all');
                return;
              }
              setSearchQuery('');
              setStatusFilter('all');
              setStepFilter('all');
              setReadinessFilter('confirmed');
              setBomFilter('all');
            }}
            className={classNames(
              'text-left p-2 sm:px-3 sm:py-2 rounded-xl border bg-white shadow-2xs hover:border-emerald-300 transition cursor-pointer flex items-center justify-between gap-2',
              activeMode === 'orders' && readinessFilter === 'confirmed'
                ? 'border-emerald-400 ring-2 ring-emerald-500/25'
                : 'border-slate-200'
            )}
          >
            <div className="min-w-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 block truncate">
                Confirmed
              </span>
              <div className="flex items-baseline gap-1.5 mt-0.5">
                <span className="text-lg font-black text-emerald-700 font-mono leading-none">
                  {kpis.confirmedOrders}
                </span>
                <span className="text-[10px] text-slate-500 truncate">Party approved</span>
              </div>
            </div>
            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => {
              clearFocusIsolation();
              setActiveMode('orders');
              if (activeMode === 'orders' && readinessFilter === 'blocked') {
                setReadinessFilter('all');
                return;
              }
              setSearchQuery('');
              setStatusFilter('all');
              setStepFilter('all');
              setReadinessFilter('blocked');
              setBomFilter('all');
            }}
            className={classNames(
              'text-left p-2 sm:px-3 sm:py-2 rounded-xl border bg-white shadow-2xs hover:border-rose-300 transition cursor-pointer flex items-center justify-between gap-2',
              activeMode === 'orders' && readinessFilter === 'blocked'
                ? 'border-rose-400 ring-2 ring-rose-500/25'
                : 'border-slate-200'
            )}
          >
            <div className="min-w-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-rose-700 block truncate">
                Blocked Steps
              </span>
              <div className="flex items-baseline gap-1.5 mt-0.5">
                <span className="text-lg font-black text-rose-700 font-mono leading-none">
                  {kpis.blockedStepsCount}
                </span>
                <span className="text-[10px] text-slate-500 truncate">
                  {blockedOrdersCount} {blockedOrdersCount === 1 ? 'order' : 'orders'}
                </span>
              </div>
            </div>
            <ShieldAlert className="h-4 w-4 text-rose-600 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => {
              clearFocusIsolation();
              setActiveMode('orders');
              if (activeMode === 'orders' && bomFilter === 'pending_bom') {
                setBomFilter('all');
                return;
              }
              setSearchQuery('');
              setStatusFilter('all');
              setStepFilter('all');
              setBomFilter('pending_bom');
              setReadinessFilter('all');
            }}
            className={classNames(
              'text-left p-2 sm:px-3 sm:py-2 rounded-xl border bg-white shadow-2xs hover:border-amber-300 transition cursor-pointer flex items-center justify-between gap-2',
              activeMode === 'orders' && bomFilter === 'pending_bom'
                ? 'border-amber-400 ring-2 ring-amber-500/25'
                : 'border-slate-200'
            )}
          >
            <div className="min-w-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-amber-700 block truncate">
                Pending Materials
              </span>
              <div className="flex items-baseline gap-1.5 mt-0.5">
                <span className="text-lg font-black text-amber-700 font-mono leading-none">
                  {kpis.pendingBomItems}
                </span>
                <span className="text-[10px] text-slate-500 truncate">Awaiting receipt</span>
              </div>
            </div>
            <Clock className="h-4 w-4 text-amber-600 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => {
              clearFocusIsolation();
              setSupplierSearchQuery('');
              setSupplierSelectedVendorId('all');
              setSupplierSelectedClientId('all');
              setSupplierUrgencyFilter('overdue');
              setSupplierUrgencyNonce((n) => n + 1);
              setSupplierExpansionNonce((n) => n + 1);
              setActiveMode('supplier-pending');
            }}
            className={classNames(
              'col-span-2 md:col-span-1 text-left p-2 sm:px-3 sm:py-2 rounded-xl border bg-white shadow-2xs hover:border-rose-300 transition cursor-pointer flex items-center justify-between gap-2',
              activeMode === 'supplier-pending'
                ? 'border-rose-400 ring-2 ring-rose-500/25'
                : 'border-slate-200'
            )}
          >
            <div className="min-w-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-600 block truncate">
                Overdue Vendor
              </span>
              <div className="flex items-baseline gap-1.5 mt-0.5">
                <span
                  className={classNames(
                    'text-lg font-black font-mono leading-none',
                    kpis.overdueVendorItems > 0 ? 'text-rose-600' : 'text-slate-900'
                  )}
                >
                  {kpis.overdueVendorItems}
                </span>
                <span className="text-[10px] text-slate-500 truncate">Supplier queue &rarr;</span>
              </div>
            </div>
            <AlertTriangle
              className={classNames(
                'h-4 w-4 shrink-0',
                kpis.overdueVendorItems > 0 ? 'text-rose-600' : 'text-slate-400'
              )}
            />
          </button>
        </div>

        {/* Sticky Dock: Mode Switcher + Primary Order Toolbar */}
        <div className="lg:sticky lg:top-16 lg:z-30 lg:bg-slate-50/95 lg:backdrop-blur-xs lg:py-1.5 space-y-2">
          <div className="min-w-0 w-full flex items-center justify-between gap-2">
            <div className="max-w-full overflow-x-auto scrollbar-none inline-flex flex-nowrap rounded-2xl border border-slate-200 bg-white p-1 shadow-2xs gap-1">
              <button
                type="button"
                onClick={() => handleModeSwitch('orders')}
                className={classNames(
                  'px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0',
                  activeMode === 'orders'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                )}
              >
                <span>By Order</span>
                <span
                  className={classNames(
                    'px-1.5 py-0.5 rounded-md font-mono text-[10px]',
                    activeMode === 'orders'
                      ? 'bg-slate-700 text-white'
                      : 'bg-slate-100 text-slate-700'
                  )}
                >
                  {orders.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleModeSwitch('by-component')}
                className={classNames(
                  'px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0',
                  activeMode === 'by-component'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                )}
              >
                <span>By Component</span>
              </button>

              <button
                type="button"
                onClick={() => handleModeSwitch('supplier-pending')}
                className={classNames(
                  'px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0',
                  activeMode === 'supplier-pending'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                )}
              >
                <span>By Supplier</span>
                <span
                  className={classNames(
                    'px-1.5 py-0.5 rounded-md font-mono text-[10px]',
                    kpis.overdueVendorItems > 0
                      ? 'bg-rose-600 text-white'
                      : activeMode === 'supplier-pending'
                      ? 'bg-slate-700 text-white'
                      : 'bg-amber-100 text-amber-800'
                  )}
                >
                  {pendingVendorAllocations.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleModeSwitch('recent-inward')}
                className={classNames(
                  'px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0',
                  activeMode === 'recent-inward'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                )}
              >
                <span>Recent Inward</span>
                <span
                  className={classNames(
                    'px-1.5 py-0.5 rounded-md font-mono text-[10px]',
                    activeMode === 'recent-inward'
                      ? 'bg-slate-700 text-white'
                      : 'bg-emerald-100 text-emerald-800'
                  )}
                >
                  {recentlyReceived.length}
                </span>
              </button>
            </div>
          </div>

          {!loading && activeMode === 'orders' && (
            <Card noPadding className="p-2 sm:p-2.5 bg-white/95 border border-slate-200/80 shadow-xs rounded-2xl space-y-2">
              <div className="flex flex-col lg:flex-row gap-2 lg:items-center lg:justify-between">
                <div className="flex-1 min-w-0 lg:max-w-lg flex items-center gap-2">
                  <SearchInput
                    value={searchQuery}
                    onChange={(val) => {
                      clearFocusIsolation();
                      setSearchQuery(val);
                    }}
                    className="max-w-none"
                    placeholder="Search Order #, product, client, material, or step note..."
                  />
                  <button
                    type="button"
                    onClick={() => setShowMobileSecondaryFilters((v) => !v)}
                    aria-expanded={showMobileSecondaryFilters}
                    className={classNames(
                      'lg:hidden inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs font-bold shrink-0 cursor-pointer transition min-h-[38px]',
                      showMobileSecondaryFilters || activeSecondaryFilterCount > 0
                        ? 'border-indigo-300 bg-indigo-50 text-indigo-700'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    )}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>More Filters{activeSecondaryFilterCount > 0 ? ` (${activeSecondaryFilterCount})` : ''}</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-0.5 text-xs font-semibold text-slate-600 gap-0.5">
                    <button
                      type="button"
                      className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                        statusFilter === 'all'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'hover:text-slate-900'
                      }`}
                      onClick={() => {
                        clearFocusIsolation();
                        setStatusFilter('all');
                      }}
                    >
                      {hasArchivedLoaded ? 'All Loaded' : 'All Active'} ({orders.length})
                    </button>
                    <button
                      type="button"
                      className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                        statusFilter === 'planning'
                          ? 'bg-white text-amber-700 shadow-sm'
                          : 'hover:text-slate-900'
                      }`}
                      onClick={() => {
                        clearFocusIsolation();
                        setStatusFilter('planning');
                      }}
                    >
                      Planning ({orders.filter((o) => o.status === 'planning').length})
                    </button>
                    <button
                      type="button"
                      className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                        statusFilter === 'in_progress'
                          ? 'bg-white text-emerald-700 shadow-sm'
                          : 'hover:text-slate-900'
                      }`}
                      onClick={() => {
                        clearFocusIsolation();
                        setStatusFilter('in_progress');
                      }}
                    >
                      In Progress ({orders.filter((o) => o.status === 'in_progress').length})
                    </button>
                    {hasCompletedLoaded && (
                      <button
                        type="button"
                        className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                          statusFilter === 'completed'
                            ? 'bg-white text-emerald-800 shadow-sm'
                            : 'hover:text-slate-900'
                        }`}
                        onClick={() => {
                          clearFocusIsolation();
                          setStatusFilter('completed');
                        }}
                      >
                        Completed ({orders.filter((o) => o.status === 'completed').length})
                      </button>
                    )}
                    {hasCancelledLoaded && (
                      <button
                        type="button"
                        className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                          statusFilter === 'cancelled'
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'hover:text-slate-900'
                        }`}
                        onClick={() => {
                          clearFocusIsolation();
                          setStatusFilter('cancelled');
                        }}
                      >
                        Cancelled ({orders.filter((o) => o.status === 'cancelled').length})
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-1 sm:border-l sm:border-slate-200 sm:pl-2">
                    <button
                      type="button"
                      className="text-xs text-slate-500 hover:text-slate-900 px-2 py-1 rounded hover:bg-slate-100 cursor-pointer font-medium"
                      onClick={() => expandOrders(displayedOrders.map((o) => o.id))}
                    >
                      Expand All
                    </button>
                    <button
                      type="button"
                      className="text-xs text-slate-500 hover:text-slate-900 px-2 py-1 rounded hover:bg-slate-100 cursor-pointer font-medium"
                      onClick={collapseAllOrders}
                    >
                      Collapse
                    </button>
                    <span className="text-[11px] font-mono font-semibold text-slate-500 px-1.5">
                      {displayedOrders.length} / {orders.length}
                    </span>
                  </div>
                </div>
              </div>

              {/* Integrated Secondary Filters Row */}
              <div
                className={classNames(
                  'border-t border-slate-100 pt-2 flex-wrap items-center gap-2 text-xs',
                  showMobileSecondaryFilters ? 'flex' : 'hidden lg:flex'
                )}
              >
                <select
                  className={`${inputClass} w-full sm:w-auto max-w-full sm:max-w-[210px] py-1 text-xs`}
                  value={selectedClientId}
                  onChange={(e) => {
                    clearFocusIsolation();
                    setSelectedClientId(e.target.value);
                  }}
                  aria-label="Filter by Client"
                >
                  <option value="all">All Clients ({clients.length})</option>
                  {sortedClients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {c.company_name ? `(${c.company_name})` : ''}
                    </option>
                  ))}
                </select>

                <select
                  className={`${inputClass} w-full sm:w-auto max-w-full sm:max-w-[200px] py-1 text-xs`}
                  value={readinessFilter}
                  onChange={(e) => {
                    clearFocusIsolation();
                    setReadinessFilter(e.target.value as FollowUpReadinessFilter);
                  }}
                  aria-label="Filter by Follow-Up Readiness"
                >
                  <option value="all">All Step States</option>
                  <option value="confirmed">Order Confirmed</option>
                  <option value="unconfirmed">Unconfirmed Party</option>
                  <option value="blocked">Has &quot;No&quot; Blockers</option>
                  <option value="pending">Pending Steps</option>
                  <option value="ready">All &quot;Yes&quot; Ready</option>
                </select>

                <select
                  className={`${inputClass} w-full sm:w-auto max-w-full sm:max-w-[210px] py-1 text-xs`}
                  value={stepFilter}
                  onChange={(e) => {
                    clearFocusIsolation();
                    setStepFilter(e.target.value);
                  }}
                  aria-label="Filter by Stalled Follow-Up Step"
                >
                  <option value="all">All Steps</option>
                  {normalizedStages.map((st) => (
                    <option key={st.id} value={st.step_key}>
                      Stalled: #{st.sort_order} {st.label}
                    </option>
                  ))}
                </select>

                <label
                  className={classNames(
                    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold cursor-pointer transition',
                    includeCompleted
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                      : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                  )}
                >
                  <input
                    type="checkbox"
                    checked={includeCompleted}
                    onChange={(e) => {
                      clearFocusIsolation();
                      setIncludeCompleted(e.target.checked);
                    }}
                    className="rounded border-slate-300 text-slate-900"
                  />
                  Include Completed
                </label>

                <label
                  className={classNames(
                    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold cursor-pointer transition',
                    includeCancelled
                      ? 'border-slate-400 bg-slate-200 text-slate-900'
                      : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                  )}
                >
                  <input
                    type="checkbox"
                    checked={includeCancelled}
                    onChange={(e) => {
                      clearFocusIsolation();
                      setIncludeCancelled(e.target.checked);
                    }}
                    className="rounded border-slate-300 text-slate-900"
                  />
                  Include Cancelled
                </label>

                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={clearAllFilters}
                    className="ml-auto text-xs font-semibold text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer"
                  >
                    Clear All Filters
                  </button>
                )}
              </div>
            </Card>
          )}
        </div>

        {error && (
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="flex-1">
              <ErrorBanner message={error} />
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => void loadData(false)}>
              Retry
            </Button>
          </div>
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

        {/* Workspace Mode Body */}
        {loading ? (
          <TableSkeleton rows={6} cols={5} />
        ) : activeMode === 'by-component' ? (
          <ComponentTrackerPanel
            orders={orders}
            clients={sortedClients}
            items={items}
            suppliers={suppliers}
            canEditOrders={canEditOrders}
            canEditFollowUps={canEditFollowUps}
            canAllocateStockBom={canAllocateStockBom}
            canReverseAllocation={canReverseAllocation}
            canAccessView={canAccessView}
            duplicatingAllocId={duplicatingAllocId}
            missingStickerStagesInDb={missingStickerStagesInDb}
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
            onDeleteAllocationRow={handleDeleteAllocationRow}
            onAddBatchDetail={handleAddBatchDetail}
            onUpdateBatchDetail={handleUpdateBatchDetail}
            onDeleteBatchDetail={handleDeleteBatchDetail}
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
            onOpenNewSkuModal={setSkuTargetAllocation}
            onInitFollowUpSteps={handleInitFollowUpSteps}
          />
        ) : activeMode === 'supplier-pending' ? (
          <PendingBySupplierPanel
            items={pendingVendorAllocations}
            suppliers={suppliers}
            clients={sortedClients}
            itemsCatalog={items}
            canEditOrders={canEditOrders}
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
            onItemsCreated={registerCreatedItems}
            onPrintVendorSheet={(groups, totalPendingCount) =>
              triggerPrint({ mode: 'vendor_pending', groups, totalPendingCount })
            }
          />
        ) : activeMode === 'recent-inward' ? (
          <RecentlyInwardedPanel
            items={recentlyReceived}
            sourceFilter={recentSourceFilter}
            onSourceFilterChange={setRecentSourceFilter}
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
            {/* Active Filter Chips (always visible on mobile & desktop when filters active) */}
            {hasActiveFilters && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {searchQuery.trim() && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="inline-flex items-center gap-1 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 px-2.5 py-0.5 font-bold hover:bg-indigo-100 transition cursor-pointer"
                  >
                    <span>Search: &ldquo;{searchQuery.trim()}&rdquo;</span>
                    <X className="h-3 w-3" />
                  </button>
                )}
                {statusFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setStatusFilter('all')}
                    className="inline-flex items-center gap-1 rounded-full bg-slate-200 text-slate-800 border border-slate-300 px-2.5 py-0.5 font-bold hover:bg-slate-300 transition cursor-pointer"
                  >
                    <span>Status: {statusFilter.replace('_', ' ')}</span>
                    <X className="h-3 w-3" />
                  </button>
                )}
                {selectedClientId !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setSelectedClientId('all')}
                    className="inline-flex items-center gap-1 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 px-2.5 py-0.5 font-bold hover:bg-indigo-100 transition cursor-pointer"
                  >
                    <span>
                      Client: {clients.find((c) => c.id === selectedClientId)?.name || 'Selected'}
                    </span>
                    <X className="h-3 w-3" />
                  </button>
                )}
                {readinessFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setReadinessFilter('all')}
                    className="inline-flex items-center gap-1 rounded-full bg-rose-50 text-rose-800 border border-rose-200 px-2.5 py-0.5 font-bold hover:bg-rose-100 transition cursor-pointer"
                  >
                    <span>Readiness: {readinessFilter}</span>
                    <X className="h-3 w-3" />
                  </button>
                )}
                {stepFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setStepFilter('all')}
                    className="inline-flex items-center gap-1 rounded-full bg-slate-100 text-slate-800 border border-slate-300 px-2.5 py-0.5 font-bold hover:bg-slate-200 transition cursor-pointer"
                  >
                    <span>
                      Stalled: {normalizedStages.find((s) => s.step_key === stepFilter)?.label || stepFilter}
                    </span>
                    <X className="h-3 w-3" />
                  </button>
                )}
                {bomFilter === 'pending_bom' && (
                  <button
                    type="button"
                    onClick={() => setBomFilter('all')}
                    className="inline-flex items-center gap-1 rounded-full bg-amber-100 text-amber-800 border border-amber-300 px-2.5 py-0.5 font-bold hover:bg-amber-200 transition cursor-pointer"
                    title="Clear Pending Materials filter"
                  >
                    <span>Pending Materials Only</span>
                    <X className="h-3 w-3" />
                  </button>
                )}
                {includeCompleted && (
                  <button
                    type="button"
                    onClick={() => setIncludeCompleted(false)}
                    className="inline-flex items-center gap-1 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 px-2.5 py-0.5 font-bold hover:bg-emerald-100 transition cursor-pointer"
                  >
                    <span>Including Completed</span>
                    <X className="h-3 w-3" />
                  </button>
                )}
                {includeCancelled && (
                  <button
                    type="button"
                    onClick={() => setIncludeCancelled(false)}
                    className="inline-flex items-center gap-1 rounded-full bg-slate-100 text-slate-700 border border-slate-300 px-2.5 py-0.5 font-bold hover:bg-slate-200 transition cursor-pointer"
                  >
                    <span>Including Cancelled</span>
                    <X className="h-3 w-3" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="lg:hidden ml-auto font-semibold text-indigo-600 hover:underline cursor-pointer"
                >
                  Clear All
                </button>
              </div>
            )}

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
            ) : (
              <div className="space-y-3">
                {displayedOrders.map((order) => (
                  <UnifiedOrderCard
                    key={order.id}
                    order={order}
                    isExpanded={expandedOrderIds.has(order.id)}
                    items={items}
                    suppliers={suppliers}
                    canEditOrders={canEditOrders}
                    canEditFollowUps={canEditFollowUps}
                    canAllocateStockBom={canAllocateStockBom}
                    canReverseAllocation={canReverseAllocation}
                    canAccessView={canAccessView}
                    duplicatingAllocId={duplicatingAllocId}
                    onToggleExpand={toggleOrderExpand}
                    onViewChange={onViewChange}
                    onStepStatusChange={handleStepStatusChange}
                    onStepMessageSave={handleStepMessageSave}
                    onAllocationFieldChange={handleAllocationFieldChange}
                    onDuplicateAllocationRow={handleDuplicateAllocationRow}
                    onAddCustomRow={handleAddCustomAllocationRow}
                    onDeleteAllocationRow={handleDeleteAllocationRow}
                    onAddBatchDetail={handleAddBatchDetail}
                    onUpdateBatchDetail={handleUpdateBatchDetail}
                    onDeleteBatchDetail={handleDeleteBatchDetail}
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
                        orderNo: order.order_no,
                      })
                    }
                    onOpenNewSkuModal={setSkuTargetAllocation}
                    onCopySummary={handleCopySummary}
                    onPrintOrder={(targetOrder, mode) =>
                      triggerPrint({ mode, order: targetOrder })
                    }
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

        {/* CREATE MULTI-ORDER BATCH MODAL */}
        <Modal
          isOpen={showCreateModal}
          onClose={() => setShowCreateModal(false)}
          loading={creatingBatch}
          title={
            batchItems.length === 1
              ? 'Create Production Order'
              : `Create ${batchItems.length} Production Orders`
          }
          maxWidthClass="max-w-4xl"
        >
          <p className="text-xs text-slate-500 -mt-2 mb-4">
            Configure one or more product orders under a single client. Each order automatically
            creates material rows and follow-up steps.
          </p>

          <form onSubmit={handleCreateBatchOrderSubmit} className="space-y-4">
            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                <label
                  htmlFor="batch-client-select"
                  className="text-xs font-bold text-slate-700 uppercase tracking-wider"
                >
                  Select Client <span className="text-rose-500">*</span>
                </label>
                {canManageClients && (
                  <button
                    type="button"
                    className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 flex items-center gap-1 hover:underline cursor-pointer min-h-[36px] sm:min-h-0"
                    onClick={() => {
                      setQuickClientName('');
                      setQuickClientCompany('');
                      setQuickClientPhone('');
                      setQuickClientEmail('');
                      setQuickClientPref('');
                      setShowQuickClientModal(true);
                    }}
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    + Quick Add Client
                  </button>
                )}
              </div>
              <select
                id="batch-client-select"
                className={inputClass}
                value={batchClientId}
                onChange={(e) => setBatchClientId(e.target.value)}
                required
              >
                <option value="">-- Choose Client --</option>
                {sortedClients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} {c.company_name ? `(${c.company_name})` : ''}
                    {c.status === 'inactive' ? ' [Inactive]' : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  Order Batch Lines ({batchItems.length})
                </h4>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-slate-500">
                    Each line creates an order with materials &amp; follow-up checkpoints
                  </span>
                  {(batchItems.length > 1 ||
                    batchItems.some(
                      (it) =>
                        it.product_name.trim() ||
                        it.total_qty !== '' ||
                        it.variants.length > 0 ||
                        it.due_date ||
                        it.notes.trim()
                    )) && (
                    <button
                      type="button"
                      disabled={creatingBatch}
                      onClick={() => setBatchItems([createEmptyBatchItem()])}
                      className="text-xs font-semibold text-slate-500 hover:text-rose-600 hover:underline cursor-pointer disabled:opacity-50"
                    >
                      Reset Form
                    </button>
                  )}
                </div>
              </div>

                  {batchItems.map((item, idx) => (
                    <div
                      key={item.tempId}
                      className="bg-white p-4 rounded-xl border border-slate-200/90 shadow-2xs space-y-3"
                    >
                      <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 px-2.5 py-0.5 rounded-lg">
                            Line #{idx + 1}
                          </span>
                          {item.error && (
                            <span className="inline-flex items-center gap-1 text-xs text-rose-600 font-semibold bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-md">
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                              {item.error}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              const next = [...batchItems];
                              next.splice(idx + 1, 0, {
                                ...item,
                                tempId: crypto.randomUUID(),
                                variants: [...item.variants],
                                variantInput: '',
                                status: 'idle',
                                error: undefined,
                              });
                              setBatchItems(next);
                            }}
                          >
                            <Copy className="h-3.5 w-3.5" />
                            Duplicate
                          </Button>
                          {batchItems.length > 1 && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="text-rose-600 hover:text-rose-700 hover:bg-rose-50"
                              onClick={() =>
                                setBatchItems(batchItems.filter((_, i) => i !== idx))
                              }
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Remove
                            </Button>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <div className="md:col-span-2">
                          <Field label="Product Name" required>
                            <input
                              type="text"
                              className={inputClass}
                              placeholder="e.g. Royal Oud Extrait de Parfum"
                              value={item.product_name}
                              onChange={(e) =>
                                setBatchItems((prev) =>
                                  prev.map((it, i) =>
                                    i === idx ? { ...it, product_name: e.target.value } : it
                                  )
                                )
                              }
                              required
                            />
                          </Field>
                        </div>

                        <div>
                          <Field label="Total Units" required>
                            <input
                              type="number"
                              min="1"
                              step="1"
                              className={inputClass}
                              placeholder="e.g. 5000"
                              value={item.total_qty}
                              onChange={(e) =>
                                setBatchItems((prev) =>
                                  prev.map((it, i) =>
                                    i === idx
                                      ? {
                                          ...it,
                                          total_qty: e.target.value
                                            ? parseInt(e.target.value, 10)
                                            : '',
                                        }
                                      : it
                                  )
                                )
                              }
                              required
                            />
                          </Field>
                        </div>
                      </div>

                      <div>
                        <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                          <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                            Bottle Sizes / Variants
                          </label>
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="text-[11px] text-slate-400">Quick Add:</span>
                            {PRESET_SIZES.map((sz) => (
                              <button
                                key={sz}
                                type="button"
                                onClick={() =>
                                  setBatchItems((prev) =>
                                    prev.map((it, i) =>
                                      i === idx && !it.variants.includes(sz)
                                        ? { ...it, variants: [...it.variants, sz] }
                                        : it
                                    )
                                  )
                                }
                                className="text-[11px] px-1.5 py-0.5 rounded bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 text-slate-600 border border-slate-200 transition cursor-pointer"
                              >
                                + {sz}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="flex gap-2">
                          <input
                            type="text"
                            className={inputClass}
                            placeholder="Type variant and press Enter or comma (e.g. 30ml, 50ml)"
                            value={item.variantInput}
                            onChange={(e) =>
                              setBatchItems((prev) =>
                                prev.map((it, i) =>
                                  i === idx ? { ...it, variantInput: e.target.value } : it
                                )
                              )
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ',') {
                                e.preventDefault();
                                commitBatchItemVariants(idx);
                              }
                            }}
                          />
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => commitBatchItemVariants(idx)}
                          >
                            Add
                          </Button>
                        </div>

                        {item.variants.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 mt-2">
                            {item.variants.map((v) => (
                              <span
                                key={v}
                                className="inline-flex items-center gap-1 text-xs font-semibold bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded-lg border border-indigo-200"
                              >
                                {v}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setBatchItems((prev) =>
                                      prev.map((it, i) =>
                                        i === idx
                                          ? {
                                              ...it,
                                              variants: it.variants.filter((vr) => vr !== v),
                                            }
                                          : it
                                      )
                                    )
                                  }
                                  className="hover:text-rose-600 cursor-pointer"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <Field label="Target Due Date">
                          <input
                            type="date"
                            className={inputClass}
                            value={item.due_date}
                            onChange={(e) =>
                              setBatchItems((prev) =>
                                prev.map((it, i) =>
                                  i === idx ? { ...it, due_date: e.target.value } : it
                                )
                              )
                            }
                          />
                        </Field>
                        <Field label="Production Notes">
                          <input
                            type="text"
                            className={inputClass}
                            placeholder="Packaging guidelines, special bottling..."
                            value={item.notes}
                            onChange={(e) =>
                              setBatchItems((prev) =>
                                prev.map((it, i) =>
                                  i === idx ? { ...it, notes: e.target.value } : it
                                )
                              )
                            }
                          />
                        </Field>
                      </div>
                    </div>
                  ))}

                  <button
                    type="button"
                    onClick={() => setBatchItems((prev) => [...prev, createEmptyBatchItem()])}
                    className="w-full py-3 border-2 border-dashed border-indigo-200 hover:border-indigo-400 bg-white hover:bg-indigo-50/50 text-indigo-700 font-semibold rounded-xl text-sm flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    <Plus className="h-4 w-4" />
                    + Add Another Order Line
                  </button>
                </div>

                <div className="pt-4 border-t border-slate-100 bg-white flex flex-col sm:flex-row items-center justify-between gap-3">
                  <div className="text-xs text-slate-600">
                    <span className="font-bold text-slate-800">
                      {batchItems.length} Order{batchItems.length > 1 ? 's' : ''}
                    </span>{' '}
                    to Create &bull; Total Volume:{' '}
                    <span className="font-mono font-bold text-slate-900">
                      {batchItems
                        .reduce(
                          (acc, itm) =>
                            acc + (typeof itm.total_qty === 'number' && Number.isFinite(itm.total_qty) ? itm.total_qty : 0),
                          0
                        )
                        .toLocaleString()}
                    </span>{' '}
                    Units
                  </div>

                  <div className="flex items-center gap-2.5 w-full sm:w-auto justify-end">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => setShowCreateModal(false)}
                      disabled={creatingBatch}
                    >
                      Cancel
                    </Button>
                    <Button type="submit" variant="primary" loading={creatingBatch}>
                      {creatingBatch && batchProgress
                        ? `Creating Order ${batchProgress.current} of ${batchProgress.total}...`
                        : batchItems.length === 1
                        ? 'Create Production Order'
                        : `Create ${batchItems.length} Production Orders`}
                    </Button>
                  </div>
                </div>
          </form>
        </Modal>

        {/* QUICK ADD CLIENT MODAL */}
        <Modal
          isOpen={showQuickClientModal}
          onClose={() => setShowQuickClientModal(false)}
          loading={creatingClient}
          title="Quick Add Client"
          maxWidthClass="max-w-md"
          zIndexClass="z-[70]"
        >
          <p className="text-xs text-slate-500 -mt-2 mb-3">
            Add client without leaving order creation
          </p>
          <form onSubmit={handleCreateQuickClientSubmit} className="space-y-3.5">
            <Field label="Client Name" required>
              <input
                type="text"
                className={inputClass}
                placeholder="e.g. John Doe"
                value={quickClientName}
                onChange={(e) => setQuickClientName(e.target.value)}
                required
                autoFocus
              />
            </Field>
            <Field label="Company / Brand Name">
              <input
                type="text"
                className={inputClass}
                placeholder="e.g. Maison de Luxe"
                value={quickClientCompany}
                onChange={(e) => setQuickClientCompany(e.target.value)}
              />
            </Field>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Phone">
                <input
                  type="tel"
                  className={inputClass}
                  placeholder="+91 98765 43210"
                  value={quickClientPhone}
                  onChange={(e) => setQuickClientPhone(e.target.value)}
                />
              </Field>
              <Field label="Email">
                <input
                  type="email"
                  className={inputClass}
                  placeholder="contact@brand.com"
                  value={quickClientEmail}
                  onChange={(e) => setQuickClientEmail(e.target.value)}
                />
              </Field>
            </div>
            <Field label="Packaging Preferences">
              <input
                type="text"
                className={inputClass}
                placeholder="e.g. Gold caps, velvet box lining"
                value={quickClientPref}
                onChange={(e) => setQuickClientPref(e.target.value)}
              />
            </Field>

            <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={creatingClient}
                onClick={() => setShowQuickClientModal(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" loading={creatingClient}>
                Save &amp; Select
              </Button>
            </div>
          </form>
        </Modal>

        {/* EDIT PRODUCTION ORDER MODAL */}
        <Modal
          isOpen={Boolean(editModalOrder)}
          onClose={() => setEditModalOrder(null)}
          loading={savingEdit}
          title={editModalOrder ? `Edit Order ${editModalOrder.order_no}` : 'Edit Order'}
          maxWidthClass="max-w-lg"
        >
          {editModalOrder && (
            <form onSubmit={handleSaveEditOrder} className="space-y-4">
              <div className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-600">
                Client: <strong className="text-slate-900">{editModalOrder.client?.name || 'Client'}</strong>
                <span className="mx-1.5 text-slate-400">&bull;</span>
                Editing header preserves individual material quantities.
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <Field label="Product Name" required>
                    <input
                      type="text"
                      className={inputClass}
                      value={editProductName}
                      onChange={(e) => setEditProductName(e.target.value)}
                      required
                    />
                  </Field>
                </div>
                <Field label="Total Units" required>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    className={inputClass}
                    value={editTotalQty}
                    onChange={(e) =>
                      setEditTotalQty(e.target.value ? parseInt(e.target.value, 10) : '')
                    }
                    required
                  />
                </Field>
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                  <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Bottle Sizes / Variants
                  </label>
                  <div className="flex flex-wrap items-center gap-1">
                    {PRESET_SIZES.map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        onClick={() =>
                          setEditVariants((prev) => (prev.includes(sz) ? prev : [...prev, sz]))
                        }
                        className="text-[11px] px-1.5 py-0.5 rounded bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 text-slate-600 border border-slate-200 transition cursor-pointer"
                      >
                        + {sz}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    className={inputClass}
                    placeholder="Type variant and press Enter or comma"
                    value={editVariantInput}
                    onChange={(e) => setEditVariantInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ',') {
                        e.preventDefault();
                        setEditVariants((prev) => commitVariantTokens(prev, editVariantInput));
                        setEditVariantInput('');
                      }
                    }}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setEditVariants((prev) => commitVariantTokens(prev, editVariantInput));
                      setEditVariantInput('');
                    }}
                  >
                    Add
                  </Button>
                </div>
                {editVariants.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {editVariants.map((v) => (
                      <span
                        key={v}
                        className="inline-flex items-center gap-1 text-xs font-semibold bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded-lg border border-indigo-200"
                      >
                        {v}
                        <button
                          type="button"
                          onClick={() =>
                            setEditVariants((prev) => prev.filter((vr) => vr !== v))
                          }
                          className="hover:text-rose-600 cursor-pointer"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="Target Due Date">
                  <input
                    type="date"
                    className={inputClass}
                    value={editDueDate}
                    onChange={(e) => setEditDueDate(e.target.value)}
                  />
                </Field>
                <Field label="Production Notes">
                  <input
                    type="text"
                    className={inputClass}
                    placeholder="Packaging guidelines, special bottling..."
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                  />
                </Field>
              </div>

              <label className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editSyncPendingBomQty}
                  onChange={(e) => setEditSyncPendingBomQty(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-indigo-600"
                />
                <span>
                  <strong className="text-slate-900">Sync pending material quantities</strong> to the
                  updated Total Units (already-received material rows remain untouched)
                </span>
              </label>

              <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={savingEdit}
                  onClick={() => setEditModalOrder(null)}
                >
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm" loading={savingEdit}>
                  Save Changes
                </Button>
              </div>
            </form>
          )}
        </Modal>

        {/* RECEIVE / LINK SKU MODAL */}
        <ReceiveAllocationModal
          target={receiveModalTarget}
          itemsCatalog={items}
          suppliers={suppliers}
          orderReservedByItem={orderReservedByItem}
          onClose={() => setReceiveModalTarget(null)}
          onItemsCreated={registerCreatedItems}
          onConfirm={async (opts) => {
            if (!receiveModalTarget) return false;
            return executeReceiveAllocation(
              receiveModalTarget.alloc,
              receiveModalTarget.order,
              opts
            );
          }}
        />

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

        {/* FINISHING SERVICE WHILE BOTTLES PENDING WARNING (OD-03) */}
        {finishingConfirmTarget && (
          <ConfirmModal
            isOpen={Boolean(finishingConfirmTarget)}
            title={`Mark ${finishingConfirmTarget.alloc.component_name} Done Early?`}
            message={`The "Bottles" material line on ${
              finishingConfirmTarget.order?.order_no || 'this order'
            } is still pending intake.\n\nFinishing services (${finishingConfirmTarget.alloc.component_name}) normally process the order's inwarded bottles. Do you still want to proceed?`}
            confirmText="Yes, Proceed Anyway"
            variant="warning"
            onConfirm={() => {
              const target = finishingConfirmTarget;
              setFinishingConfirmTarget(null);
              if (target.mode === 'initiate') {
                void handleInitiateReceive(target.alloc, target.order, target.drafts);
              } else {
                void handleOpenCustomReceive(target.alloc, target.order, target.drafts);
              }
            }}
            onClose={() => setFinishingConfirmTarget(null)}
          />
        )}

        {/* COMPLETE ORDER CONFIRMATION */}
        {completeModalOrder && (() => {
          const pendingBomCount = completeModalOrder.material_allocations.filter(
            (a) => a.status === 'pending'
          ).length;
          const fStats = computeOrderFollowUpStats(completeModalOrder.follow_up_steps);
          const warnings: string[] = [];
          if (pendingBomCount > 0) {
            warnings.push(`${pendingBomCount} material(s) are still pending receipt`);
          }
          if (fStats.noCount > 0) {
            warnings.push(`${fStats.noCount} follow-up checkpoint(s) are blocked ("No")`);
          }
          if (fStats.totalSteps > 0 && !fStats.isConfirmed) {
            warnings.push('client Order Confirmation is not yet marked "Yes"');
          }
          if (fStats.pendingCount > 0) {
            warnings.push(`${fStats.pendingCount} follow-up checkpoint(s) are still pending`);
          }

          return (
            <ConfirmModal
              isOpen={Boolean(completeModalOrder)}
              title={`Complete Order ${completeModalOrder.order_no}?`}
              message={
                warnings.length > 0
                  ? `Warning: ${warnings.join('; ')}.\n\nAre you sure you want to finalize this order and archive it to Order History?`
                  : `All materials and follow-up steps are complete! Completing this order will record completion time and move it to Order History.`
              }
              confirmText={completing ? 'Completing...' : 'Yes, Complete Order'}
              loading={completing}
              variant={warnings.length > 0 ? 'warning' : 'primary'}
              onConfirm={() => void handleConfirmComplete()}
              onClose={() => setCompleteModalOrder(null)}
            />
          );
        })()}

        {/* CANCEL ORDER CONFIRMATION */}
        {cancelModalOrder && (
          <ConfirmModal
            isOpen={Boolean(cancelModalOrder)}
            title={`Cancel Order ${cancelModalOrder.order_no}?`}
            message={
              cancelModalOrder.material_allocations.some((a) => a.status === 'received')
                ? `Cancelling "${cancelModalOrder.product_name}" will archive it as Cancelled (read-only).\n\nNote: ${
                    cancelModalOrder.material_allocations.filter((a) => a.status === 'received')
                      .length
                  } component(s) have already been marked received and will remain in your inventory ledger unless reverted first.`
                : `Cancelling "${cancelModalOrder.product_name}" will archive this order as Cancelled (read-only). You can reopen it later if needed.`
            }
            confirmText={cancelling ? 'Cancelling...' : 'Yes, Cancel Order'}
            loading={cancelling}
            variant="warning"
            onConfirm={() => void handleConfirmCancel()}
            onClose={() => setCancelModalOrder(null)}
          />
        )}

        {/* REOPEN ORDER CONFIRMATION */}
        {reopenModalOrder && (
          <ConfirmModal
            isOpen={Boolean(reopenModalOrder)}
            title={`Reopen Order ${reopenModalOrder.order_no}?`}
            message={`This will restore "${reopenModalOrder.product_name}" back to active production status based on its material and batch progress.`}
            confirmText={reopening ? 'Reopening...' : 'Yes, Reopen Order'}
            loading={reopening}
            variant="warning"
            onConfirm={() => void handleConfirmReopen()}
            onClose={() => setReopenModalOrder(null)}
          />
        )}

        {/* REPEAT ORDER CONFIRMATION */}
        {repeatModalOrder && (
          <ConfirmModal
            isOpen={Boolean(repeatModalOrder)}
            title={`Repeat Order ${repeatModalOrder.order_no}?`}
            message={`This will clone "${repeatModalOrder.product_name}" for "${
              repeatModalOrder.client?.name || 'Client'
            }" into a new pending production order with all material lines reset to pending.`}
            confirmText={repeating ? 'Cloning Order...' : 'Yes, Repeat Order'}
            loading={repeating}
            variant="primary"
            onConfirm={() => void handleConfirmRepeat()}
            onClose={() => setRepeatModalOrder(null)}
          />
        )}

        {/* REVERT ALLOCATION CONFIRMATION */}
        {revertModalTarget && (
          <ConfirmModal
            isOpen={Boolean(revertModalTarget)}
            title={`Revert ${revertModalTarget.alloc.component_name}?`}
            message={`Are you sure you want to revert "${revertModalTarget.alloc.component_name}"${
              revertModalTarget.orderNo ? ` on ${revertModalTarget.orderNo}` : ''
            } back to pending?\n\nAny linked unconsumed inward batch or stock receipt created by this intake will be deleted or unlinked from the ledger.`}
            confirmText={reverting ? 'Reverting...' : 'Yes, Revert to Pending'}
            loading={reverting}
            variant="warning"
            onConfirm={() => void handleConfirmRevert()}
            onClose={() => setRevertModalTarget(null)}
          />
        )}

        {/* DELETE ORDER CONFIRMATION */}
        {deleteModalOrder && (() => {
          const receivedProtectionCount = deleteModalOrder.material_allocations.filter(
            (a) => a.status === 'received' || Boolean(a.inward_batch_id || a.receipt_id)
          ).length;
          const isProtectedByReceived = receivedProtectionCount > 0;

          return (
            <ConfirmModal
              isOpen={Boolean(deleteModalOrder)}
              title={
                isProtectedByReceived
                  ? `Cannot Delete ${deleteModalOrder.order_no} Directly`
                  : `Delete Production Order ${deleteModalOrder.order_no}?`
              }
              message={
                isProtectedByReceived
                  ? `${receivedProtectionCount} material(s) on "${deleteModalOrder.product_name}" have already been received into inventory.\n\nTo protect inventory ledger integrity, orders with received materials cannot be cascade-deleted. Either revert all received materials first, or Cancel this order instead to archive it cleanly.`
                  : `Are you sure you want to permanently delete order "${deleteModalOrder.product_name}" for client "${
                      deleteModalOrder.client?.name || 'Client'
                    }" (${deleteModalOrder.total_qty.toLocaleString()} units)?\n\nAll pending material allocations and follow-up records will be permanently deleted via cascade.`
              }
              confirmText={
                isProtectedByReceived
                  ? deleteModalOrder.status === 'cancelled'
                    ? 'Close'
                    : 'Cancel Order Instead'
                  : deleting
                  ? 'Deleting...'
                  : 'Delete Order'
              }
              loading={deleting}
              variant={isProtectedByReceived ? 'warning' : 'danger'}
              onConfirm={() => {
                if (isProtectedByReceived) {
                  const target = deleteModalOrder;
                  setDeleteModalOrder(null);
                  if (target.status !== 'cancelled') {
                    setCancelModalOrder(target);
                  }
                  return;
                }
                void handleConfirmDelete();
              }}
              onClose={() => setDeleteModalOrder(null)}
            />
          );
        })()}
      </div>

      {/* Sibling Print Sheet (Outside print:hidden wrapper) */}
      <OrderPrintSheet printJob={printJob} suppliers={suppliers} items={items} />
    </>
  );
}
