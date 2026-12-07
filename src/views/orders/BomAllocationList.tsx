import type { NavigationContext } from '@/components/AppShell';
import type { View } from '@/lib/types';
import type { Item, MaterialAllocation, Supplier, UnifiedProductionOrder } from '@/lib/types/database';
import { BomAllocationRow } from './BomAllocationRow';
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
    value: string | number | null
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
  onViewChange?: (view: View, context?: NavigationContext) => void;
};

export function BomAllocationList({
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
}: BomAllocationListProps) {
  if (allocations.length === 0) return null;

  const navigateToBatch = (batchNo: string) => {
    onViewChange?.('items', {
      batchId: batchNo,
      activeTab: 'batches',
    });
  };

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
          />
        ))}
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
      <table className="w-full text-left text-xs border-collapse">
        <thead>
          <tr className="bg-slate-100/80 text-slate-700 font-semibold border-b border-slate-200">
            <th className="py-2 px-2.5 w-8 text-center text-slate-400">#</th>
            <th className="py-2 px-2.5 w-32">Component</th>
            <th className="py-2 px-2.5 w-24">Source</th>
            <th className="py-2 px-2.5 w-24 text-center">Qty</th>
            <th className="py-2 px-2.5 min-w-[150px]">Specification</th>
            <th className="py-2 px-2.5 min-w-[180px]">Warehouse SKU</th>
            <th className="py-2 px-2.5 min-w-[160px]">Supplier</th>
            <th className="py-2 px-2.5 w-28 text-center">Due Date</th>
            <th className="py-2 px-2.5 w-28">Location</th>
            <th className="py-2 px-2.5 w-36 text-center">Inward / Status</th>
            <th className="py-2 px-2 w-8 text-center"></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {allocations.map((alloc, idx) => (
            <BomAllocationRow
              key={alloc.id}
              layout="table"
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
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
