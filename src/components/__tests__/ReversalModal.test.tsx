// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ROLE_DEFINITIONS, type MovementWithRelations } from '@/lib/supabase';
import type { AuthContextType } from '@/lib/auth';
import type { insertReversalMovement, revertFinishingEvent } from '@/lib/queries';
import { ReversalModal } from '../ReversalModal';

type ReversalAuthMock = Pick<AuthContextType, 'role' | 'roleDefinition' | 'operatorName' | 'canPerform'>;

const {
  insertReversalMovementMock,
  revertFinishingEventMock,
  toastSuccessMock,
  toastErrorMock,
  toastWarningMock,
} = vi.hoisted(() => ({
  insertReversalMovementMock: vi.fn<typeof insertReversalMovement>(),
  revertFinishingEventMock: vi.fn<typeof revertFinishingEvent>(),
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
  toastWarningMock: vi.fn(),
}));

const authState: ReversalAuthMock = {
  role: 'admin',
  roleDefinition: ROLE_DEFINITIONS.admin,
  operatorName: 'Plant Supervisor',
  canPerform: vi.fn(() => true),
};

vi.mock('@/lib/queries', () => ({
  insertReversalMovement: insertReversalMovementMock,
  revertFinishingEvent: revertFinishingEventMock,
}));

vi.mock('@/components/Toast', () => ({
  useToast: () => ({
    success: toastSuccessMock,
    error: toastErrorMock,
    info: vi.fn(),
    warning: toastWarningMock,
    showToast: vi.fn(),
    removeToast: vi.fn(),
  }),
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => authState,
}));

function makeMovement(overrides: Partial<MovementWithRelations> = {}): MovementWithRelations {
  return {
    id: 'mov-12345678',
    batch_id: 'batch-1',
    from_stage_id: 'stage-raw',
    to_stage_id: 'stage-coloring',
    qty_moved: 100,
    color: null,
    printing_design: null,
    variant_name: null,
    cap_item_id: null,
    atomizer_item_id: null,
    box_item_id: null,
    coloring_vendor_id: null,
    coloring_vendor_name: null,
    moved_on: '2026-12-10',
    location: null,
    image_url: null,
    remarks: null,
    done_by: 'Operator A',
    created_at: '2026-12-10T10:00:00Z',
    from_stage: { id: 'stage-raw', name: 'Raw Stock', sequence_no: 1, created_at: '2026-01-01T00:00:00Z' },
    to_stage: { id: 'stage-coloring', name: 'Coloring', sequence_no: 2, created_at: '2026-01-01T00:00:00Z' },
    ...overrides,
  };
}

