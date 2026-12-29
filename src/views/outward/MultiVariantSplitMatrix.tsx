import React, { useMemo, useState } from 'react';
import { Sparkles, Plus, Trash2, ArrowRight, AlertCircle } from 'lucide-react';
import { Field, inputClass, Button, ErrorBanner, ColorSelect, PrintingSelect, Badge, QuantityInput } from '@/components/ui';
import { ColoringVendorField } from '@/components/ColoringVendorField';
import type { Item, Supplier, ComponentStockSummary, MaterialAllocation, StoredLocationEntry } from '@/lib/supabase';
import type { VariantRow } from './types';
import { formatNumber } from '@/lib/utils';

export type MultiVariantSplitMatrixProps = {
  variantRows: VariantRow[];
  setVariantRows: React.Dispatch<React.SetStateAction<VariantRow[]>>;
  activeSourceQty: number;
  targetStageName: string;
  unitLabel: string;
  allColorSuggestions: string[];
  allPrintingSuggestions: string[];
  caps: Item[];
  atomizers: Item[];
  boxes: Item[];
  suppliers: Supplier[];
  stockSummaryMap: Map<string, ComponentStockSummary>;
  isColoringStage: boolean;
  isLeavingColoring: boolean;
  isPrintingStage: boolean;
  isLeavingPrinting: boolean;
  isFillingStage: boolean;
  isLeavingFilling: boolean;
  isPackagingStage: boolean;
  isLeavingPackaging: boolean;
  moveDoneBy: string;
  setMoveDoneBy: (val: string) => void;
  moveRemarks: string;
  setMoveRemarks: (val: string) => void;
  onAddRow: () => void;
  onRemoveRow: (id: string) => void;
  onDistributeEvenly: () => void;
  onCancel: () => void;
  onSubmit: () => void;
  submitting: boolean;
  formError: string | null;
  pendingCoatingAllocs?: MaterialAllocation[];
  storedRooms?: StoredLocationEntry[];
};

