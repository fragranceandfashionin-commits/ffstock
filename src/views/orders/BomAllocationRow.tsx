import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Package,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { CompactSearchSelect, QuantityInput, type SearchSelectOption } from '@/components/ui';
import type {
  FinishingLotStatus,
  Item,
  MaterialAllocation,
  PrintingBottleEntry,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { summarizeCoatingAllocation } from '@/lib/queries/finishing';
import { classNames, getTodayDateString } from '@/lib/utils';
import { CoatingStatusBadge } from './CoatingStatusBadge';
import { NotApplicableButton } from './NotApplicableButton';
import { PrintingDetailsEditor, type PrintingDraftReadResult } from './PrintingDetailsEditor';
import {
  buildSkuOptionsForComponent,
  buildSupplierOptions,
  getCategoryForComponent,
  getSpecPlaceholderForComponent,
  isAllocationApplicable,
  isAllocationDeletable,
  isCoatingComponent,
  isPrintingComponent,
  isServiceComponent,
  sumPrintingDetailsQty,
  type PrintingTrackEntry,
} from './orderBomUtils';
import type { AllocationDraftOverride } from './useUnifiedOrdersData';

export type BomAllocationRowProps = {
  index: number;
  alloc: MaterialAllocation;
  allAllocations: MaterialAllocation[];
  order: UnifiedProductionOrder;
  items: Item[];
  suppliers: Supplier[];
  canEditOrders: boolean;
  canAllocateStockBom: boolean;
  canReverseAllocation: boolean;
  canAccessItems: boolean;
  canSendCoating?: boolean;
  canReceiveCoating?: boolean;
  canAccessOutward?: boolean;
  finishingLots?: FinishingLotStatus[];
  onOpenOutwardForCoating?: (params: { orderId: string; batchId?: string; highlightStageName?: string }) => void;
  isArchived: boolean;
  isDuplicating: boolean;
  layout?: 'table' | 'card';
  printingTableMode?: boolean;
  today?: string;
  onFieldChange: (
    allocationId: string,
    field: keyof MaterialAllocation,
    value: string | number | PrintingBottleEntry[] | null
  ) => Promise<boolean>;
  onDuplicateRow: (orderId: string, alloc: MaterialAllocation) => void;
  onDeleteRow: (allocationId: string, componentName: string) => void;
  onInitiateReceive: (
    alloc: MaterialAllocation,
    order: UnifiedProductionOrder,
    drafts?: AllocationDraftOverride
  ) => void;
  onOpenCustomReceive: (
    alloc: MaterialAllocation,
    order: UnifiedProductionOrder,
    drafts?: AllocationDraftOverride
  ) => void;
  onRevertAllocation: (alloc: MaterialAllocation, orderStatus: UnifiedProductionOrder['status']) => void;
  onMarkNotApplicable?: (
    alloc: MaterialAllocation,
    order: UnifiedProductionOrder
  ) => Promise<boolean> | void;
  onOpenNewSkuModal: (target: {
    id: string;
    component_name: string;
    initialCategory: string;
    initialName: string;
  }) => void;
  onNavigateToBatch: (batchNo: string) => void;
  sharedPrintingTrackRef?: React.MutableRefObject<Map<string, PrintingTrackEntry>>;
  supplierOptionsOverride?: SearchSelectOption[];
  skuOptionsOverride?: SearchSelectOption[];
};

export const BomAllocationRow = memo(function BomAllocationRow({
  index,
  alloc,
  allAllocations,
  order,
  items,
  suppliers,
  canEditOrders,
  canAllocateStockBom,
  canReverseAllocation,
  canAccessItems,
  canSendCoating = false,
  canReceiveCoating = false,
  canAccessOutward = false,
  finishingLots,
  onOpenOutwardForCoating,
  isArchived,
  isDuplicating,
  layout = 'table',
  printingTableMode = false,
  today,
  onFieldChange,
  onDuplicateRow,
  onDeleteRow,
  onInitiateReceive,
  onOpenCustomReceive,
  onRevertAllocation,
  onMarkNotApplicable,
  onOpenNewSkuModal,
  onNavigateToBatch,
  sharedPrintingTrackRef,
  supplierOptionsOverride,
  skuOptionsOverride,
}: BomAllocationRowProps) {
  const isReceived = alloc.status === 'received';
  const isCoatingRow = isCoatingComponent(alloc.component_name);
  const coatingSummary = useMemo(
    () => (isCoatingRow ? summarizeCoatingAllocation(finishingLots) : null),
    [isCoatingRow, finishingLots]
  );
  const hasActiveCoatingHistory = Boolean(coatingSummary?.hasActiveHistory);
  const isReadOnly = !canEditOrders || isArchived;
  const isCoatingLocked = isReadOnly || hasActiveCoatingHistory;
  const canReceiveRow =
    !isArchived &&
    (canEditOrders ||
      (alloc.source === 'stock' && canAllocateStockBom) ||
      (isCoatingRow && (canSendCoating || canReceiveCoating)));
  const isService = isServiceComponent(alloc.component_name);
  const isPrintingRow = isPrintingComponent(alloc.component_name);
  const assignedItem = items.find((i) => i.id === alloc.stock_item_id);
  const effectiveToday = today ?? getTodayDateString();
  const printingDraftGetterRef = useRef<(() => PrintingDraftReadResult) | null>(null);

  // Draft-isolated state for qty, description, timeline, location
  const savedQtyStr = String(alloc.qty && alloc.qty > 0 ? alloc.qty : order.total_qty || 1);
  const savedDesc = alloc.description ?? '';
  const savedTimeline = alloc.timeline ?? '';
  const savedLocation = alloc.location ?? 'Raw Stock Bay A';

  const [draftQty, setDraftQty] = useState(savedQtyStr);
  const [draftDesc, setDraftDesc] = useState(savedDesc);
  const [draftTimeline, setDraftTimeline] = useState(savedTimeline);
  const [draftLocation, setDraftLocation] = useState(savedLocation);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  const skipFlushOnUnmountRef = useRef(false);
  const focusedFieldRef = useRef<'qty' | 'desc' | 'timeline' | 'location' | null>(null);
  const savedTimerRef = useRef<number | null>(null);
  const errorTimerRef = useRef<number | null>(null);
  const lastSyncedRef = useRef({
    qty: savedQtyStr,
    desc: savedDesc,
    timeline: savedTimeline,
    location: savedLocation,
  });

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
      if (errorTimerRef.current !== null) window.clearTimeout(errorTimerRef.current);
    };
  }, []);

  const flashSaved = () => {
    setInlineError(null);
    setJustSaved(true);
    if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
    savedTimerRef.current = window.setTimeout(() => setJustSaved(false), 1800);
  };

  const flashError = (msg: string) => {
    setJustSaved(false);
    setInlineError(msg);
    if (errorTimerRef.current !== null) window.clearTimeout(errorTimerRef.current);
    errorTimerRef.current = window.setTimeout(() => setInlineError(null), 2600);
  };

  const latestDraftRef = useRef({
    draftQty,
    draftDesc,
    draftTimeline,
    draftLocation,
    alloc,
    isReadOnly,
    isReceived,
    onFieldChange,
  });
  latestDraftRef.current = {
    draftQty,
    draftDesc,
    draftTimeline,
    draftLocation,
    alloc,
    isReadOnly,
    isReceived,
    onFieldChange,
  };

  // Flush any active dirty draft when crossing responsive breakpoints unmounts the row
  useEffect(() => {
    const synced = lastSyncedRef.current;
    return () => {
      if (skipFlushOnUnmountRef.current) return;
      const cur = latestDraftRef.current;
      if (cur.isReadOnly || cur.alloc.status === 'not_applicable') return;
      const trimmedDesc = cur.draftDesc.trim();
      if (trimmedDesc !== synced.desc && trimmedDesc !== (cur.alloc.description ?? '')) {
        synced.desc = trimmedDesc;
        void cur.onFieldChange(cur.alloc.id, 'description', trimmedDesc || null);
      }
      if (cur.draftTimeline === '' || /^\d{4}-\d{2}-\d{2}$/.test(cur.draftTimeline)) {
        if (
          cur.draftTimeline !== synced.timeline &&
          cur.draftTimeline !== (cur.alloc.timeline ?? '')
        ) {
          synced.timeline = cur.draftTimeline;
          void cur.onFieldChange(cur.alloc.id, 'timeline', cur.draftTimeline || null);
        }
      }
      if (!cur.isReceived) {
        const parsedQty = parseInt(cur.draftQty, 10);
        if (
          Number.isFinite(parsedQty) &&
          parsedQty > 0 &&
          String(parsedQty) !== synced.qty &&
          parsedQty !== cur.alloc.qty
        ) {
          synced.qty = String(parsedQty);
          void cur.onFieldChange(cur.alloc.id, 'qty', parsedQty);
        }
        const trimmedLoc = cur.draftLocation.trim();
        const normalizedLoc = trimmedLoc || 'Raw Stock Bay A';
        if (normalizedLoc !== synced.location && trimmedLoc !== (cur.alloc.location ?? '')) {
          synced.location = normalizedLoc;
          void cur.onFieldChange(cur.alloc.id, 'location', trimmedLoc || null);
        }
      }
    };
  }, []);

  useEffect(() => {
    if (
      focusedFieldRef.current !== 'qty' &&
      draftQty === lastSyncedRef.current.qty &&
      savedQtyStr !== lastSyncedRef.current.qty
    ) {
      lastSyncedRef.current.qty = savedQtyStr;
      setDraftQty(savedQtyStr);
    }
  }, [savedQtyStr, draftQty]);

  useEffect(() => {
    if (
      focusedFieldRef.current !== 'desc' &&
      draftDesc === lastSyncedRef.current.desc &&
      savedDesc !== lastSyncedRef.current.desc
    ) {
      lastSyncedRef.current.desc = savedDesc;
      setDraftDesc(savedDesc);
    }
  }, [savedDesc, draftDesc]);

  useEffect(() => {
    if (
      focusedFieldRef.current !== 'timeline' &&
      draftTimeline === lastSyncedRef.current.timeline &&
      savedTimeline !== lastSyncedRef.current.timeline
    ) {
      lastSyncedRef.current.timeline = savedTimeline;
      setDraftTimeline(savedTimeline);
    }
  }, [savedTimeline, draftTimeline]);

  useEffect(() => {
    if (
      focusedFieldRef.current !== 'location' &&
      draftLocation === lastSyncedRef.current.location &&
      savedLocation !== lastSyncedRef.current.location
    ) {
      lastSyncedRef.current.location = savedLocation;
      setDraftLocation(savedLocation);
    }
  }, [savedLocation, draftLocation]);

  const buildDraftsOverride = (
    printingDraft: PrintingBottleEntry[] | undefined
  ): AllocationDraftOverride => {
    const printingSum = printingDraft ? sumPrintingDetailsQty(printingDraft) : 0;
    const parsedQty = parseInt(draftQty, 10);
    return {
      qty: printingSum > 0 ? printingSum : (Number.isFinite(parsedQty) && parsedQty > 0 ? parsedQty : undefined),
      description: draftDesc.trim() || null,
      ...(printingDraft !== undefined ? { printing_details: printingDraft } : {}),
      timeline: draftTimeline || null,
      location: draftLocation.trim() || 'Raw Stock Bay A',
    };
  };

  const handleReceiveAction = (mode: 'initiate' | 'custom') => {
    if (isReadOnly) {
      if (mode === 'initiate') onInitiateReceive(alloc, order, undefined);
      else onOpenCustomReceive(alloc, order, undefined);
      return;
    }

    let printingDraft: PrintingBottleEntry[] | undefined;
    if (isPrintingRow && printingDraftGetterRef.current) {
      const draftRes = printingDraftGetterRef.current();
      if (!draftRes.valid) {
        flashError('Fix incomplete printing line');
        return;
      }
      printingDraft = draftRes.entries;
    }

    const drafts = buildDraftsOverride(printingDraft);
    if (mode === 'initiate') {
      onInitiateReceive(alloc, order, drafts);
    } else {
      onOpenCustomReceive(alloc, order, drafts);
    }
  };

  const commitField = async (
    field: keyof MaterialAllocation,
    value: string | number | PrintingBottleEntry[] | null
  ): Promise<boolean> => {
    setSaving(true);
    const ok = await onFieldChange(alloc.id, field, value);
    if (!isMountedRef.current) return ok;
    setSaving(false);
    if (ok) {
      flashSaved();
    } else {
      flashError('Save failed — reverted');
    }
    return ok;
  };

  const commitQty = async () => {
    focusedFieldRef.current = null;
    if (isReadOnly || isReceived) return;
    const val = parseInt(draftQty, 10);
    if (!Number.isFinite(val) || val <= 0) {
      if (draftQty !== savedQtyStr) {
        flashError('Qty must be >= 1');
      }
      setDraftQty(savedQtyStr);
      lastSyncedRef.current.qty = savedQtyStr;
      return;
    }
    const nextStr = String(val);
    if (nextStr !== lastSyncedRef.current.qty || val !== alloc.qty) {
      const prevSynced = lastSyncedRef.current.qty;
      lastSyncedRef.current.qty = nextStr;
      setDraftQty(nextStr);
      const ok = await commitField('qty', val);
      if (!ok) {
        lastSyncedRef.current.qty = prevSynced;
        if (isMountedRef.current) setDraftQty(savedQtyStr);
      }
    }
  };

  const commitDesc = async () => {
    focusedFieldRef.current = null;
    if (isReadOnly) return;
    const trimmed = draftDesc.trim();
    if (trimmed !== lastSyncedRef.current.desc || trimmed !== (alloc.description ?? '')) {
      const prevSynced = lastSyncedRef.current.desc;
      lastSyncedRef.current.desc = trimmed;
      setDraftDesc(trimmed);
      const ok = await commitField('description', trimmed || null);
      if (!ok) {
        lastSyncedRef.current.desc = prevSynced;
        if (isMountedRef.current) setDraftDesc(savedDesc);
      }
    }
  };

  const commitTimelineValue = async (val: string) => {
    if (isReadOnly) return;
    if (val !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(val)) return;
    if (val !== lastSyncedRef.current.timeline || val !== (alloc.timeline ?? '')) {
      const prevSynced = lastSyncedRef.current.timeline;
      lastSyncedRef.current.timeline = val;
      const ok = await commitField('timeline', val || null);
      if (!ok) {
        lastSyncedRef.current.timeline = prevSynced;
        if (isMountedRef.current) setDraftTimeline(savedTimeline);
      }
    }
  };

  const commitLocation = async () => {
    focusedFieldRef.current = null;
    if (isReadOnly || isReceived) return;
    const trimmed = draftLocation.trim();
    const normalizedUi = trimmed || 'Raw Stock Bay A';
    if (normalizedUi !== draftLocation) {
      setDraftLocation(normalizedUi);
    }
    if (normalizedUi !== lastSyncedRef.current.location || trimmed !== (alloc.location ?? '')) {
      const prevSynced = lastSyncedRef.current.location;
      lastSyncedRef.current.location = normalizedUi;
      const ok = await commitField('location', trimmed || null);
      if (!ok) {
        lastSyncedRef.current.location = prevSynced;
        if (isMountedRef.current) setDraftLocation(savedLocation);
      }
    }
  };

  const handleOpenSku = () => {
    if (isReadOnly || isReceived) return;
    const specText = draftDesc.trim();
    if (specText !== lastSyncedRef.current.desc && specText !== (alloc.description ?? '')) {
      lastSyncedRef.current.desc = specText;
      setDraftDesc(specText);
      void onFieldChange(alloc.id, 'description', specText || null);
    }
    onOpenNewSkuModal({
      id: alloc.id,
      component_name: alloc.component_name,
      initialCategory: getCategoryForComponent(alloc.component_name),
      initialName: specText,
    });
  };

  const isOverdue =
    !isReceived &&
    alloc.source === 'vendor' &&
    Boolean(draftTimeline && draftTimeline < effectiveToday);

  const sameComponentRows = useMemo(() => {
    const key = (alloc.component_name || '').toLowerCase().trim();
    return allAllocations.filter(
      (a) => isAllocationApplicable(a) && (a.component_name || '').toLowerCase().trim() === key
    );
  }, [allAllocations, alloc.component_name]);
  const isSplitGroup = sameComponentRows.length > 1;
  const splitGroupTotal = useMemo(
    () =>
      sameComponentRows.reduce(
        (sum, row) => sum + (row.qty && row.qty > 0 ? row.qty : 0),
        0
      ),
    [sameComponentRows]
  );
  const isSplitBalanced = isSplitGroup && order.total_qty > 0 && splitGroupTotal === order.total_qty;

  const hasQtyMismatch = Boolean(
    order.total_qty > 0 &&
      alloc.qty &&
      alloc.qty > 0 &&
      !isSplitBalanced &&
      (isSplitGroup ? splitGroupTotal !== order.total_qty : alloc.qty !== order.total_qty)
  );

  const isDeletable = isAllocationDeletable(alloc, allAllocations) && !isReadOnly && !hasActiveCoatingHistory;

  const sourceControl = (
    <div
      className="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-50 text-[10px] font-semibold"
      title={hasActiveCoatingHistory ? 'Locked while coating ledger events exist' : undefined}
    >
      <button
        type="button"
        disabled={isReceived || isCoatingLocked}
        className={classNames(
          'px-2 py-0.5 sm:px-1.5 rounded-md transition min-h-[40px] lg:min-h-0',
          alloc.source === 'vendor'
            ? 'bg-indigo-600 text-white shadow-2xs'
            : 'text-slate-600 hover:text-slate-900',
          isReceived || isCoatingLocked ? 'cursor-not-allowed opacity-75' : 'cursor-pointer'
        )}
        onClick={() => void commitField('source', 'vendor')}
      >
        Vendor
      </button>
      <button
        type="button"
        disabled={isReceived || isCoatingLocked}
        className={classNames(
          'px-2 py-0.5 sm:px-1.5 rounded-md transition min-h-[40px] lg:min-h-0',
          alloc.source === 'stock'
            ? 'bg-emerald-600 text-white shadow-2xs'
            : 'text-slate-600 hover:text-slate-900',
          isReceived || isCoatingLocked ? 'cursor-not-allowed opacity-75' : 'cursor-pointer'
        )}
        onClick={() => void commitField('source', 'stock')}
      >
        Stock
      </button>
    </div>
  );

  const qtyControl = (
    <div className="inline-flex flex-col items-start lg:items-center gap-0.5 w-full min-w-0">
      <div className="inline-flex items-center gap-1 w-full min-w-0 lg:justify-center">
        <QuantityInput
          disabled={isReceived || isCoatingLocked}
          value={draftQty}
          aria-label={`Quantity for ${alloc.component_name}`}
          onFocus={() => {
            focusedFieldRef.current = 'qty';
          }}
          onValueChange={setDraftQty}
          onBlur={() => void commitQty()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void commitQty();
            }
          }}
          className={classNames(
            'w-full min-w-0 text-xs px-2 py-1.5 lg:px-1.5 lg:py-1 rounded border border-slate-200 bg-white font-mono lg:text-center focus:border-indigo-500 min-h-[40px] lg:min-h-0',
            (isReceived || isReadOnly) && 'bg-slate-50 text-slate-500 cursor-not-allowed'
          )}
        />
        {assignedItem?.unit && (
          <span className="text-[10px] text-slate-400 font-mono shrink-0">{assignedItem.unit}</span>
        )}
      </div>
      {isSplitBalanced && (
        <span
          className="text-[10px] font-mono font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 rounded truncate max-w-full"
          title={`Split across ${sameComponentRows.length} rows summing to ${splitGroupTotal.toLocaleString()}`}
        >
          Split {splitGroupTotal.toLocaleString()}
        </span>
      )}
      {hasQtyMismatch && (
        <div className="flex flex-wrap items-center justify-center gap-1 max-w-full">
          <span
            className="text-[10px] font-mono font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1 py-0.5 rounded truncate"
            title={
              isSplitGroup
                ? `Split total (${splitGroupTotal}) differs from order total (${order.total_qty})`
                : `Row planned qty (${alloc.qty}) differs from order total (${order.total_qty})`
            }
          >
            {isSplitGroup ? `Split ${splitGroupTotal.toLocaleString()} ≠ Order` : 'Qty ≠ Order'}
          </span>
          {!isReceived && !isReadOnly && order.total_qty > 0 && !isSplitGroup && (
            <button
              type="button"
              onClick={() => {
                const nextQtyStr = String(order.total_qty);
                setDraftQty(nextQtyStr);
                void commitField('qty', order.total_qty).then((ok) => {
                  if (ok) {
                    lastSyncedRef.current.qty = nextQtyStr;
                  } else {
                    setDraftQty(savedQtyStr);
                  }
                });
              }}
              className="text-[10px] font-semibold text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer"
              title={`Sync quantity to order total (${order.total_qty.toLocaleString()})`}
            >
              Sync {order.total_qty.toLocaleString()}
            </button>
          )}
        </div>
      )}
      {isReceived && alloc.qty_received != null && alloc.qty_received !== alloc.qty && (
        <span className="text-[10px] font-mono font-bold text-emerald-700">
          Inwarded: {alloc.qty_received.toLocaleString()}
        </span>
      )}
    </div>
  );

  const specControl = (
    <input
      type="text"
      value={draftDesc}
      placeholder={getSpecPlaceholderForComponent(alloc.component_name)}
      disabled={isReadOnly}
      aria-label={`Spec / Notes for ${alloc.component_name}`}
      onFocus={() => {
        focusedFieldRef.current = 'desc';
      }}
      onChange={(e) => setDraftDesc(e.target.value)}
      onBlur={() => void commitDesc()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          void commitDesc();
        }
      }}
      className={classNames(
        'w-full min-w-0 text-xs px-2 py-1.5 lg:px-1.5 lg:py-1 rounded border border-slate-200 bg-white focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 min-h-[40px] lg:min-h-0',
        isReadOnly && 'bg-slate-50 text-slate-500 cursor-not-allowed'
      )}
    />
  );

  const skuOptions = useMemo<SearchSelectOption[]>(
    () => skuOptionsOverride ?? buildSkuOptionsForComponent(items, alloc.component_name),
    [skuOptionsOverride, items, alloc.component_name]
  );

  const supplierOptions = useMemo<SearchSelectOption[]>(
    () => supplierOptionsOverride ?? buildSupplierOptions(suppliers),
    [supplierOptionsOverride, suppliers]
  );

  const handleCommitPrintingDetails = useCallback(
    (nextDetails: PrintingBottleEntry[]) =>
      onFieldChange(alloc.id, 'printing_details', nextDetails),
    [onFieldChange, alloc.id]
  );

  const skuControl = isService ? (
    <span
      className="inline-flex items-center text-[11px] text-indigo-700 font-semibold bg-indigo-50 border border-indigo-200 px-2 py-1 rounded max-w-full truncate"
      title="Uses the order's inwarded bottles — no separate stock SKU or inward entry needed"
    >
      Uses Order Bottles
    </span>
  ) : (
    <div className="flex items-center gap-1 w-full min-w-0">
      <CompactSearchSelect
        className="flex-1 min-w-0"
        size="xs"
        disabled={isReceived || isReadOnly}
        value={alloc.stock_item_id || ''}
        options={skuOptions}
        emptyOptionLabel="-- Select Catalog SKU --"
        placeholder="-- Select Catalog SKU --"
        searchPlaceholder="Search SKU name, color, category..."
        ariaLabel={`Stock SKU for ${alloc.component_name}`}
        onCreateNew={
          !isReadOnly && !isReceived
            ? { label: '+ Create New SKU...', onClick: handleOpenSku }
            : undefined
        }
        onChange={(val) => void commitField('stock_item_id', val || null)}
      />
      {!isReadOnly && !isReceived && (
        <button
          type="button"
          onClick={handleOpenSku}
          className="shrink-0 min-w-[40px] min-h-[40px] lg:min-w-0 lg:min-h-0 p-1.5 lg:p-1 rounded border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50 text-slate-600 hover:text-indigo-600 transition-colors cursor-pointer flex items-center justify-center"
          title={`Create and link new SKU for ${alloc.component_name}`}
          aria-label={`Create new SKU for ${alloc.component_name}`}
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );

  const supplierControl =
    alloc.source === 'stock' ? (
      <div className="inline-flex items-center rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700 w-full truncate">
        In-House Stock (N/A)
      </div>
    ) : (
      <CompactSearchSelect
        size="xs"
        disabled={isReceived || isCoatingLocked}
        value={alloc.vendor_id || ''}
        options={supplierOptions}
        emptyOptionLabel="-- Select Supplier --"
        placeholder="-- Select Supplier --"
        searchPlaceholder="Search supplier name..."
        ariaLabel={`Supplier for ${alloc.component_name}`}
        onChange={(val) => void commitField('vendor_id', val || null)}
      />
    );

  const timelineControl = (
    <div className="inline-flex flex-col items-start gap-0.5 min-w-0 max-w-full">
      <input
        type="date"
        value={draftTimeline}
        disabled={isReadOnly}
        aria-label={`Due date for ${alloc.component_name}`}
        onFocus={() => {
          focusedFieldRef.current = 'timeline';
        }}
        onChange={(e) => {
          const val = e.target.value;
          setDraftTimeline(val);
          void commitTimelineValue(val);
        }}
        onBlur={() => {
          focusedFieldRef.current = null;
          void commitTimelineValue(draftTimeline);
        }}
        className={classNames(
          'w-full lg:w-[116px] max-w-full text-[11px] px-1.5 py-1.5 lg:py-1 rounded border bg-white focus:border-indigo-500 font-mono text-slate-800 min-h-[40px] lg:min-h-0',
          isOverdue ? 'border-rose-300 bg-rose-50/40 text-rose-800' : 'border-slate-200',
          isReadOnly && 'bg-slate-50 text-slate-500 cursor-not-allowed'
        )}
      />
      {isOverdue && (
        <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-rose-600">
          <AlertTriangle className="h-2.5 w-2.5" />
          Overdue
        </span>
      )}
    </div>
  );

  const locationControl = isService ? (
    <span className="text-[11px] text-slate-400 italic truncate">Uses Order Batch</span>
  ) : (
    <input
      type="text"
      value={draftLocation}
      disabled={isReceived || isReadOnly}
      placeholder="Bay A"
      aria-label={`Location for ${alloc.component_name}`}
      onFocus={() => {
        focusedFieldRef.current = 'location';
      }}
      onChange={(e) => setDraftLocation(e.target.value)}
      onBlur={() => void commitLocation()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          void commitLocation();
        }
      }}
      className={classNames(
        'w-full min-w-0 text-[11px] px-2 py-1.5 lg:px-1.5 lg:py-1 rounded border border-slate-200 bg-white focus:border-indigo-500 min-h-[40px] lg:min-h-0',
        (isReceived || isReadOnly) && 'bg-slate-50 text-slate-500 cursor-not-allowed'
      )}
    />
  );

  const saveStatusBadge = (saving || justSaved || inlineError) && (
    <span
      aria-live="polite"
      className={classNames(
        'inline-flex items-center gap-0.5 text-[10px] font-semibold',
        inlineError
          ? 'text-rose-600'
          : saving
          ? 'text-indigo-600'
          : 'text-emerald-700'
      )}
    >
      {inlineError ? (
        inlineError
      ) : saving ? (
        'Saving…'
      ) : (
        <>
          <Check className="h-3 w-3" /> Saved
        </>
      )}
    </span>
  );

  const handleMarkNotApplicableClick = async (): Promise<boolean> => {
    if (isReceived || isReadOnly || !onMarkNotApplicable) return false;
    skipFlushOnUnmountRef.current = true;
    const res = await onMarkNotApplicable(alloc, order);
    if (res === false && isMountedRef.current) {
      skipFlushOnUnmountRef.current = false;
    }
    return res !== false;
  };

  const notApplicableButton = !isReadOnly && !isReceived && !hasActiveCoatingHistory && onMarkNotApplicable && (
    <NotApplicableButton
      componentName={alloc.component_name}
      size={layout === 'card' ? 'touch' : 'xs'}
      onTrigger={handleMarkNotApplicableClick}
    />
  );

  const coatingActionLabel =
    coatingSummary && coatingSummary.qtyAtVendor > 0
      ? coatingSummary.qtyStored > 0 || coatingSummary.qtyForwarded > 0 || coatingSummary.qtyScrapped > 0
        ? 'Receive Remaining'
        : 'Receive Coated'
      : 'Send to Coloring';

  const statusActionControl = isCoatingRow ? (
    <div className="flex flex-wrap lg:flex-col items-center lg:items-end gap-1.5 lg:gap-1">
      <CoatingStatusBadge alloc={alloc} lots={finishingLots} compact={layout === 'table'} />
      <div className="inline-flex flex-wrap items-center justify-end gap-1">
        {!isArchived &&
          ((coatingSummary && coatingSummary.qtyAtVendor > 0 && canReceiveCoating) ||
            ((!coatingSummary || coatingSummary.qtyAtVendor === 0) && !isReceived && canSendCoating)) && (
            <button
              type="button"
              onClick={() => handleReceiveAction('initiate')}
              className={classNames(
                'inline-flex items-center gap-1 px-2.5 py-1.5 lg:px-2 lg:py-1 rounded-lg text-xs font-bold text-white shadow-2xs transition cursor-pointer whitespace-nowrap min-h-[40px] lg:min-h-0',
                coatingSummary && coatingSummary.qtyAtVendor > 0
                  ? 'bg-emerald-600 hover:bg-emerald-700'
                  : 'bg-amber-600 hover:bg-amber-700'
              )}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{coatingActionLabel}</span>
            </button>
          )}
        {hasActiveCoatingHistory && !isArchived && canReceiveCoating && coatingSummary?.qtyAtVendor === 0 && (
          <button
            type="button"
            onClick={() => handleReceiveAction('custom')}
            className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-[10px] font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
            title="View Coating ledger history / revert"
          >
            History
          </button>
        )}
        {canAccessOutward && hasActiveCoatingHistory && onOpenOutwardForCoating && (
          <button
            type="button"
            onClick={() =>
              onOpenOutwardForCoating({
                orderId: order.id,
                batchId: finishingLots?.[0]?.batch_id,
                highlightStageName: 'Coloring',
              })
            }
            className="px-2 py-1 rounded-lg border border-indigo-200 bg-indigo-50 text-[10px] font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer whitespace-nowrap"
            title="Open linked order batch in Outward Coloring stage"
          >
            Outward →
          </button>
        )}
        {layout === 'card' && notApplicableButton}
      </div>
    </div>
  ) : isReceived ? (
    <div className="flex flex-wrap lg:flex-col items-center gap-2 lg:gap-1">
      {isService ? (
        <span
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-800 border border-indigo-200"
          title="Finishing stage completed using order's inwarded bottles (no duplicate inward)"
        >
          <CheckCircle2 className="h-3 w-3" />
          Finishing Done
        </span>
      ) : alloc.inward_batch?.batch_no ? (
        canAccessItems ? (
          <button
            type="button"
            onClick={() => onNavigateToBatch(alloc.inward_batch!.batch_no)}
            className="inline-flex items-center gap-1 px-2.5 py-1 lg:px-2 lg:py-0.5 rounded-full text-[11px] font-mono font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 transition cursor-pointer"
            title="Open Inward Batches ledger and focus batch"
          >
            <Package className="h-3 w-3" />
            {alloc.inward_batch.batch_no}
          </button>
        ) : (
          <span
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono font-bold bg-indigo-50 text-indigo-700 border border-indigo-200"
            title="Batch created in Items & Stock"
          >
            <Package className="h-3 w-3" />
            {alloc.inward_batch.batch_no}
          </span>
        )
      ) : alloc.receipt_id ? (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
          <CheckCircle2 className="h-3 w-3" />
          Receipt Inwarded
        </span>
      ) : (
        <span
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-teal-100 text-teal-800 border border-teal-200"
          title="Verified in warehouse stock — deducted when bottles move on the factory floor"
        >
          <CheckCircle2 className="h-3 w-3" />
          Stock Verified
        </span>
      )}

      {canReverseAllocation && !isArchived && (
        <button
          type="button"
          onClick={() => onRevertAllocation(alloc, order.status)}
          className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 hover:text-amber-900 hover:underline cursor-pointer min-h-[34px] lg:min-h-0 px-1.5"
          title="Revert received component back to pending"
        >
          <RotateCcw className="h-3 w-3" />
          Revert
        </button>
      )}
    </div>
  ) : !canReceiveRow ? (
    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200 opacity-80">
      <Clock className="h-3.5 w-3.5" />
      Pending
    </span>
  ) : (
    <div className="inline-flex flex-wrap items-center gap-1">
      <button
        type="button"
        onClick={() => handleReceiveAction('initiate')}
        className={classNames(
          'inline-flex items-center gap-1 px-3 py-1.5 lg:px-2 lg:py-1 rounded-lg text-xs font-bold text-white shadow-2xs transition cursor-pointer whitespace-nowrap min-h-[40px] lg:min-h-0',
          isService
            ? 'bg-indigo-600 hover:bg-indigo-700'
            : alloc.source === 'stock'
            ? 'bg-teal-600 hover:bg-teal-700'
            : 'bg-emerald-600 hover:bg-emerald-700'
        )}
        title={
          isService
            ? 'Mark finishing stage complete (uses already-inwarded bottles — no duplicate inward)'
            : alloc.source === 'stock'
            ? 'Verify / link warehouse stock for this order'
            : alloc.stock_item_id
            ? 'Receive & inward immediately to inventory'
            : 'Link warehouse SKU and inward to inventory'
        }
      >
        <CheckCircle2 className="h-3.5 w-3.5" />
        <span>{isService ? 'Mark Done' : alloc.source === 'stock' ? 'Allocate' : 'Receive'}</span>
      </button>
      <button
        type="button"
        onClick={() => handleReceiveAction('custom')}
        className="min-w-[40px] min-h-[40px] lg:min-w-0 lg:min-h-0 p-1.5 lg:p-1 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition cursor-pointer flex items-center justify-center"
        title={
          isService
            ? 'Custom Processed Qty / Finishing Vendor'
            : 'Custom Qty / Storage Bay / Link SKU'
        }
        aria-label={`Custom receive options for ${alloc.component_name}`}
      >
        <SlidersHorizontal className="h-3.5 w-3.5" />
      </button>
      {layout === 'card' && notApplicableButton}
    </div>
  );

  if (layout === 'card') {
    return (
      <div
        className={classNames(
          'rounded-xl border p-3.5 space-y-3 transition-colors',
          isReceived ? 'border-emerald-200 bg-emerald-50/35' : 'border-slate-200 bg-white'
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[11px] font-mono text-slate-400">#{index + 1}</span>
            <span className="text-sm font-bold text-slate-900 truncate">{alloc.component_name}</span>
            {!isReadOnly && (
              <button
                type="button"
                disabled={isDuplicating}
                onClick={() => onDuplicateRow(order.id, alloc)}
                className={classNames(
                  'shrink-0 min-w-[40px] min-h-[40px] p-1 rounded-md text-indigo-600 hover:text-indigo-800 hover:bg-indigo-50 border border-slate-200 transition-colors cursor-pointer flex items-center justify-center',
                  isDuplicating && 'opacity-50 cursor-wait'
                )}
                title={`Add another ${alloc.component_name} line`}
                aria-label={`Add another ${alloc.component_name} line`}
              >
                <Plus className={classNames('h-3.5 w-3.5', isDuplicating && 'animate-spin')} />
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {sourceControl}
            {isDeletable && (
              <button
                type="button"
                disabled={isReceived}
                onClick={() => onDeleteRow(alloc.id, alloc.component_name)}
                className="min-w-[40px] min-h-[40px] p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition flex items-center justify-center cursor-pointer"
                title="Delete component row"
                aria-label={`Delete ${alloc.component_name}`}
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {isPrintingRow ? (
          <div className="space-y-2.5 text-xs">
            <PrintingDetailsEditor
              layout="card"
              alloc={alloc}
              allAllocations={allAllocations}
              order={order}
              items={items}
              isReadOnly={isReadOnly}
              isReceived={isReceived}
              draftGetterRef={printingDraftGetterRef}
              skipFlushOnUnmountRef={skipFlushOnUnmountRef}
              sharedTrackRef={sharedPrintingTrackRef}
              onCommitPrintingDetails={handleCommitPrintingDetails}
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Supplier
                </span>
                {supplierControl}
              </div>
              <div>
                <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Due Date
                </span>
                {timelineControl}
              </div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            <div>
              <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                Spec / Notes
              </span>
              {specControl}
            </div>
            <div>
              <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                Qty
              </span>
              {qtyControl}
            </div>
            <div>
              <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                Stock SKU
              </span>
              {skuControl}
            </div>
            <div>
              <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                Supplier
              </span>
              {supplierControl}
            </div>
            <div>
              <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                Due Date
              </span>
              {timelineControl}
            </div>
            {!isService && (
              <div>
                <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Location
                </span>
                {locationControl}
              </div>
            )}
          </div>
        )}

        <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-semibold text-slate-500">Status</span>
            {saveStatusBadge}
          </div>
          {statusActionControl}
        </div>
      </div>
    );
  }

  return (
    <tr
      className={classNames(
        'transition-colors align-top',
        isReceived ? 'bg-emerald-50/35' : 'hover:bg-slate-50/80'
      )}
    >
      <td className="py-1.5 px-1.5 text-center text-slate-400 font-mono">{index + 1}</td>
      <td className="py-1.5 px-1.5">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center justify-between gap-1 min-w-0">
            <span className="font-semibold text-slate-900 truncate" title={alloc.component_name}>
              {alloc.component_name}
            </span>
            {!isReadOnly && (
              <button
                type="button"
                disabled={isDuplicating}
                onClick={() => onDuplicateRow(order.id, alloc)}
                className={classNames(
                  'shrink-0 p-0.5 rounded text-indigo-600 hover:text-indigo-800 hover:bg-indigo-50 border border-transparent hover:border-indigo-200 transition-colors cursor-pointer',
                  isDuplicating && 'opacity-50 cursor-wait'
                )}
                title={`Add another ${alloc.component_name} line`}
                aria-label={`Add another ${alloc.component_name} line`}
              >
                <Plus className={classNames('h-3.5 w-3.5', isDuplicating && 'animate-spin')} />
              </button>
            )}
          </div>
          <div>{sourceControl}</div>
        </div>
      </td>
      {printingTableMode && isPrintingRow ? (
        <td colSpan={4} className="py-1.5 px-1.5 align-top">
          <PrintingDetailsEditor
            layout="table"
            alloc={alloc}
            allAllocations={allAllocations}
            order={order}
            items={items}
            isReadOnly={isReadOnly}
            isReceived={isReceived}
            draftGetterRef={printingDraftGetterRef}
            skipFlushOnUnmountRef={skipFlushOnUnmountRef}
            sharedTrackRef={sharedPrintingTrackRef}
            onCommitPrintingDetails={handleCommitPrintingDetails}
          />
        </td>
      ) : (
        <>
          <td className="py-1.5 px-1.5 text-center">{qtyControl}</td>
          <td className="py-1.5 px-1.5">{specControl}</td>
          <td className="py-1.5 px-1.5">{skuControl}</td>
        </>
      )}
      <td className="py-1.5 px-1.5">
        <div className="space-y-1 min-w-0">
          {alloc.source === 'stock' ? (
            <div className="inline-flex items-center rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
              In-House Stock
            </div>
          ) : (
            supplierControl
          )}
          <div className="flex flex-wrap xl:flex-nowrap items-start gap-1 min-w-0">
            {timelineControl}
            {!isService && <div className="flex-1 min-w-[68px]">{locationControl}</div>}
          </div>
        </div>
      </td>
      <td className="py-1.5 px-1.5 text-right">
        <div className="inline-flex flex-col items-end gap-1 max-w-full">
          <div className="inline-flex flex-wrap items-center justify-end gap-1 max-w-full">
            {statusActionControl}
            {isDeletable && (
              <button
                type="button"
                disabled={isReceived}
                onClick={() => onDeleteRow(alloc.id, alloc.component_name)}
                className={classNames(
                  'p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition shrink-0',
                  isReceived ? 'opacity-30 cursor-not-allowed' : 'cursor-pointer'
                )}
                title={isReceived ? 'Cannot delete received allocation' : 'Delete component row'}
                aria-label={`Delete ${alloc.component_name}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {notApplicableButton}
          {saveStatusBadge}
        </div>
      </td>
    </tr>
  );
});
