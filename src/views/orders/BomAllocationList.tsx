import { memo, useCallback, useState } from 'react';
import { Download } from 'lucide-react';
import { useToast } from '@/components/Toast';
import { Button, type SearchSelectOption } from '@/components/ui';
import type { NavigationContext } from '@/components/AppShell';
import type { View } from '@/lib/types';
import type {
  FinishingLotStatus,
  Item,
  MaterialAllocation,
  PrintingBottleEntry,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { getErrorMessage } from '@/lib/utils';
import { BomAllocationRow } from './BomAllocationRow';
import {
  getCategoryForComponent,
  isPrintingComponent,
  type PrintingTrackEntry,
} from './orderBomUtils';
import {
  resolveSectionForAllocation,
  type ContextualSectionId,
} from './orderContextualSections';
import {
  downloadPrintingDetailsExcel,
  getExportablePrintingTotalQty,
  hasExportablePrintingData,
} from './orderExcelExports';
import type { AllocationDraftOverride } from './useUnifiedOrdersData';

export type BomAllocationListProps = {
  allocations: MaterialAllocation[];
  allAllocations: MaterialAllocation[];
  order: UnifiedProductionOrder;
  items: Item[];
  suppliers: Supplier[];
  today: string;
  isDesktopLayout: boolean;
  displayIndexStart?: number;
  sectionId?: ContextualSectionId;
  canEditOrders: boolean;
  canAllocateStockBom: boolean;
  canReverseAllocation: boolean;
  canAccessItems: boolean;
  canSendCoating?: boolean;
  canReceiveCoating?: boolean;
  canAccessOutward?: boolean;
  finishingLotsByAllocationId?: Map<string, FinishingLotStatus[]>;
  isArchived: boolean;
  duplicatingAllocId: string | null;
  onFieldChange: (
    allocationId: string,
    field: keyof MaterialAllocation,
    value: string | number | PrintingBottleEntry[] | null
  ) => Promise<boolean>;
  onDuplicateRow: (orderId: string, alloc: MaterialAllocation) => void;
  onDeleteRow: (allocationId: string, componentName: string) => void;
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
  onRevertAllocation: (alloc: MaterialAllocation, orderStatus: UnifiedProductionOrder['status']) => void;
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
  onNavigateToBatch?: never;
  onViewChange?: (view: View, context?: NavigationContext) => void;
  sharedPrintingTrackRef?: React.MutableRefObject<Map<string, PrintingTrackEntry>>;
  precomputedSupplierOptions?: SearchSelectOption[];
  precomputedSkuOptionsByCategory?: Map<string, SearchSelectOption[]>;
};

export const BomAllocationList = memo(function BomAllocationList({
  allocations,
  allAllocations,
  order,
  items,
  suppliers,
  today,
  isDesktopLayout,
  displayIndexStart = 0,
  sectionId,
  canEditOrders,
  canAllocateStockBom,
  canReverseAllocation,
  canAccessItems,
  canSendCoating = false,
  canReceiveCoating = false,
  canAccessOutward = false,
  finishingLotsByAllocationId,
  isArchived,
  duplicatingAllocId,
  onFieldChange,
  onDuplicateRow,
  onDeleteRow,
  onInitiateReceive,
  onOpenCustomReceive,
  onRevertAllocation,
  onMarkNotApplicable,
  onOpenNewSkuModal,
  onViewChange,
  sharedPrintingTrackRef,
  precomputedSupplierOptions,
  precomputedSkuOptionsByCategory,
}: BomAllocationListProps) {
  const toast = useToast();
  const [downloading, setDownloading] = useState(false);

  const navigateToBatch = useCallback(
    (batchNo: string) => {
      onViewChange?.('items', {
        batchId: batchNo,
        activeTab: 'batches',
      });
    },
    [onViewChange]
  );

  const isPrintingTable =
    allocations.length > 0 && allocations.every((a) => isPrintingComponent(a.component_name));
  const effectiveSectionId =
    sectionId ?? (allocations[0] ? resolveSectionForAllocation(allocations[0]) : undefined);
  const canExportPrinting =
    isPrintingTable && hasExportablePrintingData(order, effectiveSectionId);
  const printingTotalQty = isPrintingTable
    ? getExportablePrintingTotalQty(order, effectiveSectionId)
    : 0;

  const handleDownloadPrintingExcel = useCallback(async () => {
    if (downloading || !canExportPrinting) return;

    if (sharedPrintingTrackRef) {
      const hasUnsavedPrinting = (order.material_allocations ?? []).some((alloc) => {
        if (!isPrintingComponent(alloc.component_name)) return false;
        if (effectiveSectionId && resolveSectionForAllocation(alloc) !== effectiveSectionId) {
          return false;
        }
        const entry = sharedPrintingTrackRef.current.get(alloc.id);
        return Boolean(entry && (entry.inFlight || entry.failed || entry.dirty));
      });
      if (hasUnsavedPrinting) {
        toast.warning(
          'Unsaved or pending printing edits were not included — downloaded last saved printing details.'
        );
      }
    }

    setDownloading(true);
    try {
      await downloadPrintingDetailsExcel(order, suppliers, { sectionId: effectiveSectionId });
      toast.success(`Downloaded Printing Details Excel for ${order.order_no}`);
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to export Printing Details Excel'));
    } finally {
      setDownloading(false);
    }
  }, [
    downloading,
    canExportPrinting,
    sharedPrintingTrackRef,
    order,
    effectiveSectionId,
    suppliers,
    toast,
  ]);

  if (allocations.length === 0) return null;

  const printingHeaderBar = isPrintingTable ? (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/90 px-3 py-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-700">
          Printing Details
        </span>
        <span className="text-[11px] font-mono font-bold px-2 py-0.5 rounded-full border bg-white text-slate-700 border-slate-200">
          {printingTotalQty.toLocaleString()} units
        </span>
      </div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        loading={downloading}
        disabled={!canExportPrinting || downloading}
        onClick={() => void handleDownloadPrintingExcel()}
        aria-label={`Download Printing Details Excel for ${order.order_no}`}
        title={
          canExportPrinting
            ? 'Download Printing Details Excel (.xlsx)'
            : 'Record printing details, vendor, or spec before downloading Excel'
        }
        className="min-h-[36px] lg:min-h-0"
      >
        <Download className="h-3.5 w-3.5" />
        Download Excel
      </Button>
    </div>
  ) : null;

  if (!isDesktopLayout) {
    return (
      <div className="space-y-2">
        {printingHeaderBar}
        <div className="space-y-2.5">
          {allocations.map((alloc, idx) => (
            <BomAllocationRow
              key={`card-${alloc.id}`}
              layout="card"
              today={today}
              index={displayIndexStart + idx}
              alloc={alloc}
              allAllocations={allAllocations}
              order={order}
              items={items}
              suppliers={suppliers}
              canEditOrders={canEditOrders}
              canAllocateStockBom={canAllocateStockBom}
              canReverseAllocation={canReverseAllocation}
              canAccessItems={canAccessItems}
              canSendCoating={canSendCoating}
              canReceiveCoating={canReceiveCoating}
              canAccessOutward={canAccessOutward}
              finishingLots={finishingLotsByAllocationId?.get(alloc.id)}
              onOpenOutwardForCoating={
                onViewChange
                  ? ({ orderId, batchId, highlightStageName }) =>
                      onViewChange('outward', { orderId, filterOrderId: orderId, batchId, highlightStageName })
                  : undefined
              }
              isArchived={isArchived}
              isDuplicating={duplicatingAllocId === alloc.id}
              onFieldChange={onFieldChange}
              onDuplicateRow={onDuplicateRow}
              onDeleteRow={onDeleteRow}
              onInitiateReceive={onInitiateReceive}
              onOpenCustomReceive={onOpenCustomReceive}
              onRevertAllocation={onRevertAllocation}
              onMarkNotApplicable={onMarkNotApplicable}
              onOpenNewSkuModal={onOpenNewSkuModal}
              onNavigateToBatch={navigateToBatch}
              sharedPrintingTrackRef={sharedPrintingTrackRef}
              supplierOptionsOverride={precomputedSupplierOptions}
              skuOptionsOverride={precomputedSkuOptionsByCategory?.get(
                getCategoryForComponent(alloc.component_name)
              )}
            />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {printingHeaderBar}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
      <table className="w-full table-fixed text-left text-xs border-collapse">
        <thead>
          {isPrintingTable ? (
            <tr className="bg-slate-100/80 text-slate-700 font-semibold border-b border-slate-200 text-[11px]">
              <th className="py-1.5 px-1 w-[3%] text-center text-slate-400">#</th>
              <th className="py-1.5 px-1 w-[12%]">Component &amp; Source</th>
              <th className="py-1.5 px-1 w-[16%]">Bottle Name</th>
              <th className="py-1.5 px-1 w-[15%]">Variant Name</th>
              <th className="py-1.5 px-1 w-[15%]">Process</th>
              <th className="py-1.5 px-1 w-[9%] text-center">Quantity</th>
              <th className="py-1.5 px-1 w-[15%]">Supplier &amp; Due</th>
              <th className="py-1.5 px-1 w-[15%] text-right">Status &amp; Actions</th>
            </tr>
          ) : (
            <tr className="bg-slate-100/80 text-slate-700 font-semibold border-b border-slate-200 text-[11px]">
              <th className="py-1.5 px-1.5 w-[3.5%] text-center text-slate-400">#</th>
              <th className="py-1.5 px-1.5 w-[14%]">Component &amp; Source</th>
              <th className="py-1.5 px-1.5 w-[10%] text-center">Qty</th>
              <th className="py-1.5 px-1.5 w-[13%]">Spec / Notes</th>
              <th className="py-1.5 px-1.5 w-[19.5%]">Stock SKU</th>
              <th className="py-1.5 px-1.5 w-[21%]">Supplier, Bay &amp; Due</th>
              <th className="py-1.5 px-1.5 w-[19%] text-right">Status &amp; Actions</th>
            </tr>
          )}
        </thead>
        <tbody className="divide-y divide-slate-100">
          {allocations.map((alloc, idx) => (
            <BomAllocationRow
              key={alloc.id}
              layout="table"
              printingTableMode={isPrintingTable}
              today={today}
              index={displayIndexStart + idx}
              alloc={alloc}
              allAllocations={allAllocations}
              order={order}
              items={items}
              suppliers={suppliers}
              canEditOrders={canEditOrders}
              canAllocateStockBom={canAllocateStockBom}
              canReverseAllocation={canReverseAllocation}
              canAccessItems={canAccessItems}
              canSendCoating={canSendCoating}
              canReceiveCoating={canReceiveCoating}
              canAccessOutward={canAccessOutward}
              finishingLots={finishingLotsByAllocationId?.get(alloc.id)}
              onOpenOutwardForCoating={
                onViewChange
                  ? ({ orderId, batchId, highlightStageName }) =>
                      onViewChange('outward', { orderId, filterOrderId: orderId, batchId, highlightStageName })
                  : undefined
              }
              isArchived={isArchived}
              isDuplicating={duplicatingAllocId === alloc.id}
              onFieldChange={onFieldChange}
              onDuplicateRow={onDuplicateRow}
              onDeleteRow={onDeleteRow}
              onInitiateReceive={onInitiateReceive}
              onOpenCustomReceive={onOpenCustomReceive}
              onRevertAllocation={onRevertAllocation}
              onMarkNotApplicable={onMarkNotApplicable}
              onOpenNewSkuModal={onOpenNewSkuModal}
              onNavigateToBatch={navigateToBatch}
              sharedPrintingTrackRef={sharedPrintingTrackRef}
              supplierOptionsOverride={precomputedSupplierOptions}
              skuOptionsOverride={precomputedSkuOptionsByCategory?.get(
                getCategoryForComponent(alloc.component_name)
              )}
            />
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
});
