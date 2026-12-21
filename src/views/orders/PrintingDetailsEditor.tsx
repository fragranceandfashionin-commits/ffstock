import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import { QuantityInput } from '@/components/ui';
import { COMMON_PRINTING_DESIGNS } from '@/lib/constants';
import type {
  Item,
  MaterialAllocation,
  PrintingBottleEntry,
  PrintingVariantEntry,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { classNames } from '@/lib/utils';
import {
  PRESET_SIZES,
  groupItemsByCategory,
  isAllocationApplicable,
  normalizePrintingDetails,
  serializePrintingDetails,
  sumPrintingDetailsQty,
  type PrintingTrackEntry,
} from './orderBomUtils';

type DraftVariantRow = {
  key: string;
  variant_name: string;
  process: string;
  qty: string;
};

type DraftBottleGroup = {
  key: string;
  bottle_name: string;
  variants: DraftVariantRow[];
};

function makeKey(prefix: string): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? `${prefix}-${crypto.randomUUID()}`
    : `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function toDraftGroups(
  details: PrintingBottleEntry[] | null | undefined,
  defaultQtyStr: string,
  prevGroups?: DraftBottleGroup[]
): DraftBottleGroup[] {
  const normalized = normalizePrintingDetails(details);
  if (normalized.length === 0) {
    return [
      {
        key: prevGroups?.[0]?.key ?? makeKey('pb'),
        bottle_name: '',
        variants: [
          {
            key: prevGroups?.[0]?.variants[0]?.key ?? makeKey('pv'),
            variant_name: '',
            process: '',
            qty: defaultQtyStr,
          },
        ],
      },
    ];
  }

  return normalized.map((b, bIdx) => ({
    key: prevGroups?.[bIdx]?.key ?? makeKey('pb'),
    bottle_name: b.bottle_name,
    variants: b.variants.map((v, vIdx) => ({
      key: prevGroups?.[bIdx]?.variants[vIdx]?.key ?? makeKey('pv'),
      variant_name: v.variant_name,
      process: v.process,
      qty: String(v.qty),
    })),
  }));
}

function extractValidPrintingEntries(groups: DraftBottleGroup[]): {
  entries: PrintingBottleEntry[];
  hasIncompleteWithText: boolean;
  hasAnyText: boolean;
} {
  const entries: PrintingBottleEntry[] = [];
  let hasIncompleteWithText = false;
  let hasAnyText = false;

  for (const g of groups) {
    const bottleName = g.bottle_name.trim().slice(0, 120);
    if (bottleName) hasAnyText = true;
    const validVariants: PrintingVariantEntry[] = [];

    for (const v of g.variants) {
      const variantName = v.variant_name.trim().slice(0, 60);
      const process = v.process.trim().slice(0, 120);
      const lineHasText = Boolean(bottleName || variantName || process);
      if (variantName || process) hasAnyText = true;

      const trimmedQty = v.qty.trim();
      const parsedQty = Number(trimmedQty);
      const isValidQty =
        Boolean(trimmedQty) && Number.isInteger(parsedQty) && parsedQty >= 1 && parsedQty <= 99_999_999;

      if (lineHasText) {
        if (isValidQty) {
          validVariants.push({
            variant_name: variantName,
            process,
            qty: parsedQty,
          });
        } else {
          hasIncompleteWithText = true;
        }
      }
    }

    if (validVariants.length > 0) {
      entries.push({
        bottle_name: bottleName,
        variants: validVariants,
      });
    }
  }

  return { entries, hasIncompleteWithText, hasAnyText };
}

export type PrintingDraftReadResult =
  | { valid: true; entries: PrintingBottleEntry[] | undefined }
  | { valid: false; error: string };

export type PrintingDetailsEditorProps = {
  layout: 'table' | 'card';
  alloc: MaterialAllocation;
  allAllocations: MaterialAllocation[];
  order: UnifiedProductionOrder;
  items: Item[];
  isReadOnly: boolean;
  isReceived: boolean;
  draftGetterRef?: React.MutableRefObject<(() => PrintingDraftReadResult) | null>;
  skipFlushOnUnmountRef?: React.MutableRefObject<boolean>;
  sharedTrackRef?: React.MutableRefObject<Map<string, PrintingTrackEntry>>;
  onCommitPrintingDetails: (nextDetails: PrintingBottleEntry[]) => Promise<boolean> | void;
};

export const PrintingDetailsEditor = memo(function PrintingDetailsEditor({
  layout,
  alloc,
  allAllocations,
  order,
  items,
  isReadOnly,
  isReceived,
  draftGetterRef,
  skipFlushOnUnmountRef,
  sharedTrackRef,
  onCommitPrintingDetails,
}: PrintingDetailsEditorProps) {
  const isLocked = isReadOnly || isReceived;
  const defaultQtyStr = String(alloc.qty && alloc.qty > 0 ? alloc.qty : order.total_qty || 1);
  const savedNormalized = useMemo(
    () => normalizePrintingDetails(alloc.printing_details),
    [alloc.printing_details]
  );
  const savedSerialized = useMemo(() => JSON.stringify(savedNormalized), [savedNormalized]);

  const [groups, setGroups] = useState<DraftBottleGroup[]>(() =>
    toDraftGroups(savedNormalized, defaultQtyStr)
  );
  const [validationError, setValidationError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);

  const isMountedRef = useRef(true);
  const isFocusedRef = useRef(false);
  const skipNextBlurRef = useRef(false);
  const lastSyncedRef = useRef(savedSerialized);
  const localInFlightRef = useRef<string | null>(null);
  const localFailedRef = useRef<string | null>(null);
  const savedTimerRef = useRef<number | null>(null);

  const getTrack = useCallback(() => {
    if (!sharedTrackRef) return null;
    let entry = sharedTrackRef.current.get(alloc.id);
    if (!entry) {
      entry = { inFlight: null, failed: null, dirty: false };
      sharedTrackRef.current.set(alloc.id, entry);
    }
    return entry;
  }, [sharedTrackRef, alloc.id]);
  const getInFlight = useCallback(
    () => (sharedTrackRef ? (getTrack()?.inFlight ?? null) : localInFlightRef.current),
    [sharedTrackRef, getTrack]
  );
  const setInFlight = useCallback(
    (val: string | null) => {
      localInFlightRef.current = val;
      const t = getTrack();
      if (t) t.inFlight = val;
    },
    [getTrack]
  );
  const getFailed = useCallback(
    () => (sharedTrackRef ? (getTrack()?.failed ?? null) : localFailedRef.current),
    [sharedTrackRef, getTrack]
  );
  const setFailed = useCallback(
    (val: string | null) => {
      localFailedRef.current = val;
      const t = getTrack();
      if (t) t.failed = val;
    },
    [getTrack]
  );

  const draftExtracted = useMemo(() => extractValidPrintingEntries(groups), [groups]);
  const isDirtyDraft = useMemo(() => {
    if (isLocked) return false;
    if (draftExtracted.hasAnyText) {
      return (
        draftExtracted.hasIncompleteWithText ||
        serializePrintingDetails(draftExtracted.entries) !== savedSerialized
      );
    }
    return savedSerialized !== '[]';
  }, [isLocked, draftExtracted, savedSerialized]);

  // Keep shared dirty flag updated synchronously during render and StrictMode-safe via effect
  const currentTrackEntry = getTrack();
  if (currentTrackEntry) {
    currentTrackEntry.dirty = isDirtyDraft;
  }

  useEffect(() => {
    const track = getTrack();
    if (track) track.dirty = isDirtyDraft;
    return () => {
      if (track) track.dirty = false;
    };
  }, [getTrack, isDirtyDraft]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
    };
  }, []);

  const markSaved = () => {
    setJustSaved(true);
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current);
    }
    savedTimerRef.current = window.setTimeout(() => {
      setJustSaved(false);
    }, 1800);
  };

  const bottleListId = useId();
  const variantListId = useId();
  const processListId = useId();

  const bottleSuggestions = useMemo(() => {
    const names = new Set<string>();
    const itemMap = new Map(items.map((i) => [i.id, i]));
    for (const a of allAllocations) {
      if (isAllocationApplicable(a) && (a.component_name || '').toLowerCase().includes('bottle')) {
        if (a.stock_item_id) {
          const linked = itemMap.get(a.stock_item_id);
          if (linked?.name) names.add(linked.name.trim());
        }
        if (a.description?.trim()) {
          names.add(a.description.trim());
        }
      }
    }
    const { suggested } = groupItemsByCategory(items, 'Bottles');
    for (const item of suggested) {
      if (item.name.trim()) names.add(item.name.trim());
    }
    return Array.from(names);
  }, [allAllocations, items]);

  const variantSuggestions = useMemo(() => {
    const names = new Set<string>();
    if (Array.isArray(order.variants)) {
      for (const v of order.variants) {
        const s = String(v ?? '').trim();
        if (s) names.add(s);
      }
    }
    for (const bd of order.batch_details ?? []) {
      for (const bv of bd.variants ?? []) {
        const s = (bv.variant ?? '').trim();
        if (s) names.add(s);
      }
    }
    if (names.size === 0) {
      for (const preset of PRESET_SIZES) names.add(preset);
    }
    return Array.from(names);
  }, [order.variants, order.batch_details]);

  const latestRef = useRef({
    groups,
    isLocked,
    allocStatus: alloc.status,
    skipFlushOnUnmountRef,
    savedSerialized,
    onCommitPrintingDetails,
    getFailed,
    getInFlight,
    setInFlight,
  });
  latestRef.current = {
    groups,
    isLocked,
    allocStatus: alloc.status,
    skipFlushOnUnmountRef,
    savedSerialized,
    onCommitPrintingDetails,
    getFailed,
    getInFlight,
    setInFlight,
  };

  useEffect(() => {
    if (!draftGetterRef) return;
    draftGetterRef.current = (): PrintingDraftReadResult => {
      const cur = latestRef.current;
      const { entries, hasIncompleteWithText, hasAnyText } = extractValidPrintingEntries(cur.groups);
      if (hasAnyText && hasIncompleteWithText) {
        const msg = 'Enter a valid whole number quantity (>= 1) for each printing line.';
        setValidationError(msg);
        return { valid: false, error: msg };
      }
      if (!hasAnyText && cur.savedSerialized === '[]') {
        return { valid: true, entries: undefined };
      }
      const nextSerialized = serializePrintingDetails(entries);
      if (nextSerialized === lastSyncedRef.current) {
        return { valid: true, entries: undefined };
      }
      return { valid: true, entries };
    };
    return () => {
      if (draftGetterRef) {
        draftGetterRef.current = null;
      }
    };
  }, [draftGetterRef]);

  // Flush dirty valid draft if responsive breakpoint unmounts the row
  useEffect(() => {
    return () => {
      const cur = latestRef.current;
      if (cur.skipFlushOnUnmountRef?.current || cur.isLocked || cur.allocStatus === 'not_applicable') return;
      const { entries, hasIncompleteWithText, hasAnyText } = extractValidPrintingEntries(cur.groups);
      if (hasAnyText && hasIncompleteWithText && entries.length === 0) return;
      const nextSerialized = serializePrintingDetails(entries);
      if (
        nextSerialized === cur.getFailed() ||
        nextSerialized === cur.getInFlight()
      ) {
        return;
      }
      if (nextSerialized !== lastSyncedRef.current) {
        lastSyncedRef.current = nextSerialized;
        cur.setInFlight(nextSerialized);
        void cur.onCommitPrintingDetails(entries);
      }
    };
  }, []);

  // Reconcile external updates when editor is idle (do not depend on groups so keystrokes never re-trigger)
  useEffect(() => {
    if (isFocusedRef.current) return;
    const curGroups = latestRef.current.groups;
    if (savedSerialized !== lastSyncedRef.current) {
      const currentValid = extractValidPrintingEntries(curGroups);
      const localSerialized = serializePrintingDetails(currentValid.entries);
      if (localSerialized === lastSyncedRef.current) {
        lastSyncedRef.current = savedSerialized;
        setFailed(null);
        setGroups((prev) => toDraftGroups(savedNormalized, defaultQtyStr, prev));
        setValidationError(null);
      }
    } else if (
      savedSerialized === '[]' &&
      curGroups.length === 1 &&
      curGroups[0].variants.length === 1 &&
      !extractValidPrintingEntries(curGroups).hasAnyText &&
      curGroups[0].variants[0].qty !== defaultQtyStr
    ) {
      setGroups((prev) => toDraftGroups(savedNormalized, defaultQtyStr, prev));
    }
  }, [savedSerialized, savedNormalized, defaultQtyStr, setFailed]);

  const commitDrafts = async (
    candidateGroups: DraftBottleGroup[] = groups,
    options: { showIncompleteError?: boolean } = {}
  ) => {
    isFocusedRef.current = false;
    if (isLocked) return;

    const { entries, hasIncompleteWithText, hasAnyText } = extractValidPrintingEntries(candidateGroups);

    if (!hasAnyText) {
      setValidationError(null);
      if (lastSyncedRef.current !== '[]' && getInFlight() !== '[]') {
        const prevSynced = lastSyncedRef.current;
        lastSyncedRef.current = '[]';
        setInFlight('[]');
        setSaving(true);
        const ok = await onCommitPrintingDetails([]);
        if (getInFlight() === '[]') {
          setInFlight(null);
        }
        if (!isMountedRef.current) return;
        setSaving(false);
        if (ok !== false) {
          setFailed(null);
          markSaved();
        } else {
          lastSyncedRef.current = prevSynced;
          setFailed('[]');
          setValidationError('Save failed — please retry or check database migrations.');
        }
      }
      return;
    }

    if (hasIncompleteWithText) {
      if (options.showIncompleteError !== false) {
        setValidationError('Enter a valid whole number quantity (>= 1) for each printing line.');
      }
      if (entries.length === 0) return;
    } else {
      setValidationError(null);
    }

    const nextSerialized = serializePrintingDetails(entries);
    if (
      nextSerialized !== lastSyncedRef.current &&
      nextSerialized !== getInFlight()
    ) {
      const prevSynced = lastSyncedRef.current;
      lastSyncedRef.current = nextSerialized;
      setInFlight(nextSerialized);
      setSaving(true);
      const ok = await onCommitPrintingDetails(entries);
      if (getInFlight() === nextSerialized) {
        setInFlight(null);
      }
      if (!isMountedRef.current) return;
      setSaving(false);
      if (ok !== false) {
        setFailed(null);
        markSaved();
      } else {
        lastSyncedRef.current = prevSynced;
        setFailed(nextSerialized);
        setValidationError('Save failed — please retry or check database migrations.');
      }
    }
  };

  const revertToSaved = () => {
    isFocusedRef.current = false;
    setFailed(null);
    setGroups((prev) => toDraftGroups(savedNormalized, defaultQtyStr, prev));
    setValidationError(null);
  };

  const handleFocus = () => {
    isFocusedRef.current = true;
    skipNextBlurRef.current = false;
  };

  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    if (skipNextBlurRef.current) {
      skipNextBlurRef.current = false;
      return;
    }
    const container = e.currentTarget.closest('[data-printing-editor]');
    const nextTarget = e.relatedTarget as Node | null;
    const staysInsideEditor = Boolean(container && nextTarget && container.contains(nextTarget));
    void commitDrafts(groups, { showIncompleteError: !staysInsideEditor });
  };

  const handleFieldKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void commitDrafts(groups, { showIncompleteError: true });
      skipNextBlurRef.current = true;
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      skipNextBlurRef.current = true;
      revertToSaved();
      e.currentTarget.blur();
    }
  };

  const updateBottleName = (bIdx: number, value: string) => {
    setFailed(null);
    setValidationError(null);
    setGroups((prev) =>
      prev.map((b, idx) => (idx === bIdx ? { ...b, bottle_name: value } : b))
    );
  };

  const addBottleGroup = () => {
    if (isLocked) return;
    setFailed(null);
    setValidationError(null);
    setGroups((prev) => [
      ...prev,
      {
        key: makeKey('pb'),
        bottle_name: '',
        variants: [{ key: makeKey('pv'), variant_name: '', process: '', qty: '' }],
      },
    ]);
  };

  const removeBottleGroup = (bIdx: number) => {
    if (isLocked || groups.length <= 1) return;
    setFailed(null);
    const next = groups.filter((_, idx) => idx !== bIdx);
    setGroups(next);
    void commitDrafts(next, { showIncompleteError: true });
  };

  const updateVariantField = (
    bIdx: number,
    vIdx: number,
    field: 'variant_name' | 'process' | 'qty',
    value: string
  ) => {
    setFailed(null);
    setValidationError(null);
    setGroups((prev) =>
      prev.map((b, idx) =>
        idx === bIdx
          ? {
              ...b,
              variants: b.variants.map((v, vi) => (vi === vIdx ? { ...v, [field]: value } : v)),
            }
          : b
      )
    );
  };

  const addVariantRow = (bIdx: number) => {
    if (isLocked) return;
    setFailed(null);
    setValidationError(null);
    setGroups((prev) =>
      prev.map((b, idx) =>
        idx === bIdx
          ? {
              ...b,
              variants: [
                ...b.variants,
                { key: makeKey('pv'), variant_name: '', process: '', qty: '' },
              ],
            }
          : b
      )
    );
  };

  const removeVariantRow = (bIdx: number, vIdx: number) => {
    if (isLocked) return;
    const targetBottle = groups[bIdx];
    if (!targetBottle || targetBottle.variants.length <= 1) return;
    setFailed(null);
    const next = groups.map((b, idx) =>
      idx === bIdx
        ? { ...b, variants: b.variants.filter((_, vi) => vi !== vIdx) }
        : b
    );
    setGroups(next);
    void commitDrafts(next, { showIncompleteError: true });
  };

  const totalPrintingQty = sumPrintingDetailsQty(draftExtracted.entries);
  const showTotalFooter =
    draftExtracted.entries.length > 0 &&
    ((order.total_qty > 0 && totalPrintingQty !== order.total_qty) ||
      draftExtracted.entries.length > 1 ||
      draftExtracted.entries[0]?.variants.length > 1);
  const hasQtyMismatch = Boolean(
    draftExtracted.entries.length > 0 &&
      order.total_qty > 0 &&
      totalPrintingQty > 0 &&
      totalPrintingQty !== order.total_qty
  );

  const datalists = (
    <>
      <datalist id={bottleListId}>
        {bottleSuggestions.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <datalist id={variantListId}>
        {variantSuggestions.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <datalist id={processListId}>
        {COMMON_PRINTING_DESIGNS.map((design) => (
          <option key={design} value={design} />
        ))}
      </datalist>
    </>
  );

  if (layout === 'card') {
    return (
      <div className="space-y-2.5" data-printing-editor>
        {datalists}
        {groups.map((bottle, bIdx) => (
          <div
            key={bottle.key}
            className="rounded-lg border border-slate-200 bg-slate-50/60 p-2.5 space-y-2"
          >
            <div>
              <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                Bottle Name {groups.length > 1 ? `#${bIdx + 1}` : ''}
              </span>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  list={bottleListId}
                  maxLength={120}
                  disabled={isLocked}
                  value={bottle.bottle_name}
                  placeholder="e.g. 100ml Clear Glass"
                  aria-label={`Printing bottle name ${bIdx + 1}`}
                  onFocus={handleFocus}
                  onChange={(e) => updateBottleName(bIdx, e.target.value)}
                  onBlur={handleBlur}
                  onKeyDown={handleFieldKeyDown}
                  className={classNames(
                    'flex-1 min-w-0 text-xs px-2 py-1.5 rounded border border-slate-200 bg-white focus:border-indigo-500 min-h-[38px]',
                    isLocked && 'bg-slate-50 text-slate-500 cursor-not-allowed'
                  )}
                />
                {!isLocked && (
                  <button
                    type="button"
                    onClick={addBottleGroup}
                    className="shrink-0 min-w-[36px] min-h-[36px] p-1 rounded border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 flex items-center justify-center cursor-pointer"
                    title="Add another bottle"
                    aria-label="Add bottle"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                )}
                {!isLocked && groups.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeBottleGroup(bIdx)}
                    className="shrink-0 min-w-[36px] min-h-[36px] p-1 rounded border border-slate-200 bg-white text-slate-400 hover:text-rose-600 hover:bg-rose-50 flex items-center justify-center cursor-pointer"
                    title="Remove bottle"
                    aria-label={`Remove bottle ${bIdx + 1}`}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-2">
              {bottle.variants.map((variant, vIdx) => (
                <div
                  key={variant.key}
                  className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-md border border-slate-200/80 bg-white p-2"
                >
                  <div>
                    <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                      Variant Name
                    </span>
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        list={variantListId}
                        maxLength={60}
                        disabled={isLocked}
                        value={variant.variant_name}
                        placeholder="e.g. 50ml"
                        aria-label={`Printing variant name ${bIdx + 1}-${vIdx + 1}`}
                        onFocus={handleFocus}
                        onChange={(e) =>
                          updateVariantField(bIdx, vIdx, 'variant_name', e.target.value)
                        }
                        onBlur={handleBlur}
                        onKeyDown={handleFieldKeyDown}
                        className={classNames(
                          'flex-1 min-w-0 text-xs px-2 py-1.5 rounded border border-slate-200 bg-white focus:border-indigo-500 min-h-[36px]',
                          isLocked && 'bg-slate-50 text-slate-500 cursor-not-allowed'
                        )}
                      />
                      {!isLocked && (
                        <button
                          type="button"
                          onClick={() => addVariantRow(bIdx)}
                          className="shrink-0 min-w-[34px] min-h-[36px] p-1 rounded border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 flex items-center justify-center cursor-pointer"
                          title="Add another variant"
                          aria-label={`Add variant for bottle ${bIdx + 1}`}
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {!isLocked && bottle.variants.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeVariantRow(bIdx, vIdx)}
                          className="shrink-0 min-w-[34px] min-h-[36px] p-1 rounded border border-slate-200 bg-white text-slate-400 hover:text-rose-600 hover:bg-rose-50 flex items-center justify-center cursor-pointer"
                          title="Remove variant"
                          aria-label={`Remove variant ${bIdx + 1}-${vIdx + 1}`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div>
                    <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                      Process
                    </span>
                    <input
                      type="text"
                      list={processListId}
                      maxLength={120}
                      disabled={isLocked}
                      value={variant.process}
                      placeholder="e.g. Gold Foil Stamping"
                      aria-label={`Printing process ${bIdx + 1}-${vIdx + 1}`}
                      onFocus={handleFocus}
                      onChange={(e) => updateVariantField(bIdx, vIdx, 'process', e.target.value)}
                      onBlur={handleBlur}
                      onKeyDown={handleFieldKeyDown}
                      className={classNames(
                        'w-full min-w-0 text-xs px-2 py-1.5 rounded border border-slate-200 bg-white focus:border-indigo-500 min-h-[36px]',
                        isLocked && 'bg-slate-50 text-slate-500 cursor-not-allowed'
                      )}
                    />
                  </div>

                  <div>
                    <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                      Quantity
                    </span>
                    <QuantityInput
                      disabled={isLocked}
                      value={variant.qty}
                      placeholder="Qty"
                      aria-label={`Printing quantity ${bIdx + 1}-${vIdx + 1}`}
                      onFocus={handleFocus}
                      onValueChange={(val) => updateVariantField(bIdx, vIdx, 'qty', val)}
                      onBlur={handleBlur}
                      onKeyDown={handleFieldKeyDown}
                      className={classNames(
                        'w-full min-w-0 text-xs px-2 py-1.5 rounded border border-slate-200 bg-white font-mono focus:border-indigo-500 min-h-[36px]',
                        isLocked && 'bg-slate-50 text-slate-500 cursor-not-allowed'
                      )}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}

        {(validationError || saving || justSaved) && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]" aria-live="polite">
            <div>
              {validationError && (
                <span className="font-medium text-rose-600">{validationError}</span>
              )}
            </div>
            <div>
              {saving && <span className="font-semibold text-indigo-600">Saving…</span>}
              {!saving && justSaved && (
                <span className="inline-flex items-center gap-0.5 font-semibold text-emerald-700">
                  <Check className="h-3 w-3" /> Saved
                </span>
              )}
            </div>
          </div>
        )}

        {(showTotalFooter || (savedNormalized.length === 0 && alloc.description)) && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            {showTotalFooter && (
              <span className="font-mono font-bold text-slate-700 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded">
                Total Printing Qty: {totalPrintingQty.toLocaleString()}
              </span>
            )}
            {hasQtyMismatch && (
              <span className="font-mono font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                Qty ≠ Order ({(order.total_qty ?? 0).toLocaleString()})
              </span>
            )}
            {savedNormalized.length === 0 && alloc.description && (
              <span className="text-slate-500 bg-slate-50 border border-slate-200 px-2 py-0.5 rounded">
                Legacy note: {alloc.description}
              </span>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-1.5 min-w-0" data-printing-editor>
      {datalists}
      {groups.map((bottle, bIdx) => (
        <div
          key={bottle.key}
          className={classNames(
            'grid grid-cols-[minmax(0,16fr)_minmax(0,39fr)] gap-1.5 items-start',
            bIdx > 0 && 'pt-1.5 border-t border-slate-100'
          )}
        >
          {/* Bottle Name + (+) / (×) */}
          <div className="flex items-center gap-1 min-w-0">
            <input
              type="text"
              list={bottleListId}
              maxLength={120}
              disabled={isLocked}
              value={bottle.bottle_name}
              placeholder="Bottle name (e.g. 100ml Clear)"
              aria-label={`Printing bottle name ${bIdx + 1}`}
              onFocus={handleFocus}
              onChange={(e) => updateBottleName(bIdx, e.target.value)}
              onBlur={handleBlur}
              onKeyDown={handleFieldKeyDown}
              className={classNames(
                'flex-1 min-w-0 text-xs px-1.5 py-1 rounded border border-slate-200 bg-white focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500',
                isLocked && 'bg-slate-50 text-slate-500 cursor-not-allowed'
              )}
            />
            {!isLocked && (
              <button
                type="button"
                onClick={addBottleGroup}
                className="shrink-0 p-1 rounded border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 transition cursor-pointer"
                title="Add another bottle"
                aria-label="Add bottle"
              >
                <Plus className="h-3 w-3" />
              </button>
            )}
            {!isLocked && groups.length > 1 && (
              <button
                type="button"
                onClick={() => removeBottleGroup(bIdx)}
                className="shrink-0 p-1 rounded border border-slate-200 bg-white text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition cursor-pointer"
                title="Remove bottle"
                aria-label={`Remove bottle ${bIdx + 1}`}
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          {/* Variant Name (+) | Process | Quantity sub-rows */}
          <div className="space-y-1 min-w-0">
            {bottle.variants.map((variant, vIdx) => (
              <div
                key={variant.key}
                className="grid grid-cols-[minmax(0,15fr)_minmax(0,15fr)_minmax(0,9fr)] gap-1.5 items-center min-w-0"
              >
                <div className="flex items-center gap-1 min-w-0">
                  <input
                    type="text"
                    list={variantListId}
                    maxLength={60}
                    disabled={isLocked}
                    value={variant.variant_name}
                    placeholder="Variant (e.g. 50ml)"
                    aria-label={`Printing variant name ${bIdx + 1}-${vIdx + 1}`}
                    onFocus={handleFocus}
                    onChange={(e) =>
                      updateVariantField(bIdx, vIdx, 'variant_name', e.target.value)
                    }
                    onBlur={handleBlur}
                    onKeyDown={handleFieldKeyDown}
                    className={classNames(
                      'flex-1 min-w-0 text-xs px-1.5 py-1 rounded border border-slate-200 bg-white focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500',
                      isLocked && 'bg-slate-50 text-slate-500 cursor-not-allowed'
                    )}
                  />
                  {!isLocked && (
                    <button
                      type="button"
                      onClick={() => addVariantRow(bIdx)}
                      className="shrink-0 p-1 rounded border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 transition cursor-pointer"
                      title="Add another variant"
                      aria-label={`Add variant for bottle ${bIdx + 1}`}
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  )}
                  {!isLocked && bottle.variants.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeVariantRow(bIdx, vIdx)}
                      className="shrink-0 p-1 rounded border border-slate-200 bg-white text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition cursor-pointer"
                      title="Remove variant"
                      aria-label={`Remove variant ${bIdx + 1}-${vIdx + 1}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>

                <input
                  type="text"
                  list={processListId}
                  maxLength={120}
                  disabled={isLocked}
                  value={variant.process}
                  placeholder="Process (e.g. Gold Foil)"
                  aria-label={`Printing process ${bIdx + 1}-${vIdx + 1}`}
                  onFocus={handleFocus}
                  onChange={(e) => updateVariantField(bIdx, vIdx, 'process', e.target.value)}
                  onBlur={handleBlur}
                  onKeyDown={handleFieldKeyDown}
                  className={classNames(
                    'w-full min-w-0 text-xs px-1.5 py-1 rounded border border-slate-200 bg-white focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500',
                    isLocked && 'bg-slate-50 text-slate-500 cursor-not-allowed'
                  )}
                />

                <QuantityInput
                  disabled={isLocked}
                  value={variant.qty}
                  placeholder="Qty"
                  aria-label={`Printing quantity ${bIdx + 1}-${vIdx + 1}`}
                  onFocus={handleFocus}
                  onValueChange={(val) => updateVariantField(bIdx, vIdx, 'qty', val)}
                  onBlur={handleBlur}
                  onKeyDown={handleFieldKeyDown}
                  className={classNames(
                    'w-full min-w-0 text-xs px-1.5 py-1 rounded border border-slate-200 bg-white font-mono text-center focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500',
                    isLocked && 'bg-slate-50 text-slate-500 cursor-not-allowed'
                  )}
                />
              </div>
            ))}
          </div>
        </div>
      ))}

      {(validationError || saving || justSaved || showTotalFooter || (savedNormalized.length === 0 && alloc.description) || (isReceived && alloc.qty_received != null && alloc.qty_received !== alloc.qty)) && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[10px]" aria-live="polite">
          <div className="flex flex-wrap items-center gap-1.5">
            {validationError && (
              <span className="font-medium text-rose-600">{validationError}</span>
            )}
            {saving && <span className="font-semibold text-indigo-600">Saving…</span>}
            {!saving && justSaved && (
              <span className="inline-flex items-center gap-0.5 font-semibold text-emerald-700">
                <Check className="h-3 w-3" /> Saved
              </span>
            )}
            {savedNormalized.length === 0 && alloc.description && (
              <span
                className="text-slate-500 bg-slate-50 border border-slate-200 px-1.5 py-0.5 rounded truncate max-w-[320px]"
                title={alloc.description}
              >
                Legacy note: {alloc.description}
              </span>
            )}
            {isReceived && alloc.qty_received != null && alloc.qty_received !== alloc.qty && (
              <span className="font-mono font-bold text-emerald-700">
                Inwarded: {alloc.qty_received.toLocaleString()}
              </span>
            )}
          </div>
          {showTotalFooter && (
            <div className="flex items-center gap-1.5 ml-auto">
              <span className="font-mono font-bold text-slate-700 bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded">
                Total: {totalPrintingQty.toLocaleString()}
              </span>
              {hasQtyMismatch && (
                <span
                  className="font-mono font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded"
                  title={`Printing total (${totalPrintingQty}) differs from order total (${order.total_qty})`}
                >
                  Qty ≠ Order
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
