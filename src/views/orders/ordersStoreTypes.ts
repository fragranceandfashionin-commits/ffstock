import type {
  Item,
  MaterialAllocation,
  MaterialAllocationWithVendorRelations,
  OrderBatchDetail,
  OrderFollowUpStep,
  PrintingBottleEntry,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';

export type AllocationDraftOverride = {
  qty?: number;
  description?: string | null;
  printing_details?: PrintingBottleEntry[] | null;
  timeline?: string | null;
  location?: string | null;
};

export type ReceiveModalTarget = {
  alloc: MaterialAllocationWithVendorRelations;
  order: UnifiedProductionOrder | null;
  initialSkuId: string;
  initialQty: number;
  initialLocation: string;
  initialVendorId: string;
};

export type OrdersToastPort = {
  success: (
    message: string,
    titleOrAction?: string | { action?: { label: string; onClick: () => void } }
  ) => void;
  error: (message: string, title?: string) => void;
  info: (message: string, title?: string) => void;
  warning: (message: string, title?: string) => void;
};

export type OrdersMutationRuntime = {
  isMounted: () => boolean;
  isOffline: () => boolean;
  canEditOrders: () => boolean;
  canEditFollowUps: () => boolean;
  canAllocateStockBom: () => boolean;
  canReverseAllocation: () => boolean;
  canSendOrderCoating: () => boolean;
  canReceiveOrderCoating: () => boolean;
  canRevertFinishingEvent: () => boolean;
  beginMutation: (ids?: Array<string | null | undefined>) => (shouldDrain?: boolean) => void;
  markLocalIds: (ids: Array<string | null | undefined>) => void;
  drainPendingSilentReload: () => void;
  getOrders: () => UnifiedProductionOrder[];
  updateOrders: (
    updater: (prev: UnifiedProductionOrder[]) => UnifiedProductionOrder[]
  ) => void;
  patchStep: (orderId: string, stepId: string, patch: Partial<OrderFollowUpStep>) => void;
  patchAllocation: (
    allocationId: string,
    patch: Partial<MaterialAllocation>,
    nextOrderStatus?: UnifiedProductionOrder['status']
  ) => void;
  patchBatchDetail: (
    orderId: string,
    batchDetailId: string,
    patch: Partial<OrderBatchDetail>
  ) => void;
  getItems: () => Item[];
  getSuppliers: () => Supplier[];
  prependRecentlyReceived: (rows: MaterialAllocationWithVendorRelations[]) => void;
  removeRecentlyReceived: (predicate: (row: MaterialAllocationWithVendorRelations) => boolean) => void;
  toast: OrdersToastPort;
};
