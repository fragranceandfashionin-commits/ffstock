import { useEffect, useRef, useState } from 'react';
import { Check, Plus } from 'lucide-react';
import { Button, CompactSearchSelect, Modal, type SearchSelectOption } from '@/components/ui';
import { useToast } from '@/components/Toast';
import type { Item, MaterialAllocationWithVendorRelations, Supplier } from '@/lib/types/database';
import { AddItemModal } from '../items/AddItemModal';
import {
  formatPrintingSummary,
  getCategoryForComponent,
  groupItemsByCategory,
  isCoatingComponent,
  isServiceComponent,
} from './orderBomUtils';

export type BulkVendorReceiveModalProps = {
  target: {
    vendor: Supplier;
    items: MaterialAllocationWithVendorRelations[];
  } | null;
  itemsCatalog: Item[];
  onClose: () => void;
  onItemsCreated: (newItems: Item[]) => void;
  onConfirm: (
    vendor: Supplier,
    items: MaterialAllocationWithVendorRelations[],
    skuMappings: Record<string, string>,
    location: string
  ) => Promise<boolean>;
};

export function BulkVendorReceiveModal({
  target,
  itemsCatalog,
  onClose,
  onItemsCreated,
  onConfirm,
}: BulkVendorReceiveModalProps) {
  const toast = useToast();
  const [skuMappings, setSkuMappings] = useState<Record<string, string>>({});
  const [location, setLocation] = useState('Raw Stock Bay A');
  const [submitting, setSubmitting] = useState(false);
  const [skuCreateTarget, setSkuCreateTarget] = useState<MaterialAllocationWithVendorRelations | null>(null);
  const lastTargetKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!target) {
      lastTargetKeyRef.current = null;
      return;
    }
    const targetKey = `${target.vendor.id}:${target.items.map((i) => i.id).join(',')}`;
    if (lastTargetKeyRef.current === targetKey) {
      return;
    }
    lastTargetKeyRef.current = targetKey;
    const initial: Record<string, string> = {};
    for (const item of target.items) {
      if (item.stock_item_id) {
        initial[item.id] = item.stock_item_id;
      } else {
        const match = itemsCatalog.find(
          (i) => i.name.toLowerCase() === (item.description || item.component_name).toLowerCase()
        );
        if (match) initial[item.id] = match.id;
      }
    }
    setSkuMappings(initial);
    setLocation('Raw Stock Bay A');
    setSubmitting(false);
    setSkuCreateTarget(null);
  }, [target, itemsCatalog]);

  if (!target) return null;

  const { vendor, items } = target;

  const handleConfirm = async () => {
    const blockedCoating = items.find((item) => isCoatingComponent(item.component_name));
    if (blockedCoating) {
      toast.error(
        `"${blockedCoating.component_name}" must be processed via Send to Coloring / Receive Coated to keep Outward stock in sync.`
      );
      return;
    }

    const missingSku = items.find((item) => {
      const isService = isServiceComponent(item.component_name);
      return !isService && !skuMappings[item.id];
    });

    if (missingSku) {
      toast.error(
        `Please select or create a warehouse SKU for "${missingSku.component_name}" (${missingSku.order?.order_no || ''})`
      );
      return;
    }

    setSubmitting(true);
    try {
      const ok = await onConfirm(vendor, items, skuMappings, location.trim() || 'Raw Stock Bay A');
      if (ok) onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const physicalCount = items.filter((i) => !isServiceComponent(i.component_name)).length;
  const serviceCount = items.length - physicalCount;
  const hasPhysicalItems = physicalCount > 0;

  return (
    <>
      <Modal
        isOpen={Boolean(target)}
        onClose={onClose}
        loading={submitting}
        title={`Bulk Intake Verification: ${vendor.name}`}
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs">
            <span className="text-slate-600">
              {hasPhysicalItems ? (
                <>
                  Verify warehouse SKU mappings for{' '}
                  <strong className="text-slate-900">{items.length}</strong> incoming component(s).
                </>
              ) : (
                <>
                  Verify finishing job completion for{' '}
                  <strong className="text-slate-900">{items.length}</strong> finishing stage(s) — no stock inwarding.
                </>
              )}
            </span>
            {hasPhysicalItems && (
              <div className="flex items-center gap-2">
                <label htmlFor="bulk-intake-bay" className="font-semibold text-slate-700 shrink-0">
                  Receiving Bay:
                </label>
                <input
                  id="bulk-intake-bay"
                  type="text"
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs w-40"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="Raw Stock Bay A"
                />
              </div>
            )}
          </div>

          <div className="max-h-[420px] overflow-y-auto space-y-2.5 pr-1">
            {items.map((item) => {
              const isService = isServiceComponent(item.component_name);
              const currentSkuId = skuMappings[item.id] || '';
              const hasSku = isService || Boolean(currentSkuId);

              return (
                <div
                  key={item.id}
                  className={`p-3 rounded-xl border transition ${
                    !hasSku ? 'border-amber-300 bg-amber-50/50' : 'border-slate-200 bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="font-mono text-xs font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded">
                        {item.order?.order_no}
                      </span>
                      <span className="text-xs font-bold text-slate-900">
                        {item.component_name}
                      </span>
                      {(formatPrintingSummary(item.printing_details) || item.description) && (
                        <span className="text-xs text-slate-500 truncate">
                          ({[formatPrintingSummary(item.printing_details), item.description].filter(Boolean).join(' • ')})
                        </span>
                      )}
                    </div>
                    <span className="text-xs font-mono font-semibold text-slate-700 shrink-0">
                      {(item.qty || item.order?.total_qty || 1).toLocaleString()} units
                    </span>
                  </div>

                  {isService ? (
                    <div className="inline-flex items-center gap-1 text-[11px] text-indigo-700 font-medium">
                      <Check className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        Finishing Stage — uses order&apos;s inwarded bottles (No duplicate stock inward)
                      </span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 mt-1">
                      <CompactSearchSelect
                        className="flex-1 min-w-0"
                        size="sm"
                        hasError={!currentSkuId}
                        ariaLabel={`Warehouse SKU for ${item.component_name}`}
                        value={currentSkuId}
                        emptyOptionLabel="-- Select Catalog SKU * --"
                        placeholder="-- Select Catalog SKU * --"
                        searchPlaceholder="Search SKU name, color, category..."
                        onCreateNew={{
                          label: '+ Create New SKU...',
                          onClick: () => setSkuCreateTarget(item),
                        }}
                        options={(() => {
                          const { expectedCategory, suggested, others } = groupItemsByCategory(
                            itemsCatalog,
                            item.component_name
                          );
                          const fmt = (i: Item, group?: string): SearchSelectOption => ({
                            value: i.id,
                            label: `${i.name}${i.color ? ` [${i.color}]` : ''}`,
                            sublabel: i.category || 'General',
                            group,
                            title: `${i.name}${i.color ? ` [${i.color}]` : ''} (${i.category || 'General'})`,
                          });
                          if (suggested.length === 0) {
                            return itemsCatalog.map((i) => fmt(i));
                          }
                          return [
                            ...suggested.map((i) => fmt(i, `Suggested (${expectedCategory})`)),
                            ...others.map((i) => fmt(i, 'All Other SKUs')),
                          ];
                        })()}
                        onChange={(val) =>
                          setSkuMappings((prev) => ({ ...prev, [item.id]: val }))
                        }
                      />

                      <button
                        type="button"
                        onClick={() => setSkuCreateTarget(item)}
                        className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-indigo-700 hover:bg-indigo-50 hover:border-indigo-300 cursor-pointer min-h-[40px] lg:min-h-[34px]"
                        title={`Create new SKU for ${item.component_name}`}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        New SKU
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-slate-600">
              {physicalCount > 0 && serviceCount > 0
                ? `${physicalCount} physical inward(s) + ${serviceCount} finishing job(s)`
                : physicalCount > 0
                ? `${physicalCount} physical item(s) to inward into factory inventory`
                : `${serviceCount} finishing job(s) to mark done (uses order bottles — no stock inward)`}
            </span>
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={onClose} disabled={submitting}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                loading={submitting}
                onClick={() => void handleConfirm()}
                className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold"
              >
                <Check className="h-4 w-4" />
                {hasPhysicalItems ? 'Confirm & Inward All' : 'Mark All Jobs Done'}
              </Button>
            </div>
          </div>
        </div>
      </Modal>

      {skuCreateTarget && (
        <AddItemModal
          isOpen={Boolean(skuCreateTarget)}
          onClose={() => setSkuCreateTarget(null)}
          existingItems={itemsCatalog}
          initialCategory={getCategoryForComponent(skuCreateTarget.component_name)}
          initialName={(skuCreateTarget.description || '').trim()}
          disableSuccessToast={true}
          title={`Create & Link SKU for ${skuCreateTarget.component_name}`}
          submitButtonText="Save & Link SKU"
          hideAddAnother={true}
          zIndexClass="z-[70]"
          onItemCreated={(newItem, allCreated) => {
            const additions = allCreated && allCreated.length > 0 ? allCreated : newItem ? [newItem] : [];
            if (additions.length > 0) {
              onItemsCreated(additions);
            }
            if (newItem) {
              setSkuMappings((prev) => ({ ...prev, [skuCreateTarget.id]: newItem.id }));
              toast.success(`Registered SKU "${newItem.name}" and mapped to ${skuCreateTarget.component_name}.`);
            }
            setSkuCreateTarget(null);
          }}
        />
      )}
    </>
  );
}
