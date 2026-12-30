import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  FileText,
  Filter,
  Lock,
  MessageCircle,
  MoreVertical,
  Package,
  Pencil,
  Printer,
  Repeat,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { Button, Card, type SearchSelectOption } from '@/components/ui';
import type { NavigationContext } from '@/components/AppShell';
import type { View } from '@/lib/types';
import type {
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
import { classNames, formatDate, getTodayDateString, normalizePhoneForWhatsApp } from '@/lib/utils';
import { useMediaQuery } from '@/lib/useMediaQuery';
import { FollowUpStepRow } from '../follow-up/FollowUpStepRow';
import {
  buildWhatsAppFollowUpMessage,
  computeOrderFollowUpStats,
  sortFollowUpSteps,
  type FollowUpReadinessFilter,
} from '../follow-up/followUpUtils';
import { isAllocationApplicable, type PrintingTrackEntry } from './orderBomUtils';
import { MatchedOrderContextBody } from './MatchedOrderContextBody';
import { NotApplicableDrawer } from './NotApplicableDrawer';
import { SectionSlotsBody } from './SectionSlotsBody';
import {
  groupOrderIntoContextualSections,
  type ContextualSectionId,
  type MatchedOrderContext,
  type RetainedOrderTargets,
} from './orderContextualSections';
import type { AllocationDraftOverride } from './useUnifiedOrdersData';

export type OrderCardUiState = {
  actionNeededOnly: boolean;
  focusedSectionId: ContextualSectionId | null;
  collapsedSections: Set<ContextualSectionId>;
  isFilterSeededFocus?: boolean;
  isFilterSeededCollapse?: boolean;
};

export type UnifiedOrderCardProps = {
  order: UnifiedProductionOrder;
  isExpanded: boolean;
  uiState?: OrderCardUiState;
  onUiStateChange?: (orderId: string, updater: (prev: OrderCardUiState) => OrderCardUiState) => void;
  matchedContext?: MatchedOrderContext;
  retainedTargets?: RetainedOrderTargets;
  readinessFilter?: FollowUpReadinessFilter;
  isRecentlyResolved?: boolean;
  items: Item[];
  suppliers: Supplier[];
  canEditOrders: boolean;
  canEditFollowUps: boolean;
  canAllocateStockBom: boolean;
  canReverseAllocation: boolean;
  canSendCoating?: boolean;
  canReceiveCoating?: boolean;
  finishingLotsByAllocationId?: Map<string, FinishingLotStatus[]>;
  canAccessItems?: boolean;
  canAccessView?: (view: View) => boolean;
  today?: string;
  sharedPrintingTrackRef?: React.MutableRefObject<Map<string, PrintingTrackEntry>>;
  precomputedSupplierOptions?: SearchSelectOption[];
  precomputedSkuOptionsByCategory?: Map<string, SearchSelectOption[]>;
  duplicatingAllocId: string | null;
  onToggleExpand: (orderId: string) => void;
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
  onRestoreNotApplicable?: (
    alloc: MaterialAllocation,
    order: UnifiedProductionOrder
  ) => Promise<boolean> | void;
  onOpenNewSkuModal: (target: {
    id: string;
    component_name: string;
    initialCategory: string;
    initialName: string;
  }) => void;
  onCopySummary: (message: string) => void;
  onPrintOrder: (order: UnifiedProductionOrder, mode: 'job_card' | 'follow_up' | 'combined') => void;
  onInitFollowUpSteps: (orderId: string) => Promise<boolean>;
  missingStickerStagesInDb?: boolean;
  onJumpToCategory?: (sectionId: ContextualSectionId) => void;
  onRequestEditOrder: (order: UnifiedProductionOrder) => void;
  onRequestCompleteOrder: (order: UnifiedProductionOrder) => void;
  onRequestCancelOrder: (order: UnifiedProductionOrder) => void;
  onRequestReopenOrder: (order: UnifiedProductionOrder) => void;
  onRequestRepeatOrder: (order: UnifiedProductionOrder) => void;
  onRequestDeleteOrder: (order: UnifiedProductionOrder) => void;
};

const ORDER_STATUS_BADGE: Record<
  UnifiedProductionOrder['status'],
  { label: string; cls: string }
> = {
  planning: { label: 'Planning', cls: 'bg-amber-100 text-amber-800 border-amber-200' },
  in_progress: { label: 'In Progress', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  completed: { label: 'Completed', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  cancelled: { label: 'Cancelled', cls: 'bg-slate-100 text-slate-700 border-slate-300' },
};

const SECTION_JUMP_LABELS: Record<ContextualSectionId, string> = {
  bottles_finish: '1. Bottles',
  box_keyline: '2. Box',
  cap_atomizer: '3. Cap',
  sticker_labels: '4. Sticker',
  cards_packaging: '5. Cello',
  raw_material_custom: '6. Batch',
};

export const UnifiedOrderCard = memo(function UnifiedOrderCard({
  order,
  isExpanded,
  uiState,
  onUiStateChange,
  matchedContext,
  retainedTargets,
  readinessFilter = 'all',
  isRecentlyResolved = false,
  items,
  suppliers,
  canEditOrders,
  canEditFollowUps,
  canAllocateStockBom,
  canReverseAllocation,
  canSendCoating = false,
  canReceiveCoating = false,
  finishingLotsByAllocationId,
  canAccessItems,
  canAccessView,
  today: propToday,
  sharedPrintingTrackRef,
  precomputedSupplierOptions,
  precomputedSkuOptionsByCategory,
  duplicatingAllocId,
  onToggleExpand,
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
  onRestoreNotApplicable,
  onOpenNewSkuModal,
  onCopySummary,
  onPrintOrder,
  onInitFollowUpSteps,
  missingStickerStagesInDb = false,
  onJumpToCategory,
  onRequestEditOrder,
  onRequestCompleteOrder,
  onRequestCancelOrder,
  onRequestReopenOrder,
  onRequestRepeatOrder,
  onRequestDeleteOrder,
}: UnifiedOrderCardProps) {
  const [localUiState, setLocalUiState] = useState<OrderCardUiState>({
    actionNeededOnly: false,
    focusedSectionId: null,
    collapsedSections: new Set(),
  });
  const effectiveUiState = uiState ?? localUiState;
  const actionNeededOnly = effectiveUiState.actionNeededOnly;
  const focusedSectionId = effectiveUiState.focusedSectionId;
  const collapsedSections = effectiveUiState.collapsedSections;

  const updateUiState = useCallback(
    (updater: (prev: OrderCardUiState) => OrderCardUiState) => {
      if (onUiStateChange) {
        onUiStateChange(order.id, updater);
      } else {
        setLocalUiState(updater);
      }
    },
    [onUiStateChange, order.id]
  );
  const setActionNeededOnly = (next: boolean | ((prev: boolean) => boolean)) => {
    updateUiState((prev) => ({
      ...prev,
      actionNeededOnly: typeof next === 'function' ? next(prev.actionNeededOnly) : next,
    }));
  };
  const setFocusedSectionId = (next: ContextualSectionId | null) => {
    updateUiState((prev) => ({
      ...prev,
      focusedSectionId: next,
      isFilterSeededFocus: false,
    }));
  };
  const setCollapsedSections = (
    next: Set<ContextualSectionId> | ((prev: Set<ContextualSectionId>) => Set<ContextualSectionId>)
  ) => {
    updateUiState((prev) => ({
      ...prev,
      collapsedSections: typeof next === 'function' ? next(prev.collapsedSections) : next,
      isFilterSeededCollapse: false,
    }));
  };

  const [printMenuOpen, setPrintMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [initializingSteps, setInitializingSteps] = useState(false);

  const printMenuRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const isDesktopLayout = useMediaQuery('(min-width: 1024px)');

  useEffect(() => {
    if (!printMenuOpen && !moreMenuOpen) return;
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (printMenuOpen && printMenuRef.current && target && !printMenuRef.current.contains(target)) {
        setPrintMenuOpen(false);
      }
      if (moreMenuOpen && moreMenuRef.current && target && !moreMenuRef.current.contains(target)) {
        setMoreMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPrintMenuOpen(false);
        setMoreMenuOpen(false);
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
  }, [printMenuOpen, moreMenuOpen]);

  const effectiveToday = propToday ?? getTodayDateString();
  const today = effectiveToday;
  const effectiveCanAccessItems = canAccessItems ?? (canAccessView ? canAccessView('items') : false);
  const isArchived = order.status === 'completed' || order.status === 'cancelled';
  const isOrderReadOnly = !canEditOrders || isArchived;
  const isFollowUpReadOnly = !canEditFollowUps || isArchived;
  const isOrderOverdue = !isArchived && Boolean(order.due_date && order.due_date < effectiveToday);

  const [showNotApplicableDrawer, setShowNotApplicableDrawer] = useState(false);

  const allocations = order.material_allocations;
  const applicableAllocations = useMemo(
    () => allocations.filter(isAllocationApplicable),
    [allocations]
  );
  const notApplicableAllocations = useMemo(
    () => allocations.filter((a) => a.status === 'not_applicable'),
    [allocations]
  );
  const steps = useMemo(() => sortFollowUpSteps(order.follow_up_steps), [order.follow_up_steps]);
  const followUpStats = useMemo(
    () => computeOrderFollowUpStats(steps, allocations),
    [steps, allocations]
  );

  const totalBom = applicableAllocations.length;
  const receivedBom = useMemo(
    () => applicableAllocations.filter((a) => a.status === 'received').length,
    [applicableAllocations]
  );
  const bomPct = totalBom > 0 ? Math.round((receivedBom / totalBom) * 100) : 0;
  const allBomReceived = totalBom > 0 && receivedBom === totalBom;
  const allMaterialsNotApplicable = totalBom === 0 && notApplicableAllocations.length > 0;

  useEffect(() => {
    if (notApplicableAllocations.length === 0) {
      setShowNotApplicableDrawer(false);
    }
  }, [notApplicableAllocations.length]);

  const grouped = useMemo(
    () => (isExpanded ? groupOrderIntoContextualSections(allocations, steps) : null),
    [isExpanded, allocations, steps]
  );
  const hasSectionContent = (sec: {
    id: ContextualSectionId;
    bomTotalCount: number;
    stepsTotalCount: number;
  }) => sec.bomTotalCount > 0 || sec.stepsTotalCount > 0 || sec.id === 'raw_material_custom';
  const completedSectionsCount = useMemo(
    () =>
      grouped
        ? grouped.sections.filter((s) => hasSectionContent(s) && !s.hasActionNeeded).length
        : 0,
    [grouped]
  );
  const visibleSections = useMemo(
    () =>
      grouped
        ? grouped.sections.filter((s) => {
            if (focusedSectionId) return s.id === focusedSectionId;
            if (!hasSectionContent(s)) return false;
            if (actionNeededOnly && !s.hasActionNeeded) return false;
            return true;
          })
        : [],
    [grouped, focusedSectionId, actionNeededOnly]
  );

  const statusMeta = ORDER_STATUS_BADGE[order.status];
  const waPhone = normalizePhoneForWhatsApp(order.client?.phone);
  const summaryMessage = useMemo(
    () => (waPhone ? buildWhatsAppFollowUpMessage(order) : ''),
    [waPhone, order]
  );
  const waHref = waPhone
    ? `https://wa.me/${waPhone}?text=${encodeURIComponent(summaryMessage)}`
    : undefined;

  const handleFollowUpStatusChange = useCallback(
    (stepId: string, nextStatus: FollowUpStatus, rowOrderId?: string) => {
      onStepStatusChange(rowOrderId ?? order.id, stepId, nextStatus);
    },
    [onStepStatusChange, order.id]
  );

  const handleFollowUpMessageSave = useCallback(
    (stepId: string, nextMessage: string, rowOrderId?: string) =>
      onStepMessageSave(rowOrderId ?? order.id, stepId, nextMessage),
    [onStepMessageSave, order.id]
  );

  const toggleSection = (sectionId: ContextualSectionId) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(sectionId)) next.delete(sectionId);
      else next.add(sectionId);
      return next;
    });
  };

  const handleExpandAllSections = () => {
    updateUiState((prev) => ({
      ...prev,
      focusedSectionId: null,
      collapsedSections: new Set(),
      isFilterSeededFocus: false,
      isFilterSeededCollapse: false,
    }));
  };
  const handleCollapseAllSections = () => {
    if (!grouped) return;
    setCollapsedSections(new Set(grouped.sections.map((s) => s.id)));
  };
  const handleCollapseDoneSections = () => {
    if (!grouped) return;
    updateUiState((prev) => ({
      ...prev,
      focusedSectionId: null,
      collapsedSections: new Set(
        grouped.sections.filter((s) => !s.hasActionNeeded).map((s) => s.id)
      ),
      isFilterSeededFocus: false,
      isFilterSeededCollapse: false,
    }));
  };

  const canInitUnconfirmedInline =
    order.follow_up_steps.length === 0 &&
    readinessFilter === 'unconfirmed' &&
    canEditFollowUps &&
    !isArchived;

  const showMatchedStrip =
    !isExpanded &&
    Boolean(matchedContext?.hasMatch || isRecentlyResolved || canInitUnconfirmedInline);

  const handleOpenSectionFromStrip = useCallback(
    (sectionId?: ContextualSectionId) => {
      const targetSection = sectionId ?? matchedContext?.suggestedSectionId ?? null;
      if (targetSection) {
        updateUiState((prev) => {
          const nextCollapsed = new Set(prev.collapsedSections);
          nextCollapsed.delete(targetSection);
          return {
            ...prev,
            focusedSectionId: targetSection,
            collapsedSections: nextCollapsed,
            isFilterSeededFocus: true,
          };
        });
      }
      if (!isExpanded) {
        onToggleExpand(order.id);
      }
    },
    [isExpanded, matchedContext?.suggestedSectionId, onToggleExpand, order.id, updateUiState]
  );

  return (
    <Card className="border border-slate-200/90 shadow-sm rounded-2xl bg-white transition-all hover:border-slate-300 p-0">
      {/* Compact Single-Band Card Header */}
      <div
        onClick={(e) => {
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, a, input, select, [role="menu"]')) return;
          onToggleExpand(order.id);
        }}
        className={classNames(
          'px-3.5 py-2.5 sm:px-4 sm:py-3 bg-gradient-to-r from-indigo-50/45 via-white to-slate-50/60 border-b border-slate-100 space-y-2 cursor-pointer',
          isExpanded || showMatchedStrip ? 'rounded-t-2xl' : 'rounded-2xl'
        )}
      >
        {/* Line 1: Expand Toggle + Identity + Client Sibling + Progress Meters */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
            <button
              type="button"
              aria-expanded={isExpanded}
              onClick={() => onToggleExpand(order.id)}
              className="flex items-center gap-2 min-w-0 text-left cursor-pointer group focus:outline-none"
            >
              <span className="p-1 rounded-lg border border-slate-200 bg-white text-slate-500 group-hover:text-slate-800 group-hover:bg-slate-100 transition shrink-0">
                {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </span>
              <span className="font-mono text-xs sm:text-sm font-bold bg-slate-900 text-white px-2 py-0.5 rounded-lg tracking-wide shadow-xs shrink-0">
                {order.order_no}
              </span>
              <h3 className="text-sm sm:text-base font-bold text-slate-900 truncate group-hover:text-indigo-900">
                {order.product_name}
              </h3>
            </button>

            <span
              className={classNames(
                'text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border shrink-0',
                statusMeta.cls
              )}
            >
              {statusMeta.label}
            </span>

            {isExpanded && isRecentlyResolved && (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 shrink-0">
                Resolved ✓
              </span>
            )}

            <span className="text-slate-300 hidden sm:inline">&bull;</span>

            <div className="inline-flex items-center gap-1.5 min-w-0">
              <Building2 className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
              {canAccessView?.('clients') && order.client_id ? (
                <button
                  type="button"
                  onClick={() => onViewChange?.('clients', { clientId: order.client_id })}
                  className="text-xs sm:text-sm font-bold text-indigo-900 hover:text-indigo-700 hover:underline cursor-pointer text-left truncate max-w-[200px]"
                  title="View client profile and order history"
                >
                  {order.client?.name || 'Direct / Internal Order'}
                </button>
              ) : (
                <span className="text-xs sm:text-sm font-bold text-indigo-900 truncate max-w-[200px]">
                  {order.client?.name || 'Direct / Internal Order'}
                </span>
              )}
              {order.client?.company_name && (
                <span className="hidden md:inline-block text-[10px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200/80 px-1.5 py-0.5 rounded">
                  {order.client.company_name}
                </span>
              )}
            </div>
          </div>

          {/* Compact Dual Progress Meters */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="flex items-center gap-1.5 bg-white px-2.5 py-1 rounded-lg border border-slate-200/90 shadow-2xs">
              <span className="text-[11px] font-bold text-slate-700 whitespace-nowrap">
                Steps {followUpStats.yesCount}/{followUpStats.totalSteps}
              </span>
              <div className="w-12 bg-slate-200 rounded-full h-1.5 overflow-hidden">
                <div
                  className={classNames(
                    'h-full rounded-full transition-all duration-300',
                    followUpStats.isFullyReady
                      ? 'bg-emerald-500'
                      : followUpStats.isBlocked
                      ? 'bg-rose-500'
                      : 'bg-indigo-600'
                  )}
                  style={{ width: `${followUpStats.completionPct}%` }}
                />
              </div>
            </div>

            <div className="flex items-center gap-1.5 bg-white px-2.5 py-1 rounded-lg border border-slate-200/90 shadow-2xs">
              <span className="text-[11px] font-bold text-slate-700 whitespace-nowrap">
                {allMaterialsNotApplicable
                  ? 'Materials All N/A'
                  : `Materials ${receivedBom}/${totalBom}`}
              </span>
              <div className="w-12 bg-slate-200 rounded-full h-1.5 overflow-hidden">
                <div
                  className={classNames(
                    'h-full rounded-full transition-all duration-300',
                    allMaterialsNotApplicable
                      ? 'bg-slate-400'
                      : allBomReceived
                      ? 'bg-emerald-500'
                      : 'bg-amber-500'
                  )}
                  style={{ width: `${allMaterialsNotApplicable ? 100 : bomPct}%` }}
                />
              </div>
              {notApplicableAllocations.length > 0 && !allMaterialsNotApplicable && (
                <span
                  className="text-[10px] font-semibold text-slate-500 bg-slate-100 border border-slate-200 rounded px-1 py-0.2 whitespace-nowrap"
                  title={`${notApplicableAllocations.length} component${
                    notApplicableAllocations.length === 1 ? '' : 's'
                  } marked Not Applicable`}
                >
                  {notApplicableAllocations.length} N/A
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Line 2: Metadata Chips + Tiered Actions */}
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2 pt-1.5 border-t border-slate-100/80">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600 min-w-0">
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <Package className="h-3.5 w-3.5 text-slate-400" />
              <span className="font-semibold text-slate-800 font-mono">
                {order.total_qty.toLocaleString()}
              </span>{' '}
              units
            </span>

            {order.due_date && (
              <span
                className={classNames(
                  'inline-flex items-center gap-1 whitespace-nowrap',
                  isOrderOverdue ? 'text-rose-700 font-bold' : ''
                )}
              >
                <Calendar
                  className={classNames(
                    'h-3.5 w-3.5',
                    isOrderOverdue ? 'text-rose-600' : 'text-slate-400'
                  )}
                />
                Target:{' '}
                <span className={isOrderOverdue ? 'text-rose-700' : 'font-medium text-slate-800'}>
                  {formatDate(order.due_date)}
                </span>
                {isOrderOverdue && (
                  <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700 border border-rose-200">
                    Overdue
                  </span>
                )}
              </span>
            )}

            {steps.length > 0 ? (
              <span
                className={classNames(
                  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold whitespace-nowrap',
                  followUpStats.orderConfirmedStatus === 'yes'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : followUpStats.orderConfirmedStatus === 'no'
                    ? 'bg-rose-50 text-rose-700 border-rose-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                )}
              >
                {followUpStats.orderConfirmedStatus === 'yes' ? (
                  <CheckCircle2 className="h-3 w-3" />
                ) : followUpStats.orderConfirmedStatus === 'no' ? (
                  <XCircle className="h-3 w-3" />
                ) : (
                  <Clock className="h-3 w-3" />
                )}
                Confirmed:{' '}
                {followUpStats.orderConfirmedStatus === 'yes'
                  ? 'Yes'
                  : followUpStats.orderConfirmedStatus === 'no'
                  ? 'No'
                  : 'Pending'}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600 whitespace-nowrap">
                <Clock className="h-3 w-3" />
                Steps Not Set
              </span>
            )}

            {followUpStats.noCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-bold text-white whitespace-nowrap">
                <AlertTriangle className="h-3 w-3" />
                {followUpStats.noCount} Blocked
              </span>
            )}

            {Array.isArray(order.variants) && order.variants.length > 0 && (
              <span className="inline-flex flex-wrap items-center gap-1 text-[10px] font-medium text-slate-500">
                <span className="text-slate-300 hidden sm:inline">|</span>
                {order.variants.map((variant, idx) => (
                  <span
                    key={idx}
                    className="bg-slate-100/90 text-slate-600 px-1.5 py-0.5 rounded border border-slate-200/70"
                  >
                    {String(variant)}
                  </span>
                ))}
              </span>
            )}

            <span className="text-[11px] text-slate-400 whitespace-nowrap">
              Order Date: {formatDate(order.order_date || order.created_at)}
            </span>
          </div>

          {/* Tiered Compact Actions */}
          <div className="flex flex-wrap items-center gap-1.5 lg:justify-end shrink-0">
            {waHref ? (
              <a
                href={waHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50 p-1.5 text-emerald-700 hover:bg-emerald-100 transition min-h-[34px] min-w-[34px] sm:min-h-[30px] sm:min-w-[30px]"
                title="Send follow-up summary on WhatsApp"
                aria-label={`WhatsApp summary for ${order.order_no}`}
              >
                <MessageCircle className="h-3.5 w-3.5" />
              </a>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="px-2 py-1 min-h-[34px] sm:min-h-[30px]"
                disabled
                title="Client phone number is missing or invalid"
                aria-label={`WhatsApp unavailable for ${order.order_no}`}
              >
                <MessageCircle className="h-3.5 w-3.5" />
              </Button>
            )}

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="px-2 py-1 min-h-[34px] sm:min-h-[30px]"
              onClick={() => onCopySummary(summaryMessage || buildWhatsAppFollowUpMessage(order))}
              title="Copy follow-up summary to clipboard"
              aria-label={`Copy follow-up summary for ${order.order_no}`}
            >
              <Copy className="h-3.5 w-3.5" />
            </Button>

            {/* Accessible Print Menu */}
            <div className="relative" ref={printMenuRef}>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="px-2 py-1 min-h-[34px] sm:min-h-[30px]"
                aria-haspopup="menu"
                aria-expanded={printMenuOpen}
                onClick={() => {
                  setMoreMenuOpen(false);
                  setPrintMenuOpen((o) => !o);
                }}
                title="Print Job Card, Follow-Up Sheet, or Combined Dossier"
              >
                <Printer className="h-3.5 w-3.5" />
                <span>Print</span>
                <ChevronDown className="h-3 w-3" />
              </Button>
              {printMenuOpen && (
                <div
                  role="menu"
                  aria-label="Print options"
                  className="absolute right-0 mt-1 w-52 rounded-xl border border-slate-200 bg-white py-1 shadow-xl z-20 text-xs"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setPrintMenuOpen(false);
                      onPrintOrder(order, 'combined');
                    }}
                    className="w-full text-left px-3 py-2.5 sm:py-2 font-semibold text-slate-800 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
                  >
                    Combined Order Dossier
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setPrintMenuOpen(false);
                      onPrintOrder(order, 'job_card');
                    }}
                    className="w-full text-left px-3 py-2.5 sm:py-2 font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Factory Job Card (Materials)
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setPrintMenuOpen(false);
                      onPrintOrder(order, 'follow_up');
                    }}
                    className="w-full text-left px-3 py-2.5 sm:py-2 font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Follow-Up Sheet
                  </button>
                </div>
              )}
            </div>

            {canEditOrders && !isArchived && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="px-2.5 py-1 min-h-[34px] sm:min-h-[30px]"
                  onClick={() => onRequestEditOrder(order)}
                  title="Edit product name, target quantity, due date, variants, or notes"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  <span>Edit</span>
                </Button>
                <Button
                  type="button"
                  variant={allBomReceived ? 'success' : 'primary'}
                  size="sm"
                  className="px-2.5 py-1 min-h-[34px] sm:min-h-[30px]"
                  onClick={() => onRequestCompleteOrder(order)}
                  title="Complete order and move to Order History"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Complete Order
                </Button>
              </>
            )}

            {canEditOrders && isArchived && (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="px-2.5 py-1 min-h-[34px] sm:min-h-[30px]"
                  onClick={() => onRequestReopenOrder(order)}
                  title="Reopen order and restore to active pipeline"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reopen
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  className="px-2.5 py-1 min-h-[34px] sm:min-h-[30px] bg-indigo-600 hover:bg-indigo-700"
                  onClick={() => onRequestRepeatOrder(order)}
                  title="Clone this order into a new pending production order"
                >
                  <Repeat className="h-3.5 w-3.5" />
                  Repeat
                </Button>
              </>
            )}

            {canEditOrders && (
              <div className="relative" ref={moreMenuRef}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-[34px] min-w-[34px] sm:min-h-[30px] sm:min-w-[30px] px-1.5"
                  aria-haspopup="menu"
                  aria-expanded={moreMenuOpen}
                  aria-label={`More actions for ${order.order_no}`}
                  onClick={() => {
                    setPrintMenuOpen(false);
                    setMoreMenuOpen((o) => !o);
                  }}
                  title="Order lifecycle & delete actions"
                >
                  <MoreVertical className="h-4 w-4" />
                </Button>
                {moreMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Order lifecycle actions"
                    className="absolute right-0 mt-1 w-48 rounded-xl border border-slate-200 bg-white py-1 shadow-xl z-20 text-xs"
                  >
                    {!isArchived && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          onRequestCancelOrder(order);
                        }}
                        className="w-full text-left px-3 py-2.5 sm:py-2 font-semibold text-amber-700 hover:bg-amber-50 flex items-center gap-2 cursor-pointer"
                      >
                        <Ban className="h-3.5 w-3.5" />
                        Cancel Order
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onRequestDeleteOrder(order);
                      }}
                      className="w-full text-left px-3 py-2.5 sm:py-2 font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-2 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete Order
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Inline Matched Context Strip (Collapsed Cards) */}
      {showMatchedStrip && matchedContext && (
        <div className="px-3.5 py-2.5 sm:px-4 bg-slate-50/80 border-t border-slate-100 rounded-b-2xl space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Matched Details
              </span>
              {isRecentlyResolved && (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                  Resolved ✓
                </span>
              )}
            </div>
            {matchedContext.suggestedSectionId && (
              <button
                type="button"
                onClick={() => handleOpenSectionFromStrip(matchedContext.suggestedSectionId!)}
                className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer"
              >
                Open Section &rarr;
              </button>
            )}
          </div>

          <MatchedOrderContextBody
            order={order}
            suppliers={suppliers}
            matchedContext={matchedContext}
            retainedTargets={retainedTargets}
            readinessFilter={readinessFilter}
            isArchived={isArchived}
            canEditOrders={canEditOrders}
            canEditFollowUps={canEditFollowUps}
            canAllocateStockBom={canAllocateStockBom}
            canSendCoating={canSendCoating}
            canReceiveCoating={canReceiveCoating}
            finishingLotsByAllocationId={finishingLotsByAllocationId}
            isFollowUpReadOnly={isFollowUpReadOnly}
            onInitFollowUpSteps={onInitFollowUpSteps}
            onStepStatusChange={handleFollowUpStatusChange}
            onStepMessageSave={handleFollowUpMessageSave}
            onInitiateReceive={(alloc, targetOrder) => onInitiateReceive(alloc, targetOrder)}
            onMarkNotApplicable={onMarkNotApplicable}
            onOpenSection={(secId) => handleOpenSectionFromStrip(secId)}
          />
        </div>
      )}

      {/* Expanded Contextual Workspace */}
      {isExpanded && (
        <div className="p-2.5 sm:p-3 bg-slate-50/70 space-y-2.5 rounded-b-2xl">
          {/* Archived / Read-Only Notice */}
          {(isArchived || (isOrderReadOnly && isFollowUpReadOnly)) && (
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-600">
              <Lock className="h-4 w-4 text-slate-500 shrink-0" />
              <span>
                {isArchived
                  ? `This order is ${order.status}. Both materials and follow-up steps are locked in read-only audit mode.`
                  : 'Read-only workstation mode — only Admin and Procurement Officer can modify materials or follow-up steps.'}
              </span>
            </div>
          )}

          {/* Production Notes Callout (if present) */}
          {order.notes && order.notes.trim() && (
            <div className="flex items-start gap-2.5 rounded-xl border border-indigo-100 bg-white px-3.5 py-2.5 text-xs text-slate-700 shadow-2xs">
              <FileText className="h-4 w-4 text-indigo-600 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <span className="font-bold text-indigo-950 mr-1.5">Production Notes:</span>
                <span className="whitespace-pre-line">{order.notes}</span>
              </div>
            </div>
          )}

          {/* Missing Checkpoints State vs Rejected Order Alert (active orders only) */}
          {!isArchived && steps.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-900">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                <span>
                  Follow-up steps have not been initialized for this order yet.
                </span>
              </div>
              {canEditFollowUps && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  loading={initializingSteps}
                  onClick={() => {
                    setInitializingSteps(true);
                    void onInitFollowUpSteps(order.id).finally(() => setInitializingSteps(false));
                  }}
                >
                  Initialize Steps
                </Button>
              )}
            </div>
          ) : (
            !isArchived &&
            followUpStats.orderConfirmedStatus === 'no' && (
              <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  Order confirmation is marked <strong>No</strong> &mdash; confirm commercial specs with party.
                </span>
              </div>
            )
          )}

          {/* Order Confirmation Strip (Step #1) */}
          {grouped?.orderConfirmationStep && (
            <FollowUpStepRow
              step={grouped.orderConfirmationStep}
              orderId={order.id}
              isReadOnly={isFollowUpReadOnly}
              onStatusChange={handleFollowUpStatusChange}
              onMessageSave={handleFollowUpMessageSave}
            />
          )}

          {/* Sections Jump / Isolate & View Toolbar */}
          <div className="space-y-2 pt-1.5 border-t border-slate-200/80">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setActionNeededOnly((prev) => !prev)}
                  className={classNames(
                    'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition cursor-pointer',
                    actionNeededOnly
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                  )}
                >
                  <Filter className="h-3 w-3" />
                  {actionNeededOnly
                    ? `Action Needed Only${completedSectionsCount > 0 ? ` (Hiding ${completedSectionsCount} completed)` : ''}`
                    : 'Action Needed Only'}
                </button>

                {completedSectionsCount > 0 && !actionNeededOnly && (
                  <button
                    type="button"
                    onClick={handleCollapseDoneSections}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition cursor-pointer"
                  >
                    Collapse Done ({completedSectionsCount})
                  </button>
                )}

                {notApplicableAllocations.length > 0 && (
                  <button
                    type="button"
                    aria-expanded={showNotApplicableDrawer}
                    onClick={() => setShowNotApplicableDrawer((prev) => !prev)}
                    className={classNames(
                      'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-semibold transition cursor-pointer',
                      showNotApplicableDrawer
                        ? 'border-slate-400 bg-slate-100 text-slate-900'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    )}
                    title={
                      isArchived
                        ? 'Inspect components marked Not Applicable'
                        : 'Inspect or restore components marked Not Applicable'
                    }
                  >
                    <Ban className="h-3 w-3 text-slate-400" />
                    <span>Not Applicable ({notApplicableAllocations.length})</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1 text-xs">
                <button
                  type="button"
                  onClick={handleExpandAllSections}
                  className="text-slate-600 hover:text-slate-900 px-2 py-1 rounded hover:bg-slate-200/60 cursor-pointer font-medium"
                >
                  Expand Sections
                </button>
                <button
                  type="button"
                  onClick={handleCollapseAllSections}
                  className="text-slate-600 hover:text-slate-900 px-2 py-1 rounded hover:bg-slate-200/60 cursor-pointer font-medium"
                >
                  Collapse Sections
                </button>
              </div>
            </div>

            {/* 6-Section Jump / Isolate Strip */}
            <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none pb-0.5">
              <button
                type="button"
                onClick={() => setFocusedSectionId(null)}
                className={classNames(
                  'px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer whitespace-nowrap shrink-0',
                  focusedSectionId === null
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                )}
              >
                All Sections
              </button>
              {(grouped?.sections ?? [])
                .filter((sec) => hasSectionContent(sec) || focusedSectionId === sec.id)
                .map((sec) => {
                const isSelected = focusedSectionId === sec.id;
                const dotColor =
                  sec.stepsNoCount > 0
                    ? 'bg-rose-500'
                    : sec.hasActionNeeded
                    ? 'bg-amber-400'
                    : 'bg-emerald-500';
                return (
                  <button
                    key={`jump-${sec.id}`}
                    type="button"
                    onClick={() => {
                      if (isSelected) {
                        setFocusedSectionId(null);
                      } else {
                        updateUiState((prev) => {
                          const nextCollapsed = new Set(prev.collapsedSections);
                          nextCollapsed.delete(sec.id);
                          return {
                            ...prev,
                            focusedSectionId: sec.id,
                            collapsedSections: nextCollapsed,
                            isFilterSeededFocus: false,
                            isFilterSeededCollapse: false,
                          };
                        });
                      }
                    }}
                    className={classNames(
                      'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer whitespace-nowrap shrink-0',
                      isSelected
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                    )}
                  >
                    <span className={classNames('h-2 w-2 rounded-full shrink-0', dotColor)} />
                    {SECTION_JUMP_LABELS[sec.id]}
                  </button>
                );
              })}
            </div>
          </div>

          {showNotApplicableDrawer && notApplicableAllocations.length > 0 && (
            <NotApplicableDrawer
              allocations={notApplicableAllocations}
              canRestore={!isOrderReadOnly && Boolean(onRestoreNotApplicable)}
              onRestore={
                onRestoreNotApplicable
                  ? (naAlloc) => onRestoreNotApplicable(naAlloc, order)
                  : undefined
              }
              onClose={() => setShowNotApplicableDrawer(false)}
            />
          )}

          {/* 6 Contextual Component Sections */}
          {visibleSections.length === 0 ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-center text-xs font-semibold text-emerald-800">
              {actionNeededOnly || focusedSectionId !== null
                ? 'All materials and follow-up steps are completed for this filter! Disable “Action Needed Only” or choose “All Sections” to inspect.'
                : allMaterialsNotApplicable
                ? 'All BOM components on this order are marked Not Applicable. Use “Not Applicable” above to inspect or restore.'
                : 'No applicable component sections to display for this order.'}
            </div>
          ) : (
            <div className="space-y-2.5">
              {visibleSections.map((section) => {
                const isSecCollapsed = collapsedSections.has(section.id);

                return (
                  <div
                    key={section.id}
                    className="rounded-2xl border border-slate-200 bg-white shadow-2xs overflow-hidden"
                  >
                    {/* Section Header */}
                    <div className="w-full px-3 py-2 bg-slate-50/90 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-2 min-w-0 hover:bg-slate-100/70 transition">
                      <button
                        type="button"
                        onClick={() => toggleSection(section.id)}
                        aria-expanded={!isSecCollapsed}
                        className="flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer min-w-0 flex-1"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white text-[11px] font-bold">
                            {section.number}
                          </span>
                          <h4 className="text-sm font-bold text-slate-900 break-words">{section.title}</h4>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 max-w-full min-w-0">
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
                                'px-2 py-0.5 rounded-full text-[11px] font-bold border',
                                section.stepsNoCount > 0
                                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                                  : section.stepsPendingCount === 0
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                              )}
                            >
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
                          {isSecCollapsed ? (
                            <ChevronDown className="h-4 w-4 text-slate-500 shrink-0" />
                          ) : (
                            <ChevronUp className="h-4 w-4 text-slate-500 shrink-0" />
                          )}
                        </div>
                      </button>

                      {onJumpToCategory && !isArchived && (
                        <button
                          type="button"
                          onClick={() => onJumpToCategory(section.id)}
                          className="shrink-0 rounded-lg border border-transparent bg-transparent px-2 py-1 text-[11px] font-semibold text-indigo-600 hover:bg-indigo-50 hover:border-indigo-200 transition cursor-pointer whitespace-nowrap"
                          title={`Compare ${section.shortTitle} across all active orders`}
                        >
                          Compare All Orders &rarr;
                        </button>
                      )}
                    </div>

                    {/* Section Body: Interleaved orderedSlots */}
                    {!isSecCollapsed && (
                      <div className="p-2 sm:p-2.5">
                        <SectionSlotsBody
                          section={section}
                          order={order}
                          items={items}
                          suppliers={suppliers}
                          today={today}
                          isDesktopLayout={isDesktopLayout}
                          actionNeededOnly={actionNeededOnly}
                          canEditOrders={canEditOrders}
                          canEditFollowUps={canEditFollowUps}
                          canAllocateStockBom={canAllocateStockBom}
                          canReverseAllocation={canReverseAllocation}
                          canSendCoating={canSendCoating}
                          canReceiveCoating={canReceiveCoating}
                          canAccessOutward={Boolean(canAccessView?.('outward'))}
                          finishingLotsByAllocationId={finishingLotsByAllocationId}
                          canAccessItems={effectiveCanAccessItems}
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
                          precomputedSupplierOptions={precomputedSupplierOptions}
                          precomputedSkuOptionsByCategory={precomputedSkuOptionsByCategory}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Compact Order Card Footer for Quick Collapse on Tall Orders */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-200/70 text-[11px] text-slate-500">
            <span className="font-mono font-semibold text-slate-600">
              {order.order_no} &bull; {order.product_name}
            </span>
            <button
              type="button"
              onClick={() => onToggleExpand(order.id)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100 transition cursor-pointer"
            >
              <ChevronUp className="h-3.5 w-3.5" />
              Collapse Order
            </button>
          </div>
        </div>
      )}
    </Card>
  );
});
