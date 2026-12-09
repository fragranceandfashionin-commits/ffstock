import { Check, X } from 'lucide-react';
import { Button, Field, Modal, inputClass } from '@/components/ui';
import type { UnifiedProductionOrder } from '@/lib/types/database';
import { classNames } from '@/lib/utils';
import { PRESET_SIZES, commitVariantTokens } from './orderBomUtils';

export type EditOrderModalProps = {
  order: UnifiedProductionOrder | null;
  onClose: () => void;
  savingEdit: boolean;
  productName: string;
  onProductNameChange: (val: string) => void;
  totalQty: number | '';
  onTotalQtyChange: (val: number | '') => void;
  orderDate: string;
  onOrderDateChange: (val: string) => void;
  dueDate: string;
  onDueDateChange: (val: string) => void;
  variants: string[];
  onVariantsChange: React.Dispatch<React.SetStateAction<string[]>>;
  variantInput: string;
  onVariantInputChange: (val: string) => void;
  notes: string;
  onNotesChange: (val: string) => void;
  syncPendingBomQty: boolean;
  onSyncPendingBomQtyChange: (checked: boolean) => void;
  onSubmit: (e: React.FormEvent) => void;
};

export function EditOrderModal({
  order,
  onClose,
  savingEdit,
  productName,
  onProductNameChange,
  totalQty,
  onTotalQtyChange,
  orderDate,
  onOrderDateChange,
  dueDate,
  onDueDateChange,
  variants,
  onVariantsChange,
  variantInput,
  onVariantInputChange,
  notes,
  onNotesChange,
  syncPendingBomQty,
  onSyncPendingBomQtyChange,
  onSubmit,
}: EditOrderModalProps) {
  return (
    <Modal
      isOpen={Boolean(order)}
      onClose={onClose}
      loading={savingEdit}
      title={order ? `Edit Order ${order.order_no}` : 'Edit Order'}
      maxWidthClass="max-w-lg"
    >
      {order && (
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-600">
            Client: <strong className="text-slate-900">{order.client?.name || 'Client'}</strong>
            <span className="mx-1.5 text-slate-400">&bull;</span>
            Editing header preserves individual material quantities.
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <Field label="Product Name" required>
                <input
                  type="text"
                  className={inputClass}
                  value={productName}
                  onChange={(e) => onProductNameChange(e.target.value)}
                  required
                />
              </Field>
            </div>
            <Field label="Total Units" required>
              <input
                type="number"
                min="1"
                step="1"
                className={inputClass}
                value={totalQty}
                onChange={(e) =>
                  onTotalQtyChange(e.target.value ? parseInt(e.target.value, 10) : '')
                }
                required
              />
            </Field>
          </div>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
              <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                Bottle Sizes / Variants
              </label>
              <div className="flex flex-wrap items-center gap-1">
                {PRESET_SIZES.map((sz) => {
                  const isSelected = variants.includes(sz);
                  return (
                    <button
                      key={sz}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() =>
                        onVariantsChange((prev) =>
                          prev.includes(sz) ? prev.filter((v) => v !== sz) : [...prev, sz]
                        )
                      }
                      className={classNames(
                        'inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded border transition cursor-pointer',
                        isSelected
                          ? 'bg-indigo-600 text-white border-indigo-600 font-semibold'
                          : 'bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 text-slate-600 border-slate-200'
                      )}
                    >
                      {isSelected ? <Check className="h-3 w-3" /> : <span>+</span>}
                      <span>{sz}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                className={inputClass}
                placeholder="Type variant and press Enter or comma"
                value={variantInput}
                onChange={(e) => onVariantInputChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ',') {
                    e.preventDefault();
                    onVariantsChange((prev) => commitVariantTokens(prev, variantInput));
                    onVariantInputChange('');
                  }
                }}
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  onVariantsChange((prev) => commitVariantTokens(prev, variantInput));
                  onVariantInputChange('');
                }}
              >
                Add
              </Button>
            </div>
            {variants.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-2">
                {variants.map((v) => (
                  <span
                    key={v}
                    className="inline-flex items-center gap-1 text-xs font-semibold bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded-lg border border-indigo-200"
                  >
                    {v}
                    <button
                      type="button"
                      aria-label={`Remove variant ${v}`}
                      onClick={() =>
                        onVariantsChange((prev) => prev.filter((vr) => vr !== v))
                      }
                      className="hover:text-rose-600 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Order Date" htmlFor="edit-order-date" required>
              <input
                id="edit-order-date"
                type="date"
                required
                className={inputClass}
                value={orderDate}
                onChange={(e) => onOrderDateChange(e.target.value)}
              />
            </Field>
            <Field label="Target Due Date" htmlFor="edit-due-date">
              <input
                id="edit-due-date"
                type="date"
                min={orderDate || undefined}
                className={inputClass}
                value={dueDate}
                onChange={(e) => onDueDateChange(e.target.value)}
              />
            </Field>
          </div>

          <Field label="Production Notes" htmlFor="edit-order-notes">
            <input
              id="edit-order-notes"
              type="text"
              className={inputClass}
              placeholder="Packaging guidelines, special bottling..."
              value={notes}
              onChange={(e) => onNotesChange(e.target.value)}
            />
          </Field>

          <label className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={syncPendingBomQty}
              onChange={(e) => onSyncPendingBomQtyChange(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-indigo-600"
            />
            <span>
              <strong className="text-slate-900">Sync pending material quantities</strong> to the
              updated Total Units (already-received material rows remain untouched)
            </span>
          </label>

          <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={savingEdit}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={savingEdit}>
              Save Changes
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
