import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Send } from 'lucide-react';
import { Button, CompactSearchSelect, ErrorBanner, Field, Modal, QuantityInput, inputClass } from '@/components/ui';
import type { BatchWithRelations, MaterialAllocation, Supplier, UnifiedProductionOrder } from '@/lib/types/database';
import { formatNumber, getErrorMessage, getTodayDateString } from '@/lib/utils';

export type CoatingBatchOption = {
  batch: BatchWithRelations;
  rawAvailable: number;
};

export type CoatingSendModalProps = {
  isOpen: boolean;
  onClose: () => void;
  alloc: MaterialAllocation | null;
  order: UnifiedProductionOrder | null;
  linkedBatches: CoatingBatchOption[];
  loadingBatches?: boolean;
  suppliers: Supplier[];
  defaultOperator?: string;
  onSubmit: (payload: {
    allocationId: string;
    batchId: string;
    qty: number;
    vendorId: string | null;
    vendorName: string | null;
    color: string | null;
    remarks: string | null;
    doneBy: string | null;
    sentOn: string;
  }) => Promise<boolean>;
};

export function CoatingSendModal({
  isOpen,
  onClose,
  alloc,
  order,
  linkedBatches,
  loadingBatches = false,
  suppliers,
  defaultOperator = '',
  onSubmit,
}: CoatingSendModalProps) {
  const [selectedBatchId, setSelectedBatchId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [isInHouse, setIsInHouse] = useState(false);
  const [color, setColor] = useState('');
  const [qty, setQty] = useState('');
  const [remarks, setRemarks] = useState('');
  const [sentOn, setSentOn] = useState(getTodayDateString());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sortedBatches = useMemo(
    () =>
      [...linkedBatches].sort((a, b) =>
        (a.batch.received_on || '').localeCompare(b.batch.received_on || '')
      ),
    [linkedBatches]
  );

  const selectedBatchOpt = useMemo(
    () => sortedBatches.find((b) => b.batch.id === selectedBatchId) ?? sortedBatches[0] ?? null,
    [sortedBatches, selectedBatchId]
  );

  const supplierOptions = useMemo(() => {
    const coating = suppliers.filter((s) =>
      (s.categories_supplied ?? []).some((c) => /(coat|colou?r)/i.test(c))
    );
    const coatingIds = new Set(coating.map((s) => s.id));
    const others = suppliers.filter((s) => !coatingIds.has(s.id));
    return [
      ...coating.map((s) => ({
        value: s.id,
        label: s.name,
        sublabel: s.contact || s.phone || undefined,
        group: 'Coating Vendors',
      })),
      ...others.map((s) => ({
        value: s.id,
        label: s.name,
        sublabel: s.contact || s.phone || undefined,
        group: coating.length > 0 ? 'All Other Suppliers' : undefined,
      })),
    ];
  }, [suppliers]);

  const initKeyRef = useRef<string | null>(null);
  const autoSeededBatchRef = useRef(false);
  const latestDataRef = useRef({ alloc, sortedBatches });
  latestDataRef.current = { alloc, sortedBatches };

  useEffect(() => {
    if (!isOpen || !alloc) {
      initKeyRef.current = null;
      autoSeededBatchRef.current = false;
      return;
    }
    const key = `${alloc.id}`;
    if (initKeyRef.current !== key) {
      initKeyRef.current = key;
      const { alloc: curAlloc, sortedBatches: curBatches } = latestDataRef.current;
      const fifoReady = curBatches.find((b) => b.rawAvailable > 0) ?? curBatches[0] ?? null;
      autoSeededBatchRef.current = curBatches.length > 0;
      setSelectedBatchId(fifoReady?.batch.id ?? '');
      setVendorId(curAlloc?.vendor_id ?? '');
      setIsInHouse(!curAlloc?.vendor_id && /in-?house/i.test(curAlloc?.remarks ?? ''));
      setColor(curAlloc?.description?.trim() || fifoReady?.batch.color || '');
      const planned = curAlloc && curAlloc.qty && curAlloc.qty > 0 ? curAlloc.qty : fifoReady?.rawAvailable ?? 0;
      const initialQty =
        fifoReady && fifoReady.rawAvailable > 0
          ? Math.min(planned > 0 ? planned : fifoReady.rawAvailable, fifoReady.rawAvailable)
          : 0;
      setQty(initialQty > 0 ? String(initialQty) : '');
      setRemarks('');
      setSentOn(getTodayDateString());
      setError(null);
      return;
    }

    // Seed batch & default qty once when async linkedBatches arrive after opening,
    // without overwriting any user-edited fields on subsequent Realtime refreshes.
    if (!autoSeededBatchRef.current && sortedBatches.length > 0) {
      autoSeededBatchRef.current = true;
      const fifoReady = sortedBatches.find((b) => b.rawAvailable > 0) ?? sortedBatches[0] ?? null;
      if (fifoReady) {
        setSelectedBatchId((prev) => prev || fifoReady.batch.id);
        setColor((prev) => prev || fifoReady.batch.color || '');
        const planned = alloc.qty && alloc.qty > 0 ? alloc.qty : fifoReady.rawAvailable;
        const initialQty =
          fifoReady.rawAvailable > 0
            ? Math.min(planned > 0 ? planned : fifoReady.rawAvailable, fifoReady.rawAvailable)
            : 0;
        if (initialQty > 0) {
          setQty((prev) => prev || String(initialQty));
        }
      }
    }
  }, [isOpen, alloc, sortedBatches]);

  if (!isOpen || !alloc || !order) return null;

  const hasLinkedBatch = sortedBatches.length > 0;
  const maxQty = selectedBatchOpt?.rawAvailable ?? 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!selectedBatchOpt) {
      setError('Receive or link Bottles for this order first before sending for coating.');
      return;
    }

    const qtyNum = Number(qty);
    if (!Number.isInteger(qtyNum) || qtyNum <= 0) {
      setError('Enter a valid whole number quantity above 0.');
      return;
    }
    if (qtyNum > maxQty) {
      setError(`Only ${formatNumber(maxQty)} pcs available in Raw Stock for ${selectedBatchOpt.batch.batch_no}.`);
      return;
    }
    if (!isInHouse && !vendorId) {
      setError('Select a Coating vendor or choose In-House Coating.');
      return;
    }

    const selectedSupplier = !isInHouse ? suppliers.find((s) => s.id === vendorId) : undefined;
    setSubmitting(true);
    try {
      const ok = await onSubmit({
        allocationId: alloc.id,
        batchId: selectedBatchOpt.batch.id,
        qty: qtyNum,
        vendorId: isInHouse ? null : vendorId || null,
        vendorName: isInHouse ? null : selectedSupplier?.name ?? null,
        color: color.trim() || null,
        remarks: remarks.trim() || null,
        doneBy: defaultOperator.trim() || null,
        sentOn,
      });
      if (ok) onClose();
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to send bottles to Coloring.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      loading={submitting}
      title={`Send to Coloring · ${order.order_no}`}
      maxWidthClass="max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
          <div className="font-bold text-slate-900">
            {order.order_no} · {order.product_name}
            {order.client?.name ? ` (${order.client.name})` : ''}
          </div>
          <div className="text-slate-600 mt-0.5">
            BOM Line: <span className="font-semibold text-slate-800">{alloc.component_name}</span>
            {(alloc.qty ?? 0) > 0 ? ` · Planned: ${formatNumber(alloc.qty ?? 0)} pcs` : ''}
          </div>
        </div>

        {loadingBatches ? (
          <div className="p-4 text-center text-xs text-slate-500">Loading linked bottle batches…</div>
        ) : !hasLinkedBatch ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold">No Bottle Batch Linked</div>
              <p className="mt-0.5">
                Receive or link Bottles for this order first before sending for coating.
              </p>
            </div>
          </div>
        ) : (
          <>
            {sortedBatches.length > 1 ? (
              <Field label="Bottle Batch" required>
                <div className="flex flex-col gap-1.5">
                  {sortedBatches.map(({ batch, rawAvailable }) => {
                    const active = selectedBatchOpt?.batch.id === batch.id;
                    return (
                      <button
                        key={batch.id}
                        type="button"
                        onClick={() => {
                          setSelectedBatchId(batch.id);
                          setQty(rawAvailable > 0 ? String(rawAvailable) : '');
                        }}
                        className={`text-left rounded-xl border px-3 py-2 text-xs transition cursor-pointer ${
                          active
                            ? 'border-indigo-500 bg-indigo-50 text-indigo-950'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold">
                            {order.order_no} · {order.product_name} · {formatNumber(rawAvailable)} pcs in Raw Stock
                          </span>
                          <span className="font-mono text-[10px] text-slate-500">{batch.batch_no}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </Field>
            ) : (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900 flex items-center justify-between gap-2">
                <span className="font-semibold">
                  {order.order_no} · {order.product_name} · {formatNumber(maxQty)} pcs available in Raw Stock
                </span>
                <span className="font-mono text-[10px] text-emerald-700">
                  {selectedBatchOpt?.batch.batch_no}
                </span>
              </div>
            )}

            <Field label="Coating Vendor" required={!isInHouse}>
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setIsInHouse((prev) => {
                        const next = !prev;
                        if (next) setVendorId('');
                        return next;
                      });
                    }}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition cursor-pointer ${
                      isInHouse
                        ? 'border-teal-500 bg-teal-600 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    In-House Coating
                  </button>
                  {isInHouse && (
                    <span className="text-[11px] text-teal-800 font-medium">
                      No external vendor selected
                    </span>
                  )}
                </div>
                {!isInHouse && (
                  <CompactSearchSelect
                    value={vendorId}
                    onChange={(val) => setVendorId(val)}
                    options={supplierOptions}
                    placeholder="Select coating vendor…"
                    ariaLabel="Select coating vendor"
                  />
                )}
              </div>
            </Field>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Color / Finish">
                <input
                  type="text"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  placeholder="e.g. Matte Black"
                  className={inputClass}
                />
              </Field>

              <Field label="Qty to Send" required hint={`Available in Raw Stock: ${formatNumber(maxQty)} pcs`}>
                <div className="flex items-center gap-2">
                  <QuantityInput
                    value={qty}
                    onValueChange={setQty}
                    placeholder="Enter qty"
                    className={inputClass}
                    required
                  />
                  {maxQty > 0 && (
                    <button
                      type="button"
                      onClick={() => setQty(String(maxQty))}
                      className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-2 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer shrink-0"
                    >
                      Max
                    </button>
                  )}
                </div>
              </Field>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Sent Date" required>
                <input
                  type="date"
                  value={sentOn}
                  onChange={(e) => setSentOn(e.target.value)}
                  className={inputClass}
                  required
                />
              </Field>
              <Field label="Remarks">
                <input
                  type="text"
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  placeholder="Optional challan / note"
                  className={inputClass}
                />
              </Field>
            </div>
          </>
        )}

        {error && <ErrorBanner message={error} />}

        <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={submitting}
            disabled={!hasLinkedBatch || maxQty <= 0}
            className="bg-amber-600 hover:bg-amber-700 text-white"
          >
            <Send className="h-3.5 w-3.5" />
            Send to Coloring
          </Button>
        </div>
      </form>
    </Modal>
  );
}
