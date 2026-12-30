import type {
  FollowUpStatus,
  OrderFollowUpStep,
  ProductionOrderWithFollowUp,
} from '@/lib/types/database';
import {
  resolveStepNotApplicableComponent,
  type StepApplicableAllocation,
} from '../orders/orderBomUtils';

export const CANONICAL_FOLLOW_UP_PHASES = [
  'Order Confirmation',
  'Box & Keyline',
  'Bottles & Bottle Finish',
  'Sticker & Labels',
] as const;

export type FollowUpPhaseGroup = {
  phase: string;
  phaseNumber: number;
  steps: OrderFollowUpStep[];
};

export type OrderFollowUpStats = {
  yesCount: number;
  noCount: number;
  pendingCount: number;
  notApplicableCount: number;
  totalSteps: number;
  completionPct: number;
  orderConfirmedStatus: FollowUpStatus;
  isConfirmed: boolean;
  isBlocked: boolean;
  isFullyReady: boolean;
};

export type GlobalFollowUpKpis = {
  activeOrders: number;
  confirmedOrders: number;
  blockedOrders: number;
  readyOrders: number;
};

export type FollowUpReadinessFilter =
  | 'all'
  | 'confirmed'
  | 'unconfirmed'
  | 'blocked'
  | 'pending'
  | 'ready';

export type FollowUpOrderFilters = {
  searchQuery?: string;
  clientId?: string;
  readiness?: FollowUpReadinessFilter;
  stepKey?: string;
};

export const REMOVED_FOLLOW_UP_STEP_KEYS: ReadonlySet<string> = new Set([
  'box_order_status',
  'bottle_order_status',
  'bottle_colour_order_status',
  'bottle_printing_status',
  'cap_status',
  'card_design_status',
  'card_order_status',
  'sticker_order_status',
]);

const LEGACY_FOLLOW_UP_SORT_ORDER_REMAP: Readonly<
  Record<string, { from: readonly number[]; to: number }>
> = {
  bottle_colour_approval: { from: [7], to: 5 },
  bottle_design_status: { from: [7, 9], to: 6 },
  bottle_printing_positive: { from: [8, 10], to: 7 },
};

export function isActiveCanonicalStepKey(stepKey: string): boolean {
  return !REMOVED_FOLLOW_UP_STEP_KEYS.has(stepKey);
}

/**
 * Excludes deprecated step keys (box/bottle/colour/printing/cap/card/sticker status) and
 * normalizes legacy pre-migration sort_order values (15-step and 13-step -> 9-step) idempotently.
 */
export function normalizeFollowUpItems<T extends { step_key: string; sort_order: number }>(
  items?: T[] | null
): T[] {
  if (!items || items.length === 0) return [];
  const result: T[] = [];
  for (const item of items) {
    if (!isActiveCanonicalStepKey(item.step_key)) continue;
    const remap = LEGACY_FOLLOW_UP_SORT_ORDER_REMAP[item.step_key];
    if (remap && remap.from.includes(item.sort_order)) {
      result.push({ ...item, sort_order: remap.to });
    } else {
      result.push(item);
    }
  }
  return result;
}

export function sortFollowUpSteps(steps?: OrderFollowUpStep[] | null): OrderFollowUpStep[] {
  const normalized = normalizeFollowUpItems(steps);
  if (normalized.length === 0) return [];
  return normalized.sort((a, b) => {
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.step_key.localeCompare(b.step_key);
  });
}

export function groupStepsByPhase(steps?: OrderFollowUpStep[] | null): FollowUpPhaseGroup[] {
  const sorted = sortFollowUpSteps(steps);
  if (sorted.length === 0) return [];

  const buckets = new Map<string, OrderFollowUpStep[]>();
  for (const canonical of CANONICAL_FOLLOW_UP_PHASES) {
    buckets.set(canonical, []);
  }

  for (const step of sorted) {
    const groupName = step.group_name?.trim() || 'General';
    const existing = buckets.get(groupName);
    if (existing) {
      existing.push(step);
    } else {
      buckets.set(groupName, [step]);
    }
  }

  const result: FollowUpPhaseGroup[] = [];
  let extraCounter = CANONICAL_FOLLOW_UP_PHASES.length;

  for (const [phase, phaseSteps] of buckets.entries()) {
    if (phaseSteps.length === 0) continue;
    const canonicalIdx = CANONICAL_FOLLOW_UP_PHASES.indexOf(
      phase as (typeof CANONICAL_FOLLOW_UP_PHASES)[number]
    );
    const phaseNumber = canonicalIdx >= 0 ? canonicalIdx + 1 : ++extraCounter;
    result.push({
      phase,
      phaseNumber,
      steps: phaseSteps,
    });
  }

  return result;
}

export function computeOrderFollowUpStats(
  steps?: OrderFollowUpStep[] | null,
  allocations?: ReadonlyArray<StepApplicableAllocation> | null
): OrderFollowUpStats {
  const list = (steps ?? []).filter((s) => isActiveCanonicalStepKey(s.step_key));

  let totalSteps = 0;
  let yesCount = 0;
  let noCount = 0;
  let pendingCount = 0;
  let notApplicableCount = 0;
  let orderConfirmedStatus: FollowUpStatus = 'pending';

  for (const step of list) {
    if (resolveStepNotApplicableComponent(step.step_key, allocations)) {
      notApplicableCount += 1;
      continue;
    }

    totalSteps += 1;
    if (step.status === 'yes') yesCount += 1;
    else if (step.status === 'no') noCount += 1;
    else pendingCount += 1;

    if (step.step_key === 'order_confirmed') {
      orderConfirmedStatus = step.status;
    }
  }

  const completionPct = totalSteps > 0 ? Math.round((yesCount / totalSteps) * 100) : 0;

  return {
    yesCount,
    noCount,
    pendingCount,
    notApplicableCount,
    totalSteps,
    completionPct,
    orderConfirmedStatus,
    isConfirmed: orderConfirmedStatus === 'yes',
    isBlocked: noCount > 0,
    isFullyReady: totalSteps > 0 && yesCount === totalSteps,
  };
}

