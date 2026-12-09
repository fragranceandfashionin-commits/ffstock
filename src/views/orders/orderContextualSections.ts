import type {
  Item,
  MaterialAllocation,
  OrderBatchDetail,
  OrderFollowUpStep,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { getTodayDateString } from '@/lib/utils';
import {
  computeOrderFollowUpStats,
  sanitizeCsvCell,
  sortFollowUpSteps,
  type FollowUpReadinessFilter,
} from '../follow-up/followUpUtils';
import {
  formatPrintingSummary,
  matchesPrintingDetailsQuery,
  sortAllocations,
} from './orderBomUtils';

export type ContextualSectionId =
  | 'bottles_finish'
  | 'box_keyline'
  | 'cap_atomizer'
  | 'sticker_labels'
  | 'cards_packaging'
  | 'raw_material_custom';

export type ContextualSectionMeta = {
  id: ContextualSectionId;
  number: number;
  title: string;
  shortTitle: string;
};

export const CONTEXTUAL_SECTIONS: readonly ContextualSectionMeta[] = [
  {
    id: 'bottles_finish',
    number: 1,
    title: 'Bottles & Bottle Finish',
    shortTitle: 'Bottles & Finish',
  },
  {
    id: 'box_keyline',
    number: 2,
    title: 'Box & Keyline',
    shortTitle: 'Box & Keyline',
  },
  {
    id: 'cap_atomizer',
    number: 3,
    title: 'Cap & Atomizer',
    shortTitle: 'Cap & Atomizer',
  },
  {
    id: 'sticker_labels',
    number: 4,
    title: 'Sticker & Labels',
    shortTitle: 'Sticker & Labels',
  },
  {
    id: 'cards_packaging',
    number: 5,
    title: 'Inner/Outer & Cellophane',
    shortTitle: 'Inner/Outer & Cello',
  },
  {
    id: 'raw_material_custom',
    number: 6,
    title: 'Batch Details & Custom',
    shortTitle: 'Batch & Custom',
  },
] as const;

const STEP_KEY_TO_SECTION: Record<string, ContextualSectionId> = {
  // Section 1: Bottles & Bottle Finish
  bottle_colour_approval: 'bottles_finish',
  bottle_design_status: 'bottles_finish',
  bottle_printing_positive: 'bottles_finish',
  // Section 2: Box & Keyline
  box_keyline_received: 'box_keyline',
  box_keyline_sent_to_party: 'box_keyline',
  box_design_received: 'box_keyline',
  // Section 4: Sticker & Labels
  sticker_dimension_to_party: 'sticker_labels',
  sticker_design_received: 'sticker_labels',
};

export type ContextualSectionSlot =
  | {
      kind: 'bom_group';
      componentKey: string;
      displayIndexStart: number;
      allocations: MaterialAllocation[];
    }
  | {
      kind: 'follow_up_step';
      step: OrderFollowUpStep;
    }
  | {
      kind: 'batch_details_slot';
    }
  | {
      kind: 'custom_allocations';
      displayIndexStart: number;
      allocations: MaterialAllocation[];
    };

export type ContextualSectionGroup = ContextualSectionMeta & {
  allocations: MaterialAllocation[];
  steps: OrderFollowUpStep[];
  orderedSlots: ContextualSectionSlot[];
  bomReceivedCount: number;
  bomPendingCount: number;
  bomTotalCount: number;
  stepsYesCount: number;
  stepsNoCount: number;
  stepsPendingCount: number;
  stepsTotalCount: number;
  hasActionNeeded: boolean;
};

export type GroupedOrderSections = {
  orderConfirmationStep: OrderFollowUpStep | null;
  sections: ContextualSectionGroup[];
};

export function sortBatchDetails(details?: OrderBatchDetail[] | null): OrderBatchDetail[] {
  if (!details || details.length === 0) return [];
  return [...details].sort((a, b) => {
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    const tA = a.created_at ? Date.parse(a.created_at) || 0 : 0;
    const tB = b.created_at ? Date.parse(b.created_at) || 0 : 0;
    return tA - tB;
  });
}

export function resolveSectionForAllocation(alloc: MaterialAllocation): ContextualSectionId {
  if (alloc.sort_order > 10) {
    return 'raw_material_custom';
  }

  const name = (alloc.component_name || '').toLowerCase().trim();

  if (
    name === 'bottles' ||
    name === 'bottle' ||
    name === 'coating' ||
    name === 'printing' ||
    name.includes('bottle') ||
    name.includes('flask') ||
    name.includes('vial') ||
    name.includes('coating') ||
    name.includes('printing')
  ) {
    return 'bottles_finish';
  }

  if (
    name === 'inner outer' ||
    name === 'cellophane' ||
    name.includes('inner outer') ||
    name.includes('cellophane') ||
    name.includes('card')
  ) {
    return 'cards_packaging';
  }

  if (name === 'box' || name.includes('box') || name.includes('carton')) {
    return 'box_keyline';
  }

  if (
    name === 'cap' ||
    name === 'atomizer' ||
    name.includes('cap') ||
    name.includes('closure') ||
    name.includes('atomizer') ||
    name.includes('pump')
  ) {
    return 'cap_atomizer';
  }

  if (name === 'sticker' || name.includes('sticker') || name.includes('label')) {
    return 'sticker_labels';
  }

  return 'raw_material_custom';
}

export function resolveSectionForStep(step: OrderFollowUpStep): ContextualSectionId | 'order_gate' {
  if (step.step_key === 'order_confirmed') {
    return 'order_gate';
  }
  return STEP_KEY_TO_SECTION[step.step_key] ?? 'raw_material_custom';
}

function buildOrderedSlotsForSection(
  sectionId: ContextualSectionId,
  secAllocs: MaterialAllocation[],
  secSteps: OrderFollowUpStep[]
): ContextualSectionSlot[] {
  const orderedSlots: ContextualSectionSlot[] = [];
  const stepByKey = new Map<string, OrderFollowUpStep>();
  for (const s of secSteps) {
    if (!stepByKey.has(s.step_key)) {
      stepByKey.set(s.step_key, s);
    }
  }
  const consumedStepIds = new Set<string>();
  const consumedAllocIds = new Set<string>();
  let runningBomIdx = 0;

  const pushBomGroup = (componentKey: string, list: MaterialAllocation[]) => {
    if (list.length === 0) return;
    for (const a of list) consumedAllocIds.add(a.id);
    orderedSlots.push({
      kind: 'bom_group',
      componentKey,
      displayIndexStart: runningBomIdx,
      allocations: list,
    });
    runningBomIdx += list.length;
  };

  const pushStepKey = (stepKey: string) => {
    const step = stepByKey.get(stepKey);
    if (!step || consumedStepIds.has(step.id)) return;
    consumedStepIds.add(step.id);
    orderedSlots.push({ kind: 'follow_up_step', step });
  };

  const pushRemaining = () => {
    const leftoverAllocs = secAllocs.filter((a) => !consumedAllocIds.has(a.id));
    if (leftoverAllocs.length > 0) {
      pushBomGroup(`${sectionId}_other`, leftoverAllocs);
    }
    for (const step of secSteps) {
      if (!consumedStepIds.has(step.id)) {
        consumedStepIds.add(step.id);
        orderedSlots.push({ kind: 'follow_up_step', step });
      }
    }
  };

  if (sectionId === 'bottles_finish') {
    const bottlesAllocs: MaterialAllocation[] = [];
    const coatingAllocs: MaterialAllocation[] = [];
    const printingAllocs: MaterialAllocation[] = [];

    for (const a of secAllocs) {
      const name = (a.component_name || '').toLowerCase().trim();
      if (name === 'coating' || name.includes('coating')) {
        coatingAllocs.push(a);
      } else if (name === 'printing' || name.includes('printing')) {
        printingAllocs.push(a);
      } else if (
        name === 'bottles' ||
        name === 'bottle' ||
        name.includes('bottle') ||
        name.includes('flask') ||
        name.includes('vial')
      ) {
        bottlesAllocs.push(a);
      }
    }

    pushBomGroup('bottles', bottlesAllocs);
    pushStepKey('bottle_colour_approval');
    pushBomGroup('coating', coatingAllocs);
    pushStepKey('bottle_design_status');
    pushStepKey('bottle_printing_positive');
    pushBomGroup('printing', printingAllocs);
    pushRemaining();
    return orderedSlots;
  }

  if (sectionId === 'box_keyline') {
    const boxAllocs = secAllocs.filter((a) => {
      const name = (a.component_name || '').toLowerCase().trim();
      return name === 'box' || name.includes('box') || name.includes('carton');
    });
    pushStepKey('box_keyline_received');
    pushStepKey('box_keyline_sent_to_party');
    pushStepKey('box_design_received');
    pushBomGroup('box', boxAllocs);
    pushRemaining();
    return orderedSlots;
  }

  if (sectionId === 'cap_atomizer') {
    pushBomGroup('cap_atomizer', secAllocs);
    pushRemaining();
    return orderedSlots;
  }

  if (sectionId === 'sticker_labels') {
    const stickerAllocs = secAllocs.filter((a) => {
      const name = (a.component_name || '').toLowerCase().trim();
      return name === 'sticker' || name.includes('sticker') || name.includes('label');
    });
    pushStepKey('sticker_dimension_to_party');
    pushStepKey('sticker_design_received');
    pushBomGroup('sticker', stickerAllocs);
    pushRemaining();
    return orderedSlots;
  }

  if (sectionId === 'cards_packaging') {
    pushBomGroup('cards_packaging', secAllocs);
    pushRemaining();
    return orderedSlots;
  }

  // Section 6: Raw Material (<= 10) -> Batch Details -> Custom Components (> 10) -> Any unknown steps
  const preCustomAllocs = secAllocs.filter((a) => a.sort_order <= 10);
  const customAllocs = secAllocs.filter((a) => a.sort_order > 10);

  const rawAllocs = preCustomAllocs.filter((a) => {
    const name = (a.component_name || '').toLowerCase().trim();
    return name === 'raw material' || name.includes('raw');
  });
  const otherPreCustomAllocs = preCustomAllocs.filter((a) => !rawAllocs.includes(a));

  pushBomGroup('raw_material', rawAllocs);
  if (otherPreCustomAllocs.length > 0) {
    pushBomGroup('raw_material_other', otherPreCustomAllocs);
  }

  orderedSlots.push({ kind: 'batch_details_slot' });

  if (customAllocs.length > 0) {
    for (const a of customAllocs) consumedAllocIds.add(a.id);
    orderedSlots.push({
      kind: 'custom_allocations',
      displayIndexStart: runningBomIdx,
      allocations: customAllocs,
    });
    runningBomIdx += customAllocs.length;
  }

  for (const step of secSteps) {
    if (!consumedStepIds.has(step.id)) {
      consumedStepIds.add(step.id);
      orderedSlots.push({ kind: 'follow_up_step', step });
    }
  }

  return orderedSlots;
}

export function groupOrderIntoContextualSections(
  allocations?: MaterialAllocation[] | null,
  steps?: OrderFollowUpStep[] | null
): GroupedOrderSections {
  const sortedAllocs = sortAllocations(allocations ?? []);
  const sortedSteps = sortFollowUpSteps(steps ?? []);

  let orderConfirmationStep: OrderFollowUpStep | null = null;
  const allocBuckets = new Map<ContextualSectionId, MaterialAllocation[]>();
  const stepBuckets = new Map<ContextualSectionId, OrderFollowUpStep[]>();

  for (const meta of CONTEXTUAL_SECTIONS) {
    allocBuckets.set(meta.id, []);
    stepBuckets.set(meta.id, []);
  }

  for (const alloc of sortedAllocs) {
    const sectionId = resolveSectionForAllocation(alloc);
    allocBuckets.get(sectionId)!.push(alloc);
  }

  for (const step of sortedSteps) {
    const target = resolveSectionForStep(step);
    if (target === 'order_gate') {
      orderConfirmationStep = step;
    } else {
      stepBuckets.get(target)!.push(step);
    }
  }

  const sections: ContextualSectionGroup[] = CONTEXTUAL_SECTIONS.map((meta) => {
    const secAllocs = allocBuckets.get(meta.id) ?? [];
    const secSteps = stepBuckets.get(meta.id) ?? [];
    const orderedSlots = buildOrderedSlotsForSection(meta.id, secAllocs, secSteps);

    const bomReceivedCount = secAllocs.filter((a) => a.status === 'received').length;
    const bomTotalCount = secAllocs.length;
    const bomPendingCount = bomTotalCount - bomReceivedCount;

    let stepsYesCount = 0;
    let stepsNoCount = 0;
    let stepsPendingCount = 0;
    for (const s of secSteps) {
      if (s.status === 'yes') stepsYesCount += 1;
      else if (s.status === 'no') stepsNoCount += 1;
      else stepsPendingCount += 1;
    }

    const stepsTotalCount = secSteps.length;
    const hasActionNeeded = bomPendingCount > 0 || stepsNoCount > 0 || stepsPendingCount > 0;

    return {
      ...meta,
      allocations: secAllocs,
      steps: secSteps,
      orderedSlots,
      bomReceivedCount,
      bomPendingCount,
      bomTotalCount,
      stepsYesCount,
      stepsNoCount,
      stepsPendingCount,
      stepsTotalCount,
      hasActionNeeded,
    };
  });

  return {
    orderConfirmationStep,
    sections,
  };
}

export type ComponentCategoryStatusFilter = 'all' | 'action_needed' | 'blocked' | 'done';

export type ComponentCategorySummary = {
  id: ContextualSectionId;
  actionOrdersCount: number;
  blockedOrdersCount: number;
  doneOrdersCount: number;
  pendingCount: number;
};

export type OrderComponentSlice = {
  order: UnifiedProductionOrder;
  section: ContextualSectionGroup;
  orderConfirmedStatus: 'yes' | 'no' | 'pending';
};

export function computeComponentCategorySummaries(
  orders: UnifiedProductionOrder[]
): Record<ContextualSectionId, ComponentCategorySummary> {
  const summaries = {} as Record<ContextualSectionId, ComponentCategorySummary>;
  for (const meta of CONTEXTUAL_SECTIONS) {
    summaries[meta.id] = {
      id: meta.id,
      actionOrdersCount: 0,
      blockedOrdersCount: 0,
      doneOrdersCount: 0,
      pendingCount: 0,
    };
  }

  for (const order of orders) {
    if (order.status !== 'planning' && order.status !== 'in_progress') {
      continue;
    }
    const grouped = groupOrderIntoContextualSections(
      order.material_allocations,
      order.follow_up_steps
    );
    for (const sec of grouped.sections) {
      const target = summaries[sec.id];
      const hasContent =
        sec.bomTotalCount > 0 ||
        sec.stepsTotalCount > 0 ||
        (sec.id === 'raw_material_custom' && (order.batch_details?.length ?? 0) > 0);
      if (!hasContent) continue;

      if (sec.hasActionNeeded) {
        target.actionOrdersCount += 1;
        target.pendingCount += sec.bomPendingCount + sec.stepsPendingCount + sec.stepsNoCount;
      } else {
        target.doneOrdersCount += 1;
      }
      if (sec.stepsNoCount > 0) {
        target.blockedOrdersCount += 1;
      }
    }
  }

  return summaries;
}

export function buildOrderComponentSlices(
  orders: UnifiedProductionOrder[],
  sectionId: ContextualSectionId,
  filters: {
    searchQuery?: string;
    clientId?: string;
    status?: ComponentCategoryStatusFilter;
    includeArchived?: boolean;
  } = {}
): OrderComponentSlice[] {
  const query = (filters.searchQuery ?? '').trim().toLowerCase();
  const clientId = filters.clientId && filters.clientId !== 'all' ? filters.clientId : '';
  const statusFilter = filters.status ?? 'all';
  const includeArchived = filters.includeArchived ?? false;

  const result: OrderComponentSlice[] = [];

  for (const order of orders) {
    if (!includeArchived && order.status !== 'planning' && order.status !== 'in_progress') {
      continue;
    }
    if (clientId && order.client_id !== clientId) continue;

    const grouped = groupOrderIntoContextualSections(
      order.material_allocations,
      order.follow_up_steps
    );
    const section = grouped.sections.find((s) => s.id === sectionId);
    if (!section) continue;

    const hasContent =
      section.bomTotalCount > 0 ||
      section.stepsTotalCount > 0 ||
      sectionId === 'raw_material_custom';
    if (!hasContent) continue;

    if (statusFilter === 'action_needed' && !section.hasActionNeeded) continue;
    if (statusFilter === 'blocked' && section.stepsNoCount === 0) continue;
    if (statusFilter === 'done' && section.hasActionNeeded) continue;

    if (query) {
      const matchOrderNo = order.order_no.toLowerCase().includes(query);
      const matchProduct = order.product_name.toLowerCase().includes(query);
      const matchClientName = (order.client?.name ?? '').toLowerCase().includes(query);
      const matchCompanyName = (order.client?.company_name ?? '').toLowerCase().includes(query);
      const matchAlloc = section.allocations.some(
        (a) =>
          a.component_name.toLowerCase().includes(query) ||
          (a.description ?? '').toLowerCase().includes(query) ||
          matchesPrintingDetailsQuery(a.printing_details, query)
      );
      const matchStep = section.steps.some(
        (s) =>
          s.label.toLowerCase().includes(query) ||
          (s.custom_message ?? '').toLowerCase().includes(query)
      );
      const matchBatch =
        sectionId === 'raw_material_custom' &&
        (order.batch_details ?? []).some(
          (bd) =>
            bd.fragrance_name.toLowerCase().includes(query) ||
            (bd.party_name ?? '').toLowerCase().includes(query) ||
            (bd.variants ?? []).some((v) => v.variant.toLowerCase().includes(query))
        );

      if (
        !matchOrderNo &&
        !matchProduct &&
        !matchClientName &&
        !matchCompanyName &&
        !matchAlloc &&
        !matchStep &&
        !matchBatch
      ) {
        continue;
      }
    }

    result.push({
      order,
      section,
      orderConfirmedStatus: grouped.orderConfirmationStep?.status ?? 'pending',
    });
  }

  return result;
}

export type UnifiedOrderKpis = {
  activeOrders: number;
  confirmedOrders: number;
  blockedStepsCount: number;
  pendingBomItems: number;
  overdueVendorItems: number;
};

export function computeUnifiedOrderKpis(
  orders: UnifiedProductionOrder[],
  today: string = getTodayDateString()
): UnifiedOrderKpis {
  let activeOrders = 0;
  let confirmedOrders = 0;
  let blockedStepsCount = 0;
  let pendingBomItems = 0;
  let overdueVendorItems = 0;

  for (const order of orders) {
    if (order.status !== 'planning' && order.status !== 'in_progress') {
      continue;
    }
    activeOrders += 1;

    const stats = computeOrderFollowUpStats(order.follow_up_steps);
    if (stats.isConfirmed) confirmedOrders += 1;
    blockedStepsCount += stats.noCount;

    for (const alloc of order.material_allocations ?? []) {
      if (alloc.status === 'pending') {
        pendingBomItems += 1;
        if (alloc.source === 'vendor' && alloc.timeline && alloc.timeline < today) {
          overdueVendorItems += 1;
        }
      }
    }
  }

  return {
    activeOrders,
    confirmedOrders,
    blockedStepsCount,
    pendingBomItems,
    overdueVendorItems,
  };
}

export type UnifiedOrderStatusFilter = 'all' | 'planning' | 'in_progress' | 'completed' | 'cancelled';

export type UnifiedOrderBomFilter = 'all' | 'pending_bom';

export type UnifiedOrderFilters = {
  searchQuery?: string;
  statusFilter?: UnifiedOrderStatusFilter;
  activeOnly?: boolean;
  clientId?: string;
  readiness?: FollowUpReadinessFilter;
  stepKey?: string;
  bomFilter?: UnifiedOrderBomFilter;
};

export function filterUnifiedOrders(
  orders: UnifiedProductionOrder[],
  filters: UnifiedOrderFilters
): UnifiedProductionOrder[] {
  const query = (filters.searchQuery ?? '').trim().toLowerCase();
  const statusFilter = filters.statusFilter ?? 'all';
  const clientId = filters.clientId && filters.clientId !== 'all' ? filters.clientId : '';
  const readiness = filters.readiness ?? 'all';
  const stepKey = filters.stepKey && filters.stepKey !== 'all' ? filters.stepKey : '';
  const bomFilter = filters.bomFilter ?? 'all';

  return orders.filter((order) => {
    if (filters.activeOnly && order.status !== 'planning' && order.status !== 'in_progress') {
      return false;
    }

    // When statusFilter === 'all', preserve included archived or pinned orders as intended
    if (statusFilter !== 'all' && order.status !== statusFilter) {
      return false;
    }

    if (clientId && order.client_id !== clientId) {
      return false;
    }

    if (bomFilter === 'pending_bom') {
      const isActive = order.status === 'planning' || order.status === 'in_progress';
      const hasPendingBom = (order.material_allocations ?? []).some((a) => a.status === 'pending');
      if (!isActive || !hasPendingBom) return false;
    }

    const steps = sortFollowUpSteps(order.follow_up_steps ?? []);
    const stats = computeOrderFollowUpStats(steps);

    if (readiness === 'confirmed' && !stats.isConfirmed) return false;
    if (readiness === 'unconfirmed' && stats.isConfirmed) return false;
    if (readiness === 'blocked' && !stats.isBlocked) return false;
    if (readiness === 'pending' && stats.pendingCount === 0) return false;
    if (readiness === 'ready' && !stats.isFullyReady) return false;

    if (stepKey) {
      const targetStep = steps.find((s) => s.step_key === stepKey);
      if (!targetStep || (targetStep.status !== 'pending' && targetStep.status !== 'no')) {
        return false;
      }
    }

    if (query) {
      const matchOrderNo = order.order_no.toLowerCase().includes(query);
      const matchProduct = order.product_name.toLowerCase().includes(query);
      const matchClientName = (order.client?.name ?? '').toLowerCase().includes(query);
      const matchCompanyName = (order.client?.company_name ?? '').toLowerCase().includes(query);
      const matchNotes = (order.notes ?? '').toLowerCase().includes(query);
      const matchBom = (order.material_allocations ?? []).some(
        (a) =>
          a.component_name.toLowerCase().includes(query) ||
          (a.description ?? '').toLowerCase().includes(query) ||
          matchesPrintingDetailsQuery(a.printing_details, query)
      );
      const matchStepNote = steps.some((s) =>
        (s.custom_message ?? '').toLowerCase().includes(query)
      );
      const matchBatchDetails = (order.batch_details ?? []).some(
        (bd) =>
          bd.fragrance_name.toLowerCase().includes(query) ||
          (bd.party_name ?? '').toLowerCase().includes(query) ||
          (bd.variants ?? []).some((v) => v.variant.toLowerCase().includes(query))
      );

      if (
        !matchOrderNo &&
        !matchProduct &&
        !matchClientName &&
        !matchCompanyName &&
        !matchNotes &&
        !matchBom &&
        !matchStepNote &&
        !matchBatchDetails
      ) {
        return false;
      }
    }

    return true;
  });
}

export function buildUnifiedOrdersCsvRows(
  orders: UnifiedProductionOrder[],
  suppliers: Supplier[] = [],
  items: Item[] = []
): {
  headers: string[];
  rows: string[][];
} {
  const headers = [
    'Order No',
    'Order Status',
    'Client',
    'Company',
    'Product',
    'Variants',
    'Order Qty',
    'Order Date',
    'Due Date',
    'Record Type',
    'Contextual Section',
    'Component / Step',
    'Source / Party',
    'Status',
    'Planned Qty / Step #',
    'Received Qty',
    'Spec / Custom Message',
    'SKU / Updated By',
    'Supplier / Updated At',
    'Batch / Location',
  ];

  const supplierMap = new Map(suppliers.map((s) => [s.id, s.name]));
  const itemMap = new Map(items.map((i) => [i.id, i.name]));
  const sectionTitleMap = new Map(CONTEXTUAL_SECTIONS.map((s) => [s.id, s.title]));

  const rows: string[][] = [];

  for (const order of orders) {
    const variantsText = Array.isArray(order.variants)
      ? order.variants.map((v) => String(v)).join('; ')
      : '';
    const allocs = sortAllocations(order.material_allocations ?? []);
    const steps = sortFollowUpSteps(order.follow_up_steps ?? []);
    const batchDetails = sortBatchDetails(order.batch_details);

    if (allocs.length === 0 && steps.length === 0 && batchDetails.length === 0) {
      rows.push([
        sanitizeCsvCell(order.order_no),
        sanitizeCsvCell(order.status),
        sanitizeCsvCell(order.client?.name ?? ''),
        sanitizeCsvCell(order.client?.company_name ?? ''),
        sanitizeCsvCell(order.product_name),
        sanitizeCsvCell(variantsText),
        sanitizeCsvCell(order.total_qty),
        sanitizeCsvCell(order.order_date ?? ''),
        sanitizeCsvCell(order.due_date ?? ''),
        'ORDER',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
      ]);
      continue;
    }

    for (const alloc of allocs) {
      const sectionId = resolveSectionForAllocation(alloc);
      const sectionTitle = sectionTitleMap.get(sectionId) ?? 'Other';
      const skuName = alloc.stock_item_id ? itemMap.get(alloc.stock_item_id) ?? '' : '';
      const vendorName =
        alloc.source === 'vendor'
          ? (alloc.vendor_id ? supplierMap.get(alloc.vendor_id) ?? '' : 'Unassigned')
          : 'In-House Warehouse';
      const batchOrLoc = alloc.inward_batch?.batch_no
        ? `${alloc.inward_batch.batch_no} (${alloc.location ?? 'Raw Stock Bay A'})`
        : (alloc.location ?? '');

      const specText = [formatPrintingSummary(alloc.printing_details), alloc.description ?? '']
        .filter(Boolean)
        .join(' — ');

      rows.push([
        sanitizeCsvCell(order.order_no),
        sanitizeCsvCell(order.status),
        sanitizeCsvCell(order.client?.name ?? ''),
        sanitizeCsvCell(order.client?.company_name ?? ''),
        sanitizeCsvCell(order.product_name),
        sanitizeCsvCell(variantsText),
        sanitizeCsvCell(order.total_qty),
        sanitizeCsvCell(order.order_date ?? ''),
        sanitizeCsvCell(order.due_date ?? ''),
        'BOM',
        sanitizeCsvCell(sectionTitle),
        sanitizeCsvCell(alloc.component_name),
        sanitizeCsvCell(alloc.source),
        sanitizeCsvCell(alloc.status),
        sanitizeCsvCell(alloc.qty || order.total_qty || 0),
        sanitizeCsvCell(alloc.qty_received ?? ''),
        sanitizeCsvCell(specText),
        sanitizeCsvCell(skuName),
        sanitizeCsvCell(vendorName),
        sanitizeCsvCell(batchOrLoc),
      ]);
    }

    for (const bd of batchDetails) {
      const breakdown = (bd.variants ?? [])
        .map((v) => `${v.variant}: ${v.qty}`)
        .join('; ');
      rows.push([
        sanitizeCsvCell(order.order_no),
        sanitizeCsvCell(order.status),
        sanitizeCsvCell(order.client?.name ?? ''),
        sanitizeCsvCell(order.client?.company_name ?? ''),
        sanitizeCsvCell(order.product_name),
        sanitizeCsvCell(variantsText),
        sanitizeCsvCell(order.total_qty),
        sanitizeCsvCell(order.order_date ?? ''),
        sanitizeCsvCell(order.due_date ?? ''),
        'BATCH_DETAIL',
        sanitizeCsvCell(sectionTitleMap.get('raw_material_custom') ?? 'Batch Details & Custom'),
        sanitizeCsvCell(bd.fragrance_name),
        sanitizeCsvCell(bd.party_name ?? order.client?.name ?? ''),
        'RECORDED',
        sanitizeCsvCell(bd.total_qty),
        '',
        sanitizeCsvCell(breakdown),
        sanitizeCsvCell(bd.updated_by ?? ''),
        sanitizeCsvCell(bd.updated_by || bd.updated_by_user_id ? bd.updated_at : ''),
        '',
      ]);
    }

    for (const step of steps) {
      const target = resolveSectionForStep(step);
      const sectionTitle =
        target === 'order_gate'
          ? 'Order Confirmation Gate'
          : (sectionTitleMap.get(target) ?? 'Other');

      rows.push([
        sanitizeCsvCell(order.order_no),
        sanitizeCsvCell(order.status),
        sanitizeCsvCell(order.client?.name ?? ''),
        sanitizeCsvCell(order.client?.company_name ?? ''),
        sanitizeCsvCell(order.product_name),
        sanitizeCsvCell(variantsText),
        sanitizeCsvCell(order.total_qty),
        sanitizeCsvCell(order.order_date ?? ''),
        sanitizeCsvCell(order.due_date ?? ''),
        'FOLLOW_UP',
        sanitizeCsvCell(sectionTitle),
        sanitizeCsvCell(step.label),
        sanitizeCsvCell(step.party_type),
        sanitizeCsvCell(step.status),
        sanitizeCsvCell(step.sort_order),
        '',
        sanitizeCsvCell(step.custom_message ?? ''),
        sanitizeCsvCell(step.updated_by ?? ''),
        sanitizeCsvCell(step.updated_by || step.updated_by_user_id ? step.updated_at : ''),
        '',
      ]);
    }
  }

  return { headers, rows };
}
