import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Box,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Droplets,
  ExternalLink,
  Layers,
  LayoutList,
  Lock,
  Package,
  SlidersHorizontal,
  Sparkles,
  Table2,
  Tag,
  XCircle,
} from 'lucide-react';
import { Card, EmptyState, SearchInput, inputClass } from '@/components/ui';
import type { NavigationContext } from '@/components/AppShell';
import type { View } from '@/lib/types';
import type {
  Client,
  FinishingLotStatus,
  FollowUpStatus,
  Item,
  MaterialAllocation,
  OrderBatchDetail,
  OrderBatchDetailVariant,
  PrintingBottleEntry,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { classNames, formatDate, getTodayDateString } from '@/lib/utils';
import { useMediaQuery } from '@/lib/useMediaQuery';
import { CoatingStatusBadge } from './CoatingStatusBadge';
import {
  formatPrintingSummary,
  isCoatingComponent,
  isServiceComponent,
  type PrintingTrackEntry,
} from './orderBomUtils';
import { NotApplicableButton } from './NotApplicableButton';
import { SectionSlotsBody } from './SectionSlotsBody';
import {
  CONTEXTUAL_SECTIONS,
  buildOrderComponentSlices,
  computeComponentCategorySummaries,
  type ComponentCategoryStatusFilter,
  type ContextualSectionId,
} from './orderContextualSections';
import type { AllocationDraftOverride } from './useUnifiedOrdersData';

export type ComponentTrackerPanelProps = {
  orders: UnifiedProductionOrder[];
  clients: Client[];
  items: Item[];
  suppliers: Supplier[];
  canEditOrders: boolean;
  canEditFollowUps: boolean;
  canAllocateStockBom: boolean;
  canReverseAllocation: boolean;
  canSendCoating?: boolean;
  canReceiveCoating?: boolean;
  finishingLotsByAllocationId?: Map<string, FinishingLotStatus[]>;
  canAccessView: (view: View) => boolean;
  duplicatingAllocId: string | null;
  missingStickerStagesInDb?: boolean;
  hasArchivedLoaded?: boolean;
  selectedCategory: ContextualSectionId;
  onSelectedCategoryChange: (category: ContextualSectionId) => void;
  statusFilter: ComponentCategoryStatusFilter;
  onStatusFilterChange: (status: ComponentCategoryStatusFilter) => void;
  searchQuery: string;
  onSearchQueryChange: (query: string) => void;
  selectedClientId: string;
  onSelectedClientIdChange: (clientId: string) => void;
  viewLayout: 'edit' | 'summary';
  onViewLayoutChange: (layout: 'edit' | 'summary') => void;
  onFocusOrder: (orderId: string) => void;
  onViewChange?: (view: View, context?: NavigationContext) => void;
  onStepStatusChange: (orderId: string, stepId: string, nextStatus: FollowUpStatus) => void;
  onStepMessageSave: (orderId: string, stepId: string, nextMessage: string) => Promise<boolean>;
  onAllocationFieldChange: (
    allocationId: string,
    field: keyof MaterialAllocation,
    value: string | number | PrintingBottleEntry[] | null
  ) => Promise<boolean>;
  onDuplicateAllocationRow: (orderId: string, alloc: MaterialAllocation) => void;
  onAddCustomRow: (orderId: string, componentName: string) => Promise<boolean>;
  onDeleteAllocationRow: (allocationId: string, componentName: string) => void;
  onAddBatchDetail: (
    orderId: string,
    payload: {
      fragrance_name: string;
      party_name?: string | null;
      variants: OrderBatchDetailVariant[];
    }
  ) => Promise<boolean>;
  onUpdateBatchDetail: (
    orderId: string,
    batchDetailId: string,
    patch: Partial<Pick<OrderBatchDetail, 'fragrance_name' | 'party_name' | 'variants'>>
  ) => Promise<boolean>;
  onDeleteBatchDetail: (orderId: string, batchDetailId: string) => Promise<boolean>;
  onInitiateReceive: (
    alloc: MaterialAllocation,
    order: UnifiedProductionOrder,
    drafts?: AllocationDraftOverride
  ) => void;
  onOpenCustomReceive: (
    alloc: MaterialAllocation,
    order: UnifiedProductionOrder,
    drafts?: AllocationDraftOverride
  ) => void;
  onRevertAllocation: (
    alloc: MaterialAllocation,
    orderStatus: UnifiedProductionOrder['status']
  ) => void;
  onMarkNotApplicable?: (
    alloc: MaterialAllocation,
    order: UnifiedProductionOrder
  ) => Promise<boolean> | void;
  onOpenNewSkuModal: (target: {
    id: string;
    component_name: string;
    initialCategory: string;
    initialName: string;
  }) => void;
  onInitFollowUpSteps: (orderId: string) => Promise<boolean>;
  sharedPrintingTrackRef?: React.MutableRefObject<Map<string, PrintingTrackEntry>>;
};

const CATEGORY_ICONS: Record<ContextualSectionId, typeof Package> = {
  bottles_finish: Package,
  box_keyline: Box,
  cap_atomizer: Sparkles,
  sticker_labels: Tag,
  cards_packaging: Layers,
  raw_material_custom: Droplets,
};

const STEP_PILL_STYLE: Record<FollowUpStatus, { label: string; cls: string }> = {
  yes: { label: 'Yes', cls: 'bg-emerald-600 text-white border-emerald-600' },
  no: { label: 'No', cls: 'bg-rose-600 text-white border-rose-600' },
  pending: { label: 'Pending', cls: 'bg-amber-100 text-amber-800 border-amber-300' },
};

/**
 * Cross-order category tracker allowing operators to inspect and update
 * all Stickers, Bottles, Boxes, Caps, Packaging, or Batch Details across
 * every active order on a single screen.
 */
export function ComponentTrackerPanel({
  orders,
  clients,
  items,
  suppliers,
  canEditOrders,
  canEditFollowUps,
  canAllocateStockBom,
  canReverseAllocation,
  canSendCoating = false,
  canReceiveCoating = false,
  finishingLotsByAllocationId,
  canAccessView,
  duplicatingAllocId,
  missingStickerStagesInDb = false,
  hasArchivedLoaded = false,
  selectedCategory,
  onSelectedCategoryChange,
  statusFilter,
  onStatusFilterChange,
  searchQuery,
  onSearchQueryChange,
  selectedClientId,
  onSelectedClientIdChange,
  viewLayout,
  onViewLayoutChange,
  onFocusOrder,
  onViewChange,
  onStepStatusChange,
  onStepMessageSave,
  onAllocationFieldChange,
  onDuplicateAllocationRow,
  onAddCustomRow,
  onDeleteAllocationRow,
  onAddBatchDetail,
  onUpdateBatchDetail,
  onDeleteBatchDetail,
  onInitiateReceive,
  onOpenCustomReceive,
  onRevertAllocation,
  onMarkNotApplicable,
  onOpenNewSkuModal,
  onInitFollowUpSteps,
  sharedPrintingTrackRef,
}: ComponentTrackerPanelProps) {
  const isDesktopLayout = useMediaQuery('(min-width: 1024px)');
  const today = getTodayDateString();
  const [collapsedSliceIds, setCollapsedSliceIds] = useState<Set<string>>(new Set());

  const supplierMap = useMemo(() => new Map(suppliers.map((s) => [s.id, s])), [suppliers]);
  const summaries = useMemo(() => computeComponentCategorySummaries(orders), [orders]);

  const baseSlices = useMemo(
    () =>
      buildOrderComponentSlices(orders, selectedCategory, {
        searchQuery,
        clientId: selectedClientId,
        status: 'all',
      }),
    [orders, selectedCategory, searchQuery, selectedClientId]
  );

  const visibleSlices = useMemo(() => {
    if (statusFilter === 'all') return baseSlices;
    if (statusFilter === 'action_needed') {
      return baseSlices.filter((s) => s.section.hasActionNeeded);
    }
    if (statusFilter === 'blocked') {
      return baseSlices.filter((s) => s.section.stepsNoCount > 0);
    }
    return baseSlices.filter((s) => !s.section.hasActionNeeded);
  }, [baseSlices, statusFilter]);

  const counts = useMemo(() => {
    let actionNeeded = 0;
    let blocked = 0;
    let done = 0;
    for (const s of baseSlices) {
      if (s.section.hasActionNeeded) actionNeeded += 1;
      else done += 1;
      if (s.section.stepsNoCount > 0) blocked += 1;
    }
    return { total: baseSlices.length, actionNeeded, blocked, done };
  }, [baseSlices]);

  const activeCategoryMeta =
    CONTEXTUAL_SECTIONS.find((s) => s.id === selectedCategory) ?? CONTEXTUAL_SECTIONS[0];

  const hasFilters = Boolean(
    searchQuery.trim() || selectedClientId !== 'all' || statusFilter !== 'all'
  );

  const toggleSlice = (orderId: string) => {
    setCollapsedSliceIds((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  };

  const collapseDoneSlices = () => {
    setCollapsedSliceIds(
      new Set(visibleSlices.filter((s) => !s.section.hasActionNeeded).map((s) => s.order.id))
    );
  };
  const collapseAllSlices = () =>
    setCollapsedSliceIds(new Set(visibleSlices.map((s) => s.order.id)));
  const expandAllSlices = () => setCollapsedSliceIds(new Set());

  return (
    <div className="space-y-3">
      {/* Category Selector Pills */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2">
        {CONTEXTUAL_SECTIONS.map((sec) => {
          const Icon = CATEGORY_ICONS[sec.id] ?? Package;
          const summary = summaries[sec.id];
          const isSelected = selectedCategory === sec.id;
          const openOrders = summary?.actionOrdersCount ?? 0;
          const blockedOrders = summary?.blockedOrdersCount ?? 0;
          const doneOrders = summary?.doneOrdersCount ?? 0;

          const badgeLabel =
            blockedOrders > 0 && openOrders > 0
              ? `${blockedOrders} blocked · ${openOrders} open`
              : blockedOrders > 0
              ? `${blockedOrders} blocked`
              : openOrders > 0
              ? `${openOrders} open`
              : doneOrders > 0
              ? '✓ Done'
              : '0';

          return (
            <button
              key={sec.id}
              type="button"
              onClick={() => {
                onSelectedCategoryChange(sec.id);
                onStatusFilterChange('all');
              }}
              aria-pressed={isSelected}
              className={classNames(
                'flex items-center justify-between gap-2 rounded-2xl border px-3 py-2 text-left transition cursor-pointer min-w-0',
                isSelected
                  ? 'border-slate-900 bg-slate-900 text-white shadow-sm'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
              )}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <Icon
                  className={classNames(
                    'h-4 w-4 shrink-0',
                    isSelected ? 'text-indigo-300' : 'text-slate-500'
                  )}
                />
                <span className="text-xs font-bold truncate">{sec.shortTitle}</span>
              </div>
              <span
                className={classNames(
                  'shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold font-mono',
                  blockedOrders > 0
                    ? 'bg-rose-600 text-white'
                    : openOrders > 0
                    ? isSelected
                      ? 'bg-amber-400 text-slate-950'
                      : 'bg-amber-100 text-amber-800'
                    : doneOrders > 0
                    ? isSelected
                      ? 'bg-emerald-500 text-white'
                      : 'bg-emerald-100 text-emerald-700'
                    : isSelected
                    ? 'bg-slate-700 text-slate-200'
                    : 'bg-slate-100 text-slate-500'
                )}
              >
                {badgeLabel}
              </span>
            </button>
          );
        })}
      </div>

      {/* Filter, Status & View Layout Bar */}
      <Card className="p-2.5 sm:p-3 bg-white/95 border border-slate-200/80 shadow-xs rounded-2xl">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          <div className="flex-1 min-w-0 lg:max-w-md">
            <SearchInput
              value={searchQuery}
              onChange={onSearchQueryChange}
              className="max-w-none"
              placeholder={`Search ${activeCategoryMeta.shortTitle} by order #, client, product, or note...`}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-0.5 text-xs font-semibold text-slate-600 gap-0.5">
              <button
                type="button"
                onClick={() => onStatusFilterChange('all')}
                className={classNames(
                  'px-2.5 py-1 rounded-lg transition cursor-pointer',
                  statusFilter === 'all'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'hover:text-slate-900'
                )}
              >
                All ({counts.total})
              </button>
              <button
                type="button"
                onClick={() => onStatusFilterChange('action_needed')}
                className={classNames(
                  'px-2.5 py-1 rounded-lg transition cursor-pointer',
                  statusFilter === 'action_needed'
                    ? 'bg-white text-amber-700 shadow-sm'
                    : 'hover:text-slate-900'
                )}
              >
                Pending ({counts.actionNeeded})
              </button>
              <button
                type="button"
                onClick={() => onStatusFilterChange('blocked')}
                className={classNames(
                  'px-2.5 py-1 rounded-lg transition cursor-pointer',
                  statusFilter === 'blocked'
                    ? 'bg-white text-rose-700 shadow-sm'
                    : 'hover:text-slate-900'
                )}
              >
                Blocked ({counts.blocked})
              </button>
              <button
                type="button"
                onClick={() => onStatusFilterChange('done')}
                className={classNames(
                  'px-2.5 py-1 rounded-lg transition cursor-pointer',
                  statusFilter === 'done'
                    ? 'bg-white text-emerald-700 shadow-sm'
                    : 'hover:text-slate-900'
                )}
              >
                Done ({counts.done})
              </button>
            </div>

            <select
              className={`${inputClass} w-full sm:w-auto max-w-full sm:max-w-[220px] py-1.5 text-xs`}
              value={selectedClientId}
              onChange={(e) => onSelectedClientIdChange(e.target.value)}
              aria-label="Filter category orders by Client"
            >
              <option value="all">All Clients ({clients.length})</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} {c.company_name ? `(${c.company_name})` : ''}
                </option>
              ))}
            </select>

            <div
              className="inline-flex rounded-xl bg-slate-100 p-0.5 text-xs font-semibold text-slate-600 gap-0.5"
              role="group"
              aria-label="Component view layout"
            >
              <button
                type="button"
                onClick={() => onViewLayoutChange('edit')}
                className={classNames(
                  'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg transition cursor-pointer',
                  viewLayout === 'edit'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'hover:text-slate-900'
                )}
                title="Show full inline-editable rows per order"
              >
                <LayoutList className="h-3.5 w-3.5" />
                <span>Inline Edit</span>
              </button>
              <button
                type="button"
                onClick={() => onViewLayoutChange('summary')}
                className={classNames(
                  'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg transition cursor-pointer',
                  viewLayout === 'summary'
                    ? 'bg-white text-indigo-700 shadow-sm'
                    : 'hover:text-slate-900'
                )}
                title="Compare all orders in a compact 1-row-per-order table"
              >
                <Table2 className="h-3.5 w-3.5" />
                <span>Summary Table</span>
              </button>
            </div>

            {viewLayout === 'edit' && visibleSlices.length > 0 && (
              <div className="inline-flex items-center gap-1 border-l border-slate-200 pl-2 text-[11px]">
                {counts.done > 0 && (
                  <button
                    type="button"
                    onClick={collapseDoneSlices}
                    className="text-slate-600 hover:text-slate-900 px-1.5 py-1 rounded hover:bg-slate-100 cursor-pointer font-medium"
                  >
                    Collapse Done
                  </button>
                )}
                <button
                  type="button"
                  onClick={expandAllSlices}
                  className="text-slate-500 hover:text-slate-900 px-1.5 py-1 rounded hover:bg-slate-100 cursor-pointer font-medium"
                >
                  Expand All
                </button>
                <button
                  type="button"
                  onClick={collapseAllSlices}
                  className="text-slate-500 hover:text-slate-900 px-1.5 py-1 rounded hover:bg-slate-100 cursor-pointer font-medium"
                >
                  Collapse All
                </button>
              </div>
            )}

            {hasFilters && (
              <button
                type="button"
                onClick={() => {
                  onSearchQueryChange('');
                  onSelectedClientIdChange('all');
                  onStatusFilterChange('all');
                }}
                className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer px-1"
              >
                Reset
              </button>
            )}
          </div>
        </div>
        {hasArchivedLoaded && (
          <p className="mt-2 pt-2 border-t border-slate-100 text-[11px] text-slate-500">
            By Component tracks <strong>active</strong> orders only (archived completed/cancelled orders remain visible in By Order).
          </p>
        )}
      </Card>

      {/* Order Category Rows */}
      {visibleSlices.length === 0 ? (
        <EmptyState
          icon={CheckCircle2}
          title={`No orders to show in ${activeCategoryMeta.title}`}
          description={
            hasFilters
              ? 'Try clearing or adjusting your search, status, or client filters.'
              : 'Create a production order to track components here.'
          }
        />
      ) : viewLayout === 'summary' ? (
        !isDesktopLayout ? (
          <div className="space-y-2.5">
            {visibleSlices.map(({ order, section }) => {
              const isOrderOverdue = Boolean(order.due_date && order.due_date < today);
              const batchCount = order.batch_details?.length ?? 0;
              const batchUnits = (order.batch_details ?? []).reduce(
                (sum, b) => sum + (b.total_qty || 0),
                0
              );

              return (
                <Card
                  key={`sum-card-${selectedCategory}-${order.id}`}
                  className="p-3.5 bg-white border border-slate-200/90 rounded-2xl shadow-2xs space-y-2.5 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onFocusOrder(order.id)}
                          className="font-mono text-xs font-bold bg-slate-900 text-white hover:bg-indigo-700 px-2 py-0.5 rounded-md transition cursor-pointer"
                        >
                          {order.order_no}
                        </button>
                        <span className="font-bold text-slate-900 truncate">{order.product_name}</span>
                      </div>
                      <div className="text-[11px] text-slate-600 mt-0.5">
                        {order.client?.name || 'Direct Order'}
                        {order.client?.company_name ? ` (${order.client.company_name})` : ''}
                        {' • '}
                        <span className="font-mono font-semibold text-slate-800">
                          {order.total_qty.toLocaleString()}
                        </span>{' '}
                        units
                        {order.due_date && (
                          <span className={isOrderOverdue ? ' text-rose-600 font-bold' : ''}>
                            {' • '}Due {formatDate(order.due_date)}
                          </span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onFocusOrder(order.id)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold text-indigo-700 bg-white border border-slate-200 hover:bg-indigo-50 transition cursor-pointer shrink-0"
                    >
                      Open
                      <ExternalLink className="h-3 w-3" />
                    </button>
                  </div>

                  {section.steps.length > 0 && (
                    <div className="space-y-1.5">
                      {section.steps.map((step) => {
                        const meta = STEP_PILL_STYLE[step.status];
                        return (
                          <div
                            key={step.id}
                            className="rounded-lg border border-slate-100 bg-slate-50/70 px-2.5 py-1.5 space-y-1"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[11px] font-medium text-slate-700">
                                {step.label}
                              </span>
                              {canEditFollowUps ? (
                                <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 gap-0.5">
                                  {(['yes', 'no', 'pending'] as const).map((st) => (
                                    <button
                                      key={st}
                                      type="button"
                                      onClick={() => onStepStatusChange(order.id, step.id, st)}
                                      className={classNames(
                                        'min-h-[40px] sm:min-h-[34px] px-2 py-0.5 rounded text-[10px] font-bold transition cursor-pointer',
                                        step.status === st
                                          ? STEP_PILL_STYLE[st].cls
                                          : 'text-slate-500 hover:bg-slate-100'
                                      )}
                                    >
                                      {STEP_PILL_STYLE[st].label}
                                    </button>
                                  ))}
                                </div>
                              ) : (
                                <span className={classNames('px-2 py-0.5 rounded border text-[10px] font-bold', meta.cls)}>
                                  {meta.label}
                                </span>
                              )}
                            </div>
                            {step.custom_message && (
                              <div className="text-[10px] text-slate-600 break-words">
                                Note: {step.custom_message}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {selectedCategory === 'raw_material_custom' && (
                    <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 px-2.5 py-1.5 text-[11px] text-indigo-900">
                      <span className="inline-flex items-center gap-1.5 font-semibold">
                        <Droplets className="h-3 w-3 shrink-0" />
                        {batchCount} {batchCount === 1 ? 'fragrance' : 'fragrances'} ({batchUnits.toLocaleString()} units)
                      </span>
                    </div>
                  )}

                  {section.allocations.length > 0 && (
                    <div className="space-y-1">
                      {section.allocations.map((alloc) => {
                        const isReceived = alloc.status === 'received';
                        const isService = isServiceComponent(alloc.component_name);
                        const isCoating = isCoatingComponent(alloc.component_name);
                        const coatingLots = isCoating
                          ? finishingLotsByAllocationId?.get(alloc.id)
                          : undefined;
                        const hasAtVendor = Boolean(
                          coatingLots?.some((l) => l.qty_at_vendor > 0)
                        );
                        const hasCoatingHistory = Boolean(
                          coatingLots?.some((l) => l.qty_sent > 0)
                        );
                        const canActCoating =
                          isCoating &&
                          (hasAtVendor ? canReceiveCoating : canSendCoating);
                        return (
                          <div
                            key={alloc.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-white px-2.5 py-1.5"
                          >
                            <div className="min-w-0">
                              <span className="font-semibold text-slate-900">{alloc.component_name}</span>
                              {alloc.description && (
                                <span className="text-slate-500 ml-1">• {alloc.description}</span>
                              )}
                            </div>
                            {isCoating ? (
                              <div className="inline-flex flex-wrap items-center gap-1">
                                <CoatingStatusBadge alloc={alloc} lots={coatingLots} compact />
                                {canActCoating && (!isReceived || hasAtVendor) && (
                                  <button
                                    type="button"
                                    onClick={() => onInitiateReceive(alloc, order)}
                                    className={`rounded-md text-white px-2.5 py-1 text-[10px] font-bold cursor-pointer min-h-[40px] ${
                                      hasAtVendor
                                        ? 'bg-emerald-600 hover:bg-emerald-700'
                                        : 'bg-amber-600 hover:bg-amber-700'
                                    }`}
                                  >
                                    {hasAtVendor ? 'Receive Coated' : 'Send to Coloring'}
                                  </button>
                                )}
                                {canEditOrders && !hasCoatingHistory && onMarkNotApplicable && (
                                  <NotApplicableButton
                                    componentName={alloc.component_name}
                                    size="touch"
                                    onTrigger={() => onMarkNotApplicable(alloc, order)}
                                  />
                                )}
                              </div>
                            ) : isReceived ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                                <CheckCircle2 className="h-3 w-3" />
                                {isService ? 'Done' : alloc.inward_batch?.batch_no || 'Received'}
                              </span>
                            ) : canEditOrders || (alloc.source === 'stock' && canAllocateStockBom) ? (
                              <div className="inline-flex flex-wrap items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => onInitiateReceive(alloc, order)}
                                  className="rounded-md bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1 text-[10px] font-bold cursor-pointer min-h-[40px]"
                                >
                                  {isService ? 'Mark Done' : alloc.source === 'stock' ? 'Allocate' : 'Receive'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onOpenCustomReceive(alloc, order)}
                                  className="p-1.5 rounded border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 cursor-pointer min-h-[40px] min-w-[40px] flex items-center justify-center"
                                  aria-label={`Custom receive options for ${alloc.component_name}`}
                                >
                                  <SlidersHorizontal className="h-3 w-3" />
                                </button>
                                {canEditOrders && onMarkNotApplicable && (
                                  <NotApplicableButton
                                    componentName={alloc.component_name}
                                    size="touch"
                                    onTrigger={() => onMarkNotApplicable(alloc, order)}
                                  />
                                )}
                              </div>
                            ) : (
                              <span className="rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                                Pending
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Card>
              );
            })}
          </div>
        ) : (
        <Card className="overflow-hidden border border-slate-200/90 bg-white rounded-2xl shadow-2xs p-0">
          <div className="overflow-x-auto">
            <table className="w-full table-fixed text-left text-xs border-collapse min-w-[920px]">
              <thead>
                <tr className="bg-slate-100/90 text-slate-700 font-semibold border-b border-slate-200 text-[11px]">
                  <th className="py-2 px-2.5 w-[13%]">Order #</th>
                  <th className="py-2 px-2.5 w-[17%]">Client &amp; Product</th>
                  <th className="py-2 px-2.5 w-[8%] text-right">Qty</th>
                  <th className="py-2 px-2.5 w-[28%]">Checkpoints</th>
                  <th className="py-2 px-2.5 w-[25%]">
                    {selectedCategory === 'raw_material_custom'
                      ? 'Batch Details & Custom Items'
                      : 'Materials & Status'}
                  </th>
                  <th className="py-2 px-2.5 w-[9%] text-right">Open</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleSlices.map(({ order, section }) => {
                  const isOrderOverdue = Boolean(order.due_date && order.due_date < today);
                  const batchCount = order.batch_details?.length ?? 0;
                  const batchUnits = (order.batch_details ?? []).reduce(
                    (sum, b) => sum + (b.total_qty || 0),
                    0
                  );

                  return (
                    <tr key={`sum-${selectedCategory}-${order.id}`} className="hover:bg-slate-50/70 align-top">
                      <td className="py-2 px-2.5 min-w-0">
                        <button
                          type="button"
                          onClick={() => onFocusOrder(order.id)}
                          className="font-mono text-xs font-bold bg-slate-900 text-white hover:bg-indigo-700 px-2 py-0.5 rounded-md inline-block transition cursor-pointer max-w-full truncate"
                          title={`Open ${order.order_no}`}
                        >
                          {order.order_no}
                        </button>
                        {order.due_date && (
                          <div
                            className={classNames(
                              'mt-1 text-[11px] font-mono truncate',
                              isOrderOverdue ? 'text-rose-600 font-bold' : 'text-slate-500'
                            )}
                          >
                            Due {formatDate(order.due_date)}
                          </div>
                        )}
                      </td>

                      <td className="py-2 px-2.5 min-w-0">
                        <div className="font-bold text-slate-900 truncate" title={order.product_name}>
                          {order.product_name}
                        </div>
                        <div
                          className="text-[11px] text-slate-600 truncate"
                          title={`${order.client?.name || 'Direct Order'}${
                            order.client?.company_name ? ` (${order.client.company_name})` : ''
                          }`}
                        >
                          {order.client?.name || 'Direct Order'}
                          {order.client?.company_name ? ` (${order.client.company_name})` : ''}
                        </div>
                      </td>

                      <td className="py-2 px-2.5 text-right font-mono font-semibold text-slate-800">
                        {order.total_qty.toLocaleString()}
                      </td>

                      <td className="py-2 px-2.5 min-w-0">
                        {section.steps.length === 0 ? (
                          <span className="text-[11px] text-slate-400">No steps</span>
                        ) : (
                          <div className="space-y-1.5 min-w-0 max-w-full">
                            {section.steps.map((step) => {
                              const meta = STEP_PILL_STYLE[step.status];
                              return (
                                <div
                                  key={step.id}
                                  className="rounded-lg border border-slate-100 bg-slate-50/60 px-2 py-1 space-y-0.5 min-w-0 max-w-full"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                                    <span
                                      className="text-[11px] font-medium text-slate-700 truncate max-w-full"
                                      title={step.label}
                                    >
                                      {step.label}
                                    </span>
                                    {canEditFollowUps ? (
                                      <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 gap-0.5 shrink-0">
                                        {(['yes', 'no', 'pending'] as const).map((st) => (
                                          <button
                                            key={st}
                                            type="button"
                                            onClick={() => onStepStatusChange(order.id, step.id, st)}
                                            className={classNames(
                                              'min-h-[30px] px-2 py-0.5 rounded text-[10px] font-bold transition cursor-pointer',
                                              step.status === st
                                                ? STEP_PILL_STYLE[st].cls
                                                : 'text-slate-500 hover:bg-slate-100'
                                            )}
                                          >
                                            {STEP_PILL_STYLE[st].label}
                                          </button>
                                        ))}
                                      </div>
                                    ) : (
                                      <span
                                        className={classNames(
                                          'px-1.5 py-0.5 rounded border text-[10px] font-bold shrink-0',
                                          meta.cls
                                        )}
                                      >
                                        {meta.label}
                                      </span>
                                    )}
                                  </div>
                                  {step.custom_message && (
                                    <div className="text-[10px] text-slate-600 truncate" title={step.custom_message}>
                                      Note: {step.custom_message}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </td>

                      <td className="py-2 px-2.5 min-w-0">
                        <div className="space-y-1.5 min-w-0 max-w-full">
                          {selectedCategory === 'raw_material_custom' && (
                            <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 px-2 py-1 text-[11px] text-indigo-900 space-y-0.5 min-w-0">
                              <div className="inline-flex items-center gap-1.5 font-semibold max-w-full truncate">
                                <Droplets className="h-3 w-3 shrink-0" />
                                <span className="truncate">
                                  {batchCount} {batchCount === 1 ? 'fragrance' : 'fragrances'} ({batchUnits.toLocaleString()} units)
                                </span>
                              </div>
                              {batchCount > 0 && (
                                <div className="text-[10px] text-indigo-800 truncate">
                                  {(order.batch_details ?? [])
                                    .map((b) => `${b.fragrance_name} (${b.total_qty.toLocaleString()})`)
                                    .join(' • ')}
                                </div>
                              )}
                            </div>
                          )}

                          {section.allocations.map((alloc) => {
                            const isReceived = alloc.status === 'received';
                            const isService = isServiceComponent(alloc.component_name);
                            const vendorName =
                              alloc.source === 'vendor'
                                ? alloc.vendor_id
                                  ? supplierMap.get(alloc.vendor_id)?.name
                                  : 'No Supplier'
                                : 'In-House';
                            const isOverdue =
                              !isReceived &&
                              alloc.source === 'vendor' &&
                              Boolean(alloc.timeline && alloc.timeline < today);
                            const rowQty = alloc.qty && alloc.qty > 0 ? alloc.qty : order.total_qty;
                            const printingSummary = formatPrintingSummary(alloc.printing_details);
                            const specDisplay = [printingSummary, alloc.description]
                              .filter(Boolean)
                              .join(' • ');

                            return (
                              <div
                                key={alloc.id}
                                className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-slate-100 bg-white px-2 py-1 min-w-0 max-w-full"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="truncate">
                                    <span className="font-semibold text-slate-900">
                                      {alloc.component_name}
                                    </span>
                                    {rowQty !== order.total_qty && (
                                      <span className="ml-1.5 font-mono text-[10px] text-amber-700 bg-amber-50 border border-amber-200 px-1 rounded">
                                        {rowQty.toLocaleString()}
                                      </span>
                                    )}
                                    {specDisplay && (
                                      <span className="text-slate-500 ml-1" title={specDisplay}>
                                        • {specDisplay}
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[10px] text-slate-500 truncate">
                                    {vendorName}
                                    {alloc.timeline ? (
                                      <span className={isOverdue ? ' text-rose-600 font-bold' : ''}>
                                        {' '}• Due {formatDate(alloc.timeline)}
                                      </span>
                                    ) : null}
                                  </div>
                                </div>

                                {isCoatingComponent(alloc.component_name) ? (
                                  <div className="inline-flex flex-wrap items-center gap-1 shrink-0">
                                    <CoatingStatusBadge
                                      alloc={alloc}
                                      lots={finishingLotsByAllocationId?.get(alloc.id)}
                                      compact
                                    />
                                    {(() => {
                                      const lots = finishingLotsByAllocationId?.get(alloc.id);
                                      const hasAtVendor = Boolean(lots?.some((l) => l.qty_at_vendor > 0));
                                      const hasHist = Boolean(lots?.some((l) => l.qty_sent > 0));
                                      const canAct = hasAtVendor ? canReceiveCoating : canSendCoating;
                                      return (
                                        <>
                                          {canAct && (!isReceived || hasAtVendor) && (
                                            <button
                                              type="button"
                                              onClick={() => onInitiateReceive(alloc, order)}
                                              className={`rounded-md text-white px-2 py-0.5 text-[10px] font-bold cursor-pointer ${
                                                hasAtVendor
                                                  ? 'bg-emerald-600 hover:bg-emerald-700'
                                                  : 'bg-amber-600 hover:bg-amber-700'
                                              }`}
                                            >
                                              {hasAtVendor ? 'Receive Coated' : 'Send to Coloring'}
                                            </button>
                                          )}
                                          {canEditOrders && !hasHist && onMarkNotApplicable && (
                                            <NotApplicableButton
                                              componentName={alloc.component_name}
                                              size="xs"
                                              onTrigger={() => onMarkNotApplicable(alloc, order)}
                                            />
                                          )}
                                        </>
                                      );
                                    })()}
                                  </div>
                                ) : isReceived ? (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-700 shrink-0">
                                    <CheckCircle2 className="h-3 w-3" />
                                    {isService
                                      ? 'Done'
                                      : alloc.inward_batch?.batch_no
                                      ? alloc.inward_batch.batch_no
                                      : alloc.receipt_id
                                      ? 'Received'
                                      : 'Verified'}
                                  </span>
                                ) : canEditOrders || (alloc.source === 'stock' && canAllocateStockBom) ? (
                                  <div className="inline-flex flex-wrap items-center gap-1 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => onInitiateReceive(alloc, order)}
                                      className="rounded-md bg-emerald-600 hover:bg-emerald-700 text-white px-2 py-0.5 text-[10px] font-bold cursor-pointer"
                                    >
                                      {isService ? 'Mark Done' : alloc.source === 'stock' ? 'Allocate' : 'Receive'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onOpenCustomReceive(alloc, order)}
                                      className="p-1 rounded border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 cursor-pointer"
                                      title={
                                        isService
                                          ? 'Custom Processed Qty / Finishing Vendor'
                                          : 'Custom Qty / Location / Link SKU'
                                      }
                                      aria-label={`Custom receive options for ${alloc.component_name}`}
                                    >
                                      <SlidersHorizontal className="h-3 w-3" />
                                    </button>
                                    {canEditOrders && onMarkNotApplicable && (
                                      <NotApplicableButton
                                        componentName={alloc.component_name}
                                        size="xs"
                                        onTrigger={() => onMarkNotApplicable(alloc, order)}
                                      />
                                    )}
                                  </div>
                                ) : (
                                  <span className="rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-800 shrink-0">
                                    Pending
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </td>

                      <td className="py-2 px-2 text-right">
                        <button
                          type="button"
                          onClick={() => onFocusOrder(order.id)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold text-indigo-700 bg-white border border-slate-200 hover:bg-indigo-50 hover:border-indigo-200 transition cursor-pointer whitespace-nowrap"
                        >
                          Open
                          <ExternalLink className="h-3 w-3" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
        )
      ) : (
        <div className="space-y-2.5">
          {visibleSlices.map(({ order, section, orderConfirmedStatus }) => {
            const isArchived = order.status === 'completed' || order.status === 'cancelled';
            const isOrderReadOnly = !canEditOrders || isArchived;
            const isFollowUpReadOnly = !canEditFollowUps || isArchived;
            const isOrderOverdue = !isArchived && Boolean(order.due_date && order.due_date < today);
            const isSliceCollapsed = collapsedSliceIds.has(order.id);

            return (
              <Card
                key={`${selectedCategory}-${order.id}`}
                className="overflow-hidden border border-slate-200/90 bg-white rounded-2xl shadow-2xs p-0"
              >
                {/* Compact Order Context Header */}
                <div className="px-3.5 py-2 bg-slate-50/90 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => toggleSlice(order.id)}
                      aria-expanded={!isSliceCollapsed}
                      aria-label={`Toggle ${order.order_no} section`}
                      className="p-1 rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition cursor-pointer shrink-0"
                    >
                      {isSliceCollapsed ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronUp className="h-3.5 w-3.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => onFocusOrder(order.id)}
                      className="font-mono text-xs font-bold bg-slate-900 text-white hover:bg-indigo-700 px-2 py-0.5 rounded-lg transition cursor-pointer"
                      title={`Open ${order.order_no}`}
                    >
                      {order.order_no}
                    </button>

                    {canAccessView('clients') && order.client_id ? (
                      <button
                        type="button"
                        onClick={() => onViewChange?.('clients', { clientId: order.client_id })}
                        className="inline-flex items-center gap-1 text-xs font-bold text-indigo-900 hover:text-indigo-700 hover:underline cursor-pointer"
                      >
                        <Building2 className="h-3.5 w-3.5 text-indigo-600" />
                        {order.client?.name || 'Direct Order'}
                        {order.client?.company_name ? ` (${order.client.company_name})` : ''}
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-slate-800">
                        <Building2 className="h-3.5 w-3.5 text-slate-500" />
                        {order.client?.name || 'Direct Order'}
                      </span>
                    )}

                    <span className="text-slate-300">&bull;</span>
                    <span className="text-sm font-bold text-slate-900">{order.product_name}</span>

                    <span className="inline-flex items-center gap-1 text-xs text-slate-600 font-mono">
                      <Package className="h-3.5 w-3.5 text-slate-400" />
                      {order.total_qty.toLocaleString()} units
                    </span>

                    {order.due_date && (
                      <span
                        className={classNames(
                          'inline-flex items-center gap-1 text-xs',
                          isOrderOverdue ? 'text-rose-700 font-bold' : 'text-slate-600'
                        )}
                      >
                        <Calendar className="h-3.5 w-3.5" />
                        {formatDate(order.due_date)}
                        {isOrderOverdue && (
                          <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700 border border-rose-200">
                            Overdue
                          </span>
                        )}
                      </span>
                    )}

                    {isArchived && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-700">
                        <Lock className="h-3 w-3" />
                        {order.status}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {orderConfirmedStatus !== 'yes' && (
                      <span
                        className={classNames(
                          'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-bold',
                          orderConfirmedStatus === 'no'
                            ? 'bg-rose-50 text-rose-700 border-rose-200'
                            : 'bg-slate-100 text-slate-600 border-slate-200'
                        )}
                      >
                        {orderConfirmedStatus === 'no' ? (
                          <XCircle className="h-3 w-3" />
                        ) : (
                          <Clock className="h-3 w-3" />
                        )}
                        {orderConfirmedStatus === 'no' ? 'Order Rejected' : 'Unconfirmed'}
                      </span>
                    )}

                    {section.bomTotalCount > 0 && (
                      <span
                        className={classNames(
                          'px-2 py-0.5 rounded-full text-[11px] font-bold border',
                          section.bomPendingCount === 0
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-amber-50 text-amber-800 border-amber-200'
                        )}
                      >
                        {section.bomReceivedCount}/{section.bomTotalCount} Received
                      </span>
                    )}

                    {section.stepsTotalCount > 0 ? (
                      <span
                        className={classNames(
                          'px-2 py-0.5 rounded-full text-[11px] font-bold border inline-flex items-center gap-1',
                          section.stepsNoCount > 0
                            ? 'bg-rose-50 text-rose-700 border-rose-200'
                            : section.stepsPendingCount === 0
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                        )}
                      >
                        {section.stepsNoCount > 0 && <AlertTriangle className="h-3 w-3" />}
                        {section.stepsNoCount > 0
                          ? `${section.stepsNoCount} Blocked`
                          : `${section.stepsYesCount}/${section.stepsTotalCount} Done`}
                      </span>
                    ) : (
                      section.stepsNotApplicableCount > 0 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border border-slate-200 bg-slate-100 text-slate-600">
                          <Ban className="h-3 w-3 text-slate-500" />
                          Steps N/A
                        </span>
                      )
                    )}

                    <button
                      type="button"
                      onClick={() => onFocusOrder(order.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-indigo-700 bg-white border border-slate-200 hover:bg-indigo-50 hover:border-indigo-200 transition cursor-pointer"
                      title={`Open full order ${order.order_no}`}
                    >
                      Open Order
                      <ExternalLink className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {/* Directly Visible Category Content (collapsible per-order) */}
                {!isSliceCollapsed && (
                <div className="p-2.5 sm:p-3">
                  <SectionSlotsBody
                    section={section}
                    order={order}
                    items={items}
                    suppliers={suppliers}
                    today={today}
                    isDesktopLayout={isDesktopLayout}
                    canEditOrders={canEditOrders}
                    canEditFollowUps={canEditFollowUps}
                    canAllocateStockBom={canAllocateStockBom}
                    canReverseAllocation={canReverseAllocation}
                    canSendCoating={canSendCoating}
                    canReceiveCoating={canReceiveCoating}
                    canAccessOutward={canAccessView('outward')}
                    finishingLotsByAllocationId={finishingLotsByAllocationId}
                    canAccessItems={canAccessView('items')}
                    isOrderReadOnly={isOrderReadOnly}
                    isFollowUpReadOnly={isFollowUpReadOnly}
                    isArchived={isArchived}
                    duplicatingAllocId={duplicatingAllocId}
                    missingStickerStagesInDb={missingStickerStagesInDb}
                    onStepStatusChange={onStepStatusChange}
                    onStepMessageSave={onStepMessageSave}
                    onAllocationFieldChange={onAllocationFieldChange}
                    onDuplicateAllocationRow={onDuplicateAllocationRow}
                    onDeleteAllocationRow={onDeleteAllocationRow}
                    onAddCustomRow={onAddCustomRow}
                    onAddBatchDetail={onAddBatchDetail}
                    onUpdateBatchDetail={onUpdateBatchDetail}
                    onDeleteBatchDetail={onDeleteBatchDetail}
                    onInitiateReceive={onInitiateReceive}
                    onOpenCustomReceive={onOpenCustomReceive}
                    onRevertAllocation={onRevertAllocation}
                    onMarkNotApplicable={onMarkNotApplicable}
                    onOpenNewSkuModal={onOpenNewSkuModal}
                    onInitFollowUpSteps={onInitFollowUpSteps}
                    onViewChange={onViewChange}
                    sharedPrintingTrackRef={sharedPrintingTrackRef}
                  />
                </div>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