export function computeGlobalFollowUpKpis(
  orders: ProductionOrderWithFollowUp[]
): GlobalFollowUpKpis {
  let activeOrders = 0;
  let confirmedOrders = 0;
  let blockedOrders = 0;
  let readyOrders = 0;

  for (const order of orders) {
    if (order.status !== 'planning' && order.status !== 'in_progress') {
      continue;
    }
    activeOrders += 1;
    const stats = computeOrderFollowUpStats(order.follow_up_steps);
    if (stats.isConfirmed) confirmedOrders += 1;
    if (stats.isBlocked) blockedOrders += 1;
    if (stats.isFullyReady) readyOrders += 1;
  }

  return {
    activeOrders,
    confirmedOrders,
    blockedOrders,
    readyOrders,
  };
}

export function filterFollowUpOrders(
  orders: ProductionOrderWithFollowUp[],
  filters: FollowUpOrderFilters
): ProductionOrderWithFollowUp[] {
  const query = (filters.searchQuery ?? '').trim().toLowerCase();
  const clientId = filters.clientId && filters.clientId !== 'all' ? filters.clientId : '';
  const readiness = filters.readiness ?? 'all';
  const stepKey = filters.stepKey && filters.stepKey !== 'all' ? filters.stepKey : '';

  return orders.filter((order) => {
    if (clientId && order.client_id !== clientId) {
      return false;
    }

    const steps = sortFollowUpSteps(order.follow_up_steps);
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
      const matchStepNote = steps.some((s) =>
        (s.custom_message ?? '').toLowerCase().includes(query)
      );

      if (!matchOrderNo && !matchProduct && !matchClientName && !matchCompanyName && !matchStepNote) {
        return false;
      }
    }

    return true;
  });
}

export function buildWhatsAppFollowUpMessage(
  order: ProductionOrderWithFollowUp & {
    material_allocations?: ReadonlyArray<StepApplicableAllocation> | null;
  }
): string {
  const steps = sortFollowUpSteps(order.follow_up_steps);
  const allocations = order.material_allocations;
  const stats = computeOrderFollowUpStats(steps, allocations);
  const clientName = order.client?.name?.trim() || 'Partner';
  const companySuffix = order.client?.company_name?.trim()
    ? ` (${order.client.company_name.trim()})`
    : '';
  const qtyText = Number.isFinite(order.total_qty) ? order.total_qty.toLocaleString() : '0';

  const lines: string[] = [
    `*Follow-Up Update: ${order.order_no}*`,
    `Party: ${clientName}${companySuffix}`,
    `Product: ${order.product_name} (Qty: ${qtyText})`,
    `Progress: ${stats.yesCount}/${stats.totalSteps} steps completed`,
  ];

  const applicableSteps = steps.filter(
    (s) => !resolveStepNotApplicableComponent(s.step_key, allocations)
  );
  const blockedSteps = applicableSteps.filter((s) => s.status === 'no');
  const pendingSteps = applicableSteps.filter((s) => s.status === 'pending');

  if (blockedSteps.length > 0) {
    lines.push('');
    lines.push('*Blocked / Action Needed (No):*');
    for (const step of blockedSteps) {
      const note = step.custom_message?.trim() ? ` — ${step.custom_message.trim()}` : '';
      lines.push(`• ${step.sort_order}. ${step.label}${note}`);
    }
  }

  if (pendingSteps.length > 0) {
    lines.push('');
    lines.push('*Pending Confirmation / Updates:*');
    for (const step of pendingSteps) {
      const note = step.custom_message?.trim() ? ` — ${step.custom_message.trim()}` : '';
      lines.push(`• ${step.sort_order}. ${step.label}${note}`);
    }
  }

  if (blockedSteps.length === 0 && pendingSteps.length === 0 && stats.totalSteps > 0) {
    lines.push('');
    lines.push(`All ${stats.totalSteps} follow-up milestones are marked Yes and ready.`);
  }

  return lines.join('\n');
}

export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/^[\s\t\r]*[=+\-@]|^[\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

export function buildFollowUpCsvRows(orders: ProductionOrderWithFollowUp[]): {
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
    'Qty',
    'Order Date',
    'Due Date',
    'Step #',
    'Phase',
    'Step Label',
    'Counterparty',
    'Status',
    'Custom Message',
    'Updated By',
    'Updated At',
  ];

  const rows: string[][] = [];

  for (const order of orders) {
    const variantsText = Array.isArray(order.variants)
      ? order.variants.map((v) => String(v)).join('; ')
      : '';
    const steps = sortFollowUpSteps(order.follow_up_steps);

    if (steps.length === 0) {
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

    for (const step of steps) {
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
        sanitizeCsvCell(step.sort_order),
        sanitizeCsvCell(step.group_name),
        sanitizeCsvCell(step.label),
        sanitizeCsvCell(step.party_type),
        sanitizeCsvCell(step.status),
        sanitizeCsvCell(step.custom_message ?? ''),
        sanitizeCsvCell(step.updated_by ?? ''),
        sanitizeCsvCell(step.updated_by || step.updated_by_user_id ? step.updated_at : ''),
      ]);
    }
  }

  return { headers, rows };
}
