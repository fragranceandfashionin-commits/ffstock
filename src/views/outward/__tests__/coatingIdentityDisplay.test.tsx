// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { buildItemGroupIndex, searchAndScoreItemGroups } from '@/lib/search';
import type { BatchWithRelations, FinishingLotStatus, Stage } from '@/lib/types/database';
import {
  prioritizeStoredBatchesForColoringFIFO,
  requiresFinishingSyncRpc,
} from '../outwardFinishingHelpers';
import { PipelineVisualizer } from '../PipelineVisualizer';
import type { ItemGroup } from '../types';

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    role: 'admin',
    roleDefinition: { name: 'Plant General Manager' },
    canPerform: () => true,
    canTransitionStage: () => true,
  }),
}));

const STAGES: Stage[] = [
  { id: 's1', name: 'Raw Stock', sequence_no: 1, created_at: '2026-01-01T00:00:00Z' },
  { id: 's2', name: 'Coloring', sequence_no: 2, created_at: '2026-01-01T00:00:00Z' },
  { id: 's3', name: 'Printing', sequence_no: 3, created_at: '2026-01-01T00:00:00Z' },
];

function makeBatch(id: string, batchNo: string, orderId: string | null = 'ord-1'): BatchWithRelations {
  return {
    id,
    batch_no: batchNo,
    supplier_id: 'sup-1',
    item_id: 'item-1',
    received_on: '2026-12-01',
    qty_received: 1000,
    location: 'Raw Bay',
    image_url: null,
    order_id: orderId,
    created_at: '2026-12-01T00:00:00Z',
    supplier: { id: 'sup-1', name: 'Glass Co', contact: null, created_at: '2026-01-01T00:00:00Z' },
    item: {
      id: 'item-1',
      name: '100ml Clear Bottle',
      category: 'Bottle',
      unit: 'pcs',
      description: null,
      created_at: '2026-01-01T00:00:00Z',
    },
    order: orderId
      ? {
          id: orderId,
          order_no: 'ORD-042',
          product_name: 'Velvet Oud',
          client: { id: 'cli-1', name: 'Acme', company_name: 'Acme Corp' },
        }
      : null,
  };
}

function makeLot(batchId: string, overrides: Partial<FinishingLotStatus> = {}): FinishingLotStatus {
  return {
    order_id: 'ord-1',
    allocation_id: 'alloc-1',
    batch_id: batchId,
    stage_id: 's2',
    process_type: 'coating',
    qty_sent: 1000,
    qty_received_stored_gross: 600,
    qty_stored_forwarded: 0,
    qty_received_stored: 600,
    qty_received_forwarded: 0,
    qty_scrapped: 0,
    qty_at_vendor: 400,
    vendor_id: 'sup-coat',
    vendor_name: 'Apex Coatings',
    color: 'Matte Black',
    stored_locations: [
      { location: 'Room 2 - Rack B', color: 'Matte Black', vendor_name: 'Apex Coatings', qty: 600 },
    ],
    order_no: 'ORD-042',
    product_name: 'Velvet Oud',
    client_name: 'Acme',
    batch_no: 'BAT-014',
    item_name: '100ml Clear Bottle',
    last_event_on: '2026-12-10',
    last_event_at: '2026-12-10T10:00:00Z',
    ...overrides,
  };
}

