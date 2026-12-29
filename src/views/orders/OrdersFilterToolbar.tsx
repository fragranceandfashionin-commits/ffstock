import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Check,
  ChevronDown,
  LayoutGrid,
  ListChecks,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { Card, CompactSearchSelect, SearchInput, type SearchSelectOption } from '@/components/ui';
import type { Client, UnifiedProductionOrder } from '@/lib/types/database';
import { classNames } from '@/lib/utils';
import { useMediaQuery } from '@/lib/useMediaQuery';
import type { FollowUpReadinessFilter } from '../follow-up/followUpUtils';
import type {
  ClientOrderCounts,
  ReadinessQuickCounts,
  StepBottleneckCount,
  UnifiedOrderBomFilter,
  UnifiedOrderStatusFilter,
} from './orderContextualSections';
import type { OrdersWorkspaceMode } from '../OrdersView';

export type OrderViewLayout = 'cards' | 'checklist';

export type OrdersFilterToolbarProps = {
  activeMode: OrdersWorkspaceMode;
  onModeSwitch: (nextMode: OrdersWorkspaceMode) => void;
  onPreloadMode?: (mode: OrdersWorkspaceMode) => void;
  orderViewLayout: OrderViewLayout;
  onOrderViewLayoutChange: (nextLayout: OrderViewLayout) => void;
  onPreloadLayout?: (layout: OrderViewLayout) => void;
  loading: boolean;
  orders: UnifiedProductionOrder[];
  displayedOrdersCount: number;
  pendingVendorCount: number;
  overdueVendorItems: number;
  recentlyReceivedCount: number;
  clients: Client[];
  clientOrderCounts: ClientOrderCounts;
  readinessQuickCounts: ReadinessQuickCounts;
  pendingBomOrderCount: number;
  stepBottleneckCounts: StepBottleneckCount[];
  searchQuery: string;
  onSearchQueryChange: (val: string) => void;
  statusFilter: UnifiedOrderStatusFilter;
  onStatusFilterChange: (val: UnifiedOrderStatusFilter) => void;
  activeOnly: boolean;
  onClearActiveOnly: () => void;
  selectedClientId: string;
  onSelectedClientIdChange: (val: string) => void;
  readinessFilter: FollowUpReadinessFilter;
  onReadinessFilterChange: (val: FollowUpReadinessFilter) => void;
  stepFilter: string;
  onStepFilterChange: (val: string) => void;
  bomFilter: UnifiedOrderBomFilter;
  onBomFilterChange: (val: UnifiedOrderBomFilter) => void;
  includeCompleted: boolean;
  onIncludeCompletedChange: (checked: boolean) => void;
  includeCancelled: boolean;
  onIncludeCancelledChange: (checked: boolean) => void;
  hasCompletedLoaded: boolean;
  hasCancelledLoaded: boolean;
  hasArchivedLoaded: boolean;
  hasActiveFilters: boolean;
  activeSecondaryFilterCount: number;
  showMobileSecondaryFilters: boolean;
  onToggleMobileSecondaryFilters: () => void;
  onClearAllFilters: () => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  onClearFocusIsolation: () => void;
};

const READINESS_PILLS: Array<{
  value: FollowUpReadinessFilter;
  label: string;
  activeCls: string;
}> = [
  {
    value: 'all',
    label: 'All',
    activeCls: 'border-slate-900 bg-slate-900 text-white shadow-2xs',
  },
  {
    value: 'blocked',
    label: 'Blocked',
    activeCls: 'border-rose-600 bg-rose-600 text-white shadow-2xs',
  },
  {
    value: 'pending',
    label: 'Pending Steps',
    activeCls: 'border-amber-600 bg-amber-600 text-white shadow-2xs',
  },
  {
    value: 'unconfirmed',
    label: 'Unconfirmed',
    activeCls: 'border-orange-600 bg-orange-600 text-white shadow-2xs',
  },
  {
    value: 'confirmed',
    label: 'Confirmed',
    activeCls: 'border-emerald-600 bg-emerald-600 text-white shadow-2xs',
  },
  {
    value: 'ready',
    label: 'Ready',
    activeCls: 'border-teal-600 bg-teal-600 text-white shadow-2xs',
  },
];

