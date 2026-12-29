import { describe, expect, it } from 'vitest';
import type {
  FollowUpStage,
  MaterialAllocation,
  OrderFollowUpStep,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import {
  CANONICAL_FOLLOW_UP_STAGES,
  computeClientOrderCounts,
  computeOrdersViewFacets,
  computePendingBomOrderCount,
  computeReadinessQuickCounts,
  computeStepBottleneckCounts,
  filterUnifiedOrders,
  type UnifiedOrderFilters,
} from '../orderContextualSections';

function makeStages(): FollowUpStage[] {
  return CANONICAL_FOLLOW_UP_STAGES.map((st, idx) => ({
    id: `stage-${idx + 1}`,
    step_key: st.step_key,
    label: st.label,
    group_name: st.group_name,
    party_type: st.party_type,
    sort_order: st.sort_order,
    is_active: true,
    created_at: '2026-01-01T00:00:00Z',
  }));
}

function makeOrder(idx: number): UnifiedProductionOrder {
  const statuses: UnifiedProductionOrder['status'][] = [
    'planning',
    'in_progress',
    'completed',
    'cancelled',
  ];
  const stepStatuses: OrderFollowUpStep['status'][] = ['pending', 'no', 'yes'];
  const status = statuses[idx % statuses.length];
  const clientId = `cli-${(idx % 5) + 1}`;
  const isConfirmed = idx % 2 === 0;

  const steps: OrderFollowUpStep[] = CANONICAL_FOLLOW_UP_STAGES.slice(0, 5).map((st, sIdx) => ({
    id: `step-${idx}-${sIdx}`,
    order_id: `ord-${idx}`,
    step_key: st.step_key,
    label: st.label,
    group_name: st.group_name,
    party_type: st.party_type,
    sort_order: st.sort_order,
    status: sIdx === 0 ? (isConfirmed ? 'yes' : 'pending') : stepStatuses[(idx + sIdx) % 3],
    custom_message: idx % 7 === 0 ? `Special note ${idx}` : null,
    updated_by: null,
    updated_by_user_id: null,
    updated_at: '2026-12-01T00:00:00Z',
    created_at: '2026-12-01T00:00:00Z',
  }));

  const allocs: MaterialAllocation[] = [
    {
      id: `alloc-${idx}-1`,
      order_id: `ord-${idx}`,
      component_name: idx % 3 === 0 ? 'Gold Cap' : 'Amber Bottle',
      source: idx % 2 === 0 ? 'vendor' : 'stock',
      status: idx % 4 === 0 ? 'pending' : idx % 4 === 1 ? 'received' : 'not_applicable',
      qty: 100 + idx,
      sort_order: 1,
      description: idx % 5 === 0 ? 'Frosted finish' : null,
      stock_item_id: null,
      vendor_id: null,
      inward_batch_id: null,
      location: null,
      timeline: null,
      qty_received: null,
      received_at: null,
      printing_details: null,
      bom_category_id: null,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    } as unknown as MaterialAllocation,
  ];

  return {
    id: `ord-${idx}`,
    order_no: `ORD-${100 + idx}`,
    client_id: clientId,
    product_name: `Perfume ${idx % 9 === 0 ? 'Oud Royal' : `SKU-${idx}`}`,
    total_qty: 500 + idx,
    status,
    order_date: '2026-12-01',
    due_date: '2026-12-20',
    notes: idx % 11 === 0 ? 'Urgent rush batch' : null,
    variants: [],
    created_at: '2026-12-01T00:00:00Z',
    completed_at: null,
    client: {
      id: clientId,
      name: `Client ${clientId}`,
      company_name: `House ${clientId}`,
      phone: null,
      email: null,
      status: 'active',
      created_at: '2026-01-01T00:00:00Z',
    } as UnifiedProductionOrder['client'],
    material_allocations: allocs,
    follow_up_steps: steps,
    batch_details: [],
  };
}

describe('computeOrdersViewFacets', () => {
  const stages = makeStages();
  const orders = Array.from({ length: 120 }, (_, i) => makeOrder(i));

  const cases: UnifiedOrderFilters[] = [
    { searchQuery: '', statusFilter: 'all', activeOnly: true, clientId: 'all', readiness: 'all', stepKey: 'all', bomFilter: 'all' },
    { searchQuery: 'oud', statusFilter: 'all', activeOnly: true, clientId: 'cli-1', readiness: 'confirmed', stepKey: 'box_keyline_received', bomFilter: 'pending_bom' },
    { searchQuery: 'frosted', statusFilter: 'in_progress', activeOnly: false, clientId: 'all', readiness: 'blocked', stepKey: 'all', bomFilter: 'all' },
    { searchQuery: '', statusFilter: 'completed', activeOnly: false, clientId: 'cli-2', readiness: 'ready', stepKey: 'box_design_received', bomFilter: 'pending_bom' },
    { searchQuery: 'special note', statusFilter: 'all', activeOnly: false, clientId: 'all', readiness: 'unconfirmed', stepKey: 'order_confirmed', bomFilter: 'all' },
  ];

  it.each(cases)('matches all 5 legacy single-axis helpers for %j', (filters) => {
    const unified = computeOrdersViewFacets(orders, stages, filters);

    expect(unified.filteredOrders.map((o) => o.id)).toEqual(
      filterUnifiedOrders(orders, filters).map((o) => o.id)
    );
    expect(unified.stepBottleneckCounts).toEqual(
      computeStepBottleneckCounts(orders, stages, {
        searchQuery: filters.searchQuery,
        statusFilter: filters.statusFilter,
        activeOnly: filters.activeOnly,
        clientId: filters.clientId,
        readiness: filters.readiness,
        bomFilter: filters.bomFilter,
      })
    );
    expect(unified.readinessQuickCounts).toEqual(
      computeReadinessQuickCounts(orders, {
        searchQuery: filters.searchQuery,
        statusFilter: filters.statusFilter,
        activeOnly: filters.activeOnly,
        clientId: filters.clientId,
        stepKey: filters.stepKey,
        bomFilter: filters.bomFilter,
      })
    );
    expect(unified.pendingBomOrderCount).toBe(
      computePendingBomOrderCount(orders, {
        searchQuery: filters.searchQuery,
        statusFilter: filters.statusFilter,
        activeOnly: filters.activeOnly,
        clientId: filters.clientId,
        readiness: filters.readiness,
        stepKey: filters.stepKey,
      })
    );
    expect(unified.clientOrderCounts).toEqual(
      computeClientOrderCounts(orders, {
        searchQuery: filters.searchQuery,
        statusFilter: filters.statusFilter,
        activeOnly: filters.activeOnly,
        readiness: filters.readiness,
        stepKey: filters.stepKey,
        bomFilter: filters.bomFilter,
      })
    );
  });

  it('returns empty stepBottleneckCounts when no stages exist', () => {
    const res = computeOrdersViewFacets([], [], { activeOnly: true });
    expect(res.stepBottleneckCounts).toEqual([]);
    expect(res.filteredOrders).toEqual([]);
    expect(res.pendingBomOrderCount).toBe(0);
  });
});
