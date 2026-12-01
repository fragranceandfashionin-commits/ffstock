import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  Download,
  ListChecks,
  Lock,
  Plus,
  ShieldAlert,
  Sparkles,
  XCircle,
} from 'lucide-react';
import {
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  PageHeader,
  SearchInput,
  TableSkeleton,
  inputClass,
} from '@/components/ui';
import { useToast } from '@/components/Toast';
import { useAuth } from '@/lib/auth';
import {
  fetchClients,
  fetchFollowUpStages,
  fetchOrdersWithFollowUps,
  initOrderFollowUp,
  updateFollowUpStep,
} from '@/lib/queries';
import { supabase } from '@/lib/supabase';
import type {
  Client,
  FollowUpStage,
  FollowUpStatus,
  OrderFollowUpStep,
  ProductionOrder,
  ProductionOrderWithFollowUp,
} from '@/lib/types/database';
import type { View } from '@/lib/types';
import type { NavigationContext } from '@/components/AppShell';
import { classNames, downloadCSV, formatDate, getErrorMessage, getTodayDateString } from '@/lib/utils';
import {
  buildFollowUpCsvRows,
  computeGlobalFollowUpKpis,
  filterFollowUpOrders,
  groupStepsByPhase,
  type FollowUpReadinessFilter,
} from './follow-up/followUpUtils';
import { FollowUpOrderCard } from './follow-up/FollowUpOrderCard';
import { QuickCreateOrderModal } from './follow-up/QuickCreateOrderModal';

export type FollowUpViewProps = {
  initialOrderId?: string;
  initialClientId?: string;
  navKey?: number;
  onViewChange?: (view: View, context?: NavigationContext) => void;
};

const READINESS_FILTERS: Array<{ id: FollowUpReadinessFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'unconfirmed', label: 'Unconfirmed' },
  { id: 'blocked', label: 'Has "No" Blockers' },
  { id: 'pending', label: 'Pending' },
  { id: 'ready', label: 'All "Yes"' },
];

