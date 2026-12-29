import { AlertTriangle, CheckCircle2, ClipboardList, Clock, ShieldAlert } from 'lucide-react';
import type { FollowUpReadinessFilter } from '../follow-up/followUpUtils';
import type { UnifiedOrderBomFilter, UnifiedOrderKpis } from './orderContextualSections';
import type { OrdersWorkspaceMode } from '../OrdersView';
import { classNames } from '@/lib/utils';

export type OrdersKpiStripProps = {
  kpis: UnifiedOrderKpis;
  blockedOrdersCount: number;
  activeMode: OrdersWorkspaceMode;
  hasActiveFilters: boolean;
  hasFocusedOrder: boolean;
  readinessFilter: FollowUpReadinessFilter;
  bomFilter: UnifiedOrderBomFilter;
  onSelectActiveOrders: () => void;
  onToggleConfirmed: () => void;
  onToggleBlocked: () => void;
  onTogglePendingMaterials: () => void;
  onSelectOverdueVendor: () => void;
  onPreloadOverdueVendor?: () => void;
};

export function OrdersKpiStrip({
  kpis,
  blockedOrdersCount,
  activeMode,
  hasActiveFilters,
  hasFocusedOrder,
  readinessFilter,
  bomFilter,
  onSelectActiveOrders,
  onToggleConfirmed,
  onToggleBlocked,
  onTogglePendingMaterials,
  onSelectOverdueVendor,
  onPreloadOverdueVendor,
}: OrdersKpiStripProps) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-2">
      <button
        type="button"
        onClick={onSelectActiveOrders}
        className={classNames(
          'text-left p-2 sm:px-3 sm:py-2 rounded-xl border bg-white shadow-2xs hover:border-slate-300 transition cursor-pointer flex items-center justify-between gap-2',
          activeMode === 'orders' && !hasActiveFilters && !hasFocusedOrder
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
        onClick={onToggleConfirmed}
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
        onClick={onToggleBlocked}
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
        onClick={onTogglePendingMaterials}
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
        onMouseEnter={() => onPreloadOverdueVendor?.()}
        onFocus={() => onPreloadOverdueVendor?.()}
        onClick={onSelectOverdueVendor}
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
  );
}
