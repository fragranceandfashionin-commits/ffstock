// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { BatchWithRelations, Stage, Supplier } from '@/lib/supabase';
import type { BatchStock } from '@/lib/types';
import { OutwardView } from '../../OutwardView';
import { QuickActionModal } from '../../dashboard/QuickActionModal';
import type { DashboardCalculations } from '../../dashboard/dashboardCalculations';

const {
  insertStageMovementMock,
  insertMultiVariantStageMovementsMock,
  toastMock,
  useOutwardDataMock,
} = vi.hoisted(() => ({
  insertStageMovementMock: vi.fn(),
  insertMultiVariantStageMovementsMock: vi.fn(),
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
  useOutwardDataMock: vi.fn(),
}));

vi.mock('@/components/Toast', () => ({
  useToast: () => toastMock,
}));

const stableProfile = {
  id: 'u-1',
  display_name: 'Color Operator',
  email: 'color@ffstock.local',
  role: 'coloring_operator',
  is_active: true,
};
const stableRoleDefinition = { name: 'Coloring Operator' };
const stableCanPerform = () => true;
const stableCanTransitionStage = () => true;

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    profile: stableProfile,
    role: 'coloring_operator',
    roleDefinition: stableRoleDefinition,
    operatorName: 'Color Operator',
    isAuthenticated: true,
    canPerform: stableCanPerform,
    canTransitionStage: stableCanTransitionStage,
  }),
}));

vi.mock('@/lib/queries', () => ({
  insertStageMovement: (...args: unknown[]) => insertStageMovementMock(...args),
  insertScrapMovement: vi.fn(),
  insertDispatch: vi.fn(),
  insertReversalMovement: vi.fn(),
  insertSplitStageMovementAndScrap: vi.fn(),
  insertMultiVariantStageMovements: (...args: unknown[]) => insertMultiVariantStageMovementsMock(...args),
  insertMultiVariantDispatches: vi.fn(),
  insertMultiBatchStageMovement: vi.fn(),
  insertMultiBatchDispatches: vi.fn(),
}));

vi.mock('../useOutwardData', () => ({
  useOutwardData: () => useOutwardDataMock(),
}));

const stages: Stage[] = [
  { id: 'stg-raw', name: 'Raw Stock', sequence_no: 1, created_at: '2026-01-01' },
  { id: 'stg-color', name: 'Coloring', sequence_no: 2, created_at: '2026-01-01' },
  { id: 'stg-print', name: 'Printing', sequence_no: 3, created_at: '2026-01-01' },
];

const suppliers: Supplier[] = [
  {
    id: 'sup-coat-1',
    name: 'Apex Coatings',
    contact: '9800000001',
    categories_supplied: ['Coating'],
    created_at: '2026-01-01',
  },
  {
    id: 'sup-glass-1',
    name: 'Glass Co',
    contact: '9800000002',
    categories_supplied: ['Bottles'],
    created_at: '2026-01-01',
  },
];

const batch: BatchWithRelations = {
  id: 'batch-1',
  batch_no: 'BAT-001',
  brand_name: 'Velvet',
  supplier_id: 'sup-glass-1',
  item_id: 'item-1',
  received_on: '2026-12-01',
  qty_received: 500,
  location: 'Bay A',
  image_url: null,
  color: 'Clear',
  created_at: '2026-12-01T00:00:00Z',
  supplier: suppliers[1],
  item: { id: 'item-1', name: '50ml Bottle', category: 'Bottle', unit: 'pcs', created_at: '2026-01-01' },
};

