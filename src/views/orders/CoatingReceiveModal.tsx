import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, History, Package, Undo2 } from 'lucide-react';
import { Button, ErrorBanner, Field, Modal, QuantityInput, inputClass } from '@/components/ui';
import { SCRAP_REASONS } from '@/lib/constants';
import type { FinishingLotStatus, FinishingReceipt, MaterialAllocation, UnifiedProductionOrder } from '@/lib/types/database';
import { formatDate, formatNumber, getErrorMessage, getTodayDateString } from '@/lib/utils';

const ROOM_PRESETS = ['Room 2 - Rack B', 'Coated Bay A', 'Coated Bay B', 'Finishing Hold'];

export type CoatingReceiveModalProps = {
  isOpen: boolean;
  onClose: () => void;
  alloc: MaterialAllocation | null;
  order: UnifiedProductionOrder | null;
  lots: FinishingLotStatus[];
  receipts?: FinishingReceipt[];
  canRevertFinishing?: boolean;
  defaultOperator?: string;
  onSubmit: (payload: {
    allocationId: string;
    batchId: string;
    qtyGood: number;
    destination: 'stored' | 'printing';
    location: string | null;
    color: string | null;
    qtyScrap: number;
    scrapReason: string | null;
    remarks: string | null;
    receivedOn: string;
    doneBy: string | null;
    closeAllocation: boolean;
  }) => Promise<boolean>;
  onRevertReceipt?: (receiptId: string, reason: string) => Promise<boolean>;
};

