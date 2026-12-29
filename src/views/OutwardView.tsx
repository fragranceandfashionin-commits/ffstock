import { useEffect, useState, useMemo, useRef, useCallback } from 'react';
import { Boxes, X, Download, FileSpreadsheet } from 'lucide-react';
import {
  Card,
  PageHeader,
  ErrorBanner,
  EmptyState,
  CardSkeleton,
  TableSkeleton,
  Button,
} from '@/components/ui';
import { useToast } from '@/components/Toast';
import { DeliveryChallanModal } from '@/components/DeliveryChallanModal';
import {
  insertStageMovement,
  insertScrapMovement,
  insertDispatch,
  insertSplitStageMovementAndScrap,
  insertMultiVariantStageMovements,
  insertMultiVariantDispatches,
  insertMultiBatchStageMovement,
  insertMultiBatchDispatches,
} from '@/lib/queries';
import { SCRAP_REASONS, COMMON_COLORS, COMMON_PRINTING_DESIGNS } from '@/lib/supabase';
import type { MovementWithRelations, Dispatch, BatchWithRelations } from '@/lib/supabase';
import { getErrorMessage, getTodayDateString, formatNumber, downloadCSV } from '@/lib/utils';
import { sortBatchesByFIFO } from '@/lib/fifo';

// Outward Subcomponents & Types
import type { ActiveAction, BatchSplit } from './outward/types';
import { deriveStageVariants } from './outward/types';
import { BatchSelectorCard } from './outward/BatchSelectorCard';
import { PipelineVisualizer } from './outward/PipelineVisualizer';
import { SingleMovementForm } from './outward/SingleMovementForm';
import { MultiVariantSplitMatrix } from './outward/MultiVariantSplitMatrix';
import { ScrapForm } from './outward/ScrapForm';
import { DispatchForm } from './outward/DispatchForm';
import { type BatchAllocationItem } from './outward/BatchLocationAllocationGrid';
import { MovementAuditTrail } from './outward/MovementAuditTrail';
import { ReversalModal } from '@/components/ReversalModal';
import { useAuth } from '@/lib/auth';
import { useOutwardData } from './outward/useOutwardData';
import { useOutwardFormState } from './outward/useOutwardFormState';
import { filterItemGroupsByOrder } from './outward/itemGroups';
import {
  getColoringLotBreakdown,
  isVendorReceiptRequiredError,
  prioritizeStoredBatchesForColoringFIFO,
  requiresFinishingSyncRpc,
} from './outward/outwardFinishingHelpers';

export type OutwardViewProps = {
  initialBatchId?: string;
  initialMovementId?: string;
  initialOrderId?: string;
  highlightStageName?: string;
};