export function OrdersFilterToolbar({
  activeMode,
  onModeSwitch,
  onPreloadMode,
  orderViewLayout,
  onOrderViewLayoutChange,
  onPreloadLayout,
  loading,
  orders,
  displayedOrdersCount,
  pendingVendorCount,
  overdueVendorItems,
  recentlyReceivedCount,
  clients,
  clientOrderCounts,
  readinessQuickCounts,
  pendingBomOrderCount,
  stepBottleneckCounts,
  searchQuery,
  onSearchQueryChange,
  statusFilter,
  onStatusFilterChange,
  activeOnly,
  onClearActiveOnly,
  selectedClientId,
  onSelectedClientIdChange,
  readinessFilter,
  onReadinessFilterChange,
  stepFilter,
  onStepFilterChange,
  bomFilter,
  onBomFilterChange,
  includeCompleted,
  onIncludeCompletedChange,
  includeCancelled,
  onIncludeCancelledChange,
  hasCompletedLoaded,
  hasCancelledLoaded,
  hasArchivedLoaded,
  hasActiveFilters,
  activeSecondaryFilterCount,
  showMobileSecondaryFilters,
  onToggleMobileSecondaryFilters,
  onClearAllFilters,
  onExpandAll,
  onCollapseAll,
  onClearFocusIsolation,
}: OrdersFilterToolbarProps) {
  const isDesktop = useMediaQuery('(min-width: 1024px)');
  const [archiveMenuOpen, setArchiveMenuOpen] = useState(false);
  const [hideZeroSteps, setHideZeroSteps] = useState(false);
  const archiveMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!archiveMenuOpen) return;
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (archiveMenuRef.current && target && !archiveMenuRef.current.contains(target)) {
        setArchiveMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setArchiveMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [archiveMenuOpen]);

  useEffect(() => {
    if (!isDesktop && archiveMenuOpen) {
      setArchiveMenuOpen(false);
    }
  }, [isDesktop, archiveMenuOpen]);

  const activeOrdersCount = orders.filter(
    (o) => o.status === 'planning' || o.status === 'in_progress'
  ).length;
  const archivedOrdersCount = orders.length - activeOrdersCount;

  const clientOptions = useMemo<SearchSelectOption[]>(() => {
    const allOption: SearchSelectOption = {
      value: 'all',
      label: `All Clients (${clientOrderCounts.totalCount})`,
      searchText: 'all clients',
    };
    const perClient = clients.map((c) => {
      const cnt = clientOrderCounts.countsByClientId.get(c.id) ?? 0;
      const countText = `${cnt} ${cnt === 1 ? 'order' : 'orders'}`;
      return {
        value: c.id,
        label: c.name,
        sublabel: c.company_name ? `${c.company_name} · ${countText}` : countText,
        title: c.company_name ? `${c.name} (${c.company_name})` : c.name,
        searchText: `${c.name} ${c.company_name ?? ''}`.trim(),
      };
    });
    return [allOption, ...perClient];
  }, [clients, clientOrderCounts]);

  const visibleStepChips = useMemo(() => {
    if (!hideZeroSteps) return stepBottleneckCounts;
    return stepBottleneckCounts.filter(
      (st) => st.pendingOrBlockedCount > 0 || st.stepKey === stepFilter
    );
  }, [hideZeroSteps, stepBottleneckCounts, stepFilter]);

  const clientPickerNode = (
    <CompactSearchSelect
      options={clientOptions}
      value={selectedClientId || 'all'}
      onChange={(val) => {
        onClearFocusIsolation();
        onSelectedClientIdChange(val || 'all');
      }}
      placeholder={`All Clients (${clientOrderCounts.totalCount})`}
      searchPlaceholder="Search client or company..."
      ariaLabel="Filter by Client"
      size="sm"
      className={isDesktop ? 'w-48 xl:w-56 shrink-0' : 'w-full sm:w-56'}
      triggerClassName={
        selectedClientId !== 'all'
          ? 'border-indigo-300 bg-indigo-50/70 text-indigo-900 font-semibold'
          : undefined
      }
    />
  );

  const archiveActiveCount = (includeCompleted ? 1 : 0) + (includeCancelled ? 1 : 0);

  return (
    <div className="space-y-2 min-w-0">
      {/* Compact Sticky Chrome: Mode Switcher + Primary Search & Status Row */}
      <div
        data-orders-sticky-toolbar=""
        className="lg:sticky lg:top-16 lg:z-30 lg:bg-slate-50/95 lg:backdrop-blur-xs lg:py-1 space-y-2"
      >
        <div className="min-w-0 w-full flex flex-wrap items-center justify-between gap-2">
          <div className="max-w-full overflow-x-auto scrollbar-none inline-flex flex-nowrap rounded-2xl border border-slate-200 bg-white p-1 shadow-2xs gap-1">
            <button
              type="button"
              onClick={() => onModeSwitch('orders')}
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
                title={
                  archivedOrdersCount > 0
                    ? `${activeOrdersCount} active + ${archivedOrdersCount} archived loaded`
                    : `${activeOrdersCount} active orders`
                }
              >
                {archivedOrdersCount > 0
                  ? `${activeOrdersCount}+${archivedOrdersCount}`
                  : orders.length}
              </span>
            </button>

            <button
              type="button"
              onMouseEnter={() => onPreloadMode?.('by-component')}
              onFocus={() => onPreloadMode?.('by-component')}
              onClick={() => onModeSwitch('by-component')}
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
              onMouseEnter={() => onPreloadMode?.('supplier-pending')}
              onFocus={() => onPreloadMode?.('supplier-pending')}
              onClick={() => onModeSwitch('supplier-pending')}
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
                  overdueVendorItems > 0
                    ? 'bg-rose-600 text-white'
                    : activeMode === 'supplier-pending'
                    ? 'bg-slate-700 text-white'
                    : 'bg-amber-100 text-amber-800'
                )}
              >
                {pendingVendorCount}
              </span>
            </button>

            <button
              type="button"
              onMouseEnter={() => onPreloadMode?.('recent-inward')}
              onFocus={() => onPreloadMode?.('recent-inward')}
              onClick={() => onModeSwitch('recent-inward')}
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
                {recentlyReceivedCount}
              </span>
            </button>
          </div>
        </div>

        {!loading && activeMode === 'orders' && (
          <Card noPadding className="p-2 bg-white/95 border border-slate-200/80 shadow-xs rounded-2xl">
            <div className="flex flex-col lg:flex-row lg:flex-wrap gap-2 lg:items-center lg:justify-between">
              <div className="flex-1 min-w-0 lg:min-w-[360px] flex items-center gap-2">
                <div className="flex-1 min-w-0 lg:min-w-[180px] lg:max-w-xs xl:max-w-sm">
                  <SearchInput
                    value={searchQuery}
                    onChange={(val) => {
                      onClearFocusIsolation();
                      onSearchQueryChange(val);
                    }}
                    className="max-w-none"
                    placeholder="Search Order #, product, client, material, or step note..."
                  />
                </div>
                {isDesktop && clientPickerNode}
                <button
                  type="button"
                  onClick={onToggleMobileSecondaryFilters}
                  aria-expanded={showMobileSecondaryFilters}
                  className={classNames(
                    'lg:hidden inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs font-bold shrink-0 cursor-pointer transition min-h-[40px]',
                    showMobileSecondaryFilters || activeSecondaryFilterCount > 0
                      ? 'border-indigo-300 bg-indigo-50 text-indigo-700'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  )}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>
                    More Filters
                    {activeSecondaryFilterCount > 0 ? ` (${activeSecondaryFilterCount})` : ''}
                  </span>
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
                      onClearFocusIsolation();
                      onStatusFilterChange('all');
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
                      onClearFocusIsolation();
                      onStatusFilterChange('planning');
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
                      onClearFocusIsolation();
                      onStatusFilterChange('in_progress');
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
                        onClearFocusIsolation();
                        onStatusFilterChange('completed');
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
                        onClearFocusIsolation();
                        onStatusFilterChange('cancelled');
                      }}
                    >
                      Cancelled ({orders.filter((o) => o.status === 'cancelled').length})
                    </button>
                  )}
                </div>

                {isDesktop && (
                  <div className="relative" ref={archiveMenuRef}>
                    <button
                      type="button"
                      aria-haspopup="menu"
                      aria-expanded={archiveMenuOpen}
                      onClick={() => setArchiveMenuOpen((prev) => !prev)}
                      className={classNames(
                        'inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer',
                        archiveActiveCount > 0
                          ? 'border-indigo-300 bg-indigo-50 text-indigo-800'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                      )}
                      title="Include completed or cancelled orders"
                    >
                      <Archive className="h-3.5 w-3.5" />
                      <span>Archive</span>
                      {archiveActiveCount > 0 && (
                        <span className="rounded-full bg-indigo-600 text-white px-1.5 py-0.2 text-[10px] font-bold leading-tight">
                          {archiveActiveCount}
                        </span>
                      )}
                      <ChevronDown className="h-3 w-3" />
                    </button>

                    {archiveMenuOpen && (
                      <div
                        role="menu"
                        aria-label="Archive order options"
                        className="absolute right-0 mt-1.5 w-52 rounded-xl border border-slate-200 bg-white p-2 shadow-xl z-40 space-y-1.5 text-xs"
                      >
                        <label className="flex items-center gap-2 rounded-lg px-2 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={includeCompleted}
                            onChange={(e) => {
                              onClearFocusIsolation();
                              onIncludeCompletedChange(e.target.checked);
                            }}
                            className="rounded border-slate-300 text-emerald-600"
                          />
                          <span>Include Completed</span>
                        </label>
                        <label className="flex items-center gap-2 rounded-lg px-2 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={includeCancelled}
                            onChange={(e) => {
                              onClearFocusIsolation();
                              onIncludeCancelledChange(e.target.checked);
                            }}
                            className="rounded border-slate-300 text-slate-900"
                          />
                          <span>Include Cancelled</span>
                        </label>
                      </div>
                    )}
                  </div>
                )}

                <div className="flex items-center gap-1.5 sm:border-l sm:border-slate-200 sm:pl-2">
                  <div
                    role="group"
                    aria-label="Order view layout"
                    className="inline-flex rounded-lg bg-slate-100 p-0.5 text-[11px] font-bold"
                  >
                    <button
                      type="button"
                      aria-pressed={orderViewLayout === 'cards'}
                      onClick={() => onOrderViewLayoutChange('cards')}
                      className={classNames(
                        'inline-flex items-center gap-1 rounded-md px-2 py-1 transition cursor-pointer',
                        orderViewLayout === 'cards'
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      )}
                    >
                      <LayoutGrid className="h-3 w-3" />
                      <span>Cards</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={orderViewLayout === 'checklist'}
                      onMouseEnter={() => onPreloadLayout?.('checklist')}
                      onFocus={() => onPreloadLayout?.('checklist')}
                      onClick={() => onOrderViewLayoutChange('checklist')}
                      className={classNames(
                        'inline-flex items-center gap-1 rounded-md px-2 py-1 transition cursor-pointer',
                        orderViewLayout === 'checklist'
                          ? 'bg-white text-indigo-700 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      )}
                    >
                      <ListChecks className="h-3 w-3" />
                      <span>Checklist</span>
                    </button>
                  </div>

                  {orderViewLayout === 'cards' && (
                    <>
                      <button
                        type="button"
                        className="text-xs text-slate-500 hover:text-slate-900 px-2 py-1 rounded hover:bg-slate-100 cursor-pointer font-medium"
                        onClick={onExpandAll}
                      >
                        Expand All
                      </button>
                      <button
                        type="button"
                        className="text-xs text-slate-500 hover:text-slate-900 px-2 py-1 rounded hover:bg-slate-100 cursor-pointer font-medium"
                        onClick={onCollapseAll}
                      >
                        Collapse
                      </button>
                    </>
                  )}
                  <span
                    className="text-[11px] font-mono font-semibold text-slate-500 px-1.5"
                    aria-live="polite"
                  >
                    {displayedOrdersCount} / {orders.length}
                  </span>
                </div>
              </div>
            </div>
          </Card>
        )}
      </div>

      {/* Non-Sticky Row 2 — 1-Click Triage & Step Bottleneck Strip */}
      {!loading && activeMode === 'orders' && (
        <div
          className={classNames(
            'rounded-2xl border border-slate-200/80 bg-white/90 px-3 py-2 shadow-2xs flex-col gap-2 text-xs',
            showMobileSecondaryFilters ? 'flex' : 'hidden lg:flex'
          )}
        >
          {/* Mobile-only Client Picker & Inline Archive Checkboxes */}
          {!isDesktop && (
            <div className="flex flex-wrap items-center gap-2 pb-1.5 border-b border-slate-100">
              {clientPickerNode}
              <label
                className={classNames(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer transition',
                  includeCompleted
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                    : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                )}
              >
                <input
                  type="checkbox"
                  checked={includeCompleted}
                  onChange={(e) => {
                    onClearFocusIsolation();
                    onIncludeCompletedChange(e.target.checked);
                  }}
                  className="rounded border-slate-300 text-emerald-600"
                />
                Include Completed
              </label>
              <label
                className={classNames(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer transition',
                  includeCancelled
                    ? 'border-slate-400 bg-slate-200 text-slate-900'
                    : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                )}
              >
                <input
                  type="checkbox"
                  checked={includeCancelled}
                  onChange={(e) => {
                    onClearFocusIsolation();
                    onIncludeCancelledChange(e.target.checked);
                  }}
                  className="rounded border-slate-300 text-slate-900"
                />
                Include Cancelled
              </label>
            </div>
          )}

          {/* Quick Triage Pills + Composable Pending Materials Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <div
                role="group"
                aria-label="Follow-up readiness filters"
                className="flex flex-wrap items-center gap-1.5"
              >
                {READINESS_PILLS.map((pill) => {
                  const count = readinessQuickCounts[pill.value];
                  const isActive = readinessFilter === pill.value;
                  const isZero = pill.value !== 'all' && count === 0;
                  return (
                    <button
                      key={pill.value}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => {
                        onClearFocusIsolation();
                        onReadinessFilterChange(
                          isActive && pill.value !== 'all' ? 'all' : pill.value
                        );
                      }}
                      className={classNames(
                        'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer whitespace-nowrap',
                        isActive
                          ? pill.activeCls
                          : isZero
                          ? 'border-slate-200/70 bg-slate-50/70 text-slate-400 hover:text-slate-600 hover:bg-slate-100'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      )}
                    >
                      <span>{pill.label}</span>{' '}
                      <span
                        className={classNames(
                          'font-mono text-[10px]',
                          isActive ? 'opacity-90' : 'opacity-75'
                        )}
                      >
                        ({count})
                      </span>
                    </button>
                  );
                })}
              </div>

              <span className="text-slate-300 hidden sm:inline">|</span>

              <button
                type="button"
                aria-pressed={bomFilter === 'pending_bom'}
                onClick={() => {
                  onClearFocusIsolation();
                  onBomFilterChange(bomFilter === 'pending_bom' ? 'all' : 'pending_bom');
                }}
                className={classNames(
                  'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer whitespace-nowrap',
                  bomFilter === 'pending_bom'
                    ? 'border-amber-600 bg-amber-600 text-white shadow-2xs'
                    : pendingBomOrderCount === 0
                    ? 'border-slate-200/70 bg-slate-50/70 text-slate-400 hover:text-slate-600 hover:bg-slate-100'
                    : 'border-amber-200 bg-amber-50/80 text-amber-800 hover:bg-amber-100'
                )}
              >
                <span>Pending Materials</span>{' '}
                <span className="font-mono text-[10px]">({pendingBomOrderCount})</span>
              </button>
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={onClearAllFilters}
                className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer shrink-0"
              >
                Clear All Filters
              </button>
            )}
          </div>

          {/* Inline Step Bottleneck Strip */}
          {stepBottleneckCounts.length > 0 && (
            <div className="flex items-center gap-2 pt-1 border-t border-slate-100 min-w-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 shrink-0">
                Stalled Step
              </span>

              <div
                role="group"
                aria-label="Step bottleneck filters"
                className="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto sm:overflow-visible sm:flex-wrap scrollbar-none py-0.5"
              >
                {visibleStepChips.map((st) => {
                  const isSelected = stepFilter === st.stepKey;
                  const count = st.pendingOrBlockedCount;
                  const chipTone = isSelected
                    ? 'border-slate-900 bg-slate-900 text-white shadow-xs'
                    : st.blockedCount > 0
                    ? 'border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100'
                    : count > 0
                    ? 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                    : 'border-emerald-200/80 bg-emerald-50/60 text-emerald-700 hover:bg-emerald-100/70';

                  const fullDesc = `#${st.sortOrder} ${st.label} — ${count} stalled (${st.blockedCount} blocked, ${st.doneCount} done)`;

                  return (
                    <button
                      key={st.stepKey}
                      type="button"
                      aria-pressed={isSelected}
                      aria-label={fullDesc}
                      title={fullDesc}
                      onClick={() => {
                        onClearFocusIsolation();
                        onStepFilterChange(isSelected ? 'all' : st.stepKey);
                      }}
                      className={classNames(
                        'inline-flex items-center gap-1 rounded-lg border px-1.5 py-1 text-[11px] font-semibold transition cursor-pointer whitespace-nowrap shrink-0',
                        chipTone
                      )}
                    >
                      <span className="font-mono text-[10px] opacity-80">#{st.sortOrder}</span>
                      <span>{st.shortLabel}</span>
                      {count === 0 ? (
                        <Check className="h-3 w-3 shrink-0" />
                      ) : (
                        <span
                          className={classNames(
                            'rounded px-1 py-0.2 font-mono text-[10px] font-bold',
                            isSelected
                              ? 'bg-slate-700 text-white'
                              : st.blockedCount > 0
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-amber-100 text-amber-900'
                          )}
                        >
                          {count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                aria-pressed={hideZeroSteps}
                onClick={() => setHideZeroSteps((v) => !v)}
                className={classNames(
                  'shrink-0 rounded-lg border px-2 py-1 text-[10px] font-bold transition cursor-pointer whitespace-nowrap',
                  hideZeroSteps
                    ? 'border-indigo-300 bg-indigo-50 text-indigo-700'
                    : 'border-slate-200 bg-slate-50 text-slate-500 hover:text-slate-800'
                )}
                title="Hide steps with 0 pending or blocked orders"
              >
                Hide 0
              </button>
            </div>
          )}
        </div>
      )}

      {/* Slim Active-Scope Banner (only when activeOnly + archived loaded) + Mobile Clear Bar */}
      {!loading && activeMode === 'orders' && ((activeOnly && hasArchivedLoaded) || (!isDesktop && hasActiveFilters)) && (
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          {activeOnly && hasArchivedLoaded && (
            <button
              type="button"
              onClick={onClearActiveOnly}
              className="inline-flex items-center gap-1 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 px-2.5 py-0.5 font-bold hover:bg-emerald-100 transition cursor-pointer"
            >
              <span>Active Orders Only</span>
              <X className="h-3 w-3" />
            </button>
          )}
          {!isDesktop && hasActiveFilters && (
            <button
              type="button"
              onClick={onClearAllFilters}
              className="ml-auto font-semibold text-indigo-600 hover:underline cursor-pointer"
            >
              Clear All Filters
            </button>
          )}
        </div>
      )}
    </div>
  );
}
