import { useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, Plus, Trash2, UserPlus, X } from 'lucide-react';
import {
  Button,
  CompactSearchSelect,
  ConfirmModal,
  Field,
  Modal,
  inputClass,
  type SearchSelectOption,
} from '@/components/ui';
import type { Client } from '@/lib/types/database';
import { classNames, getTodayDateString } from '@/lib/utils';
import {
  DEFAULT_TARGET_DUE_DATE_OFFSET_DAYS,
  PRESET_SIZES,
  getDefaultDueDateFromOrderDate,
  type BatchOrderLineDraft,
} from './orderBomUtils';

export type CreateOrderBatchModalProps = {
  isOpen: boolean;
  onClose: () => void;
  creatingBatch: boolean;
  batchProgress: { current: number; total: number } | null;
  batchClientId: string;
  onBatchClientIdChange: (clientId: string) => void;
  batchItems: BatchOrderLineDraft[];
  onBatchItemsChange: React.Dispatch<React.SetStateAction<BatchOrderLineDraft[]>>;
  createEmptyLine: () => BatchOrderLineDraft;
  onCommitVariants: (idx: number) => void;
  onResetForm: () => void;
  onSubmit: (e: React.FormEvent) => void;
  clients: Client[];
  canManageClients: boolean;
  onOpenQuickClient: () => void;
};

