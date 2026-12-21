import type { Cell, Row } from 'write-excel-file/browser';
import type {
  MaterialAllocation,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { getTodayDateString } from '@/lib/utils';
import {
  isAllocationApplicable,
  isPrintingComponent,
  normalizePrintingDetails,
  sortAllocations,
  sumPrintingDetailsQty,
} from './orderBomUtils';
import {
  BATCH_VARIANTS_NAME_LABEL,
  formatBatchVariantsName,
  resolveSectionForAllocation,
  sortBatchDetails,
  type ContextualSectionId,
} from './orderContextualSections';

export type ExcelColumnSpec = {
  width?: number;
};

export type ExcelSheetSpec = {
  name: string;
  data: Row[];
  columns?: ExcelColumnSpec[];
};

export type ExcelWorkbookSpec = {
  filename: string;
  sheets: ExcelSheetSpec[];
};

const FILENAME_FORBIDDEN_REGEX = /[/\\:*?"<>|]/g;
const SHEET_FORBIDDEN_REGEX = /[:\\/?*[\]]/g;

const HEADER_STYLE = {
  fontWeight: 'bold' as const,
  backgroundColor: '#EEF2FF',
  textColor: '#1E1B4B',
  borderColor: '#CBD5E1',
  borderStyle: 'thin' as const,
};

const TITLE_STYLE = {
  fontWeight: 'bold' as const,
  fontSize: 13,
  textColor: '#0F172A',
};

const META_LABEL_STYLE = {
  fontWeight: 'bold' as const,
  textColor: '#334155',
};

const TOTAL_STYLE = {
  fontWeight: 'bold' as const,
  backgroundColor: '#F8FAFC',
  textColor: '#0F172A',
  topBorderColor: '#94A3B8',
  topBorderStyle: 'thin' as const,
  bottomBorderColor: '#94A3B8',
  bottomBorderStyle: 'double' as const,
};

/**
 * Strips XML 1.0 illegal control characters from cell text while preserving tabs and newlines.
 */
export function sanitizeExcelText(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (
      (code >= 0 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f)
    ) {
      continue;
    }
    out += str[i];
  }
  return out;
}

function stripAllControlChars(str: string): string {
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || code === 0x7f) {
      out += '_';
    } else {
      out += str[i];
    }
  }
  return out;
}

/**
 * Sanitizes a single filename segment so it is safe on Windows, macOS, and Linux.
 */
export function sanitizeExcelFilenamePart(value: string | null | undefined, fallback = 'Order'): string {
  const cleaned = stripAllControlChars(sanitizeExcelText(value ?? ''))
    .replace(FILENAME_FORBIDDEN_REGEX, '_')
    .replace(/[\s_]+/g, '_')
    .replace(/^[_.]+|[_.]+$/g, '');
  return cleaned || fallback;
}

/**
 * Builds a deterministic, Windows-safe `.xlsx` filename using local YYYY-MM-DD date.
 */
export function buildExcelFilename(
  orderNo: string | null | undefined,
  reportSlug: string,
  dateStr: string = getTodayDateString()
): string {
  const safeOrder = sanitizeExcelFilenamePart(orderNo, 'Order');
  const safeSlug = sanitizeExcelFilenamePart(reportSlug, 'Export');
  const safeDate = sanitizeExcelFilenamePart(dateStr, getTodayDateString());
  return `${safeOrder}_${safeSlug}_${safeDate}.xlsx`;
}

/**
 * Normalizes an Excel sheet tab name to <= 31 chars without forbidden characters.
 */
export function sanitizeSheetName(name: string, fallback = 'Sheet1'): string {
  const cleaned = sanitizeExcelText(name)
    .replace(SHEET_FORBIDDEN_REGEX, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31)
    .trim();
  return cleaned || fallback;
}

function strCell(
  value: unknown,
  extra?: Partial<Omit<Extract<Cell, object>, 'value' | 'type'>>
): Cell {
  return {
    type: String,
    value: sanitizeExcelText(value),
    ...extra,
  };
}

function numCell(
  value: number | null | undefined,
  extra?: Partial<Omit<Extract<Cell, object>, 'value' | 'type'>>
): Cell {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return null;
  }
  return {
    type: Number,
    value,
    ...extra,
  };
}

