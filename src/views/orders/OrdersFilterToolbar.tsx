import { SlidersHorizontal } from 'lucide-react';
import { Card, SearchInput, inputClass } from '@/components/ui';
import type { Client, FollowUpStage, UnifiedProductionOrder } from '@/lib/types/database';
import { classNames } from '@/lib/utils';
import type { FollowUpReadinessFilter } from '../follow-up/followUpUtils';
import type {
  UnifiedOrderBomFilter,
  UnifiedOrderStatusFilter,
} from './orderContextualSections';
import type { OrdersWorkspaceMode } from '../OrdersView';

export type OrdersFilterToolbarProps = {
  activeMode: OrdersWorkspaceMode;
  onModeSwitch: (nextMode: OrdersWorkspaceMode) => void;
  loading: boolean;
  orders: UnifiedProductionOrder[];
  displayedOrdersCount: number;
  pendingVendorCount: number;
  overdueVendorItems: number;
  recentlyReceivedCount: number;
  clients: Client[];
  normalizedStages: FollowUpStage[];
  searchQuery: string;
  onSearchQueryChange: (val: string) => void;
  statusFilter: UnifiedOrderStatusFilter;
  onStatusFilterChange: (val: UnifiedOrderStatusFilter) => void;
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

export function OrdersFilterToolbar({
  activeMode,
  onModeSwitch,
  loading,
  orders,
  displayedOrdersCount,
  pendingVendorCount,
  overdueVendorItems,
  recentlyReceivedCount,
  clients,
  normalizedStages,
  searchQuery,
  onSearchQueryChange,
  statusFilter,
  onStatusFilterChange,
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
  const activeOrdersCount = orders.filter(
    (o) => o.status === 'planning' || o.status === 'in_progress'
  ).length;
  const archivedOrdersCount = orders.length - activeOrdersCount;

  return (
    <div className="space-y-2">
      {/* Compact Sticky Chrome: Mode Switcher + Primary Search & Status Row */}
      <div className="lg:sticky lg:top-16 lg:z-30 lg:bg-slate-50/95 lg:backdrop-blur-xs lg:py-1 space-y-2">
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
            <div className="flex flex-col lg:flex-row gap-2 lg:items-center lg:justify-between">
              <div className="flex-1 min-w-0 lg:max-w-md flex items-center gap-2">
                <SearchInput
                  value={searchQuery}
                  onChange={(val) => {
                    onClearFocusIsolation();
                    onSearchQueryChange(val);
                  }}
                  className="max-w-none"
                  placeholder="Search Order #, product, client, material, or step note..."
                />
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

                <div className="flex items-center gap-1 sm:border-l sm:border-slate-200 sm:pl-2">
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

      {/* Non-Sticky Secondary Filters Bar (keeps sticky chrome lean on laptops) */}
      {!loading && activeMode === 'orders' && (
        <div
          className={classNames(
            'rounded-2xl border border-slate-200/80 bg-white/90 px-3 py-2 shadow-2xs flex-wrap items-center gap-2 text-xs',
            showMobileSecondaryFilters ? 'flex' : 'hidden lg:flex'
          )}
        >
          <select
            className={`${inputClass} w-full sm:w-auto max-w-full sm:max-w-[210px] py-1 text-xs`}
            value={selectedClientId}
            onChange={(e) => {
              onClearFocusIsolation();
              onSelectedClientIdChange(e.target.value);
            }}
            aria-label="Filter by Client"
          >
            <option value="all">All Clients ({clients.length})</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} {c.company_name ? `(${c.company_name})` : ''}
              </option>
            ))}
          </select>

          <select
            className={`${inputClass} w-full sm:w-auto max-w-full sm:max-w-[200px] py-1 text-xs`}
            value={readinessFilter}
            onChange={(e) => {
              onClearFocusIsolation();
              onReadinessFilterChange(e.target.value as FollowUpReadinessFilter);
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
              onClearFocusIsolation();
              onStepFilterChange(e.target.value);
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
              bomFilter === 'pending_bom'
                ? 'border-amber-300 bg-amber-50 text-amber-800'
                : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
            )}
          >
            <input
              type="checkbox"
              checked={bomFilter === 'pending_bom'}
              onChange={(e) => {
                onClearFocusIsolation();
                onBomFilterChange(e.target.checked ? 'pending_bom' : 'all');
              }}
              className="rounded border-slate-300 text-amber-600"
            />
            Pending Materials Only
          </label>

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
                onClearFocusIsolation();
                onIncludeCompletedChange(e.target.checked);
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
                onClearFocusIsolation();
                onIncludeCancelledChange(e.target.checked);
              }}
              className="rounded border-slate-300 text-slate-900"
            />
            Include Cancelled
          </label>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={onClearAllFilters}
              className="ml-auto text-xs font-semibold text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer"
            >
              Clear All Filters
            </button>
          )}
        </div>
      )}
    </div>
  );
}
