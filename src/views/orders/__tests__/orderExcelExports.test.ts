import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { CellObject } from 'write-excel-file/browser';
import type {
  MaterialAllocation,
  OrderBatchDetail,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import {
  buildBatchDetailsWorkbook,
  buildExcelFilename,
  buildPrintingDetailsWorkbook,
  downloadBatchDetailsExcel,
  downloadPrintingDetailsExcel,
  formatExcelDateOnly,
  getExportablePrintingTotalQty,
  hasExportablePrintingData,
  isPrintingRowExportable,
  sanitizeExcelFilenamePart,
  sanitizeExcelText,
  sanitizeSheetName,
} from '../orderExcelExports';

const { toFileMock, writeXlsxFileMock } = vi.hoisted(() => {
  const toFile = vi.fn().mockResolvedValue(undefined);
  const write = vi.fn().mockReturnValue({ toFile });
  return { toFileMock: toFile, writeXlsxFileMock: write };
});

vi.mock('write-excel-file/browser', () => ({
  default: writeXlsxFileMock,
}));

const SUPPLIERS: Supplier[] = [
  { id: 'sup-1', name: 'Shree Print Works', contact: '9999999999', created_at: '2026-12-01T00:00:00Z' },
  { id: 'sup-2', name: 'Royal Foilers', contact: '8888888888', created_at: '2026-12-01T00:00:00Z' },
];

function makeAlloc(overrides: Partial<MaterialAllocation> = {}): MaterialAllocation {
  return {
    id: 'alloc-1',
    order_id: 'ord-1',
    component_name: 'Printing',
    sort_order: 8,
    source: 'vendor',
    description: null,
    printing_details: [],
    vendor_id: null,
    stock_item_id: null,
    timeline: null,
    status: 'pending',
    received_at: null,
    remarks: null,
    created_at: '2026-12-01T00:00:00Z',
    qty: 1000,
    qty_received: null,
    inward_batch_id: null,
    receipt_id: null,
    location: 'Raw Stock Bay A',
    inward_batch: null,
    ...overrides,
  };
}

function makeBatch(overrides: Partial<OrderBatchDetail> = {}): OrderBatchDetail {
  return {
    id: 'bd-1',
    order_id: 'ord-1',
    sort_order: 1,
    fragrance_name: 'Royal Oud',
    party_name: null,
    variants: [
      { variant: '50ml', qty: 300 },
      { variant: '100ml', qty: 200 },
    ],
    total_qty: 500,
    updated_by: 'Admin',
    updated_by_user_id: null,
    updated_at: '2026-12-05T10:30:00Z',
    created_at: '2026-12-01T10:00:00Z',
    ...overrides,
  };
}

function makeOrder(overrides: Partial<UnifiedProductionOrder> = {}): UnifiedProductionOrder {
  return {
    id: 'ord-1',
    order_no: 'PO-2026-001',
    client_id: 'cli-1',
    product_name: 'Signature Collection',
    variants: ['50ml', '100ml'],
    total_qty: 1000,
    order_date: '2026-12-01',
    due_date: '2026-12-20',
    status: 'in_progress',
    notes: null,
    completed_at: null,
    created_at: '2026-12-01T08:00:00Z',
    client: {
      id: 'cli-1',
      name: 'Aurora Perfumes',
      company_name: 'Aurora Pvt Ltd',
      email: null,
      phone: null,
      preferences: null,
      status: 'active',
      created_at: '2026-12-01T00:00:00Z',
    },
    material_allocations: [],
    follow_up_steps: [],
    batch_details: [],
    ...overrides,
  };
}

function cellVal(cell: unknown): unknown {
  if (cell && typeof cell === 'object' && 'value' in cell) {
    return (cell as CellObject).value;
  }
  return cell;
}

describe('orderExcelExports', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('safety & formatting helpers', () => {
    it('sanitizes Windows-unsafe filenames, XML control chars, and sheet names', () => {
      expect(sanitizeExcelFilenamePart('PO/2026:001*?"<>|  test.')).toBe('PO_2026_001_test');
      expect(sanitizeExcelFilenamePart('///...___')).toBe('Order');
      expect(buildExcelFilename('ORD/10:1', 'Batch Details', '2026-12-10')).toBe(
        'ORD_10_1_Batch_Details_2026-12-10.xlsx'
      );
      const sanitizedSheet = sanitizeSheetName('Printing: [2026] / Test * Very Long Sheet Name');
      expect(sanitizedSheet).toBe('Printing 2026 Test Very Long Sh');
      expect(sanitizedSheet.length).toBeLessThanOrEqual(31);
      expect(sanitizeExcelText('Safe\x00\x08Text\nNextLine')).toBe('SafeText\nNextLine');
      expect(formatExcelDateOnly('2026-12-08')).toBe('2026-12-08');
    });
  });

  describe('buildBatchDetailsWorkbook', () => {
    it('sorts rows, expands variants without double-counting Fragrance Subtotal, and reconciles totals', () => {
      const order = makeOrder({
        total_qty: 1000,
        batch_details: [
          makeBatch({
            id: 'bd-2',
            sort_order: 2,
            fragrance_name: 'White Ambergris',
            party_name: 'Custom Party',
            variants: [],
            total_qty: 250,
            updated_by: null,
            updated_by_user_id: null,
            updated_at: '2026-12-02T00:00:00Z',
          }),
          makeBatch({
            id: 'bd-1',
            sort_order: 1,
            fragrance_name: '=SUM(A1:A5)',
            party_name: null,
            variants: [
              { variant: '50ml', qty: 400 },
              { variant: '100ml', qty: 350 },
            ],
            total_qty: 750,
            updated_by: 'Admin',
          }),
        ],
      });

      const wb = buildBatchDetailsWorkbook(order, '2026-12-10');
      expect(wb.filename).toBe('PO-2026-001_Batch_Details_2026-12-10.xlsx');
      expect(wb.sheets).toHaveLength(1);
      const sheet = wb.sheets[0];
      expect(sheet.name).toBe('Batch Details');

      const metaRows = sheet.data.slice(0, 10);
      expect(metaRows.map((r) => cellVal(r[0]))).toContain('Recorded Batch Units');
      const recordedMeta = metaRows.find((r) => cellVal(r[0]) === 'Recorded Batch Units')!;
      expect(cellVal(recordedMeta[1])).toBe(1000);
      const varianceMeta = metaRows.find((r) => cellVal(r[0]) === 'Remaining / Variance')!;
      expect(cellVal(varianceMeta[1])).toBe('0 (Matched)');

      // Row index 11 is table header, 12..14 are data rows, 15 is totals row
      const header = sheet.data[11];
      expect(header.map(cellVal)).toEqual([
        '#',
        'Fragrance',
        'Variants Name',
        'Variant / Size',
        'Qty',
        'Fragrance Subtotal',
        'Updated By',
        'Updated At',
      ]);

      const row1 = sheet.data[12];
      const row2 = sheet.data[13];
      const row3 = sheet.data[14];
      const totalRow = sheet.data[15];

      // Explicit String cell prevents formula execution without corrupting text with leading '
      expect((row1[1] as CellObject).type).toBe(String);
      expect(cellVal(row1[1])).toBe('=SUM(A1:A5)');
      expect(cellVal(row1[2])).toBe('');
      expect(cellVal(row1[3])).toBe('50ml');
      expect((row1[4] as CellObject).type).toBe(Number);
      expect(cellVal(row1[4])).toBe(400);
      expect(cellVal(row1[5])).toBe(750);
      expect(cellVal(row1[6])).toBe('Admin');
      expect(String(cellVal(row1[7])).length).toBeGreaterThan(0);

      // Second variant row keeps # / Fragrance / Variants Name for AutoFilter, sets Fragrance Subtotal = null
      expect(cellVal(row2[0])).toBe(1);
      expect(cellVal(row2[1])).toBe('=SUM(A1:A5)');
      expect(cellVal(row2[3])).toBe('100ml');
      expect(cellVal(row2[4])).toBe(350);
      expect(row2[5]).toBeNull();

      // Empty variants fallback uses bd.total_qty and clears Updated At when no updated_by/user_id
      expect(cellVal(row3[0])).toBe(2);
      expect(cellVal(row3[1])).toBe('White Ambergris');
      expect(cellVal(row3[2])).toBe('Custom Party');
      expect(cellVal(row3[3])).toBe('—');
      expect(cellVal(row3[4])).toBe(250);
      expect(cellVal(row3[5])).toBe(250);
      expect(cellVal(row3[6])).toBe('');
      expect(cellVal(row3[7])).toBe('');

      // Totals reconcile exactly across Qty and Fragrance Subtotal
      expect(cellVal(totalRow[1])).toBe('Total');
      expect(cellVal(totalRow[4])).toBe(1000);
      expect(cellVal(totalRow[5])).toBe(1000);
    });

    it('handles zero order_qty, null client, and empty batch details cleanly', () => {
      const order = makeOrder({
        client: null,
        total_qty: 0,
        batch_details: [],
      });
      const wb = buildBatchDetailsWorkbook(order, '2026-12-10');
      const sheet = wb.sheets[0];
      expect(cellVal(sheet.data[2][1])).toBe('Direct Order');
      const varianceMeta = sheet.data.find((r) => cellVal(r[0]) === 'Remaining / Variance')!;
      expect(cellVal(varianceMeta[1])).toBe('—');
      expect(cellVal(sheet.data[12][1])).toBe('No batch details recorded');
      expect(cellVal(sheet.data[13][4])).toBe(0);
    });
  });

  describe('buildPrintingDetailsWorkbook & exportability helpers', () => {
    it('excludes untouched duplicated/default printing rows and scopes Section 1 vs Section 6', () => {
      const untouchedDefault = makeAlloc({ id: 'p-empty', sort_order: 8 });
      const structuredPrinting = makeAlloc({
        id: 'p-1',
        sort_order: 8,
        vendor_id: 'sup-1',
        timeline: '2026-12-12',
        status: 'received',
        qty: 1000,
        qty_received: 750,
        description: 'Urgent gold batch',
        printing_details: [
          {
            bottle_name: '100ml Clear Glass',
            variants: [
              { variant_name: '100ml', process: 'Gold Foil', qty: 500 },
              { variant_name: '50ml', process: 'Matte Black', qty: 300 },
            ],
          },
        ],
      });
      const legacyPrinting = makeAlloc({
        id: 'p-2',
        sort_order: 8,
        source: 'stock',
        qty: 200,
        description: 'Legacy screen print',
        remarks: 'Sample approved',
        printing_details: [],
      });
      const section6CustomPrinting = makeAlloc({
        id: 'p-custom',
        component_name: 'Custom Foil Printing',
        sort_order: 11,
        vendor_id: 'sup-2',
        qty: 400,
        description: 'Custom carton printing',
      });

      const order = makeOrder({
        material_allocations: [
          untouchedDefault,
          structuredPrinting,
          legacyPrinting,
          section6CustomPrinting,
        ],
      });

      expect(isPrintingRowExportable(untouchedDefault)).toBe(false);
      expect(isPrintingRowExportable(structuredPrinting)).toBe(true);
      expect(isPrintingRowExportable(legacyPrinting)).toBe(true);
      expect(hasExportablePrintingData(order, 'bottles_finish')).toBe(true);
      expect(getExportablePrintingTotalQty(order, 'bottles_finish')).toBe(1000);
      expect(getExportablePrintingTotalQty(order, 'raw_material_custom')).toBe(400);

      const wb = buildPrintingDetailsWorkbook(order, SUPPLIERS, {
        sectionId: 'bottles_finish',
        today: '2026-12-10',
      });
      expect(wb.filename).toBe('PO-2026-001_Printing_Details_2026-12-10.xlsx');
      const sheet = wb.sheets[0];

      const totalMeta = sheet.data.find((r) => cellVal(r[0]) === 'Total Printing Qty')!;
      expect(cellVal(totalMeta[1])).toBe(1000);

      // Header at row 10, 3 data rows (2 structured + 1 legacy), total at row 14
      const header = sheet.data[10];
      expect(header.map(cellVal)).toEqual([
        'Line #',
        'Component',
        'Source',
        'Bottle Name',
        'Variant Name',
        'Process',
        'Quantity',
        'Supplier',
        'Due Date',
        'Status',
        'Remarks / Legacy Spec',
      ]);

      const r1 = sheet.data[11];
      const r2 = sheet.data[12];
      const r3 = sheet.data[13];
      const totals = sheet.data[14];

      expect(cellVal(r1[0])).toBe(1);
      expect(cellVal(r1[3])).toBe('100ml Clear Glass');
      expect(cellVal(r1[4])).toBe('100ml');
      expect(cellVal(r1[5])).toBe('Gold Foil');
      expect(cellVal(r1[6])).toBe(500);
      expect(cellVal(r1[7])).toBe('Shree Print Works');
      expect(cellVal(r1[8])).toBe('2026-12-12');
      expect(cellVal(r1[9])).toBe('Finishing Done');
      expect(cellVal(r1[10])).toBe('Urgent gold batch — Processed Qty: 750');

      // Processed Qty appears only on first row of allocation
      expect(cellVal(r2[0])).toBe(2);
      expect(cellVal(r2[6])).toBe(300);
      expect(cellVal(r2[10])).toBe('Urgent gold batch');

      // Legacy stock printing row
      expect(cellVal(r3[0])).toBe(3);
      expect(cellVal(r3[2])).toBe('In-House Stock');
      expect(cellVal(r3[6])).toBe(200);
      expect(cellVal(r3[7])).toBe('In-House Stock');
      expect(cellVal(r3[9])).toBe('Pending');
      expect(cellVal(r3[10])).toBe('Legacy screen print — Sample approved');

      expect(cellVal(totals[1])).toBe('Total');
      expect(cellVal(totals[6])).toBe(1000);
    });

    it('returns false for hasExportablePrintingData when only untouched rows exist', () => {
      const order = makeOrder({
        material_allocations: [makeAlloc({ id: 'p-untouched', sort_order: 8 })],
      });
      expect(hasExportablePrintingData(order, 'bottles_finish')).toBe(false);
    });
  });

  describe('write-excel-file/browser integration', () => {
    it('lazy-loads write-excel-file/browser and calls .toFile() with sanitized filename', async () => {
      const order = makeOrder({
        order_no: 'PO/2026:99',
        batch_details: [makeBatch()],
        material_allocations: [
          makeAlloc({
            id: 'p-1',
            printing_details: [
              {
                bottle_name: '100ml Bottle',
                variants: [{ variant_name: '100ml', process: 'Foil', qty: 500 }],
              },
            ],
          }),
        ],
      });

      const batchFilename = await downloadBatchDetailsExcel(order);
      expect(batchFilename).toMatch(/^PO_2026_99_Batch_Details_\d{4}-\d{2}-\d{2}\.xlsx$/);
      expect(writeXlsxFileMock).toHaveBeenCalledTimes(1);
      expect(toFileMock).toHaveBeenCalledWith(batchFilename);

      const printFilename = await downloadPrintingDetailsExcel(order, SUPPLIERS, {
        sectionId: 'bottles_finish',
      });
      expect(printFilename).toMatch(/^PO_2026_99_Printing_Details_\d{4}-\d{2}-\d{2}\.xlsx$/);
      expect(writeXlsxFileMock).toHaveBeenCalledTimes(2);
      expect(toFileMock).toHaveBeenCalledWith(printFilename);
    });

    it('serializes Batch Details and Printing Details workbooks into valid PKZIP .xlsx buffers with real write-excel-file', async () => {
      const { default: writeRealXlsx } = await import('write-excel-file/universal-single-thread');
      const order = makeOrder({
        batch_details: [makeBatch()],
        material_allocations: [
          makeAlloc({
            id: 'p-1',
            vendor_id: 'sup-1',
            timeline: '2026-12-12',
            printing_details: [
              {
                bottle_name: '100ml Bottle',
                variants: [{ variant_name: '100ml', process: 'Gold Foil', qty: 500 }],
              },
            ],
          }),
        ],
      });

      const batchWb = buildBatchDetailsWorkbook(order, '2026-12-10');
      const batchBuf = await writeRealXlsx(batchWb.sheets[0].data, {
        sheet: batchWb.sheets[0].name,
        columns: batchWb.sheets[0].columns,
      }).toArrayBuffer();
      const batchBytes = new Uint8Array(batchBuf);
      expect(batchBytes.byteLength).toBeGreaterThan(1000);
      expect(batchBytes[0]).toBe(0x50); // 'P'
      expect(batchBytes[1]).toBe(0x4b); // 'K'

      const printWb = buildPrintingDetailsWorkbook(order, SUPPLIERS, {
        sectionId: 'bottles_finish',
        today: '2026-12-10',
      });
      const printBuf = await writeRealXlsx(printWb.sheets[0].data, {
        sheet: printWb.sheets[0].name,
        columns: printWb.sheets[0].columns,
      }).toArrayBuffer();
      const printBytes = new Uint8Array(printBuf);
      expect(printBytes.byteLength).toBeGreaterThan(1000);
      expect(printBytes[0]).toBe(0x50); // 'P'
      expect(printBytes[1]).toBe(0x4b); // 'K'
    });

    it('excludes not_applicable Printing rows from Excel exportability and workbooks', () => {
      const order = makeOrder({
        material_allocations: [
          makeAlloc({
            id: 'p-na',
            status: 'not_applicable',
            description: 'Old draft before marking N/A',
            vendor_id: 'sup-1',
            printing_details: [
              {
                bottle_name: '100ml Bottle',
                variants: [{ variant_name: '100ml', process: 'Gold Foil', qty: 500 }],
              },
            ],
          }),
        ],
      });

      expect(hasExportablePrintingData(order, 'bottles_finish')).toBe(false);
      expect(getExportablePrintingTotalQty(order, 'bottles_finish')).toBe(0);
    });
  });
});
