import { vi } from 'vitest';
import type { User } from '@supabase/supabase-js';
import type { ToastContextValue } from '@/components/Toast';
import type { AuthContextType } from '@/lib/auth';
import { ROLE_DEFINITIONS } from '@/lib/supabase';
import type {
  Client,
  FollowUpStage,
  Item,
  MaterialAllocation,
  MaterialAllocationWithVendorRelations,
  OrderFollowUpStep,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import type { useUnifiedOrdersData } from '../useUnifiedOrdersData';

export type UnifiedOrdersHookValue = ReturnType<typeof useUnifiedOrdersData>;

export const downloadBatchExcelMock = vi.fn().mockResolvedValue('ORD-101_Batch_Details.xlsx');
export const downloadPrintingExcelMock = vi.fn().mockResolvedValue('ORD-101_Printing_Details.xlsx');
export const canPerformMock = vi.fn<(perm?: string) => boolean>(() => true);
export const useUnifiedOrdersDataMock = vi.fn<typeof useUnifiedOrdersData>();

export const toastMock: ToastContextValue = {
  showToast: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  removeToast: vi.fn(),
};

const mockUser: User = {
  id: 'u-1',
  app_metadata: {},
  user_metadata: { display_name: 'Admin', role: 'admin' },
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00Z',
  email: 'admin@ffstock.internal',
};

export const ordersAuthMock: AuthContextType = {
  user: mockUser,
  session: null,
  profile: {
    id: 'u-1',
    email: 'admin@ffstock.internal',
    display_name: 'Admin',
    role: 'admin',
    is_active: true,
    created_at: '2026-12-01T00:00:00Z',
  },
  role: 'admin',
  roleDefinition: ROLE_DEFINITIONS.admin,
  operatorName: 'Admin',
  loading: false,
  isAuthenticated: true,
  isDevMode: true,
  canForceDelete: false,
  error: null,
  signIn: vi.fn(async () => {}),
  signOut: vi.fn(async () => {}),
  switchRole: vi.fn(),
  canAccessView: () => true,
  canTransitionStage: () => true,
  canPerform: (perm) => canPerformMock(perm),
};

export async function mockOrderExcelExports() {
  const actual = await vi.importActual<typeof import('../orderExcelExports')>('../orderExcelExports');
  return {
    ...actual,
    downloadBatchDetailsExcel: downloadBatchExcelMock,
    downloadPrintingDetailsExcel: downloadPrintingExcelMock,
  };
}

export const CLIENTS: Client[] = [
  {
    id: 'cli-1',
    name: 'Aurora Perfumes',
    company_name: null,
    email: null,
    phone: null,
    preferences: null,
    status: 'active',
    created_at: '2026-12-01T00:00:00Z',
  },
];

export const SUPPLIERS: Supplier[] = [
  {
    id: 'sup-1',
    name: 'Shree Glass Works',
    contact: '9999999999',
    created_at: '2026-12-01T00:00:00Z',
  },
];

export const ITEMS: Item[] = [
  {
    id: 'item-1',
    name: '100ml Clear Glass Bottle',
    category: 'Bottles',
    unit: 'pcs',
    created_at: '2026-12-01T00:00:00Z',
  },
];

export const STAGES: FollowUpStage[] = [];

export function makeStep(status: 'yes' | 'no' | 'pending'): OrderFollowUpStep {
  return {
    id: `step-${Math.random()}`,
    order_id: 'ord-1',
    step_key: 'order_confirmed',
    label: 'Order Confirmed',
    group_name: 'Order',
    sort_order: 1,
    party_type: 'client',
    status,
    custom_message: null,
    updated_by: 'Admin',
    updated_by_user_id: null,
    updated_at: '2026-12-01T00:00:00Z',
    created_at: '2026-12-01T00:00:00Z',
  };
}

export function makeAlloc(overrides: Partial<MaterialAllocation> = {}): MaterialAllocation {
  return {
    id: 'alloc-bottles',
    order_id: 'ord-1',
    component_name: 'Bottles',
    sort_order: 1,
    source: 'vendor',
    description: null,
    vendor_id: 'sup-1',
    stock_item_id: 'item-1',
    timeline: '2020-01-01',
    status: 'pending',
    received_at: null,
    remarks: null,
    created_at: '2026-12-01T00:00:00Z',
    qty: 1000,
    qty_received: null,
    inward_batch_id: null,
    receipt_id: null,
    location: 'Raw Stock Bay A',
    inward_batch: null,
    ...overrides,
  };
}

export function makeOrder(overrides: Partial<UnifiedProductionOrder> = {}): UnifiedProductionOrder {
  return {
    id: 'ord-1',
    order_no: 'ORD-101',
    client_id: 'cli-1',
    product_name: 'Midnight Oud 100ml',
    variants: [],
    total_qty: 1000,
    due_date: null,
    status: 'in_progress',
    notes: 'Rush export order',
    completed_at: null,
    created_at: '2026-12-01T00:00:00Z',
    client: CLIENTS[0],
    material_allocations: [
      makeAlloc({ id: 'alloc-bottles', component_name: 'Bottles', sort_order: 1 }),
      makeAlloc({ id: 'alloc-coating', component_name: 'Coating', sort_order: 7, timeline: null }),
    ],
    follow_up_steps: [makeStep('pending')],
    batch_details: [],
    ...overrides,
  };
}

export function buildHookValue(orders: UnifiedProductionOrder[]): UnifiedOrdersHookValue {
  const overdueAlloc: MaterialAllocationWithVendorRelations = {
    ...makeAlloc({ id: 'alloc-bottles', timeline: '2020-01-01' }),
    order: { ...orders[0], client: CLIENTS[0] },
    vendor: SUPPLIERS[0],
    stock_item: ITEMS[0],
  };

  return {
    orders,
    ordersRef: { current: orders },
    finishingLots: [],
    finishingLotsByAllocationId: new Map(),
    refreshFinishingLots: vi.fn(async () => {}),
    handleSendOrderCoating: vi.fn(async () => true),
    handleReceiveOrderCoating: vi.fn(async () => true),
    handleRevertFinishingEvent: vi.fn(async () => true),
    printingTrackByAllocRef: { current: new Map() },
    recentlyReceived: [],
    recentSourceFilter: 'all',
    setRecentSourceFilter: vi.fn(),
    recentLimit: 50,
    loadMoreRecent: vi.fn(),
    pendingVendorAllocations: [overdueAlloc],
    orderReservedByItem: new Map<string, number>(),
    clients: CLIENTS,
    suppliers: SUPPLIERS,
    items: ITEMS,
    stages: STAGES,
    schemaReadiness: {
      missingPrintingDetails: false,
      missingOrderDate: false,
      missingBatchDetails: false,
      missingFinishingReceipts: false,
    },
    loading: false,
    refreshing: false,
    error: null,
    includeCompleted: false,
    setIncludeCompleted: vi.fn(),
    includeCancelled: false,
    setIncludeCancelled: vi.fn(),
    expandedOrderIds: new Set(['ord-1']),
    setExpandedOrderIds: vi.fn(),
    setPinnedOrderId: vi.fn(),
    hasInitializedExpansionRef: { current: true },
    duplicatingAllocId: null,
    receiveModalTarget: null,
    setReceiveModalTarget: vi.fn(),
    loadData: vi.fn().mockResolvedValue(undefined),
    flushPendingFieldSaves: vi.fn().mockResolvedValue(undefined),
    registerCreatedItems: vi.fn(),
    handleStepStatusChange: vi.fn().mockResolvedValue(undefined),
    handleStepMessageSave: vi.fn().mockResolvedValue(true),
    handleAllocationFieldChange: vi.fn().mockResolvedValue(true),
    handleInitiateReceive: vi.fn().mockResolvedValue(undefined),
    handleOpenCustomReceive: vi.fn().mockResolvedValue(undefined),
    executeReceiveAllocation: vi.fn().mockResolvedValue(true),
    executeRevertAllocation: vi.fn().mockResolvedValue(true),
    executeBulkVendorReceive: vi.fn().mockResolvedValue(true),
    handleSetAllocationNotApplicable: vi.fn().mockResolvedValue(true),
    handleDuplicateAllocationRow: vi.fn().mockResolvedValue(undefined),
    handleAddCustomAllocationRow: vi.fn().mockResolvedValue(true),
    handleDeleteAllocationRow: vi.fn().mockResolvedValue(undefined),
    handleAddBatchDetail: vi.fn().mockResolvedValue(true),
    handleUpdateBatchDetail: vi.fn().mockResolvedValue(true),
    handleDeleteBatchDetail: vi.fn().mockResolvedValue(true),
    handleCompleteOrder: vi.fn().mockResolvedValue(true),
    handleUpdateOrder: vi.fn().mockResolvedValue(true),
    handleCancelOrder: vi.fn().mockResolvedValue(true),
    handleReopenOrder: vi.fn().mockResolvedValue(null),
    handleRepeatOrder: vi.fn().mockResolvedValue(null),
    handleInitFollowUpSteps: vi.fn().mockResolvedValue(true),
    handleDeleteOrder: vi.fn().mockResolvedValue(true),
    handleCreateBatchOrders: vi.fn().mockResolvedValue({ succeeded: [], failed: [] }),
    handleCreateQuickClient: vi.fn().mockResolvedValue(CLIENTS[0]),
    toggleOrderExpand: vi.fn(),
    expandOrders: vi.fn(),
    collapseAllOrders: vi.fn(),
  };
}
