import { memo, useCallback, useState } from 'react';
import { AlertTriangle, Plus } from 'lucide-react';
import { Button, type SearchSelectOption } from '@/components/ui';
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
import { FollowUpStepRow } from '../follow-up/FollowUpStepRow';
import { BatchDetailsPanel } from './BatchDetailsPanel';
import { BomAllocationList } from './BomAllocationList';
import { resolveStepNotApplicableComponent, type PrintingTrackEntry } from './orderBomUtils';
import type { ContextualSectionGroup } from './orderContextualSections';
import type { AllocationDraftOverride } from './useUnifiedOrdersData';

export type SectionSlotsBodyProps = {
  section: ContextualSectionGroup;
  order: UnifiedProductionOrder;
  items: Item[];
  suppliers: Supplier[];
  today: string;
  isDesktopLayout: boolean;
  actionNeededOnly?: boolean;
  canEditOrders: boolean;
  canEditFollowUps: boolean;
  canAllocateStockBom: boolean;
  canReverseAllocation: boolean;
  canAccessItems: boolean;
  canSendCoating?: boolean;
  canReceiveCoating?: boolean;
  canAccessOutward?: boolean;
  finishingLotsByAllocationId?: Map<string, FinishingLotStatus[]>;
  isOrderReadOnly: boolean;
  isFollowUpReadOnly: boolean;
  isArchived: boolean;
  duplicatingAllocId: string | null;
  missingStickerStagesInDb?: boolean;
  onStepStatusChange: (orderId: string, stepId: string, nextStatus: FollowUpStatus) => void;
  onStepMessageSave: (orderId: string, stepId: string, nextMessage: string) => Promise<boolean>;
  onAllocationFieldChange: (
    allocationId: string,
    field: keyof MaterialAllocation,
    value: string | number | PrintingBottleEntry[] | null
  ) => Promise<boolean>;
  onDuplicateAllocationRow: (orderId: string, alloc: MaterialAllocation) => void;
  onDeleteAllocationRow: (allocationId: string, componentName: string) => void;
  onAddCustomRow: (orderId: string, componentName: string) => Promise<boolean>;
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
  onViewChange?: (view: View, context?: NavigationContext) => void;
  sharedPrintingTrackRef?: React.MutableRefObject<Map<string, PrintingTrackEntry>>;
  precomputedSupplierOptions?: SearchSelectOption[];
  precomputedSkuOptionsByCategory?: Map<string, SearchSelectOption[]>;
};

/**
 * Shared body renderer for a contextual order section, used both inside
 * expanded Order Cards and inside the cross-order By Component tracker.
 */
