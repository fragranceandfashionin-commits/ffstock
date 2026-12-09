import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Plus } from 'lucide-react';
import { Button, Modal, inputClass } from '@/components/ui';
import { useToast } from '@/components/Toast';
import { fetchUnassignedBottleBatches } from '@/lib/queries';
import type { InwardBatch, Item, Supplier } from '@/lib/types/database';
import { formatDate } from '@/lib/utils';
import { AddItemModal } from '../items/AddItemModal';
import {
  getCategoryForComponent,
  groupItemsByCategory,
  isServiceComponent,
  normalizePrintingDetails,
} from './orderBomUtils';
import type { ReceiveModalTarget } from './useUnifiedOrdersData';

export type ReceiveAllocationModalProps = {
  target: ReceiveModalTarget | null;
  itemsCatalog: Item[];
  suppliers: Supplier[];
  orderReservedByItem?: Map<string, number>;
  onClose: () => void;
  onItemsCreated: (newItems: Item[]) => void;
  onConfirm: (options: {
    stockItemId: string | null;
    qtyReceived: number;
    location: string;
    vendorId: string | null;
    inwardBatchId?: string | null;
  }) => Promise<boolean>;
};

export function ReceiveAllocationModal({
  target,
  itemsCatalog,
  suppliers,
  orderReservedByItem,
  onClose,
  onItemsCreated,
  onConfirm,
}: ReceiveAllocationModalProps) {
  const toast = useToast();
  const [selectedSkuId, setSelectedSkuId] = useState('');
  const [qtyInput, setQtyInput] = useState('1');
  const [location, setLocation] = useState('Raw Stock Bay A');
  const [vendorId, setVendorId] = useState('');
  const [selectedBatchId, setSelectedBatchId] = useState('');
  const [unassignedBatches, setUnassignedBatches] = useState<InwardBatch[]>([]);
  const [loadingBatches, setLoadingBatches] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [showAddSku, setShowAddSku] = useState(false);

  useEffect(() => {
    if (!target) return;
    setSelectedSkuId(target.initialSkuId || '');
    setQtyInput(String(Math.max(1, target.initialQty || 1)));
    setLocation(target.initialLocation || 'Raw Stock Bay A');
    setVendorId(target.initialVendorId || '');
    setSelectedBatchId('');
    setUnassignedBatches([]);
    setSubmitting(false);
    setShowAddSku(false);
  }, [target]);

  const alloc = target?.alloc;
  const order = target?.order ?? null;
  const isService = alloc ? isServiceComponent(alloc.component_name) : false;
  const selectedItem = itemsCatalog.find((i) => i.id === selectedSkuId);
  const isBottle = Boolean(
    alloc &&
      !isService &&
      (alloc.component_name.toLowerCase().includes('bottle') ||
        selectedItem?.category?.toLowerCase().includes('bottle') ||
        selectedItem?.category?.toLowerCase().includes('glass'))
  );

  // Load unassigned warehouse bottle batches when linking source='stock' Bottles
  useEffect(() => {
    if (!target || !alloc || isService || !isBottle || alloc.source !== 'stock' || !selectedSkuId) {
      setUnassignedBatches([]);
      setSelectedBatchId('');
      setLoadingBatches(false);
      return;
    }

    let cancelled = false;
    setLoadingBatches(true);
    void fetchUnassignedBottleBatches(selectedSkuId)
      .then((rows) => {
        if (cancelled) return;
        setUnassignedBatches(rows);
        setSelectedBatchId((prev) => (prev && rows.some((r) => r.id === prev) ? prev : ''));
      })
      .catch(() => {
        if (!cancelled) setUnassignedBatches([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingBatches(false);
      });

    return () => {
      cancelled = true;
    };
  }, [target, alloc, isService, isBottle, selectedSkuId]);

  if (!target || !alloc) return null;

  const parsedQty = parseInt(qtyInput.trim(), 10);
  const isQtyValid = Number.isFinite(parsedQty) && parsedQty >= 1 && Number.isInteger(Number(qtyInput.trim()));
  const selectedBatch = unassignedBatches.find((b) => b.id === selectedBatchId) ?? null;
  const reservedQty = selectedSkuId ? orderReservedByItem?.get(selectedSkuId) ?? 0 : 0;

  const handleQtyBlur = () => {
    const trimmed = qtyInput.trim();
    if (!trimmed) return;
    const parsed = parseInt(trimmed, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      setQtyInput(String(parsed));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isService && !selectedSkuId) {
      toast.error('Please select or create a warehouse inventory SKU before inwarding.');
      return;
    }
    if (!isQtyValid) {
      toast.error('Quantity must be a whole number of at least 1.');
      return;
    }

    setSubmitting(true);
    try {
      const ok = await onConfirm({
        stockItemId: isService ? null : selectedSkuId,
        qtyReceived: parsedQty,
        location: location.trim() || 'Raw Stock Bay A',
        vendorId: alloc.source === 'vendor' ? vendorId || null : null,
        inwardBatchId: alloc.source === 'stock' && isBottle ? selectedBatchId || null : null,
      });
      if (ok) {
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Modal
        isOpen={Boolean(target)}
        onClose={onClose}
        loading={submitting}
        title={
          isService
            ? 'Complete Finishing Job (No Stock Inward)'
            : alloc.stock_item_id
            ? alloc.source === 'stock'
              ? isBottle
                ? 'Link Warehouse Bottle Batch'
                : 'Verify In-House Stock (Consumed on Floor Move)'
              : 'Receive & Inward to Inventory'
            : alloc.source === 'stock'
            ? 'Link Warehouse SKU & Verify Stock'
            : 'Link Warehouse SKU & Inward'
        }
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-mono font-bold text-indigo-700">
                {order?.order_no || alloc.order_id}
              </span>
              <span className="mx-1.5 text-slate-400">&bull;</span>
              <span className="font-bold text-slate-900">{alloc.component_name}</span>
              <span className="ml-2 inline-flex items-center rounded-md bg-white border border-slate-200 px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-600">
                {alloc.source === 'vendor' ? 'Vendor' : 'Stock'}
              </span>
            </div>
            <span className="text-[11px] font-semibold text-slate-600">
              {isService
                ? 'Uses order bottles — No duplicate inward'
                : isBottle
                ? alloc.source === 'stock'
                  ? 'Links Existing Warehouse Bottle Batch'
                  : 'Creates Stage 1 Inward Batch (BAT-)'
                : alloc.source === 'vendor'
                ? 'Logs Stock Receipt & Updates Inventory'
                : 'Stock Verified (Consumed on Floor Move)'}
            </span>
          </div>

          {isService && (
            <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900">
              Same inwarded bottles from this order are processed for{' '}
              <strong>{alloc.component_name}</strong>. Completing this step will{' '}
              <strong>not</strong> create a duplicate bottle batch or stock inward.
            </div>
          )}

          {alloc.source === 'stock' && !isService && !isBottle && (
            <div className="p-2.5 rounded-xl bg-teal-50 border border-teal-200 text-teal-900">
              <strong>Stock Verification Mode:</strong> Warehouse stock stays ledger-pure and is
              deducted when bottles move across Filling/Packaging stages on the factory floor.
              {reservedQty > 0 && (
                <span className="block mt-1 text-[11px] text-teal-800">
                  Currently verified across other active orders for this SKU:{' '}
                  <strong className="font-mono">{reservedQty.toLocaleString()}</strong> units.
                </span>
              )}
            </div>
          )}

          {(() => {
            const printingLines = normalizePrintingDetails(alloc.printing_details);
            if (printingLines.length === 0 && !alloc.description) return null;
            return (
              <div className="p-2.5 rounded-xl bg-indigo-50/50 border border-indigo-100 text-slate-700 space-y-1">
                <span className="font-bold text-indigo-900 block">
                  {printingLines.length > 0 ? 'Printing Breakdown:' : 'Specification / Note:'}
                </span>
                {printingLines.map((b, bIdx) => (
                  <div key={bIdx} className="text-[11px] leading-snug">
                    {b.bottle_name && <strong className="text-slate-900">{b.bottle_name}: </strong>}
                    <span>
                      {b.variants
                        .map((v) => {
                          const head = [v.variant_name, v.process].filter(Boolean).join(' — ');
                          return head ? `${head} (${v.qty.toLocaleString()})` : v.qty.toLocaleString();
                        })
                        .join(' | ')}
                    </span>
                  </div>
                ))}
                {alloc.description && <div className="text-[11px]">{alloc.description}</div>}
              </div>
            );
          })()}

          {!isService && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <label
                  htmlFor="receive-modal-sku"
                  className="block font-bold text-slate-700"
                >
                  Warehouse Inventory SKU <span className="text-rose-500">*</span>
                </label>
                <button
                  type="button"
                  onClick={() => setShowAddSku(true)}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                  Create New SKU
                </button>
              </div>
              <select
                id="receive-modal-sku"
                className={inputClass}
                value={selectedSkuId}
                onChange={(e) => {
                  if (e.target.value === '__CREATE_NEW_SKU__') {
                    setShowAddSku(true);
                  } else {
                    setSelectedSkuId(e.target.value);
                  }
                }}
                required={!isService}
              >
                <option value="">-- Select Catalog SKU --</option>
                <option value="__CREATE_NEW_SKU__" className="text-indigo-600 font-semibold">
                  + Create New SKU...
                </option>
                {(() => {
                  const { expectedCategory, suggested, others } = groupItemsByCategory(
                    itemsCatalog,
                    alloc.component_name
                  );
                  if (suggested.length === 0) {
                    return itemsCatalog.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} {item.color ? `[${item.color}]` : ''} ({item.category || 'General'})
                      </option>
                    ));
                  }
                  return (
                    <>
                      <optgroup label={`Suggested (${expectedCategory})`}>
                        {suggested.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name} {item.color ? `[${item.color}]` : ''} ({item.category || 'General'})
                          </option>
                        ))}
                      </optgroup>
                      {others.length > 0 && (
                        <optgroup label="All Other SKUs">
                          {others.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name} {item.color ? `[${item.color}]` : ''} ({item.category || 'General'})
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </>
                  );
                })()}
              </select>
            </div>
          )}

          {alloc.source === 'stock' && isBottle && selectedSkuId && (
            <div className="space-y-1.5">
              <label htmlFor="receive-modal-batch" className="block font-bold text-slate-700">
                Warehouse Bottle Batch
              </label>
              <select
                id="receive-modal-batch"
                className={inputClass}
                value={selectedBatchId}
                onChange={(e) => setSelectedBatchId(e.target.value)}
                disabled={loadingBatches}
              >
                <option value="">
                  {loadingBatches
                    ? 'Loading unassigned batches...'
                    : unassignedBatches.length > 0
                    ? 'Auto-pick oldest matching unassigned batch'
                    : 'No unassigned pristine bottle batches available'}
                </option>
                {unassignedBatches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.batch_no} • {b.qty_received.toLocaleString()} units
                    {b.brand_name ? ` • ${b.brand_name}` : ''} • {formatDate(b.received_on)}
                  </option>
                ))}
              </select>

              {!loadingBatches && unassignedBatches.length === 0 && (
                <p className="flex items-start gap-1.5 rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-2 text-[11px] text-amber-900">
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    No unassigned warehouse bottle batches exist for this SKU. Receive from Vendor
                    or allocate stock in Items &amp; Stock first.
                  </span>
                </p>
              )}

              {selectedBatch && isQtyValid && selectedBatch.qty_received !== parsedQty && (
                <p className="flex items-start gap-1.5 rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-2 text-[11px] text-amber-900">
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    Batch <strong>{selectedBatch.batch_no}</strong> has{' '}
                    <strong>{selectedBatch.qty_received.toLocaleString()}</strong> units while this
                    allocation requests <strong>{parsedQty.toLocaleString()}</strong> units.
                    {selectedBatch.qty_received > parsedQty
                      ? ' Split the batch in Items & Stock if you only want to link partial stock.'
                      : ' Duplicate the Bottles line or allocate more stock to cover the shortfall.'}
                  </span>
                </p>
              )}
            </div>
          )}

          {alloc.source === 'vendor' && (
            <div>
              <label htmlFor="receive-modal-vendor" className="block font-bold text-slate-700 mb-1">
                Supplier
              </label>
              <select
                id="receive-modal-vendor"
                className={inputClass}
                value={vendorId}
                onChange={(e) => setVendorId(e.target.value)}
              >
                <option value="">-- Use Default / Internal Supplier --</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} {s.contact ? `(${s.contact})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className={isService ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-1 sm:grid-cols-2 gap-3'}>
            <div>
              <label htmlFor="receive-modal-qty" className="block font-bold text-slate-700 mb-1">
                {isService ? 'Processed Quantity' : 'Quantity Received'}{' '}
                <span className="text-rose-500">*</span>
              </label>
              <input
                id="receive-modal-qty"
                type="number"
                min={1}
                step="1"
                className={`${inputClass} font-mono font-bold`}
                value={qtyInput}
                onChange={(e) => setQtyInput(e.target.value)}
                onBlur={handleQtyBlur}
                required
              />
            </div>

            {!isService && (
              <div>
                <label htmlFor="receive-modal-loc" className="block font-bold text-slate-700 mb-1">
                  Storage Bay / Location
                </label>
                <input
                  id="receive-modal-loc"
                  type="text"
                  className={inputClass}
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="Raw Stock Bay A"
                />
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <Button type="button" variant="secondary" size="sm" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={submitting}
              disabled={(!isService && !selectedSkuId) || submitting}
              className={
                isService
                  ? 'bg-indigo-600 hover:bg-indigo-700 text-white font-bold'
                  : 'bg-emerald-600 hover:bg-emerald-700 text-white font-bold'
              }
            >
              <Check className="h-4 w-4" />
              {isService
                ? 'Mark Job Done'
                : alloc.source === 'stock'
                ? isBottle
                  ? 'Link Bottle Batch'
                  : 'Verify Stock Allocation'
                : 'Confirm & Inward'}
            </Button>
          </div>
        </form>
      </Modal>

      {showAddSku && (
        <AddItemModal
          isOpen={showAddSku}
          onClose={() => setShowAddSku(false)}
          existingItems={itemsCatalog}
          initialCategory={getCategoryForComponent(alloc.component_name)}
          initialName={(alloc.description || '').trim()}
          disableSuccessToast={true}
          title={`Create & Link SKU for ${alloc.component_name}`}
          submitButtonText="Save & Link SKU"
          hideAddAnother={true}
          zIndexClass="z-[70]"
          onItemCreated={(newItem, allCreated) => {
            const additions = allCreated && allCreated.length > 0 ? allCreated : newItem ? [newItem] : [];
            if (additions.length > 0) {
              onItemsCreated(additions);
            }
            if (newItem) {
              setSelectedSkuId(newItem.id);
              toast.success(`Registered SKU "${newItem.name}" and selected for inwarding.`);
            }
            setShowAddSku(false);
          }}
        />
      )}
    </>
  );
}