export function CoatingReceiveModal({
  isOpen,
  onClose,
  alloc,
  order,
  lots,
  receipts = [],
  canRevertFinishing = false,
  defaultOperator = '',
  onSubmit,
  onRevertReceipt,
}: CoatingReceiveModalProps) {
  const vendorLots = useMemo(() => lots.filter((l) => l.qty_at_vendor > 0), [lots]);
  const [selectedLotKey, setSelectedLotKey] = useState('');
  const [qtyGood, setQtyGood] = useState('');
  const [shortageMode, setShortageMode] = useState<'pending' | 'scrap'>('pending');
  const [scrapReason, setScrapReason] = useState<string>(SCRAP_REASONS[0]);
  const [destination, setDestination] = useState<'stored' | 'printing'>('stored');
  const [location, setLocation] = useState('');
  const [color, setColor] = useState('');
  const [remarks, setRemarks] = useState('');
  const [receivedOn, setReceivedOn] = useState(getTodayDateString());
  const [closeAllocation, setCloseAllocation] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const activeLot = useMemo(() => {
    const found = (vendorLots.length > 0 ? vendorLots : lots).find(
      (l) => `${l.allocation_id}:${l.batch_id}` === selectedLotKey
    );
    return found ?? vendorLots[0] ?? lots[0] ?? null;
  }, [vendorLots, lots, selectedLotKey]);

  const allocId = alloc?.id ?? null;
  const initKeyRef = useRef<string | null>(null);
  const latestLotsRef = useRef({ vendorLots, lots, alloc });
  latestLotsRef.current = { vendorLots, lots, alloc };

  useEffect(() => {
    if (!isOpen || !allocId) {
      initKeyRef.current = null;
      return;
    }
    if (initKeyRef.current === allocId) return;
    initKeyRef.current = allocId;

    const { vendorLots: curVendorLots, lots: curLots, alloc: curAlloc } = latestLotsRef.current;
    const first = curVendorLots[0] ?? curLots[0] ?? null;
    setSelectedLotKey(first ? `${first.allocation_id}:${first.batch_id}` : '');
    setQtyGood(first && first.qty_at_vendor > 0 ? String(first.qty_at_vendor) : '');
    setShortageMode('pending');
    setScrapReason(SCRAP_REASONS[0]);
    setDestination('stored');
    setLocation('');
    setColor(first?.color ?? curAlloc?.description ?? '');
    setRemarks('');
    setReceivedOn(getTodayDateString());
    setCloseAllocation(false);
    setError(null);
  }, [isOpen, allocId]);

  if (!isOpen || !alloc || !order) return null;

  const atVendor = activeLot?.qty_at_vendor ?? 0;
  const qtyGoodNum = qtyGood.trim() === '' ? 0 : Number(qtyGood);
  const validGoodNum = Number.isInteger(qtyGoodNum) && qtyGoodNum >= 0 ? qtyGoodNum : 0;
  const shortage = Math.max(0, atVendor - validGoodNum);
  const qtyScrapNum = shortageMode === 'scrap' ? shortage : 0;
  const remainingVendor = Math.max(0, atVendor - validGoodNum - qtyScrapNum);
  const totalSentAll = lots.reduce((s, l) => s + l.qty_sent, 0);
  const plannedQty = alloc.qty && alloc.qty > 0 ? alloc.qty : order.total_qty || 0;
  const showShortClose =
    atVendor > 0 && remainingVendor === 0 && plannedQty > 0 && totalSentAll < plannedQty;

  const reversedIds = new Set(
    receipts.filter((r) => r.event_type === 'reversed' && r.reversal_of_id).map((r) => r.reversal_of_id!)
  );
  const allocReceipts = receipts.filter((r) => r.allocation_id === alloc.id);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!activeLot) {
      setError('No active coating lot found.');
      return;
    }
    if (!Number.isInteger(qtyGoodNum) || qtyGoodNum < 0) {
      setError('Good qty received must be a whole number (0 or higher).');
      return;
    }
    if (qtyGoodNum + qtyScrapNum <= 0) {
      setError('Record at least 1 good unit or mark remaining as Scrap.');
      return;
    }
    if (qtyGoodNum + qtyScrapNum > atVendor) {
      setError(`Cannot receive more than ${formatNumber(atVendor)} pcs currently at vendor.`);
      return;
    }
    if (qtyGoodNum > 0 && destination === 'stored' && !location.trim()) {
      setError('Room / Bay Location is required when storing coated bottles.');
      return;
    }

    setSubmitting(true);
    try {
      const ok = await onSubmit({
        allocationId: activeLot.allocation_id,
        batchId: activeLot.batch_id,
        qtyGood: qtyGoodNum,
        destination,
        location:
          destination === 'stored'
            ? location.trim()
            : location.trim() || 'Printing Floor',
        color: color.trim() || null,
        qtyScrap: qtyScrapNum,
        scrapReason: qtyScrapNum > 0 ? scrapReason : null,
        remarks: remarks.trim() || null,
        receivedOn,
        doneBy: defaultOperator.trim() || null,
        closeAllocation: showShortClose ? closeAllocation : false,
      });
      if (ok) onClose();
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to receive coated bottles.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      loading={submitting}
      title={`Receive Coated Bottles · ${order.order_no}`}
      maxWidthClass="max-w-xl"
    >
      <div className="space-y-4">
        {vendorLots.length > 1 && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Select coating lot">
            {vendorLots.map((lot) => {
              const key = `${lot.allocation_id}:${lot.batch_id}`;
              const selected = key === `${activeLot?.allocation_id}:${activeLot?.batch_id}`;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setSelectedLotKey(key);
                    setQtyGood(String(lot.qty_at_vendor));
                    setColor(lot.color ?? alloc.description ?? '');
                  }}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-bold cursor-pointer transition ${
                    selected
                      ? 'border-indigo-500 bg-indigo-600 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {lot.order_no} · {lot.vendor_name || 'In-House'} · {formatNumber(lot.qty_at_vendor)} pending
                </button>
              );
            })}
          </div>
        )}

        {activeLot && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs space-y-1">
            <div className="font-bold text-slate-900">
              {activeLot.order_no} · {activeLot.product_name}
              {activeLot.client_name ? ` (${activeLot.client_name})` : ''}
              {activeLot.color ? ` · ${activeLot.color}` : ''}
            </div>
            <div className="text-slate-600 flex flex-wrap gap-x-2 gap-y-0.5">
              <span>Sent: <strong>{formatNumber(activeLot.qty_sent)}</strong></span>
              <span>· Already Received: <strong>{formatNumber(activeLot.qty_received_stored_gross + activeLot.qty_received_forwarded)}</strong></span>
              <span>· Pending at {activeLot.vendor_name || 'In-House'}: <strong className="text-amber-700">{formatNumber(atVendor)}</strong></span>
              <span className="font-mono text-[10px] text-slate-400">({activeLot.batch_no})</span>
            </div>
          </div>
        )}

        {atVendor > 0 && (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Good Qty Received" required hint="Enter 0 for scrap-only delivery">
                <QuantityInput
                  value={qtyGood}
                  onValueChange={setQtyGood}
                  placeholder="0"
                  className={inputClass}
                  required
                />
              </Field>
              <Field label="Received Date" required>
                <input
                  type="date"
                  value={receivedOn}
                  onChange={(e) => setReceivedOn(e.target.value)}
                  className={inputClass}
                  required
                />
              </Field>
            </div>

            {shortage > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 space-y-2 text-xs">
                <div className="font-bold text-amber-900">
                  Shortage / Remaining: {formatNumber(shortage)} pcs
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium text-slate-800">
                    <input
                      type="radio"
                      name="shortage-mode"
                      checked={shortageMode === 'pending'}
                      onChange={() => setShortageMode('pending')}
                    />
                    Keep remaining pending at vendor
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium text-rose-800">
                    <input
                      type="radio"
                      name="shortage-mode"
                      checked={shortageMode === 'scrap'}
                      onChange={() => setShortageMode('scrap')}
                    />
                    Mark remaining as Scrap / Defect
                  </label>
                </div>
                {shortageMode === 'scrap' && (
                  <Field label="Scrap Reason">
                    <select
                      value={scrapReason}
                      onChange={(e) => setScrapReason(e.target.value)}
                      className={inputClass}
                    >
                      {SCRAP_REASONS.map((r) => (
                        <option key={r} value={r}>{r}</option>
                      ))}
                    </select>
                  </Field>
                )}
              </div>
            )}

            {validGoodNum > 0 && (
              <div className="space-y-2.5">
                <span className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                  Destination
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setDestination('stored')}
                    className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                      destination === 'stored'
                        ? 'border-emerald-500 bg-emerald-50 text-emerald-950 ring-1 ring-emerald-300'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-bold">
                      <Package className="h-4 w-4 text-emerald-600" />
                      Store in Room
                    </div>
                    <p className="text-[11px] text-slate-600 mt-0.5">
                      Abhi Print nahi — keep coated bottles in Stage 2
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDestination('printing')}
                    className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                      destination === 'printing'
                        ? 'border-indigo-500 bg-indigo-50 text-indigo-950 ring-1 ring-indigo-300'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-bold">
                      <ArrowRight className="h-4 w-4 text-indigo-600" />
                      Send Directly to Printing
                    </div>
                    <p className="text-[11px] text-slate-600 mt-0.5">
                      Move Coloring → Printing immediately
                    </p>
                  </button>
                </div>

                <Field
                  label={destination === 'stored' ? 'Room / Bay Location' : 'Printing Location'}
                  required={destination === 'stored'}
                >
                  <input
                    type="text"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    placeholder={destination === 'stored' ? 'e.g. Room 2 - Rack B' : 'Printing Floor'}
                    className={inputClass}
                    required={destination === 'stored'}
                  />
                </Field>

                {destination === 'stored' && (
                  <div className="flex flex-wrap gap-1.5">
                    {ROOM_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setLocation(preset)}
                        className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Color / Finish">
                <input
                  type="text"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  placeholder="Optional confirm"
                  className={inputClass}
                />
              </Field>
              <Field label="Remarks">
                <input
                  type="text"
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  placeholder="Optional delivery note"
                  className={inputClass}
                />
              </Field>
            </div>

            {showShortClose && (
              <label className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/50 px-3 py-2 text-xs font-medium text-amber-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={closeAllocation}
                  onChange={(e) => setCloseAllocation(e.target.checked)}
                />
                Mark Coating Complete (short close at {formatNumber(totalSentAll)} / {formatNumber(plannedQty)} pcs)
              </label>
            )}

            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800">
              Result: {formatNumber(validGoodNum)} {destination === 'stored' ? `Stored in ${location.trim() || 'Room'}` : 'Sent to Printing'}
              {qtyScrapNum > 0 ? ` · ${formatNumber(qtyScrapNum)} Scrap` : ''}
              {` · ${formatNumber(remainingVendor)} Still at ${activeLot?.vendor_name || 'In-House'}`}
            </div>

            {error && <ErrorBanner message={error} />}

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                loading={submitting}
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Save Coating Receipt
              </Button>
            </div>
          </form>
        )}

        {allocReceipts.length > 0 && (
          <div className="border-t border-slate-200 pt-3 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
              <History className="h-3.5 w-3.5" />
              Coating Ledger History
            </div>
            <div className="max-h-48 overflow-y-auto space-y-1.5">
              {allocReceipts.map((r) => {
                const isReversal = r.event_type === 'reversed';
                const isAlreadyReversed = reversedIds.has(r.id);
                const canUndoThis = canRevertFinishing && onRevertReceipt && !isReversal && !isAlreadyReversed;
                return (
                  <div
                    key={r.id}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
                      isReversal || isAlreadyReversed
                        ? 'border-slate-200 bg-slate-50 text-slate-500'
                        : 'border-slate-200 bg-white text-slate-800'
                    }`}
                  >
                    <div className="min-w-0">
                      <span className="font-bold uppercase text-[10px] mr-1.5">{r.event_type.replace(/_/g, ' ')}</span>
                      <span className="font-semibold">{formatNumber(r.qty)} pcs</span>
                      {r.location ? <span className="text-slate-500"> · {r.location}</span> : null}
                      <span className="text-slate-400"> · {formatDate(r.recorded_on)}</span>
                      {isAlreadyReversed && <span className="ml-1.5 text-[10px] font-bold text-amber-700">(Reversed)</span>}
                    </div>
                    {canUndoThis && (
                      <button
                        type="button"
                        disabled={revertingId === r.id}
                        onClick={async () => {
                          setRevertingId(r.id);
                          setError(null);
                          try {
                            await onRevertReceipt(r.id, `Reverted ${r.event_type} from Orders`);
                          } catch (err) {
                            setError(getErrorMessage(err, 'Failed to revert coating event.'));
                          } finally {
                            setRevertingId(null);
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700 hover:bg-amber-100 cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        <Undo2 className="h-3 w-3" />
                        Revert
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