export function FollowUpView({
  initialOrderId,
  initialClientId,
  navKey,
  onViewChange,
}: FollowUpViewProps) {
  const { canPerform, canAccessView } = useAuth();
  const canEdit = canPerform('manage_follow_ups');
  const canCreateOrder = canPerform('manage_orders');
  const canManageClients = canPerform('manage_clients');
  const toast = useToast();

  const [orders, setOrders] = useState<ProductionOrderWithFollowUp[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [stages, setStages] = useState<FollowUpStage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters & view toggles
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedClientId, setSelectedClientId] = useState(initialClientId || 'all');
  const [readinessFilter, setReadinessFilter] = useState<FollowUpReadinessFilter>('all');
  const [stepFilter, setStepFilter] = useState('all');
  const [includeCompleted, setIncludeCompleted] = useState(false);
  const [includeCancelled, setIncludeCancelled] = useState(false);
  const [expandedOrderIds, setExpandedOrderIds] = useState<Set<string>>(() =>
    initialOrderId ? new Set([initialOrderId]) : new Set()
  );

  // Modals & print
  const [showQuickCreate, setShowQuickCreate] = useState(false);
  const [printOrder, setPrintOrder] = useState<ProductionOrderWithFollowUp | null>(null);

  // Concurrency & lifecycle refs
  const isMountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const activeNonSilentLoadsRef = useRef(0);
  const inFlightMutationsRef = useRef(0);
  const pendingSilentReloadRef = useRef(false);
  const hasInitializedExpansionRef = useRef(Boolean(initialOrderId));
  const attemptedInitOrderIdsRef = useRef<Set<string>>(new Set());
  const stepFieldSeqRef = useRef<Map<string, number>>(new Map());
  const inflightBaselineRef = useRef<Map<string, FollowUpStatus | string | null>>(new Map());
  const realtimeTimerRef = useRef<number | null>(null);
  const printTimerRef = useRef<number | null>(null);
  const loadDataRef = useRef<(isSilent?: boolean) => Promise<void>>(async () => {});

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (realtimeTimerRef.current !== null) {
        window.clearTimeout(realtimeTimerRef.current);
      }
      if (printTimerRef.current !== null) {
        window.clearTimeout(printTimerRef.current);
      }
    };
  }, []);

  // Clear print sheet state cleanly after print dialog closes
  useEffect(() => {
    const handleAfterPrint = () => {
      if (isMountedRef.current) {
        setPrintOrder(null);
      }
    };
    window.addEventListener('afterprint', handleAfterPrint);
    return () => window.removeEventListener('afterprint', handleAfterPrint);
  }, []);

  // Prioritized deep-link & client filter effect
  useEffect(() => {
    if (initialOrderId) {
      hasInitializedExpansionRef.current = true;
      setSearchQuery('');
      setSelectedClientId('all');
      setReadinessFilter('all');
      setStepFilter('all');
      setExpandedOrderIds(new Set([initialOrderId]));
    } else if (initialClientId) {
      setSelectedClientId(initialClientId);
    }
  }, [initialOrderId, initialClientId, navKey]);

  const loadData = useCallback(
    async (isSilent = false) => {
      if (isSilent && inFlightMutationsRef.current > 0) {
        pendingSilentReloadRef.current = true;
        return;
      }

      const seq = ++loadSeqRef.current;

      if (!isSilent) {
        activeNonSilentLoadsRef.current += 1;
        setLoading(true);
        setError(null);
      }

      try {
        const [ordersData, clientsData, stagesData] = await Promise.all([
          fetchOrdersWithFollowUps({
            includeCompleted,
            includeCancelled,
            pinnedOrderId: initialOrderId,
          }),
          fetchClients(),
          fetchFollowUpStages(),
        ]);

        if (!isMountedRef.current) return;

        // If superseded by a newer load or local mutation, discard stale snapshot
        if (seq !== loadSeqRef.current || inFlightMutationsRef.current > 0) {
          if (!isSilent) {
            pendingSilentReloadRef.current = true;
          }
          return;
        }

        // Gated fallback provisioning for unseeded active orders on non-silent loads
        let finalOrders = ordersData;
        if (!isSilent && canEdit) {
          const missingActive = ordersData.filter(
            (o) =>
              (o.status === 'planning' || o.status === 'in_progress') &&
              (o.follow_up_steps?.length ?? 0) === 0 &&
              !attemptedInitOrderIdsRef.current.has(o.id)
          );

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
                seededMap.has(o.id) ? { ...o, follow_up_steps: seededMap.get(o.id) } : o
              );
            }
          }
        }

        setOrders(finalOrders);
        setClients(clientsData);
        setStages(stagesData);
        inflightBaselineRef.current.clear();

        if (!isSilent && !hasInitializedExpansionRef.current && finalOrders.length > 0) {
          hasInitializedExpansionRef.current = true;
          setExpandedOrderIds(new Set([finalOrders[0].id]));
        }
      } catch (err) {
        if (!isMountedRef.current) return;
        if (!isSilent) {
          setError(getErrorMessage(err, 'Failed to load order follow-up checklist'));
        }
      } finally {
        if (!isSilent) {
          activeNonSilentLoadsRef.current = Math.max(0, activeNonSilentLoadsRef.current - 1);
          if (isMountedRef.current && activeNonSilentLoadsRef.current === 0) {
            setLoading(false);
          }
        }
      }
    },
    [includeCompleted, includeCancelled, initialOrderId, canEdit]
  );

  useEffect(() => {
    loadDataRef.current = loadData;
  }, [loadData]);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  // Debounced Realtime subscription for multi-terminal sync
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
      .channel('follow_up_realtime_changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'order_follow_up_steps' },
        scheduleSilentReload
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'production_orders' },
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

  const patchOrderStepField = useCallback(
    (orderId: string, stepId: string, patch: Partial<OrderFollowUpStep>) => {
      setOrders((prev) =>
        prev.map((order) => {
          if (order.id !== orderId) return order;
          return {
            ...order,
            follow_up_steps: (order.follow_up_steps ?? []).map((step) =>
              step.id === stepId ? { ...step, ...patch } : step
            ),
          };
        })
      );
    },
    []
  );

  const handleStatusChange = useCallback(
    async (orderId: string, stepId: string, nextStatus: FollowUpStatus) => {
      const targetOrder = orders.find((o) => o.id === orderId);
      const targetStep = targetOrder?.follow_up_steps?.find((s) => s.id === stepId);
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
        toast.error(getErrorMessage(err, 'Failed to update step status'));
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        drainPendingSilentReload();
      }
    },
    [orders, patchOrderStepField, toast, drainPendingSilentReload]
  );

  const handleMessageSave = useCallback(
    async (orderId: string, stepId: string, nextMessage: string): Promise<boolean> => {
      const targetOrder = orders.find((o) => o.id === orderId);
      const targetStep = targetOrder?.follow_up_steps?.find((s) => s.id === stepId);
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
        toast.error(getErrorMessage(err, 'Failed to save custom message'));
        return false;
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        drainPendingSilentReload();
      }
    },
    [orders, patchOrderStepField, toast, drainPendingSilentReload]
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

  const handlePrintOrder = useCallback((order: ProductionOrderWithFollowUp) => {
    setPrintOrder(order);
    if (printTimerRef.current !== null) {
      window.clearTimeout(printTimerRef.current);
    }
    printTimerRef.current = window.setTimeout(() => {
      printTimerRef.current = null;
      window.print();
    }, 250);
  }, []);

  const kpis = useMemo(() => computeGlobalFollowUpKpis(orders), [orders]);

  const filteredOrders = useMemo(
    () =>
      filterFollowUpOrders(orders, {
        searchQuery,
        clientId: selectedClientId,
        readiness: readinessFilter,
        stepKey: stepFilter,
      }),
    [orders, searchQuery, selectedClientId, readinessFilter, stepFilter]
  );

  const hasActiveFilters = Boolean(
    searchQuery.trim() ||
      selectedClientId !== 'all' ||
      readinessFilter !== 'all' ||
      stepFilter !== 'all'
  );

  const handleClearFilters = () => {
    setSearchQuery('');
    setSelectedClientId('all');
    setReadinessFilter('all');
    setStepFilter('all');
  };

  const toggleExpand = (orderId: string) => {
    hasInitializedExpansionRef.current = true;
    setExpandedOrderIds((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  };

  const handleExportCsv = () => {
    if (filteredOrders.length === 0) return;
    const { headers, rows } = buildFollowUpCsvRows(filteredOrders);
    downloadCSV(`order-follow-up-${getTodayDateString()}.csv`, headers, rows);
    toast.success(`Exported ${filteredOrders.length} order(s) to CSV.`);
  };

  const handleOrderCreated = (newOrder: ProductionOrder) => {
    setShowQuickCreate(false);
    hasInitializedExpansionRef.current = true;
    handleClearFilters();
    setExpandedOrderIds(new Set([newOrder.id]));
    void loadDataRef.current(true);
  };

  const sortedClientsForFilter = useMemo(
    () => [...clients].sort((a, b) => a.name.localeCompare(b.name)),
    [clients]
  );

  return (
    <>
      <div
        className={classNames(
          'mx-auto max-w-7xl px-4 sm:px-6 py-6 space-y-6',
          printOrder ? 'print:hidden' : undefined
        )}
      >
        <PageHeader
          title="Order Follow Up"
          subtitle="Track all 15 commercial, artwork, coating, printing, and packaging checkpoints per production order."
          action={
            <div className="flex flex-wrap items-center gap-2">
              {!canEdit && (
                <span className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-700">
                  <Lock className="h-3.5 w-3.5" />
                  Read-Only Mode
                </span>
              )}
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
              {canCreateOrder && (
                <Button type="button" size="sm" onClick={() => setShowQuickCreate(true)}>
                  <Plus className="h-4 w-4" />
                  <span>Quick Order</span>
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
            <Button type="button" variant="outline" size="sm" onClick={() => void loadData(false)}>
              Retry
            </Button>
          </div>
        )}

        {/* Active-Only KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <Card className="p-4">
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-500">
              <span>Active Orders</span>
              <ListChecks className="h-4 w-4 text-slate-400" />
            </div>
            <p className="mt-2 text-2xl font-black text-slate-900">{kpis.activeOrders}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">Planning &amp; In Progress</p>
          </Card>

          <Card className="p-4">
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-emerald-700">
              <span>Order Confirmed</span>
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            </div>
            <p className="mt-2 text-2xl font-black text-emerald-700">{kpis.confirmedOrders}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">Confirmed by party</p>
          </Card>

          <Card className="p-4">
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-rose-700">
              <span>Blocked &quot;No&quot; Items</span>
              <ShieldAlert className="h-4 w-4 text-rose-600" />
            </div>
            <p className="mt-2 text-2xl font-black text-rose-700">{kpis.blockedOrders}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">Orders with blockers</p>
          </Card>

          <Card className="p-4">
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-indigo-700">
              <span>Ready 15/15</span>
              <Sparkles className="h-4 w-4 text-indigo-600" />
            </div>
            <p className="mt-2 text-2xl font-black text-indigo-700">{kpis.readyOrders}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">All steps marked Yes</p>
          </Card>
        </div>

        {/* Filter & Search Bar */}
        <Card className="p-4 space-y-3">
          <div className="flex flex-col lg:flex-row gap-3 lg:items-center lg:justify-between">
            <div className="flex flex-col sm:flex-row gap-2.5 flex-1">
              <SearchInput
                value={searchQuery}
                onChange={setSearchQuery}
                placeholder="Search PO, product, party, or custom note…"
              />

              <select
                aria-label="Filter by client"
                className={classNames(inputClass, 'sm:w-52')}
                value={selectedClientId}
                onChange={(e) => setSelectedClientId(e.target.value)}
              >
                <option value="all">All Clients</option>
                {sortedClientsForFilter.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.company_name ? ` (${c.company_name})` : ''}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by pending or blocked step"
                className={classNames(inputClass, 'sm:w-56')}
                value={stepFilter}
                onChange={(e) => setStepFilter(e.target.value)}
              >
                <option value="all">All Stalled Steps</option>
                {stages.map((st) => (
                  <option key={st.step_key} value={st.step_key}>
                    {st.sort_order}. {st.label} (Pending/No)
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  hasInitializedExpansionRef.current = true;
                  setExpandedOrderIds(new Set(filteredOrders.map((o) => o.id)));
                }}
                disabled={filteredOrders.length === 0}
              >
                Expand All
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  hasInitializedExpansionRef.current = true;
                  setExpandedOrderIds(new Set());
                }}
                disabled={expandedOrderIds.size === 0}
              >
                Collapse All
              </Button>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-2 border-t border-slate-100">
            <div className="flex flex-wrap items-center gap-1.5">
              {READINESS_FILTERS.map((f) => {
                const active = readinessFilter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setReadinessFilter(f.id)}
                    className={classNames(
                      'rounded-xl px-3 py-1.5 text-xs font-bold border transition cursor-pointer',
                      active
                        ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    )}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs font-semibold text-slate-600">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                  checked={includeCompleted}
                  onChange={(e) => setIncludeCompleted(e.target.checked)}
                />
                <span>Include Completed</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                  checked={includeCancelled}
                  onChange={(e) => setIncludeCancelled(e.target.checked)}
                />
                <span>Include Cancelled</span>
              </label>
            </div>
          </div>
        </Card>

        {/* Order Follow-Up List */}
        {loading ? (
          <Card className="p-4">
            <TableSkeleton rows={6} cols={4} />
          </Card>
        ) : orders.length === 0 ? (
          <EmptyState
            icon={ClipboardCheck}
            title="No Production Orders Found"
            description="Create a production order to begin tracking its 15 follow-up milestones."
            action={
              canCreateOrder ? (
                <Button type="button" onClick={() => setShowQuickCreate(true)}>
                  <Plus className="h-4 w-4" />
                  Create First Order
                </Button>
              ) : onViewChange && canAccessView('orders') ? (
                <Button type="button" variant="outline" onClick={() => onViewChange('orders')}>
                  Go to Orders
                </Button>
              ) : undefined
            }
          />
        ) : filteredOrders.length === 0 ? (
          <EmptyState
            icon={XCircle}
            title="No Orders Match Active Filters"
            description="Adjust your search term, client selection, readiness bucket, or step filter."
            action={
              hasActiveFilters ? (
                <Button type="button" variant="outline" onClick={handleClearFilters}>
                  Clear All Filters
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="space-y-4">
            {filteredOrders.map((order) => (
              <FollowUpOrderCard
                key={order.id}
                order={order}
                isExpanded={expandedOrderIds.has(order.id)}
                canEdit={canEdit}
                canAccessView={canAccessView}
                onToggleExpand={toggleExpand}
                onStatusChange={(orderId, stepId, nextStatus) =>
                  void handleStatusChange(orderId, stepId, nextStatus)
                }
                onMessageSave={handleMessageSave}
                onCopySummary={(msg) => void handleCopySummary(msg)}
                onPrint={handlePrintOrder}
                onViewChange={onViewChange}
              />
            ))}
          </div>
        )}

        {canCreateOrder && (
          <QuickCreateOrderModal
            isOpen={showQuickCreate}
            onClose={() => setShowQuickCreate(false)}
            clients={clients}
            canManageClients={canManageClients}
            onClientCreated={(created) =>
              setClients((prev) =>
                [...prev, created].sort((a, b) => a.name.localeCompare(b.name))
              )
            }
            onOrderCreated={handleOrderCreated}
            onMutationStart={() => {
              loadSeqRef.current += 1;
              inFlightMutationsRef.current += 1;
            }}
            onMutationEnd={() => {
              inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
              drainPendingSilentReload();
            }}
          />
        )}
      </div>

      {/* Static Printable Follow-Up Sheet (Sibling Outside print:hidden Wrapper) */}
      {printOrder && (
        <div className="hidden print:block bg-white p-6 text-black">
          <div className="border-b-2 border-slate-900 pb-3 mb-4 flex justify-between items-start">
            <div>
              <h1 className="text-xl font-black uppercase tracking-wider">
                Fragrance &amp; Fashion — Order Follow-Up Sheet
              </h1>
              <p className="text-xs text-slate-700 mt-0.5">
                Party: {printOrder.client?.name || 'N/A'}
                {printOrder.client?.company_name ? ` (${printOrder.client.company_name})` : ''}
              </p>
            </div>
            <div className="text-right text-xs font-mono">
              <p className="text-base font-bold">{printOrder.order_no}</p>
              <p>Product: {printOrder.product_name}</p>
              <p>Qty: {printOrder.total_qty.toLocaleString()}</p>
              {printOrder.due_date && <p>Due: {formatDate(printOrder.due_date)}</p>}
            </div>
          </div>

          <div className="space-y-4">
            {groupStepsByPhase(printOrder.follow_up_steps).map((phaseGroup) => (
              <div key={phaseGroup.phase} className="space-y-1.5">
                <h2 className="text-xs font-bold uppercase tracking-wider border-b border-slate-300 pb-1">
                  Phase {phaseGroup.phaseNumber}: {phaseGroup.phase}
                </h2>
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-300 text-left">
                      <th className="py-1 w-8">#</th>
                      <th className="py-1 w-52">Milestone</th>
                      <th className="py-1 w-20">Party</th>
                      <th className="py-1 w-20">Status</th>
                      <th className="py-1">Custom Message</th>
                      <th className="py-1 w-32">Updated By</th>
                    </tr>
                  </thead>
                  <tbody>
                    {phaseGroup.steps.map((step) => (
                      <tr key={step.id} className="border-b border-slate-200">
                        <td className="py-1.5 font-mono">{step.sort_order}</td>
                        <td className="py-1.5 font-semibold">{step.label}</td>
                        <td className="py-1.5 uppercase">{step.party_type}</td>
                        <td className="py-1.5 font-bold uppercase">{step.status}</td>
                        <td className="py-1.5">{step.custom_message || '—'}</td>
                        <td className="py-1.5">
                          {step.updated_by || step.updated_by_user_id ? step.updated_by || 'Operator' : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