export function CreateOrderBatchModal({
  isOpen,
  onClose,
  creatingBatch,
  batchProgress,
  batchClientId,
  onBatchClientIdChange,
  batchItems,
  onBatchItemsChange,
  createEmptyLine,
  onCommitVariants,
  onResetForm,
  onSubmit,
  clients,
  canManageClients,
  onOpenQuickClient,
}: CreateOrderBatchModalProps) {
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const productInputRefs = useRef<Map<string, HTMLInputElement>>(new Map());

  const clientOptions = useMemo<SearchSelectOption[]>(
    () =>
      clients.map((c) => ({
        value: c.id,
        label: `${c.name}${c.company_name ? ` (${c.company_name})` : ''}${
          c.status === 'inactive' ? ' [Inactive]' : ''
        }`,
        sublabel: c.phone || c.email || undefined,
        title: `${c.name}${c.company_name ? ` (${c.company_name})` : ''}`,
      })),
    [clients]
  );

  const todayDate = getTodayDateString();
  const defaultDueDate = getDefaultDueDateFromOrderDate(todayDate);
  const hasDirtyLines =
    batchItems.length > 1 ||
    batchItems.some(
      (it) =>
        it.product_name.trim() ||
        it.total_qty !== '' ||
        it.variants.length > 0 ||
        it.variantInput.trim() ||
        it.order_date !== todayDate ||
        it.due_date !== defaultDueDate ||
        it.notes.trim()
    );

  const handleAddLine = () => {
    const newLine = createEmptyLine();
    onBatchItemsChange((prev) => [...prev, newLine]);
    window.requestAnimationFrame(() => {
      const inputEl = productInputRefs.current.get(newLine.tempId);
      if (inputEl) {
        inputEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        inputEl.focus();
      }
    });
  };

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        loading={creatingBatch}
        title={
          batchItems.length === 1
            ? 'Create Production Order'
            : `Create ${batchItems.length} Production Orders`
        }
        maxWidthClass="max-w-4xl"
      >
        <p className="text-xs text-slate-500 -mt-2 mb-4">
          Configure one or more product orders under a single client. Each order automatically
          creates material rows and follow-up steps.
        </p>

        <form onSubmit={onSubmit} className="space-y-4">
          <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <label
                htmlFor="batch-client-select"
                className="text-xs font-bold text-slate-700 uppercase tracking-wider"
              >
                Select Client <span className="text-rose-500">*</span>
              </label>
              {canManageClients && (
                <button
                  type="button"
                  className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 flex items-center gap-1 hover:underline cursor-pointer min-h-[40px] sm:min-h-0"
                  onClick={onOpenQuickClient}
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  + Quick Add Client
                </button>
              )}
            </div>
            <CompactSearchSelect
              id="batch-client-select"
              ariaLabel="Select Client"
              size="md"
              value={batchClientId}
              options={clientOptions}
              emptyOptionLabel="-- Choose Client --"
              placeholder="-- Choose Client --"
              searchPlaceholder="Search client or brand name..."
              onCreateNew={
                canManageClients
                  ? { label: '+ Quick Add Client...', onClick: onOpenQuickClient }
                  : undefined
              }
              onChange={onBatchClientIdChange}
            />
          </div>

          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                Order Batch Lines ({batchItems.length})
              </h4>
              <div className="flex items-center gap-3">
                <span className="text-xs text-slate-500">
                  Each line creates an order with materials &amp; follow-up checkpoints
                </span>
                {hasDirtyLines && (
                  <button
                    type="button"
                    disabled={creatingBatch}
                    onClick={() => setConfirmResetOpen(true)}
                    className="text-xs font-semibold text-slate-500 hover:text-rose-600 hover:underline cursor-pointer disabled:opacity-50"
                  >
                    Reset Form
                  </button>
                )}
              </div>
            </div>

            {batchItems.map((item, idx) => (
              <div
                key={item.tempId}
                className="bg-white p-4 rounded-xl border border-slate-200/90 shadow-2xs space-y-3"
              >
                <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 px-2.5 py-0.5 rounded-lg">
                      Line #{idx + 1}
                    </span>
                    {item.error && (
                      <span className="inline-flex items-center gap-1 text-xs text-rose-600 font-semibold bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-md">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        {item.error}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        const next = [...batchItems];
                        next.splice(idx + 1, 0, {
                          ...item,
                          tempId: crypto.randomUUID(),
                          variants: [...item.variants],
                          variantInput: '',
                          status: 'idle',
                          error: undefined,
                        });
                        onBatchItemsChange(next);
                      }}
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Duplicate
                    </Button>
                    {batchItems.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-rose-600 hover:text-rose-700 hover:bg-rose-50"
                        onClick={() =>
                          onBatchItemsChange(batchItems.filter((_, i) => i !== idx))
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Remove
                      </Button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="md:col-span-2">
                    <Field label="Product Name" required>
                      <input
                        ref={(el) => {
                          if (el) productInputRefs.current.set(item.tempId, el);
                          else productInputRefs.current.delete(item.tempId);
                        }}
                        type="text"
                        className={inputClass}
                        placeholder="e.g. Royal Oud Extrait de Parfum"
                        value={item.product_name}
                        onChange={(e) =>
                          onBatchItemsChange((prev) =>
                            prev.map((it, i) =>
                              i === idx ? { ...it, product_name: e.target.value } : it
                            )
                          )
                        }
                        required
                      />
                    </Field>
                  </div>

                  <div>
                    <Field label="Total Units" required>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        className={inputClass}
                        placeholder="e.g. 5000"
                        value={item.total_qty}
                        onChange={(e) =>
                          onBatchItemsChange((prev) =>
                            prev.map((it, i) =>
                              i === idx
                                ? {
                                    ...it,
                                    total_qty: e.target.value
                                      ? parseInt(e.target.value, 10)
                                      : '',
                                  }
                                : it
                            )
                          )
                        }
                        required
                      />
                    </Field>
                  </div>
                </div>

                <div>
                  <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                    <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                      Bottle Sizes / Variants
                    </label>
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-[11px] text-slate-400">Quick Toggle:</span>
                      {PRESET_SIZES.map((sz) => {
                        const isSelected = item.variants.includes(sz);
                        return (
                          <button
                            key={sz}
                            type="button"
                            aria-pressed={isSelected}
                            onClick={() =>
                              onBatchItemsChange((prev) =>
                                prev.map((it, i) => {
                                  if (i !== idx) return it;
                                  return {
                                    ...it,
                                    variants: it.variants.includes(sz)
                                      ? it.variants.filter((v) => v !== sz)
                                      : [...it.variants, sz],
                                  };
                                })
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
                      placeholder="Type variant and press Enter or comma (e.g. 30ml, 50ml)"
                      value={item.variantInput}
                      onChange={(e) =>
                        onBatchItemsChange((prev) =>
                          prev.map((it, i) =>
                            i === idx ? { ...it, variantInput: e.target.value } : it
                          )
                        )
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ',') {
                          e.preventDefault();
                          onCommitVariants(idx);
                        }
                      }}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => onCommitVariants(idx)}
                    >
                      Add
                    </Button>
                  </div>

                  {item.variants.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {item.variants.map((v) => (
                        <span
                          key={v}
                          className="inline-flex items-center gap-1 text-xs font-semibold bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded-lg border border-indigo-200"
                        >
                          {v}
                          <button
                            type="button"
                            aria-label={`Remove variant ${v}`}
                            onClick={() =>
                              onBatchItemsChange((prev) =>
                                prev.map((it, i) =>
                                  i === idx
                                    ? {
                                        ...it,
                                        variants: it.variants.filter((vr) => vr !== v),
                                      }
                                    : it
                                )
                              )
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

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <Field
                      label="Order Date"
                      htmlFor={`batch-order-date-${item.tempId}`}
                      required
                    >
                      <input
                        id={`batch-order-date-${item.tempId}`}
                        type="date"
                        required
                        className={inputClass}
                        value={item.order_date}
                        onChange={(e) => {
                          const nextOrderDate = e.target.value;
                          onBatchItemsChange((prev) =>
                            prev.map((it, i) => {
                              if (i !== idx) return it;
                              const prevDefaultDueDate = getDefaultDueDateFromOrderDate(
                                it.order_date
                              );
                              const shouldSyncDueDate =
                                !it.due_date || it.due_date === prevDefaultDueDate;
                              const nextDefaultDueDate =
                                getDefaultDueDateFromOrderDate(nextOrderDate);
                              return {
                                ...it,
                                order_date: nextOrderDate,
                                due_date: shouldSyncDueDate ? nextDefaultDueDate : it.due_date,
                              };
                            })
                          );
                        }}
                      />
                    </Field>
                    {item.order_date === todayDate && (
                      <p className="mt-1 text-[11px] font-medium text-emerald-700">
                        Auto-filled (Today)
                      </p>
                    )}
                  </div>
                  <div>
                    <Field
                      label="Target Due Date"
                      htmlFor={`batch-due-date-${item.tempId}`}
                      required
                    >
                      <input
                        id={`batch-due-date-${item.tempId}`}
                        type="date"
                        required
                        min={item.order_date || undefined}
                        className={inputClass}
                        value={item.due_date}
                        onChange={(e) =>
                          onBatchItemsChange((prev) =>
                            prev.map((it, i) =>
                              i === idx ? { ...it, due_date: e.target.value } : it
                            )
                          )
                        }
                      />
                    </Field>
                    {(() => {
                      const lineDefaultDueDate = getDefaultDueDateFromOrderDate(item.order_date);
                      return (
                        lineDefaultDueDate &&
                        item.due_date === lineDefaultDueDate && (
                          <p className="mt-1 text-[11px] font-medium text-emerald-700">
                            Auto-filled (+{DEFAULT_TARGET_DUE_DATE_OFFSET_DAYS} days)
                          </p>
                        )
                      );
                    })()}
                  </div>
                  <Field label="Production Notes" htmlFor={`batch-notes-${item.tempId}`}>
                    <input
                      id={`batch-notes-${item.tempId}`}
                      type="text"
                      className={inputClass}
                      placeholder="Packaging guidelines, special bottling..."
                      value={item.notes}
                      onChange={(e) =>
                        onBatchItemsChange((prev) =>
                          prev.map((it, i) =>
                            i === idx ? { ...it, notes: e.target.value } : it
                          )
                        )
                      }
                    />
                  </Field>
                </div>
              </div>
            ))}

            <button
              type="button"
              onClick={handleAddLine}
              className="w-full py-3 border-2 border-dashed border-indigo-200 hover:border-indigo-400 bg-white hover:bg-indigo-50/50 text-indigo-700 font-semibold rounded-xl text-sm flex items-center justify-center gap-2 transition cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              + Add Another Order Line
            </button>
          </div>

          {/* Sticky Modal Summary & Submit Footer */}
          <div className="sticky -bottom-4 sm:-bottom-6 z-10 pt-3 pb-1 border-t border-slate-200 bg-white/95 backdrop-blur-xs flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="text-xs text-slate-600">
              <span className="font-bold text-slate-800">
                {batchItems.length} Order{batchItems.length > 1 ? 's' : ''}
              </span>{' '}
              to Create &bull; Total Volume:{' '}
              <span className="font-mono font-bold text-slate-900">
                {batchItems
                  .reduce(
                    (acc, itm) =>
                      acc +
                      (typeof itm.total_qty === 'number' && Number.isFinite(itm.total_qty)
                        ? itm.total_qty
                        : 0),
                    0
                  )
                  .toLocaleString()}
              </span>{' '}
              Units
            </div>

            <div className="flex items-center gap-2.5 w-full sm:w-auto justify-end">
              <Button
                type="button"
                variant="secondary"
                onClick={onClose}
                disabled={creatingBatch}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={creatingBatch}>
                {creatingBatch && batchProgress
                  ? `Creating Order ${batchProgress.current} of ${batchProgress.total}...`
                  : batchItems.length === 1
                  ? 'Create Production Order'
                  : `Create ${batchItems.length} Production Orders`}
              </Button>
            </div>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        isOpen={confirmResetOpen}
        onClose={() => setConfirmResetOpen(false)}
        onConfirm={() => {
          setConfirmResetOpen(false);
          onResetForm();
        }}
        title="Reset Order Draft Form?"
        message="This will clear all entered product lines, quantities, variants, and notes in this modal."
        confirmText="Yes, Reset Form"
        variant="warning"
        zIndexClass="z-[70]"
      />
    </>
  );
}
