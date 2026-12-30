import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Ban,
  Calendar,
  Clock,
  ExternalLink,
  MessageSquare,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui';
import type {
  FinishingLotStatus,
  FollowUpStage,
  FollowUpStatus,
  MaterialAllocation,
  OrderFollowUpStep,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { classNames, formatDate, getTodayDateString } from '@/lib/utils';
import { useMediaQuery } from '@/lib/useMediaQuery';
import { FollowUpStepRow } from '../follow-up/FollowUpStepRow';
import {
  computeOrderFollowUpStats,
  sortFollowUpSteps,
  type FollowUpReadinessFilter,
} from '../follow-up/followUpUtils';
import { MatchedOrderContextBody } from './MatchedOrderContextBody';
import {
  isAllocationApplicable,
  resolveStepNotApplicableComponent,
} from './orderBomUtils';
import {
  CANONICAL_FOLLOW_UP_STAGES,
  resolveOrderedStageMeta,
  resolveSectionForStep,
  type CanonicalStageMeta,
  type ContextualSectionId,
  type MatchedOrderContext,
  type RetainedOrderTargets,
  type UnifiedOrderBomFilter,
} from './orderContextualSections';
import { StickyChecklistTable, type StickyTableColumn } from './StickyChecklistTable';

export type ChecklistSubMode = 'focused' | 'matrix';

export type OrdersChecklistViewProps = {
  orders: UnifiedProductionOrder[];
  allOrdersForColumns: UnifiedProductionOrder[];
  normalizedStages: FollowUpStage[];
  suppliers: Supplier[];
  today?: string;
  searchQuery: string;
  readinessFilter: FollowUpReadinessFilter;
  stepFilter: string;
  bomFilter: UnifiedOrderBomFilter;
  canEditOrders: boolean;
  canEditFollowUps: boolean;
  canAllocateStockBom: boolean;
  canSendCoating?: boolean;
  canReceiveCoating?: boolean;
  finishingLotsByAllocationId?: Map<string, FinishingLotStatus[]>;
  missingStickerStagesInDb?: boolean;
  matchedContextByOrderId: Map<string, MatchedOrderContext>;
  recentlyResolvedTargets: Map<string, RetainedOrderTargets>;
  rawFilteredIds: Set<string>;
  onStepStatusChange: (orderId: string, stepId: string, nextStatus: FollowUpStatus) => void;
  onStepMessageSave: (orderId: string, stepId: string, nextMessage: string) => Promise<boolean>;
  onInitFollowUpSteps: (orderId: string) => Promise<boolean>;
  onInitiateReceive: (alloc: MaterialAllocation, order: UnifiedProductionOrder) => void;
  onMarkNotApplicable?: (
    alloc: MaterialAllocation,
    order: UnifiedProductionOrder
  ) => Promise<boolean> | void;
  onOpenOrderCard: (orderId: string, sectionId?: ContextualSectionId) => void;
};

type ActivePopoverCell = {
  orderId: string;
  stepId: string;
};

export function OrdersChecklistView({
  orders,
  allOrdersForColumns,
  normalizedStages,
  suppliers,
  today: propToday,
  searchQuery,
  readinessFilter,
  stepFilter,
  bomFilter,
  canEditOrders,
  canEditFollowUps,
  canAllocateStockBom,
  canSendCoating = false,
  canReceiveCoating = false,
  finishingLotsByAllocationId,
  missingStickerStagesInDb = false,
  matchedContextByOrderId,
  recentlyResolvedTargets,
  rawFilteredIds,
  onStepStatusChange,
  onStepMessageSave,
  onInitFollowUpSteps,
  onInitiateReceive,
  onMarkNotApplicable,
  onOpenOrderCard,
}: OrdersChecklistViewProps) {
  const today = propToday ?? getTodayDateString();
  const isDesktopLayout = useMediaQuery('(min-width: 1024px)');
  const hasFocusedFilter =
    stepFilter !== 'all' ||
    readinessFilter !== 'all' ||
    bomFilter === 'pending_bom' ||
    searchQuery.trim() !== '';

  const [manualSubMode, setManualSubMode] = useState<ChecklistSubMode | null>(null);
  const subMode: ChecklistSubMode = manualSubMode ?? (hasFocusedFilter ? 'focused' : 'matrix');

  // Reset manual sub-mode override whenever focused filter state changes
  useEffect(() => {
    setManualSubMode(null);
  }, [hasFocusedFilter, stepFilter, readinessFilter, bomFilter, searchQuery]);

  const [initializingOrderIds, setInitializingOrderIds] = useState<Set<string>>(() => new Set());
  const handleInitOrderSteps = useCallback(
    (orderId: string) => {
      setInitializingOrderIds((prev) => {
        const next = new Set(prev);
        next.add(orderId);
        return next;
      });
      void onInitFollowUpSteps(orderId).finally(() => {
        setInitializingOrderIds((prev) => {
          if (!prev.has(orderId)) return prev;
          const next = new Set(prev);
          next.delete(orderId);
          return next;
        });
      });
    },
    [onInitFollowUpSteps]
  );

  // Matrix columns — preserve array identity when resolved stage keys/order are unchanged
  const stableMatrixStagesRef = useRef<{ sig: string; stages: CanonicalStageMeta[] }>({
    sig: '',
    stages: [...CANONICAL_FOLLOW_UP_STAGES],
  });
  const matrixStages = useMemo<CanonicalStageMeta[]>(() => {
    const resolved = resolveOrderedStageMeta(allOrdersForColumns, normalizedStages);
    const next = resolved.length > 0 ? resolved : [...CANONICAL_FOLLOW_UP_STAGES];
    const sig = next.map((s) => `${s.step_key}:${s.sort_order}:${s.shortLabel}:${s.label}`).join('|');
    if (stableMatrixStagesRef.current.sig === sig) {
      return stableMatrixStagesRef.current.stages;
    }
    stableMatrixStagesRef.current = { sig, stages: next };
    return next;
  }, [allOrdersForColumns, normalizedStages]);

  const focusedColumns = useMemo<StickyTableColumn[]>(
    () => [
      { key: 'order_date', content: 'Order # & Date', className: 'py-2.5 px-3 w-36 whitespace-nowrap' },
      { key: 'client_product', content: 'Client & Product', className: 'py-2.5 px-3 w-56 whitespace-nowrap' },
      { key: 'target_date', content: 'Target Date', className: 'py-2.5 px-3 w-32 whitespace-nowrap' },
      { key: 'matched_actions', content: 'Matched Actions', className: 'py-2.5 px-3 whitespace-nowrap' },
      { key: 'progress', content: 'Progress', align: 'right', className: 'py-2.5 px-3 w-36 whitespace-nowrap' },
    ],
    []
  );

  const matrixColumns = useMemo<StickyTableColumn[]>(
    () => [
      { key: 'order', content: 'Order', className: 'py-2 px-2.5 whitespace-nowrap' },
      { key: 'client_product', content: 'Client / Product', className: 'py-2 px-2.5 whitespace-nowrap' },
      ...matrixStages.map((stage) => ({
        key: stage.step_key,
        align: 'center' as const,
        className: 'py-2 px-1 whitespace-nowrap',
        title: `#${stage.sort_order} ${stage.label}`,
        content: (
          <div className="flex flex-col items-center leading-tight">
            <span className="font-mono text-[10px] text-slate-400">#{stage.sort_order}</span>
            <span className="text-[11px]">{stage.shortLabel}</span>
          </div>
        ),
      })),
      { key: 'bom', content: 'BOM', align: 'center', className: 'py-2 px-2.5 whitespace-nowrap' },
    ],
    [matrixStages]
  );

  // Portal Popover state for Matrix cells
  const [activeCell, setActiveCell] = useState<ActivePopoverCell | null>(null);
  const activeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [popoverCoords, setPopoverCoords] = useState<{
    top: number;
    left: number;
    width: number;
  }>({ top: 0, left: 0, width: 440 });

  const activeCellData = useMemo(() => {
    if (!activeCell) return null;
    const order = orders.find((o) => o.id === activeCell.orderId);
    if (!order) return null;
    const step = sortFollowUpSteps(order.follow_up_steps ?? []).find(
      (s) => s.id === activeCell.stepId
    );
    if (!step) return null;
    return { order, step };
  }, [activeCell, orders]);

  useEffect(() => {
    if (activeCell && !activeCellData) {
      setActiveCell(null);
      activeTriggerRef.current = null;
    }
  }, [activeCell, activeCellData]);

  const closePopover = useCallback((restoreFocus: boolean) => {
    const triggerEl = activeTriggerRef.current;
    setActiveCell(null);
    activeTriggerRef.current = null;
    if (restoreFocus && triggerEl && triggerEl.isConnected) {
      window.requestAnimationFrame(() => {
        triggerEl.focus();
      });
    }
  }, []);

  const updatePopoverPosition = useCallback(() => {
    const el = activeTriggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = Math.min(440, Math.max(264, window.innerWidth - 16));
    const measuredHeight = popoverRef.current?.getBoundingClientRect().height ?? 0;
    const popHeight = measuredHeight > 0 ? measuredHeight : 236;
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const openUpward = spaceBelow < popHeight + 6 && spaceAbove > spaceBelow;
    const preferredLeft =
      rect.left + width <= window.innerWidth - 8 ? rect.left : rect.right - width;
    const left = Math.max(8, Math.min(preferredLeft, window.innerWidth - width - 8));
    const rawTop = openUpward ? rect.top - popHeight - 6 : rect.bottom + 6;
    const top = Math.max(8, Math.min(rawTop, Math.max(8, window.innerHeight - popHeight - 8)));
    setPopoverCoords((prev) =>
      prev.top === top && prev.left === left && prev.width === width ? prev : { top, left, width }
    );
  }, []);

  const activeCellNaComponent = activeCellData
    ? resolveStepNotApplicableComponent(
        activeCellData.step.step_key,
        activeCellData.order.material_allocations
      )
    : null;

  useLayoutEffect(() => {
    if (!activeCellData) return;
    updatePopoverPosition();
  }, [
    activeCellData,
    activeCellData?.step.status,
    activeCellData?.step.custom_message,
    activeCellData?.step.updated_at,
    activeCellNaComponent,
    updatePopoverPosition,
  ]);

  useEffect(() => {
    if (!activeCellData) return;

    let scrollRaf: number | null = null;
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (activeTriggerRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      closePopover(false);
    };
    const handleWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closePopover(true);
      }
    };
    const handleScrollOrResize = () => {
      if (scrollRaf !== null) return;
      scrollRaf = window.requestAnimationFrame(() => {
        scrollRaf = null;
        updatePopoverPosition();
      });
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    window.addEventListener('keydown', handleWindowKeyDown);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      if (scrollRaf !== null) window.cancelAnimationFrame(scrollRaf);
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      window.removeEventListener('keydown', handleWindowKeyDown);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [activeCellData, closePopover, updatePopoverPosition]);

  const handleCellClick = (
    orderId: string,
    step: OrderFollowUpStep,
    triggerButton: HTMLButtonElement
  ) => {
    if (activeCell?.orderId === orderId && activeCell?.stepId === step.id) {
      closePopover(false);
      return;
    }
    activeTriggerRef.current = triggerButton;
    setActiveCell({ orderId, stepId: step.id });
  };

  const renderBomSummaryCell = (order: UnifiedProductionOrder) => {
    const rawAllocs = order.material_allocations ?? [];
    const allocs = rawAllocs.filter(isAllocationApplicable);
    const total = allocs.length;
    const naCount = rawAllocs.length - total;
    const received = allocs.filter((a) => a.status === 'received').length;
    const allReceived = total > 0 && received === total;
    const allMaterialsNotApplicable = total === 0 && naCount > 0;
    const isArchived = order.status === 'completed' || order.status === 'cancelled';
    const hasOverdueVendor =
      !isArchived &&
      allocs.some(
        (a) =>
          a.status === 'pending' &&
          a.source === 'vendor' &&
          Boolean(a.timeline && a.timeline < today)
      );

    if (allMaterialsNotApplicable) {
      return (
        <button
          type="button"
          onClick={() => onOpenOrderCard(order.id)}
          className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600 hover:bg-slate-200 transition cursor-pointer whitespace-nowrap"
          title="All BOM components marked Not Applicable — open order card to inspect or restore"
        >
          <Ban className="h-3 w-3 text-slate-500 shrink-0" />
          <span>All N/A</span>
        </button>
      );
    }

    return (
      <div className="inline-flex flex-col items-center gap-0.5">
        <button
          type="button"
          onClick={() => onOpenOrderCard(order.id)}
          className={classNames(
            'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-bold transition cursor-pointer whitespace-nowrap',
            allReceived
              ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
              : 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
          )}
          title="Open order card materials"
        >
          {hasOverdueVendor && (
            <span
              className="h-2 w-2 rounded-full bg-rose-600 shrink-0"
              title="Has overdue vendor material"
            />
          )}
          <span>
            {received}/{total}
          </span>
        </button>
        {naCount > 0 && (
          <span
            className="text-[10px] font-semibold text-slate-600 leading-none whitespace-nowrap"
            title={`${naCount} component${naCount === 1 ? '' : 's'} marked Not Applicable`}
          >
            {naCount} N/A
          </span>
        )}
      </div>
    );
  };

  const renderStepChipButton = (
    order: UnifiedProductionOrder,
    stage: CanonicalStageMeta,
    step: OrderFollowUpStep | undefined
  ) => {
    const isArchived = order.status === 'completed' || order.status === 'cancelled';
    const isInitializing = initializingOrderIds.has(order.id);
    const naComponent = resolveStepNotApplicableComponent(
      step?.step_key ?? stage.step_key,
      order.material_allocations
    );

    if (!step) {
      if (naComponent) {
        const naTooltip = `${order.order_no} · #${stage.sort_order} ${stage.label}: N/A (${naComponent} marked Not Applicable)`;
        return (
          <span
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-slate-100 px-1.5 py-1 text-[11px] font-bold text-slate-600 whitespace-nowrap"
            title={naTooltip}
            aria-label={naTooltip}
          >
            <Ban className="h-3 w-3 text-slate-500 shrink-0" />
            <span>N/A</span>
          </span>
        );
      }

      return (
        <div className="flex items-center justify-center gap-1">
          <span
            className="text-xs font-semibold text-slate-400"
            title={`${stage.label}: Not on order`}
          >
            —
          </span>
          {!isArchived && canEditFollowUps && !missingStickerStagesInDb && (
            <button
              type="button"
              disabled={isInitializing}
              onClick={() => handleInitOrderSteps(order.id)}
              className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 hover:bg-amber-100 cursor-pointer disabled:opacity-50 whitespace-nowrap"
              title="Sync missing steps onto this order"
            >
              {isInitializing ? 'Syncing…' : 'Sync Steps'}
            </button>
          )}
        </div>
      );
    }

    const isActive = activeCell?.orderId === order.id && activeCell?.stepId === step.id;
    const hasNote = Boolean(step.custom_message?.trim());

    if (naComponent) {
      const tooltip = `${order.order_no} · #${stage.sort_order} ${stage.label}: N/A (${naComponent} marked Not Applicable)${
        hasNote ? ` — ${step.custom_message!.trim()}` : ''
      }`;
      return (
        <button
          type="button"
          aria-expanded={isActive}
          aria-label={tooltip}
          title={tooltip}
          onClick={(e) => handleCellClick(order.id, step, e.currentTarget)}
          className={classNames(
            'inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-slate-100 px-1.5 py-1 text-[11px] font-bold text-slate-600 transition cursor-pointer whitespace-nowrap hover:bg-slate-200',
            isActive && 'ring-2 ring-indigo-500 ring-offset-1'
          )}
        >
          <Ban className="h-3 w-3 text-slate-500 shrink-0" />
          <span>N/A</span>
          {hasNote && <MessageSquare className="h-2.5 w-2.5 opacity-80 shrink-0" />}
        </button>
      );
    }

    const statusChip =
      step.status === 'yes'
        ? {
            symbol: '✓',
            text: 'Yes',
            cls: 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100',
          }
        : step.status === 'no'
        ? {
            symbol: '✕',
            text: 'No',
            cls: 'border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100',
          }
        : {
            symbol: '•',
            text: 'Pending',
            cls: 'border-amber-200 bg-amber-50/80 text-amber-800 hover:bg-amber-100',
          };

    const tooltip = `${order.order_no} · #${stage.sort_order} ${stage.label}: ${statusChip.text}${
      hasNote ? ` — ${step.custom_message!.trim()}` : ''
    }`;

    return (
      <button
        type="button"
        aria-expanded={isActive}
        aria-label={tooltip}
        title={tooltip}
        onClick={(e) => handleCellClick(order.id, step, e.currentTarget)}
        className={classNames(
          'inline-flex items-center justify-center gap-1 rounded-lg border px-1.5 py-1 text-[11px] font-bold transition cursor-pointer whitespace-nowrap',
          statusChip.cls,
          isActive && 'ring-2 ring-indigo-500 ring-offset-1'
        )}
      >
        <span>{statusChip.symbol}</span>
        <span>{statusChip.text}</span>
        {hasNote && <MessageSquare className="h-2.5 w-2.5 opacity-80 shrink-0" />}
      </button>
    );
  };

  const isPopoverReadOnly = activeCellData
    ? !canEditFollowUps ||
      activeCellData.order.status === 'completed' ||
      activeCellData.order.status === 'cancelled'
    : false;

  const popoverNode = activeCellData
    ? createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={`Edit ${activeCellData.step.label} for ${activeCellData.order.order_no}`}
          style={{
            position: 'fixed',
            top: popoverCoords.top,
            left: popoverCoords.left,
            width: popoverCoords.width,
            maxHeight: 'calc(100vh - 16px)',
            overflowY: 'auto',
          }}
          className="z-[90] rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-2xl space-y-3"
        >
          <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2 min-w-0 text-xs">
                <span className="font-mono font-bold bg-slate-900 text-white px-1.5 py-0.5 rounded shrink-0">
                  {activeCellData.order.order_no}
                </span>
                <span className="font-bold text-indigo-950 truncate">
                  {activeCellData.order.client?.name || 'Direct / Internal'}
                </span>
              </div>
              <div className="text-[11px] font-medium text-slate-600 truncate">
                {activeCellData.order.product_name}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {activeCellNaComponent ? (
                <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                  <Ban className="h-2.5 w-2.5 text-slate-500" />
                  N/A
                </span>
              ) : (
                isPopoverReadOnly && (
                  <span className="rounded-md border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                    Read-only
                  </span>
                )
              )}
              <button
                type="button"
                onClick={() => closePopover(true)}
                aria-label="Close step popover"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <FollowUpStepRow
            key={`${activeCellData.order.id}:${activeCellData.step.id}`}
            step={activeCellData.step}
            orderId={activeCellData.order.id}
            isReadOnly={isPopoverReadOnly}
            notApplicableReason={activeCellNaComponent}
            variant="popover"
            onStatusChange={(stepId, nextStatus, rowOrderId) =>
              onStepStatusChange(rowOrderId ?? activeCellData.order.id, stepId, nextStatus)
            }
            onMessageSave={(stepId, nextMessage, rowOrderId) =>
              onStepMessageSave(rowOrderId ?? activeCellData.order.id, stepId, nextMessage)
            }
          />

          {activeCellNaComponent && (
            <div className="flex justify-end border-t border-slate-100 pt-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  const targetOrderId = activeCellData.order.id;
                  const targetSection = resolveSectionForStep(activeCellData.step);
                  closePopover(false);
                  onOpenOrderCard(
                    targetOrderId,
                    targetSection === 'order_gate' ? undefined : targetSection
                  );
                }}
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open Order Card
              </Button>
            </div>
          )}
        </div>,
        document.body
      )
    : null;

  return (
    <div className="space-y-2.5 min-w-0">
      {/* Checklist Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200/80 bg-white/95 px-3 py-2 shadow-2xs">
        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label="Checklist display mode"
            className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs font-bold"
          >
            <button
              type="button"
              aria-pressed={subMode === 'focused'}
              onClick={() => setManualSubMode('focused')}
              className={classNames(
                'rounded-md px-2.5 py-1 transition cursor-pointer',
                subMode === 'focused'
                  ? 'bg-white text-indigo-700 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              )}
            >
              Focused Matches
            </button>
            <button
              type="button"
              aria-pressed={subMode === 'matrix'}
              onClick={() => setManualSubMode('matrix')}
              className={classNames(
                'rounded-md px-2.5 py-1 transition cursor-pointer',
                subMode === 'matrix'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              )}
            >
              Full Matrix
            </button>
          </div>
          <span className="text-[11px] text-slate-500 hidden sm:inline">
            {subMode === 'focused'
              ? 'Showing matched steps, materials, and notes inline'
              : 'Click any step cell to toggle status or add notes'}
          </span>
        </div>

        <span className="text-[11px] font-mono font-semibold text-slate-500">
          {orders.length} {orders.length === 1 ? 'order' : 'orders'}
        </span>
      </div>

      {/* Sub-Mode 1: Focused Queue */}
      {subMode === 'focused' ? (
        isDesktopLayout ? (
          /* Desktop Spreadsheet Table */
          <StickyChecklistTable
            key="focused-table"
            columns={focusedColumns}
            headerRowClassName="text-[11px] font-bold uppercase tracking-wider text-slate-500"
          >
            <tbody className="divide-y divide-slate-100 text-xs">
                {orders.map((order) => {
                  const isArchived = order.status === 'completed' || order.status === 'cancelled';
                  const isOverdue = !isArchived && Boolean(order.due_date && order.due_date < today);
                  const steps = sortFollowUpSteps(order.follow_up_steps ?? []);
                  const stats = computeOrderFollowUpStats(steps, order.material_allocations);
                  const applicableAllocs = order.material_allocations.filter(isAllocationApplicable);
                  const totalBom = applicableAllocs.length;
                  const naBomCount = order.material_allocations.length - totalBom;
                  const receivedBom = applicableAllocs.filter(
                    (a) => a.status === 'received'
                  ).length;
                  const isRecentlyResolved =
                    recentlyResolvedTargets.has(order.id) && !rawFilteredIds.has(order.id);
                  const matchedContext = matchedContextByOrderId.get(order.id);
                  const retained = recentlyResolvedTargets.get(order.id);

                  return (
                    <tr
                      key={order.id}
                      className="group sticky-table-row align-top hover:bg-slate-50/60 transition-colors"
                    >
                      <td className="py-2.5 px-3 sticky left-0 z-10 bg-white group-hover:bg-slate-50 transition-colors sticky-table-col">
                        <div className="space-y-1">
                          <button
                            type="button"
                            onClick={() => onOpenOrderCard(order.id)}
                            className="inline-flex items-center gap-1 font-mono text-xs font-bold bg-slate-900 text-white px-2 py-0.5 rounded-md hover:bg-indigo-700 transition cursor-pointer"
                            title="Open full order card"
                          >
                            <span>{order.order_no}</span>
                            <ExternalLink className="h-2.5 w-2.5 opacity-80" />
                          </button>
                          <div className="text-[11px] text-slate-500">
                            {formatDate(order.order_date || order.created_at)}
                          </div>
                          {isRecentlyResolved && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                              Resolved ✓
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-3">
                        <div className="space-y-0.5 min-w-0">
                          <div className="font-bold text-indigo-950 truncate max-w-[210px]">
                            {order.client?.name || 'Direct / Internal'}
                          </div>
                          <div className="font-semibold text-slate-800 truncate max-w-[210px]">
                            {order.product_name}
                          </div>
                          <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-1">
                            <span className="font-mono font-semibold text-slate-700">
                              {order.total_qty.toLocaleString()}
                            </span>
                            <span>units</span>
                            {Array.isArray(order.variants) &&
                              order.variants.slice(0, 3).map((v, i) => (
                                <span
                                  key={i}
                                  className="rounded border border-slate-200 bg-slate-100 px-1 py-0.2 text-[10px]"
                                >
                                  {String(v)}
                                </span>
                              ))}
                          </div>
                        </div>
                      </td>

                      <td className="py-2.5 px-3">
                        {order.due_date ? (
                          <div
                            className={classNames(
                              'space-y-1',
                              isOverdue ? 'text-rose-700 font-bold' : 'text-slate-700'
                            )}
                          >
                            <div className="inline-flex items-center gap-1">
                              <Calendar className="h-3 w-3 shrink-0" />
                              <span>{formatDate(order.due_date)}</span>
                            </div>
                            {isOverdue && (
                              <div>
                                <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700 border border-rose-200">
                                  Overdue
                                </span>
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>

                      <td className="py-2.5 px-3 min-w-[360px]">
                        {matchedContext && (
                          <MatchedOrderContextBody
                            order={order}
                            suppliers={suppliers}
                            matchedContext={matchedContext}
                            retainedTargets={retained}
                            readinessFilter={readinessFilter}
                            isArchived={isArchived}
                            canEditOrders={canEditOrders}
                            canEditFollowUps={canEditFollowUps}
                            canAllocateStockBom={canAllocateStockBom}
                            canSendCoating={canSendCoating}
                            canReceiveCoating={canReceiveCoating}
                            finishingLotsByAllocationId={finishingLotsByAllocationId}
                            isFollowUpReadOnly={!canEditFollowUps || isArchived}
                            onInitFollowUpSteps={onInitFollowUpSteps}
                            onStepStatusChange={(stepId, nextStatus, rowOrderId) =>
                              onStepStatusChange(rowOrderId ?? order.id, stepId, nextStatus)
                            }
                            onStepMessageSave={(stepId, nextMessage, rowOrderId) =>
                              onStepMessageSave(rowOrderId ?? order.id, stepId, nextMessage)
                            }
                            onInitiateReceive={onInitiateReceive}
                            onMarkNotApplicable={onMarkNotApplicable}
                            onOpenSection={(secId) => onOpenOrderCard(order.id, secId)}
                            onOpenCard={() => onOpenOrderCard(order.id)}
                            showEmptySummary
                          />
                        )}
                      </td>

                      <td className="py-2.5 px-3 text-right">
                        <div className="space-y-1 font-mono text-[11px]">
                          <div className="font-bold text-slate-700">
                            Steps {stats.yesCount}/{stats.totalSteps}
                          </div>
                          <div className="font-semibold text-slate-500">
                            {totalBom === 0 && naBomCount > 0
                              ? 'Materials All N/A'
                              : `Materials ${receivedBom}/${totalBom}`}
                          </div>
                          {totalBom > 0 && naBomCount > 0 && (
                            <div className="text-[10px] font-semibold text-slate-500">
                              {naBomCount} N/A
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </StickyChecklistTable>
        ) : (
          /* Mobile Stacked Cards for Focused Queue */
          <div className="space-y-2.5">
            {orders.map((order) => {
              const isArchived = order.status === 'completed' || order.status === 'cancelled';
              const isOverdue = !isArchived && Boolean(order.due_date && order.due_date < today);
              const steps = sortFollowUpSteps(order.follow_up_steps ?? []);
              const stats = computeOrderFollowUpStats(steps, order.material_allocations);
              const applicableAllocs = order.material_allocations.filter(isAllocationApplicable);
              const totalBom = applicableAllocs.length;
              const naBomCount = order.material_allocations.length - totalBom;
              const receivedBom = applicableAllocs.filter(
                (a) => a.status === 'received'
              ).length;
              const isRecentlyResolved =
                recentlyResolvedTargets.has(order.id) && !rawFilteredIds.has(order.id);
              const matchedContext = matchedContextByOrderId.get(order.id);
              const retained = recentlyResolvedTargets.get(order.id);

              return (
                <div
                  key={order.id}
                  className="rounded-2xl border border-slate-200/90 bg-white p-3 shadow-xs space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        onClick={() => onOpenOrderCard(order.id)}
                        className="inline-flex items-center gap-1 font-mono text-xs font-bold bg-slate-900 text-white px-2 py-0.5 rounded-md cursor-pointer shrink-0"
                      >
                        <span>{order.order_no}</span>
                        <ExternalLink className="h-2.5 w-2.5" />
                      </button>
                      <span className="text-xs font-bold text-slate-900 truncate">
                        {order.product_name}
                      </span>
                      {isRecentlyResolved && (
                        <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 shrink-0">
                          Resolved ✓
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono font-semibold text-slate-600">
                      {stats.yesCount}/{stats.totalSteps} ·{' '}
                      {totalBom === 0 && naBomCount > 0
                        ? 'All N/A BOM'
                        : `${receivedBom}/${totalBom} BOM${naBomCount > 0 ? ` (${naBomCount} N/A)` : ''}`}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                    <span className="font-semibold text-indigo-900">
                      {order.client?.name || 'Direct / Internal'} ·{' '}
                      {order.total_qty.toLocaleString()} units
                    </span>
                    {order.due_date && (
                      <span className={isOverdue ? 'text-rose-700 font-bold' : undefined}>
                        Target: {formatDate(order.due_date)} {isOverdue ? '(Overdue)' : ''}
                      </span>
                    )}
                  </div>

                  {matchedContext && (
                    <MatchedOrderContextBody
                      order={order}
                      suppliers={suppliers}
                      matchedContext={matchedContext}
                      retainedTargets={retained}
                      readinessFilter={readinessFilter}
                      isArchived={isArchived}
                      canEditOrders={canEditOrders}
                      canEditFollowUps={canEditFollowUps}
                      canAllocateStockBom={canAllocateStockBom}
                      canSendCoating={canSendCoating}
                      canReceiveCoating={canReceiveCoating}
                      finishingLotsByAllocationId={finishingLotsByAllocationId}
                      isFollowUpReadOnly={!canEditFollowUps || isArchived}
                      onInitFollowUpSteps={onInitFollowUpSteps}
                      onStepStatusChange={(stepId, nextStatus, rowOrderId) =>
                        onStepStatusChange(rowOrderId ?? order.id, stepId, nextStatus)
                      }
                      onStepMessageSave={(stepId, nextMessage, rowOrderId) =>
                        onStepMessageSave(rowOrderId ?? order.id, stepId, nextMessage)
                      }
                      onInitiateReceive={onInitiateReceive}
                      onMarkNotApplicable={onMarkNotApplicable}
                      onOpenSection={(secId) => onOpenOrderCard(order.id, secId)}
                      onOpenCard={() => onOpenOrderCard(order.id)}
                      showEmptySummary
                    />
                  )}
                </div>
              );
            })}
          </div>
        )
      ) : isDesktopLayout ? (
        /* Sub-Mode 2: All-Steps Pipeline Matrix (Desktop) */
        <StickyChecklistTable
          key="matrix-table"
          columns={matrixColumns}
          headerRowClassName="text-[11px] font-bold text-slate-600"
        >
          <tbody className="divide-y divide-slate-100 text-xs">
                {orders.map((order) => {
                  const isArchived = order.status === 'completed' || order.status === 'cancelled';
                  const sortedSteps = sortFollowUpSteps(order.follow_up_steps ?? []);
                  const stepByKey = new Map<string, OrderFollowUpStep>();
                  for (const s of sortedSteps) {
                    if (!stepByKey.has(s.step_key)) {
                      stepByKey.set(s.step_key, s);
                    }
                  }
                  const isUninitialized = order.follow_up_steps.length === 0;
                  const isInitializing = initializingOrderIds.has(order.id);
                  const isRecentlyResolved =
                    recentlyResolvedTargets.has(order.id) && !rawFilteredIds.has(order.id);

                  return (
                    <tr
                      key={order.id}
                      className="group sticky-table-row hover:bg-slate-50/60 transition-colors"
                    >
                      <td className="py-2 px-2.5 whitespace-nowrap sticky left-0 z-10 bg-white group-hover:bg-slate-50 transition-colors sticky-table-col">
                        <div className="flex flex-col items-start gap-1">
                          <button
                            type="button"
                            onClick={() => onOpenOrderCard(order.id)}
                            className="inline-flex items-center gap-1 font-mono text-[11px] font-bold bg-slate-900 text-white px-2 py-0.5 rounded-md hover:bg-indigo-700 transition cursor-pointer"
                            title="Open full order card"
                          >
                            <span>{order.order_no}</span>
                            <ExternalLink className="h-2.5 w-2.5 opacity-80" />
                          </button>
                          {isRecentlyResolved && (
                            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.2 text-[10px] font-bold text-emerald-700">
                              Resolved ✓
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-2 px-2.5 min-w-[135px] max-w-[175px]">
                        <div className="font-bold text-indigo-950 truncate">
                          {order.client?.name || 'Direct / Internal'}
                        </div>
                        <div className="text-[11px] font-medium text-slate-600 truncate">
                          {order.product_name}
                        </div>
                      </td>

                      {isUninitialized ? (
                        <td colSpan={matrixStages.length} className="py-2 px-3 text-center">
                          {!isArchived && canEditFollowUps ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              loading={isInitializing}
                              onClick={() => handleInitOrderSteps(order.id)}
                            >
                              Init Steps
                            </Button>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
                              <Clock className="h-3 w-3" />
                              Steps Not Set
                            </span>
                          )}
                        </td>
                      ) : (
                        matrixStages.map((stage) => (
                          <td key={stage.step_key} className="py-2 px-1 text-center">
                            {renderStepChipButton(order, stage, stepByKey.get(stage.step_key))}
                          </td>
                        ))
                      )}

                      <td className="py-2 px-2.5 text-center">{renderBomSummaryCell(order)}</td>
                    </tr>
                  );
                })}
          </tbody>
        </StickyChecklistTable>
      ) : (
          /* Mobile Cards for Full Matrix */
          <div className="space-y-2.5">
            {orders.map((order) => {
              const isArchived = order.status === 'completed' || order.status === 'cancelled';
              const sortedSteps = sortFollowUpSteps(order.follow_up_steps ?? []);
              const stepByKey = new Map<string, OrderFollowUpStep>();
              for (const s of sortedSteps) {
                if (!stepByKey.has(s.step_key)) {
                  stepByKey.set(s.step_key, s);
                }
              }
              const isUninitialized = order.follow_up_steps.length === 0;
              const isInitializing = initializingOrderIds.has(order.id);
              const isRecentlyResolved =
                recentlyResolvedTargets.has(order.id) && !rawFilteredIds.has(order.id);

              return (
                <div
                  key={order.id}
                  className="rounded-2xl border border-slate-200/90 bg-white p-3 shadow-xs space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        onClick={() => onOpenOrderCard(order.id)}
                        className="inline-flex items-center gap-1 font-mono text-xs font-bold bg-slate-900 text-white px-2 py-0.5 rounded-md cursor-pointer shrink-0"
                      >
                        <span>{order.order_no}</span>
                        <ExternalLink className="h-2.5 w-2.5" />
                      </button>
                      <span className="text-xs font-bold text-slate-900 truncate">
                        {order.product_name}
                      </span>
                      {isRecentlyResolved && (
                        <span className="rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.2 text-[10px] font-bold text-emerald-700 shrink-0">
                          Resolved ✓
                        </span>
                      )}
                    </div>
                    {renderBomSummaryCell(order)}
                  </div>

                  <div className="text-[11px] font-semibold text-indigo-900">
                    {order.client?.name || 'Direct / Internal'} · {order.total_qty.toLocaleString()}{' '}
                    units
                  </div>

                  {isUninitialized ? (
                    <div className="pt-1">
                      {!isArchived && canEditFollowUps ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          loading={isInitializing}
                          onClick={() => handleInitOrderSteps(order.id)}
                        >
                          Init Steps
                        </Button>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                          <AlertTriangle className="h-3 w-3" />
                          Steps Not Set
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {matrixStages.map((stage) => (
                        <div key={stage.step_key} className="inline-flex items-center gap-1">
                          <span className="text-[10px] font-mono text-slate-400">
                            #{stage.sort_order}
                          </span>
                          {renderStepChipButton(order, stage, stepByKey.get(stage.step_key))}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
      )}

      {popoverNode}
    </div>
  );
}
