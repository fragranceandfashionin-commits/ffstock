import { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import {
  History,
  Repeat,
  RotateCcw,
  Printer,
  ChevronDown,
  ChevronUp,
  Package,
  Building2,
  FileCheck,
  FileText,
  CheckCircle2,
  Trash2,
} from 'lucide-react';
import {
  Card,
  PageHeader,
  ErrorBanner,
  EmptyState,
  Button,
  SearchInput,
  ConfirmModal,
  TableSkeleton,
} from '@/components/ui';
import { useToast } from '@/components/Toast';
import {
  fetchCompletedOrders,
  repeatOrder,
  reopenProductionOrder,
  deleteProductionOrder,
  fetchClients,
  forceDeleteRecord,
  formatForceDeleteCascadeNote,
} from '@/lib/queries';
import { supabase } from '@/lib/supabase';
import type {
  UnifiedProductionOrder,
  Client,
} from '@/lib/types/database';
import type { View } from '@/lib/types';
import type { NavigationContext } from '@/components/AppShell';
import { classNames, getErrorMessage, formatDate } from '@/lib/utils';
import { useAuth } from '@/lib/auth';
import { useMediaQuery } from '@/lib/useMediaQuery';
import { computeOrderFollowUpStats, sortFollowUpSteps } from './follow-up/followUpUtils';
import {
  formatPrintingSummary,
  isAllocationApplicable,
  isServiceComponent,
  matchesPrintingDetailsQuery,
  resolveStepNotApplicableComponent,
  sortAllocations,
} from './orders/orderBomUtils';
import {
  BATCH_VARIANTS_NAME_LABEL,
  formatBatchVariantsName,
  sortBatchDetails,
} from './orders/orderContextualSections';
import { NotApplicableDrawer } from './orders/NotApplicableDrawer';

export type OrderHistoryViewProps = {
  initialClientId?: string;
  initialOrderId?: string;
  navKey?: number;
  onViewChange?: (view: View, context?: NavigationContext) => void;
};

export function OrderHistoryView({
  initialClientId,
  initialOrderId,
  navKey,
  onViewChange,
}: OrderHistoryViewProps) {
  const { canPerform, role, canAccessView, canForceDelete } = useAuth();
  const isDesktop = useMediaQuery('(min-width: 768px)');
  const [orders, setOrders] = useState<UnifiedProductionOrder[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedClientId, setSelectedClientId] = useState<string>(initialClientId || 'all');
  const [expandedOrderIds, setExpandedOrderIds] = useState<Set<string>>(() =>
    initialOrderId ? new Set([initialOrderId]) : new Set()
  );

  // Sync navigation context on navKey / initial props
  useEffect(() => {
    if (initialOrderId) {
      setSearchQuery('');
      setSelectedClientId('all');
      setExpandedOrderIds(new Set([initialOrderId]));
    } else if (initialClientId) {
      setSearchQuery('');
      setSelectedClientId(initialClientId);
    } else if (navKey !== undefined) {
      setSearchQuery('');
      setSelectedClientId('all');
    }
  }, [initialClientId, initialOrderId, navKey]);

  const printTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (printTimerRef.current !== null) {
        window.clearTimeout(printTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const handleAfterPrint = () => setPrintOrder(null);
    window.addEventListener('afterprint', handleAfterPrint);
    return () => window.removeEventListener('afterprint', handleAfterPrint);
  }, []);

  // Modal Action States
  const [repeatModalOrder, setRepeatModalOrder] = useState<UnifiedProductionOrder | null>(null);
  const [repeating, setRepeating] = useState(false);
  const [reopenModalOrder, setReopenModalOrder] = useState<UnifiedProductionOrder | null>(null);
  const [reopening, setReopening] = useState(false);
  const [deleteModalOrder, setDeleteModalOrder] = useState<UnifiedProductionOrder | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [printOrder, setPrintOrder] = useState<UnifiedProductionOrder | null>(null);

  const toast = useToast();

  const loadData = useCallback(async (isSilent = false) => {
    if (!isSilent) setLoading(true);
    setError(null);
    try {
      const [completedData, clientsData] = await Promise.all([
        fetchCompletedOrders(),
        fetchClients(),
      ]);
      setOrders(completedData);
      setClients(clientsData);
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to load completed order history'));
    } finally {
      if (!isSilent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Real-time synchronization (debounced)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const debouncedReload = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void loadData(true);
      }, 500);
    };

    const channel = supabase
      .channel('order_history_realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'production_orders' },
        debouncedReload
      )
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [loadData]);

  // Toggle order accordion
  const toggleOrderExpand = (orderId: string) => {
    setExpandedOrderIds((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) {
        next.delete(orderId);
      } else {
        next.add(orderId);
      }
      return next;
    });
  };

  // Repeat Order (Atomic clone)
  const handleConfirmRepeat = async () => {
    if (!canPerform('manage_orders')) {
      toast.error('Permission denied: You do not have permission to clone or create orders.');
      return;
    }
    if (!repeatModalOrder) return;
    setRepeating(true);
    try {
      const newOrder = await repeatOrder(repeatModalOrder.id);
      toast.success(
        `Order cloned successfully as ${newOrder.order_no}! All BOM rows initialized to pending.`
      );
      setRepeatModalOrder(null);

      if (onViewChange) {
        onViewChange('orders', { orderId: newOrder.id });
      }
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to repeat order'));
    } finally {
      setRepeating(false);
    }
  };

  // Reopen Order (Restore to active status - Operational reversibility)
  const handleConfirmReopen = async () => {
    if (role !== 'admin' && !canPerform('manage_orders')) {
      toast.error('Permission denied: Only administrators and production managers can reopen archived orders.');
      return;
    }
    if (!reopenModalOrder) return;
    setReopening(true);
    try {
      const reopened = await reopenProductionOrder(reopenModalOrder.id);
      toast.success(`Order ${reopened.order_no} reopened and restored to Active Orders!`);
      setReopenModalOrder(null);

      if (onViewChange) {
        onViewChange('orders', { orderId: reopened.id });
      } else {
        await loadData();
      }
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to reopen order'));
    } finally {
      setReopening(false);
    }
  };

  // Delete Completed Order
  const handleConfirmDelete = async () => {
    if (!deleteModalOrder) return;
    if (!canPerform('manage_orders')) {
      toast.error('Permission denied: You do not have permission to delete production orders.');
      setDeleteModalOrder(null);
      return;
    }
    setDeleting(true);
    try {
      if (canForceDelete) {
        const res = await forceDeleteRecord('production_orders', deleteModalOrder.id);
        toast.success(
          `Order ${deleteModalOrder.order_no} force-deleted${formatForceDeleteCascadeNote(res)}`
        );
      } else {
        await deleteProductionOrder(deleteModalOrder.id);
        toast.success(`Order ${deleteModalOrder.order_no} deleted from history`);
      }
      setDeleteModalOrder(null);
      await loadData();
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to delete order'));
    } finally {
      setDeleting(false);
    }
  };

  // Filtered orders list
  const filteredOrders = useMemo(() => {
    return orders.filter((order) => {
      if (selectedClientId !== 'all' && order.client_id !== selectedClientId) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchNo = order.order_no.toLowerCase().includes(q);
        const matchProd = order.product_name.toLowerCase().includes(q);
        const matchClient = order.client?.name.toLowerCase().includes(q);
        const matchCompany = order.client?.company_name?.toLowerCase().includes(q);
        const matchNotes = order.notes?.toLowerCase().includes(q);
        const matchBom = (order.material_allocations ?? []).some(
          (a) =>
            isAllocationApplicable(a) &&
            (a.component_name.toLowerCase().includes(q) ||
              (a.description ?? '').toLowerCase().includes(q) ||
              matchesPrintingDetailsQuery(a.printing_details, q))
        );
        const matchBatchDetails = (order.batch_details ?? []).some(
          (bd) =>
            bd.fragrance_name.toLowerCase().includes(q) ||
            (bd.party_name ?? '').toLowerCase().includes(q) ||
            (bd.variants ?? []).some((v) => v.variant.toLowerCase().includes(q))
        );
        return matchNo || matchProd || matchClient || matchCompany || matchNotes || matchBom || matchBatchDetails;
      }
      return true;
    });
  }, [orders, selectedClientId, searchQuery]);

  // Aggregate stats
  const totalCompletedUnits = orders.reduce((sum, o) => sum + (o.total_qty || 0), 0);
  const totalUniqueClients = new Set(orders.map((o) => o.client_id).filter(Boolean)).size;

  const canNavigateToItems = canAccessView('items');

  return (
    <>
      <div
        className={classNames(
          'mx-auto max-w-7xl px-4 sm:px-6 py-6 space-y-6',
          printOrder ? 'print:hidden' : undefined
        )}
      >
        {/* Page Header */}
        <PageHeader
          title="Order History"
          subtitle="Archived completed production batches and 1-click repeat batch cloning"
          action={
            <Button variant="secondary" onClick={() => loadData()}>
              Refresh
            </Button>
          }
        />

        {error && <ErrorBanner message={error} />}

        {/* KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Card className="p-4 bg-white border border-slate-200/80 shadow-xs rounded-2xl">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Completed Orders
              </span>
              <div className="p-2 rounded-xl bg-emerald-100/80 text-emerald-700">
                <FileCheck className="h-4 w-4" />
              </div>
            </div>
            <div className="mt-2 text-2xl font-extrabold text-slate-900 font-mono">
              {orders.length}
            </div>
            <p className="text-[11px] text-slate-500 mt-1">Archived production batches</p>
          </Card>

          <Card className="p-4 bg-white border border-slate-200/80 shadow-xs rounded-2xl">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Total Units Bottled
              </span>
              <div className="p-2 rounded-xl bg-indigo-100/80 text-indigo-700">
                <Package className="h-4 w-4" />
              </div>
            </div>
            <div className="mt-2 text-2xl font-extrabold text-slate-900 font-mono">
              {totalCompletedUnits.toLocaleString()}
            </div>
            <p className="text-[11px] text-slate-500 mt-1">Finished perfume bottles</p>
          </Card>

          <Card className="p-4 bg-white border border-slate-200/80 shadow-xs rounded-2xl">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Clients Served
              </span>
              <div className="p-2 rounded-xl bg-amber-100/80 text-amber-700">
                <Building2 className="h-4 w-4" />
              </div>
            </div>
            <div className="mt-2 text-2xl font-extrabold text-slate-900 font-mono">
              {totalUniqueClients}
            </div>
            <p className="text-[11px] text-slate-500 mt-1">Brands with fulfilled orders</p>
          </Card>
        </div>

        {/* Search & Filter Bar */}
        <Card className="p-4 bg-white border border-slate-200 shadow-xs rounded-2xl">
          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
            <div className="flex-1 max-w-md">
              <SearchInput
                value={searchQuery}
                onChange={setSearchQuery}
                placeholder="Search completed orders by order #, product, client, or notes..."
              />
            </div>

            <select
              className="rounded-xl border border-slate-200 text-xs py-2 px-3 bg-white text-slate-800 min-h-[40px] sm:min-h-0"
              value={selectedClientId}
              onChange={(e) => setSelectedClientId(e.target.value)}
              aria-label="Filter completed orders by client"
            >
              <option value="all">All Clients ({clients.length})</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} {c.company_name ? `(${c.company_name})` : ''}
                </option>
              ))}
            </select>
          </div>
        </Card>

        {/* Orders List */}
        {loading ? (
          <TableSkeleton rows={6} cols={4} />
        ) : filteredOrders.length === 0 ? (
          <EmptyState
            icon={History}
            title="No completed orders found"
            description={
              searchQuery || selectedClientId !== 'all'
                ? 'No completed orders match your filter criteria.'
                : 'Completed production orders will be archived here for historical tracking and repeat ordering.'
            }
          />
        ) : (
          <div className="space-y-4">
            {filteredOrders.map((order) => {
              const isExpanded = expandedOrderIds.has(order.id);
              const allocations = sortAllocations(
                (order.material_allocations ?? []).filter(isAllocationApplicable)
              );
              const notApplicableAllocations = sortAllocations(
                (order.material_allocations ?? []).filter((a) => !isAllocationApplicable(a))
              );
              const followUpSteps = sortFollowUpSteps(order.follow_up_steps);
              const followUpStats = computeOrderFollowUpStats(
                followUpSteps,
                order.material_allocations
              );
              const receivedBomCount = allocations.filter((a) => a.status === 'received').length;

              return (
                <Card
                  key={order.id}
                  className="overflow-hidden border border-slate-200 shadow-xs rounded-2xl bg-white"
                >
                  {/* Top Brand Header Banner */}
                  <div className="bg-gradient-to-r from-indigo-50/90 via-indigo-50/40 to-slate-50 border-b border-indigo-100/80 px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="p-1.5 bg-indigo-600 text-white rounded-lg shadow-xs shrink-0">
                        <Building2 className="h-4 w-4" />
                      </div>
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        {canAccessView('clients') ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (onViewChange && order.client_id) {
                                onViewChange('clients', { clientId: order.client_id });
                              }
                            }}
                            className="text-base sm:text-lg font-black tracking-tight text-indigo-950 hover:text-indigo-700 hover:underline cursor-pointer transition-colors text-left truncate"
                            title="View client profile and order history"
                          >
                            {order.client?.name || 'Direct / Internal Order'}
                          </button>
                        ) : (
                          <span className="text-base sm:text-lg font-black tracking-tight text-indigo-950 cursor-default truncate">
                            {order.client?.name || 'Direct / Internal Order'}
                          </span>
                        )}
                        {order.client?.company_name && (
                          <span className="text-xs font-semibold text-indigo-700 bg-indigo-100/80 border border-indigo-200/80 px-2 py-0.5 rounded-md">
                            {order.client.company_name}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Archive Completion & Summary Pills */}
                    <div className="flex flex-wrap items-center gap-2">
                      {followUpSteps.length > 0 && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-white text-indigo-800 border border-indigo-200">
                          Follow-Ups {followUpStats.yesCount}/{followUpStats.totalSteps} Yes
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-white text-slate-700 border border-slate-200">
                        BOM {receivedBomCount}/{allocations.length}
                      </span>
                      {notApplicableAllocations.length > 0 && (
                        <span
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 border border-slate-200"
                          title={`${notApplicableAllocations.length} component${
                            notApplicableAllocations.length === 1 ? '' : 's'
                          } marked Not Applicable`}
                        >
                          {notApplicableAllocations.length} N/A
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                        Archived Batch {order.completed_at ? `• ${formatDate(order.completed_at)}` : ''}
                      </span>
                    </div>
                  </div>

                  {/* Header */}
                  <div className="p-4 sm:p-5 bg-slate-50/70 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="flex items-start sm:items-center gap-3.5 min-w-0">
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        aria-label={`Toggle details for ${order.order_no}`}
                        className="min-w-[38px] min-h-[38px] sm:min-w-0 sm:min-h-0 p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-lg transition shrink-0 flex items-center justify-center cursor-pointer"
                        onClick={() => toggleOrderExpand(order.id)}
                      >
                        {isExpanded ? (
                          <ChevronUp className="h-5 w-5 text-slate-700" />
                        ) : (
                          <ChevronDown className="h-5 w-5 text-slate-700" />
                        )}
                      </button>

                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-bold bg-slate-900 text-white px-2.5 py-0.5 rounded-lg">
                            {order.order_no}
                          </span>
                          <h3 className="text-base font-bold text-slate-900 break-words">
                            {order.product_name}
                          </h3>
                          <span className="text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                            Completed
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1 text-xs text-slate-600">
                          <span className="flex items-center gap-1 font-mono font-bold text-slate-800">
                            <Package className="h-3.5 w-3.5 text-slate-400" />
                            {order.total_qty.toLocaleString()} units
                          </span>

                          {order.order_date && (
                            <span className="text-slate-500">
                              Ordered {formatDate(order.order_date)}
                            </span>
                          )}

                          {order.completed_at && (
                            <span className="text-slate-500">
                              Completed on {formatDate(order.completed_at)}
                            </span>
                          )}
                        </div>

                        {/* Variant Badges */}
                        {Array.isArray(order.variants) && order.variants.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 mt-2">
                            <span className="text-[11px] text-slate-400">Sizes:</span>
                            {order.variants.map((variant, idx) => (
                              <span
                                key={idx}
                                className="text-[11px] bg-slate-100 text-slate-700 px-2 py-0.5 rounded border border-slate-200"
                              >
                                {String(variant)}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                      <Button
                        variant="secondary"
                        size="sm"
                        className="min-h-[40px] sm:min-h-0"
                        onClick={() => {
                          setPrintOrder(order);
                          if (printTimerRef.current !== null) {
                            window.clearTimeout(printTimerRef.current);
                          }
                          printTimerRef.current = window.setTimeout(() => {
                            printTimerRef.current = null;
                            window.print();
                          }, 250);
                        }}
                        title="Print archive traveler sheet"
                      >
                        <Printer className="h-4 w-4" />
                        Print
                      </Button>

                      {(role === 'admin' || canPerform('manage_orders')) && (
                        <Button
                          variant="secondary"
                          size="sm"
                          className="min-h-[40px] sm:min-h-0"
                          onClick={() => setReopenModalOrder(order)}
                          title="Reopen order and move back to active orders"
                        >
                          <RotateCcw className="h-4 w-4" />
                          Reopen
                        </Button>
                      )}

                      {canPerform('manage_orders') && (
                        <Button
                          variant="primary"
                          size="sm"
                          className="min-h-[40px] sm:min-h-0 bg-indigo-600 hover:bg-indigo-700 text-white"
                          onClick={() => setRepeatModalOrder(order)}
                          title="Clone this order and generate new order sequence"
                        >
                          <Repeat className="h-4 w-4" />
                          Repeat Order
                        </Button>
                      )}

                      {canPerform('manage_orders') && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="min-h-[40px] sm:min-h-0 !border-rose-200 !text-rose-600 hover:!bg-rose-50 hover:!border-rose-300 transition-colors"
                          onClick={() => setDeleteModalOrder(order)}
                          title="Delete order permanently from history"
                        >
                          <Trash2 className="h-4 w-4" />
                          Delete Order
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* Expanded BOM & Notes Details */}
                  {isExpanded && (
                    <div className="p-4 sm:p-5 bg-slate-50/50 border-t border-slate-100 space-y-4">
                      {order.notes && order.notes.trim() && (
                        <div className="flex items-start gap-2.5 rounded-xl border border-indigo-100 bg-white px-3.5 py-2.5 text-xs text-slate-700 shadow-2xs">
                          <FileText className="h-4 w-4 text-indigo-600 shrink-0 mt-0.5" />
                          <div className="min-w-0">
                            <span className="font-bold text-indigo-950 mr-1.5">Production Notes:</span>
                            <span className="whitespace-pre-line">{order.notes}</span>
                          </div>
                        </div>
                      )}

                      <div>
                        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 mb-2">
                          Archived BOM Allocations ({allocations.length})
                        </h4>

                        {!isDesktop ? (
                          <div className="space-y-2.5">
                            {allocations.map((alloc, idx) => {
                              const isService = isServiceComponent(alloc.component_name);
                              const effectiveQty = alloc.qty_received ?? alloc.qty ?? order.total_qty ?? 0;

                              return (
                                <div
                                  key={`m-${alloc.id}`}
                                  className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2 text-xs"
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                      <span className="text-[11px] font-mono text-slate-400 mr-1.5">
                                        #{idx + 1}
                                      </span>
                                      <span className="font-bold text-slate-900">
                                        {alloc.component_name}
                                      </span>
                                      <span className="ml-2 uppercase text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                                        {alloc.source}
                                      </span>
                                    </div>
                                    <span className="font-mono font-bold text-slate-900 shrink-0">
                                      {effectiveQty.toLocaleString()} units
                                    </span>
                                  </div>

                                  <div className="text-slate-600 space-y-0.5">
                                    <p>
                                      SKU:{' '}
                                      <strong className="text-slate-800">
                                        {formatPrintingSummary(alloc.printing_details) ||
                                          alloc.stock_item?.name ||
                                          alloc.description ||
                                          '-'}
                                      </strong>
                                    </p>
                                    <p>
                                      Supplier:{' '}
                                      <span className="text-slate-800">
                                        {alloc.source === 'stock'
                                          ? 'In-House Stock'
                                          : alloc.vendor?.name || '-'}
                                      </span>
                                    </p>
                                    {alloc.remarks && (
                                      <p className="italic text-slate-500">Notes: {alloc.remarks}</p>
                                    )}
                                  </div>

                                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-100">
                                    <span
                                      className={classNames(
                                        'uppercase font-bold text-[10px]',
                                        alloc.status === 'received'
                                          ? 'text-emerald-700'
                                          : 'text-amber-700'
                                      )}
                                    >
                                      {alloc.status}
                                    </span>
                                    {alloc.inward_batch?.batch_no ? (
                                      canNavigateToItems ? (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            onViewChange?.('items', {
                                              batchId: alloc.inward_batch!.batch_no,
                                              activeTab: 'batches',
                                            })
                                          }
                                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-mono font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 cursor-pointer"
                                        >
                                          <Package className="h-3 w-3" />
                                          {alloc.inward_batch.batch_no}
                                        </button>
                                      ) : (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                                          {alloc.inward_batch.batch_no}
                                        </span>
                                      )
                                    ) : isService && alloc.status === 'received' ? (
                                      <span className="text-[11px] font-semibold text-indigo-700">
                                        Finishing Done
                                      </span>
                                    ) : alloc.receipt_id ? (
                                      <span className="text-[11px] font-semibold text-emerald-700">
                                        Receipt Logged
                                      </span>
                                    ) : alloc.status === 'received' ? (
                                      <span className="text-[11px] font-semibold text-teal-700">
                                        Stock Verified
                                      </span>
                                    ) : null}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                            <table className="w-full text-left text-xs border-collapse">
                              <thead>
                                <tr className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                                  <th className="py-2 px-3 w-10 text-center">#</th>
                                  <th className="py-2 px-3 w-36">Component</th>
                                  <th className="py-2 px-3 w-20">Source</th>
                                  <th className="py-2 px-3 w-24 text-center">Qty</th>
                                  <th className="py-2 px-3 min-w-[160px]">Warehouse SKU / Spec</th>
                                  <th className="py-2 px-3 min-w-[140px]">Supplier</th>
                                  <th className="py-2 px-3 w-36">Batch / Receipt</th>
                                  <th className="py-2 px-3 w-24 text-center">Status</th>
                                  <th className="py-2 px-3">Remarks</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {allocations.map((alloc, idx) => {
                                  const isService = isServiceComponent(alloc.component_name);
                                  const effectiveQty =
                                    alloc.qty_received ?? alloc.qty ?? order.total_qty ?? 0;

                                  return (
                                    <tr key={alloc.id}>
                                      <td className="py-2 px-3 text-center text-slate-400 font-mono">
                                        {idx + 1}
                                      </td>
                                      <td className="py-2 px-3 font-semibold text-slate-800">
                                        {alloc.component_name}
                                      </td>
                                      <td className="py-2 px-3 uppercase text-[10px] font-bold text-slate-600">
                                        {alloc.source}
                                      </td>
                                      <td className="py-2 px-3 text-center font-mono font-semibold text-slate-800">
                                        {effectiveQty.toLocaleString()}
                                      </td>
                                      <td className="py-2 px-3 text-slate-700">
                                        <span className="font-medium text-slate-900">
                                          {formatPrintingSummary(alloc.printing_details) ||
                                            alloc.stock_item?.name ||
                                            alloc.description ||
                                            '-'}
                                        </span>
                                        {alloc.stock_item?.name && alloc.description && (
                                          <span className="block text-[11px] text-slate-500">
                                            {alloc.description}
                                          </span>
                                        )}
                                      </td>
                                      <td className="py-2 px-3 text-slate-700">
                                        {alloc.source === 'stock'
                                          ? 'In-House Stock'
                                          : alloc.vendor?.name || '-'}
                                      </td>
                                      <td className="py-2 px-3">
                                        {alloc.inward_batch?.batch_no ? (
                                          canNavigateToItems ? (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                onViewChange?.('items', {
                                                  batchId: alloc.inward_batch!.batch_no,
                                                  activeTab: 'batches',
                                                })
                                              }
                                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 cursor-pointer"
                                            >
                                              <Package className="h-3 w-3" />
                                              {alloc.inward_batch.batch_no}
                                            </button>
                                          ) : (
                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                                              {alloc.inward_batch.batch_no}
                                            </span>
                                          )
                                        ) : isService && alloc.status === 'received' ? (
                                          <span className="text-[11px] font-semibold text-indigo-700">
                                            Finishing Done
                                          </span>
                                        ) : alloc.receipt_id ? (
                                          <span className="text-[11px] font-semibold text-emerald-700">
                                            Receipt Logged
                                          </span>
                                        ) : alloc.status === 'received' ? (
                                          <span className="text-[11px] font-semibold text-teal-700">
                                            Stock Verified
                                          </span>
                                        ) : (
                                          <span className="text-slate-400">-</span>
                                        )}
                                      </td>
                                      <td
                                        className={classNames(
                                          'py-2 px-3 text-center uppercase font-bold text-[10px]',
                                          alloc.status === 'received'
                                            ? 'text-emerald-700'
                                            : 'text-amber-700'
                                        )}
                                      >
                                        {alloc.status}
                                      </td>
                                      <td className="py-2 px-3 text-slate-500 italic">
                                        {alloc.remarks || '-'}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>

                      {notApplicableAllocations.length > 0 && (
                        <NotApplicableDrawer
                          allocations={notApplicableAllocations}
                          canRestore={false}
                          title={`Excluded Not Applicable Components (${notApplicableAllocations.length})`}
                        />
                      )}

                      {followUpSteps.length > 0 && (
                        <div className="rounded-xl border border-slate-200 bg-white p-3.5 text-xs space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-bold uppercase tracking-wider text-slate-700">
                              Pre-Production Follow-Up Summary
                            </span>
                            <span className="text-slate-600 font-semibold">
                              {followUpStats.yesCount} Yes • {followUpStats.noCount} Blocked •{' '}
                              {followUpStats.pendingCount} Pending
                            </span>
                          </div>
                          {(() => {
                            const highlightedSteps = followUpSteps
                              .map((s) => ({
                                step: s,
                                trimmedMessage: s.custom_message?.trim() || '',
                                naComponent: resolveStepNotApplicableComponent(
                                  s.step_key,
                                  order.material_allocations
                                ),
                              }))
                              .filter(({ step, trimmedMessage, naComponent }) =>
                                naComponent
                                  ? Boolean(trimmedMessage)
                                  : Boolean(trimmedMessage) || step.status === 'no'
                              );

                            if (highlightedSteps.length === 0) return null;

                            return (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                                {highlightedSteps.map(({ step: s, trimmedMessage, naComponent }) => (
                                  <div
                                    key={s.id}
                                    className="rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1.5"
                                  >
                                    <span className="font-semibold text-slate-800">{s.label}:</span>{' '}
                                    <span
                                      className={
                                        naComponent
                                          ? 'font-semibold text-slate-600'
                                          : s.status === 'no'
                                          ? 'font-bold text-rose-700'
                                          : 'text-slate-600'
                                      }
                                    >
                                      {naComponent
                                        ? `N/A — ${trimmedMessage}`
                                        : trimmedMessage || s.status.toUpperCase()}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            );
                          })()}
                        </div>
                      )}

                      {sortBatchDetails(order.batch_details).length > 0 && (
                        <div className="rounded-xl border border-indigo-200/80 bg-white p-3.5 text-xs space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-bold uppercase tracking-wider text-indigo-950">
                              Batch Details (Fragrances &amp; Variants)
                            </span>
                            <span className="font-mono font-bold text-indigo-700">
                              {sortBatchDetails(order.batch_details).length}{' '}
                              {sortBatchDetails(order.batch_details).length === 1
                                ? 'fragrance'
                                : 'fragrances'}{' '}
                              •{' '}
                              {sortBatchDetails(order.batch_details)
                                .reduce((sum, bd) => sum + (bd.total_qty || 0), 0)
                                .toLocaleString()}{' '}
                              units
                            </span>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {sortBatchDetails(order.batch_details).map((bd, idx) => (
                              <div
                                key={bd.id}
                                className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 space-y-1"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-bold text-slate-900">
                                    #{idx + 1} {bd.fragrance_name}
                                  </span>
                                  <span className="font-mono font-bold text-indigo-700">
                                    {(bd.total_qty ?? 0).toLocaleString()} units
                                  </span>
                                </div>
                                <div className="text-[11px] text-slate-600">
                                  {BATCH_VARIANTS_NAME_LABEL}:{' '}
                                  <strong className="text-slate-800">
                                    {formatBatchVariantsName(bd, '-')}
                                  </strong>
                                </div>
                                <div className="flex flex-wrap gap-1 pt-0.5">
                                  {(bd.variants ?? []).map((v, vIdx) => (
                                    <span
                                      key={vIdx}
                                      className="inline-flex items-center gap-1 rounded bg-white border border-slate-200 px-1.5 py-0.5 text-[11px] font-mono text-slate-700"
                                    >
                                      <span>{v.variant}:</span>
                                      <strong className="text-slate-900">{(v.qty ?? 0).toLocaleString()}</strong>
                                    </span>
                                  ))}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </Card>
              );
            })}
          </div>
        )}

        {/* REPEAT ORDER CONFIRMATION MODAL */}
        {repeatModalOrder && (
          <ConfirmModal
            isOpen={!!repeatModalOrder}
            title={`Repeat Order ${repeatModalOrder.order_no}?`}
            message={`This will clone "${repeatModalOrder.product_name}" for client "${repeatModalOrder.client?.name}" into a brand new production order with a new sequence number (PO-YYYY-XXX). Applicable BOM component rows will be cloned and reset to pending status (keeping Not Applicable exclusions).`}
            confirmText={repeating ? 'Cloning Order...' : 'Yes, Repeat Order'}
            loading={repeating}
            variant="primary"
            onConfirm={handleConfirmRepeat}
            onClose={() => setRepeatModalOrder(null)}
          />
        )}

        {/* REOPEN ORDER CONFIRMATION MODAL */}
        {reopenModalOrder && (
          <ConfirmModal
            isOpen={!!reopenModalOrder}
            title={`Reopen Order ${reopenModalOrder.order_no}?`}
            message={`This will restore order "${reopenModalOrder.order_no}" (${reopenModalOrder.product_name}) back to active production status and move it back to the Production Orders view.`}
            confirmText={reopening ? 'Reopening...' : 'Yes, Reopen Order'}
            loading={reopening}
            variant="warning"
            onConfirm={handleConfirmReopen}
            onClose={() => setReopenModalOrder(null)}
          />
        )}

        {/* DELETE ORDER CONFIRMATION MODAL (with receivedProtectionCount guard) */}
        {deleteModalOrder && (() => {
          const receivedProtectionCount = (deleteModalOrder.material_allocations ?? []).filter(
            (a) => a.status === 'received' || Boolean(a.inward_batch_id || a.receipt_id)
          ).length;
          const isProtectedByReceived = receivedProtectionCount > 0 && !canForceDelete;

          return (
            <ConfirmModal
              isOpen={!!deleteModalOrder}
              title={
                isProtectedByReceived
                  ? `Cannot Delete ${deleteModalOrder.order_no} Directly`
                  : canForceDelete && receivedProtectionCount > 0
                  ? `Force Delete Production Order ${deleteModalOrder.order_no}?`
                  : `Delete Production Order ${deleteModalOrder.order_no}?`
              }
              message={
                isProtectedByReceived
                  ? `${receivedProtectionCount} BOM component(s) on "${deleteModalOrder.product_name}" have already been received/inwarded into inventory.\n\nTo protect inventory ledger integrity, orders with received components cannot be cascade-deleted. Reopen the order first and revert all received components before deleting.`
                  : canForceDelete && receivedProtectionCount > 0
                  ? `Are you sure you want to permanently force-delete order "${deleteModalOrder.product_name}" (${deleteModalOrder.order_no})? All linked BOM allocations, follow-up records, and finishing ledger receipts will also be permanently deleted. This action cannot be undone.`
                  : `Are you sure you want to permanently delete completed order "${deleteModalOrder.product_name}" for client "${deleteModalOrder.client?.name || 'Client'}" (${deleteModalOrder.total_qty.toLocaleString()} units)?\n\nAll pending BOM allocations and follow-up records will be permanently deleted via database cascade. This action cannot be undone.`
              }
              confirmText={
                isProtectedByReceived
                  ? 'Reopen Order Instead'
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
                  setReopenModalOrder(target);
                  return;
                }
                void handleConfirmDelete();
              }}
              onClose={() => setDeleteModalOrder(null)}
            />
          );
        })()}
      </div>

      {/* Sibling Printable Archive Sheet (outside print:hidden wrapper) */}
      {printOrder && (
        <div data-print-sheet className="hidden print:block bg-white p-8 text-black">
          <div className="border-b-2 border-slate-900 pb-4 mb-6 flex justify-between items-start">
            <div>
              <h1 className="text-2xl font-black uppercase tracking-wider text-slate-950">
                Fragrance &amp; Fashion
              </h1>
              <p className="text-xs uppercase tracking-widest text-slate-700 font-semibold">
                Completed Production Batch Archive Record
              </p>
            </div>
            <div className="text-right">
              <div className="inline-block px-3 py-1 bg-slate-950 text-white font-mono text-lg font-bold rounded">
                {printOrder.order_no}
              </div>
              {printOrder.order_date && (
                <p className="text-xs text-slate-600 mt-1 font-mono">
                  Order Date: {formatDate(printOrder.order_date)}
                </p>
              )}
              <p className="text-xs text-slate-600 mt-1 font-mono">
                Completed: {printOrder.completed_at ? formatDate(printOrder.completed_at) : 'N/A'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 border border-slate-300 rounded p-4 mb-6 bg-slate-50 text-sm">
            <div>
              <p className="text-xs font-bold uppercase text-slate-700">Client</p>
              <p className="font-bold text-base text-slate-900">{printOrder.client?.name}</p>
              {printOrder.client?.company_name && (
                <p className="text-xs text-slate-600">{printOrder.client.company_name}</p>
              )}
            </div>
            <div>
              <p className="text-xs font-bold uppercase text-slate-700">Product</p>
              <p className="font-bold text-base text-slate-900">{printOrder.product_name}</p>
              <p className="text-xs font-semibold text-slate-800">
                Units Produced:{' '}
                <span className="font-mono">{(printOrder.total_qty ?? 0).toLocaleString()}</span>
              </p>
            </div>
          </div>

          <h2 className="text-sm font-black uppercase tracking-wider mb-2 text-slate-950">
            Bill of Materials (BOM) Record
          </h2>
          <table className="w-full text-left text-xs border border-slate-300 mb-8 border-collapse">
            <thead>
              <tr className="bg-slate-200 text-slate-900 font-bold border-b border-slate-300">
                <th className="p-2 border-r border-slate-300 w-12 text-center">#</th>
                <th className="p-2 border-r border-slate-300 w-36">Component</th>
                <th className="p-2 border-r border-slate-300 w-24">Source</th>
                <th className="p-2 border-r border-slate-300 w-20 text-center">Qty</th>
                <th className="p-2 border-r border-slate-300">SKU / Specification</th>
                <th className="p-2 border-r border-slate-300">Batch</th>
                <th className="p-2 w-28">Status</th>
              </tr>
            </thead>
            <tbody>
              {sortAllocations(
                (printOrder.material_allocations ?? []).filter(isAllocationApplicable)
              ).map((alloc, idx) => (
                <tr key={alloc.id} className="border-b border-slate-200">
                  <td className="p-2 border-r border-slate-200 text-center font-mono">{idx + 1}</td>
                  <td className="p-2 border-r border-slate-200 font-semibold">
                    {alloc.component_name}
                  </td>
                  <td className="p-2 border-r border-slate-200 uppercase text-[10px] font-bold">
                    {alloc.source}
                  </td>
                  <td className="p-2 border-r border-slate-200 text-center font-mono">
                    {(alloc.qty_received ?? alloc.qty ?? printOrder.total_qty ?? 0).toLocaleString()}
                  </td>
                  <td className="p-2 border-r border-slate-200">
                    {formatPrintingSummary(alloc.printing_details) ||
                      alloc.stock_item?.name ||
                      alloc.description ||
                      '-'}
                  </td>
                  <td className="p-2 border-r border-slate-200 font-mono">
                    {alloc.inward_batch?.batch_no || '-'}
                  </td>
                  <td className="p-2 uppercase font-bold text-[10px] text-emerald-800">
                    {alloc.status}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {sortBatchDetails(printOrder.batch_details).length > 0 && (
            <>
              <h2 className="text-sm font-black uppercase tracking-wider mb-2 text-slate-950">
                Batch Details (Fragrances &amp; Variant Breakdown)
              </h2>
              <table className="w-full text-left text-xs border border-slate-300 mb-8 border-collapse">
                <thead>
                  <tr className="bg-slate-200 text-slate-900 font-bold border-b border-slate-300">
                    <th className="p-2 border-r border-slate-300 w-10 text-center">#</th>
                    <th className="p-2 border-r border-slate-300">Fragrance</th>
                    <th className="p-2 border-r border-slate-300">{BATCH_VARIANTS_NAME_LABEL}</th>
                    <th className="p-2 border-r border-slate-300">Variants &amp; Quantities</th>
                    <th className="p-2 w-24 text-center">Total Qty</th>
                  </tr>
                </thead>
                <tbody>
                  {sortBatchDetails(printOrder.batch_details).map((bd, idx) => (
                    <tr key={bd.id} className="border-b border-slate-200">
                      <td className="p-2 border-r border-slate-200 text-center font-mono">{idx + 1}</td>
                      <td className="p-2 border-r border-slate-200 font-semibold">{bd.fragrance_name}</td>
                      <td className="p-2 border-r border-slate-200">
                        {formatBatchVariantsName(bd, '-')}
                      </td>
                      <td className="p-2 border-r border-slate-200 font-mono text-[11px]">
                        {(bd.variants ?? [])
                          .map((v) => `${v.variant}: ${(v.qty ?? 0).toLocaleString()}`)
                          .join(' | ')}
                      </td>
                      <td className="p-2 text-center font-mono font-bold">
                        {(bd.total_qty ?? 0).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}
    </>
  );
}