describe('Outward coating identity, search & FIFO helpers', () => {
  it('indexes Order #, client name, coating vendor, and stored room location in search.ts', () => {
    const batch = makeBatch('b1', 'BAT-014');
    const grp: ItemGroup = {
      item_id: 'item-1',
      item: batch.item!,
      batches: [batch],
      supplierNames: ['Glass Co'],
      locations: ['Raw Bay'],
      totalIntake: 1000,
    };
    const lotsMap = new Map([['b1', [makeLot('b1')]]]);
    const index = [buildItemGroupIndex(grp, lotsMap)];

    expect(searchAndScoreItemGroups(index, 'ORD-042').size).toBe(1);
    expect(searchAndScoreItemGroups(index, 'Apex Coatings').size).toBe(1);
    expect(searchAndScoreItemGroups(index, 'Room 2').size).toBe(1);
    expect(searchAndScoreItemGroups(index, 'Acme').size).toBe(1);
  });

  it('requires finishing sync RPC only when order-linked batch enters or leaves Coloring', () => {
    expect(
      requiresFinishingSyncRpc({
        batch: { order_id: 'ord-1' },
        fromStage: { sequence_no: 1 },
        toStage: { sequence_no: 2 },
      })
    ).toBe(true);
    expect(
      requiresFinishingSyncRpc({
        batch: { order_id: 'ord-1' },
        fromStage: { sequence_no: 2 },
        toStage: { sequence_no: 3 },
      })
    ).toBe(true);
    expect(
      requiresFinishingSyncRpc({
        batch: { order_id: null },
        fromStage: { sequence_no: 1 },
        toStage: { sequence_no: 2 },
      })
    ).toBe(false);
    expect(
      requiresFinishingSyncRpc({
        batch: { order_id: 'ord-1' },
        fromStage: { sequence_no: 3 },
        toStage: { sequence_no: 4 },
      })
    ).toBe(false);
  });

  it('prioritizes Stored stock ahead of At Vendor stock on Stage 2 auto-FIFO splits', () => {
    const bVendor = makeBatch('b-vendor', 'BAT-OLD');
    const bStored = makeBatch('b-stored', 'BAT-NEW');
    const perBatchStock = new Map([
      ['b-vendor', [{ batch_id: 'b-vendor', stage_id: 's2', stage_name: 'Coloring', sequence_no: 2, qty: 400 }]],
      ['b-stored', [{ batch_id: 'b-stored', stage_id: 's2', stage_name: 'Coloring', sequence_no: 2, qty: 500 }]],
    ]);
    const lotsMap = new Map([
      ['b-vendor', [makeLot('b-vendor', { qty_at_vendor: 400, qty_received_stored: 0, stored_locations: [] })]],
      ['b-stored', [makeLot('b-stored', { qty_at_vendor: 0, qty_received_stored: 500 })]],
    ]);

    const splits = prioritizeStoredBatchesForColoringFIFO({
      qtyNeeded: 300,
      fromStageId: 's2',
      itemBatches: [bVendor, bStored],
      perBatchStock,
      finishingLotsByBatchId: lotsMap,
      fallbackSplits: [],
    });

    expect(splits).toEqual([
      { batch_id: 'b-stored', batch_no: 'BAT-NEW', location: 'Raw Bay', qty: 300 },
    ]);
  });

  it('renders At Vendor, Stored Room, and From Coating identity chips inside PipelineVisualizer', () => {
    render(
      <PipelineVisualizer
        processStages={STAGES}
        qtyAt={(id) => (id === 's2' ? 1000 : id === 's3' ? 380 : 0)}
        activeAction={null}
        onStartStageMove={vi.fn()}
        onStartDispatch={vi.fn()}
        onStartScrap={vi.fn()}
        unitLabel="pcs"
        finishingLots={[makeLot('b1')]}
        movements={[
          {
            id: 'm1',
            batch_id: 'b1',
            from_stage_id: 's2',
            to_stage_id: 's3',
            qty_moved: 380,
            moved_on: '2026-12-11',
            location: 'Printing Floor',
            image_url: null,
            remarks: null,
            done_by: 'Admin',
            color: 'Matte Black',
            movement_source: 'order_coating_receive_print',
            created_at: '2026-12-11T10:00:00Z',
            from_stage: STAGES[1],
            to_stage: STAGES[2],
            order: { id: 'ord-1', order_no: 'ORD-042', product_name: 'Velvet Oud' },
          },
        ]}
      />
    );

    expect(screen.getByText(/At Vendor: Apex Coatings \(400\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Stored · Room 2 - Rack B \(600\) ✓/i)).toBeInTheDocument();
    expect(screen.getByText(/ORD-042 · Velvet Oud · Matte Black · 380 pcs · From Coating ✓/i)).toBeInTheDocument();
  });
});
