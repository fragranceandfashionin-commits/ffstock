import type {
  FollowUpStage,
  Item,
  MaterialAllocation,
  OrderBatchDetail,
  OrderFollowUpStep,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { getTodayDateString } from '@/lib/utils';
import { sortBatchDetails } from '@/lib/orderSorting';
import {
  computeOrderFollowUpStats,
  normalizeFollowUpItems,
  sanitizeCsvCell,
  sortFollowUpSteps,
  type FollowUpReadinessFilter,
} from '../follow-up/followUpUtils';
import {
  formatPrintingSummary,
  isAllocationApplicable,
  isBottlesFinishComponent,
  isBoxComponent,
  isCapAtomizerComponent,
  isCardsPackagingComponent,
  isStickerComponent,
  matchesPrintingDetailsQuery,
  resolveStepNotApplicableComponent,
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
  stepsNotApplicableCount: number;
  stepsTotalCount: number;
  hasActionNeeded: boolean;
};

export type GroupedOrderSections = {
  orderConfirmationStep: OrderFollowUpStep | null;
  sections: ContextualSectionGroup[];
};

export const BATCH_VARIANTS_NAME_LABEL = 'Variants Name';

export function formatBatchVariantsName(
  detail: Pick<OrderBatchDetail, 'party_name'>,
  fallback = ''
): string {
  return detail.party_name?.trim() || fallback;
}

export { sortBatchDetails } from '@/lib/orderSorting';

export function resolveSectionForAllocation(alloc: MaterialAllocation): ContextualSectionId {
  if (alloc.sort_order > 10) {
    return 'raw_material_custom';
  }

  const name = alloc.component_name || '';

  if (isBottlesFinishComponent(name)) {
    return 'bottles_finish';
  }

  if (isCardsPackagingComponent(name)) {
    return 'cards_packaging';
  }

  if (isBoxComponent(name)) {
    return 'box_keyline';
  }

  if (isCapAtomizerComponent(name)) {
    return 'cap_atomizer';
  }

  if (isStickerComponent(name)) {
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
      if (/(coating|colou?ring)/i.test(name) && !name.includes('printing')) {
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
    const boxAllocs = secAllocs.filter((a) => isBoxComponent(a.component_name));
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
    const stickerAllocs = secAllocs.filter((a) => isStickerComponent(a.component_name));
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
  const rawAllocs = allocations ?? [];
  const sortedAllocs = sortAllocations(rawAllocs.filter(isAllocationApplicable));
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
    let stepsNotApplicableCount = 0;
    for (const s of secSteps) {
      if (resolveStepNotApplicableComponent(s.step_key, rawAllocs)) {
        stepsNotApplicableCount += 1;
        continue;
      }
      if (s.status === 'yes') stepsYesCount += 1;
      else if (s.status === 'no') stepsNoCount += 1;
      else stepsPendingCount += 1;
    }

    const stepsTotalCount = stepsYesCount + stepsNoCount + stepsPendingCount;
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
      stepsNotApplicableCount,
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

    const stats = computeOrderFollowUpStats(order.follow_up_steps, order.material_allocations);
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
    const stats = computeOrderFollowUpStats(steps, order.material_allocations);

    if (readiness === 'confirmed' && !stats.isConfirmed) return false;
    if (readiness === 'unconfirmed' && stats.isConfirmed) return false;
    if (readiness === 'blocked' && !stats.isBlocked) return false;
    if (readiness === 'pending' && stats.pendingCount === 0) return false;
    if (readiness === 'ready' && !stats.isFullyReady) return false;

    if (stepKey) {
      if (resolveStepNotApplicableComponent(stepKey, order.material_allocations)) {
        return false;
      }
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
          isAllocationApplicable(a) &&
          (a.component_name.toLowerCase().includes(query) ||
            (a.description ?? '').toLowerCase().includes(query) ||
            matchesPrintingDetailsQuery(a.printing_details, query))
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

export type CanonicalStageMeta = {
  step_key: string;
  label: string;
  shortLabel: string;
  group_name: string;
  sort_order: number;
  party_type: OrderFollowUpStep['party_type'];
};

export const CANONICAL_FOLLOW_UP_STAGES: readonly CanonicalStageMeta[] = [
  {
    step_key: 'order_confirmed',
    label: 'Order Confirmed',
    shortLabel: 'Confirm',
    group_name: 'Order Confirmation',
    sort_order: 1,
    party_type: 'client',
  },
  {
    step_key: 'box_keyline_received',
    label: 'Box Keyline Received',
    shortLabel: 'Box Keyline',
    group_name: 'Box & Keyline',
    sort_order: 2,
    party_type: 'vendor',
  },
  {
    step_key: 'box_keyline_sent_to_party',
    label: 'Send Box Keyline to Party',
    shortLabel: 'Keyline Sent',
    group_name: 'Box & Keyline',
    sort_order: 3,
    party_type: 'client',
  },
  {
    step_key: 'box_design_received',
    label: 'Box Design Received',
    shortLabel: 'Box Design',
    group_name: 'Box & Keyline',
    sort_order: 4,
    party_type: 'client',
  },
  {
    step_key: 'bottle_colour_approval',
    label: 'Bottle Colour Approval',
    shortLabel: 'Bottle Colour',
    group_name: 'Bottles & Bottle Finish',
    sort_order: 5,
    party_type: 'client',
  },
  {
    step_key: 'bottle_design_status',
    label: 'Bottle Design Status',
    shortLabel: 'Bottle Design',
    group_name: 'Bottles & Bottle Finish',
    sort_order: 6,
    party_type: 'client',
  },
  {
    step_key: 'bottle_printing_positive',
    label: 'Bottle Printing (+Positive)',
    shortLabel: 'Printing (+Pos)',
    group_name: 'Bottles & Bottle Finish',
    sort_order: 7,
    party_type: 'internal',
  },
  {
    step_key: 'sticker_dimension_to_party',
    label: 'Sticker Dimension to Party',
    shortLabel: 'Sticker Dim',
    group_name: 'Sticker & Labels',
    sort_order: 8,
    party_type: 'client',
  },
  {
    step_key: 'sticker_design_received',
    label: 'Sticker Design Received',
    shortLabel: 'Sticker Design',
    group_name: 'Sticker & Labels',
    sort_order: 9,
    party_type: 'client',
  },
] as const;

const SHORT_STEP_LABEL_MAP = new Map(
  CANONICAL_FOLLOW_UP_STAGES.map((s) => [s.step_key, s.shortLabel])
);

export function getShortStepLabel(stepKey: string, fullLabel: string): string {
  return SHORT_STEP_LABEL_MAP.get(stepKey) ?? fullLabel;
}

export type StepBottleneckCount = {
  stepKey: string;
  label: string;
  shortLabel: string;
  sortOrder: number;
  groupName: string;
  partyType: OrderFollowUpStep['party_type'];
  pendingOrBlockedCount: number;
  blockedCount: number;
  doneCount: number;
  totalWithStepCount: number;
};

/**
 * Resolves ordered stage definitions from normalizedStages, falling back to
 * canonical step metadata present on orders when stages haven't loaded yet.
 */
export function resolveOrderedStageMeta(
  orders: UnifiedProductionOrder[],
  normalizedStages: FollowUpStage[]
): CanonicalStageMeta[] {
  const stageMap = new Map<string, CanonicalStageMeta>();

  const normalizedInput = normalizeFollowUpItems(normalizedStages).sort((a, b) => {
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.step_key.localeCompare(b.step_key);
  });

  for (const st of normalizedInput) {
    if (!stageMap.has(st.step_key)) {
      stageMap.set(st.step_key, {
        step_key: st.step_key,
        label: st.label,
        shortLabel: getShortStepLabel(st.step_key, st.label),
        group_name: st.group_name,
        sort_order: st.sort_order,
        party_type: st.party_type,
      });
    }
  }

  if (stageMap.size > 0) {
    return Array.from(stageMap.values());
  }

  for (const order of orders) {
    for (const step of sortFollowUpSteps(order.follow_up_steps ?? [])) {
      if (!stageMap.has(step.step_key)) {
        stageMap.set(step.step_key, {
          step_key: step.step_key,
          label: step.label,
          shortLabel: getShortStepLabel(step.step_key, step.label),
          group_name: step.group_name,
          sort_order: step.sort_order,
          party_type: step.party_type,
        });
      }
    }
  }

  return Array.from(stageMap.values()).sort((a, b) => {
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.step_key.localeCompare(b.step_key);
  });
}

/**
 * Single-axis faceted step bottleneck counts evaluated with stepKey excluded.
 */
export function computeStepBottleneckCounts(
  orders: UnifiedProductionOrder[],
  normalizedStages: FollowUpStage[],
  baseFilters: Omit<UnifiedOrderFilters, 'stepKey'>
): StepBottleneckCount[] {
  const stagesMeta = resolveOrderedStageMeta(orders, normalizedStages);
  if (stagesMeta.length === 0) return [];

  const matchingOrders = filterUnifiedOrders(orders, {
    ...baseFilters,
    stepKey: 'all',
  });

  const counters = new Map<
    string,
    { pendingOrBlockedCount: number; blockedCount: number; doneCount: number; totalWithStepCount: number }
  >();
  for (const st of stagesMeta) {
    counters.set(st.step_key, {
      pendingOrBlockedCount: 0,
      blockedCount: 0,
      doneCount: 0,
      totalWithStepCount: 0,
    });
  }

  for (const order of matchingOrders) {
    const seenKeys = new Set<string>();
    for (const step of sortFollowUpSteps(order.follow_up_steps ?? [])) {
      if (seenKeys.has(step.step_key)) continue;
      seenKeys.add(step.step_key);
      if (resolveStepNotApplicableComponent(step.step_key, order.material_allocations)) {
        continue;
      }
      const bucket = counters.get(step.step_key);
      if (!bucket) continue;
      bucket.totalWithStepCount += 1;
      if (step.status === 'no') {
        bucket.blockedCount += 1;
        bucket.pendingOrBlockedCount += 1;
      } else if (step.status === 'pending') {
        bucket.pendingOrBlockedCount += 1;
      } else if (step.status === 'yes') {
        bucket.doneCount += 1;
      }
    }
  }

  return stagesMeta.map((st) => {
    const bucket = counters.get(st.step_key)!;
    return {
      stepKey: st.step_key,
      label: st.label,
      shortLabel: st.shortLabel,
      sortOrder: st.sort_order,
      groupName: st.group_name,
      partyType: st.party_type,
      ...bucket,
    };
  });
}

export type ReadinessQuickCounts = Record<FollowUpReadinessFilter, number>;

/**
 * Single-axis faceted readiness counts evaluated with readiness excluded.
 */
export function computeReadinessQuickCounts(
  orders: UnifiedProductionOrder[],
  baseFilters: Omit<UnifiedOrderFilters, 'readiness'>
): ReadinessQuickCounts {
  const matchingOrders = filterUnifiedOrders(orders, {
    ...baseFilters,
    readiness: 'all',
  });

  const counts: ReadinessQuickCounts = {
    all: matchingOrders.length,
    confirmed: 0,
    unconfirmed: 0,
    blocked: 0,
    pending: 0,
    ready: 0,
  };

  for (const order of matchingOrders) {
    const steps = sortFollowUpSteps(order.follow_up_steps ?? []);
    const stats = computeOrderFollowUpStats(steps, order.material_allocations);
    if (stats.isConfirmed) counts.confirmed += 1;
    else counts.unconfirmed += 1;
    if (stats.isBlocked) counts.blocked += 1;
    if (stats.pendingCount > 0) counts.pending += 1;
    if (stats.isFullyReady) counts.ready += 1;
  }

  return counts;
}

/**
 * Single-axis faceted count of active orders with at least one pending BOM item.
 */
export function computePendingBomOrderCount(
  orders: UnifiedProductionOrder[],
  baseFilters: Omit<UnifiedOrderFilters, 'bomFilter'>
): number {
  const matchingOrders = filterUnifiedOrders(orders, {
    ...baseFilters,
    bomFilter: 'all',
  });

  let count = 0;
  for (const order of matchingOrders) {
    const isActive = order.status === 'planning' || order.status === 'in_progress';
    if (!isActive) continue;
    if ((order.material_allocations ?? []).some((a) => a.status === 'pending')) {
      count += 1;
    }
  }
  return count;
}

export type ClientOrderCounts = {
  totalCount: number;
  countsByClientId: Map<string, number>;
};

/**
 * Single-axis faceted order counts per client evaluated with clientId excluded.
 */
export function computeClientOrderCounts(
  orders: UnifiedProductionOrder[],
  baseFilters: Omit<UnifiedOrderFilters, 'clientId'>
): ClientOrderCounts {
  const matchingOrders = filterUnifiedOrders(orders, {
    ...baseFilters,
    clientId: 'all',
  });

  const countsByClientId = new Map<string, number>();
  for (const order of matchingOrders) {
    if (order.client_id) {
      countsByClientId.set(order.client_id, (countsByClientId.get(order.client_id) ?? 0) + 1);
    }
  }

  return {
    totalCount: matchingOrders.length,
    countsByClientId,
  };
}

export type OrdersViewFacets = {
  filteredOrders: UnifiedProductionOrder[];
  stepBottleneckCounts: StepBottleneckCount[];
  readinessQuickCounts: ReadinessQuickCounts;
  pendingBomOrderCount: number;
  clientOrderCounts: ClientOrderCounts;
};

/**
 * Single-pass filter + faceted counter replacing 5 redundant filterUnifiedOrders passes.
 * For each order that passes the shared activeOnly/statusFilter gates, each axis predicate
 * is evaluated once; an order contributes to a facet iff every OTHER axis passes.
 */
export function computeOrdersViewFacets(
  orders: UnifiedProductionOrder[],
  normalizedStages: FollowUpStage[],
  filters: UnifiedOrderFilters
): OrdersViewFacets {
  const query = (filters.searchQuery ?? '').trim().toLowerCase();
  const statusFilter = filters.statusFilter ?? 'all';
  const clientId = filters.clientId && filters.clientId !== 'all' ? filters.clientId : '';
  const readiness = filters.readiness ?? 'all';
  const stepKey = filters.stepKey && filters.stepKey !== 'all' ? filters.stepKey : '';
  const bomFilter = filters.bomFilter ?? 'all';

  const stagesMeta = resolveOrderedStageMeta(orders, normalizedStages);
  const stepBuckets = new Map<
    string,
    { pendingOrBlockedCount: number; blockedCount: number; doneCount: number; totalWithStepCount: number }
  >();
  for (const st of stagesMeta) {
    stepBuckets.set(st.step_key, {
      pendingOrBlockedCount: 0,
      blockedCount: 0,
      doneCount: 0,
      totalWithStepCount: 0,
    });
  }

  const filteredOrders: UnifiedProductionOrder[] = [];
  const readinessQuickCounts: ReadinessQuickCounts = {
    all: 0,
    confirmed: 0,
    unconfirmed: 0,
    blocked: 0,
    pending: 0,
    ready: 0,
  };
  let pendingBomOrderCount = 0;
  let clientTotalCount = 0;
  const countsByClientId = new Map<string, number>();

  for (const order of orders) {
    const isActive = order.status === 'planning' || order.status === 'in_progress';
    if (filters.activeOnly && !isActive) continue;
    if (statusFilter !== 'all' && order.status !== statusFilter) continue;

    const allocs = order.material_allocations ?? [];
    const hasPendingBom = isActive && allocs.some((a) => a.status === 'pending');

    const steps = sortFollowUpSteps(order.follow_up_steps ?? []);
    const stats = computeOrderFollowUpStats(steps, allocs);

    const passClient = !clientId || order.client_id === clientId;
    const passBom = bomFilter !== 'pending_bom' || hasPendingBom;
    const passReadiness =
      readiness === 'all' ||
      (readiness === 'confirmed'
        ? stats.isConfirmed
        : readiness === 'unconfirmed'
        ? !stats.isConfirmed
        : readiness === 'blocked'
        ? stats.isBlocked
        : readiness === 'pending'
        ? stats.pendingCount > 0
        : stats.isFullyReady);

    let passStep = true;
    if (stepKey) {
      if (resolveStepNotApplicableComponent(stepKey, allocs)) {
        passStep = false;
      } else {
        const targetStep = steps.find((s) => s.step_key === stepKey);
        passStep = Boolean(
          targetStep && (targetStep.status === 'pending' || targetStep.status === 'no')
        );
      }
    }

    let failCount =
      (passClient ? 0 : 1) +
      (passBom ? 0 : 1) +
      (passReadiness ? 0 : 1) +
      (passStep ? 0 : 1);

    // Only run expensive substring scan when at most one other axis can fail (query is never excluded by facets)
    let passQuery = true;
    if (query && failCount <= 1) {
      passQuery =
        order.order_no.toLowerCase().includes(query) ||
        order.product_name.toLowerCase().includes(query) ||
        (order.client?.name ?? '').toLowerCase().includes(query) ||
        (order.client?.company_name ?? '').toLowerCase().includes(query) ||
        (order.notes ?? '').toLowerCase().includes(query) ||
        allocs.some(
          (a) =>
            isAllocationApplicable(a) &&
            (a.component_name.toLowerCase().includes(query) ||
              (a.description ?? '').toLowerCase().includes(query) ||
              matchesPrintingDetailsQuery(a.printing_details, query))
        ) ||
        steps.some((s) => (s.custom_message ?? '').toLowerCase().includes(query)) ||
        (order.batch_details ?? []).some(
          (bd) =>
            bd.fragrance_name.toLowerCase().includes(query) ||
            (bd.party_name ?? '').toLowerCase().includes(query) ||
            (bd.variants ?? []).some((v) => v.variant.toLowerCase().includes(query))
        );
      if (!passQuery) failCount += 1;
    }

    if (!passQuery || failCount > 1) continue;

    if (failCount === 0) {
      filteredOrders.push(order);
    }

    if (stagesMeta.length > 0 && (failCount === 0 || !passStep)) {
      const seenKeys = new Set<string>();
      for (const step of steps) {
        if (seenKeys.has(step.step_key)) continue;
        seenKeys.add(step.step_key);
        if (resolveStepNotApplicableComponent(step.step_key, allocs)) continue;
        const bucket = stepBuckets.get(step.step_key);
        if (!bucket) continue;
        bucket.totalWithStepCount += 1;
        if (step.status === 'no') {
          bucket.blockedCount += 1;
          bucket.pendingOrBlockedCount += 1;
        } else if (step.status === 'pending') {
          bucket.pendingOrBlockedCount += 1;
        } else if (step.status === 'yes') {
          bucket.doneCount += 1;
        }
      }
    }

    if (failCount === 0 || !passReadiness) {
      readinessQuickCounts.all += 1;
      if (stats.isConfirmed) readinessQuickCounts.confirmed += 1;
      else readinessQuickCounts.unconfirmed += 1;
      if (stats.isBlocked) readinessQuickCounts.blocked += 1;
      if (stats.pendingCount > 0) readinessQuickCounts.pending += 1;
      if (stats.isFullyReady) readinessQuickCounts.ready += 1;
    }

    if ((failCount === 0 || !passBom) && hasPendingBom) {
      pendingBomOrderCount += 1;
    }

    if (failCount === 0 || !passClient) {
      clientTotalCount += 1;
      if (order.client_id) {
        countsByClientId.set(order.client_id, (countsByClientId.get(order.client_id) ?? 0) + 1);
      }
    }
  }

  const stepBottleneckCounts: StepBottleneckCount[] =
    stagesMeta.length === 0
      ? []
      : stagesMeta.map((st) => ({
          stepKey: st.step_key,
          label: st.label,
          shortLabel: st.shortLabel,
          sortOrder: st.sort_order,
          groupName: st.group_name,
          partyType: st.party_type,
          ...stepBuckets.get(st.step_key)!,
        }));

  return {
    filteredOrders,
    stepBottleneckCounts,
    readinessQuickCounts,
    pendingBomOrderCount,
    clientOrderCounts: {
      totalCount: clientTotalCount,
      countsByClientId,
    },
  };
}

export type RetainedOrderTargets = {
  stepIds?: ReadonlySet<string>;
  allocIds?: ReadonlySet<string>;
};

export type MatchedOrderContext = {
  matchedSteps: OrderFollowUpStep[];
  matchedAllocations: MaterialAllocation[];
  matchedNoteSnippet: string | null;
  matchedBatchDetails: OrderBatchDetail[];
  matchedSectionIds: ContextualSectionId[];
  suggestedSectionId: ContextualSectionId | null;
  hasOrderGateMatch: boolean;
  hasMatch: boolean;
};

function extractNoteSnippet(notes: string, normalizedQuery: string): string {
  const trimmed = notes.trim();
  if (trimmed.length <= 140) return trimmed;
  const idx = trimmed.toLowerCase().indexOf(normalizedQuery);
  if (idx < 0) return `${trimmed.slice(0, 137)}...`;
  const start = Math.max(0, idx - 40);
  const end = Math.min(trimmed.length, idx + normalizedQuery.length + 80);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < trimmed.length ? '...' : '';
  return `${prefix}${trimmed.slice(start, end).trim()}${suffix}`;
}

/**
 * Extracts only the card-hidden items (steps, BOM rows, notes, batch details)
 * that caused an order to match the current filters or remain retained after inline edits.
 */
export function extractMatchedOrderContext(
  order: UnifiedProductionOrder,
  filters: Pick<UnifiedOrderFilters, 'stepKey' | 'readiness' | 'bomFilter' | 'searchQuery'>,
  retainedTargets?: RetainedOrderTargets
): MatchedOrderContext {
  const query = (filters.searchQuery ?? '').trim().toLowerCase();
  const readiness = filters.readiness ?? 'all';
  const stepKey = filters.stepKey && filters.stepKey !== 'all' ? filters.stepKey : '';
  const bomFilter = filters.bomFilter ?? 'all';

  const rawAllocs = order.material_allocations ?? [];
  const steps = sortFollowUpSteps(order.follow_up_steps ?? []);
  const allocs = sortAllocations(rawAllocs.filter(isAllocationApplicable));
  const batchDetails = sortBatchDetails(order.batch_details);

  const matchedStepIds = new Set<string>();

  if (stepKey && !resolveStepNotApplicableComponent(stepKey, rawAllocs)) {
    const exactStep = steps.find((s) => s.step_key === stepKey);
    if (exactStep) matchedStepIds.add(exactStep.id);
  }

  if (readiness === 'blocked') {
    for (const s of steps) {
      if (s.status === 'no' && !resolveStepNotApplicableComponent(s.step_key, rawAllocs)) {
        matchedStepIds.add(s.id);
      }
    }
  } else if (readiness === 'pending') {
    for (const s of steps) {
      if (s.status === 'pending' && !resolveStepNotApplicableComponent(s.step_key, rawAllocs)) {
        matchedStepIds.add(s.id);
      }
    }
  } else if (readiness === 'unconfirmed' || readiness === 'confirmed') {
    const gateStep = steps.find((s) => s.step_key === 'order_confirmed');
    if (gateStep) matchedStepIds.add(gateStep.id);
  }

  if (query) {
    for (const s of steps) {
      if ((s.custom_message ?? '').toLowerCase().includes(query)) {
        matchedStepIds.add(s.id);
      }
    }
  }

  if (retainedTargets?.stepIds) {
    for (const s of steps) {
      if (retainedTargets.stepIds.has(s.id)) {
        matchedStepIds.add(s.id);
      }
    }
  }

  const matchedSteps = steps.filter((s) => matchedStepIds.has(s.id));

  const matchedAllocIds = new Set<string>();
  const isActive = order.status === 'planning' || order.status === 'in_progress';

  if (bomFilter === 'pending_bom' && isActive) {
    for (const a of allocs) {
      if (a.status === 'pending') matchedAllocIds.add(a.id);
    }
  }

  if (query) {
    for (const a of allocs) {
      if (
        a.component_name.toLowerCase().includes(query) ||
        (a.description ?? '').toLowerCase().includes(query) ||
        matchesPrintingDetailsQuery(a.printing_details, query)
      ) {
        matchedAllocIds.add(a.id);
      }
    }
  }

  if (retainedTargets?.allocIds) {
    for (const a of allocs) {
      if (retainedTargets.allocIds.has(a.id)) {
        matchedAllocIds.add(a.id);
      }
    }
  }

  const matchedAllocations = allocs.filter((a) => matchedAllocIds.has(a.id));

  const matchedNoteSnippet =
    query && (order.notes ?? '').toLowerCase().includes(query)
      ? extractNoteSnippet(order.notes!, query)
      : null;

  const matchedBatchDetails = query
    ? batchDetails.filter(
        (bd) =>
          bd.fragrance_name.toLowerCase().includes(query) ||
          (bd.party_name ?? '').toLowerCase().includes(query) ||
          (bd.variants ?? []).some((v) => v.variant.toLowerCase().includes(query))
      )
    : [];

  const sectionSet = new Set<ContextualSectionId>();
  let hasOrderGateMatch = false;

  for (const s of matchedSteps) {
    const sec = resolveSectionForStep(s);
    if (sec === 'order_gate') {
      hasOrderGateMatch = true;
    } else {
      sectionSet.add(sec);
    }
  }

  for (const a of matchedAllocations) {
    sectionSet.add(resolveSectionForAllocation(a));
  }

  if (matchedBatchDetails.length > 0) {
    sectionSet.add('raw_material_custom');
  }

  const matchedSectionIds = CONTEXTUAL_SECTIONS.map((sec) => sec.id).filter((id) =>
    sectionSet.has(id)
  );

  const suggestedSectionId =
    matchedSectionIds.length === 1 && !hasOrderGateMatch && !matchedNoteSnippet
      ? matchedSectionIds[0]
      : null;

  const hasMatch =
    matchedSteps.length > 0 ||
    matchedAllocations.length > 0 ||
    Boolean(matchedNoteSnippet) ||
    matchedBatchDetails.length > 0;

  return {
    matchedSteps,
    matchedAllocations,
    matchedNoteSnippet,
    matchedBatchDetails,
    matchedSectionIds,
    suggestedSectionId,
    hasOrderGateMatch,
    hasMatch,
  };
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
    const allocs = sortAllocations((order.material_allocations ?? []).filter(isAllocationApplicable));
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
        sanitizeCsvCell(formatBatchVariantsName(bd)),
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
      const isStepNotApplicable = Boolean(
        resolveStepNotApplicableComponent(step.step_key, order.material_allocations)
      );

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
        sanitizeCsvCell(isStepNotApplicable ? 'not_applicable' : step.status),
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
