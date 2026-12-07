import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Droplets, Plus, Save, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui';
import type {
  Item,
  OrderBatchDetail,
  OrderBatchDetailVariant,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { classNames, formatDate } from '@/lib/utils';
import { PRESET_SIZES } from './orderBomUtils';
import { sortBatchDetails } from './orderContextualSections';

export type BatchDetailsPanelProps = {
  order: UnifiedProductionOrder;
  items: Item[];
  isReadOnly: boolean;
  onAddBatchDetail: (
    orderId: string,
    payload: {
      fragrance_name: string;
      party_name?: string | null;
      variants: OrderBatchDetailVariant[];
    }
  ) => Promise<boolean>;
  onUpdateBatchDetail: (
    orderId: string,
    batchDetailId: string,
    patch: Partial<Pick<OrderBatchDetail, 'fragrance_name' | 'party_name' | 'variants'>>
  ) => Promise<boolean>;
  onDeleteBatchDetail: (orderId: string, batchDetailId: string) => Promise<boolean>;
};

type DraftVariantInput = {
  key: string;
  variant: string;
  qty: string;
};

type NewFragranceDraft = {
  tempId: string;
  fragrance_name: string;
  party_name: string;
  variants: DraftVariantInput[];
  error: string | null;
  saving: boolean;
};

function makeDraftVariantKey(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `var-${Math.random().toString(36).slice(2, 10)}`;
}

function validateVariantsList(
  rows: DraftVariantInput[]
): { ok: true; variants: OrderBatchDetailVariant[] } | { ok: false; error: string } {
  if (rows.length === 0) {
    return { ok: false, error: 'Add at least one variant and quantity row.' };
  }

  const seen = new Set<string>();
  const normalized: OrderBatchDetailVariant[] = [];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const variant = row.variant.trim();
    if (!variant) {
      return { ok: false, error: `Variant row #${i + 1}: enter a variant or size (e.g. 50ml).` };
    }
    if (variant.length > 60) {
      return { ok: false, error: `Variant "${variant}" cannot exceed 60 characters.` };
    }
    const lower = variant.toLowerCase();
    if (seen.has(lower)) {
      return { ok: false, error: `Duplicate variant "${variant}" inside the same fragrance.` };
    }
    seen.add(lower);

    const parsedQty = Number(row.qty);
    if (!row.qty.trim() || !Number.isInteger(parsedQty) || parsedQty < 1) {
      return { ok: false, error: `Variant "${variant}": quantity must be a whole number of at least 1.` };
    }

    normalized.push({ variant, qty: parsedQty });
  }

  return { ok: true, variants: normalized };
}

function toDraftVariantInputs(variants: OrderBatchDetailVariant[]): DraftVariantInput[] {
  if (!variants || variants.length === 0) {
    return [{ key: makeDraftVariantKey(), variant: '', qty: '' }];
  }
  return variants.map((v) => ({
    key: makeDraftVariantKey(),
    variant: v.variant,
    qty: String(v.qty),
  }));
}

function serializeVariants(variants: OrderBatchDetailVariant[]): string {
  return JSON.stringify(variants.map((v) => ({ variant: v.variant.trim(), qty: Number(v.qty) })));
}

type PersistedBatchCardProps = {
  orderId: string;
  index: number;
  row: OrderBatchDetail;
  datalistId: string;
  quickSizeOptions: string[];
  isReadOnly: boolean;
  onUpdateBatchDetail: BatchDetailsPanelProps['onUpdateBatchDetail'];
  onDeleteBatchDetail: BatchDetailsPanelProps['onDeleteBatchDetail'];
};

