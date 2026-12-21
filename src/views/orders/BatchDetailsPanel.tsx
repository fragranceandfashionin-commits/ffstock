import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Download, Droplets, Loader2, Plus, Save, Trash2, X } from 'lucide-react';
import { useToast } from '@/components/Toast';
import { Button, QuantityInput } from '@/components/ui';
import type {
  Item,
  OrderBatchDetail,
  OrderBatchDetailVariant,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { useMediaQuery } from '@/lib/useMediaQuery';
import { classNames, formatDate, getErrorMessage } from '@/lib/utils';
import { PRESET_SIZES } from './orderBomUtils';
import { BATCH_VARIANTS_NAME_LABEL, sortBatchDetails } from './orderContextualSections';
import { downloadBatchDetailsExcel } from './orderExcelExports';

export type BatchDetailsPanelProps = {
  order: UnifiedProductionOrder;
  items: Item[];
  isReadOnly: boolean;
  isDesktopLayout?: boolean;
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

function sumDraftVariantQty(variants: DraftVariantInput[]): number {
  return variants.reduce((sum, v) => {
    const n = Number(v.qty);
    return sum + (Number.isInteger(n) && n > 0 ? n : 0);
  }, 0);
}

function applyQuickSizeToDrafts(
  variants: DraftVariantInput[],
  size: string
): DraftVariantInput[] {
  const emptyIdx = variants.findIndex((v) => !v.variant.trim());
  if (emptyIdx >= 0) {
    return variants.map((vr, idx) => (idx === emptyIdx ? { ...vr, variant: size } : vr));
  }
  return [...variants, { key: makeDraftVariantKey(), variant: size, qty: '' }];
}

type VariantRowsEditorProps = {
  variants: DraftVariantInput[];
  quickSizeOptions: string[];
  isReadOnly?: boolean;
  labelAriaPrefix: string;
  qtyAriaPrefix: string;
  removeAriaPrefix: string;
  onLabelChange: (index: number, value: string) => void;
  onQtyChange: (index: number, value: string) => void;
  onAddRow: () => void;
  onQuickSize: (size: string) => void;
  onRemoveRow: (index: number) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  extraActions?: React.ReactNode;
};

/**
 * Horizontal wrapping inline variant & quantity chip editor reused by
 * both persisted fragrance rows and unsaved new fragrance drafts.
 */
function VariantRowsEditor({
  variants,
  quickSizeOptions,
  isReadOnly = false,
  labelAriaPrefix,
  qtyAriaPrefix,
  removeAriaPrefix,
  onLabelChange,
  onQtyChange,
  onAddRow,
  onQuickSize,
  onRemoveRow,
  onFocus,
  onBlur,
  onKeyDown,
  extraActions,
}: VariantRowsEditorProps) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {variants.map((vRow, vIdx) => (
        <div
          key={vRow.key}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50/75 p-0.5"
        >
          <input
            type="text"
            maxLength={60}
            disabled={isReadOnly}
            value={vRow.variant}
            aria-label={`${labelAriaPrefix} ${vIdx + 1}`}
            placeholder="Size (50ml)"
            onFocus={onFocus}
            onChange={(e) => onLabelChange(vIdx, e.target.value)}
            onBlur={onBlur}
            onKeyDown={onKeyDown}
            className={classNames(
              'w-20 sm:w-24 rounded-md border border-slate-200 px-1.5 py-1 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none min-h-[40px] lg:min-h-0',
              isReadOnly ? 'bg-slate-50 text-slate-600 cursor-not-allowed' : 'bg-white'
            )}
          />

          <QuantityInput
            disabled={isReadOnly}
            value={vRow.qty}
            aria-label={`${qtyAriaPrefix} ${vIdx + 1}`}
            placeholder="Qty"
            onFocus={onFocus}
            onValueChange={(val) => onQtyChange(vIdx, val)}
            onBlur={onBlur}
            onKeyDown={onKeyDown}
            className={classNames(
              'w-16 sm:w-20 rounded-md border border-slate-200 px-1.5 py-1 text-xs font-mono text-slate-900 focus:border-indigo-500 focus:outline-none min-h-[40px] lg:min-h-0',
              isReadOnly ? 'bg-slate-50 text-slate-600 cursor-not-allowed' : 'bg-white'
            )}
          />

          {!isReadOnly && variants.length > 1 && (
            <button
              type="button"
              onClick={() => onRemoveRow(vIdx)}
              className="min-w-[40px] min-h-[40px] lg:min-w-0 lg:min-h-0 p-1 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition cursor-pointer flex items-center justify-center"
              title="Remove variant row"
              aria-label={`${removeAriaPrefix} ${vIdx + 1}`}
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      ))}

      {!isReadOnly && (
        <>
          <button
            type="button"
            onClick={onAddRow}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 transition cursor-pointer min-h-[40px] lg:min-h-0 whitespace-nowrap"
          >
            <Plus className="h-3 w-3" />
            Add Variant
          </button>

          {quickSizeOptions.map((sz) => {
            const alreadyAdded = variants.some(
              (v) => v.variant.trim().toLowerCase() === sz.toLowerCase()
            );
            if (alreadyAdded) return null;
            return (
              <button
                key={sz}
                type="button"
                onClick={() => onQuickSize(sz)}
                className="text-[11px] px-1.5 py-0.5 rounded-md bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 text-slate-600 border border-slate-200 transition cursor-pointer whitespace-nowrap min-h-[40px] lg:min-h-0"
              >
                + {sz}
              </button>
            );
          })}

          {extraActions}
        </>
      )}
    </div>
  );
}

type PersistedBatchRowProps = {
  layout: 'table' | 'card';
  orderId: string;
  index: number;
  row: OrderBatchDetail;
  datalistId: string;
  quickSizeOptions: string[];
  isReadOnly: boolean;
  onUpdateBatchDetail: BatchDetailsPanelProps['onUpdateBatchDetail'];
  onDeleteBatchDetail: BatchDetailsPanelProps['onDeleteBatchDetail'];
  onDirtyChange?: (rowId: string, isDirty: boolean) => void;
};

const PersistedBatchRow = memo(function PersistedBatchRow({
  layout,
  orderId,
  index,
  row,
  datalistId,
  quickSizeOptions,
  isReadOnly,
  onUpdateBatchDetail,
  onDeleteBatchDetail,
  onDirtyChange,
}: PersistedBatchRowProps) {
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
  const isDeletedRef = useRef(false);
  const isMountedRef = useRef(true);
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
    isMountedRef.current = true;
    const synced = lastSyncedRef.current;
    return () => {
      isMountedRef.current = false;
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
      const cur = latestRef.current;
      if (!cur.row || cur.isReadOnly || isDeletedRef.current) return;

      const patch: Partial<Pick<OrderBatchDetail, 'fragrance_name' | 'party_name' | 'variants'>> = {};
      const trimmedFrag = cur.draftFragrance.trim();
      if (
        trimmedFrag &&
        trimmedFrag.length <= 120 &&
        trimmedFrag !== synced.fragrance &&
        trimmedFrag !== cur.row.fragrance_name
      ) {
        synced.fragrance = trimmedFrag;
        patch.fragrance_name = trimmedFrag;
      }
      const trimmedParty = cur.draftParty.trim();
      if (
        trimmedParty.length <= 120 &&
        trimmedParty !== synced.party &&
        trimmedParty !== (cur.row.party_name ?? '')
      ) {
        synced.party = trimmedParty;
        patch.party_name = trimmedParty || null;
      }
      const validated = validateVariantsList(cur.draftVariants);
      if (validated.ok) {
        const nextKey = serializeVariants(validated.variants);
        if (nextKey !== synced.variantsKey && nextKey !== serializeVariants(cur.row.variants ?? [])) {
          synced.variantsKey = nextKey;
          patch.variants = validated.variants;
        }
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
    if (trimmed === lastSyncedRef.current.fragrance && trimmed === row.fragrance_name) {
      if (draftFragrance !== trimmed) setDraftFragrance(trimmed);
      return;
    }
    const prevSynced = lastSyncedRef.current.fragrance;
    lastSyncedRef.current.fragrance = trimmed;
    setDraftFragrance(trimmed);
    setSaving(true);
    const ok = await onUpdateBatchDetail(orderId, row.id, { fragrance_name: trimmed });
    if (!isMountedRef.current) return;
    setSaving(false);
    if (ok) {
      markSaved();
    } else {
      lastSyncedRef.current.fragrance = prevSynced;
    }
  };

  const commitParty = async () => {
    focusedFieldRef.current = null;
    if (isReadOnly) return;
    const trimmed = draftParty.trim();
    if (trimmed.length > 120) {
      return;
    }
    if (trimmed === lastSyncedRef.current.party && trimmed === (row.party_name ?? '')) {
      if (draftParty !== trimmed) setDraftParty(trimmed);
      return;
    }
    const prevSynced = lastSyncedRef.current.party;
    lastSyncedRef.current.party = trimmed;
    setDraftParty(trimmed);
    setSaving(true);
    const ok = await onUpdateBatchDetail(orderId, row.id, { party_name: trimmed || null });
    if (!isMountedRef.current) return;
    setSaving(false);
    if (ok) {
      markSaved();
    } else {
      lastSyncedRef.current.party = prevSynced;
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
    const prevSynced = lastSyncedRef.current.variantsKey;
    lastSyncedRef.current.variantsKey = nextKey;
    setDraftVariants(toDraftVariantInputs(validation.variants));
    setSaving(true);
    const ok = await onUpdateBatchDetail(orderId, row.id, { variants: validation.variants });
    if (!isMountedRef.current) return;
    setSaving(false);
    if (ok) {
      markSaved();
    } else {
      lastSyncedRef.current.variantsKey = prevSynced;
    }
  };

  const hasUnsavedVariants = (() => {
    const check = validateVariantsList(draftVariants);
    if (!check.ok) return true;
    return serializeVariants(check.variants) !== lastSyncedRef.current.variantsKey;
  })();

  const liveTotal = sumDraftVariantQty(draftVariants);

  const isRowDirty = useMemo(() => {
    if (isReadOnly) return false;
    if (saving) return true;
    if (draftFragrance.trim() !== savedFragrance.trim()) return true;
    if (draftParty.trim() !== savedParty.trim()) return true;
    if (
      savedVariants.length === 0 &&
      draftVariants.every((v) => !v.variant.trim() && !v.qty.trim())
    ) {
      return false;
    }
    const check = validateVariantsList(draftVariants);
    if (!check.ok) return true;
    return serializeVariants(check.variants) !== savedVariantsKey;
  }, [
    isReadOnly,
    saving,
    draftFragrance,
    savedFragrance,
    draftParty,
    savedParty,
    savedVariants.length,
    savedVariantsKey,
    draftVariants,
  ]);

  useEffect(() => {
    onDirtyChange?.(row.id, isRowDirty);
    return () => {
      onDirtyChange?.(row.id, false);
    };
  }, [onDirtyChange, row.id, isRowDirty]);

  const auditTitle = row.updated_by
    ? `Updated by ${row.updated_by} • ${formatDate(row.updated_at)}`
    : undefined;

  const fragranceInput = (
    <input
      id={layout === 'card' ? `bd-frag-${row.id}` : undefined}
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
        'w-full rounded-lg border px-2 py-1 text-xs font-semibold text-slate-900 focus:border-indigo-500 focus:outline-none min-h-[40px] lg:min-h-0',
        fragranceError ? 'border-rose-400 bg-rose-50/40' : 'border-slate-200 bg-white',
        isReadOnly && 'bg-slate-50 text-slate-600 cursor-not-allowed'
      )}
    />
  );

  const partyInput = (
    <input
      id={layout === 'card' ? `bd-party-${row.id}` : undefined}
      type="text"
      maxLength={120}
      disabled={isReadOnly}
      value={draftParty}
      aria-label={`Variants name for ${row.fragrance_name}`}
      placeholder="Enter variant name (e.g. Amber Reserve)"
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
        'w-full rounded-lg border border-slate-200 px-2 py-1 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none min-h-[40px] lg:min-h-0',
        isReadOnly ? 'bg-slate-50 text-slate-600 cursor-not-allowed' : 'bg-white'
      )}
    />
  );

  const variantsEditor = (
    <VariantRowsEditor
      variants={draftVariants}
      quickSizeOptions={quickSizeOptions}
      isReadOnly={isReadOnly}
      labelAriaPrefix="Variant label"
      qtyAriaPrefix="Variant quantity"
      removeAriaPrefix="Remove variant row"
      onFocus={() => {
        focusedFieldRef.current = 'variants';
      }}
      onLabelChange={(vIdx, val) => {
        setVariantError(null);
        setJustSaved(false);
        setDraftVariants((prev) =>
          prev.map((vr, i) => (i === vIdx ? { ...vr, variant: val } : vr))
        );
      }}
      onQtyChange={(vIdx, val) => {
        setVariantError(null);
        setJustSaved(false);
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
      onAddRow={() => {
        setVariantError(null);
        setDraftVariants((prev) => [
          ...prev,
          { key: makeDraftVariantKey(), variant: '', qty: '' },
        ]);
      }}
      onQuickSize={(sz) => {
        setVariantError(null);
        setDraftVariants((prev) => applyQuickSizeToDrafts(prev, sz));
      }}
      onRemoveRow={(vIdx) => {
        const next = draftVariants.filter((_, i) => i !== vIdx);
        setDraftVariants(next);
        setVariantError(null);
        if (validateVariantsList(next).ok) {
          void commitVariants(next);
        }
      }}
      extraActions={
        layout === 'card' && hasUnsavedVariants ? (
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
        ) : null
      }
    />
  );

  const deleteButton = !isReadOnly ? (
    <button
      type="button"
      disabled={deleting}
      onClick={() => {
        isDeletedRef.current = true;
        setDeleting(true);
        void onDeleteBatchDetail(orderId, row.id)
          .then((ok) => {
            if (!ok) isDeletedRef.current = false;
          })
          .finally(() => setDeleting(false));
      }}
      className="min-w-[40px] min-h-[40px] lg:min-w-0 lg:min-h-0 p-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition cursor-pointer flex items-center justify-center shrink-0"
      title={`Remove fragrance ${row.fragrance_name}`}
      aria-label={`Remove fragrance ${row.fragrance_name}`}
    >
      <Trash2 className="h-3.5 w-3.5" />
    </button>
  ) : null;

  if (layout === 'card') {
    return (
      <div className="rounded-xl border border-indigo-200/80 bg-white p-3 shadow-2xs space-y-2.5">
        <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-indigo-50 text-[10px] font-bold text-indigo-700 border border-indigo-200">
              {index + 1}
            </span>
            <span className="text-[11px] font-mono font-bold text-indigo-700">
              Subtotal: {liveTotal.toLocaleString()}
            </span>
          </div>
          <div className="flex items-center gap-1.5" aria-live="polite">
            {saving && <span className="text-[11px] text-indigo-600 font-semibold">Saving…</span>}
            {!saving && justSaved && (
              <span className="inline-flex items-center gap-0.5 text-[11px] text-emerald-700 font-semibold">
                <Check className="h-3 w-3" /> Saved
              </span>
            )}
            {deleteButton}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div>
            <label
              htmlFor={`bd-frag-${row.id}`}
              className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1"
            >
              Fragrance
            </label>
            {fragranceInput}
            {fragranceError && <p className="text-[11px] text-rose-600 mt-0.5">{fragranceError}</p>}
          </div>
          <div>
            <label
              htmlFor={`bd-party-${row.id}`}
              className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1"
            >
              {BATCH_VARIANTS_NAME_LABEL}
            </label>
            {partyInput}
          </div>
        </div>

        <div className="space-y-1.5 pt-1 border-t border-slate-100">
          <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500">
            Qty &amp; Variants
          </span>
          {variantsEditor}
          {variantError && <p className="text-[11px] font-medium text-rose-600">{variantError}</p>}
        </div>

        {auditTitle && (
          <div className="text-[11px] text-slate-500 pt-0.5">{auditTitle}</div>
        )}
      </div>
    );
  }

  return (
    <tr className="hover:bg-slate-50/70 transition-colors align-top" title={auditTitle}>
      <td className="py-1.5 px-2 text-center">
        <span
          className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-indigo-50 text-[10px] font-bold text-indigo-700 border border-indigo-200"
          title={auditTitle}
        >
          {index + 1}
        </span>
      </td>
      <td className="py-1.5 px-2 min-w-0">
        {fragranceInput}
        {fragranceError && <p className="text-[11px] text-rose-600 mt-0.5">{fragranceError}</p>}
      </td>
      <td className="py-1.5 px-2 min-w-0">{partyInput}</td>
      <td className="py-1.5 px-2 min-w-0">
        {variantsEditor}
        {variantError && <p className="text-[11px] font-medium text-rose-600 mt-1">{variantError}</p>}
      </td>
      <td className="py-1.5 px-2 text-right">
        <span
          className="inline-flex items-center justify-end rounded-md bg-indigo-50/80 border border-indigo-200/70 px-1.5 py-0.5 text-[11px] font-mono font-bold text-indigo-700 whitespace-nowrap"
          title={auditTitle}
        >
          <span className="sr-only">Subtotal: </span>
          {liveTotal.toLocaleString()}
        </span>
      </td>
      <td className="py-1.5 px-2 text-right">
        <div className="inline-flex flex-wrap items-center justify-end gap-1 max-w-full">
          {!isReadOnly && hasUnsavedVariants && (
            <button
              type="button"
              disabled={saving}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void commitVariants(draftVariants)}
              className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2 py-1 text-[10px] font-bold text-white hover:bg-slate-800 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <Save className="h-3 w-3" />
              <span>{saving ? 'Saving…' : 'Save Variants'}</span>
            </button>
          )}
          {saving && !hasUnsavedVariants && (
            <span className="text-[10px] text-indigo-600 font-semibold">Saving…</span>
          )}
          {!saving && justSaved && !hasUnsavedVariants && (
            <span
              className="inline-flex items-center gap-0.5 text-[10px] text-emerald-700 font-semibold"
              title={auditTitle}
            >
              <Check className="h-3 w-3" /> Saved
            </span>
          )}
          {isReadOnly && (
            <span className="text-[10px] text-slate-400">—</span>
          )}
          {deleteButton}
        </div>
      </td>
    </tr>
  );
});

export function BatchDetailsPanel({
  order,
  items,
  isReadOnly,
  isDesktopLayout,
  onAddBatchDetail,
  onUpdateBatchDetail,
  onDeleteBatchDetail,
}: BatchDetailsPanelProps) {
  const datalistId = useId();
  const toast = useToast();
  const matchesDesktop = useMediaQuery('(min-width: 1024px)');
  const effectiveDesktopLayout = isDesktopLayout ?? matchesDesktop;
  const [drafts, setDrafts] = useState<NewFragranceDraft[]>([]);
  const [downloading, setDownloading] = useState(false);
  const dirtyRowIdsRef = useRef<Set<string>>(new Set());

  const handleRowDirtyChange = useCallback((rowId: string, isDirty: boolean) => {
    if (isDirty) {
      dirtyRowIdsRef.current.add(rowId);
    } else {
      dirtyRowIdsRef.current.delete(rowId);
    }
  }, []);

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
        party_name: '',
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
          d.tempId === tempId ? { ...d, error: 'Variants name cannot exceed 120 characters.' } : d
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

  const updateDraftField = (
    tempId: string,
    updater: (draft: NewFragranceDraft) => NewFragranceDraft
  ) => {
    setDrafts((prev) => prev.map((d) => (d.tempId === tempId ? updater(d) : d)));
  };

  const handleDraftKeyDown = (tempId: string) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        void handleSaveDraft(tempId);
        return;
      }
      // Advance focus sequentially through draft inputs instead of ignoring Enter or submitting prematurely
      const scope = e.currentTarget.closest('[data-batch-draft]');
      if (scope) {
        const inputs = Array.from(scope.querySelectorAll<HTMLInputElement>('input:not(:disabled)'));
        const currentIdx = inputs.indexOf(e.currentTarget);
        if (currentIdx >= 0 && currentIdx + 1 < inputs.length) {
          inputs[currentIdx + 1].focus();
        }
      }
    }
  };

  const renderDraftVariantsEditor = (draft: NewFragranceDraft) => (
    <VariantRowsEditor
      variants={draft.variants}
      quickSizeOptions={quickSizeOptions}
      labelAriaPrefix="Draft variant label"
      qtyAriaPrefix="Draft variant quantity"
      removeAriaPrefix="Remove draft variant"
      onLabelChange={(vIdx, val) =>
        updateDraftField(draft.tempId, (d) => ({
          ...d,
          error: null,
          variants: d.variants.map((vr, idx) => (idx === vIdx ? { ...vr, variant: val } : vr)),
        }))
      }
      onQtyChange={(vIdx, val) =>
        updateDraftField(draft.tempId, (d) => ({
          ...d,
          error: null,
          variants: d.variants.map((vr, idx) => (idx === vIdx ? { ...vr, qty: val } : vr)),
        }))
      }
      onKeyDown={handleDraftKeyDown(draft.tempId)}
      onAddRow={() =>
        updateDraftField(draft.tempId, (d) => ({
          ...d,
          error: null,
          variants: [...d.variants, { key: makeDraftVariantKey(), variant: '', qty: '' }],
        }))
      }
      onQuickSize={(sz) =>
        updateDraftField(draft.tempId, (d) => ({
          ...d,
          error: null,
          variants: applyQuickSizeToDrafts(d.variants, sz),
        }))
      }
      onRemoveRow={(vIdx) =>
        updateDraftField(draft.tempId, (d) => ({
          ...d,
          error: null,
          variants: d.variants.filter((_, idx) => idx !== vIdx),
        }))
      }
    />
  );

  const hasEntries = persistedRows.length > 0 || drafts.length > 0;

  const handleDownloadExcel = async () => {
    if (downloading || persistedRows.length === 0) return;
    if (drafts.length > 0 || dirtyRowIdsRef.current.size > 0) {
      toast.warning(
        'Unsaved fragrance draft or inline edits were not included — downloaded last saved batch details.'
      );
    }
    setDownloading(true);
    try {
      await downloadBatchDetailsExcel(order);
      toast.success(`Downloaded Batch Details Excel for ${order.order_no}`);
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to export Batch Details Excel'));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="rounded-xl border border-indigo-200/70 bg-indigo-50/25 p-2.5 space-y-2">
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
            <>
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
              {order.total_qty > 0 && totalBatchUnits !== order.total_qty && (
                <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full border bg-amber-100/70 text-amber-900 border-amber-300">
                  {totalBatchUnits < order.total_qty
                    ? `${(order.total_qty - totalBatchUnits).toLocaleString()} remaining`
                    : `+${(totalBatchUnits - order.total_qty).toLocaleString()} over`}
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={downloading}
            disabled={persistedRows.length === 0 || downloading}
            onClick={() => void handleDownloadExcel()}
            aria-label={`Download Batch Details Excel for ${order.order_no}`}
            title={
              persistedRows.length === 0
                ? 'Save at least one fragrance entry before downloading Excel'
                : 'Download Batch Details Excel (.xlsx)'
            }
            className="min-h-[40px] lg:min-h-0"
          >
            <Download className="h-3.5 w-3.5" />
            Download Excel
          </Button>
          {!isReadOnly && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleOpenNewDraft}
              className="min-h-[40px] lg:min-h-0"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Fragrance
            </Button>
          )}
        </div>
      </div>

      {/* Empty State */}
      {!hasEntries && (
        <div className="rounded-xl border border-dashed border-indigo-200 bg-white/80 px-3 py-2.5 text-xs text-slate-500 flex flex-wrap items-center justify-between gap-2">
          <span>
            No fragrance batch details recorded yet. Add fragrances, variants names, and variant
            quantity breakdowns.
          </span>
        </div>
      )}

      {/* Desktop Horizontal Table View */}
      {hasEntries && effectiveDesktopLayout && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full table-fixed text-left text-xs border-collapse min-w-[880px]">
            <thead>
              <tr className="bg-slate-100/80 text-slate-700 font-semibold border-b border-slate-200 text-[11px]">
                <th className="py-1.5 px-2 w-[4%] text-center text-slate-400">#</th>
                <th className="py-1.5 px-2 w-[20%]">Fragrance</th>
                <th className="py-1.5 px-2 w-[16%]">{BATCH_VARIANTS_NAME_LABEL}</th>
                <th className="py-1.5 px-2 w-[34%]">Qty &amp; Variants</th>
                <th className="py-1.5 px-2 w-[9%] text-right">Subtotal</th>
                <th className="py-1.5 px-2 w-[17%] text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {persistedRows.map((row, idx) => (
                <PersistedBatchRow
                  key={row.id}
                  layout="table"
                  orderId={order.id}
                  index={idx}
                  row={row}
                  datalistId={datalistId}
                  quickSizeOptions={quickSizeOptions}
                  isReadOnly={isReadOnly}
                  onUpdateBatchDetail={onUpdateBatchDetail}
                  onDeleteBatchDetail={onDeleteBatchDetail}
                  onDirtyChange={handleRowDirtyChange}
                />
              ))}

              {drafts.map((draft, dIdx) => {
                const draftTotal = sumDraftVariantQty(draft.variants);

                return (
                  <tr
                    key={draft.tempId}
                    data-batch-draft
                    className="bg-indigo-50/40 ring-1 ring-inset ring-indigo-200 align-top"
                  >
                    <td className="py-2 px-2 text-center">
                      <span
                        className="inline-flex items-center justify-center rounded-md bg-indigo-600 px-1.5 py-0.5 text-[10px] font-bold text-white"
                        title={`New fragrance entry #${persistedRows.length + dIdx + 1}`}
                      >
                        New
                      </span>
                    </td>
                    <td className="py-2 px-2 min-w-0">
                      <input
                        id={`draft-frag-${draft.tempId}`}
                        type="text"
                        list={datalistId}
                        maxLength={120}
                        autoFocus
                        value={draft.fragrance_name}
                        aria-label={`New fragrance name #${persistedRows.length + dIdx + 1}`}
                        placeholder="Enter fragrance name (e.g. Royal Oud Oil)"
                        onChange={(e) => {
                          const val = e.target.value;
                          updateDraftField(draft.tempId, (d) => ({
                            ...d,
                            fragrance_name: val,
                            error: null,
                          }));
                        }}
                        onKeyDown={handleDraftKeyDown(draft.tempId)}
                        className="w-full rounded-lg border border-indigo-300 bg-white px-2 py-1 text-xs font-semibold text-slate-900 focus:border-indigo-500 focus:outline-none"
                      />
                      {draft.error && (
                        <p className="text-[11px] font-medium text-rose-600 mt-1">{draft.error}</p>
                      )}
                    </td>
                    <td className="py-2 px-2 min-w-0">
                      <input
                        id={`draft-party-${draft.tempId}`}
                        type="text"
                        maxLength={120}
                        value={draft.party_name}
                        aria-label={
                          dIdx === 0
                            ? BATCH_VARIANTS_NAME_LABEL
                            : `${BATCH_VARIANTS_NAME_LABEL} #${dIdx + 1}`
                        }
                        placeholder="Enter variant name (e.g. Amber Reserve)"
                        onChange={(e) => {
                          const val = e.target.value;
                          updateDraftField(draft.tempId, (d) => ({
                            ...d,
                            party_name: val,
                            error: null,
                          }));
                        }}
                        onKeyDown={handleDraftKeyDown(draft.tempId)}
                        className="w-full rounded-lg border border-indigo-300 bg-white px-2 py-1 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none"
                      />
                    </td>
                    <td className="py-2 px-2 min-w-0">{renderDraftVariantsEditor(draft)}</td>
                    <td className="py-2 px-2 text-right">
                      <span className="inline-flex items-center justify-end rounded-md bg-indigo-100/80 border border-indigo-200 px-1.5 py-0.5 text-[11px] font-mono font-bold text-indigo-800 whitespace-nowrap">
                        <span className="sr-only">Subtotal: </span>
                        {draftTotal.toLocaleString()}
                      </span>
                    </td>
                    <td className="py-2 px-1.5 text-right">
                      <div className="inline-flex flex-col items-end gap-1">
                        <div className="inline-flex items-center justify-end gap-1">
                          <button
                            type="button"
                            disabled={draft.saving}
                            onClick={() => void handleSaveDraft(draft.tempId)}
                            title="Save fragrance (Ctrl+Enter)"
                            className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-bold text-white hover:bg-slate-800 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
                          >
                            {draft.saving ? (
                              <Loader2 className="h-3 w-3 animate-spin shrink-0" />
                            ) : (
                              <Save className="h-3 w-3 shrink-0" />
                            )}
                            <span>Save Fragrance</span>
                          </button>
                          <button
                            type="button"
                            disabled={draft.saving}
                            onClick={() =>
                              setDrafts((prev) => prev.filter((d) => d.tempId !== draft.tempId))
                            }
                            className="p-1 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 transition cursor-pointer disabled:opacity-50 shrink-0"
                            title="Discard new fragrance draft"
                            aria-label="Discard new fragrance draft"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <span className="text-[10px] text-slate-400 font-mono">
                          Enter: next &bull; Ctrl+↵: save
                        </span>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Mobile Stacked Card Fallback */}
      {hasEntries && !effectiveDesktopLayout && (
        <div className="space-y-2.5">
          {persistedRows.map((row, idx) => (
            <PersistedBatchRow
              key={`card-${row.id}`}
              layout="card"
              orderId={order.id}
              index={idx}
              row={row}
              datalistId={datalistId}
              quickSizeOptions={quickSizeOptions}
              isReadOnly={isReadOnly}
              onUpdateBatchDetail={onUpdateBatchDetail}
              onDeleteBatchDetail={onDeleteBatchDetail}
              onDirtyChange={handleRowDirtyChange}
            />
          ))}

          {drafts.map((draft, dIdx) => {
            const draftTotal = sumDraftVariantQty(draft.variants);

            return (
              <div
                key={draft.tempId}
                data-batch-draft
                className="rounded-xl border-2 border-indigo-300 bg-white p-3 shadow-sm space-y-2.5"
              >
                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-700">
                      New Fragrance #{persistedRows.length + dIdx + 1}
                    </span>
                    <span className="text-[11px] font-mono font-bold text-indigo-700">
                      Subtotal: {draftTotal.toLocaleString()}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={draft.saving}
                    onClick={() =>
                      setDrafts((prev) => prev.filter((d) => d.tempId !== draft.tempId))
                    }
                    className="text-xs text-slate-500 hover:text-rose-600 inline-flex items-center gap-1 cursor-pointer min-h-[40px] px-1"
                    aria-label="Discard new fragrance draft"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Discard
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label
                      htmlFor={`draft-frag-${draft.tempId}`}
                      className="block text-[10px] font-bold uppercase tracking-wider text-slate-600 mb-1"
                    >
                      Fragrance <span className="text-rose-500">*</span>
                    </label>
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
                        updateDraftField(draft.tempId, (d) => ({
                          ...d,
                          fragrance_name: val,
                          error: null,
                        }));
                      }}
                      onKeyDown={handleDraftKeyDown(draft.tempId)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:border-indigo-500 focus:outline-none min-h-[40px]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`draft-party-${draft.tempId}`}
                      className="block text-[10px] font-bold uppercase tracking-wider text-slate-600 mb-1"
                    >
                      {BATCH_VARIANTS_NAME_LABEL}
                    </label>
                    <input
                      id={`draft-party-${draft.tempId}`}
                      type="text"
                      maxLength={120}
                      value={draft.party_name}
                      placeholder="Enter variant name (e.g. Amber Reserve)"
                      onChange={(e) => {
                        const val = e.target.value;
                        updateDraftField(draft.tempId, (d) => ({
                          ...d,
                          party_name: val,
                          error: null,
                        }));
                      }}
                      onKeyDown={handleDraftKeyDown(draft.tempId)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none min-h-[40px]"
                    />
                  </div>
                </div>

                <div className="space-y-1.5 pt-1 border-t border-slate-100">
                  <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-600">
                    Qty &amp; Variants <span className="text-rose-500">*</span>
                  </span>
                  {renderDraftVariantsEditor(draft)}
                  {draft.error && (
                    <p className="text-[11px] font-medium text-rose-600">{draft.error}</p>
                  )}
                </div>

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
            );
          })}
        </div>
      )}
    </div>
  );
}
