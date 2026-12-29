import React, { useState, useEffect } from 'react';
import { AlertTriangle, CheckCircle, ShieldAlert } from 'lucide-react';
import { Modal, Field, inputClass, Button, ErrorBanner, QuantityInput } from '@/components/ui';
import { useToast } from '@/components/Toast';
import type { MovementWithRelations } from '@/lib/supabase';
import { insertReversalMovement, revertFinishingEvent } from '@/lib/queries';
import { formatNumber, getErrorMessage } from '@/lib/utils';
import { useAuth } from '@/lib/auth';

export type ReversalModalProps = {
  isOpen: boolean;
  onClose: () => void;
  reversalTarget: MovementWithRelations | null;
  batchLabel: string;
  availableInStage: number;
  unitLabel?: string;
  defaultReason?: string;
  onSuccess: () => Promise<void>;
};

export function ReversalModal({
  isOpen,
  onClose,
  reversalTarget,
  batchLabel,
  availableInStage,
  unitLabel = 'units',
  defaultReason = '',
  onSuccess,
}: ReversalModalProps) {
  const { operatorName, canPerform, role, roleDefinition } = useAuth();
  const toast = useToast();
  const [reversalQty, setReversalQty] = useState('');
  const [reversalReason, setReversalReason] = useState('');
  const [reversalDoneBy, setReversalDoneBy] = useState(operatorName || '');
  const [reversalSubmitting, setReversalSubmitting] = useState(false);
  const [reversalError, setReversalError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen && reversalTarget) {
      const initialQty = Math.min(reversalTarget.qty_moved, Math.max(0, availableInStage));
      setReversalQty(initialQty > 0 ? String(initialQty) : '');
      setReversalReason(defaultReason);
      setReversalDoneBy(operatorName || '');
      setReversalError(null);
    }
  }, [isOpen, reversalTarget, availableInStage, defaultReason, operatorName]);

  if (!isOpen || !reversalTarget) return null;

  const isSyncedFinishingMovement = Boolean(
    reversalTarget.movement_source && reversalTarget.movement_source !== 'manual'
  );
  const maxReversible = Math.min(reversalTarget.qty_moved, Math.max(0, availableInStage));
  const isFullyAvailable = availableInStage >= reversalTarget.qty_moved;
  const isPartiallyAvailable = availableInStage > 0 && availableInStage < reversalTarget.qty_moved;
  const isZeroAvailable = availableInStage <= 0;
  const cannotSubmit = isSyncedFinishingMovement
    ? !isFullyAvailable
    : isZeroAvailable || maxReversible <= 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setReversalError(null);

    const requiredAction = isSyncedFinishingMovement ? 'revert_finishing_event' : 'reverse_allocation';
    if (role !== 'admin' && !canPerform(requiredAction)) {
      const roleLabel = roleDefinition?.name || role;
      setReversalError(`Your role (${roleLabel}) is not authorized to reverse stage movements.`);
      return;
    }

    const qtyNum = isSyncedFinishingMovement ? reversalTarget.qty_moved : Number(reversalQty);
    if (!Number.isInteger(qtyNum) || qtyNum <= 0) {
      setReversalError('Quantity must be a positive whole number.');
      return;
    }
    if (isSyncedFinishingMovement && !isFullyAvailable) {
      setReversalError(
        `Cannot reverse synced coating movement: full ${formatNumber(reversalTarget.qty_moved)} ${unitLabel} must be available in ${reversalTarget.to_stage?.name ?? 'Stage'}.`
      );
      return;
    }
    if (qtyNum > maxReversible) {
      setReversalError(
        `Cannot reverse ${formatNumber(qtyNum)} ${unitLabel}. Only ${formatNumber(maxReversible)} ${unitLabel} are currently available.`
      );
      return;
    }
    if (!reversalReason.trim()) {
      setReversalError('Please provide a justification for this reversal.');
      return;
    }

    setReversalSubmitting(true);
    try {
      if (isSyncedFinishingMovement) {
        await revertFinishingEvent({
          stageMovementId: reversalTarget.id,
          reason: reversalReason.trim(),
          doneBy: reversalDoneBy.trim() || undefined,
        });
      } else {
        await insertReversalMovement(
          reversalTarget,
          reversalReason.trim(),
          reversalDoneBy.trim() || undefined,
          qtyNum
        );
      }

      toast.success(
        `Ledger Reversal of ${formatNumber(qtyNum)} ${unitLabel} logged successfully.`,
        'Reversal Recorded'
      );
      onClose();
      try {
        await onSuccess();
      } catch (refreshErr) {
        toast.warning(getErrorMessage(refreshErr, 'Reversal saved, but view refresh failed.'));
      }
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to record compensating reversal');
      setReversalError(msg);
      toast.error(msg, 'Reversal Failed');
    } finally {
      setReversalSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="↩️ Record Ledger Reversal Entry"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-2">
          <div className="flex items-center gap-2 text-amber-900 font-bold text-sm">
            <ShieldAlert className="h-4 w-4 text-amber-600" />
            Compensating Ledger Transaction
          </div>
          <p className="text-xs text-amber-800 leading-relaxed">
            In an append-only inventory ledger, past movements cannot be edited or erased. This action records an equal and opposite movement to restore stock balance safely.
          </p>
        </div>

        {/* Movement Summary Details */}
        <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-slate-500 font-medium">Batch / Item:</span>
            <span className="font-bold text-slate-900">{batchLabel}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-500 font-medium">Original Movement:</span>
            <span className="font-bold text-slate-800">
              {reversalTarget.from_stage?.name ?? '—'} ➔ {reversalTarget.to_stage?.name ?? '—'}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-500 font-medium">Original Quantity Moved:</span>
            <span className="font-black text-slate-900">
              {formatNumber(reversalTarget.qty_moved)} {unitLabel}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-500 font-medium">Reversal Pathway:</span>
            <span className="font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
              {reversalTarget.to_stage?.name ?? '—'} ➔ {reversalTarget.from_stage?.name ?? '—'}
            </span>
          </div>
          <div className="flex items-center justify-between pt-1 border-t border-slate-200">
            <span className="text-slate-600 font-bold">
              Current Stock in {reversalTarget.to_stage?.name ?? 'Stage'}:
            </span>
            <span className={`font-black text-sm ${availableInStage > 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
              {formatNumber(availableInStage)} {unitLabel}
            </span>
          </div>
        </div>

        {/* Stock Status Guidance */}
        {isZeroAvailable && (
          <div className="p-3.5 rounded-xl border border-rose-200 bg-rose-50/90 text-xs text-rose-900 space-y-1">
            <div className="flex items-center gap-1.5 font-black text-rose-800">
              <AlertTriangle className="h-4 w-4 text-rose-600" />
              Cannot Reverse (0 {unitLabel} remaining in {reversalTarget.to_stage?.name ?? 'Stage'})
            </div>
            <p className="leading-relaxed">
              All {formatNumber(reversalTarget.qty_moved)} {unitLabel} from this transfer were already moved to subsequent stages or dispatched to customers.
              To reverse this transfer, you must first reverse downstream movements from later stages to return stock back to {reversalTarget.to_stage?.name ?? 'this stage'}.
            </p>
          </div>
        )}

        {isPartiallyAvailable && (
          <div className="p-3.5 rounded-xl border border-amber-200 bg-amber-50/90 text-xs text-amber-900 space-y-1">
            <div className="flex items-center gap-1.5 font-bold text-amber-800">
              <AlertTriangle className="h-4 w-4 text-amber-600" />
              Partial Stock Available ({formatNumber(availableInStage)} of {formatNumber(reversalTarget.qty_moved)} {unitLabel})
            </div>
            <p className="leading-relaxed">
              {formatNumber(reversalTarget.qty_moved - availableInStage)} {unitLabel} have already advanced downstream.
              You can reverse up to <strong>{formatNumber(availableInStage)} {unitLabel}</strong> right now. (To reverse the full amount, first reverse downstream transfers).
            </p>
          </div>
        )}

        {isFullyAvailable && (
          <div className="p-3 rounded-xl border border-emerald-200 bg-emerald-50/80 text-xs text-emerald-900 flex items-center gap-2">
            <CheckCircle className="h-4 w-4 text-emerald-600 shrink-0" />
            <span>Full stock is available in {reversalTarget.to_stage?.name ?? 'Stage'} for complete reversal.</span>
          </div>
        )}

        {reversalError && <ErrorBanner message={reversalError} />}

        {/* Quantity to Reverse */}
        <Field
          label="Quantity to Reverse"
          required
          hint={
            isSyncedFinishingMovement
              ? `Synced coating movement — full-event reversal only (${formatNumber(reversalTarget.qty_moved)} ${unitLabel})`
              : maxReversible > 0
              ? `Max currently reversible: ${formatNumber(maxReversible)} ${unitLabel}`
              : `No ${unitLabel} currently available in this stage`
          }
        >
          <div className="relative flex items-center gap-2">
            <QuantityInput
              value={isSyncedFinishingMovement ? String(reversalTarget.qty_moved) : reversalQty}
              onValueChange={setReversalQty}
              placeholder="Enter quantity"
              className={inputClass}
              disabled={isZeroAvailable || isSyncedFinishingMovement}
              required
            />
            {!isSyncedFinishingMovement && maxReversible > 0 && (
              <button
                type="button"
                onClick={() => setReversalQty(String(maxReversible))}
                className="px-2.5 py-1.5 rounded-lg text-xs font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 transition whitespace-nowrap cursor-pointer"
              >
                Set Max ({maxReversible})
              </button>
            )}
          </div>
        </Field>

        <Field label="Reversal Reason / Justification" required hint="Required for factory audit compliance">
          <input
            type="text"
            value={reversalReason}
            onChange={(e) => setReversalReason(e.target.value)}
            placeholder="e.g. Data entry mistake - incorrect stage selected"
            className={inputClass}
            required
          />
        </Field>

        <Field label="Authorized By / Operator Name">
          <input
            type="text"
            value={reversalDoneBy}
            onChange={(e) => setReversalDoneBy(e.target.value)}
            placeholder="e.g. Plant Supervisor"
            className={inputClass}
          />
        </Field>

        <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
          <Button
            variant="outline"
            type="button"
            onClick={onClose}
            className="cursor-pointer"
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            loading={reversalSubmitting}
            disabled={cannotSubmit}
            className="bg-amber-600 hover:bg-amber-700 text-white disabled:opacity-50 cursor-pointer"
          >
            Confirm Ledger Reversal
          </Button>
        </div>
      </form>
    </Modal>
  );
}