export const SectionSlotsBody = memo(function SectionSlotsBody({
  section,
  order,
  items,
  suppliers,
  today,
  isDesktopLayout,
  actionNeededOnly = false,
  canEditOrders,
  canEditFollowUps,
  canAllocateStockBom,
  canReverseAllocation,
  canAccessItems,
  canSendCoating = false,
  canReceiveCoating = false,
  canAccessOutward = false,
  finishingLotsByAllocationId,
  isOrderReadOnly,
  isFollowUpReadOnly,
  isArchived,
  duplicatingAllocId,
  missingStickerStagesInDb = false,
  onStepStatusChange,
  onStepMessageSave,
  onAllocationFieldChange,
  onDuplicateAllocationRow,
  onDeleteAllocationRow,
  onAddCustomRow,
  onAddBatchDetail,
  onUpdateBatchDetail,
  onDeleteBatchDetail,
  onInitiateReceive,
  onOpenCustomReceive,
  onRevertAllocation,
  onMarkNotApplicable,
  onOpenNewSkuModal,
  onInitFollowUpSteps,
  onViewChange,
  sharedPrintingTrackRef,
  precomputedSupplierOptions,
  precomputedSkuOptionsByCategory,
}: SectionSlotsBodyProps) {
  const [customRowName, setCustomRowName] = useState('');
  const [initializingSteps, setInitializingSteps] = useState(false);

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

  const allocations = order.material_allocations;
  const hasSteps = order.follow_up_steps.length > 0;

  const handleSubmitCustomRow = async () => {
    if (!customRowName.trim()) return;
    const ok = await onAddCustomRow(order.id, customRowName);
    if (ok) {
      setCustomRowName('');
    }
  };

  return (
    <div className="space-y-2.5">
      {section.id === 'sticker_labels' &&
        !isArchived &&
        (!section.steps.some((s) => s.step_key === 'sticker_dimension_to_party') ||
          !section.steps.some((s) => s.step_key === 'sticker_design_received')) && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/90 px-3 py-1.5 text-[11px] text-amber-900">
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
              <span className="truncate sm:whitespace-normal">
                {missingStickerStagesInDb ? (
                  <>
                    <strong>Migration pending:</strong> Run{' '}
                    <code className="font-mono bg-amber-100 px-1 py-0.5 rounded">
                      20261208000000_update_order_sections_and_batch_details.sql
                    </code>{' '}
                    for Sticker Dimension &amp; Design checkpoints.
                  </>
                ) : (
                  <>
                    <strong>Missing sticker checkpoints:</strong> Sticker Dimension to Party / Design Received not initialized.
                  </>
                )}
              </span>
            </div>
            {!missingStickerStagesInDb && hasSteps && canEditFollowUps && (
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
                Sync Sticker Checkpoints
              </Button>
            )}
          </div>
        )}

      {section.orderedSlots.map((slot) => {
        if (slot.kind === 'bom_group' || slot.kind === 'custom_allocations') {
          const displayList = actionNeededOnly
            ? slot.allocations.filter((a) => a.status === 'pending')
            : slot.allocations;
          if (displayList.length === 0) return null;

          return (
            <BomAllocationList
              key={
                slot.kind === 'bom_group'
                  ? `bom-${slot.componentKey}`
                  : 'bom-custom'
              }
              allocations={displayList}
              allAllocations={allocations}
              order={order}
              items={items}
              suppliers={suppliers}
              today={today}
              isDesktopLayout={isDesktopLayout}
              displayIndexStart={slot.displayIndexStart}
              sectionId={section.id}
              canEditOrders={canEditOrders}
              canAllocateStockBom={canAllocateStockBom}
              canReverseAllocation={canReverseAllocation}
              canAccessItems={canAccessItems}
              canSendCoating={canSendCoating}
              canReceiveCoating={canReceiveCoating}
              canAccessOutward={canAccessOutward}
              finishingLotsByAllocationId={finishingLotsByAllocationId}
              isArchived={isArchived}
              duplicatingAllocId={duplicatingAllocId}
              onFieldChange={onAllocationFieldChange}
              onDuplicateRow={onDuplicateAllocationRow}
              onDeleteRow={onDeleteAllocationRow}
              onInitiateReceive={onInitiateReceive}
              onOpenCustomReceive={onOpenCustomReceive}
              onRevertAllocation={onRevertAllocation}
              onMarkNotApplicable={onMarkNotApplicable}
              onOpenNewSkuModal={onOpenNewSkuModal}
              onViewChange={onViewChange}
              sharedPrintingTrackRef={sharedPrintingTrackRef}
              precomputedSupplierOptions={precomputedSupplierOptions}
              precomputedSkuOptionsByCategory={precomputedSkuOptionsByCategory}
            />
          );
        }

        if (slot.kind === 'follow_up_step') {
          const naComponent = resolveStepNotApplicableComponent(slot.step.step_key, allocations);
          if (actionNeededOnly && (slot.step.status === 'yes' || Boolean(naComponent))) return null;
          return (
            <FollowUpStepRow
              key={slot.step.id}
              step={slot.step}
              orderId={order.id}
              isReadOnly={isFollowUpReadOnly}
              notApplicableReason={naComponent}
              onStatusChange={handleFollowUpStatusChange}
              onMessageSave={handleFollowUpMessageSave}
            />
          );
        }

        return (
          <BatchDetailsPanel
            key="batch-details-slot"
            order={order}
            items={items}
            isReadOnly={isOrderReadOnly}
            isDesktopLayout={isDesktopLayout}
            onAddBatchDetail={onAddBatchDetail}
            onUpdateBatchDetail={onUpdateBatchDetail}
            onDeleteBatchDetail={onDeleteBatchDetail}
          />
        );
      })}

      {section.id === 'raw_material_custom' && !isOrderReadOnly && (
        <div className="pt-1 flex flex-wrap items-center gap-2">
          <input
            type="text"
            placeholder="+ Add custom component name (e.g. Velvet Ribbon, Pump)..."
            className="text-xs px-3 py-1.5 rounded-lg border border-slate-200 bg-white flex-1 min-w-[180px] max-w-sm focus:border-indigo-500"
            value={customRowName}
            onChange={(e) => setCustomRowName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleSubmitCustomRow();
              }
            }}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void handleSubmitCustomRow()}
            disabled={!customRowName.trim()}
          >
            <Plus className="h-4 w-4" />
            Add Component
          </Button>
        </div>
      )}
    </div>
  );
});
