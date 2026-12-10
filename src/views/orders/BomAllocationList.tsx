import { memo, useCallback } from 'react';
import type { SearchSelectOption } from '@/components/ui';
import type { NavigationContext } from '@/components/AppShell';
import type { View } from '@/lib/types';
import type {
  Item,
  MaterialAllocation,
  PrintingBottleEntry,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { BomAllocationRow } from './BomAllocationRow';
import { getCategoryForComponent, isPrintingComponent } from './orderBomUtils';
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
  canEditOrders: boolean;
  canAllocateStockBom: boolean;
  canReverseAllocation: boolean;
  canAccessItems: boolean;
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
  onOpenNewSkuModal: (target: {
    id: string;
    component_name: string;
    initialCategory: string;
    initialName: string;
  }) => void;
  onNavigateToBatch?: never;
  onViewChange?: (view: View, context?: NavigationContext) => void;
  sharedPrintingTrackRef?: React.MutableRefObject<Map<string, { inFlight: string | null; failed: string | null }>>;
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
  canEditOrders,
  canAllocateStockBom,
  canReverseAllocation,
  canAccessItems,
  isArchived,
  duplicatingAllocId,
  onFieldChange,
  onDuplicateRow,
  onDeleteRow,
  onInitiateReceive,
  onOpenCustomReceive,
  onRevertAllocation,
  onOpenNewSkuModal,
  onViewChange,
  sharedPrintingTrackRef,
  precomputedSupplierOptions,
  precomputedSkuOptionsByCategory,
}: BomAllocationListProps) {
  const navigateToBatch = useCallback(
    (batchNo: string) => {
      onViewChange?.('items', {
        batchId: batchNo,
        activeTab: 'batches',
      });
    },
    [onViewChange]
  );

  if (allocations.length === 0) return null;

  const isPrintingTable = allocations.every((a) => isPrintingComponent(a.component_name));

  if (!isDesktopLayout) {
    return (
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
            isArchived={isArchived}
            isDuplicating={duplicatingAllocId === alloc.id}
            onFieldChange={onFieldChange}
            onDuplicateRow={onDuplicateRow}
            onDeleteRow={onDeleteRow}
            onInitiateReceive={onInitiateReceive}
            onOpenCustomReceive={onOpenCustomReceive}
            onRevertAllocation={onRevertAllocation}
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
    );
  }

  return (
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
              isArchived={isArchived}
              isDuplicating={duplicatingAllocId === alloc.id}
              onFieldChange={onFieldChange}
              onDuplicateRow={onDuplicateRow}
              onDeleteRow={onDeleteRow}
              onInitiateReceive={onInitiateReceive}
              onOpenCustomReceive={onOpenCustomReceive}
              onRevertAllocation={onRevertAllocation}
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
  );
});
