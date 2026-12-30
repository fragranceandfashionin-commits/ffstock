import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  FlaskConical,
  Package,
} from 'lucide-react';
import { Button } from '@/components/ui';
import type {
  FinishingLotStatus,
  FollowUpStatus,
  MaterialAllocation,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { classNames } from '@/lib/utils';
import { FollowUpStepRow } from '../follow-up/FollowUpStepRow';
import type { FollowUpReadinessFilter } from '../follow-up/followUpUtils';
import { CoatingStatusBadge } from './CoatingStatusBadge';
import {
  isCoatingComponent,
  isServiceComponent,
  resolveStepNotApplicableComponent,
} from './orderBomUtils';
import { NotApplicableButton } from './NotApplicableButton';
import {
  resolveSectionForAllocation,
  type ContextualSectionId,
  type MatchedOrderContext,
  type RetainedOrderTargets,
} from './orderContextualSections';

const STEP_INLINE_CAP = 3;
const BOM_INLINE_CAP = 5;

export type MatchedOrderContextBodyProps = {
  order: UnifiedProductionOrder;
  suppliers: Supplier[];
  matchedContext: MatchedOrderContext;
  retainedTargets?: RetainedOrderTargets;
  readinessFilter?: FollowUpReadinessFilter;
  isArchived: boolean;
  canEditOrders: boolean;
  canEditFollowUps: boolean;
  canAllocateStockBom: boolean;
  canSendCoating?: boolean;
  canReceiveCoating?: boolean;
  finishingLotsByAllocationId?: Map<string, FinishingLotStatus[]>;
  isFollowUpReadOnly: boolean;
  onInitFollowUpSteps: (orderId: string) => Promise<boolean>;
  onStepStatusChange: (stepId: string, nextStatus: FollowUpStatus, orderId?: string) => void;
  onStepMessageSave: (stepId: string, nextMessage: string, orderId?: string) => Promise<boolean>;
  onInitiateReceive: (alloc: MaterialAllocation, order: UnifiedProductionOrder) => void;
  onMarkNotApplicable?: (
    alloc: MaterialAllocation,
    order: UnifiedProductionOrder
  ) => Promise<boolean> | void;
  onOpenSection?: (sectionId?: ContextualSectionId) => void;
  onOpenCard?: () => void;
  showEmptySummary?: boolean;
};

function selectCappedItems<T extends { id: string }>(
  items: T[],
  cap: number,
  showAll: boolean,
  retainedIds?: ReadonlySet<string>
): { visible: T[]; hiddenCount: number } {
  if (showAll || items.length <= cap) {
    return { visible: items, hiddenCount: 0 };
  }

  const chosenIds = new Set<string>();
  if (retainedIds) {
    for (const item of items) {
      if (retainedIds.has(item.id)) {
        chosenIds.add(item.id);
      }
    }
  }

  for (const item of items) {
    if (chosenIds.size >= cap) break;
    chosenIds.add(item.id);
  }

  const visible = items.filter((item) => chosenIds.has(item.id));
  return {
    visible,
    hiddenCount: Math.max(0, items.length - visible.length),
  };
}

export function MatchedOrderContextBody({
  order,
  suppliers,
  matchedContext,
  retainedTargets,
  readinessFilter = 'all',
  isArchived,
  canEditOrders,
  canEditFollowUps,
  canAllocateStockBom,
  canSendCoating = false,
  canReceiveCoating = false,
  finishingLotsByAllocationId,
  isFollowUpReadOnly,
  onInitFollowUpSteps,
  onStepStatusChange,
  onStepMessageSave,
  onInitiateReceive,
  onMarkNotApplicable,
  onOpenSection,
  onOpenCard,
  showEmptySummary = false,
}: MatchedOrderContextBodyProps) {
  const [showAllSteps, setShowAllSteps] = useState(false);
  const [showAllMaterials, setShowAllMaterials] = useState(false);
  const [initializingSteps, setInitializingSteps] = useState(false);

  const supplierNameMap = useMemo(
    () => new Map(suppliers.map((s) => [s.id, s.name])),
    [suppliers]
  );

  const { visible: visibleSteps, hiddenCount: hiddenStepsCount } = useMemo(
    () =>
      selectCappedItems(
        matchedContext.matchedSteps,
        STEP_INLINE_CAP,
        showAllSteps,
        retainedTargets?.stepIds
      ),
    [matchedContext.matchedSteps, showAllSteps, retainedTargets?.stepIds]
  );

  const { visible: visibleAllocs, hiddenCount: hiddenAllocsCount } = useMemo(
    () =>
      selectCappedItems(
        matchedContext.matchedAllocations,
        BOM_INLINE_CAP,
        showAllMaterials,
        retainedTargets?.allocIds
      ),
    [matchedContext.matchedAllocations, showAllMaterials, retainedTargets?.allocIds]
  );

  const showInitFallback =
    order.follow_up_steps.length === 0 &&
    readinessFilter === 'unconfirmed' &&
    canEditFollowUps &&
    !isArchived;

  const hasContent =
    visibleSteps.length > 0 ||
    visibleAllocs.length > 0 ||
    Boolean(matchedContext.matchedNoteSnippet) ||
    matchedContext.matchedBatchDetails.length > 0 ||
    showInitFallback;

  if (!hasContent && showEmptySummary) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <span className="inline-flex items-center gap-1.5 font-medium text-slate-600">
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
          {readinessFilter === 'ready' ? 'All steps ready ✓' : 'Matched order details'}
        </span>
        {onOpenCard && (
          <button
            type="button"
            onClick={onOpenCard}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50 cursor-pointer"
          >
            <span>Open Card</span>
            <ExternalLink className="h-3 w-3" />
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {/* Uninitialized Unconfirmed Fallback */}
      {showInitFallback && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/90 px-3 py-2 text-xs text-amber-900">
          <span className="font-semibold">
            Follow-up steps have not been initialized for this order yet.
          </span>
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
        </div>
      )}

      {/* Matched Follow-Up Steps */}
      {visibleSteps.length > 0 && (
        <div className="space-y-1.5">
          {visibleSteps.map((step) => (
            <FollowUpStepRow
              key={step.id}
              step={step}
              orderId={order.id}
              isReadOnly={isFollowUpReadOnly}
              notApplicableReason={resolveStepNotApplicableComponent(
                step.step_key,
                order.material_allocations
              )}
              compact
              onStatusChange={onStepStatusChange}
              onMessageSave={onStepMessageSave}
            />
          ))}
          {hiddenStepsCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAllSteps(true)}
              className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer px-1"
            >
              +{hiddenStepsCount} more {hiddenStepsCount === 1 ? 'step' : 'steps'}
            </button>
          )}
          {showAllSteps && matchedContext.matchedSteps.length > STEP_INLINE_CAP && (
            <button
              type="button"
              onClick={() => setShowAllSteps(false)}
              className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 hover:underline cursor-pointer px-1"
            >
              Show fewer steps
            </button>
          )}
        </div>
      )}

      {/* Matched BOM Allocations */}
      {visibleAllocs.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {visibleAllocs.map((alloc) => {
            const isReceived = alloc.status === 'received';
            const isService = isServiceComponent(alloc.component_name);
            const isCoating = isCoatingComponent(alloc.component_name);
            const allocLots = isCoating ? finishingLotsByAllocationId?.get(alloc.id) : undefined;
            const hasAtVendor = Boolean(allocLots?.some((l) => l.qty_at_vendor > 0));
            const hasCoatingHistory = Boolean(allocLots?.some((l) => l.qty_sent > 0));
            const canAct =
              !isReceived &&
              !isArchived &&
              (canEditOrders ||
                (alloc.source === 'stock' && canAllocateStockBom) ||
                (isCoating && (hasAtVendor ? canReceiveCoating : canSendCoating)));
            const qtyText = (alloc.qty || order.total_qty || 0).toLocaleString();
            const partyText =
              alloc.source === 'vendor'
                ? (alloc.vendor_id ? supplierNameMap.get(alloc.vendor_id) : undefined)
                : 'In-House Stock';
            const sectionId = resolveSectionForAllocation(alloc);

            return (
              <div
                key={alloc.id}
                className={classNames(
                  'inline-flex flex-wrap items-center gap-1.5 rounded-xl border px-2.5 py-1 text-[11px]',
                  isReceived
                    ? 'border-emerald-200 bg-emerald-50/80 text-emerald-900'
                    : 'border-amber-200 bg-white text-slate-800 shadow-2xs'
                )}
              >
                <Package className="h-3 w-3 text-slate-400 shrink-0" />
                <span className="font-bold">{alloc.component_name}:</span>
                {isCoating ? (
                  <CoatingStatusBadge alloc={alloc} lots={allocLots} compact />
                ) : isReceived ? (
                  <span className="inline-flex items-center gap-1 font-bold text-emerald-700">
                    <span>Received ✓</span>
                    {alloc.inward_batch?.batch_no && (
                      <span className="font-mono text-[10px] bg-emerald-100 px-1 py-0.2 rounded">
                        {alloc.inward_batch.batch_no}
                      </span>
                    )}
                  </span>
                ) : (
                  <span className="text-amber-800 font-semibold">
                    Pending {qtyText}
                    {partyText ? ` · ${partyText}` : ''}
                  </span>
                )}

                {canAct && (
                  <button
                    type="button"
                    onClick={() => onInitiateReceive(alloc, order)}
                    className={classNames(
                      'inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold text-white cursor-pointer transition',
                      isCoating
                        ? hasAtVendor
                          ? 'bg-emerald-600 hover:bg-emerald-700'
                          : 'bg-amber-600 hover:bg-amber-700'
                        : isService
                        ? 'bg-indigo-600 hover:bg-indigo-700'
                        : alloc.source === 'stock'
                        ? 'bg-teal-600 hover:bg-teal-700'
                        : 'bg-emerald-600 hover:bg-emerald-700'
                    )}
                  >
                    <CheckCircle2 className="h-3 w-3" />
                    <span>
                      {isCoating
                        ? hasAtVendor
                          ? 'Receive Coated'
                          : 'Send to Coloring'
                        : isService
                        ? 'Mark Done'
                        : alloc.source === 'stock'
                        ? 'Allocate'
                        : 'Receive'}
                    </span>
                  </button>
                )}

                {!isReceived && !isArchived && !hasCoatingHistory && canEditOrders && onMarkNotApplicable && (
                  <NotApplicableButton
                    componentName={alloc.component_name}
                    size="xs"
                    onTrigger={() => onMarkNotApplicable(alloc, order)}
                  />
                )}

                {!isReceived && !canAct && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-amber-700">
                    <Clock className="h-3 w-3" />
                    Pending
                  </span>
                )}

                {onOpenSection && (
                  <button
                    type="button"
                    onClick={() => onOpenSection(sectionId)}
                    className="text-[10px] font-semibold text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer"
                  >
                    Open Section
                  </button>
                )}
              </div>
            );
          })}

          {hiddenAllocsCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAllMaterials(true)}
              className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer px-1"
            >
              +{hiddenAllocsCount} more {hiddenAllocsCount === 1 ? 'material' : 'materials'}
            </button>
          )}
          {showAllMaterials && matchedContext.matchedAllocations.length > BOM_INLINE_CAP && (
            <button
              type="button"
              onClick={() => setShowAllMaterials(false)}
              className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 hover:underline cursor-pointer px-1"
            >
              Show fewer materials
            </button>
          )}
        </div>
      )}

      {/* Matched Order Note / Batch Snippets */}
      {matchedContext.matchedNoteSnippet && (
        <div className="flex items-start gap-1.5 rounded-lg border border-indigo-100 bg-white px-2.5 py-1.5 text-[11px] text-slate-700">
          <FileText className="h-3.5 w-3.5 text-indigo-600 shrink-0 mt-0.5" />
          <span className="min-w-0">
            <strong className="text-indigo-950">Note:</strong> {matchedContext.matchedNoteSnippet}
          </span>
        </div>
      )}

      {matchedContext.matchedBatchDetails.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {matchedContext.matchedBatchDetails.map((bd) => (
            <span
              key={bd.id}
              className="inline-flex items-center gap-1 rounded-lg border border-purple-200 bg-purple-50/70 px-2 py-1 text-[11px] text-purple-900"
            >
              <FlaskConical className="h-3 w-3 text-purple-600 shrink-0" />
              <strong>Batch:</strong> {bd.fragrance_name} &mdash; {bd.total_qty.toLocaleString()}{' '}
              units
              {bd.party_name ? ` (${bd.party_name})` : ''}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
