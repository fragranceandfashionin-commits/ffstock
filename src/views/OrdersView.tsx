import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Clock,
  Copy,
  Download,
  Lock,
  Plus,
  RefreshCw,
  ShieldAlert,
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
  type UnifiedOrderBomFilter,
  type UnifiedOrderStatusFilter,
} from './orders/orderContextualSections';
import { useUnifiedOrdersData, type AllocationDraftOverride } from './orders/useUnifiedOrdersData';

export type OrderBatchItem = BatchOrderLineDraft;

export type OrdersWorkspaceMode = 'orders' | 'supplier-pending' | 'recent-inward';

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

  // Active sub-workspace mode & supplier urgency deep-link
  const [activeMode, setActiveMode] = useState<OrdersWorkspaceMode>(
    initialOrdersMode ?? 'orders'
  );
  const [supplierUrgencyFilter, setSupplierUrgencyFilter] = useState<
    'all' | 'overdue' | 'upcoming' | 'no_timeline'
  >('all');
  const [supplierUrgencyNonce, setSupplierUrgencyNonce] = useState(0);

  // Unified Order Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<UnifiedOrderStatusFilter>('all');
  const [selectedClientId, setSelectedClientId] = useState<string>(initialClientId || 'all');
  const [readinessFilter, setReadinessFilter] = useState<FollowUpReadinessFilter>('all');
  const [stepFilter, setStepFilter] = useState('all');
  const [bomFilter, setBomFilter] = useState<UnifiedOrderBomFilter>('all');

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

  // Sync navigation context on navKey / initial props
  useEffect(() => {
    setActiveMode(initialOrdersMode ?? 'orders');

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
  }, [initialOrdersMode, initialOrderId, initialClientId, navKey, hasInitializedExpansionRef, setExpandedOrderIds]);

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

  const handleFocusOrder = useCallback(
    (orderId: string) => {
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
    [hasInitializedExpansionRef, setExpandedOrderIds, setPinnedOrderId]
  );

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
  const kpis = useMemo(() => computeUnifiedOrderKpis(orders, today), [orders, today]);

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

  const hasActiveFilters = Boolean(
    searchQuery.trim() ||
      statusFilter !== 'all' ||
      selectedClientId !== 'all' ||
      readinessFilter !== 'all' ||
      stepFilter !== 'all' ||
      bomFilter !== 'all'
  );

  const clearAllFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
    setSelectedClientId('all');
    setReadinessFilter('all');
    setStepFilter('all');
    setBomFilter('all');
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
            ? `Order ${succeeded[0].order_no} created with BOM components & follow-up checkpoints!`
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
          'mx-auto max-w-7xl px-4 sm:px-6 py-6 space-y-6',
          printJob ? 'print:hidden' : undefined
        )}
      >
        <PageHeader
          title="Orders & Procurement Hub"
          subtitle="Manage active production orders, contextual component follow-ups, supplier deliveries, and direct inventory inwarding in one place."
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

        {/* Segmented Workspace Mode Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex flex-wrap rounded-2xl border border-slate-200 bg-white p-1 shadow-2xs gap-1">
            <button
              type="button"
              onClick={() => setActiveMode('orders')}
              className={classNames(
                'px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer inline-flex items-center gap-2',
                activeMode === 'orders'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              )}
            >
              <span>Orders &amp; Follow-Ups</span>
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
              onClick={() => setActiveMode('supplier-pending')}
              className={classNames(
                'px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer inline-flex items-center gap-2',
                activeMode === 'supplier-pending'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              )}
            >
              <span>Pending by Supplier</span>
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
              onClick={() => setActiveMode('recent-inward')}
              className={classNames(
                'px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer inline-flex items-center gap-2',
                activeMode === 'recent-inward'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              )}
            >
              <span>Recently Inwarded</span>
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

        {/* Active-Only 5-Card KPI Strip */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
          <button
            type="button"
            onClick={() => {
              setActiveMode('orders');
              clearAllFilters();
            }}
            className={classNames(
              'text-left p-4 rounded-2xl border bg-white shadow-2xs hover:border-slate-300 transition cursor-pointer',
              activeMode === 'orders' && !hasActiveFilters
                ? 'border-slate-400 ring-2 ring-slate-900/10'
                : 'border-slate-200'
            )}
          >
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <span>Active Orders</span>
              <ClipboardList className="h-4 w-4 text-slate-400" />
            </div>
            <p className="mt-1.5 text-2xl font-black text-slate-900 font-mono">
              {kpis.activeOrders}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">Planning &amp; In Progress</p>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveMode('orders');
              setSearchQuery('');
              setStatusFilter('all');
              setSelectedClientId('all');
              setStepFilter('all');
              setReadinessFilter('confirmed');
              setBomFilter('all');
            }}
            className={classNames(
              'text-left p-4 rounded-2xl border bg-white shadow-2xs hover:border-emerald-300 transition cursor-pointer',
              activeMode === 'orders' && readinessFilter === 'confirmed'
                ? 'border-emerald-400 ring-2 ring-emerald-500/25'
                : 'border-slate-200'
            )}
          >
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-emerald-700">
              <span>Order Confirmed</span>
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            </div>
            <p className="mt-1.5 text-2xl font-black text-emerald-700 font-mono">
              {kpis.confirmedOrders}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">Confirmed by party</p>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveMode('orders');
              setSearchQuery('');
              setStatusFilter('all');
              setSelectedClientId('all');
              setStepFilter('all');
              setReadinessFilter('blocked');
              setBomFilter('all');
            }}
            className={classNames(
              'text-left p-4 rounded-2xl border bg-white shadow-2xs hover:border-rose-300 transition cursor-pointer',
              activeMode === 'orders' && readinessFilter === 'blocked'
                ? 'border-rose-400 ring-2 ring-rose-500/25'
                : 'border-slate-200'
            )}
          >
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-rose-700">
              <span>Blocked &quot;No&quot; Steps</span>
              <ShieldAlert className="h-4 w-4 text-rose-600" />
            </div>
            <p className="mt-1.5 text-2xl font-black text-rose-700 font-mono">
              {kpis.blockedStepsCount}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">Click to filter blockers</p>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveMode('orders');
              setSearchQuery('');
              setStatusFilter('all');
              setSelectedClientId('all');
              setStepFilter('all');
              setBomFilter('pending_bom');
              setReadinessFilter('all');
            }}
            className={classNames(
              'text-left p-4 rounded-2xl border bg-white shadow-2xs hover:border-amber-300 transition cursor-pointer',
              activeMode === 'orders' && bomFilter === 'pending_bom'
                ? 'border-amber-400 ring-2 ring-amber-500/25'
                : 'border-slate-200'
            )}
          >
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-amber-700">
              <span>Pending BOM Items</span>
              <Clock className="h-4 w-4 text-amber-600" />
            </div>
            <p className="mt-1.5 text-2xl font-black text-amber-700 font-mono">
              {kpis.pendingBomItems}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">Awaiting inwarding</p>
          </button>

          <button
            type="button"
            onClick={() => {
              setSupplierUrgencyFilter('overdue');
              setSupplierUrgencyNonce((n) => n + 1);
              setActiveMode('supplier-pending');
            }}
            className={classNames(
              'col-span-2 md:col-span-1 text-left p-4 rounded-2xl border bg-white shadow-2xs hover:border-rose-300 transition cursor-pointer',
              activeMode === 'supplier-pending'
                ? 'border-rose-400 ring-2 ring-rose-500/25'
                : 'border-slate-200'
            )}
          >
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-600">
              <span>Overdue Vendor</span>
              <AlertTriangle
                className={classNames(
                  'h-4 w-4',
                  kpis.overdueVendorItems > 0 ? 'text-rose-600' : 'text-slate-400'
                )}
              />
            </div>
            <p
              className={classNames(
                'mt-1.5 text-2xl font-black font-mono',
                kpis.overdueVendorItems > 0 ? 'text-rose-600' : 'text-slate-900'
              )}
            >
              {kpis.overdueVendorItems}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">Open supplier queue &rarr;</p>
          </button>
        </div>

        {/* Workspace Mode Body */}
        {loading ? (
          <TableSkeleton rows={6} cols={5} />
        ) : activeMode === 'supplier-pending' ? (
          <PendingBySupplierPanel
            items={pendingVendorAllocations}
            suppliers={suppliers}
            clients={sortedClients}
            itemsCatalog={items}
            canEditOrders={canEditOrders}
            canAccessClients={canAccessView('clients')}
            initialVendorId={initialVendorId}
            initialOrderId={initialOrderId}
            initialClientId={initialClientId}
            initialUrgencyFilter={supplierUrgencyFilter}
            urgencyFilterNonce={supplierUrgencyNonce}
            navKey={navKey}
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
          <div className="space-y-4">
            {/* Unified Filter Bar */}
            <Card className="p-4 space-y-3 bg-white/95 border border-slate-200/80 shadow-xs rounded-2xl">
              <div className="flex flex-col lg:flex-row gap-3 lg:items-center lg:justify-between">
                <div className="flex-1 max-w-lg">
                  <SearchInput
                    value={searchQuery}
                    onChange={setSearchQuery}
                    placeholder="Search Order #, product, client, BOM component, or follow-up note..."
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1 text-xs font-semibold text-slate-600 gap-0.5">
                    <button
                      type="button"
                      className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                        statusFilter === 'all'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'hover:text-slate-900'
                      }`}
                      onClick={() => setStatusFilter('all')}
                    >
                      {hasArchivedLoaded ? 'All Loaded' : 'All Active'} ({orders.length})
                    </button>
                    <button
                      type="button"
                      className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                        statusFilter === 'planning'
                          ? 'bg-white text-amber-700 shadow-sm'
                          : 'hover:text-slate-900'
                      }`}
                      onClick={() => setStatusFilter('planning')}
                    >
                      Planning ({orders.filter((o) => o.status === 'planning').length})
                    </button>
                    <button
                      type="button"
                      className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                        statusFilter === 'in_progress'
                          ? 'bg-white text-emerald-700 shadow-sm'
                          : 'hover:text-slate-900'
                      }`}
                      onClick={() => setStatusFilter('in_progress')}
                    >
                      In Progress ({orders.filter((o) => o.status === 'in_progress').length})
                    </button>
                    {hasCompletedLoaded && (
                      <button
                        type="button"
                        className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                          statusFilter === 'completed'
                            ? 'bg-white text-emerald-800 shadow-sm'
                            : 'hover:text-slate-900'
                        }`}
                        onClick={() => setStatusFilter('completed')}
                      >
                        Completed ({orders.filter((o) => o.status === 'completed').length})
                      </button>
                    )}
                    {hasCancelledLoaded && (
                      <button
                        type="button"
                        className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                          statusFilter === 'cancelled'
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'hover:text-slate-900'
                        }`}
                        onClick={() => setStatusFilter('cancelled')}
                      >
                        Cancelled ({orders.filter((o) => o.status === 'cancelled').length})
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-1 border-l border-slate-200 pl-2">
                    <button
                      type="button"
                      className="text-xs text-slate-500 hover:text-slate-900 px-2 py-1 rounded hover:bg-slate-100 cursor-pointer font-medium"
                      onClick={() => expandOrders(filteredOrders.map((o) => o.id))}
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
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-100 text-xs">
                <select
                  className={`${inputClass} w-auto min-w-[165px] py-1.5 text-xs`}
                  value={selectedClientId}
                  onChange={(e) => setSelectedClientId(e.target.value)}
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
                  className={`${inputClass} w-auto min-w-[165px] py-1.5 text-xs`}
                  value={readinessFilter}
                  onChange={(e) => setReadinessFilter(e.target.value as FollowUpReadinessFilter)}
                  aria-label="Filter by Follow-Up Readiness"
                >
                  <option value="all">All Readiness States</option>
                  <option value="confirmed">Order Confirmed</option>
                  <option value="unconfirmed">Unconfirmed Party</option>
                  <option value="blocked">Has &quot;No&quot; Blockers</option>
                  <option value="pending">Pending Steps</option>
                  <option value="ready">All &quot;Yes&quot; Ready</option>
                </select>

                <select
                  className={`${inputClass} w-auto min-w-[190px] py-1.5 text-xs`}
                  value={stepFilter}
                  onChange={(e) => setStepFilter(e.target.value)}
                  aria-label="Filter by Stalled Follow-Up Step"
                >
                  <option value="all">All Follow-Up Steps</option>
                  {normalizedStages.map((st) => (
                    <option key={st.id} value={st.step_key}>
                      Stalled: #{st.sort_order} {st.label}
                    </option>
                  ))}
                </select>

                <label className="inline-flex items-center gap-1.5 text-slate-600 font-medium cursor-pointer ml-1">
                  <input
                    type="checkbox"
                    checked={includeCompleted}
                    onChange={(e) => setIncludeCompleted(e.target.checked)}
                    className="rounded border-slate-300 text-slate-900"
                  />
                  Include Completed
                </label>

                <label className="inline-flex items-center gap-1.5 text-slate-600 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeCancelled}
                    onChange={(e) => setIncludeCancelled(e.target.checked)}
                    className="rounded border-slate-300 text-slate-900"
                  />
                  Include Cancelled
                </label>

                {bomFilter === 'pending_bom' && (
                  <button
                    type="button"
                    onClick={() => setBomFilter('all')}
                    className="inline-flex items-center gap-1 rounded-full bg-amber-100 text-amber-800 border border-amber-300 px-2.5 py-1 text-[11px] font-bold hover:bg-amber-200 transition cursor-pointer"
                    title="Clear Pending BOM Items filter"
                  >
                    <span>Pending BOM Items Only</span>
                    <X className="h-3 w-3" />
                  </button>
                )}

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

            {/* Orders List */}
            {filteredOrders.length === 0 ? (
              <EmptyState
                icon={ClipboardList}
                title="No production orders found"
                description={
                  hasActiveFilters
                    ? 'No orders match your filter criteria. Try clearing filters.'
                    : 'Create your first production order to track BOM materials, follow-ups, and direct inventory inwarding.'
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
              <div className="space-y-4">
                {filteredOrders.map((order) => (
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
          title="Create Production Orders (Multi-Order Batch Builder)"
          maxWidthClass="max-w-4xl"
        >
          <p className="text-xs text-slate-500 -mt-2 mb-4">
            Configure one or more product orders under a single client. Each order automatically
            seeds BOM component rows and follow-up checkpoints.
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
                    <span className="text-xs text-slate-500">
                      Sequential advisory lock ensures contiguous order numbering
                    </span>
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
                            <span className="text-xs text-rose-600 font-semibold bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-md">
                              ⚠️ {item.error}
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
                          <div className="flex items-center gap-1">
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
                                setBatchItems((prev) =>
                                  prev.map((it, i) => {
                                    if (i !== idx) return it;
                                    const val = it.variantInput.trim().replace(/^,+|,+$/g, '');
                                    if (!val) return it;
                                    const tokens = val
                                      .split(',')
                                      .map((t) => t.trim())
                                      .filter(Boolean);
                                    const unique = tokens.filter((t) => !it.variants.includes(t));
                                    return {
                                      ...it,
                                      variants: [...it.variants, ...unique],
                                      variantInput: '',
                                    };
                                  })
                                );
                              }
                            }}
                          />
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() =>
                              setBatchItems((prev) =>
                                prev.map((it, i) => {
                                  if (i !== idx) return it;
                                  const val = it.variantInput.trim().replace(/^,+|,+$/g, '');
                                  if (!val) return it;
                                  const tokens = val
                                    .split(',')
                                    .map((t) => t.trim())
                                    .filter(Boolean);
                                  const unique = tokens.filter((t) => !it.variants.includes(t));
                                  return {
                                    ...it,
                                    variants: [...it.variants, ...unique],
                                    variantInput: '',
                                  };
                                })
                              )
                            }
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
                        : `Create ${batchItems.length} Production Order${
                            batchItems.length > 1 ? 's' : ''
                          }`}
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
                Editing header preserves individual BOM component quantities.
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
                  <div className="flex items-center gap-1">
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
                  <strong className="text-slate-900">Sync pending BOM quantities</strong> to the
                  updated Total Units (already-received BOM rows remain untouched)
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
            message={`The "Bottles" BOM line on ${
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
            warnings.push(`${pendingBomCount} BOM component(s) are still pending intake`);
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
                  : `All BOM components and follow-up checkpoints are complete! Completing this order will record completion time and move it to Order History.`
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
                ? `Cancelling "${cancelModalOrder.product_name}" will archive it as Cancelled (read-only).\n\n⚠️ Note: ${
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
            message={`This will restore "${reopenModalOrder.product_name}" back to active production status based on its BOM and batch progress.`}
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
            }" into a new pending production order with all BOM component lines reset to pending.`}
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
                  ? `${receivedProtectionCount} BOM component(s) on "${deleteModalOrder.product_name}" have already been received/inwarded into inventory.\n\nTo protect inventory ledger integrity, orders with received components cannot be cascade-deleted. Either revert all received components first, or Cancel this order instead to archive it cleanly.`
                  : `Are you sure you want to permanently delete order "${deleteModalOrder.product_name}" for client "${
                      deleteModalOrder.client?.name || 'Client'
                    }" (${deleteModalOrder.total_qty.toLocaleString()} units)?\n\nAll pending BOM allocations and follow-up records will be permanently deleted via cascade.`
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
