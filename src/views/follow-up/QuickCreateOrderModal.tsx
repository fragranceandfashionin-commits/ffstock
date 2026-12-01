import { useMemo, useState } from 'react';
import { Plus, UserPlus, X } from 'lucide-react';
import { Button, Field, Modal, inputClass } from '@/components/ui';
import { createClient, createProductionOrder } from '@/lib/queries';
import { getErrorMessage } from '@/lib/utils';
import { useToast } from '@/components/Toast';
import type { Client, ProductionOrder } from '@/lib/types/database';

const PRESET_SIZES = ['30ml', '50ml', '100ml', '200ml'];

export type QuickCreateOrderModalProps = {
  isOpen: boolean;
  onClose: () => void;
  clients: Client[];
  canManageClients: boolean;
  onClientCreated: (client: Client) => void;
  onOrderCreated: (order: ProductionOrder) => void;
  onMutationStart: () => void;
  onMutationEnd: () => void;
};

export function QuickCreateOrderModal({
  isOpen,
  onClose,
  clients,
  canManageClients,
  onClientCreated,
  onOrderCreated,
  onMutationStart,
  onMutationEnd,
}: QuickCreateOrderModalProps) {
  const toast = useToast();

  const [clientId, setClientId] = useState('');
  const [productName, setProductName] = useState('');
  const [totalQtyInput, setTotalQtyInput] = useState('');
  const [variants, setVariants] = useState<string[]>([]);
  const [variantInput, setVariantInput] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Inline Quick Add Client
  const [showQuickClient, setShowQuickClient] = useState(false);
  const [newClientName, setNewClientName] = useState('');
  const [newClientCompany, setNewClientCompany] = useState('');
  const [newClientPhone, setNewClientPhone] = useState('');
  const [creatingClient, setCreatingClient] = useState(false);

  // Sort active clients first, then alphabetically
  const sortedClients = useMemo(() => {
    return [...clients].sort((a, b) => {
      if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }, [clients]);

  const addVariant = (val: string) => {
    const clean = val.trim().replace(/,$/, '');
    if (!clean) return;
    setVariants((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
  };

  const handleQuickCreateClient = async () => {
    if (!newClientName.trim()) {
      toast.error('Client name is required.');
      return;
    }
    setCreatingClient(true);
    try {
      const created = await createClient({
        name: newClientName.trim(),
        company_name: newClientCompany.trim() || null,
        phone: newClientPhone.trim() || null,
        status: 'active',
      });
      onClientCreated(created);
      setClientId(created.id);
      setNewClientName('');
      setNewClientCompany('');
      setNewClientPhone('');
      setShowQuickClient(false);
      toast.success(`Client "${created.name}" created.`);
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to create client'));
    } finally {
      setCreatingClient(false);
    }
  };

  const resetForm = () => {
    setClientId('');
    setProductName('');
    setTotalQtyInput('');
    setVariants([]);
    setVariantInput('');
    setDueDate('');
    setNotes('');
    setShowQuickClient(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clientId) {
      toast.error('Please select a client.');
      return;
    }
    if (!productName.trim()) {
      toast.error('Product name is required.');
      return;
    }
    const qty = Number(totalQtyInput);
    if (!Number.isInteger(qty) || qty < 1) {
      toast.error('Total units must be a whole number of at least 1.');
      return;
    }

    setSubmitting(true);
    onMutationStart();
    let createdOrder: ProductionOrder | null = null;
    try {
      createdOrder = await createProductionOrder({
        client_id: clientId,
        product_name: productName.trim(),
        variants,
        total_qty: qty,
        due_date: dueDate || null,
        notes: notes.trim() || null,
      });
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to create production order'));
    } finally {
      onMutationEnd();
      setSubmitting(false);
    }

    if (createdOrder) {
      toast.success(`Order ${createdOrder.order_no} created with 15 follow-up steps.`);
      resetForm();
      onOrderCreated(createdOrder);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Quick Create Order" maxWidthClass="max-w-xl">
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Client Selection */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label
              htmlFor="fu-quick-client"
              className="text-xs font-semibold uppercase tracking-wider text-slate-600"
            >
              Client / Party <span className="text-rose-500 font-bold">*</span>
            </label>
            {canManageClients && (
              <button
                type="button"
                onClick={() => setShowQuickClient((prev) => !prev)}
                className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800 cursor-pointer"
              >
                <UserPlus className="h-3.5 w-3.5" />
                {showQuickClient ? 'Cancel Quick Client' : '+ Quick Add Client'}
              </button>
            )}
          </div>

          <select
            id="fu-quick-client"
            className={inputClass}
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            required
          >
            <option value="">-- Choose Client --</option>
            {sortedClients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.company_name ? ` (${c.company_name})` : ''}
                {c.status !== 'active' ? ' [Inactive]' : ''}
              </option>
            ))}
          </select>

          {showQuickClient && (
            <div className="mt-2.5 rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 space-y-2.5">
              <p className="text-xs font-bold text-indigo-900">New Client Details</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  className={inputClass}
                  placeholder="Client Name *"
                  value={newClientName}
                  onChange={(e) => setNewClientName(e.target.value)}
                />
                <input
                  type="text"
                  className={inputClass}
                  placeholder="Company Name"
                  value={newClientCompany}
                  onChange={(e) => setNewClientCompany(e.target.value)}
                />
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  className={inputClass}
                  placeholder="WhatsApp / Phone"
                  value={newClientPhone}
                  onChange={(e) => setNewClientPhone(e.target.value)}
                />
                <Button
                  type="button"
                  size="sm"
                  loading={creatingClient}
                  onClick={() => void handleQuickCreateClient()}
                  className="shrink-0"
                >
                  Save Client
                </Button>
              </div>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <Field label="Product Name" htmlFor="fu-quick-product" required>
              <input
                id="fu-quick-product"
                type="text"
                className={inputClass}
                placeholder="e.g. Royal Oud EDP"
                value={productName}
                onChange={(e) => setProductName(e.target.value)}
                required
              />
            </Field>
          </div>
          <div>
            <Field label="Total Units" htmlFor="fu-quick-qty" required>
              <input
                id="fu-quick-qty"
                type="number"
                min={1}
                step={1}
                className={inputClass}
                placeholder="e.g. 2000"
                value={totalQtyInput}
                onChange={(e) => setTotalQtyInput(e.target.value)}
                required
              />
            </Field>
          </div>
        </div>

        {/* Variants / Bottle Sizes */}
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-600">
              Bottle Sizes / Variants
            </span>
            <div className="flex items-center gap-1">
              {PRESET_SIZES.map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => addVariant(sz)}
                  className="text-[11px] px-2 py-0.5 rounded bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 text-slate-600 border border-slate-200 transition cursor-pointer"
                >
                  + {sz}
                </button>
              ))}
            </div>
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              className={inputClass}
              placeholder="Type size and press Enter (e.g. 50ml)"
              value={variantInput}
              onChange={(e) => setVariantInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault();
                  addVariant(variantInput);
                  setVariantInput('');
                }
              }}
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                addVariant(variantInput);
                setVariantInput('');
              }}
            >
              Add
            </Button>
          </div>

          {variants.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {variants.map((v) => (
                <span
                  key={v}
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-800 border border-slate-200"
                >
                  {v}
                  <button
                    type="button"
                    onClick={() => setVariants((prev) => prev.filter((item) => item !== v))}
                    className="text-slate-400 hover:text-slate-700 cursor-pointer"
                    aria-label={`Remove ${v}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Target Due Date" htmlFor="fu-quick-due">
            <input
              id="fu-quick-due"
              type="date"
              className={inputClass}
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
            />
          </Field>
          <Field label="Order Notes" htmlFor="fu-quick-notes">
            <input
              id="fu-quick-notes"
              type="text"
              className={inputClass}
              placeholder="Optional order notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </Field>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
          <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" loading={submitting}>
            <Plus className="h-4 w-4" />
            Create Order
          </Button>
        </div>
      </form>
    </Modal>
  );
}