/**
 * Formats date-only strings deterministically without UTC-to-local day shifts.
 */
export function formatExcelDateOnly(value: string | null | undefined): string {
  const raw = sanitizeExcelText(value).trim();
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return raw;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    return raw;
  }
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, '0');
  const d = String(parsed.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Formats timestamp strings deterministically in local time (YYYY-MM-DD HH:mm).
 */
export function formatExcelTimestamp(value: string | null | undefined): string {
  const raw = sanitizeExcelText(value).trim();
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return raw;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    return raw;
  }
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, '0');
  const d = String(parsed.getDate()).padStart(2, '0');
  const hh = String(parsed.getHours()).padStart(2, '0');
  const mm = String(parsed.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

function formatClientCompany(order: UnifiedProductionOrder): string {
  if (!order.client) return 'Direct Order';
  const parts = [order.client.name?.trim(), order.client.company_name?.trim()].filter(Boolean);
  return parts.length > 0 ? parts.join(' — ') : 'Direct Order';
}

function buildOrderMetadataRows(
  title: string,
  order: UnifiedProductionOrder,
  extraPairs: Array<[string, Cell]>
): Row[] {
  const rows: Row[] = [
    [strCell(title, TITLE_STYLE)],
    [strCell('Order No', META_LABEL_STYLE), strCell(order.order_no)],
    [strCell('Client / Company', META_LABEL_STYLE), strCell(formatClientCompany(order))],
    [strCell('Product', META_LABEL_STYLE), strCell(order.product_name)],
    [strCell('Order Status', META_LABEL_STYLE), strCell(order.status)],
    [
      strCell('Order Date', META_LABEL_STYLE),
      strCell(formatExcelDateOnly(order.order_date || order.created_at) || '—'),
    ],
    [strCell('Due Date', META_LABEL_STYLE), strCell(formatExcelDateOnly(order.due_date) || '—')],
    [strCell('Order Qty', META_LABEL_STYLE), numCell(order.total_qty || 0)],
  ];

  for (const [label, cell] of extraPairs) {
    rows.push([strCell(label, META_LABEL_STYLE), cell]);
  }

  rows.push([]);
  return rows;
}

/**
 * Returns true if a Printing BOM allocation contains any saved configuration or activity
 * and should be included in Printing Excel exports (excluding untouched duplicate/default rows).
 */
export function isPrintingRowExportable(alloc: MaterialAllocation): boolean {
  if (normalizePrintingDetails(alloc.printing_details).length > 0) return true;
  if (alloc.description?.trim() || alloc.remarks?.trim()) return true;
  if (alloc.vendor_id || alloc.vendor?.name?.trim()) return true;
  if (alloc.timeline?.trim()) return true;
  if (alloc.status === 'received') return true;
  return false;
}

export function getScopedPrintingAllocations(
  order: UnifiedProductionOrder,
  sectionId?: ContextualSectionId
): MaterialAllocation[] {
  return sortAllocations(order.material_allocations ?? []).filter((alloc) => {
    if (!isAllocationApplicable(alloc)) return false;
    if (!isPrintingComponent(alloc.component_name)) return false;
    if (sectionId && resolveSectionForAllocation(alloc) !== sectionId) return false;
    return true;
  });
}

export function hasExportablePrintingData(
  order: UnifiedProductionOrder,
  sectionId?: ContextualSectionId
): boolean {
  return getScopedPrintingAllocations(order, sectionId).some(isPrintingRowExportable);
}

export function getExportablePrintingTotalQty(
  order: UnifiedProductionOrder,
  sectionId?: ContextualSectionId
): number {
  let total = 0;
  for (const alloc of getScopedPrintingAllocations(order, sectionId)) {
    if (!isPrintingRowExportable(alloc)) continue;
    const structured = normalizePrintingDetails(alloc.printing_details);
    if (structured.length > 0) {
      total += sumPrintingDetailsQty(structured);
    } else {
      total += alloc.qty && alloc.qty > 0 ? alloc.qty : order.total_qty || 0;
    }
  }
  return total;
}

/**
 * Pure workbook builder for per-order Batch Details (Fragrances & Variant Breakdown).
 */
export function buildBatchDetailsWorkbook(
  order: UnifiedProductionOrder,
  today: string = getTodayDateString()
): ExcelWorkbookSpec {
  const sortedRows = sortBatchDetails(order.batch_details);
  const perRowTotals = sortedRows.map((bd) => {
    const variants = Array.isArray(bd.variants) ? bd.variants : [];
    if (variants.length > 0) {
      return variants.reduce((sum, v) => sum + (Number(v.qty) || 0), 0);
    }
    return Number(bd.total_qty) || 0;
  });

  const recordedBatchUnits = perRowTotals.reduce((sum, n) => sum + n, 0);
  const orderTotalQty = Number(order.total_qty) || 0;
  let varianceText = '—';
  if (orderTotalQty > 0) {
    if (recordedBatchUnits === orderTotalQty) {
      varianceText = '0 (Matched)';
    } else if (recordedBatchUnits < orderTotalQty) {
      varianceText = `${(orderTotalQty - recordedBatchUnits).toLocaleString()} remaining`;
    } else {
      varianceText = `+${(recordedBatchUnits - orderTotalQty).toLocaleString()} over`;
    }
  }

  const metadataRows = buildOrderMetadataRows('BATCH DETAILS REPORT', order, [
    ['Recorded Batch Units', numCell(recordedBatchUnits)],
    ['Remaining / Variance', strCell(varianceText)],
  ]);

  const headerRow: Row = [
    strCell('#', { ...HEADER_STYLE, align: 'center' }),
    strCell('Fragrance', HEADER_STYLE),
    strCell(BATCH_VARIANTS_NAME_LABEL, HEADER_STYLE),
    strCell('Variant / Size', HEADER_STYLE),
    strCell('Qty', { ...HEADER_STYLE, align: 'right' }),
    strCell('Fragrance Subtotal', { ...HEADER_STYLE, align: 'right' }),
    strCell('Updated By', HEADER_STYLE),
    strCell('Updated At', HEADER_STYLE),
  ];

  const dataRows: Row[] = [];
  if (sortedRows.length === 0) {
    dataRows.push([
      null,
      strCell('No batch details recorded'),
      null,
      null,
      numCell(0),
      numCell(0),
      null,
      null,
    ]);
  } else {
    sortedRows.forEach((bd, bdIdx) => {
      const fragranceTotal = perRowTotals[bdIdx];
      const variantsName = formatBatchVariantsName(bd);
      const hasAudit = Boolean(bd.updated_by || bd.updated_by_user_id);
      const updatedBy = hasAudit ? (bd.updated_by?.trim() || '') : '';
      const updatedAt = hasAudit ? formatExcelTimestamp(bd.updated_at) : '';
      const variants = Array.isArray(bd.variants) ? bd.variants : [];

      if (variants.length === 0) {
        dataRows.push([
          numCell(bdIdx + 1, { align: 'center' }),
          strCell(bd.fragrance_name),
          strCell(variantsName),
          strCell('—'),
          numCell(fragranceTotal),
          numCell(fragranceTotal, { fontWeight: 'bold' }),
          strCell(updatedBy),
          strCell(updatedAt),
        ]);
        return;
      }

      variants.forEach((v, vIdx) => {
        const vQty = Number(v.qty) || 0;
        dataRows.push([
          numCell(bdIdx + 1, { align: 'center' }),
          strCell(bd.fragrance_name),
          strCell(variantsName),
          strCell(v.variant),
          numCell(vQty),
          vIdx === 0 ? numCell(fragranceTotal, { fontWeight: 'bold' }) : null,
          strCell(updatedBy),
          strCell(updatedAt),
        ]);
      });
    });
  }

  const totalsRow: Row = [
    strCell('', TOTAL_STYLE),
    strCell('Total', TOTAL_STYLE),
    strCell('', TOTAL_STYLE),
    strCell('', TOTAL_STYLE),
    numCell(recordedBatchUnits, TOTAL_STYLE),
    numCell(recordedBatchUnits, TOTAL_STYLE),
    strCell('', TOTAL_STYLE),
    strCell('', TOTAL_STYLE),
  ];

  const columns: ExcelColumnSpec[] = [
    { width: 8 },
    { width: 28 },
    { width: 24 },
    { width: 18 },
    { width: 14 },
    { width: 20 },
    { width: 18 },
    { width: 18 },
  ];

  return {
    filename: buildExcelFilename(order.order_no, 'Batch_Details', today),
    sheets: [
      {
        name: sanitizeSheetName('Batch Details'),
        data: [...metadataRows, headerRow, ...dataRows, totalsRow],
        columns,
      },
    ],
  };
}

/**
 * Shared Printing table builder returning header, rows, totals, and exact total quantity.
 */
export function buildPrintingSheetRows(
  printingAllocs: MaterialAllocation[],
  order: UnifiedProductionOrder,
  suppliers: Supplier[]
): { rows: Row[]; totalPrintingQty: number; columns: ExcelColumnSpec[] } {
  const supplierMap = new Map(suppliers.map((s) => [s.id, s.name]));
  const exportableAllocs = sortAllocations(printingAllocs).filter(
    (alloc) => isPrintingComponent(alloc.component_name) && isPrintingRowExportable(alloc)
  );

  const headerRow: Row = [
    strCell('Line #', { ...HEADER_STYLE, align: 'center' }),
    strCell('Component', HEADER_STYLE),
    strCell('Source', HEADER_STYLE),
    strCell('Bottle Name', HEADER_STYLE),
    strCell('Variant Name', HEADER_STYLE),
    strCell('Process', HEADER_STYLE),
    strCell('Quantity', { ...HEADER_STYLE, align: 'right' }),
    strCell('Supplier', HEADER_STYLE),
    strCell('Due Date', HEADER_STYLE),
    strCell('Status', HEADER_STYLE),
    strCell('Remarks / Legacy Spec', HEADER_STYLE),
  ];

  const dataRows: Row[] = [];
  let lineNo = 0;
  let totalPrintingQty = 0;

  for (const alloc of exportableAllocs) {
    const sourceLabel = alloc.source === 'stock' ? 'In-House Stock' : 'Vendor';
    const supplierLabel =
      alloc.source === 'stock'
        ? 'In-House Stock'
        : supplierMap.get(alloc.vendor_id ?? '') ?? alloc.vendor?.name?.trim() ?? 'Unassigned';
    const dueDate = formatExcelDateOnly(alloc.timeline) || '—';
    const statusLabel = alloc.status === 'received' ? 'Finishing Done' : 'Pending';
    const baseRemarks = [alloc.description?.trim(), alloc.remarks?.trim()]
      .filter(Boolean)
      .join(' — ');
    const structured = normalizePrintingDetails(alloc.printing_details);

    if (structured.length > 0) {
      const plannedSum = sumPrintingDetailsQty(structured);
      const processedNote =
        alloc.status === 'received' &&
        alloc.qty_received != null &&
        alloc.qty_received !== plannedSum
          ? `Processed Qty: ${alloc.qty_received.toLocaleString()}`
          : '';
      let isFirstRowOfAlloc = true;

      for (const bottle of structured) {
        for (const variant of bottle.variants) {
          lineNo += 1;
          totalPrintingQty += variant.qty;
          const remarksCol = isFirstRowOfAlloc
            ? [baseRemarks, processedNote].filter(Boolean).join(' — ')
            : baseRemarks;
          isFirstRowOfAlloc = false;

          dataRows.push([
            numCell(lineNo, { align: 'center' }),
            strCell(alloc.component_name),
            strCell(sourceLabel),
            strCell(bottle.bottle_name),
            strCell(variant.variant_name),
            strCell(variant.process),
            numCell(variant.qty),
            strCell(supplierLabel),
            strCell(dueDate),
            strCell(statusLabel),
            strCell(remarksCol),
          ]);
        }
      }
    } else {
      lineNo += 1;
      const fallbackQty = alloc.qty && alloc.qty > 0 ? alloc.qty : order.total_qty || 0;
      totalPrintingQty += fallbackQty;
      const processedNote =
        alloc.status === 'received' &&
        alloc.qty_received != null &&
        alloc.qty_received !== fallbackQty
          ? `Processed Qty: ${alloc.qty_received.toLocaleString()}`
          : '';
      const remarksCol = [baseRemarks, processedNote].filter(Boolean).join(' — ');

      dataRows.push([
        numCell(lineNo, { align: 'center' }),
        strCell(alloc.component_name),
        strCell(sourceLabel),
        strCell(''),
        strCell(''),
        strCell(''),
        numCell(fallbackQty),
        strCell(supplierLabel),
        strCell(dueDate),
        strCell(statusLabel),
        strCell(remarksCol),
      ]);
    }
  }

  if (dataRows.length === 0) {
    dataRows.push([
      null,
      null,
      null,
      strCell('No printing details recorded'),
      null,
      null,
      numCell(0),
      null,
      null,
      null,
      null,
    ]);
  }

  const totalsRow: Row = [
    strCell('', TOTAL_STYLE),
    strCell('Total', TOTAL_STYLE),
    strCell('', TOTAL_STYLE),
    strCell('', TOTAL_STYLE),
    strCell('', TOTAL_STYLE),
    strCell('', TOTAL_STYLE),
    numCell(totalPrintingQty, TOTAL_STYLE),
    strCell('', TOTAL_STYLE),
    strCell('', TOTAL_STYLE),
    strCell('', TOTAL_STYLE),
    strCell('', TOTAL_STYLE),
  ];

  const columns: ExcelColumnSpec[] = [
    { width: 9 },
    { width: 16 },
    { width: 16 },
    { width: 24 },
    { width: 16 },
    { width: 24 },
    { width: 13 },
    { width: 22 },
    { width: 14 },
    { width: 16 },
    { width: 30 },
  ];

  return {
    rows: [headerRow, ...dataRows, totalsRow],
    totalPrintingQty,
    columns,
  };
}

/**
 * Pure workbook builder for per-order Printing Details (optionally scoped to a contextual section).
 */
export function buildPrintingDetailsWorkbook(
  order: UnifiedProductionOrder,
  suppliers: Supplier[],
  options: { sectionId?: ContextualSectionId; today?: string } = {}
): ExcelWorkbookSpec {
  const scopedAllocs = getScopedPrintingAllocations(order, options.sectionId);
  const { rows: tableRows, totalPrintingQty, columns } = buildPrintingSheetRows(
    scopedAllocs,
    order,
    suppliers
  );

  const metadataRows = buildOrderMetadataRows('PRINTING DETAILS REPORT', order, [
    ['Total Printing Qty', numCell(totalPrintingQty)],
  ]);

  return {
    filename: buildExcelFilename(order.order_no, 'Printing_Details', options.today),
    sheets: [
      {
        name: sanitizeSheetName('Printing Details'),
        data: [...metadataRows, ...tableRows],
        columns,
      },
    ],
  };
}

/**
 * Lazy-loads `write-excel-file/browser` and triggers a client-side `.xlsx` file download.
 */
export async function writeExcelWorkbook(workbook: ExcelWorkbookSpec): Promise<void> {
  if (workbook.sheets.length === 0) {
    throw new Error('Cannot export an empty Excel workbook.');
  }
  const { default: writeXlsxFile } = await import('write-excel-file/browser');

  if (workbook.sheets.length === 1) {
    const [sheet] = workbook.sheets;
    await writeXlsxFile(sheet.data, {
      sheet: sheet.name,
      columns: sheet.columns,
    }).toFile(workbook.filename);
    return;
  }

  await writeXlsxFile(
    workbook.sheets.map((sheet) => ({
      sheet: sheet.name,
      data: sheet.data,
      columns: sheet.columns,
    }))
  ).toFile(workbook.filename);
}

export async function downloadBatchDetailsExcel(order: UnifiedProductionOrder): Promise<string> {
  const workbook = buildBatchDetailsWorkbook(order);
  await writeExcelWorkbook(workbook);
  return workbook.filename;
}

export async function downloadPrintingDetailsExcel(
  order: UnifiedProductionOrder,
  suppliers: Supplier[],
  options?: { sectionId?: ContextualSectionId }
): Promise<string> {
  const workbook = buildPrintingDetailsWorkbook(order, suppliers, options);
  await writeExcelWorkbook(workbook);
  return workbook.filename;
}