function PersistedBatchCard({
  orderId,
  index,
  row,
  datalistId,
  quickSizeOptions,
  isReadOnly,
  onUpdateBatchDetail,
  onDeleteBatchDetail,
}: PersistedBatchCardProps) {
  const savedFragrance = row.fragrance_name ?? '';
  const savedParty = row.party_name ?? '';
  const savedVariants = useMemo(() => row.variants ?? [], [row.variants]);
  const savedVariantsKey = serializeVariants(savedVariants);

  const [draftFragrance, setDraftFragrance] = useState(savedFragrance);
  const [draftParty, setDraftParty] = useState(savedParty);
  const [draftVariants, setDraftVariants] = useState<DraftVariantInput[]>(() =>
    toDraftVariantInputs(savedVariants)
  );
  const [variantError, setVariantError] = useState<string | null>(null);
  const [fragranceError, setFragranceError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const focusedFieldRef = useRef<'fragrance' | 'party' | 'variants' | null>(null);
  const skipBlurRef = useRef(false);
  const savedTimerRef = useRef<number | null>(null);
  const lastSyncedRef = useRef({
    fragrance: savedFragrance,
    party: savedParty,
    variantsKey: savedVariantsKey,
  });

  const latestRef = useRef({
    draftFragrance,
    draftParty,
    draftVariants,
    row,
    orderId,
    isReadOnly,
    onUpdateBatchDetail,
  });
  latestRef.current = {
    draftFragrance,
    draftParty,
    draftVariants,
    row,
    orderId,
    isReadOnly,
    onUpdateBatchDetail,
  };

  useEffect(() => {
    const synced = lastSyncedRef.current;
    return () => {
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
      const cur = latestRef.current;
      if (cur.isReadOnly) return;

      const patch: Partial<Pick<OrderBatchDetail, 'fragrance_name' | 'party_name' | 'variants'>> = {};
      const trimmedFrag = cur.draftFragrance.trim();
      if (trimmedFrag && trimmedFrag.length <= 120 && trimmedFrag !== synced.fragrance) {
        patch.fragrance_name = trimmedFrag;
      }
      const trimmedParty = cur.draftParty.trim();
      if (trimmedParty.length <= 120 && trimmedParty !== synced.party) {
        patch.party_name = trimmedParty || null;
      }
      const validated = validateVariantsList(cur.draftVariants);
      if (validated.ok && serializeVariants(validated.variants) !== synced.variantsKey) {
        patch.variants = validated.variants;
      }
      if (Object.keys(patch).length > 0) {
        void cur.onUpdateBatchDetail(cur.orderId, cur.row.id, patch);
      }
    };
  }, []);

  useEffect(() => {
    if (
      focusedFieldRef.current !== 'fragrance' &&
      draftFragrance === lastSyncedRef.current.fragrance &&
      savedFragrance !== lastSyncedRef.current.fragrance
    ) {
      lastSyncedRef.current.fragrance = savedFragrance;
      setDraftFragrance(savedFragrance);
    }
  }, [savedFragrance, draftFragrance]);

  useEffect(() => {
    if (
      focusedFieldRef.current !== 'party' &&
      draftParty === lastSyncedRef.current.party &&
      savedParty !== lastSyncedRef.current.party
    ) {
      lastSyncedRef.current.party = savedParty;
      setDraftParty(savedParty);
    }
  }, [savedParty, draftParty]);

  useEffect(() => {
    const currentValidation = validateVariantsList(draftVariants);
    const currentKey = currentValidation.ok ? serializeVariants(currentValidation.variants) : '';
    if (
      focusedFieldRef.current !== 'variants' &&
      currentKey === lastSyncedRef.current.variantsKey &&
      savedVariantsKey !== lastSyncedRef.current.variantsKey
    ) {
      lastSyncedRef.current.variantsKey = savedVariantsKey;
      setDraftVariants(toDraftVariantInputs(savedVariants));
    }
  }, [savedVariants, savedVariantsKey, draftVariants]);

  const markSaved = () => {
    setJustSaved(true);
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current);
    }
    savedTimerRef.current = window.setTimeout(() => {
      setJustSaved(false);
    }, 1800);
  };

  const commitFragrance = async () => {
    focusedFieldRef.current = null;
    if (isReadOnly) return;
    const trimmed = draftFragrance.trim();
    if (!trimmed) {
      setFragranceError('Fragrance name is required.');
      return;
    }
    if (trimmed.length > 120) {
      setFragranceError('Fragrance name cannot exceed 120 characters.');
      return;
    }
    setFragranceError(null);
    if (trimmed === row.fragrance_name) {
      if (draftFragrance !== trimmed) setDraftFragrance(trimmed);
      lastSyncedRef.current.fragrance = trimmed;
      return;
    }
    setSaving(true);
    const ok = await onUpdateBatchDetail(orderId, row.id, { fragrance_name: trimmed });
    setSaving(false);
    if (ok) {
      lastSyncedRef.current.fragrance = trimmed;
      setDraftFragrance(trimmed);
      markSaved();
    }
  };

  const commitParty = async () => {
    focusedFieldRef.current = null;
    if (isReadOnly) return;
    const trimmed = draftParty.trim();
    if (trimmed.length > 120) {
      return;
    }
    if (trimmed === (row.party_name ?? '')) {
      if (draftParty !== trimmed) setDraftParty(trimmed);
      lastSyncedRef.current.party = trimmed;
      return;
    }
    setSaving(true);
    const ok = await onUpdateBatchDetail(orderId, row.id, { party_name: trimmed || null });
    setSaving(false);
    if (ok) {
      lastSyncedRef.current.party = trimmed;
      setDraftParty(trimmed);
      markSaved();
    }
  };

  const commitVariants = async (nextVariants: DraftVariantInput[] = draftVariants) => {
    focusedFieldRef.current = null;
    if (isReadOnly) return;
    const validation = validateVariantsList(nextVariants);
    if (!validation.ok) {
      setVariantError(validation.error);
      return;
    }
    setVariantError(null);
    const nextKey = serializeVariants(validation.variants);
    if (nextKey === lastSyncedRef.current.variantsKey) {
      return;
    }
    setSaving(true);
    const ok = await onUpdateBatchDetail(orderId, row.id, { variants: validation.variants });
    setSaving(false);
    if (ok) {
      lastSyncedRef.current.variantsKey = nextKey;
      setDraftVariants(toDraftVariantInputs(validation.variants));
      markSaved();
    }
  };

  const hasUnsavedVariants = (() => {
    const check = validateVariantsList(draftVariants);
    if (!check.ok) return true;
    return serializeVariants(check.variants) !== lastSyncedRef.current.variantsKey;
  })();

  const liveTotal = draftVariants.reduce((sum, v) => {
    const n = Number(v.qty);
    return sum + (Number.isInteger(n) && n > 0 ? n : 0);
  }, 0);

  return (
    <div className="rounded-xl border border-indigo-200/80 bg-white p-3.5 shadow-2xs space-y-2.5">
      {/* Row 1: Fragrance Name */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-2 items-center">
        <div className="lg:col-span-2 flex items-center gap-2">
          <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-indigo-50 text-[10px] font-bold text-indigo-700 border border-indigo-200">
            {index + 1}
          </span>
          <label
            htmlFor={`bd-frag-${row.id}`}
            className="text-[11px] font-bold uppercase tracking-wider text-slate-600"
          >
            Fragrance
          </label>
        </div>
        <div className="lg:col-span-9">
          <input
            id={`bd-frag-${row.id}`}
            type="text"
            list={datalistId}
            maxLength={120}
            disabled={isReadOnly}
            value={draftFragrance}
            aria-label={`Fragrance name #${index + 1}`}
            placeholder="e.g. Royal Oud Extrait"
            onFocus={() => {
              focusedFieldRef.current = 'fragrance';
            }}
            onChange={(e) => {
              setJustSaved(false);
              setFragranceError(null);
              setDraftFragrance(e.target.value);
            }}
            onBlur={() => {
              if (skipBlurRef.current) {
                skipBlurRef.current = false;
                focusedFieldRef.current = null;
                return;
              }
              void commitFragrance();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void commitFragrance();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                skipBlurRef.current = true;
                setFragranceError(null);
                setDraftFragrance(lastSyncedRef.current.fragrance);
                (e.currentTarget as HTMLInputElement).blur();
              }
            }}
            className={classNames(
              'w-full rounded-lg border px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:border-indigo-500 focus:outline-none min-h-[38px] lg:min-h-0',
              fragranceError ? 'border-rose-400 bg-rose-50/40' : 'border-slate-200 bg-white',
              isReadOnly && 'bg-slate-50 text-slate-600 cursor-not-allowed'
            )}
          />
          {fragranceError && <p className="text-[11px] text-rose-600 mt-0.5">{fragranceError}</p>}
        </div>
        <div className="lg:col-span-1 flex items-center justify-end">
          {!isReadOnly && (
            <button
              type="button"
              disabled={deleting}
              onClick={() => {
                setDeleting(true);
                void onDeleteBatchDetail(orderId, row.id).finally(() => setDeleting(false));
              }}
              className="min-w-[36px] min-h-[36px] lg:min-w-0 lg:min-h-0 p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition cursor-pointer flex items-center justify-center"
              title={`Remove fragrance ${row.fragrance_name}`}
              aria-label={`Remove fragrance ${row.fragrance_name}`}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Party Name */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-2 items-center">
        <div className="lg:col-span-2">
          <label
            htmlFor={`bd-party-${row.id}`}
            className="text-[11px] font-bold uppercase tracking-wider text-slate-600"
          >
            Party Name
          </label>
        </div>
        <div className="lg:col-span-10">
          <input
            id={`bd-party-${row.id}`}
            type="text"
            maxLength={120}
            disabled={isReadOnly}
            value={draftParty}
            aria-label={`Party name for ${row.fragrance_name}`}
            placeholder="Client / party / sub-brand name"
            onFocus={() => {
              focusedFieldRef.current = 'party';
            }}
            onChange={(e) => {
              setJustSaved(false);
              setDraftParty(e.target.value);
            }}
            onBlur={() => {
              if (skipBlurRef.current) {
                skipBlurRef.current = false;
                focusedFieldRef.current = null;
                return;
              }
              void commitParty();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void commitParty();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                skipBlurRef.current = true;
                setDraftParty(lastSyncedRef.current.party);
                (e.currentTarget as HTMLInputElement).blur();
              }
            }}
            className={classNames(
              'w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none min-h-[38px] lg:min-h-0',
              isReadOnly ? 'bg-slate-50 text-slate-600 cursor-not-allowed' : 'bg-white'
            )}
          />
        </div>
      </div>

      {/* Row 3: Quantity & Variants Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-2 items-start pt-1 border-t border-slate-100">
        <div className="lg:col-span-2 pt-1">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 block">
            Qty &amp; Variants
          </span>
          <span className="text-[11px] font-mono font-bold text-indigo-700">
            Subtotal: {liveTotal.toLocaleString()}
          </span>
        </div>

        <div className="lg:col-span-10 space-y-2">
          {draftVariants.map((vRow, vIdx) => (
            <div key={vRow.key} className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                maxLength={60}
                disabled={isReadOnly}
                value={vRow.variant}
                aria-label={`Variant label ${vIdx + 1} for ${row.fragrance_name}`}
                placeholder="Variant / Size (e.g. 50ml)"
                onFocus={() => {
                  focusedFieldRef.current = 'variants';
                }}
                onChange={(e) => {
                  setVariantError(null);
                  setJustSaved(false);
                  const val = e.target.value;
                  setDraftVariants((prev) =>
                    prev.map((vr, i) => (i === vIdx ? { ...vr, variant: val } : vr))
                  );
                }}
                onBlur={() => {
                  if (skipBlurRef.current) {
                    skipBlurRef.current = false;
                    focusedFieldRef.current = null;
                    return;
                  }
                  const hasIncomplete = draftVariants.some((vr) => !vr.variant.trim() || !vr.qty.trim());
                  if (!hasIncomplete) {
                    void commitVariants(draftVariants);
                  } else {
                    focusedFieldRef.current = null;
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void commitVariants(draftVariants);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    skipBlurRef.current = true;
                    setVariantError(null);
                    setDraftVariants(toDraftVariantInputs(savedVariants));
                    (e.currentTarget as HTMLInputElement).blur();
                  }
                }}
                className={classNames(
                  'w-36 sm:w-44 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none min-h-[38px] lg:min-h-0',
                  isReadOnly ? 'bg-slate-50 text-slate-600 cursor-not-allowed' : 'bg-white'
                )}
              />

              <input
                type="number"
                min="1"
                step="1"
                disabled={isReadOnly}
                value={vRow.qty}
                aria-label={`Variant quantity ${vIdx + 1} for ${row.fragrance_name}`}
                placeholder="Qty"
                onFocus={() => {
                  focusedFieldRef.current = 'variants';
                }}
                onChange={(e) => {
                  setVariantError(null);
                  setJustSaved(false);
                  const val = e.target.value;
                  setDraftVariants((prev) =>
                    prev.map((vr, i) => (i === vIdx ? { ...vr, qty: val } : vr))
                  );
                }}
                onBlur={() => {
                  if (skipBlurRef.current) {
                    skipBlurRef.current = false;
                    focusedFieldRef.current = null;
                    return;
                  }
                  const hasIncomplete = draftVariants.some((vr) => !vr.variant.trim() || !vr.qty.trim());
                  if (!hasIncomplete) {
                    void commitVariants(draftVariants);
                  } else {
                    focusedFieldRef.current = null;
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void commitVariants(draftVariants);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    skipBlurRef.current = true;
                    setVariantError(null);
                    setDraftVariants(toDraftVariantInputs(savedVariants));
                    (e.currentTarget as HTMLInputElement).blur();
                  }
                }}
                className={classNames(
                  'w-28 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-mono text-slate-900 focus:border-indigo-500 focus:outline-none min-h-[38px] lg:min-h-0',
                  isReadOnly ? 'bg-slate-50 text-slate-600 cursor-not-allowed' : 'bg-white'
                )}
              />

              {!isReadOnly && draftVariants.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    const next = draftVariants.filter((_, i) => i !== vIdx);
                    setDraftVariants(next);
                    setVariantError(null);
                    if (validateVariantsList(next).ok) {
                      void commitVariants(next);
                    }
                  }}
                  className="min-w-[34px] min-h-[34px] lg:min-w-0 lg:min-h-0 p-1 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition cursor-pointer flex items-center justify-center"
                  title="Remove variant row"
                  aria-label={`Remove variant row ${vIdx + 1}`}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}

          {!isReadOnly && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => {
                  setVariantError(null);
                  setDraftVariants((prev) => [
                    ...prev,
                    { key: makeDraftVariantKey(), variant: '', qty: '' },
                  ]);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 transition cursor-pointer min-h-[34px] lg:min-h-0"
              >
                <Plus className="h-3 w-3" />
                Add Variant
              </button>

              {quickSizeOptions.map((sz) => {
                const alreadyAdded = draftVariants.some(
                  (v) => v.variant.trim().toLowerCase() === sz.toLowerCase()
                );
                if (alreadyAdded) return null;
                return (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => {
                      setVariantError(null);
                      const emptyIdx = draftVariants.findIndex((v) => !v.variant.trim());
                      if (emptyIdx >= 0) {
                        setDraftVariants((prev) =>
                          prev.map((vr, idx) => (idx === emptyIdx ? { ...vr, variant: sz } : vr))
                        );
                      } else {
                        setDraftVariants((prev) => [
                          ...prev,
                          { key: makeDraftVariantKey(), variant: sz, qty: '' },
                        ]);
                      }
                    }}
                    className="text-[11px] px-2 py-0.5 rounded-md bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 text-slate-600 border border-slate-200 transition cursor-pointer"
                  >
                    + {sz}
                  </button>
                );
              })}

              {hasUnsavedVariants && (
                <button
                  type="button"
                  disabled={saving}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void commitVariants(draftVariants)}
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-slate-800 transition cursor-pointer disabled:opacity-50"
                >
                  <Save className="h-3 w-3" />
                  <span>{saving ? 'Saving…' : 'Save Variants'}</span>
                </button>
              )}
            </div>
          )}

          {variantError && <p className="text-[11px] font-medium text-rose-600">{variantError}</p>}

          {(row.updated_by || saving || justSaved) && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pt-0.5">
              <span>
                {row.updated_by
                  ? `Updated by ${row.updated_by} • ${formatDate(row.updated_at)}`
                  : ''}
              </span>
              <span>
                {saving && <span className="text-indigo-600 font-semibold">Saving…</span>}
                {!saving && justSaved && (
                  <span className="inline-flex items-center gap-0.5 text-emerald-700 font-semibold">
                    <Check className="h-3 w-3" /> Saved
                  </span>
                )}
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function BatchDetailsPanel({
  order,
  items,
  isReadOnly,
  onAddBatchDetail,
  onUpdateBatchDetail,
  onDeleteBatchDetail,
}: BatchDetailsPanelProps) {
  const datalistId = useId();
  const [drafts, setDrafts] = useState<NewFragranceDraft[]>([]);

  const persistedRows = useMemo(
    () => sortBatchDetails(order.batch_details),
    [order.batch_details]
  );

  const fragranceSuggestions = useMemo(() => {
    const names = new Set<string>();
    for (const item of items) {
      if ((item.category || '').toLowerCase().includes('fragrance')) {
        names.add(item.name);
      }
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [items]);

  const quickSizeOptions = useMemo(() => {
    const orderVars = Array.isArray(order.variants)
      ? order.variants.map((v) => String(v).trim()).filter(Boolean)
      : [];
    const merged = [...orderVars];
    for (const preset of PRESET_SIZES) {
      if (!merged.some((v) => v.toLowerCase() === preset.toLowerCase())) {
        merged.push(preset);
      }
    }
    return merged;
  }, [order.variants]);

  const totalBatchUnits = persistedRows.reduce((sum, r) => sum + (r.total_qty || 0), 0);
  const totalCount = persistedRows.length;

  const handleOpenNewDraft = () => {
    const defaultVariant = quickSizeOptions[0] || '100ml';
    setDrafts((prev) => [
      ...prev,
      {
        tempId: makeDraftVariantKey(),
        fragrance_name: '',
        party_name: order.client?.name ?? '',
        variants: [{ key: makeDraftVariantKey(), variant: defaultVariant, qty: '' }],
        error: null,
        saving: false,
      },
    ]);
  };

  const handleSaveDraft = async (tempId: string) => {
    const draft = drafts.find((d) => d.tempId === tempId);
    if (!draft || draft.saving) return;

    const trimmedFrag = draft.fragrance_name.trim();
    if (!trimmedFrag) {
      setDrafts((prev) =>
        prev.map((d) => (d.tempId === tempId ? { ...d, error: 'Fragrance name is required.' } : d))
      );
      return;
    }
    if (trimmedFrag.length > 120) {
      setDrafts((prev) =>
        prev.map((d) =>
          d.tempId === tempId ? { ...d, error: 'Fragrance name cannot exceed 120 characters.' } : d
        )
      );
      return;
    }
    const trimmedParty = draft.party_name.trim();
    if (trimmedParty.length > 120) {
      setDrafts((prev) =>
        prev.map((d) =>
          d.tempId === tempId ? { ...d, error: 'Party name cannot exceed 120 characters.' } : d
        )
      );
      return;
    }
    const variantsCheck = validateVariantsList(draft.variants);
    if (!variantsCheck.ok) {
      setDrafts((prev) =>
        prev.map((d) => (d.tempId === tempId ? { ...d, error: variantsCheck.error } : d))
      );
      return;
    }

    setDrafts((prev) =>
      prev.map((d) => (d.tempId === tempId ? { ...d, saving: true, error: null } : d))
    );

    const ok = await onAddBatchDetail(order.id, {
      fragrance_name: trimmedFrag,
      party_name: trimmedParty || null,
      variants: variantsCheck.variants,
    });

    if (ok) {
      setDrafts((prev) => prev.filter((d) => d.tempId !== tempId));
    } else {
      setDrafts((prev) =>
        prev.map((d) => (d.tempId === tempId ? { ...d, saving: false } : d))
      );
    }
  };

  return (
    <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/35 p-3.5 space-y-3">
      <datalist id={datalistId}>
        {fragranceSuggestions.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-indigo-950">
            <Droplets className="h-3.5 w-3.5 text-indigo-600" />
            Batch Details
          </span>
          <span className="text-[11px] font-semibold text-slate-600 bg-white border border-slate-200 px-2 py-0.5 rounded-full">
            {totalCount} {totalCount === 1 ? 'fragrance' : 'fragrances'}
          </span>
          {totalCount > 0 && (
            <span
              className={classNames(
                'text-[11px] font-mono font-bold px-2 py-0.5 rounded-full border',
                order.total_qty > 0 && totalBatchUnits !== order.total_qty
                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200'
              )}
            >
              {totalBatchUnits.toLocaleString()}
              {order.total_qty > 0 ? ` / ${order.total_qty.toLocaleString()}` : ''} units
            </span>
          )}
        </div>

        {!isReadOnly && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleOpenNewDraft}
            className="min-h-[36px] lg:min-h-0"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Fragrance
          </Button>
        )}
      </div>

      {/* Empty State */}
      {persistedRows.length === 0 && drafts.length === 0 && (
        <div className="rounded-xl border border-dashed border-indigo-200 bg-white/80 px-3.5 py-3 text-xs text-slate-500 flex flex-wrap items-center justify-between gap-2">
          <span>
            No fragrance batch details recorded yet. Add fragrances, party names, and variant
            quantity breakdowns.
          </span>
        </div>
      )}

      {/* Persisted Fragrance Entries */}
      {persistedRows.length > 0 && (
        <div className="space-y-2.5">
          {persistedRows.map((row, idx) => (
            <PersistedBatchCard
              key={row.id}
              orderId={order.id}
              index={idx}
              row={row}
              datalistId={datalistId}
              quickSizeOptions={quickSizeOptions}
              isReadOnly={isReadOnly}
              onUpdateBatchDetail={onUpdateBatchDetail}
              onDeleteBatchDetail={onDeleteBatchDetail}
            />
          ))}
        </div>
      )}

      {/* Unsaved Local Draft Blocks */}
      {drafts.map((draft, dIdx) => {
        const draftTotal = draft.variants.reduce((sum, v) => {
          const n = Number(v.qty);
          return sum + (Number.isInteger(n) && n > 0 ? n : 0);
        }, 0);

        return (
          <div
            key={draft.tempId}
            className="rounded-xl border-2 border-indigo-300 bg-white p-3.5 shadow-sm space-y-2.5"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-700">
                New Fragrance Entry #{persistedRows.length + dIdx + 1}
              </span>
              <button
                type="button"
                disabled={draft.saving}
                onClick={() => setDrafts((prev) => prev.filter((d) => d.tempId !== draft.tempId))}
                className="text-xs text-slate-500 hover:text-rose-600 inline-flex items-center gap-1 cursor-pointer"
                aria-label="Discard new fragrance draft"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Discard
              </button>
            </div>

            {/* Row 1: Fragrance */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-2 items-center">
              <label
                htmlFor={`draft-frag-${draft.tempId}`}
                className="lg:col-span-2 text-[11px] font-bold uppercase tracking-wider text-slate-600"
              >
                Fragrance <span className="text-rose-500">*</span>
              </label>
              <div className="lg:col-span-10">
                <input
                  id={`draft-frag-${draft.tempId}`}
                  type="text"
                  list={datalistId}
                  maxLength={120}
                  autoFocus
                  value={draft.fragrance_name}
                  placeholder="Enter fragrance name (e.g. Royal Oud Oil)"
                  onChange={(e) => {
                    const val = e.target.value;
                    setDrafts((prev) =>
                      prev.map((d) =>
                        d.tempId === draft.tempId
                          ? { ...d, fragrance_name: val, error: null }
                          : d
                      )
                    );
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleSaveDraft(draft.tempId);
                    }
                  }}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:border-indigo-500 focus:outline-none min-h-[38px] lg:min-h-0"
                />
              </div>
            </div>

            {/* Row 2: Party Name */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-2 items-center">
              <label
                htmlFor={`draft-party-${draft.tempId}`}
                className="lg:col-span-2 text-[11px] font-bold uppercase tracking-wider text-slate-600"
              >
                Party Name
              </label>
              <div className="lg:col-span-10">
                <input
                  id={`draft-party-${draft.tempId}`}
                  type="text"
                  maxLength={120}
                  value={draft.party_name}
                  placeholder="Client / party / sub-brand name"
                  onChange={(e) => {
                    const val = e.target.value;
                    setDrafts((prev) =>
                      prev.map((d) =>
                        d.tempId === draft.tempId ? { ...d, party_name: val, error: null } : d
                      )
                    );
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleSaveDraft(draft.tempId);
                    }
                  }}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none min-h-[38px] lg:min-h-0"
                />
              </div>
            </div>

            {/* Row 3: Quantity & Variants */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-2 items-start pt-1 border-t border-slate-100">
              <div className="lg:col-span-2 pt-1">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 block">
                  Qty &amp; Variants <span className="text-rose-500">*</span>
                </span>
                <span className="text-[11px] font-mono font-bold text-indigo-700">
                  Subtotal: {draftTotal.toLocaleString()}
                </span>
              </div>

              <div className="lg:col-span-10 space-y-2">
                {draft.variants.map((vRow, vIdx) => (
                  <div key={vRow.key} className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      maxLength={60}
                      value={vRow.variant}
                      aria-label={`Draft variant label ${vIdx + 1}`}
                      placeholder="Variant / Size (e.g. 50ml)"
                      onChange={(e) => {
                        const val = e.target.value;
                        setDrafts((prev) =>
                          prev.map((d) =>
                            d.tempId === draft.tempId
                              ? {
                                  ...d,
                                  error: null,
                                  variants: d.variants.map((vr, idx) =>
                                    idx === vIdx ? { ...vr, variant: val } : vr
                                  ),
                                }
                              : d
                          )
                        );
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleSaveDraft(draft.tempId);
                        }
                      }}
                      className="w-36 sm:w-44 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none min-h-[38px] lg:min-h-0"
                    />
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={vRow.qty}
                      aria-label={`Draft variant quantity ${vIdx + 1}`}
                      placeholder="Qty"
                      onChange={(e) => {
                        const val = e.target.value;
                        setDrafts((prev) =>
                          prev.map((d) =>
                            d.tempId === draft.tempId
                              ? {
                                  ...d,
                                  error: null,
                                  variants: d.variants.map((vr, idx) =>
                                    idx === vIdx ? { ...vr, qty: val } : vr
                                  ),
                                }
                              : d
                          )
                        );
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleSaveDraft(draft.tempId);
                        }
                      }}
                      className="w-28 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono text-slate-900 focus:border-indigo-500 focus:outline-none min-h-[38px] lg:min-h-0"
                    />
                    {draft.variants.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setDrafts((prev) =>
                            prev.map((d) =>
                              d.tempId === draft.tempId
                                ? {
                                    ...d,
                                    error: null,
                                    variants: d.variants.filter((_, idx) => idx !== vIdx),
                                  }
                                : d
                            )
                          )
                        }
                        className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                        aria-label={`Remove draft variant ${vIdx + 1}`}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setDrafts((prev) =>
                        prev.map((d) =>
                          d.tempId === draft.tempId
                            ? {
                                ...d,
                                error: null,
                                variants: [
                                  ...d.variants,
                                  { key: makeDraftVariantKey(), variant: '', qty: '' },
                                ],
                              }
                            : d
                        )
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 transition cursor-pointer"
                  >
                    <Plus className="h-3 w-3" />
                    Add Variant
                  </button>

                  {quickSizeOptions.map((sz) => {
                    const exists = draft.variants.some(
                      (v) => v.variant.trim().toLowerCase() === sz.toLowerCase()
                    );
                    if (exists) return null;
                    return (
                      <button
                        key={sz}
                        type="button"
                        onClick={() =>
                          setDrafts((prev) =>
                            prev.map((d) => {
                              if (d.tempId !== draft.tempId) return d;
                              const emptyIdx = d.variants.findIndex((v) => !v.variant.trim());
                              if (emptyIdx >= 0) {
                                return {
                                  ...d,
                                  error: null,
                                  variants: d.variants.map((vr, idx) =>
                                    idx === emptyIdx ? { ...vr, variant: sz } : vr
                                  ),
                                };
                              }
                              return {
                                ...d,
                                error: null,
                                variants: [
                                  ...d.variants,
                                  { key: makeDraftVariantKey(), variant: sz, qty: '' },
                                ],
                              };
                            })
                          )
                        }
                        className="text-[11px] px-2 py-0.5 rounded-md bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 text-slate-600 border border-slate-200 transition cursor-pointer"
                      >
                        + {sz}
                      </button>
                    );
                  })}
                </div>

                {draft.error && (
                  <p className="text-[11px] font-medium text-rose-600">{draft.error}</p>
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={draft.saving}
                    onClick={() =>
                      setDrafts((prev) => prev.filter((d) => d.tempId !== draft.tempId))
                    }
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    loading={draft.saving}
                    onClick={() => void handleSaveDraft(draft.tempId)}
                  >
                    <Save className="h-3.5 w-3.5" />
                    Save Fragrance
                  </Button>
                </div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