describe('ReversalModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.role = 'admin';
    authState.roleDefinition = ROLE_DEFINITIONS.admin;
    authState.operatorName = 'Plant Supervisor';
    authState.canPerform = vi.fn(() => true);
  });

  it('renders movement summary and pre-fills reversible quantity, defaultReason, and operatorName', () => {
    render(
      <ReversalModal
        isOpen
        onClose={vi.fn()}
        reversalTarget={makeMovement({ qty_moved: 100 })}
        batchLabel="BAT-2026-001 (100ml Bottle)"
        availableInStage={60}
        unitLabel="bottles"
        defaultReason="Correction of movement in Batch BAT-2026-001"
        onSuccess={vi.fn(async () => {})}
      />
    );

    expect(screen.getByText('BAT-2026-001 (100ml Bottle)')).toBeInTheDocument();
    expect(screen.getByText(/Raw Stock.*Coloring/)).toBeInTheDocument();
    expect(screen.getByText('100 bottles')).toBeInTheDocument();
    expect(screen.getAllByText('60 bottles').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Partial Stock Available/i)).toBeInTheDocument();

    const qtyInput = screen.getByPlaceholderText('Enter quantity') as HTMLInputElement;
    expect(qtyInput.value).toBe('60');

    const reasonInput = screen.getByPlaceholderText(/Data entry mistake/i) as HTMLInputElement;
    expect(reasonInput.value).toBe('Correction of movement in Batch BAT-2026-001');

    const operatorInput = screen.getByPlaceholderText('e.g. Plant Supervisor') as HTMLInputElement;
    expect(operatorInput.value).toBe('Plant Supervisor');
  });

  it('blocks submission when quantity exceeds max reversible or reason is empty', () => {
    render(
      <ReversalModal
        isOpen
        onClose={vi.fn()}
        reversalTarget={makeMovement({ qty_moved: 100 })}
        batchLabel="BAT-2026-001 (100ml Bottle)"
        availableInStage={40}
        onSuccess={vi.fn(async () => {})}
      />
    );

    const qtyInput = screen.getByPlaceholderText('Enter quantity');
    fireEvent.change(qtyInput, { target: { value: '50' } });

    const reasonInput = screen.getByPlaceholderText(/Data entry mistake/i);
    fireEvent.change(reasonInput, { target: { value: 'Wrong stage' } });

    fireEvent.submit(qtyInput.closest('form')!);

    expect(screen.getByText(/Cannot reverse 50 units/i)).toBeInTheDocument();
    expect(insertReversalMovementMock).not.toHaveBeenCalled();

    fireEvent.change(qtyInput, { target: { value: '40' } });
    fireEvent.change(reasonInput, { target: { value: '   ' } });
    fireEvent.submit(qtyInput.closest('form')!);

    expect(screen.getByText(/Please provide a justification for this reversal/i)).toBeInTheDocument();
    expect(insertReversalMovementMock).not.toHaveBeenCalled();
  });

  it('blocks submission when caller lacks reverse_allocation permission', () => {
    authState.role = 'coloring_operator';
    authState.roleDefinition = ROLE_DEFINITIONS.coloring_operator;
    authState.canPerform = vi.fn(() => false);

    render(
      <ReversalModal
        isOpen
        onClose={vi.fn()}
        reversalTarget={makeMovement({ qty_moved: 50 })}
        batchLabel="BAT-2026-001 (100ml Bottle)"
        availableInStage={50}
        defaultReason="Wrong batch"
        onSuccess={vi.fn(async () => {})}
      />
    );

    const qtyInput = screen.getByPlaceholderText('Enter quantity');
    fireEvent.submit(qtyInput.closest('form')!);

    expect(screen.getByText(/not authorized to reverse stage movements/i)).toBeInTheDocument();
    expect(insertReversalMovementMock).not.toHaveBeenCalled();
  });

  it('submits reversal, calls onSuccess and onClose, and shows success toast', async () => {
    insertReversalMovementMock.mockResolvedValueOnce({} as MovementWithRelations);
    const onSuccess = vi.fn(async () => {});
    const onClose = vi.fn();
    const movement = makeMovement({ qty_moved: 100 });

    render(
      <ReversalModal
        isOpen
        onClose={onClose}
        reversalTarget={movement}
        batchLabel="BAT-2026-001 (100ml Bottle)"
        availableInStage={100}
        unitLabel="bottles"
        onSuccess={onSuccess}
      />
    );

    const reasonInput = screen.getByPlaceholderText(/Data entry mistake/i);
    fireEvent.change(reasonInput, { target: { value: 'Entered wrong color' } });

    const submitBtn = screen.getByRole('button', { name: /Confirm Ledger Reversal/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(insertReversalMovementMock).toHaveBeenCalledWith(
        movement,
        'Entered wrong color',
        'Plant Supervisor',
        100
      );
      expect(onSuccess).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(toastSuccessMock).toHaveBeenCalledWith(
        'Ledger Reversal of 100 bottles logged successfully.',
        'Reversal Recorded'
      );
    });
  });

  it('closes modal and avoids Reversal Failed error if onSuccess rejects after reversal commits', async () => {
    insertReversalMovementMock.mockResolvedValueOnce({} as MovementWithRelations);
    const onSuccess = vi.fn(async () => {
      throw new Error('Refresh timeout');
    });
    const onClose = vi.fn();

    render(
      <ReversalModal
        isOpen
        onClose={onClose}
        reversalTarget={makeMovement({ qty_moved: 50 })}
        batchLabel="BAT-2026-001 (100ml Bottle)"
        availableInStage={50}
        defaultReason="Typo correction"
        onSuccess={onSuccess}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Confirm Ledger Reversal/i }));

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(toastWarningMock).toHaveBeenCalledWith('Refresh timeout');
      expect(toastErrorMock).not.toHaveBeenCalled();
    });
  });

  it('surfaces error banner and error toast when insertReversalMovement rejects', async () => {
    insertReversalMovementMock.mockRejectedValueOnce(new Error('DB trigger rejected'));
    const onClose = vi.fn();

    render(
      <ReversalModal
        isOpen
        onClose={onClose}
        reversalTarget={makeMovement({ qty_moved: 50 })}
        batchLabel="BAT-2026-001 (100ml Bottle)"
        availableInStage={50}
        defaultReason="Typo correction"
        onSuccess={vi.fn(async () => {})}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Confirm Ledger Reversal/i }));

    await waitFor(() => {
      expect(screen.getByText('DB trigger rejected')).toBeInTheDocument();
      expect(toastErrorMock).toHaveBeenCalledWith('DB trigger rejected', 'Reversal Failed');
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  it('disables confirmation and shows warning when availableInStage is 0', () => {
    render(
      <ReversalModal
        isOpen
        onClose={vi.fn()}
        reversalTarget={makeMovement({ qty_moved: 50 })}
        batchLabel="BAT-2026-001 (100ml Bottle)"
        availableInStage={0}
        onSuccess={vi.fn(async () => {})}
      />
    );

    expect(screen.getByText(/Cannot Reverse \(0 units remaining in Coloring\)/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Confirm Ledger Reversal/i })).toBeDisabled();
  });

  it('locks quantity and disables partial reversal for synced coating movements', () => {
    render(
      <ReversalModal
        isOpen
        onClose={vi.fn()}
        reversalTarget={makeMovement({
          qty_moved: 100,
          movement_source: 'outward_coating_forward',
        })}
        batchLabel="BAT-2026-001 (100ml Bottle)"
        availableInStage={60}
        onSuccess={vi.fn(async () => {})}
      />
    );

    const qtyInput = screen.getByPlaceholderText('Enter quantity') as HTMLInputElement;
    expect(qtyInput.value).toBe('100');
    expect(qtyInput).toBeDisabled();
    expect(screen.getByRole('button', { name: /Confirm Ledger Reversal/i })).toBeDisabled();
  });

  it('routes synced coating movement reversals through revertFinishingEvent with stageMovementId', async () => {
    revertFinishingEventMock.mockResolvedValueOnce({
      success: true,
      reversal_receipt_ids: ['rev-1'],
      reversal_movement_id: 'mv-rev-1',
      allocation_ids: ['alloc-1'],
    });
    const onSuccess = vi.fn(async () => {});
    const onClose = vi.fn();

    render(
      <ReversalModal
        isOpen
        onClose={onClose}
        reversalTarget={makeMovement({
          id: 'mov-coating-1',
          qty_moved: 100,
          movement_source: 'order_coating_receive_print',
        })}
        batchLabel="BAT-2026-001 (100ml Bottle)"
        availableInStage={100}
        defaultReason="Wrong color returned"
        onSuccess={onSuccess}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Confirm Ledger Reversal/i }));

    await waitFor(() => {
      expect(revertFinishingEventMock).toHaveBeenCalledWith({
        stageMovementId: 'mov-coating-1',
        reason: 'Wrong color returned',
        doneBy: 'Plant Supervisor',
      });
      expect(insertReversalMovementMock).not.toHaveBeenCalled();
      expect(onSuccess).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});