export function OutwardView({
  initialBatchId,
  initialMovementId,
  initialOrderId,
  highlightStageName,
}: OutwardViewProps = {}) {
  // Data management custom hook
  const {
    stages,
    batches,
    batchId,
    setBatchId,
    stock,
    movements,
    dispatches,
    caps,
    atomizers,
    boxes,
    suppliers,
    finishingLots = [],
    finishingLotsByBatchId,
    pendingCoatingAllocsByOrderId,
    stockSummaryMap,
    loading,
    error,
    selectedBatch,
    processStages,
    qtyAt,
    dispatchedTotal,
    allocatedOutQty,
    allocatedInQty,
    netReceivedQty,
    readyQty,
    inFactory,
    scrappedTotal,
    unitLabel,
    refreshBatchData,
    selectedItemId,
    setSelectedItemId,
    selectedItem,
    itemGroups,
    itemBatches,
    perBatchStock,
    batchStageDetails,
    computeFIFOSplits,
    computeFIFOSplitsFromRemaining,
  } = useOutwardData(initialBatchId);

  // Form state custom hook
  const {
    moveQty,
    setMoveQty,
    moveAllocations,
    handleMoveAllocationChange,
    moveVariantName,
    setMoveVariantName,
    moveColor,
    setMoveColor,
    movePrintingDesign,
    setMovePrintingDesign,
    capName,
    setCapName,
    moveCapItemId,
    setMoveCapItemId,
    atomizerName,
    setAtomizerName,
    moveAtomizerItemId,
    setMoveAtomizerItemId,
    moveBoxName,
    setMoveBoxName,
    moveBoxItemId,
    setMoveBoxItemId,
    moveColoringVendorId,
    setMoveColoringVendorId,
    moveColoringVendorName,
    setMoveColoringVendorName,
    moveRemarks,
    setMoveRemarks,
    moveDoneBy,
    setMoveDoneBy,
    splitScrapEnabled,
    setSplitScrapEnabled,
    splitScrapReason,
    setSplitScrapReason,
    moveMode,
    setMoveMode,
    variantRows,
    setVariantRows,
    scrapQty,
    setScrapQty,
    scrapAllocations,
    handleScrapAllocationChange,
    scrapReason,
    setScrapReason,
    dispatchMode,
    setDispatchMode,
    dispatchQty,
    setDispatchQty,
    dispatchAllocations,
    handleDispatchAllocationChange,
    dispatchVariantName,
    setDispatchVariantName,
    customerName,
    setCustomerName,
    invoiceNo,
    setInvoiceNo,
    dispatchDate,
    setDispatchDate,
    dispatchColor,
    setDispatchColor,
    dispatchPrintingDesign,
    setDispatchPrintingDesign,
    dispatchCapName,
    setDispatchCapName,
    dispatchAtomizerName,
    setDispatchAtomizerName,
    dispatchBoxName,
    setDispatchBoxName,
    dispatchProductSpecs,
    setDispatchProductSpecs,
    submitting,
    setSubmitting,
    formError,
    setFormError,
    resetForm,
  } = useOutwardFormState();

  const lastHandledBatchIdRef = useRef<string | null>(null);
  const actionPanelRef = useRef<HTMLDivElement>(null);

  // Active user action
  const [activeAction, setActiveAction] = useState<ActiveAction>(null);

  const batchMap = useMemo(() => {
    const map = new Map<string, BatchWithRelations>();
    for (const b of batches || []) {
      map.set(b.id, b);
    }
    return map;
  }, [batches]);

  // Derive allocation items for any stage
  const getAllocationItemsForStage = useCallback(
    (stageId: string, allocationsMap: Record<string, string>): BatchAllocationItem[] => {
      return itemBatches
        .map((b) => {
          const stockRecords = perBatchStock.get(b.id) || [];
          const stageRec = stockRecords.find((s) => s.stage_id === stageId);
          const availableQty = stageRec?.qty || 0;
          return {
            batch_id: b.id,
            batch_no: b.batch_no,
            location: b.location || 'Bay Unassigned',
            supplier_name: b.supplier?.name || null,
            received_on: b.received_on || null,
            availableQty,
            allocatedQty: Number(allocationsMap[b.id]) || 0,
          };
        })
        .filter((item) => item.availableQty > 0);
    },
    [itemBatches, perBatchStock]
  );

  const moveAllocationItems = useMemo(() => {
    if (activeAction?.type !== 'stage-move') return [];
    return getAllocationItemsForStage(activeAction.fromStageId, moveAllocations);
  }, [activeAction, getAllocationItemsForStage, moveAllocations]);

  const scrapAllocationItems = useMemo(() => {
    if (activeAction?.type !== 'scrap') return [];
    return getAllocationItemsForStage(activeAction.fromStageId, scrapAllocations);
  }, [activeAction, getAllocationItemsForStage, scrapAllocations]);

  const readyStageId = useMemo(() => {
    return stages?.find((s) => s.name === 'Ready')?.id || '';
  }, [stages]);

  const readyAllocationItems = useMemo(() => {
    if (!readyStageId) return [];
    return getAllocationItemsForStage(readyStageId, dispatchAllocations);
  }, [readyStageId, getAllocationItemsForStage, dispatchAllocations]);

  const [selectedAllocationId, setSelectedAllocationId] = useState('');
  const [selectedSourceLocation, setSelectedSourceLocation] = useState('');
  const [confirmVendorReceipt, setConfirmVendorReceipt] = useState(false);
  const [orderFilterId, setOrderFilterId] = useState<string | null>(initialOrderId ?? null);

  useEffect(() => {
    setOrderFilterId(initialOrderId ?? null);
  }, [initialOrderId]);

  const filteredItemGroups = useMemo(
    () => filterItemGroupsByOrder(itemGroups, orderFilterId),
    [itemGroups, orderFilterId]
  );

  const activeOrderFilterLabel = useMemo(() => {
    if (!orderFilterId || !batches) return null;
    const match = batches.find((b) => b.order_id === orderFilterId);
    return match?.order?.order_no || null;
  }, [orderFilterId, batches]);

  const activeOrderPendingCoatingAllocs = useMemo(() => {
    const orderId = selectedBatch?.order_id;
    return orderId ? pendingCoatingAllocsByOrderId?.get(orderId) ?? [] : [];
  }, [selectedBatch?.order_id, pendingCoatingAllocsByOrderId]);

  const selectedBatchFinishingLots = useMemo(
    () => (selectedBatch ? finishingLotsByBatchId?.get(selectedBatch.id) ?? [] : []),
    [selectedBatch, finishingLotsByBatchId]
  );

  const selectedItemFinishingLots = useMemo(() => {
    const idSet = new Set(itemBatches.map((b) => b.id));
    return finishingLots.filter((l) => idSet.has(l.batch_id));
  }, [finishingLots, itemBatches]);

  const activeSourceStageQtyForFinishing = useMemo(() => {
    if (activeAction?.type !== 'stage-move' && activeAction?.type !== 'scrap') return 0;
    const fId = activeAction.fromStageId;
    return perBatchStock.get(selectedBatch?.id ?? '')?.find((s) => s.stage_id === fId)?.qty ?? 0;
  }, [activeAction, perBatchStock, selectedBatch?.id]);

  const selectedColoringBreakdown = useMemo(
    () =>
      getColoringLotBreakdown({
        stageAvailableQty: activeSourceStageQtyForFinishing,
        lots: selectedBatchFinishingLots,
      }),
    [activeSourceStageQtyForFinishing, selectedBatchFinishingLots]
  );

  const { profile, role, roleDefinition, operatorName, canPerform, canTransitionStage } = useAuth();
  const canConfirmVendorReceipt = role === 'admin' || canPerform('revert_finishing_event');

  const vendorShortfallNotice = useMemo(() => {
    if (activeAction?.type !== 'stage-move') return null;
    const fromSeq = stages?.find((s) => s.id === activeAction.fromStageId)?.sequence_no;
    if (fromSeq !== 2) return null;
    const num = Number(moveQty) || 0;
    const shortfall = selectedColoringBreakdown.needsVendorReceiptForQty(num);
    if (shortfall <= 0) return null;
    return {
      qty: shortfall,
      vendorName: selectedColoringBreakdown.primaryVendorName,
      canConfirm: canConfirmVendorReceipt,
    };
  }, [activeAction, stages, moveQty, selectedColoringBreakdown, canConfirmVendorReceipt]);

  useEffect(() => {
    setSelectedAllocationId(
      activeOrderPendingCoatingAllocs.length === 1 ? activeOrderPendingCoatingAllocs[0].id : ''
    );
    setSelectedSourceLocation('');
    setConfirmVendorReceipt(false);
  }, [selectedBatch?.id, activeAction?.type, activeOrderPendingCoatingAllocs]);

  const fifoSplitsForForm = useMemo(() => {
    if (activeAction?.type !== 'stage-move') return [];
    const num = Number(moveQty) || 0;
    if (num <= 0) return [];
    const rawSplits = computeFIFOSplits(num, activeAction.fromStageId);
    const fromStageObj = stages?.find((s) => s.id === activeAction.fromStageId);
    if (fromStageObj?.sequence_no === 2) {
      return prioritizeStoredBatchesForColoringFIFO({
        qtyNeeded: num,
        fromStageId: activeAction.fromStageId,
        itemBatches,
        perBatchStock,
        finishingLotsByBatchId,
        fallbackSplits: rawSplits,
      });
    }
    return rawSplits;
  }, [activeAction, moveQty, computeFIFOSplits, stages, itemBatches, perBatchStock, finishingLotsByBatchId]);

  // Smooth scroll to action panel when activated
  useEffect(() => {
    if (activeAction && actionPanelRef.current) {
      actionPanelRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [activeAction]);

  // Global Escape key listener to dismiss active action panel
  useEffect(() => {
    const handleGlobalEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && activeAction) {
        setActiveAction(null);
        resetForm();
      }
    };
    window.addEventListener('keydown', handleGlobalEsc);
    return () => window.removeEventListener('keydown', handleGlobalEsc);
  }, [activeAction, resetForm]);

  useEffect(() => {
    if (!moveDoneBy && (profile?.display_name || profile?.email || roleDefinition.name)) {
      setMoveDoneBy(profile?.display_name || profile?.email || roleDefinition.name);
    }
  }, [profile, roleDefinition, moveDoneBy, setMoveDoneBy]);

  // Reversal Modal state
  const [reversalModalOpen, setReversalModalOpen] = useState(false);
  const [reversalTarget, setReversalTarget] = useState<MovementWithRelations | null>(null);

  // Delivery Challan modal
  const [challanModalOpen, setChallanModalOpen] = useState(false);
  const [challanDispatch, setChallanDispatch] = useState<Dispatch | null>(null);

  const toast = useToast();


  // Determine stage flags
  const sourceStage = stages?.find((s) => activeAction?.type === 'stage-move' && s.id === activeAction.fromStageId);
  const targetStage = stages?.find((s) => activeAction?.type === 'stage-move' && s.id === activeAction.toStageId);
  const sourceStageName = sourceStage?.name || '';
  const targetStageName = targetStage?.name || '';

  const isColoringStage = targetStageName.toLowerCase().includes('color') || targetStageName.toLowerCase().includes('coating');
  const isLeavingColoring = sourceStageName.toLowerCase().includes('color') || sourceStageName.toLowerCase().includes('coating');
  const isPrintingStage = targetStageName.toLowerCase().includes('print') || targetStageName.toLowerCase().includes('screen');
  const isLeavingPrinting = sourceStageName.toLowerCase().includes('print') || sourceStageName.toLowerCase().includes('screen');
  const isFillingStage = targetStageName.toLowerCase().includes('fill') || targetStageName.toLowerCase().includes('assembly');
  const isLeavingFilling = sourceStageName.toLowerCase().includes('fill') || sourceStageName.toLowerCase().includes('assembly');
  const isPackagingStage = targetStageName.toLowerCase().includes('pack') || targetStageName.toLowerCase().includes('box') || targetStageName.toLowerCase().includes('monocarton');
  const isLeavingPackaging = sourceStageName.toLowerCase().includes('pack') || sourceStageName.toLowerCase().includes('box') || sourceStageName.toLowerCase().includes('monocarton');

  const allColorSuggestions = useMemo(() => {
    const set = new Set<string>(COMMON_COLORS);
    if (selectedBatch?.color) set.add(selectedBatch.color);
    movements.forEach((m) => {
      if (m.color) set.add(m.color);
    });
    return Array.from(set);
  }, [selectedBatch, movements]);

  const allPrintingSuggestions = useMemo(() => {
    const set = new Set<string>(COMMON_PRINTING_DESIGNS);
    movements.forEach((m) => {
      if (m.printing_design) set.add(m.printing_design);
    });
    return Array.from(set);
  }, [movements]);

  const activeSourceQty = useMemo(() => {
    if (!activeAction) return 0;
    if (activeAction.type === 'stage-move') return qtyAt(activeAction.fromStageId);
    if (activeAction.type === 'scrap') return qtyAt(activeAction.fromStageId);
    if (activeAction.type === 'dispatch') return readyQty;
    return 0;
  }, [activeAction, qtyAt, readyQty]);

  // Variant state synchronization handlers
  const handleUpdateMoveVariantName = (val: string) => {
    setMoveVariantName(val);
    setVariantRows((prev) => {
      if (prev.length === 0) {
        return [
          {
            id: String(Date.now()),
            variant_name: val,
            color: moveColor || selectedBatch?.color || 'Clear',
            printing_design: movePrintingDesign || '',
            cap_name: capName || '',
            cap_item_id: moveCapItemId || '',
            atomizer_name: atomizerName || '',
            atomizer_item_id: moveAtomizerItemId || '',
            box_name: moveBoxName || '',
            box_item_id: moveBoxItemId || '',
            coloring_vendor_id: moveColoringVendorId || '',
            coloring_vendor_name: moveColoringVendorName || '',
            qty: moveQty || String(activeSourceQty),
          },
        ];
      }
      return prev.map((r, idx) => (idx === 0 ? { ...r, variant_name: val } : r));
    });
  };

  const handleUpdateDispatchVariantName = (val: string) => {
    setDispatchVariantName(val);
    setVariantRows((prev) => {
      if (prev.length === 0) {
        return [
          {
            id: String(Date.now()),
            variant_name: val,
            color: dispatchColor || selectedBatch?.color || 'Clear',
            printing_design: dispatchPrintingDesign || '',
            cap_name: dispatchCapName || '',
            atomizer_name: dispatchAtomizerName || '',
            box_name: dispatchBoxName || '',
            qty: dispatchQty || String(readyQty),
          },
        ];
      }
      return prev.map((r, idx) => (idx === 0 ? { ...r, variant_name: val } : r));
    });
  };

  const handleSwitchToSingleMove = () => {
    if (variantRows.length > 0) {
      if (variantRows[0].variant_name !== undefined) setMoveVariantName(variantRows[0].variant_name);
      if (variantRows[0].color) setMoveColor(variantRows[0].color);
      if (variantRows[0].printing_design) setMovePrintingDesign(variantRows[0].printing_design);
      if (variantRows[0].cap_name) setCapName(variantRows[0].cap_name);
      if (variantRows[0].cap_item_id) setMoveCapItemId(variantRows[0].cap_item_id);
      if (variantRows[0].atomizer_name) setAtomizerName(variantRows[0].atomizer_name);
      if (variantRows[0].atomizer_item_id) setMoveAtomizerItemId(variantRows[0].atomizer_item_id);
      if (variantRows[0].box_name) setMoveBoxName(variantRows[0].box_name);
      if (variantRows[0].box_item_id) setMoveBoxItemId(variantRows[0].box_item_id);
      setMoveColoringVendorId(variantRows[0].coloring_vendor_id || '');
      setMoveColoringVendorName(variantRows[0].coloring_vendor_name || '');
    }
    setMoveMode('single');
  };

  const handleSwitchToMultiSplitMove = () => {
    if (variantRows.length === 0 && activeAction?.type === 'stage-move') {
      const derived = deriveStageVariants({
        fromStageId: activeAction.fromStageId,
        movements,
        dispatches,
        selectedBatch,
        availableQty: activeSourceQty,
      });
      const fromStgName = (stages?.find((s) => s.id === activeAction.fromStageId)?.name || '').toLowerCase();
      const toStgName = (stages?.find((s) => s.id === activeAction.toStageId)?.name || '').toLowerCase();
      const isEntering =
        (toStgName.includes('color') || toStgName.includes('coating')) &&
        !(fromStgName.includes('color') || fromStgName.includes('coating'));
      setVariantRows(
        isEntering || fromStgName.includes('raw')
          ? derived.map((v) => ({ ...v, coloring_vendor_id: '', coloring_vendor_name: '' }))
          : derived
      );
    } else if (variantRows.length > 0) {
      setVariantRows((prev) =>
        prev.map((r, idx) => {
          const brand = selectedBatch?.brand_name?.trim() || selectedBatch?.item?.name?.trim() || 'Variant';
          const resolvedRowName =
            r.variant_name?.trim() ||
            (idx === 0 && moveVariantName?.trim() ? moveVariantName.trim() : `${brand} - ${r.color || 'Variant'}`);
          return idx === 0
            ? {
                ...r,
                variant_name: resolvedRowName,
                color: moveColor || r.color,
                printing_design: movePrintingDesign || r.printing_design,
                cap_name: capName || r.cap_name,
                cap_item_id: moveCapItemId || r.cap_item_id,
                atomizer_name: atomizerName || r.atomizer_name,
                atomizer_item_id: moveAtomizerItemId || r.atomizer_item_id,
                box_name: moveBoxName || r.box_name,
                box_item_id: moveBoxItemId || r.box_item_id,
                coloring_vendor_id: moveColoringVendorName.trim()
                  ? moveColoringVendorId
                  : (moveColoringVendorId || r.coloring_vendor_id || ''),
                coloring_vendor_name: moveColoringVendorName || r.coloring_vendor_name || '',
              }
            : {
                ...r,
                variant_name: resolvedRowName,
              };
        })
      );
    }
    setMoveMode('multi-split');
  };

  // Variant row manipulations
  const handleAddVariantRow = () => {
    const nextId = String(Date.now() + Math.random());
    const usedColors = new Set(variantRows.map((r) => r.color));
    const availableColor = COMMON_COLORS.find((c) => !usedColors.has(c)) || COMMON_COLORS[0];
    const lastRow = variantRows[variantRows.length - 1];
    const totalAllocated = variantRows.reduce((sum, r) => sum + (Number(r.qty) || 0), 0);
    const unallocated = Math.max(0, activeSourceQty - totalAllocated);
    const brand = selectedBatch?.brand_name?.trim() || selectedBatch?.item?.name?.trim() || 'Variant';
    const autoVariantName = `${brand} - ${availableColor}`;

    setVariantRows((prev) => [
      ...prev,
      {
        id: nextId,
        variant_name: autoVariantName,
        color: availableColor,
        printing_design: lastRow?.printing_design || movePrintingDesign || '',
        box_name: lastRow?.box_name || moveBoxName || '',
        box_item_id: lastRow?.box_item_id || '',
        cap_name: lastRow?.cap_name || capName || '',
        cap_item_id: lastRow?.cap_item_id || moveCapItemId || '',
        atomizer_name: lastRow?.atomizer_name || atomizerName || '',
        atomizer_item_id: lastRow?.atomizer_item_id || moveAtomizerItemId || '',
        coloring_vendor_id: lastRow
          ? (lastRow.coloring_vendor_id || '')
          : moveColoringVendorId || '',
        coloring_vendor_name: lastRow?.coloring_vendor_name || moveColoringVendorName || '',
        qty: unallocated > 0 ? String(unallocated) : '0',
      },
    ]);
  };

  const handleRemoveVariantRow = (id: string) => {
    if (variantRows.length <= 1) return;
    setVariantRows((prev) => prev.filter((r) => r.id !== id));
  };

  const handleDistributeEvenly = () => {
    if (variantRows.length === 0 || activeSourceQty <= 0) return;
    const count = variantRows.length;
    const baseQty = Math.floor(activeSourceQty / count);
    const remainder = activeSourceQty % count;
    setVariantRows((prev) =>
      prev.map((row, idx) => ({
        ...row,
        qty: String(baseQty + (idx === 0 ? remainder : 0)),
      }))
    );
  };

  // Triggers
  const startStageMove = (fromStageId: string, toStageId: string) => {
    setFormError(null);
    resetForm();

    const available = qtyAt(fromStageId);

    const derivedVariants = deriveStageVariants({
      fromStageId,
      movements,
      dispatches,
      selectedBatch,
      availableQty: available,
    });

    const fromStgName = (stages?.find((s) => s.id === fromStageId)?.name || '').toLowerCase();
    const toStgName = (stages?.find((s) => s.id === toStageId)?.name || '').toLowerCase();
    const isEnteringColoringMove =
      (toStgName.includes('color') || toStgName.includes('coating')) &&
      !(fromStgName.includes('color') || fromStgName.includes('coating'));
    const shouldClearVendor = isEnteringColoringMove || fromStgName.includes('raw');

    const sanitizedVariants = shouldClearVendor
      ? derivedVariants.map((v) => ({ ...v, coloring_vendor_id: '', coloring_vendor_name: '' }))
      : derivedVariants;

    const primaryVariant = sanitizedVariants[0];
    setVariantRows(sanitizedVariants);

    const latestMoveWithVariant = movements.slice().reverse().find((m) => m.variant_name?.trim())?.variant_name?.trim() || '';
    const initialVariant = primaryVariant?.variant_name || latestMoveWithVariant || (selectedBatch?.brand_name ? selectedBatch.brand_name : '');

    setMoveQty(available > 0 ? String(available) : '');
    setMoveVariantName(initialVariant);
    setMoveColor(primaryVariant?.color || selectedBatch?.color || '');
    setMovePrintingDesign(primaryVariant?.printing_design || '');
    setCapName(primaryVariant?.cap_name || selectedBatch?.cap_item?.name || '');
    setMoveCapItemId(primaryVariant?.cap_item_id || selectedBatch?.cap_item_id || '');
    setAtomizerName(primaryVariant?.atomizer_name || selectedBatch?.atomizer_item?.name || '');
    setMoveAtomizerItemId(primaryVariant?.atomizer_item_id || selectedBatch?.atomizer_item_id || '');
    setMoveBoxName(primaryVariant?.box_name || selectedBatch?.box_item?.name || '');
    setMoveBoxItemId(primaryVariant?.box_item_id || selectedBatch?.box_item_id || '');
    setMoveColoringVendorId(shouldClearVendor ? '' : (primaryVariant?.coloring_vendor_id || ''));
    setMoveColoringVendorName(shouldClearVendor ? '' : (primaryVariant?.coloring_vendor_name || ''));
    setMoveRemarks('');
    setMoveDoneBy('');
    setSplitScrapEnabled(false);
    setSplitScrapReason(SCRAP_REASONS[0]);

    if (derivedVariants.length > 1) {
      setMoveMode('multi-split');
    } else {
      setMoveMode('single');
    }

    setActiveAction({ type: 'stage-move', fromStageId, toStageId });
  };

  const startScrap = (fromStageId: string) => {
    setFormError(null);
    resetForm();
    setActiveAction({ type: 'scrap', fromStageId });
  };

  const startDispatch = () => {
    setFormError(null);
    resetForm();

    const readyStageObj = stages?.find((s) => s.name === 'Ready');
    const readyMoves = movements.filter((m) => m.to_stage_id === readyStageObj?.id);
    const latestReadyMove = readyMoves.slice().reverse()[0] || movements.slice().reverse()[0];

    const derivedVariants = readyStageObj
      ? deriveStageVariants({
          fromStageId: readyStageObj.id,
          movements,
          dispatches,
          selectedBatch,
          availableQty: readyQty,
        })
      : [];

    const primaryVariant = derivedVariants[0];

    const derivedVariantName = primaryVariant?.variant_name || latestReadyMove?.variant_name || selectedBatch?.brand_name || '';
    const derivedColor = primaryVariant?.color || latestReadyMove?.color || selectedBatch?.color || '';
    const derivedPrinting = primaryVariant?.printing_design || latestReadyMove?.printing_design || '';
    const derivedCap = primaryVariant?.cap_name || latestReadyMove?.cap_name || selectedBatch?.cap_item?.name || '';
    const derivedAtomizer = primaryVariant?.atomizer_name || latestReadyMove?.atomizer_name || selectedBatch?.atomizer_item?.name || '';
    const derivedBox = primaryVariant?.box_name || latestReadyMove?.box_name || selectedBatch?.box_item?.name || '';

    const specsList = [
      derivedVariantName ? `Variant: ${derivedVariantName}` : '',
      derivedColor ? `Color: ${derivedColor}` : '',
      derivedPrinting ? `Print: ${derivedPrinting}` : '',
      derivedCap ? `Cap: ${derivedCap}` : '',
      derivedAtomizer ? `Pump: ${derivedAtomizer}` : '',
      derivedBox ? `Box: ${derivedBox}` : '',
    ].filter(Boolean).join(' • ');

    setDispatchQty(readyQty > 0 ? String(readyQty) : '');
    setDispatchVariantName(derivedVariantName);
    setCustomerName('');
    setInvoiceNo('');
    setDispatchDate(getTodayDateString());
    setDispatchColor(derivedColor);
    setDispatchPrintingDesign(derivedPrinting);
    setDispatchCapName(derivedCap);
    setDispatchAtomizerName(derivedAtomizer);
    setDispatchBoxName(derivedBox);
    setDispatchProductSpecs(specsList);

    if (derivedVariants.length > 0) {
      setVariantRows(derivedVariants);
      if (derivedVariants.length > 1) {
        setDispatchMode('multi-split');
      } else {
        setDispatchMode('single');
      }
    }

    setActiveAction({ type: 'dispatch' });
  };

  // Submit Stage Move
  const handleMoveSubmit = async () => {
    setFormError(null);
    if (!activeAction || activeAction.type !== 'stage-move') return;
    const { fromStageId: fId, toStageId: tId } = activeAction;
    if (!fId || !tId) return;

    const available = qtyAt(fId);
    const fromStage = stages?.find((s) => s.id === fId);
    const toStage = stages?.find((s) => s.id === tId);
    const fromName = fromStage?.name ?? '';
    const toName = toStage?.name ?? '';

    if (fromStage && toStage && !canTransitionStage(fromStage.sequence_no, toStage.sequence_no)) {
      setFormError(`Your role (${roleDefinition.name}) is not authorized to transition units from ${fromName} to ${toName}.`);
      return;
    }

    const dispatchedStageId = stages?.find((s) => s.name === 'Dispatched')?.id;
    if (tId === dispatchedStageId) {
      setFormError('Stock cannot be transferred to Dispatched via internal stage move. Please use "Dispatch to Customer" to generate invoice and challan records.');
      return;
    }

    const resolveVendorPair = (vId?: string | null, vName?: string | null) => {
      const cleanId = vId?.trim() || null;
      const cleanName =
        vName?.trim() ||
        (cleanId ? suppliers.find((s) => s.id === cleanId)?.name?.trim() || null : null);
      return { coloring_vendor_id: cleanId, coloring_vendor_name: cleanName };
    };

    // Multi-split mode
    if (moveMode === 'multi-split') {
      const batchesWithStock = itemBatches.filter(
        (b) => (perBatchStock.get(b.id)?.find((s) => s.stage_id === fId)?.qty ?? 0) > 0
      );
      if (batchesWithStock.length > 1) {
        setFormError(
          `Multi-variant split matrix is active for single batches. Stock in ${fromName} spans ${batchesWithStock.length} batches. Please use Single Advance mode.`
        );
        return;
      }
      const targetBatchId = batchesWithStock[0]?.id || batchId;

      if (variantRows.length === 0) {
        setFormError('Please add at least one variant row.');
        return;
      }
      for (let i = 0; i < variantRows.length; i++) {
        const row = variantRows[i];
        const q = Number(row.qty);
        if (!row.qty || !Number.isInteger(q) || q <= 0) {
          setFormError(`Row #${i + 1} (${row.color || 'Variant'}) must have a valid whole number quantity greater than 0.`);
          return;
        }
        if (!row.color?.trim() && isColoringStage) {
          setFormError(`Row #${i + 1} must have a color variant selected.`);
          return;
        }
        if (isColoringStage && !row.coloring_vendor_id?.trim() && !row.coloring_vendor_name?.trim()) {
          setFormError(
            `Row #${i + 1} (${row.color || 'Variant'}) must have a Coloring Vendor selected or entered when sending stock to Coloring.`
          );
          return;
        }
        if (!row.printing_design?.trim() && isLeavingPrinting) {
          setFormError(`Row #${i + 1} must have a printing / artwork specification specified when advancing from Printing.`);
          return;
        }
        if (isLeavingFilling) {
          const rowCapId = (row.cap_item_id || moveCapItemId || selectedBatch?.cap_item_id || '').trim();
          const rowCapName = (row.cap_name?.trim() || capName.trim() || selectedBatch?.cap_item?.name || '').trim();
          if (!rowCapId && !rowCapName) {
            setFormError(`Row #${i + 1} (${row.color || 'Variant'}) must have a Cap / Closure specified when advancing from the Filling stage. Bottles cannot move without caps.`);
            return;
          }

          const rowAtomId = (row.atomizer_item_id || moveAtomizerItemId || selectedBatch?.atomizer_item_id || '').trim();
          const rowAtomName = (row.atomizer_name?.trim() || atomizerName.trim() || selectedBatch?.atomizer_item?.name || '').trim();
          if (!rowAtomId && !rowAtomName) {
            setFormError(`Row #${i + 1} (${row.color || 'Variant'}) must have an Atomizer / Pump specified when advancing from the Filling stage. Bottles cannot move without atomizers.`);
            return;
          }
        }
      }

      const totalVariantQty = variantRows.reduce((sum, r) => sum + (Number(r.qty) || 0), 0);
      if (totalVariantQty > available) {
        setFormError(`Total allocated (${formatNumber(totalVariantQty)}) exceeds available stock (${formatNumber(available)} ${unitLabel}) in ${fromName}.`);
        return;
      }

      // Component stock validation (Only when leaving Filling)
      if (isLeavingFilling) {
        const capDemand = new Map<string, number>();
        const atomDemand = new Map<string, number>();
        for (const r of variantRows) {
          const q = Number(r.qty) || 0;
          const cId = r.cap_item_id || moveCapItemId || selectedBatch?.cap_item_id || null;
          const aId = r.atomizer_item_id || moveAtomizerItemId || selectedBatch?.atomizer_item_id || null;
          if (cId && q > 0) capDemand.set(cId, (capDemand.get(cId) ?? 0) + q);
          if (aId && q > 0) atomDemand.set(aId, (atomDemand.get(aId) ?? 0) + q);
        }

        for (const [cId, totalDemand] of capDemand.entries()) {
          const sum = stockSummaryMap.get(cId);
          const avail = sum?.availableStock ?? 0;
          if (avail < totalDemand) {
            setFormError(`Insufficient Cap Stock: "${sum?.item.name || 'Selected Cap'}" has only ${formatNumber(avail)} units available in warehouse, but multi-variant allocation requires ${formatNumber(totalDemand)} units.`);
            return;
          }
        }

        for (const [aId, totalDemand] of atomDemand.entries()) {
          const sum = stockSummaryMap.get(aId);
          const avail = sum?.availableStock ?? 0;
          if (avail < totalDemand) {
            setFormError(`Insufficient Atomizer Stock: "${sum?.item.name || 'Selected Atomizer'}" has only ${formatNumber(avail)} units available in warehouse, but multi-variant allocation requires ${formatNumber(totalDemand)} units.`);
            return;
          }
        }
      }

      // Box stock validation (Only when leaving Packaging or moving direct to Ready)
      if (isLeavingPackaging || (isLeavingFilling && targetStageName.toLowerCase().includes('ready'))) {
        const boxDemand = new Map<string, number>();
        for (const r of variantRows) {
          const q = Number(r.qty) || 0;
          const bId = r.box_item_id || moveBoxItemId || selectedBatch?.box_item_id || null;
          if (bId && q > 0) boxDemand.set(bId, (boxDemand.get(bId) ?? 0) + q);
        }

        for (const [bId, totalDemand] of boxDemand.entries()) {
          const sum = stockSummaryMap.get(bId);
          const avail = sum?.availableStock ?? 0;
          if (avail < totalDemand) {
            setFormError(`Insufficient Box / Packaging Stock: "${sum?.item.name || 'Selected Box'}" has only ${formatNumber(avail)} units available in warehouse, but multi-variant allocation requires ${formatNumber(totalDemand)} units.`);
            return;
          }
        }
      }

      setSubmitting(true);
      try {
        const remainingLoss = available - totalVariantQty;
        const brand = selectedBatch?.brand_name?.trim() || selectedBatch?.item?.name?.trim() || 'Variant';
        const fallbackVariant = moveVariantName.trim() || variantRows[0]?.variant_name?.trim() || brand;

        const variantsPayload = variantRows.map((r) => {
          const resolvedRowVariant =
            r.variant_name?.trim() ||
            (r.color?.trim() ? `${brand} - ${r.color.trim()}` : fallbackVariant) ||
            brand;
          return {
            qty: Number(r.qty),
            variant_name: resolvedRowVariant,
            color: r.color?.trim() || moveColor.trim() || selectedBatch?.color || null,
            printing_design: r.printing_design?.trim() || movePrintingDesign.trim() || null,
            cap_name: r.cap_name?.trim() || capName.trim() || selectedBatch?.cap_item?.name || null,
            atomizer_name: r.atomizer_name?.trim() || atomizerName.trim() || selectedBatch?.atomizer_item?.name || null,
            box_name: r.box_name?.trim() || moveBoxName.trim() || selectedBatch?.box_item?.name || null,
            box_item_id: r.box_item_id || moveBoxItemId || selectedBatch?.box_item_id || null,
            cap_item_id: r.cap_item_id || moveCapItemId || selectedBatch?.cap_item_id || null,
            atomizer_item_id: r.atomizer_item_id || moveAtomizerItemId || selectedBatch?.atomizer_item_id || null,
            allocation_id: r.allocation_id || selectedAllocationId || null,
            source_location: r.source_location || selectedSourceLocation || null,
            location: r.location || null,
            ...resolveVendorPair(r.coloring_vendor_id, r.coloring_vendor_name),
          };
        });

        const fromStageObjMulti = stages?.find((s) => s.id === fId);
        const toStageObjMulti = stages?.find((s) => s.id === tId);
        const targetBatchObjMulti = itemBatches.find((b) => b.id === targetBatchId) || selectedBatch;
        const multiNeedsSync = requiresFinishingSyncRpc({
          batch: targetBatchObjMulti,
          fromStage: fromStageObjMulti,
          toStage: toStageObjMulti,
        });

        await insertMultiVariantStageMovements({
          batch_id: targetBatchId,
          from_stage_id: fId,
          to_stage_id: tId,
          variants: variantsPayload,
          done_by: profile?.display_name || profile?.email || roleDefinition.name || moveDoneBy.trim() || null,
          general_remarks: moveRemarks.trim() || null,
          scrapped_qty: splitScrapEnabled && remainingLoss > 0 ? remainingLoss : 0,
          scrap_reason: splitScrapReason,
          receive_from_vendor_first: canConfirmVendorReceipt && confirmVendorReceipt,
          requireFinishingSyncRpc: multiNeedsSync,
          stages: stages ?? undefined,
        });

        toast.success(
          `Moved ${formatNumber(totalVariantQty)} ${unitLabel} across ${variantRows.length} variants (${fromName} → ${toName})${
            splitScrapEnabled && remainingLoss > 0 ? ` and scrapped ${formatNumber(remainingLoss)} ${unitLabel}` : ''
          }!`,
          'Stage Advance Completed'
        );

        resetForm();
        setActiveAction(null);
        await refreshBatchData();
      } catch (err) {
        const msg = getErrorMessage(err, 'Could not execute multi-variant movement');
        setFormError(msg);
        toast.error(msg, 'Movement Failed');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // Single Movement Mode
    const raw = moveQty.trim();
    const qtyNum = Number(raw);
    if (!raw || !Number.isInteger(qtyNum) || qtyNum <= 0) {
      setFormError('Enter a valid whole number above 0.');
      return;
    }

    if (qtyNum > available) {
      setFormError(`Only ${formatNumber(available)} ${unitLabel} available in ${fromName}. Cannot move ${formatNumber(qtyNum)}.`);
      return;
    }

    if (isColoringStage && !moveColoringVendorId && !moveColoringVendorName.trim()) {
      setFormError('Please select or enter the Coloring Vendor name when sending stock to Coloring.');
      return;
    }

    if (isLeavingPrinting && !movePrintingDesign.trim()) {
      setFormError('Printing / artwork specification is mandatory when advancing from the Printing stage.');
      return;
    }

    if (isLeavingFilling) {
      const hasCap = Boolean(moveCapItemId || capName.trim() || selectedBatch?.cap_item_id || selectedBatch?.cap_item?.name);
      if (!hasCap) {
        setFormError('Cap closure specification or warehouse item selection is mandatory when advancing from the Filling stage. Bottles cannot move without caps.');
        return;
      }

      const hasAtomizer = Boolean(moveAtomizerItemId || atomizerName.trim() || selectedBatch?.atomizer_item_id || selectedBatch?.atomizer_item?.name);
      if (!hasAtomizer) {
        setFormError('Atomizer / pump specification or warehouse item selection is mandatory when advancing from the Filling stage. Bottles cannot move without atomizers.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const remainingLoss = available - qtyNum;
      const latestHistoricalVariant = movements.slice().reverse().find((m) => m.variant_name?.trim())?.variant_name?.trim() || '';
      const resolvedVariantName = moveVariantName.trim() || variantRows[0]?.variant_name?.trim() || latestHistoricalVariant || null;
      const resolvedColor = moveColor.trim() || selectedBatch?.color || null;
      const resolvedPrinting = movePrintingDesign.trim() || null;
      const resolvedCapName = capName.trim() || selectedBatch?.cap_item?.name || null;
      const resolvedCapItemId = moveCapItemId || selectedBatch?.cap_item_id || null;
      const resolvedAtomizerName = atomizerName.trim() || selectedBatch?.atomizer_item?.name || null;
      const resolvedAtomizerItemId = moveAtomizerItemId || selectedBatch?.atomizer_item_id || null;
      const resolvedBoxName = moveBoxName.trim() || selectedBatch?.box_item?.name || null;
      const resolvedBoxItemId = moveBoxItemId || selectedBatch?.box_item_id || null;
      const { coloring_vendor_id: resolvedColoringVendorId, coloring_vendor_name: resolvedColoringVendorName } =
        resolveVendorPair(moveColoringVendorId, moveColoringVendorName);

      // Component stock validation (Only when leaving Filling)
      if (isLeavingFilling) {
        if (resolvedCapItemId) {
          const capSum = stockSummaryMap.get(resolvedCapItemId);
          const capAvail = capSum?.availableStock ?? 0;
          if (capAvail < qtyNum) {
            setFormError(`Insufficient Cap Stock: "${capSum?.item.name || resolvedCapName || 'Selected Cap'}" has only ${formatNumber(capAvail)} units available in warehouse, but requires ${formatNumber(qtyNum)}.`);
            setSubmitting(false);
            return;
          }
        }

        if (resolvedAtomizerItemId) {
          const atomSum = stockSummaryMap.get(resolvedAtomizerItemId);
          const atomAvail = atomSum?.availableStock ?? 0;
          if (atomAvail < qtyNum) {
            setFormError(`Insufficient Atomizer Stock: "${atomSum?.item.name || resolvedAtomizerName || 'Selected Atomizer'}" has only ${formatNumber(atomAvail)} units available in warehouse, but requires ${formatNumber(qtyNum)}.`);
            setSubmitting(false);
            return;
          }
        }
      }

      // Box stock validation (Only when leaving Packaging or moving direct to Ready)
      if (isLeavingPackaging || (isLeavingFilling && targetStageName.toLowerCase().includes('ready'))) {
        if (resolvedBoxItemId) {
          const boxSum = stockSummaryMap.get(resolvedBoxItemId);
          const boxAvail = boxSum?.availableStock ?? 0;
          if (boxAvail < qtyNum) {
            setFormError(`Insufficient Box Stock: "${boxSum?.item.name || resolvedBoxName || 'Selected Box'}" has only ${formatNumber(boxAvail)} units available in warehouse, but requires ${formatNumber(qtyNum)}.`);
            setSubmitting(false);
            return;
          }
        }
      }

      // User-specified allocations from custom multi-room grid
      const userSplits: BatchSplit[] = Object.entries(moveAllocations)
        .filter(([, qtyStr]) => Number(qtyStr) > 0)
        .map(([bId, qtyStr]) => {
          const b = itemBatches.find((item) => item.id === bId);
          return {
            batch_id: bId,
            batch_no: b?.batch_no || '',
            location: b?.location || '',
            qty: Number(qtyStr),
          };
        });

      const rawForwardSplits = userSplits.length > 0 ? userSplits : computeFIFOSplits(qtyNum, fId);
      const fromStageObjMove = stages?.find((s) => s.id === fId);
      const toStageObjMove = stages?.find((s) => s.id === tId);
      const forwardSplits =
        userSplits.length === 0 && fromStageObjMove?.sequence_no === 2
          ? prioritizeStoredBatchesForColoringFIFO({
              qtyNeeded: qtyNum,
              fromStageId: fId,
              itemBatches,
              perBatchStock,
              finishingLotsByBatchId,
              fallbackSplits: rawForwardSplits,
            })
          : rawForwardSplits;
      if (forwardSplits.length === 0) {
        setFormError(`No stock available in ${fromName}.`);
        setSubmitting(false);
        return;
      }

      const scrapSplits =
        splitScrapEnabled && remainingLoss > 0
          ? (userSplits.length > 0
              ? itemBatches
                  .map((b) => {
                    const avail = (perBatchStock.get(b.id) || []).find((s) => s.stage_id === fId)?.qty || 0;
                    const allocated = Number(moveAllocations[b.id]) || 0;
                    const remain = Math.max(0, avail - allocated);
                    return {
                      batch_id: b.id,
                      batch_no: b.batch_no,
                      location: b.location || '',
                      qty: remain,
                    };
                  })
                  .filter((s) => s.qty > 0)
              : computeFIFOSplitsFromRemaining(remainingLoss, fId, forwardSplits))
          : [];

      const scrapStageId = stages?.find(
        (s) => s.name === 'Scrap / Defect' || s.name.toLowerCase().includes('scrap')
      )?.id;

      const involvedBatches = [...forwardSplits, ...scrapSplits]
        .map((sp) => itemBatches.find((b) => b.id === sp.batch_id))
        .filter((b): b is NonNullable<typeof b> => Boolean(b));
      const moveNeedsSync = requiresFinishingSyncRpc({
        batches: involvedBatches,
        fromStage: fromStageObjMove,
        toStage: toStageObjMove,
      });

      if (forwardSplits.length === 1 && scrapSplits.length <= 1) {
        if (scrapSplits.length === 1 && splitScrapEnabled && stages) {
          await insertSplitStageMovementAndScrap({
            batch_id: forwardSplits[0].batch_id,
            from_stage_id: fId,
            to_stage_id: tId,
            qty_forward: forwardSplits[0].qty,
            qty_scrapped: scrapSplits[0].qty,
            scrap_reason: splitScrapReason,
            variant_name: resolvedVariantName,
            cap_name: resolvedCapName,
            atomizer_name: resolvedAtomizerName,
            box_name: resolvedBoxName,
            color: resolvedColor,
            printing_design: resolvedPrinting,
            cap_item_id: resolvedCapItemId,
            atomizer_item_id: resolvedAtomizerItemId,
            box_item_id: resolvedBoxItemId,
            coloring_vendor_id: resolvedColoringVendorId,
            coloring_vendor_name: resolvedColoringVendorName,
            source_location: selectedSourceLocation || null,
            allocation_id: selectedAllocationId || null,
            receive_from_vendor_first: canConfirmVendorReceipt && confirmVendorReceipt,
            requireFinishingSyncRpc: moveNeedsSync,
            remarks: moveRemarks.trim() || null,
            done_by: profile?.display_name || profile?.email || roleDefinition.name || moveDoneBy.trim() || null,
            stages,
          });

          toast.success(
            `Moved ${formatNumber(qtyNum)} ${unitLabel} (${fromName} → ${toName}) and recorded ${formatNumber(scrapSplits[0].qty)} ${unitLabel} scrapped (${splitScrapReason}). Zero ghost stock left!`,
            'Stage Advance Completed'
          );
        } else if (moveNeedsSync) {
          const splitOrderIds = new Set(
            forwardSplits
              .map((s) => batches?.find((b) => b.id === s.batch_id)?.order_id ?? null)
              .filter((id): id is string => Boolean(id))
          );
          const safeAllocationId =
            selectedAllocationId &&
            splitOrderIds.size === 1 &&
            selectedBatch?.order_id &&
            splitOrderIds.has(selectedBatch.order_id)
              ? selectedAllocationId
              : null;

          await insertMultiBatchStageMovement({
            splits: forwardSplits,
            from_stage_id: fId,
            to_stage_id: tId,
            moved_on: getTodayDateString(),
            variant_name: resolvedVariantName,
            color: resolvedColor,
            printing_design: resolvedPrinting,
            cap_name: resolvedCapName,
            atomizer_name: resolvedAtomizerName,
            box_name: resolvedBoxName,
            cap_item_id: resolvedCapItemId,
            atomizer_item_id: resolvedAtomizerItemId,
            box_item_id: resolvedBoxItemId,
            coloring_vendor_id: resolvedColoringVendorId,
            coloring_vendor_name: resolvedColoringVendorName,
            source_location: selectedSourceLocation || null,
            allocation_id: safeAllocationId,
            receive_from_vendor_first: canConfirmVendorReceipt && confirmVendorReceipt,
            requireFinishingSyncRpc: true,
            remarks: moveRemarks.trim() || null,
            done_by: profile?.display_name || profile?.email || roleDefinition.name || moveDoneBy.trim() || null,
            stages: stages ?? undefined,
          });

          toast.success(
            `Moved ${formatNumber(qtyNum)} ${unitLabel}: ${fromName} → ${toName}`,
            'Stage Advance Completed'
          );
        } else {
          await insertStageMovement({
            batch_id: forwardSplits[0].batch_id,
            from_stage_id: fId,
            to_stage_id: tId,
            qty_moved: forwardSplits[0].qty,
            moved_on: getTodayDateString(),
            variant_name: resolvedVariantName,
            cap_name: resolvedCapName,
            atomizer_name: resolvedAtomizerName,
            box_name: resolvedBoxName,
            color: resolvedColor,
            printing_design: resolvedPrinting,
            cap_item_id: resolvedCapItemId,
            atomizer_item_id: resolvedAtomizerItemId,
            box_item_id: resolvedBoxItemId,
            cap_qty_used: resolvedCapItemId ? forwardSplits[0].qty : null,
            atomizer_qty_used: resolvedAtomizerItemId ? forwardSplits[0].qty : null,
            box_qty_used: resolvedBoxItemId ? forwardSplits[0].qty : null,
            coloring_vendor_id: resolvedColoringVendorId,
            coloring_vendor_name: resolvedColoringVendorName,
            remarks: moveRemarks.trim() || null,
            done_by: profile?.display_name || profile?.email || roleDefinition.name || moveDoneBy.trim() || null,
          });

          toast.success(
            `Moved ${formatNumber(qtyNum)} ${unitLabel}: ${fromName} → ${toName}`,
            'Stage Advance Completed'
          );
        }
      } else {
        // Multi-batch atomic execution via RPC
        await insertMultiBatchStageMovement({
          splits: forwardSplits,
          from_stage_id: fId,
          to_stage_id: tId,
          variant_name: resolvedVariantName,
          color: resolvedColor,
          printing_design: resolvedPrinting,
          cap_name: resolvedCapName,
          atomizer_name: resolvedAtomizerName,
          box_name: resolvedBoxName,
          cap_item_id: resolvedCapItemId,
          atomizer_item_id: resolvedAtomizerItemId,
          box_item_id: resolvedBoxItemId,
          coloring_vendor_id: resolvedColoringVendorId,
          coloring_vendor_name: resolvedColoringVendorName,
          source_location: selectedSourceLocation || null,
          allocation_id: selectedAllocationId || null,
          receive_from_vendor_first: canConfirmVendorReceipt && confirmVendorReceipt,
          requireFinishingSyncRpc: moveNeedsSync,
          remarks: moveRemarks.trim() || null,
          done_by: profile?.display_name || profile?.email || roleDefinition.name || moveDoneBy.trim() || null,
          scrap_splits: scrapSplits.length > 0 ? scrapSplits : undefined,
          scrap_reason: splitScrapReason,
          scrap_stage_id: scrapStageId,
          stages: stages ?? undefined,
        });

        toast.success(
          `Moved ${formatNumber(qtyNum)} ${unitLabel} across ${forwardSplits.length} ${forwardSplits.length === 1 ? 'batch' : 'batches'} (${fromName} → ${toName})${
            scrapSplits.length > 0
              ? ` with ${formatNumber(scrapSplits.reduce((acc, s) => acc + s.qty, 0))} ${unitLabel} scrapped across ${scrapSplits.length} batches`
              : ''
          }!`,
          'Multi-Batch Advance Completed'
        );
      }

      resetForm();
      setActiveAction(null);
      await refreshBatchData();
    } catch (err) {
      const msg = isVendorReceiptRequiredError(err)
        ? getErrorMessage(err, 'At Vendor bottles must be received first or confirmed by Admin / Inventory Controller.')
        : getErrorMessage(err, 'Could not move stock items');
      setFormError(msg);
      toast.error(msg, 'Movement Failed');
    } finally {
      setSubmitting(false);
    }
  };

  // Submit Scrap
  const handleScrapSubmit = async () => {
    setFormError(null);
    if (!activeAction || activeAction.type !== 'scrap') return;
    const { fromStageId: fId } = activeAction;
    if (!fId) return;

    const raw = scrapQty.trim();
    const qtyNum = Number(raw);
    if (!raw || !Number.isInteger(qtyNum) || qtyNum <= 0) {
      setFormError('Enter a valid whole number above 0.');
      return;
    }

    const available = qtyAt(fId);
    const scrapStage = stages?.find((s) => s.id === fId);
    const fromName = scrapStage?.name ?? '';

    if (scrapStage && role !== 'admin' && !canTransitionStage(scrapStage.sequence_no, 8)) {
      setFormError(`Your role (${roleDefinition.name}) is not authorized to record scrap defects at ${fromName}.`);
      return;
    }

    if (qtyNum > available) {
      setFormError(`Only ${formatNumber(available)} ${unitLabel} available in ${fromName}. Cannot scrap ${formatNumber(qtyNum)}.`);
      return;
    }

    if (!stages) return;

    setSubmitting(true);
    try {
      const latestHistoricalVariant = movements.slice().reverse().find((m) => m.variant_name?.trim())?.variant_name?.trim() || '';
      const resolvedVariantName = moveVariantName.trim() || variantRows[0]?.variant_name?.trim() || latestHistoricalVariant || null;

      const userScrapSplits: BatchSplit[] = Object.entries(scrapAllocations)
        .filter(([, qtyStr]) => Number(qtyStr) > 0)
        .map(([bId, qtyStr]) => {
          const b = itemBatches.find((item) => item.id === bId);
          return {
            batch_id: bId,
            batch_no: b?.batch_no || '',
            location: b?.location || '',
            qty: Number(qtyStr),
          };
        });

      const rawScrapSplits = userScrapSplits.length > 0 ? userScrapSplits : computeFIFOSplits(qtyNum, fId);
      const scrapSplits =
        userScrapSplits.length === 0 && scrapStage?.sequence_no === 2
          ? prioritizeStoredBatchesForColoringFIFO({
              qtyNeeded: qtyNum,
              fromStageId: fId,
              itemBatches,
              perBatchStock,
              finishingLotsByBatchId,
              fallbackSplits: rawScrapSplits,
            })
          : rawScrapSplits;
      if (scrapSplits.length === 0) {
        setFormError(`Only ${formatNumber(available)} ${unitLabel} available in ${fromName}. Cannot scrap ${formatNumber(qtyNum)}.`);
        setSubmitting(false);
        return;
      }

      const scrapStageObj = stages?.find(
        (s) => s.name === 'Scrap / Defect' || s.name.toLowerCase().includes('scrap')
      );
      const scrapStageId = scrapStageObj?.id;
      const scrapBatches = scrapSplits
        .map((sp) => itemBatches.find((b) => b.id === sp.batch_id))
        .filter((b): b is NonNullable<typeof b> => Boolean(b));
      const scrapNeedsSync = requiresFinishingSyncRpc({
        batches: scrapBatches,
        fromStage: scrapStage,
        toStage: scrapStageObj,
      });

      if (scrapSplits.length === 1 && stages && !scrapNeedsSync) {
        await insertScrapMovement({
          batch_id: scrapSplits[0].batch_id,
          from_stage_id: fId,
          qty_scrapped: scrapSplits[0].qty,
          reason: scrapReason,
          variant_name: resolvedVariantName,
          color: moveColor.trim() || selectedBatch?.color || null,
          printing_design: movePrintingDesign.trim() || null,
          remarks: moveRemarks.trim() || null,
          done_by: (operatorName || moveDoneBy.trim() || 'Operator').trim(),
          stages,
        });
      } else if (scrapStageId) {
        await insertMultiBatchStageMovement({
          splits: scrapSplits,
          from_stage_id: fId,
          to_stage_id: scrapStageId,
          variant_name: resolvedVariantName,
          color: moveColor.trim() || selectedBatch?.color || null,
          printing_design: movePrintingDesign.trim() || null,
          coloring_vendor_id: moveColoringVendorId || null,
          coloring_vendor_name: moveColoringVendorName.trim() || null,
          source_location: selectedSourceLocation || null,
          allocation_id: selectedAllocationId || null,
          receive_from_vendor_first: canConfirmVendorReceipt && confirmVendorReceipt,
          requireFinishingSyncRpc: scrapNeedsSync,
          remarks: `[SCRAP: ${scrapReason}] ${moveRemarks.trim() || ''}`.trim(),
          done_by: (operatorName || moveDoneBy.trim() || 'Operator').trim(),
          stages,
        });
      }

      toast.success(`Recorded ${formatNumber(qtyNum)} ${unitLabel} scrapped from ${fromName} (${scrapReason}).`, 'Scrap Logged');
      resetForm();
      setActiveAction(null);
      await refreshBatchData();
    } catch (err) {
      const msg = isVendorReceiptRequiredError(err)
        ? getErrorMessage(
            err,
            'At Vendor bottles must be received in Orders first (or confirmed by Admin / Inventory Controller).'
          )
        : getErrorMessage(err, 'Failed to record scrap defect');
      setFormError(msg);
      toast.error(msg, 'Scrap Error');
    } finally {
      setSubmitting(false);
    }
  };

  // Submit Dispatch
  const handleDispatchSubmit = async () => {
    setFormError(null);
    if (!canPerform('dispatch')) {
      setFormError(`Your role (${roleDefinition.name}) is not authorized to dispatch stock.`);
      return;
    }
    if (!customerName.trim() || !invoiceNo.trim()) {
      setFormError('Please fill all required fields (Customer Name and Invoice / Challan Number).');
      return;
    }

    const latestHistoricalVariant = movements.slice().reverse().find((m) => m.variant_name?.trim())?.variant_name?.trim() || '';
    const resolvedDispatchVariant = dispatchVariantName.trim() || latestHistoricalVariant || null;

    // Multi-Variant Dispatch Mode
    if (dispatchMode === 'multi-split') {
      const readyStageId = stages?.find((s) => s.name === 'Ready')?.id;
      if (!readyStageId) {
        setFormError('Ready stage not found in stages catalog.');
        return;
      }
      const readyBatches = itemBatches.filter(
        (b) => (perBatchStock.get(b.id)?.find((s) => s.stage_id === readyStageId)?.qty ?? 0) > 0
      );

      if (readyBatches.length === 0) {
        setFormError('No Ready stock available for dispatch.');
        return;
      }

      if (variantRows.length === 0) {
        setFormError('Please add at least one variant row to dispatch.');
        return;
      }
      for (let i = 0; i < variantRows.length; i++) {
        const row = variantRows[i];
        const q = Number(row.qty);
        if (!row.qty || !Number.isInteger(q) || q <= 0) {
          setFormError(`Row #${i + 1} (${row.color || 'Variant'}) must have a valid whole number quantity greater than 0.`);
          return;
        }
      }

      const totalVariantQty = variantRows.reduce((sum, r) => sum + (Number(r.qty) || 0), 0);
      if (totalVariantQty > readyQty) {
        setFormError(`Total allocated dispatch (${formatNumber(totalVariantQty)}) exceeds available Ready stock (${formatNumber(readyQty)} ${unitLabel}).`);
        return;
      }

      setSubmitting(true);
      try {
        const sortedReadyBatches = sortBatchesByFIFO(readyBatches);
        const batchRemainingMap = new Map<string, number>();
        for (const b of sortedReadyBatches) {
          const avail = perBatchStock.get(b.id)?.find((s) => s.stage_id === readyStageId)?.qty ?? 0;
          batchRemainingMap.set(b.id, avail);
        }

        type VariantPayloadItem = {
          qty: number;
          variant_name: string | null;
          color: string | null;
          printing_design: string | null;
          cap_name: string | null;
          atomizer_name: string | null;
          box_name: string | null;
          box_item_id: string | null;
          product_specs: string | null;
        };

        const batchDispatchesMap = new Map<string, VariantPayloadItem[]>();

        for (const r of variantRows) {
          let needed = Number(r.qty);
          const rowVariant = r.variant_name?.trim() || resolvedDispatchVariant;
          const variantSpecs = [
            rowVariant ? `Variant: ${rowVariant}` : '',
            r.color ? `Color: ${r.color}` : '',
            r.printing_design ? `Print: ${r.printing_design}` : '',
            r.cap_name ? `Cap: ${r.cap_name}` : '',
            r.atomizer_name ? `Pump: ${r.atomizer_name}` : '',
            r.box_name ? `Box: ${r.box_name}` : '',
          ].filter(Boolean).join(' • ');

          for (const b of sortedReadyBatches) {
            if (needed <= 0) break;
            const currentAvail = batchRemainingMap.get(b.id) ?? 0;
            if (currentAvail <= 0) continue;

            const take = Math.min(needed, currentAvail);
            batchRemainingMap.set(b.id, currentAvail - take);
            needed -= take;

            if (!batchDispatchesMap.has(b.id)) {
              batchDispatchesMap.set(b.id, []);
            }
            batchDispatchesMap.get(b.id)!.push({
              qty: take,
              variant_name: rowVariant,
              color: r.color?.trim() || null,
              printing_design: r.printing_design?.trim() || null,
              cap_name: r.cap_name?.trim() || null,
              atomizer_name: r.atomizer_name?.trim() || null,
              box_name: r.box_name?.trim() || null,
              box_item_id: r.box_item_id || null,
              product_specs: variantSpecs || null,
            });
          }

          if (needed > 0) {
            throw new Error(`Insufficient batch stock for variant "${rowVariant || 'Variant'}".`);
          }
        }

        for (const [targetBatchId, batchVariants] of batchDispatchesMap.entries()) {
          await insertMultiVariantDispatches({
            batch_id: targetBatchId,
            customer_name: customerName.trim(),
            invoice_no: invoiceNo.trim(),
            dispatched_on: dispatchDate,
            variants: batchVariants,
          });
        }

        const batchCount = batchDispatchesMap.size;
        toast.success(
          `Dispatched ${formatNumber(totalVariantQty)} ${unitLabel} across ${variantRows.length} variants${batchCount > 1 ? ` spanning ${batchCount} batches via FIFO` : ''} to ${customerName.trim()} (Inv #${invoiceNo.trim()}).`,
          'Dispatch Recorded'
        );
        resetForm();
        setActiveAction(null);
        await refreshBatchData();
      } catch (err) {
        const msg = getErrorMessage(err, 'Failed to record multi-variant dispatch');
        setFormError(msg);
        toast.error(msg, 'Dispatch Error');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // Single Dispatch Mode
    if (!dispatchQty) {
      setFormError('Please enter dispatch quantity.');
      return;
    }
    const qtyNum = Number(dispatchQty);
    if (!Number.isInteger(qtyNum) || qtyNum <= 0) {
      setFormError('Quantity must be a positive whole number.');
      return;
    }
    if (qtyNum > readyQty) {
      setFormError(`Only ${formatNumber(readyQty)} ${unitLabel} are Ready. Cannot ship ${formatNumber(qtyNum)}.`);
      return;
    }

    const readyStageId = stages?.find((s) => s.name === 'Ready')?.id;
    if (!readyStageId) {
      setFormError('Ready stage not found in stages catalog.');
      return;
    }

    const userDispatchSplits: BatchSplit[] = Object.entries(dispatchAllocations)
      .filter(([, qtyStr]) => Number(qtyStr) > 0)
      .map(([bId, qtyStr]) => {
        const b = itemBatches.find((item) => item.id === bId);
        return {
          batch_id: bId,
          batch_no: b?.batch_no || '',
          location: b?.location || '',
          qty: Number(qtyStr),
        };
      });

    const dispatchSplits = userDispatchSplits.length > 0
      ? userDispatchSplits
      : computeFIFOSplits(qtyNum, readyStageId);

    if (dispatchSplits.length === 0) {
      setFormError(`Only ${formatNumber(readyQty)} ${unitLabel} are Ready. Cannot ship ${formatNumber(qtyNum)}.`);
      return;
    }

    setSubmitting(true);
    try {
      if (dispatchSplits.length === 1) {
        await insertDispatch({
          batch_id: dispatchSplits[0].batch_id,
          qty: dispatchSplits[0].qty,
          customer_name: customerName.trim(),
          invoice_no: invoiceNo.trim(),
          dispatched_on: dispatchDate,
          variant_name: resolvedDispatchVariant,
          color: dispatchColor.trim() || selectedBatch?.color || null,
          printing_design: dispatchPrintingDesign.trim() || null,
          cap_name: dispatchCapName.trim() || null,
          atomizer_name: dispatchAtomizerName.trim() || null,
          box_name: dispatchBoxName.trim() || null,
          product_specs: dispatchProductSpecs.trim() || null,
        });
      } else {
        await insertMultiBatchDispatches({
          splits: dispatchSplits,
          customer_name: customerName.trim(),
          invoice_no: invoiceNo.trim(),
          dispatched_on: dispatchDate,
          variant_name: resolvedDispatchVariant,
          color: dispatchColor.trim() || selectedBatch?.color || null,
          printing_design: dispatchPrintingDesign.trim() || null,
          cap_name: dispatchCapName.trim() || null,
          atomizer_name: dispatchAtomizerName.trim() || null,
          box_name: dispatchBoxName.trim() || null,
          product_specs: dispatchProductSpecs.trim() || null,
        });
      }

      toast.success(
        `Dispatched ${formatNumber(qtyNum)} ${unitLabel} across ${dispatchSplits.length} ${dispatchSplits.length === 1 ? 'batch' : 'batches'} to ${customerName.trim()} (Inv #${invoiceNo.trim()}).`,
        'Dispatch Recorded'
      );
      resetForm();
      setActiveAction(null);
      await refreshBatchData();
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to record dispatch');
      setFormError(msg);
      toast.error(msg, 'Dispatch Error');
    } finally {
      setSubmitting(false);
    }
  };

  // Reversal Handlers
  const openReversalModal = (m: MovementWithRelations) => {
    setReversalTarget(m);
    setReversalModalOpen(true);
  };

  useEffect(() => {
    if (initialBatchId && batches && batches.some((b) => b.id === initialBatchId)) {
      if (lastHandledBatchIdRef.current !== initialBatchId || batchId !== initialBatchId) {
        lastHandledBatchIdRef.current = initialBatchId;
        setBatchId(initialBatchId);
      }
    }
  }, [initialBatchId, batches, batchId, setBatchId]);

  // CSV Export Handlers
  const exportBatchMovementsCSV = () => {
    if (!movements || movements.length === 0) return;
    try {
      const headers = [
        'Movement Date',
        'Brand Name',
        'Batch No',
        'Storage Location',
        'Item Name',
        'From Stage',
        'To Stage',
        'Qty Moved',
        'Variant Name',
        'Color',
        'Coloring Vendor',
        'Printing Design',
        'Cap Used',
        'Atomizer Used',
        'Box Used',
        'Operator',
        'Remarks',
      ];
      const rows = movements.map((m) => {
        const b = batchMap.get(m.batch_id || '') || selectedBatch;
        return [
          m.moved_on,
          b?.brand_name || '—',
          b?.batch_no || 'Batch',
          b?.location || '—',
          b?.item?.name || selectedItem?.name || 'Product',
          m.from_stage?.name ?? '',
          m.to_stage?.name ?? '',
          m.qty_moved,
          m.variant_name || '',
          m.color || '',
          m.coloring_vendor_name || m.coloring_vendor?.name || '',
          m.printing_design || '',
          m.cap_name || '',
          m.atomizer_name || '',
          m.box_name || '',
          m.done_by || '',
          m.remarks || '',
        ];
      });

      const itemNameSlug = (selectedItem?.name || selectedBatch?.item?.name || selectedBatch?.batch_no || 'all').replace(/\s+/g, '_').toLowerCase();
      const filename = `ffstock_${itemNameSlug}_movements_${getTodayDateString()}`;
      downloadCSV(filename, headers, rows);
      toast.success('Movement audit history CSV exported successfully', 'Export Complete');
    } catch (err) {
      toast.error(getErrorMessage(err), 'Export Failed');
    }
  };

  const exportBatchDispatchesCSV = () => {
    if (!dispatches || dispatches.length === 0) return;
    try {
      const headers = [
        'Invoice No',
        'Customer Name',
        'Dispatch Date',
        'Brand Name',
        'Batch No',
        'Storage Location',
        'Item SKU',
        'Dispatched Qty',
        'Variant Name',
        'Color',
        'Printing Design',
        'Cap Name',
        'Atomizer Name',
        'Box Name',
        'Product Specifications',
      ];
      const rows = dispatches.map((d) => {
        const b = batchMap.get(d.batch_id || '') || selectedBatch;
        return [
          d.invoice_no,
          d.customer_name,
          d.dispatched_on,
          b?.brand_name || '—',
          b?.batch_no || 'Batch',
          b?.location || '—',
          b?.item?.name || selectedItem?.name || 'Product',
          d.qty,
          d.variant_name || '',
          d.color || '',
          d.printing_design || '',
          d.cap_name || '',
          d.atomizer_name || '',
          d.box_name || '',
          d.product_specs || '',
        ];
      });

      const itemNameSlug = (selectedItem?.name || selectedBatch?.item?.name || selectedBatch?.batch_no || 'all').replace(/\s+/g, '_').toLowerCase();
      const filename = `ffstock_${itemNameSlug}_dispatches_${getTodayDateString()}`;
      downloadCSV(filename, headers, rows);
      toast.success('Dispatches register CSV exported successfully', 'Export Complete');
    } catch (err) {
      toast.error(getErrorMessage(err), 'Export Failed');
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Outward Journey & Pipeline"
          subtitle="Live multi-stage manufacturing and assembly pipeline. Advance stock items and batches through processing stages or customer dispatches."
        />
        <CardSkeleton />
        <TableSkeleton rows={6} cols={5} />
      </div>
    );
  }

  if (error) return <ErrorBanner message={error} />;
  if (!stages || !batches) return null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Outward Journey & Pipeline"
        subtitle="Live multi-stage manufacturing and assembly pipeline. Advance stock items and batches through processing stages or customer dispatches."
        action={
          <div className="flex flex-wrap items-center gap-2">
            {movements.length > 0 && (
              <Button
                variant="outline"
                onClick={exportBatchMovementsCSV}
                className="text-xs font-bold text-slate-700 bg-white shadow-2xs hover:bg-slate-50 cursor-pointer"
                title="Download movement audit trail CSV"
              >
                <Download className="h-3.5 w-3.5 text-slate-500" />
                Movements CSV
              </Button>
            )}
            {dispatches.length > 0 && (
              <Button
                variant="outline"
                onClick={exportBatchDispatchesCSV}
                className="text-xs font-bold text-slate-700 bg-white shadow-2xs hover:bg-slate-50 cursor-pointer"
                title="Download dispatches register CSV"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-slate-500" />
                Dispatches CSV
              </Button>
            )}
          </div>
        }
      />

      {batches.length === 0 ? (
        <EmptyState
          icon={Boxes}
          title="No batches found"
          description="Record an inward entry first to start moving stock through the pipeline."
        />
      ) : (
        <>
          {orderFilterId && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs text-indigo-950">
              <span className="font-bold">
                Viewing {activeOrderFilterLabel || 'Linked Order'}
              </span>
              <button
                type="button"
                onClick={() => setOrderFilterId(null)}
                className="rounded-lg border border-indigo-300 bg-white px-2.5 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
              >
                Show All Orders
              </button>
            </div>
          )}
          {/* Step 1: Batch Selection & Summary KPIs */}
          <BatchSelectorCard
            batches={batches}
            batchId={batchId}
            onBatchChange={setBatchId}
            selectedBatch={selectedBatch}
            inFactory={inFactory}
            readyQty={readyQty}
            dispatchedTotal={dispatchedTotal}
            unitLabel={unitLabel}
            onStartDispatch={startDispatch}
            allocatedInQty={allocatedInQty}
            allocatedOutQty={allocatedOutQty}
            netReceivedQty={netReceivedQty}
            scrappedTotal={scrappedTotal}
            selectedItemId={selectedItemId}
            onSelectItem={(itemId, activeBId) => {
              setSelectedItemId(itemId);
              if (activeBId) {
                setBatchId(activeBId);
              }
            }}
            itemGroups={filteredItemGroups}
            selectedItem={selectedItem}
            batchStageDetails={batchStageDetails}
            stages={stages}
            finishingLotsByBatchId={finishingLotsByBatchId}
          />

          {!batchId && !selectedItemId ? (
            <Card className="text-center py-12 border-dashed">
              <Boxes className="h-10 w-10 text-slate-300 mx-auto mb-3" />
              <p className="text-sm font-semibold text-slate-700">Select a product item or batch above to view its live pipeline</p>
              <p className="text-xs text-slate-400 mt-1">You will see each stage balance and 1-click advance buttons for that stock item.</p>
            </Card>
          ) : (
            selectedBatch && (
              <>
                {/* Step 2: Interactive Production Pipeline Visualizer */}
                <PipelineVisualizer
                  processStages={processStages}
                  qtyAt={qtyAt}
                  activeAction={activeAction}
                  onStartStageMove={startStageMove}
                  onStartDispatch={startDispatch}
                  onStartScrap={startScrap}
                  unitLabel={unitLabel}
                  dispatchedTotal={dispatchedTotal}
                  dispatchesCount={dispatches.length}
                  finishingLots={selectedItemFinishingLots}
                  movements={movements}
                  highlightStageName={highlightStageName}
                  onSelectOrderFilter={(ordId) => setOrderFilterId(ordId)}
                  onViewDispatchLog={() => {
                    const el = document.getElementById('movement-audit-trail');
                    el?.scrollIntoView({ behavior: 'smooth' });
                  }}
                />

                {/* Step 3: Active Action Panel */}
                {activeAction && (
                  <div ref={actionPanelRef} className="grid grid-cols-1 gap-6 lg:grid-cols-12 animate-in fade-in slide-in-from-top-2 duration-200 scroll-mt-6">
                    <Card className="lg:col-span-8 xl:col-span-7 border-indigo-200 bg-white shadow-md">
                      {/* Stage Movement Action */}
                      {activeAction.type === 'stage-move' && (
                        <div className="space-y-4">
                          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                            <div className="flex items-center gap-2">
                              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-[11px] font-bold text-white shadow-2xs">
                                3
                              </span>
                              <h3 className="font-extrabold text-slate-900 text-sm">
                                Advance: {sourceStageName} → {targetStageName}
                              </h3>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setActiveAction(null);
                                resetForm();
                              }}
                              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition cursor-pointer"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </div>

                          {/* Mode Switcher */}
                          {(isColoringStage || isPrintingStage || isFillingStage || isPackagingStage || isLeavingColoring || isLeavingPrinting || isLeavingFilling || isLeavingPackaging) && (
                            <div className="flex rounded-xl bg-slate-100 p-1 border border-slate-200">
                              <button
                                type="button"
                                onClick={handleSwitchToSingleMove}
                                className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
                                  moveMode === 'single'
                                    ? 'bg-white text-slate-900 shadow-2xs'
                                    : 'text-slate-500 hover:text-slate-800'
                                }`}
                              >
                                <span>⚡ Single Batch Advance</span>
                              </button>
                              <button
                                type="button"
                                onClick={handleSwitchToMultiSplitMove}
                                className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
                                  moveMode === 'multi-split'
                                    ? 'bg-indigo-600 text-white shadow-2xs'
                                    : 'text-slate-500 hover:text-slate-800'
                                }`}
                              >
                                <span>🎨 Multi-Variant Split & Matrix</span>
                              </button>
                            </div>
                          )}

                          {moveMode === 'multi-split' ? (
                            <MultiVariantSplitMatrix
                              key={`${activeAction.fromStageId}-${activeAction.toStageId}`}
                              variantRows={variantRows}
                              setVariantRows={setVariantRows}
                              activeSourceQty={activeSourceQty}
                              targetStageName={targetStageName}
                              unitLabel={unitLabel}
                              allColorSuggestions={allColorSuggestions}
                              allPrintingSuggestions={allPrintingSuggestions}
                              caps={caps}
                              atomizers={atomizers}
                              boxes={boxes}
                              suppliers={suppliers}
                              stockSummaryMap={stockSummaryMap}
                              isColoringStage={isColoringStage}
                              isLeavingColoring={isLeavingColoring}
                              isPrintingStage={isPrintingStage}
                              isLeavingPrinting={isLeavingPrinting}
                              isFillingStage={isFillingStage}
                              isLeavingFilling={isLeavingFilling}
                              isPackagingStage={isPackagingStage}
                              isLeavingPackaging={isLeavingPackaging}
                              moveDoneBy={moveDoneBy}
                              setMoveDoneBy={setMoveDoneBy}
                              moveRemarks={moveRemarks}
                              setMoveRemarks={setMoveRemarks}
                              onAddRow={handleAddVariantRow}
                              onRemoveRow={handleRemoveVariantRow}
                              onDistributeEvenly={handleDistributeEvenly}
                              onCancel={() => {
                                setActiveAction(null);
                                resetForm();
                              }}
                              onSubmit={handleMoveSubmit}
                              submitting={submitting}
                              formError={formError}
                              pendingCoatingAllocs={activeOrderPendingCoatingAllocs}
                              storedRooms={selectedColoringBreakdown.storedRooms}
                            />
                          ) : (
                            <SingleMovementForm
                              activeSourceQty={activeSourceQty}
                              fromStageName={sourceStageName}
                              toStageName={targetStageName}
                              isColoringStage={isColoringStage}
                              isLeavingColoring={isLeavingColoring}
                              isPrintingStage={isPrintingStage}
                              isLeavingPrinting={isLeavingPrinting}
                              isFillingStage={isFillingStage}
                              isLeavingFilling={isLeavingFilling}
                              isPackagingStage={isPackagingStage}
                              isLeavingPackaging={isLeavingPackaging}
                              moveQty={moveQty}
                              setMoveQty={setMoveQty}
                              allocationItems={moveAllocationItems}
                              onAllocationChange={handleMoveAllocationChange}
                              moveVariantName={moveVariantName}
                              setMoveVariantName={handleUpdateMoveVariantName}
                              moveColor={moveColor}
                              setMoveColor={setMoveColor}
                              movePrintingDesign={movePrintingDesign}
                              setMovePrintingDesign={setMovePrintingDesign}
                              moveCapItemId={moveCapItemId}
                              setMoveCapItemId={setMoveCapItemId}
                              capName={capName}
                              setCapName={setCapName}
                              moveAtomizerItemId={moveAtomizerItemId}
                              setMoveAtomizerItemId={setMoveAtomizerItemId}
                              atomizerName={atomizerName}
                              setAtomizerName={setAtomizerName}
                              moveBoxItemId={moveBoxItemId}
                              setMoveBoxItemId={setMoveBoxItemId}
                              moveBoxName={moveBoxName}
                              setMoveBoxName={setMoveBoxName}
                              moveColoringVendorId={moveColoringVendorId}
                              setMoveColoringVendorId={setMoveColoringVendorId}
                              moveColoringVendorName={moveColoringVendorName}
                              setMoveColoringVendorName={setMoveColoringVendorName}
                              splitScrapEnabled={splitScrapEnabled}
                              setSplitScrapEnabled={setSplitScrapEnabled}
                              splitScrapReason={splitScrapReason}
                              setSplitScrapReason={setSplitScrapReason}
                              moveDoneBy={moveDoneBy}
                              setMoveDoneBy={setMoveDoneBy}
                              moveRemarks={moveRemarks}
                              setMoveRemarks={setMoveRemarks}
                              caps={caps}
                              atomizers={atomizers}
                              boxes={boxes}
                              suppliers={suppliers}
                              stockSummaryMap={stockSummaryMap}
                              submitting={submitting}
                              unitLabel={unitLabel}
                              onCancel={() => {
                                setActiveAction(null);
                                resetForm();
                              }}
                              onSubmit={handleMoveSubmit}
                              formError={formError}
                              fifoSplits={fifoSplitsForForm}
                              linkedOrderLabel={
                                selectedBatch?.order?.order_no
                                  ? `${selectedBatch.order.order_no} · ${selectedBatch.order.product_name}`
                                  : null
                              }
                              pendingCoatingAllocs={activeOrderPendingCoatingAllocs}
                              selectedAllocationId={selectedAllocationId}
                              setSelectedAllocationId={setSelectedAllocationId}
                              storedRooms={selectedColoringBreakdown.storedRooms}
                              selectedSourceLocation={selectedSourceLocation}
                              setSelectedSourceLocation={setSelectedSourceLocation}
                              vendorShortfallNotice={vendorShortfallNotice}
                              confirmVendorReceipt={confirmVendorReceipt}
                              setConfirmVendorReceipt={setConfirmVendorReceipt}
                            />
                          )}
                        </div>
                      )}

                      {/* Scrap Action */}
                      {activeAction.type === 'scrap' && (
                        <div className="space-y-4">
                          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                            <div className="flex items-center gap-2">
                              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-rose-600 text-[11px] font-bold text-white shadow-2xs">
                                3
                              </span>
                              <h3 className="font-extrabold text-slate-900 text-sm">Record Production Scrap / Defect</h3>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setActiveAction(null);
                                resetForm();
                              }}
                              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition cursor-pointer"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </div>

                          <ScrapForm
                            activeSourceQty={activeSourceQty}
                            fromStageName={stages?.find((s) => s.id === activeAction.fromStageId)?.name || 'Current Stage'}
                            scrapQty={scrapQty}
                            setScrapQty={setScrapQty}
                            scrapAllocationItems={scrapAllocationItems}
                            onScrapAllocationChange={handleScrapAllocationChange}
                            scrapReason={scrapReason}
                            setScrapReason={setScrapReason}
                            moveDoneBy={moveDoneBy}
                            setMoveDoneBy={setMoveDoneBy}
                            moveRemarks={moveRemarks}
                            setMoveRemarks={setMoveRemarks}
                            submitting={submitting}
                            unitLabel={unitLabel}
                            onCancel={() => {
                              setActiveAction(null);
                              resetForm();
                            }}
                            onSubmit={handleScrapSubmit}
                            formError={formError}
                          />
                        </div>
                      )}

                      {/* Dispatch Action */}
                      {activeAction.type === 'dispatch' && (
                        <div className="space-y-4">
                          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                            <div className="flex items-center gap-2">
                              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-600 text-[11px] font-bold text-white shadow-2xs">
                                3
                              </span>
                              <h3 className="font-extrabold text-slate-900 text-sm">Record Customer Dispatch</h3>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setActiveAction(null);
                                resetForm();
                              }}
                              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition cursor-pointer"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </div>

                          <DispatchForm
                            dispatchMode={dispatchMode}
                            setDispatchMode={setDispatchMode}
                            readyQty={readyQty}
                            unitLabel={unitLabel}
                            customerName={customerName}
                            setCustomerName={setCustomerName}
                            invoiceNo={invoiceNo}
                            setInvoiceNo={setInvoiceNo}
                            dispatchDate={dispatchDate}
                            setDispatchDate={setDispatchDate}
                            dispatchQty={dispatchQty}
                            setDispatchQty={setDispatchQty}
                            readyAllocationItems={readyAllocationItems}
                            onReadyAllocationChange={handleDispatchAllocationChange}
                            dispatchVariantName={dispatchVariantName}
                            setDispatchVariantName={handleUpdateDispatchVariantName}
                            dispatchColor={dispatchColor}
                            setDispatchColor={setDispatchColor}
                            dispatchCapName={dispatchCapName}
                            setDispatchCapName={setDispatchCapName}
                            dispatchAtomizerName={dispatchAtomizerName}
                            setDispatchAtomizerName={setDispatchAtomizerName}
                            dispatchBoxName={dispatchBoxName}
                            setDispatchBoxName={setDispatchBoxName}
                            dispatchProductSpecs={dispatchProductSpecs}
                            setDispatchProductSpecs={setDispatchProductSpecs}
                            variantRows={variantRows}
                            setVariantRows={setVariantRows}
                            allColorSuggestions={allColorSuggestions}
                            allPrintingSuggestions={allPrintingSuggestions}
                            caps={caps}
                            atomizers={atomizers}
                            boxes={boxes}
                            stockSummaryMap={stockSummaryMap}
                            onAddVariantRow={handleAddVariantRow}
                            onRemoveVariantRow={handleRemoveVariantRow}
                            onDistributeEvenly={handleDistributeEvenly}
                            onCancel={() => {
                              setActiveAction(null);
                              resetForm();
                            }}
                            onSubmit={handleDispatchSubmit}
                            submitting={submitting}
                            formError={formError}
                          />
                        </div>
                      )}
                    </Card>
                  </div>
                )}

                {/* Step 4: Audit Trails (Movements & Dispatches) */}
                <MovementAuditTrail
                  movements={movements}
                  dispatches={dispatches}
                  unitLabel={unitLabel}
                  highlightMovementId={initialMovementId}
                  onOpenReversalModal={openReversalModal}
                  onOpenChallanModal={(d) => {
                    setChallanDispatch(d);
                    setChallanModalOpen(true);
                  }}
                  batchMap={batchMap}
                />
              </>
            )
          )}
        </>
      )}

      {/* Reversal Modal */}
      {reversalModalOpen && reversalTarget && (() => {
        const reversalBatch = reversalTarget.batch_id ? batchMap.get(reversalTarget.batch_id) || selectedBatch : selectedBatch;
        const reversalBatchStock = reversalTarget.batch_id ? perBatchStock.get(reversalTarget.batch_id) ?? [] : stock;
        const reversalAvailableInStage = reversalBatchStock.find((s) => s.stage_id === reversalTarget.to_stage_id)?.qty ?? 0;
        return (
          <ReversalModal
            isOpen={reversalModalOpen}
            onClose={() => {
              setReversalModalOpen(false);
              setReversalTarget(null);
            }}
            reversalTarget={reversalTarget}
            batchLabel={`${reversalBatch?.batch_no ?? ''} (${reversalBatch?.item?.name ?? 'Item'})`}
            availableInStage={reversalAvailableInStage}
            unitLabel={unitLabel}
            defaultReason={`Correction of movement in Batch ${reversalBatch?.batch_no || ''}`.trim()}
            onSuccess={refreshBatchData}
          />
        );
      })()}

      {/* Delivery Challan Modal */}
      <DeliveryChallanModal
        isOpen={challanModalOpen}
        onClose={() => {
          setChallanModalOpen(false);
          setChallanDispatch(null);
        }}
        dispatch={challanDispatch}
        batch={challanDispatch?.batch_id ? batchMap.get(challanDispatch.batch_id) || selectedBatch : selectedBatch}
      />
    </div>
  );
}