export function MultiVariantSplitMatrix({
  variantRows,
  setVariantRows,
  activeSourceQty,
  targetStageName,
  unitLabel,
  allColorSuggestions,
  allPrintingSuggestions,
  caps,
  atomizers,
  boxes,
  suppliers,
  stockSummaryMap,
  isColoringStage,
  isLeavingColoring,
  isPrintingStage,
  isLeavingPrinting,
  isLeavingFilling,
  isLeavingPackaging,
  moveDoneBy,
  setMoveDoneBy,
  moveRemarks,
  setMoveRemarks,
  onAddRow,
  onRemoveRow,
  onDistributeEvenly,
  onCancel,
  onSubmit,
  submitting,
  formError,
  pendingCoatingAllocs = [],
  storedRooms = [],
}: MultiVariantSplitMatrixProps) {
  const [defaultVendorId, setDefaultVendorId] = useState('');
  const [defaultVendorName, setDefaultVendorName] = useState('');

  const showColoringVendorSection =
    isColoringStage ||
    isLeavingColoring ||
    variantRows.some((r) => Boolean(r.coloring_vendor_name?.trim() || r.coloring_vendor_id));

  const applyVendorToAllRows = (nextId: string, nextName: string) => {
    setDefaultVendorId(nextId);
    setDefaultVendorName(nextName);
    setVariantRows((prev) =>
      prev.map((r) => ({
        ...r,
        coloring_vendor_id: nextId,
        coloring_vendor_name: nextName,
      }))
    );
  };

  const totalVariantQty = variantRows.reduce((sum, r) => sum + (Number(r.qty) || 0), 0);
  const unallocatedVariantQty = Math.max(0, activeSourceQty - totalVariantQty);
  const isVariantOverAllocated = totalVariantQty > activeSourceQty;

  // Cumulative BOM component allocations across all rows in the split matrix
  const matrixCapDemand = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of variantRows) {
      const q = Number(r.qty) || 0;
      if (r.cap_item_id && q > 0) {
        map.set(r.cap_item_id, (map.get(r.cap_item_id) ?? 0) + q);
      }
    }
    return map;
  }, [variantRows]);

  const matrixAtomizerDemand = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of variantRows) {
      const q = Number(r.qty) || 0;
      if (r.atomizer_item_id && q > 0) {
        map.set(r.atomizer_item_id, (map.get(r.atomizer_item_id) ?? 0) + q);
      }
    }
    return map;
  }, [variantRows]);

  const matrixBoxDemand = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of variantRows) {
      const q = Number(r.qty) || 0;
      if (r.box_item_id && q > 0) {
        map.set(r.box_item_id, (map.get(r.box_item_id) ?? 0) + q);
      }
    }
    return map;
  }, [variantRows]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      if (!isVariantOverAllocated && totalVariantQty > 0 && !submitting) {
        onSubmit();
      }
    }
  };

  return (
    <div onKeyDown={handleKeyDown} className="space-y-3.5 rounded-2xl border-2 border-indigo-200 bg-gradient-to-b from-indigo-50/40 via-white to-slate-50 p-4 shadow-sm">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 pb-2 border-b border-indigo-100">
        <div>
          <h4 className="text-xs font-black uppercase tracking-wider text-indigo-950 flex items-center gap-1.5">
            <Sparkles className="h-4 w-4 text-indigo-600" />
            Variant Allocation Matrix ({variantRows.length} Variants)
          </h4>
          <p className="text-[11px] text-indigo-700 mt-0.5">
            Specify each variant specifications and quantity to advance into <strong>{targetStageName}</strong>.
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onDistributeEvenly}
            className="text-[10px] font-bold text-indigo-700 bg-white border-indigo-200 hover:bg-indigo-50 py-1 px-2 h-auto cursor-pointer"
          >
            ⚡ Distribute Evenly
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={onAddRow}
            className="text-[10px] font-bold bg-indigo-600 hover:bg-indigo-700 text-white py-1 px-2.5 h-auto shadow-xs cursor-pointer"
          >
            <Plus className="h-3 w-3 mr-0.5" /> Add Variant Row
          </Button>
        </div>
      </div>

      {/* Batch-level Apply Vendor to All Rows Bar */}
      {(isColoringStage || isLeavingColoring) && (
        <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-black uppercase tracking-wider text-teal-950 flex items-center gap-1.5">
              🏭 Default / Apply Coloring Vendor to All Rows
              {isColoringStage && <Badge label="Mandatory per Row" variant="rose" size="sm" />}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting || (!defaultVendorId && !defaultVendorName.trim())}
              onClick={() => applyVendorToAllRows(defaultVendorId, defaultVendorName)}
              className="text-[10px] font-bold text-teal-800 bg-white border-teal-300 hover:bg-teal-100 py-1 px-2.5 h-auto cursor-pointer"
            >
              Apply to All {variantRows.length} Rows
            </Button>
          </div>
          <ColoringVendorField
            suppliers={suppliers}
            vendorId={defaultVendorId}
            vendorName={defaultVendorName}
            onChange={(nextId, nextName) => {
              // Auto-apply immediately when picking a directory supplier or In-House chip
              const isImmediateApply = Boolean(nextId) || nextName === 'In-House / Internal';
              if (isImmediateApply) {
                applyVendorToAllRows(nextId, nextName);
              } else {
                setDefaultVendorId(nextId);
                setDefaultVendorName(nextName);
              }
            }}
            disabled={submitting}
            size="sm"
            compact
            idPrefix="multi-default-vendor"
          />
        </div>
      )}

      {/* Dynamic Variant Rows List */}
      <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
        {variantRows.map((row, index) => {
          return (
            <div
              key={row.id}
              className="p-3 rounded-xl border border-indigo-100 bg-white shadow-2xs space-y-2 transition hover:border-indigo-300"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-extrabold text-indigo-900 flex-wrap">
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-100 text-[10px] font-black text-indigo-800 shrink-0">
                    #{index + 1}
                  </span>
                  <span>Variant Line</span>
                  {row.variant_name?.trim() && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-black text-indigo-900 bg-indigo-100/90 border border-indigo-300 px-2 py-0.5 rounded-md shadow-2xs">
                      🏷️ {row.variant_name}
                    </span>
                  )}
                  {row.color && (
                    <span className="text-[10px] font-bold text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded">
                      🎨 {row.color}
                    </span>
                  )}
                  {row.cap_name && !isLeavingFilling && (
                    <span className="text-[10px] font-semibold text-violet-700 bg-violet-50 border border-violet-100 px-1.5 py-0.5 rounded">
                      🧴 {row.cap_name}
                    </span>
                  )}
                  {row.atomizer_name && !isLeavingFilling && (
                    <span className="text-[10px] font-semibold text-sky-700 bg-sky-50 border border-sky-100 px-1.5 py-0.5 rounded">
                      💨 {row.atomizer_name}
                    </span>
                  )}
                  {row.coloring_vendor_name?.trim() && (
                    <span className="text-[10px] font-bold text-teal-800 bg-teal-50 border border-teal-200 px-1.5 py-0.5 rounded">
                      🏭 {row.coloring_vendor_name}
                    </span>
                  )}
                </span>
                <div className="flex items-center gap-2">
                  {variantRows.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onRemoveRow(row.id)}
                      className="p-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition cursor-pointer"
                      title="Remove this variant row"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-start">
                {/* Variant Name Input */}
                <div
                  className={
                    isLeavingFilling
                      ? 'sm:col-span-5'
                      : isLeavingPackaging || isLeavingPrinting
                      ? 'sm:col-span-4'
                      : 'sm:col-span-4'
                  }
                >
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-indigo-950 block">
                      🏷️ Variant Name
                    </label>
                    {row.variant_name?.trim() && (
                      <span className="text-[9px] font-bold text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-100">
                        ✓ Preserved
                      </span>
                    )}
                  </div>
                  <input
                    type="text"
                    className={`${inputClass} text-xs font-bold ${row.variant_name?.trim() ? 'border-indigo-300 bg-white' : ''}`}
                    value={row.variant_name || ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setVariantRows((prev) =>
                        prev.map((r) => (r.id === row.id ? { ...r, variant_name: val } : r))
                      );
                    }}
                    placeholder="e.g. Velvet Night 50ml, SKU-101…"
                  />
                </div>

                {/* Color Selection & Typing */}
                <div
                  className={
                    isLeavingFilling
                      ? 'sm:col-span-4'
                      : isLeavingPackaging || isLeavingPrinting
                      ? 'sm:col-span-4'
                      : 'sm:col-span-4'
                  }
                >
                  <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1 block">
                    🎨 Color / Finish {(isColoringStage || isLeavingColoring) && <span className="text-rose-600">*</span>}
                  </label>
                  <ColorSelect
                    size="sm"
                    value={row.color}
                    colors={allColorSuggestions}
                    onChange={(val) => {
                      setVariantRows((prev) =>
                        prev.map((r) => {
                          if (r.id !== row.id) return r;
                          const currentName = r.variant_name?.trim() || '';
                          const shouldAutoUpdateName = !currentName || currentName.endsWith(r.color || '') || currentName === 'Variant' || currentName.includes(' - ');
                          const newName = shouldAutoUpdateName && val
                            ? currentName.includes(' - ')
                              ? `${currentName.split(' - ')[0]} - ${val}`
                              : currentName || val
                            : currentName;
                          return { ...r, color: val, variant_name: newName || r.variant_name };
                        })
                      );
                    }}
                    placeholder="Select Color / Finish…"
                    customPlaceholder="Type custom color…"
                  />
                </div>

                {/* Printing Design Specification */}
                {(isLeavingPrinting || isPrintingStage || ((isLeavingFilling || isLeavingPackaging) && row.printing_design)) && (
                  <div className="sm:col-span-3">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-indigo-700 mb-1 block">
                      🖨️ Printing / Artwork {isLeavingPrinting && <span className="text-rose-600">*</span>}
                    </label>
                    <PrintingSelect
                      size="sm"
                      value={row.printing_design}
                      designs={allPrintingSuggestions}
                      onChange={(val) => {
                        setVariantRows((prev) =>
                          prev.map((r) => (r.id === row.id ? { ...r, printing_design: val } : r))
                        );
                      }}
                      placeholder="Select Artwork / Print…"
                      customPlaceholder="Type custom artwork…"
                    />
                  </div>
                )}

                {/* Quantity Input (placed up top if simple stage or for direct visual balance) */}
                {!isLeavingFilling && !isLeavingPackaging && !(isLeavingFilling && targetStageName.toLowerCase().includes('ready')) && (
                  <div className="sm:col-span-4">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1 block">
                      Quantity ({unitLabel}) *
                    </label>
                    <div className="relative">
                      <QuantityInput
                        className={`${inputClass} font-black text-sm pr-12`}
                        value={row.qty}
                        onValueChange={(val) => {
                          setVariantRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, qty: val } : r))
                          );
                        }}
                        placeholder="0"
                      />
                      <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400 pointer-events-none">
                        {unitLabel}
                      </span>
                    </div>
                  </div>
                )}

                {/* Caps Closure Option (ONLY AT FILLING STAGE EXIT) */}
                {isLeavingFilling && (
                  <div className="sm:col-span-4 space-y-1">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-violet-900 mb-1 block">
                      🧴 Cap / Closure <span className="text-rose-600 font-extrabold">*</span>
                    </label>
                    <select
                      className={`${inputClass} text-xs font-bold border-violet-200 bg-violet-50/40 ${
                        !row.cap_item_id && !row.cap_name?.trim() ? 'border-amber-400 bg-amber-50/50' : ''
                      }`}
                      value={row.cap_item_id || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        const selectedCap = caps.find((c) => c.id === val);
                        setVariantRows((prev) =>
                          prev.map((r) =>
                            r.id === row.id
                              ? {
                                  ...r,
                                  cap_item_id: val,
                                  cap_name: selectedCap ? selectedCap.name : (val ? r.cap_name : ''),
                                }
                              : r
                          )
                        );
                      }}
                    >
                      <option value="">Select Cap from Stock…</option>
                      {caps.map((c) => {
                        const totalAvail = stockSummaryMap.get(c.id)?.availableStock ?? 0;
                        const isOutOfStock = totalAvail <= 0;
                        const otherRowsAllocated = (matrixCapDemand.get(c.id) ?? 0) - (row.cap_item_id === c.id ? (Number(row.qty) || 0) : 0);
                        const availForThisRow = Math.max(0, totalAvail - otherRowsAllocated);

                        return (
                          <option key={c.id} value={c.id}>
                            {c.name}{c.color ? ` (${c.color})` : ''} — {
                              isOutOfStock
                                ? '0 in stock [OUT OF STOCK]'
                                : otherRowsAllocated > 0
                                ? `Stock: ${formatNumber(totalAvail)} | Avail for row: ${formatNumber(availForThisRow)} (${formatNumber(otherRowsAllocated)} in other rows)`
                                : `${formatNumber(totalAvail)} in stock`
                            }
                          </option>
                        );
                      })}
                    </select>
                    {row.cap_item_id && (() => {
                      const sum = stockSummaryMap.get(row.cap_item_id);
                      const totalAvail = sum?.availableStock ?? 0;
                      const rowQ = Number(row.qty) || 0;
                      const totalDemand = matrixCapDemand.get(row.cap_item_id) ?? 0;
                      const remainingAfterMatrix = totalAvail - totalDemand;

                      if (totalAvail <= 0) {
                        return (
                          <div className="p-1.5 rounded-lg bg-rose-50 border border-rose-200 text-[10px] font-bold text-rose-700 flex items-center gap-1">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-600" />
                            <span>Out of stock (0 available in warehouse)</span>
                          </div>
                        );
                      }
                      if (totalDemand > totalAvail) {
                        return (
                          <div className="p-1.5 rounded-lg bg-rose-50 border border-rose-200 text-[10px] font-bold text-rose-700 flex items-center gap-1">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-600" />
                            <span>Insufficient stock: Matrix requires {formatNumber(totalDemand)}, only {formatNumber(totalAvail)} available (Short by {formatNumber(totalDemand - totalAvail)})</span>
                          </div>
                        );
                      }
                      if (totalDemand > 0) {
                        return (
                          <div className="p-1.5 rounded-lg bg-emerald-50/90 border border-emerald-200 text-[10px] font-bold text-emerald-900 flex flex-wrap items-center justify-between gap-1 shadow-2xs">
                            <span>Warehouse: <strong>{formatNumber(totalAvail)}</strong></span>
                            <span>Matrix Used: <strong>{formatNumber(totalDemand)}</strong> (Row: {formatNumber(rowQ)})</span>
                            <span className="text-emerald-700 bg-emerald-100/90 px-1.5 py-0.5 rounded">
                              Left: <strong>{formatNumber(remainingAfterMatrix)}</strong>
                            </span>
                          </div>
                        );
                      }
                      return null;
                    })()}
                    {!row.cap_item_id && !row.cap_name?.trim() && (
                      <div className="text-[10px] font-bold text-rose-600 flex items-center gap-0.5">
                        <span>⚠️ Cap closure required</span>
                      </div>
                    )}
                    <input
                      type="text"
                      value={row.cap_name || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        setVariantRows((prev) =>
                          prev.map((r) => (r.id === row.id ? { ...r, cap_name: val } : r))
                        );
                      }}
                      placeholder="Or custom cap spec…"
                      className={`${inputClass} text-[11px] font-medium py-1 px-2`}
                    />
                  </div>
                )}

                {/* Atomizers Pump Option (ONLY AT FILLING STAGE EXIT) */}
                {isLeavingFilling && (
                  <div className="sm:col-span-4 space-y-1">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-sky-900 mb-1 block">
                      💨 Atomizer / Pump <span className="text-rose-600 font-extrabold">*</span>
                    </label>
                    <select
                      className={`${inputClass} text-xs font-bold border-sky-200 bg-sky-50/40 ${
                        !row.atomizer_item_id && !row.atomizer_name?.trim() ? 'border-amber-400 bg-amber-50/50' : ''
                      }`}
                      value={row.atomizer_item_id || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        const selectedAtom = atomizers.find((a) => a.id === val);
                        setVariantRows((prev) =>
                          prev.map((r) =>
                            r.id === row.id
                              ? {
                                  ...r,
                                  atomizer_item_id: val,
                                  atomizer_name: selectedAtom ? selectedAtom.name : (val ? r.atomizer_name : ''),
                                }
                              : r
                          )
                        );
                      }}
                    >
                      <option value="">Select Atomizer from Stock…</option>
                      {atomizers.map((a) => {
                        const totalAvail = stockSummaryMap.get(a.id)?.availableStock ?? 0;
                        const isOutOfStock = totalAvail <= 0;
                        const otherRowsAllocated = (matrixAtomizerDemand.get(a.id) ?? 0) - (row.atomizer_item_id === a.id ? (Number(row.qty) || 0) : 0);
                        const availForThisRow = Math.max(0, totalAvail - otherRowsAllocated);

                        return (
                          <option key={a.id} value={a.id}>
                            {a.name}{a.color ? ` (${a.color})` : ''} — {
                              isOutOfStock
                                ? '0 in stock [OUT OF STOCK]'
                                : otherRowsAllocated > 0
                                ? `Stock: ${formatNumber(totalAvail)} | Avail for row: ${formatNumber(availForThisRow)} (${formatNumber(otherRowsAllocated)} in other rows)`
                                : `${formatNumber(totalAvail)} in stock`
                            }
                          </option>
                        );
                      })}
                    </select>
                    {row.atomizer_item_id && (() => {
                      const sum = stockSummaryMap.get(row.atomizer_item_id);
                      const totalAvail = sum?.availableStock ?? 0;
                      const rowQ = Number(row.qty) || 0;
                      const totalDemand = matrixAtomizerDemand.get(row.atomizer_item_id) ?? 0;
                      const remainingAfterMatrix = totalAvail - totalDemand;

                      if (totalAvail <= 0) {
                        return (
                          <div className="p-1.5 rounded-lg bg-rose-50 border border-rose-200 text-[10px] font-bold text-rose-700 flex items-center gap-1">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-600" />
                            <span>Out of stock (0 available in warehouse)</span>
                          </div>
                        );
                      }
                      if (totalDemand > totalAvail) {
                        return (
                          <div className="p-1.5 rounded-lg bg-rose-50 border border-rose-200 text-[10px] font-bold text-rose-700 flex items-center gap-1">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-600" />
                            <span>Insufficient stock: Matrix requires {formatNumber(totalDemand)}, only {formatNumber(totalAvail)} available (Short by {formatNumber(totalDemand - totalAvail)})</span>
                          </div>
                        );
                      }
                      if (totalDemand > 0) {
                        return (
                          <div className="p-1.5 rounded-lg bg-emerald-50/90 border border-emerald-200 text-[10px] font-bold text-emerald-900 flex flex-wrap items-center justify-between gap-1 shadow-2xs">
                            <span>Warehouse: <strong>{formatNumber(totalAvail)}</strong></span>
                            <span>Matrix Used: <strong>{formatNumber(totalDemand)}</strong> (Row: {formatNumber(rowQ)})</span>
                            <span className="text-emerald-700 bg-emerald-100/90 px-1.5 py-0.5 rounded">
                              Left: <strong>{formatNumber(remainingAfterMatrix)}</strong>
                            </span>
                          </div>
                        );
                      }
                      return null;
                    })()}
                    {!row.atomizer_item_id && !row.atomizer_name?.trim() && (
                      <div className="text-[10px] font-bold text-rose-600 flex items-center gap-0.5">
                        <span>⚠️ Atomizer pump required</span>
                      </div>
                    )}
                    <input
                      type="text"
                      value={row.atomizer_name || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        setVariantRows((prev) =>
                          prev.map((r) => (r.id === row.id ? { ...r, atomizer_name: val } : r))
                        );
                      }}
                      placeholder="Or custom atomizer spec…"
                      className={`${inputClass} text-[11px] font-medium py-1 px-2`}
                    />
                  </div>
                )}

                {/* Quantity Input for Filling Stage */}
                {isLeavingFilling && (
                  <div className="sm:col-span-4">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1 block">
                      Quantity ({unitLabel}) *
                    </label>
                    <div className="relative">
                      <QuantityInput
                        className={`${inputClass} font-black text-sm pr-12`}
                        value={row.qty}
                        onValueChange={(val) => {
                          setVariantRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, qty: val } : r))
                          );
                        }}
                        placeholder="0"
                      />
                      <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400 pointer-events-none">
                        {unitLabel}
                      </span>
                    </div>
                  </div>
                )}

                {/* Box / Packaging Option (ONLY AT PACKAGING STAGE EXIT OR DIRECT TO READY) */}
                {(isLeavingPackaging || (isLeavingFilling && targetStageName.toLowerCase().includes('ready'))) && (
                  <>
                    <div className="sm:col-span-8 space-y-1">
                      <label className="text-[10px] font-bold uppercase tracking-wider text-amber-800 mb-1 block">
                        📦 Box / Packaging Option
                      </label>
                      <select
                        className={`${inputClass} text-xs font-bold border-amber-200 bg-amber-50/40`}
                        value={row.box_item_id || ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          const selectedBox = boxes.find((bx) => bx.id === val);
                          setVariantRows((prev) =>
                            prev.map((r) =>
                              r.id === row.id
                                ? {
                                    ...r,
                                    box_item_id: val,
                                    box_name: selectedBox ? selectedBox.name : (val ? r.box_name : ''),
                                  }
                                : r
                            )
                          );
                        }}
                      >
                        <option value="">Select Box from Stock…</option>
                        {boxes.map((bx) => {
                          const totalAvail = stockSummaryMap.get(bx.id)?.availableStock ?? 0;
                          const isOutOfStock = totalAvail <= 0;
                          const otherRowsAllocated = (matrixBoxDemand.get(bx.id) ?? 0) - (row.box_item_id === bx.id ? (Number(row.qty) || 0) : 0);
                          const availForThisRow = Math.max(0, totalAvail - otherRowsAllocated);

                          return (
                            <option key={bx.id} value={bx.id}>
                              {bx.name} — {
                                isOutOfStock
                                  ? '0 in stock [OUT OF STOCK]'
                                  : otherRowsAllocated > 0
                                  ? `Stock: ${formatNumber(totalAvail)} | Avail for row: ${formatNumber(availForThisRow)} (${formatNumber(otherRowsAllocated)} in other rows)`
                                  : `${formatNumber(totalAvail)} in stock`
                              }
                            </option>
                          );
                        })}
                      </select>
                      {row.box_item_id && (() => {
                        const sum = stockSummaryMap.get(row.box_item_id);
                        const totalAvail = sum?.availableStock ?? 0;
                        const rowQ = Number(row.qty) || 0;
                        const totalDemand = matrixBoxDemand.get(row.box_item_id) ?? 0;
                        const remainingAfterMatrix = totalAvail - totalDemand;

                        if (totalAvail <= 0) {
                          return (
                            <div className="p-1.5 rounded-lg bg-rose-50 border border-rose-200 text-[10px] font-bold text-rose-700 flex items-center gap-1">
                              <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-600" />
                              <span>Out of stock (0 available in warehouse)</span>
                            </div>
                          );
                        }
                        if (totalDemand > totalAvail) {
                          return (
                            <div className="p-1.5 rounded-lg bg-rose-50 border border-rose-200 text-[10px] font-bold text-rose-700 flex items-center gap-1">
                              <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-600" />
                              <span>Insufficient stock: Matrix requires {formatNumber(totalDemand)}, only {formatNumber(totalAvail)} available (Short by {formatNumber(totalDemand - totalAvail)})</span>
                            </div>
                          );
                        }
                        if (totalDemand > 0) {
                          return (
                            <div className="p-1.5 rounded-lg bg-emerald-50/90 border border-emerald-200 text-[10px] font-bold text-emerald-900 flex flex-wrap items-center justify-between gap-1 shadow-2xs">
                              <span>Warehouse: <strong>{formatNumber(totalAvail)}</strong></span>
                              <span>Matrix Used: <strong>{formatNumber(totalDemand)}</strong> (Row: {formatNumber(rowQ)})</span>
                              <span className="text-emerald-700 bg-emerald-100/90 px-1.5 py-0.5 rounded">
                                Left: <strong>{formatNumber(remainingAfterMatrix)}</strong>
                              </span>
                            </div>
                          );
                        }
                        return null;
                      })()}
                      <input
                        type="text"
                        value={row.box_name || ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          setVariantRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, box_name: val } : r))
                          );
                        }}
                        placeholder="Or custom box name…"
                        className={`${inputClass} text-[11px] font-medium py-1 px-2`}
                      />
                    </div>

                    <div className="sm:col-span-4">
                      <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1 block">
                        Quantity ({unitLabel}) *
                      </label>
                      <div className="relative">
                        <QuantityInput
                          className={`${inputClass} font-black text-sm pr-12`}
                          value={row.qty}
                          onValueChange={(val) => {
                            setVariantRows((prev) =>
                              prev.map((r) => (r.id === row.id ? { ...r, qty: val } : r))
                            );
                          }}
                          placeholder="0"
                        />
                        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400 pointer-events-none">
                          {unitLabel}
                        </span>
                      </div>
                    </div>
                  </>
                )}

                {/* Per-Row Coloring Vendor Sub-Row */}
                {showColoringVendorSection && (
                  <div className="sm:col-span-12 pt-1.5 border-t border-slate-100 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[10px] font-bold uppercase tracking-wider text-teal-900">
                        🏭 Coloring Vendor {isColoringStage && <span className="text-rose-600">*</span>}
                      </label>
                      {isColoringStage && !row.coloring_vendor_id?.trim() && !row.coloring_vendor_name?.trim() && (
                        <span className="text-[10px] font-bold text-rose-600">⚠️ Vendor required</span>
                      )}
                    </div>
                    <ColoringVendorField
                      suppliers={suppliers}
                      vendorId={row.coloring_vendor_id || ''}
                      vendorName={row.coloring_vendor_name || ''}
                      onChange={(nextId, nextName) => {
                        setVariantRows((prev) =>
                          prev.map((r) =>
                            r.id === row.id
                              ? { ...r, coloring_vendor_id: nextId, coloring_vendor_name: nextName }
                              : r
                          )
                        );
                      }}
                      disabled={submitting}
                      required={isColoringStage}
                      hasError={isColoringStage}
                      size="xs"
                      compact
                      idPrefix={`row-vendor-${row.id}`}
                    />
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Live Allocation Summary & Progress */}
      <div className="rounded-xl border border-indigo-200 bg-indigo-50/80 p-3 text-xs space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-indigo-900">Total in Stage:</span>
          <span className="font-bold text-slate-900">{formatNumber(activeSourceQty)} {unitLabel}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="font-semibold text-indigo-900">Allocated Across Variants:</span>
          <span className={`font-black text-sm ${
            totalVariantQty === activeSourceQty
              ? 'text-emerald-700'
              : isVariantOverAllocated
              ? 'text-rose-600'
              : 'text-indigo-900'
          }`}>
            {formatNumber(totalVariantQty)} {unitLabel}
          </span>
        </div>
        <div className="flex items-center justify-between pt-1.5 border-t border-indigo-200">
          <span className="font-semibold text-indigo-900">Unallocated Balance:</span>
          <span className={`font-bold ${unallocatedVariantQty === 0 ? 'text-emerald-700' : 'text-amber-700'}`}>
            {formatNumber(unallocatedVariantQty)} {unitLabel}
          </span>
        </div>

        {isVariantOverAllocated && (
          <div className="flex items-center gap-1 text-xs font-bold text-rose-600 pt-1">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>Allocated total ({formatNumber(totalVariantQty)}) exceeds available balance ({formatNumber(activeSourceQty)}).</span>
          </div>
        )}
      </div>

      {/* Operator & Remarks */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
        <Field label="Operator / Done By (Optional)" htmlFor="done-by-multi">
          <input
            id="done-by-multi"
            className={inputClass}
            value={moveDoneBy}
            onChange={(e) => setMoveDoneBy(e.target.value)}
            placeholder="e.g. Ramesh / Shift A"
            disabled={submitting}
          />
        </Field>
        <Field label="Remarks (Optional)" htmlFor="remarks-multi">
          <input
            id="remarks-multi"
            className={inputClass}
            value={moveRemarks}
            onChange={(e) => setMoveRemarks(e.target.value)}
            placeholder="e.g. Multi-variant split allocation"
            disabled={submitting}
          />
        </Field>
      </div>

      {(isColoringStage && pendingCoatingAllocs.length > 1) || (isLeavingColoring && storedRooms.length > 0) ? (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 space-y-2 text-xs">
          <div className="font-bold text-indigo-950">Coating Sync per Variant Row</div>
          <div className="space-y-1.5">
            {variantRows.map((row, idx) => (
              <div key={`coating-sync-${row.id}`} className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-slate-700 w-16 shrink-0">Row #{idx + 1}</span>
                {isColoringStage && pendingCoatingAllocs.length > 1 && (
                  <select
                    className={`${inputClass} flex-1 min-w-[160px]`}
                    value={row.allocation_id ?? ''}
                    onChange={(e) =>
                      setVariantRows((prev) =>
                        prev.map((r) => (r.id === row.id ? { ...r, allocation_id: e.target.value } : r))
                      )
                    }
                  >
                    <option value="">Select Coating row…</option>
                    {pendingCoatingAllocs.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.component_name}{a.description ? ` · ${a.description}` : ''}
                      </option>
                    ))}
                  </select>
                )}
                {isLeavingColoring && storedRooms.length > 0 && (
                  <select
                    className={`${inputClass} flex-1 min-w-[160px]`}
                    value={row.source_location ?? ''}
                    onChange={(e) =>
                      setVariantRows((prev) =>
                        prev.map((r) => (r.id === row.id ? { ...r, source_location: e.target.value } : r))
                      )
                    }
                  >
                    <option value="">Auto FIFO room</option>
                    {storedRooms.map((rm) => (
                      <option key={`${rm.location}:${rm.color ?? ''}`} value={rm.location}>
                        {rm.location || 'Room'} ({formatNumber(rm.qty)})
                      </option>
                    ))}
                  </select>
                )}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {formError && <ErrorBanner message={formError} />}

      {/* Submit Button */}
      <div className="flex items-center gap-2 pt-2">
        <Button variant="secondary" onClick={onCancel} disabled={submitting}>
          Cancel
        </Button>
        <Button
          variant="primary"
          loading={submitting}
          disabled={totalVariantQty <= 0 || isVariantOverAllocated || activeSourceQty === 0 || submitting}
          onClick={onSubmit}
          className="flex-1 font-bold"
        >
          <ArrowRight className="h-4 w-4" />
          <span>Move {formatNumber(totalVariantQty)} {unitLabel} across {variantRows.length} Variants Now</span>
          <kbd className="hidden sm:inline-block ml-1.5 px-1.5 py-0.5 text-[10px] font-mono bg-slate-800 text-slate-300 rounded">Ctrl+Enter</kbd>
        </Button>
      </div>
    </div>
  );
}