describe('Coloring Vendor UI Validation & Submission', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();

    const perBatchStock = new Map<string, BatchStock[]>([
      [
        'batch-1',
        [
          { batch_id: 'batch-1', stage_id: 'stg-raw', stage_name: 'Raw Stock', sequence_no: 1, qty: 500 },
          { batch_id: 'batch-1', stage_id: 'stg-color', stage_name: 'Coloring', sequence_no: 2, qty: 0 },
          { batch_id: 'batch-1', stage_id: 'stg-print', stage_name: 'Printing', sequence_no: 3, qty: 0 },
        ],
      ],
    ]);

    useOutwardDataMock.mockReturnValue({
      stages,
      batches: [batch],
      batchId: 'batch-1',
      setBatchId: vi.fn(),
      stock: perBatchStock.get('batch-1'),
      movements: [],
      dispatches: [],
      caps: [],
      atomizers: [],
      boxes: [],
      suppliers,
      finishingLots: [],
      finishingLotsByBatchId: new Map(),
      pendingCoatingAllocsByOrderId: new Map(),
      stockSummaryMap: new Map(),
      loading: false,
      error: null,
      selectedBatch: batch,
      processStages: stages,
      qtyAt: (id: string) => (id === 'stg-raw' ? 500 : 0),
      dispatchedTotal: 0,
      allocatedOutQty: 0,
      allocatedInQty: 0,
      netReceivedQty: 500,
      readyQty: 0,
      inFactory: 500,
      scrappedTotal: 0,
      unitLabel: 'pcs',
      refreshBatchData: vi.fn().mockResolvedValue(undefined),
      selectedItemId: 'item-1',
      setSelectedItemId: vi.fn(),
      selectedItem: batch.item,
      itemGroups: [
        {
          item_id: 'item-1',
          item: batch.item,
          batches: [batch],
          supplierNames: ['Glass Co'],
          locations: ['Bay A'],
          totalIntake: 500,
        },
      ],
      itemBatches: [batch],
      perBatchStock,
      batchStageDetails: [],
      computeFIFOSplits: (qty: number) => [{ batch_id: 'batch-1', batch_no: 'BAT-001', location: 'Bay A', qty }],
      computeFIFOSplitsFromRemaining: () => [],
    });

    insertStageMovementMock.mockResolvedValue({ id: 'mv-new' });
    insertMultiVariantStageMovementsMock.mockResolvedValue({ movement_ids: ['mv-1'] });
  });

  it('blocks Raw Stock → Coloring submission when Coloring Vendor is empty and succeeds when vendor is selected', async () => {
    render(<OutwardView />);

    fireEvent.click(screen.getByRole('button', { name: /Advance → Coloring/i }));

    const submitBtn = screen.getByRole('button', { name: /Move 500 pcs Now/i });
    fireEvent.click(submitBtn);

    expect(
      screen.getByText(/Please select or enter the Coloring Vendor name when sending stock to Coloring/i)
    ).toBeInTheDocument();
    expect(insertStageMovementMock).not.toHaveBeenCalled();

    // Select supplier from CompactSearchSelect (recommended group appears first)
    fireEvent.click(screen.getByRole('button', { name: 'Coloring Vendor' }));
    fireEvent.click(screen.getByRole('option', { name: /Apex Coatings/i }));

    fireEvent.click(screen.getByRole('button', { name: /Move 500 pcs Now/i }));

    await waitFor(() => {
      expect(insertStageMovementMock).toHaveBeenCalledWith(
        expect.objectContaining({
          batch_id: 'batch-1',
          from_stage_id: 'stg-raw',
          to_stage_id: 'stg-color',
          coloring_vendor_id: 'sup-coat-1',
          coloring_vendor_name: 'Apex Coatings',
        })
      );
    });
  });

  it('supports In-House chip and custom vendor name in OutwardView', async () => {
    render(<OutwardView />);

    fireEvent.click(screen.getByRole('button', { name: /Advance → Coloring/i }));

    fireEvent.click(screen.getByRole('button', { name: /In-House/i }));
    fireEvent.click(screen.getByRole('button', { name: /Move 500 pcs Now/i }));

    await waitFor(() => {
      expect(insertStageMovementMock).toHaveBeenCalledWith(
        expect.objectContaining({
          coloring_vendor_id: null,
          coloring_vendor_name: 'In-House / Internal',
        })
      );
    });
  });

  it('enforces mandatory Coloring Vendor in QuickActionModal for Raw Stock → Coloring', async () => {
    const calculations = {
      batchMatrix: [
        {
          batch,
          activeStages: [{ stageId: 'stg-raw', stageName: 'Raw Stock', sequenceNo: 1, qty: 500 }],
          stageQuantities: { 'stg-raw': 500 },
          movements: [],
          dispatches: [],
          resolvedCapName: null,
          resolvedAtomizerName: null,
          resolvedBoxName: null,
        },
      ],
      componentStocks: [],
    } as unknown as DashboardCalculations;

    render(
      <QuickActionModal
        isOpen={true}
        onClose={vi.fn()}
        initialBatchId="batch-1"
        initialTab="move"
        batches={[batch]}
        stages={stages}
        caps={[]}
        atomizers={[]}
        boxes={[]}
        suppliers={suppliers}
        calculations={calculations}
        onSuccess={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const qtyInput = screen.getByPlaceholderText('Enter quantity');
    fireEvent.change(qtyInput, { target: { value: '200' } });

    fireEvent.submit(qtyInput.closest('form')!);

    expect(
      screen.getByText(/Please select or enter the Coloring Vendor name when sending stock to Coloring/i)
    ).toBeInTheDocument();
    expect(insertStageMovementMock).not.toHaveBeenCalled();

    const customInput = screen.getByLabelText('Custom coloring vendor name');
    fireEvent.change(customInput, { target: { value: 'Local Glass Coaters' } });

    fireEvent.submit(qtyInput.closest('form')!);

    await waitFor(() => {
      expect(insertStageMovementMock).toHaveBeenCalledWith(
        expect.objectContaining({
          batch_id: 'batch-1',
          from_stage_id: 'stg-raw',
          to_stage_id: 'stg-color',
          qty_moved: 200,
          coloring_vendor_id: null,
          coloring_vendor_name: 'Local Glass Coaters',
        })
      );
    });
  });

  it('blocks Multi-Variant Split Matrix without row vendor and forwards vendor via Apply to All', async () => {
    render(<OutwardView />);

    fireEvent.click(screen.getByRole('button', { name: /Advance → Coloring/i }));
    fireEvent.click(screen.getByRole('button', { name: /Multi-Variant Split & Matrix/i }));

    fireEvent.click(screen.getByRole('button', { name: /Move 500 pcs across 1 Variants Now/i }));
    expect(
      screen.getByText(/Row #1 .* must have a Coloring Vendor selected or entered/i)
    ).toBeInTheDocument();
    expect(insertMultiVariantStageMovementsMock).not.toHaveBeenCalled();

    // Select recommended supplier in Default / Apply to All bar
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Coloring Vendor' })[0]
    );
    fireEvent.click(screen.getByRole('option', { name: /Apex Coatings/i }));

    fireEvent.click(screen.getByRole('button', { name: /Move 500 pcs across 1 Variants Now/i }));

    await waitFor(() => {
      expect(insertMultiVariantStageMovementsMock).toHaveBeenCalledWith(
        expect.objectContaining({
          batch_id: 'batch-1',
          from_stage_id: 'stg-raw',
          to_stage_id: 'stg-color',
          variants: [
            expect.objectContaining({
              coloring_vendor_id: 'sup-coat-1',
              coloring_vendor_name: 'Apex Coatings',
            }),
          ],
        })
      );
    });
  });
});
