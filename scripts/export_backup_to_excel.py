"""
Stock Track Enterprise Data Backup to Excel Converter
Generates a multi-sheet, fully formatted, hyperlinked, human-readable
and machine-restorable Excel workbook from the official JSON database backup.
"""

import os
import sys
import glob
import json
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

# Paths
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
WORKSPACE_ROOT = os.path.dirname(PROJECT_ROOT)
ARTIFACT_DIR = os.environ.get("BACKUP_ARTIFACT_DIR", "").strip() or None


def get_backup_path(custom_path=None):
    if custom_path and os.path.exists(custom_path):
        return custom_path
    if len(sys.argv) > 1 and os.path.exists(sys.argv[1]):
        return sys.argv[1]

    backups_dir = os.path.join(PROJECT_ROOT, "backups")
    pattern = os.path.join(backups_dir, "backup_*.json")
    files = glob.glob(pattern)
    if not files:
        raise FileNotFoundError(f"No backup JSON files found in {backups_dir}")
    files.sort(reverse=True)
    return files[0]

# Styling Definitions
FONT_TITLE = Font(name="Segoe UI", size=16, bold=True, color="1E3A8A")
FONT_SUBTITLE = Font(name="Segoe UI", size=10, italic=True, color="64748B")
FONT_BACK_LINK = Font(name="Segoe UI", size=10, bold=True, color="2563EB", underline="single")
FONT_HEADER = Font(name="Segoe UI", size=11, bold=True, color="FFFFFF")
FONT_DATA_REGULAR = Font(name="Segoe UI", size=10, color="1E293B")
FONT_DATA_BOLD = Font(name="Segoe UI", size=10, bold=True, color="1E293B")
FONT_DATA_UUID = Font(name="Consolas", size=9, color="64748B")
FONT_SECTION_HDR = Font(name="Segoe UI", size=12, bold=True, color="1E3A8A")
FONT_KPI_VAL = Font(name="Segoe UI", size=22, bold=True, color="1E3A8A")
FONT_KPI_LBL = Font(name="Segoe UI", size=9, bold=True, color="64748B")
FONT_HYPERLINK = Font(name="Segoe UI", size=10, bold=True, color="2563EB", underline="single")

FILL_HEADER = PatternFill(start_color="1E3A8A", end_color="1E3A8A", fill_type="solid")
FILL_ZEBRA_ODD = PatternFill(start_color="F8FAFC", end_color="F8FAFC", fill_type="solid")
FILL_ZEBRA_EVEN = PatternFill(start_color="FFFFFF", end_color="FFFFFF", fill_type="solid")
FILL_CARD_BG = PatternFill(start_color="F1F5F9", end_color="F1F5F9", fill_type="solid")
FILL_CARD_BORDER = PatternFill(start_color="E2E8F0", end_color="E2E8F0", fill_type="solid")

FILL_STATUS_SUCCESS = PatternFill(start_color="DCFCE7", end_color="DCFCE7", fill_type="solid")
FONT_STATUS_SUCCESS = Font(name="Segoe UI", size=10, bold=True, color="15803D")

FILL_STATUS_WARNING = PatternFill(start_color="FEF3C7", end_color="FEF3C7", fill_type="solid")
FONT_STATUS_WARNING = Font(name="Segoe UI", size=10, bold=True, color="B45309")

FILL_STATUS_DANGER = PatternFill(start_color="FEE2E2", end_color="FEE2E2", fill_type="solid")
FONT_STATUS_DANGER = Font(name="Segoe UI", size=10, bold=True, color="B91C1C")

BORDER_THIN_SIDE = Side(border_style="thin", color="E2E8F0")
BORDER_DATA = Border(
    left=BORDER_THIN_SIDE,
    right=BORDER_THIN_SIDE,
    top=BORDER_THIN_SIDE,
    bottom=BORDER_THIN_SIDE
)
BORDER_HEADER = Border(
    left=Side(border_style="thin", color="1E40AF"),
    right=Side(border_style="thin", color="1E40AF"),
    top=Side(border_style="medium", color="1E3A8A"),
    bottom=Side(border_style="medium", color="1E3A8A")
)

ALIGN_LEFT = Alignment(horizontal="left", vertical="center")
ALIGN_CENTER = Alignment(horizontal="center", vertical="center")
ALIGN_RIGHT = Alignment(horizontal="right", vertical="center")
ALIGN_WRAP = Alignment(horizontal="left", vertical="center", wrap_text=True)

def safe_str(val):
    if val is None:
        return ""
    if isinstance(val, (dict, list)):
        return json.dumps(val)
    return str(val)

def build_lookup_dictionaries(backup_data):
    tables = backup_data.get("tables", {})
    
    # Stages lookup
    stages = {}
    for r in tables.get("stages", []):
        stages[r["id"]] = r
        
    # Suppliers lookup
    suppliers = {}
    for r in tables.get("suppliers", []):
        suppliers[r["id"]] = r
        
    # Items lookup
    items = {}
    for r in tables.get("items", []):
        items[r["id"]] = r
        
    # Batches lookup
    batches = {}
    for r in tables.get("inward_batches", []):
        batches[r["id"]] = r
        
    # Clients lookup
    clients = {}
    for r in tables.get("clients", []):
        clients[r["id"]] = r
        
    # Production Orders lookup
    orders = {}
    for r in tables.get("production_orders", []):
        orders[r["id"]] = r

    return {
        "stages": stages,
        "suppliers": suppliers,
        "items": items,
        "batches": batches,
        "clients": clients,
        "orders": orders
    }

def create_overview_sheet(wb, backup_data, sheet_catalog):
    ws = wb.active
    ws.title = "Overview"
    ws.views.sheetView[0].showGridLines = True
    
    metadata = backup_data.get("metadata", {})
    tables = backup_data.get("tables", {})
    views = backup_data.get("views", {})
    
    # Calculate High-Impact Physical Stock Totals
    inward_batches = tables.get("inward_batches", [])
    total_inward_units = sum(b.get("qty_received", 0) or 0 for b in inward_batches)
    stage_stock = views.get("v_stage_stock", [])
    total_stage_units = sum(s.get("qty", 0) or 0 for s in stage_stock)
    comp_stock = views.get("v_component_stock", [])
    total_comp_units = sum(c.get("available_stock", 0) or 0 for c in comp_stock)
    
    # Title Block
    ws.merge_cells("B2:I2")
    ws["B2"] = "STOCK TRACK - ENTERPRISE DATA BACKUP"
    ws["B2"].font = FONT_TITLE
    ws["B2"].alignment = Alignment(horizontal="left", vertical="center")
    
    ws.merge_cells("B3:I3")
    ws["B3"] = f"Complete System Archive • Total Physical Stock: {total_inward_units:,} Units ({total_inward_units/100000:.2f} Lakh Pcs) • Source: {metadata.get('supabaseUrl', 'Supabase Cloud')} • Commit: {metadata.get('gitCommit', 'main')[:7]}"
    ws["B3"].font = FONT_SUBTITLE
    ws["B3"].alignment = Alignment(horizontal="left", vertical="center")
    
    # Metadata Info Table (B5:E13)
    meta_rows = [
        ("Archive Timestamp", metadata.get("timestamp", "2026-11-21T13:26:10.552Z")),
        ("Total Inwarded Stock", f"{total_inward_units:,} Units ({total_inward_units/100000:.2f} Lakh Pcs)"),
        ("Active Factory Floor Stock", f"{total_stage_units:,} Units ({total_stage_units/100000:.2f} Lakh Pcs)"),
        ("Net Component Stock (BOM)", f"{total_comp_units:,} Units ({total_comp_units/100000:.2f} Lakh Pcs)"),
        ("Database Source Host", metadata.get("supabaseUrl", "https://shoyykqnvuccahvtgocv.supabase.co")),
        ("Git Version / Branch", f"{metadata.get('gitCommit', 'e4e7ff4')} ({metadata.get('gitBranch', 'main')})"),
        ("Total Archived Tables", str(len(tables))),
        ("Total Computed Views", str(len(views))),
        ("Total Records Archived", f"{sum(len(v) for v in tables.values()) + sum(len(v) for v in views.values()):,}")
    ]
    
    start_r = 5
    for i, (label, val) in enumerate(meta_rows):
        r = start_r + i
        ws.cell(row=r, column=2, value=label).font = FONT_DATA_BOLD
        ws.cell(row=r, column=2).fill = FILL_CARD_BG
        ws.cell(row=r, column=2).alignment = ALIGN_LEFT
        ws.cell(row=r, column=2).border = BORDER_DATA
        
        ws.merge_cells(start_row=r, start_column=3, end_row=r, end_column=5)
        c = ws.cell(row=r, column=3, value=val)
        c.font = FONT_DATA_REGULAR
        c.alignment = ALIGN_LEFT
        c.border = BORDER_DATA
        for col_idx in range(3, 6):
            ws.cell(row=r, column=col_idx).border = BORDER_DATA
            ws.cell(row=r, column=col_idx).fill = FILL_ZEBRA_EVEN

    # KPI Metric Cards (Highlighting the 2+ Lakh Stock Numbers Prominently!)
    kpis = [
        (f"TOTAL INWARD ({total_inward_units/100000:.2f} LAKH)", f"{total_inward_units:,}", 5, 6, "F", "G"),
        (f"FACTORY STOCK ({total_stage_units/100000:.2f} LAKH)", f"{total_stage_units:,}", 5, 6, "H", "I"),
        ("INWARD BATCHES", f"{len(inward_batches):,} Batches", 8, 9, "F", "G"),
        ("MASTER ITEMS (SKUs)", f"{len(tables.get('items', [])):,} Items", 8, 9, "H", "I"),
        (f"COMPONENT STOCK ({total_comp_units/100000:.2f} LAKH)", f"{total_comp_units:,}", 11, 12, "F", "G"),
        ("FACTORY MOVEMENTS", f"{len(tables.get('stage_movements', [])):,} Movements", 11, 12, "H", "I")
    ]
    
    for title, val, r1, r2, col_start_str, col_end_str in kpis:
        col1 = ord(col_start_str) - ord('A') + 1
        col2 = ord(col_end_str) - ord('A') + 1
        
        # Merge top row for value
        ws.merge_cells(start_row=r1, start_column=col1, end_row=r1, end_column=col2)
        top_cell = ws.cell(row=r1, column=col1, value=str(val))
        top_cell.font = FONT_KPI_VAL
        top_cell.alignment = Alignment(horizontal="center", vertical="bottom")
        top_cell.fill = FILL_CARD_BG
        
        # Merge bottom row for label
        ws.merge_cells(start_row=r2, start_column=col1, end_row=r2, end_column=col2)
        bot_cell = ws.cell(row=r2, column=col1, value=title)
        bot_cell.font = FONT_KPI_LBL
        bot_cell.alignment = Alignment(horizontal="center", vertical="top")
        bot_cell.fill = FILL_CARD_BG
        
        # Borders around both rows
        for cr in (r1, r2):
            for cc in range(col1, col2 + 1):
                ws.cell(row=cr, column=cc).border = BORDER_DATA

    # Table of Contents Section
    toc_start_row = 15
    ws.merge_cells(f"B{toc_start_row}:I{toc_start_row}")
    ws[f"B{toc_start_row}"] = "WORKBOOK TABLE OF CONTENTS & QUICK NAVIGATION"
    ws[f"B{toc_start_row}"].font = FONT_SECTION_HDR
    ws[f"B{toc_start_row}"].alignment = ALIGN_LEFT
    
    headers = ["#", "Sheet Name", "Category", "Row Count", "Business Description", "Quick Jump"]
    hdr_row = toc_start_row + 1
    col_mapping = [2, 3, 4, 5, 6, 8] # B, C, D, E, F (merged to G), H (merged to I)
    
    ws.cell(row=hdr_row, column=2, value="#").alignment = ALIGN_CENTER
    ws.cell(row=hdr_row, column=3, value="Sheet Name").alignment = ALIGN_LEFT
    ws.cell(row=hdr_row, column=4, value="Category").alignment = ALIGN_LEFT
    ws.cell(row=hdr_row, column=5, value="Row Count").alignment = ALIGN_RIGHT
    
    ws.merge_cells(f"F{hdr_row}:G{hdr_row}")
    ws.cell(row=hdr_row, column=6, value="Description").alignment = ALIGN_LEFT
    
    ws.merge_cells(f"H{hdr_row}:I{hdr_row}")
    ws.cell(row=hdr_row, column=8, value="Navigation").alignment = ALIGN_CENTER
    
    for c_idx in range(2, 10):
        cell = ws.cell(row=hdr_row, column=c_idx)
        cell.font = FONT_HEADER
        cell.fill = FILL_HEADER
        cell.border = BORDER_HEADER

    cur_row = hdr_row + 1
    for idx, item in enumerate(sheet_catalog, start=1):
        # Even / odd row fill
        row_fill = FILL_ZEBRA_ODD if idx % 2 == 1 else FILL_ZEBRA_EVEN
        
        # Col B: #
        c = ws.cell(row=cur_row, column=2, value=idx)
        c.font = FONT_DATA_REGULAR
        c.alignment = ALIGN_CENTER
        c.fill = row_fill
        c.border = BORDER_DATA
        
        # Col C: Sheet Name
        c = ws.cell(row=cur_row, column=3, value=item["title"])
        c.font = FONT_DATA_BOLD
        c.alignment = ALIGN_LEFT
        c.fill = row_fill
        c.border = BORDER_DATA
        
        # Col D: Category
        c = ws.cell(row=cur_row, column=4, value=item["category"])
        c.font = FONT_DATA_REGULAR
        c.alignment = ALIGN_LEFT
        c.fill = row_fill
        c.border = BORDER_DATA
        
        # Col E: Row Count
        c = ws.cell(row=cur_row, column=5, value=item["count"])
        c.font = FONT_DATA_BOLD
        c.number_format = "#,##0"
        c.alignment = ALIGN_RIGHT
        c.fill = row_fill
        c.border = BORDER_DATA
        
        # Col F-G: Description
        ws.merge_cells(start_row=cur_row, start_column=6, end_row=cur_row, end_column=7)
        c = ws.cell(row=cur_row, column=6, value=item["description"])
        c.font = FONT_DATA_REGULAR
        c.alignment = ALIGN_LEFT
        c.fill = row_fill
        for cc in [6, 7]:
            ws.cell(row=cur_row, column=cc).border = BORDER_DATA
            ws.cell(row=cur_row, column=cc).fill = row_fill
            
        # Col H-I: Link
        ws.merge_cells(start_row=cur_row, start_column=8, end_row=cur_row, end_column=9)
        c = ws.cell(row=cur_row, column=8)
        sheet_target = item["title"]
        c.value = f'=HYPERLINK("#\'{sheet_target}\'!A1", "Go to {sheet_target} →")'
        c.font = FONT_HYPERLINK
        c.alignment = ALIGN_CENTER
        for cc in [8, 9]:
            ws.cell(row=cur_row, column=cc).border = BORDER_DATA
            ws.cell(row=cur_row, column=cc).fill = row_fill
            
        cur_row += 1

    # Overview Tab Color
    ws.sheet_properties.tabColor = "1E3A8A"

    # Column widths for Overview
    ws.column_dimensions["A"].width = 4
    ws.column_dimensions["B"].width = 6
    ws.column_dimensions["C"].width = 24
    ws.column_dimensions["D"].width = 22
    ws.column_dimensions["E"].width = 14
    ws.column_dimensions["F"].width = 26
    ws.column_dimensions["G"].width = 26
    ws.column_dimensions["H"].width = 14
    ws.column_dimensions["I"].width = 14

def style_data_sheet(ws, title, subtitle, columns, rows_data, tab_color=None, total_keys=None):
    ws.views.sheetView[0].showGridLines = True
    if tab_color:
        ws.sheet_properties.tabColor = tab_color
    
    # Row 1: Back Link
    c1 = ws.cell(row=1, column=1)
    c1.value = '=HYPERLINK("#\'Overview\'!A1", "← Back to Overview")'
    c1.font = FONT_BACK_LINK
    c1.alignment = ALIGN_LEFT
    
    # Row 2: Title Banner
    c2 = ws.cell(row=2, column=1)
    c2.value = f"{title.upper()} ({len(rows_data):,} Records)"
    c2.font = FONT_TITLE
    c2.alignment = ALIGN_LEFT
    
    # Row 3: Subtitle
    c3 = ws.cell(row=3, column=1)
    c3.value = subtitle
    c3.font = FONT_SUBTITLE
    c3.alignment = ALIGN_LEFT
    
    # Row 4: Column Headers
    header_row = 4
    for col_idx, col_def in enumerate(columns, start=1):
        cell = ws.cell(row=header_row, column=col_idx, value=col_def["header"])
        cell.font = FONT_HEADER
        cell.fill = FILL_HEADER
        cell.alignment = col_def.get("align", ALIGN_LEFT)
        cell.border = BORDER_HEADER
        
    # Data Rows
    current_row = 5
    for r_idx, row in enumerate(rows_data):
        row_fill = FILL_ZEBRA_ODD if r_idx % 2 == 1 else FILL_ZEBRA_EVEN
        
        for col_idx, col_def in enumerate(columns, start=1):
            val = row.get(col_def["key"])
            cell = ws.cell(row=current_row, column=col_idx)
            
            # Formatter handling
            col_type = col_def.get("type", "text")
            
            if val is None or val == "":
                cell.value = ""
                cell.font = FONT_DATA_REGULAR
                cell.alignment = col_def.get("align", ALIGN_LEFT)
            elif col_type == "int":
                try:
                    cell.value = int(val)
                    cell.number_format = "#,##0"
                except (ValueError, TypeError):
                    cell.value = val
                cell.font = FONT_DATA_REGULAR
                cell.alignment = ALIGN_RIGHT
            elif col_type == "uuid":
                cell.value = str(val)
                cell.font = FONT_DATA_UUID
                cell.alignment = ALIGN_LEFT
            elif col_type == "status":
                status_str = str(val).lower()
                cell.value = str(val)
                cell.alignment = ALIGN_CENTER
                if status_str in ["yes", "active", "completed", "received", "primary"]:
                    cell.fill = FILL_STATUS_SUCCESS
                    cell.font = FONT_STATUS_SUCCESS
                elif status_str in ["pending", "planning"]:
                    cell.fill = FILL_STATUS_WARNING
                    cell.font = FONT_STATUS_WARNING
                elif status_str in ["no", "cancelled", "scrapped", "inactive"]:
                    cell.fill = FILL_STATUS_DANGER
                    cell.font = FONT_STATUS_DANGER
                else:
                    cell.font = FONT_DATA_REGULAR
            elif col_type == "date":
                # Truncate to YYYY-MM-DD
                cell.value = str(val)[:10]
                cell.font = FONT_DATA_REGULAR
                cell.alignment = ALIGN_CENTER
            elif col_type == "datetime":
                dt_str = str(val).replace("T", " ")[:19]
                cell.value = dt_str
                cell.font = FONT_DATA_REGULAR
                cell.alignment = ALIGN_CENTER
            elif col_type == "wrap":
                cell.value = safe_str(val)
                cell.font = FONT_DATA_REGULAR
                cell.alignment = ALIGN_WRAP
            else:
                cell.value = safe_str(val)
                cell.font = FONT_DATA_REGULAR
                cell.alignment = col_def.get("align", ALIGN_LEFT)
                
            if col_type != "status":
                cell.fill = row_fill
            cell.border = BORDER_DATA
            
        current_row += 1
        
    last_data_row = max(current_row - 1, header_row)
    last_col_letter = get_column_letter(len(columns))

    # Optional Grand Total Summary Row
    if total_keys and rows_data:
        total_row_idx = current_row
        ws.row_dimensions[total_row_idx].height = 24
        
        # Total Label in Col 1
        c_label = ws.cell(row=total_row_idx, column=1, value="TOTAL")
        c_label.font = Font(name="Segoe UI", size=11, bold=True, color="1E3A8A")
        c_label.alignment = ALIGN_LEFT
        c_label.fill = PatternFill(start_color="EFF6FF", end_color="EFF6FF", fill_type="solid")
        
        for col_idx, col_def in enumerate(columns, start=1):
            cell = ws.cell(row=total_row_idx, column=col_idx)
            cell.fill = PatternFill(start_color="EFF6FF", end_color="EFF6FF", fill_type="solid")
            cell.border = Border(
                top=Side(border_style="thin", color="1E3A8A"),
                bottom=Side(border_style="double", color="1E3A8A"),
                left=BORDER_THIN_SIDE,
                right=BORDER_THIN_SIDE
            )
            if col_def["key"] in total_keys:
                col_letter = get_column_letter(col_idx)
                cell.value = f"=SUM({col_letter}5:{col_letter}{last_data_row})"
                cell.font = Font(name="Segoe UI", size=11, bold=True, color="1E3A8A")
                cell.number_format = "#,##0"
                cell.alignment = ALIGN_RIGHT
            elif col_idx > 1 and cell.value is None:
                cell.value = ""
        current_row += 1
    
    # Freeze panes on Row 5 (headers stay sticky)
    ws.freeze_panes = "A5"
    
    # Auto Filter on table data rows
    ws.auto_filter.ref = f"A{header_row}:{last_col_letter}{last_data_row}"
    
    # Auto-adjust column widths
    for col_idx, col_def in enumerate(columns, start=1):
        col_letter = get_column_letter(col_idx)
        default_width = col_def.get("width")
        if default_width:
            ws.column_dimensions[col_letter].width = default_width
        else:
            # Calculate from header and sample data
            max_len = len(str(col_def["header"]))
            sample_rows = rows_data[:100]
            for r in sample_rows:
                v = r.get(col_def["key"])
                if v is not None:
                    max_len = max(max_len, len(str(v)[:40]))
            calc_w = min(max(max_len + 3, 11), 45)
            ws.column_dimensions[col_letter].width = calc_w

def export_all(custom_backup_path=None):
    backup_path = get_backup_path(custom_backup_path)
    print(f"Reading backup from: {backup_path}")
    with open(backup_path, "r", encoding="utf-8") as f:
        backup = json.load(f)
        
    tables = backup.get("tables", {})
    views = backup.get("views", {})
    
    lookups = build_lookup_dictionaries(backup)
    
    wb = openpyxl.Workbook()
    
    # Catalog definition for Overview Table of Contents
    sheet_catalog = [
        # Master Data
        {
            "title": "Items Catalog",
            "category": "Master Data",
            "count": len(tables.get("items", [])),
            "description": "Complete SKU master catalog: bottles, caps, pumps, boxes with units and colors"
        },
        {
            "title": "Suppliers",
            "category": "Master Data",
            "count": len(tables.get("suppliers", [])),
            "description": "Vendor directory with contact persons, phone, email, and materials supplied"
        },
        {
            "title": "Factory Stages",
            "category": "Master Data",
            "count": len(tables.get("stages", [])),
            "description": "Sequential factory workstations (Received, Buffer, Assembly, Dispatch, Scrap, etc.)"
        },
        {
            "title": "Clients",
            "category": "Master Data",
            "count": len(tables.get("clients", [])),
            "description": "Registered customer accounts, company contacts, and ordering preferences"
        },
        {
            "title": "BOM Categories",
            "category": "Master Data",
            "count": len(tables.get("bom_categories", [])),
            "description": "Standardized Bill of Materials component hierarchy groupings"
        },
        {
            "title": "Follow-Up Stages",
            "category": "Master Data",
            "count": len(tables.get("follow_up_stages", [])),
            "description": "Canonical 9-step order tracking workflow definitions (client, vendor, internal)"
        },
        {
            "title": "User Profiles",
            "category": "Master Data",
            "count": len(tables.get("user_profiles", [])),
            "description": "User credentials, authorization roles, and account status"
        },
        
        # Transactions & Operations
        {
            "title": "Inward Batches",
            "category": "Operations",
            "count": len(tables.get("inward_batches", [])),
            "description": "All received inventory batches with resolved suppliers, items, locations, and components"
        },
        {
            "title": "Stage Movements",
            "category": "Operations",
            "count": len(tables.get("stage_movements", [])),
            "description": "Factory floor workflow movements, assembly tracking, and component consumption"
        },
        {
            "title": "Dispatches",
            "category": "Operations",
            "count": len(tables.get("dispatches", [])),
            "description": "Outbound order shipments to customers with invoices, variants, and specifications"
        },
        {
            "title": "Batch Allocations",
            "category": "Operations",
            "count": len(tables.get("batch_allocations", [])),
            "description": "Inter-batch inventory transfers and cross-batch component allocations"
        },
        {
            "title": "Production Orders",
            "category": "Operations",
            "count": len(tables.get("production_orders", [])),
            "description": "Client manufacturing work orders with batch quantities, due dates, and notes"
        },
        {
            "title": "Material Allocations",
            "category": "Operations",
            "count": len(tables.get("material_allocations", [])),
            "description": "Order BOM component procurement tracking, printing details, and vendor status"
        },
        {
            "title": "Order Batch Details",
            "category": "Operations",
            "count": len(tables.get("order_batch_details", [])),
            "description": "Per-order fragrance, party name, and variant quantity breakdowns"
        },
        {
            "title": "Order Follow-Up Steps",
            "category": "Operations",
            "count": len(tables.get("order_follow_up_steps", [])),
            "description": "Per-order checklist progress, messages, and operator audit trail"
        },
        {
            "title": "Stock Receipts",
            "category": "Operations",
            "count": len(tables.get("item_stock_receipts", [])),
            "description": "Direct component stock receipt records ledger"
        },
        
        # Computed Analytics Views
        {
            "title": "Component Stock",
            "category": "Computed Inventory",
            "count": len(views.get("v_component_stock", [])),
            "description": "Real-time stock by SKU: total inwarded, used in assembly, scrapped, and net available"
        },
        {
            "title": "Order Reserved Stock",
            "category": "Computed Inventory",
            "count": len(views.get("v_order_reserved_stock", [])),
            "description": "In-house stock reserved against active planning/in-progress production orders"
        },
        {
            "title": "Stage Stock",
            "category": "Computed Inventory",
            "count": len(views.get("v_stage_stock", [])),
            "description": "Total physical unit quantities residing across each production stage"
        },
        {
            "title": "Location Stock",
            "category": "Computed Inventory",
            "count": len(views.get("v_location_stock", [])),
            "description": "Inventory distribution summary grouped by warehouse location / room"
        },
        {
            "title": "Batch Stage Stock",
            "category": "Computed Inventory",
            "count": len(views.get("v_batch_stock", [])),
            "description": "Complete matrix of individual batch quantities across factory stages"
        }
    ]
    
    # Colors for Sheet Tabs
    TAB_MASTER = "2563EB"      # Royal Blue
    TAB_OPS = "059669"         # Emerald Green
    TAB_VIEWS = "7C3AED"       # Violet

    # 1. Create Overview
    create_overview_sheet(wb, backup, sheet_catalog)
    
    # 2. Sheet: Items Catalog
    raw_items = tables.get("items", [])
    # Sort items by category, then name
    raw_items_sorted = sorted(raw_items, key=lambda x: (x.get("category") or "", x.get("name") or ""))
    ws_items = wb.create_sheet(title="Items Catalog")
    items_cols = [
        {"key": "name", "header": "Item / SKU Name", "align": ALIGN_LEFT, "width": 32},
        {"key": "category", "header": "Category", "align": ALIGN_LEFT, "width": 18},
        {"key": "unit", "header": "Unit", "align": ALIGN_CENTER, "width": 10},
        {"key": "color", "header": "Color / Finish", "align": ALIGN_LEFT, "width": 18},
        {"key": "description", "header": "Description & Specs", "type": "wrap", "width": 35},
        {"key": "id", "header": "Item ID (UUID)", "type": "uuid", "width": 38},
        {"key": "created_at", "header": "Created Timestamp", "type": "datetime", "width": 20}
    ]
    style_data_sheet(ws_items, "Master Items Catalog", f"All {len(raw_items):,} Registered SKUs across Bottles, Caps, Pumps, and Packaging", items_cols, raw_items_sorted, tab_color=TAB_MASTER)

    # 3. Sheet: Suppliers
    raw_suppliers = tables.get("suppliers", [])
    raw_suppliers_sorted = sorted(raw_suppliers, key=lambda x: x.get("name") or "")
    ws_suppliers = wb.create_sheet(title="Suppliers")
    suppliers_cols = [
        {"key": "name", "header": "Supplier / Vendor Name", "align": ALIGN_LEFT, "width": 30},
        {"key": "contact_person", "header": "Contact Person", "align": ALIGN_LEFT, "width": 22},
        {"key": "phone", "header": "Phone", "align": ALIGN_LEFT, "width": 18},
        {"key": "email", "header": "Email", "align": ALIGN_LEFT, "width": 25},
        {"key": "categories_supplied", "header": "Categories Supplied", "type": "wrap", "width": 28},
        {"key": "specific_materials", "header": "Specific Materials", "type": "wrap", "width": 30},
        {"key": "contact", "header": "General Contact Info", "align": ALIGN_LEFT, "width": 22},
        {"key": "id", "header": "Supplier ID (UUID)", "type": "uuid", "width": 38},
        {"key": "created_at", "header": "Created Timestamp", "type": "datetime", "width": 20}
    ]
    style_data_sheet(ws_suppliers, "Suppliers & Vendors Directory", f"All {len(raw_suppliers):,} registered suppliers with procurement and contact details", suppliers_cols, raw_suppliers_sorted, tab_color=TAB_MASTER)

    # 4. Sheet: Factory Stages
    raw_stages = tables.get("stages", [])
    raw_stages_sorted = sorted(raw_stages, key=lambda x: x.get("sequence_no") or 0)
    ws_stages = wb.create_sheet(title="Factory Stages")
    stages_cols = [
        {"key": "sequence_no", "header": "Seq No", "type": "int", "align": ALIGN_CENTER, "width": 10},
        {"key": "name", "header": "Stage Name", "align": ALIGN_LEFT, "width": 26},
        {"key": "id", "header": "Stage ID (UUID)", "type": "uuid", "width": 38},
        {"key": "created_at", "header": "Created Timestamp", "type": "datetime", "width": 20}
    ]
    style_data_sheet(ws_stages, "Factory Production Stages", "Sequential factory pipeline stages configured in database", stages_cols, raw_stages_sorted, tab_color=TAB_MASTER)

    # 5. Sheet: Clients
    raw_clients = tables.get("clients", [])
    raw_clients_sorted = sorted(raw_clients, key=lambda x: x.get("name") or "")
    ws_clients = wb.create_sheet(title="Clients")
    clients_cols = [
        {"key": "name", "header": "Client Name", "align": ALIGN_LEFT, "width": 26},
        {"key": "company_name", "header": "Company Name", "align": ALIGN_LEFT, "width": 26},
        {"key": "email", "header": "Email", "align": ALIGN_LEFT, "width": 25},
        {"key": "phone", "header": "Phone", "align": ALIGN_LEFT, "width": 18},
        {"key": "status", "header": "Status", "type": "status", "width": 14},
        {"key": "preferences", "header": "Preferences & Notes", "type": "wrap", "width": 35},
        {"key": "id", "header": "Client ID (UUID)", "type": "uuid", "width": 38},
        {"key": "created_at", "header": "Created Timestamp", "type": "datetime", "width": 20}
    ]
    style_data_sheet(ws_clients, "Customer Accounts Master", "Registered business clients and ordering preferences", clients_cols, raw_clients_sorted, tab_color=TAB_MASTER)

    # 6. Sheet: BOM Categories
    raw_bom = tables.get("bom_categories", [])
    raw_bom_sorted = sorted(raw_bom, key=lambda x: x.get("sort_order") or 0)
    ws_bom = wb.create_sheet(title="BOM Categories")
    bom_cols = [
        {"key": "sort_order", "header": "Sort Order", "type": "int", "align": ALIGN_CENTER, "width": 12},
        {"key": "name", "header": "Category Name", "align": ALIGN_LEFT, "width": 26},
        {"key": "id", "header": "Category ID (UUID)", "type": "uuid", "width": 38},
        {"key": "created_at", "header": "Created Timestamp", "type": "datetime", "width": 20}
    ]
    style_data_sheet(ws_bom, "Bill of Materials Categories", "Standard BOM component classifications", bom_cols, raw_bom_sorted, tab_color=TAB_MASTER)

    # 7. Sheet: User Profiles
    raw_users = tables.get("user_profiles", [])
    raw_users_sorted = sorted(raw_users, key=lambda x: x.get("display_name") or "")
    ws_users = wb.create_sheet(title="User Profiles")
    users_cols = [
        {"key": "display_name", "header": "Display Name", "align": ALIGN_LEFT, "width": 26},
        {"key": "email", "header": "Email Address", "align": ALIGN_LEFT, "width": 28},
        {"key": "role", "header": "System Role", "align": ALIGN_CENTER, "width": 18},
        {"key": "is_active", "header": "Active Status", "type": "status", "width": 14},
        {"key": "id", "header": "User ID (UUID)", "type": "uuid", "width": 38},
        {"key": "created_at", "header": "Created Timestamp", "type": "datetime", "width": 20}
    ]
    # Format boolean to Active / Inactive
    users_formatted = []
    for u in raw_users_sorted:
        u_copy = dict(u)
        u_copy["is_active"] = "Active" if u.get("is_active") else "Inactive"
        users_formatted.append(u_copy)
    style_data_sheet(ws_users, "System User Directory", "Registered user profiles and role-based permissions", users_cols, users_formatted, tab_color=TAB_MASTER)

    # 8. Sheet: Inward Batches (Denormalized & Enriched)
    raw_batches = tables.get("inward_batches", [])
    batches_enriched = []
    for b in raw_batches:
        item = lookups["items"].get(b.get("item_id"), {})
        supp = lookups["suppliers"].get(b.get("supplier_id"), {})
        cap = lookups["items"].get(b.get("cap_item_id"), {})
        atom = lookups["items"].get(b.get("atomizer_item_id"), {})
        box = lookups["items"].get(b.get("box_item_id"), {})
        order = lookups["orders"].get(b.get("order_id"), {})
        
        batches_enriched.append({
            "batch_no": b.get("batch_no"),
            "item_name": item.get("name", "Unknown Item"),
            "category": item.get("category", ""),
            "supplier_name": supp.get("name", "Unknown Supplier"),
            "qty_received": b.get("qty_received"),
            "received_on": b.get("received_on"),
            "location": b.get("location"),
            "color": b.get("color") or item.get("color", ""),
            "brand_name": b.get("brand_name"),
            "cap_item_name": cap.get("name", ""),
            "cap_qty": b.get("cap_qty"),
            "atomizer_item_name": atom.get("name", ""),
            "atomizer_qty": b.get("atomizer_qty"),
            "box_item_name": box.get("name", ""),
            "box_qty": b.get("box_qty"),
            "order_no": order.get("order_no", ""),
            "id": b.get("id"),
            "supplier_id": b.get("supplier_id"),
            "item_id": b.get("item_id"),
            "created_at": b.get("created_at")
        })
    # Sort batches by received_on desc, batch_no
    batches_enriched.sort(key=lambda x: (x.get("received_on") or "", x.get("batch_no") or ""), reverse=True)
    ws_batches = wb.create_sheet(title="Inward Batches")
    batches_cols = [
        {"key": "batch_no", "header": "Batch Number", "align": ALIGN_LEFT, "width": 18},
        {"key": "item_name", "header": "Item / SKU Name", "align": ALIGN_LEFT, "width": 30},
        {"key": "category", "header": "Category", "align": ALIGN_LEFT, "width": 16},
        {"key": "supplier_name", "header": "Supplier Name", "align": ALIGN_LEFT, "width": 26},
        {"key": "qty_received", "header": "Qty Received", "type": "int", "width": 14},
        {"key": "received_on", "header": "Received Date", "type": "date", "width": 14},
        {"key": "location", "header": "Location", "align": ALIGN_LEFT, "width": 16},
        {"key": "color", "header": "Color", "align": ALIGN_LEFT, "width": 14},
        {"key": "brand_name", "header": "Brand Name", "align": ALIGN_LEFT, "width": 16},
        {"key": "cap_item_name", "header": "Cap Component", "align": ALIGN_LEFT, "width": 24},
        {"key": "cap_qty", "header": "Cap Qty", "type": "int", "width": 12},
        {"key": "atomizer_item_name", "header": "Atomizer Component", "align": ALIGN_LEFT, "width": 24},
        {"key": "atomizer_qty", "header": "Atomizer Qty", "type": "int", "width": 14},
        {"key": "box_item_name", "header": "Box Component", "align": ALIGN_LEFT, "width": 24},
        {"key": "box_qty", "header": "Box Qty", "type": "int", "width": 12},
        {"key": "order_no", "header": "Production Order", "align": ALIGN_CENTER, "width": 16},
        {"key": "id", "header": "Batch ID (UUID)", "type": "uuid", "width": 38},
        {"key": "item_id", "header": "Item ID (UUID)", "type": "uuid", "width": 38},
        {"key": "supplier_id", "header": "Supplier ID (UUID)", "type": "uuid", "width": 38},
        {"key": "created_at", "header": "Created Timestamp", "type": "datetime", "width": 20}
    ]
    total_inward_units = sum(r.get("qty_received", 0) or 0 for r in raw_batches)
    style_data_sheet(
        ws_batches,
        "Inward Production Batches",
        f"All {len(raw_batches):,} Inward Batches • Total Received Stock: {total_inward_units:,} Units ({total_inward_units/100000:.2f} Lakh Pcs)",
        batches_cols,
        batches_enriched,
        tab_color=TAB_OPS,
        total_keys=["qty_received", "cap_qty", "atomizer_qty", "box_qty"]
    )

    # 9. Sheet: Stage Movements (Enriched)
    raw_movements = tables.get("stage_movements", [])
    movements_enriched = []
    for m in raw_movements:
        b = lookups["batches"].get(m.get("batch_id"), {})
        item = lookups["items"].get(b.get("item_id"), {})
        from_st = lookups["stages"].get(m.get("from_stage_id"), {})
        to_st = lookups["stages"].get(m.get("to_stage_id"), {})
        cap = lookups["items"].get(m.get("cap_item_id"), {})
        atom = lookups["items"].get(m.get("atomizer_item_id"), {})
        box = lookups["items"].get(m.get("box_item_id"), {})
        
        movements_enriched.append({
            "moved_on": m.get("moved_on"),
            "batch_no": b.get("batch_no", "Unknown Batch"),
            "item_name": item.get("name", "Unknown Item"),
            "from_stage": from_st.get("name", "Unknown Stage"),
            "to_stage": to_st.get("name", "Unknown Stage"),
            "qty_moved": m.get("qty_moved"),
            "location": m.get("location"),
            "done_by": m.get("done_by"),
            "remarks": m.get("remarks"),
            "variant_name": m.get("variant_name"),
            "color": m.get("color"),
            "printing_design": m.get("printing_design"),
            "cap_name": m.get("cap_name") or cap.get("name", ""),
            "cap_qty_used": m.get("cap_qty_used"),
            "atomizer_name": m.get("atomizer_name") or atom.get("name", ""),
            "atomizer_qty_used": m.get("atomizer_qty_used"),
            "box_name": m.get("box_name") or box.get("name", ""),
            "box_qty_used": m.get("box_qty_used"),
            "id": m.get("id"),
            "batch_id": m.get("batch_id"),
            "from_stage_id": m.get("from_stage_id"),
            "to_stage_id": m.get("to_stage_id"),
            "created_at": m.get("created_at")
        })
    movements_enriched.sort(key=lambda x: str(x.get("moved_on") or ""), reverse=True)
    ws_movements = wb.create_sheet(title="Stage Movements")
    movements_cols = [
        {"key": "moved_on", "header": "Movement Date", "type": "date", "width": 14},
        {"key": "batch_no", "header": "Batch Number", "align": ALIGN_LEFT, "width": 18},
        {"key": "item_name", "header": "Item / SKU Name", "align": ALIGN_LEFT, "width": 28},
        {"key": "from_stage", "header": "From Stage", "align": ALIGN_LEFT, "width": 20},
        {"key": "to_stage", "header": "To Stage", "align": ALIGN_LEFT, "width": 20},
        {"key": "qty_moved", "header": "Qty Moved", "type": "int", "width": 12},
        {"key": "location", "header": "Location", "align": ALIGN_LEFT, "width": 16},
        {"key": "done_by", "header": "Operated By", "align": ALIGN_LEFT, "width": 22},
        {"key": "remarks", "header": "Remarks", "type": "wrap", "width": 28},
        {"key": "variant_name", "header": "Variant / Specs", "align": ALIGN_LEFT, "width": 25},
        {"key": "color", "header": "Color", "align": ALIGN_LEFT, "width": 14},
        {"key": "printing_design", "header": "Printing Design", "align": ALIGN_LEFT, "width": 22},
        {"key": "cap_name", "header": "Cap Used", "align": ALIGN_LEFT, "width": 18},
        {"key": "cap_qty_used", "header": "Cap Qty", "type": "int", "width": 12},
        {"key": "atomizer_name", "header": "Atomizer Used", "align": ALIGN_LEFT, "width": 18},
        {"key": "atomizer_qty_used", "header": "Atomizer Qty", "type": "int", "width": 14},
        {"key": "box_name", "header": "Box Used", "align": ALIGN_LEFT, "width": 18},
        {"key": "box_qty_used", "header": "Box Qty", "type": "int", "width": 12},
        {"key": "id", "header": "Movement ID (UUID)", "type": "uuid", "width": 38},
        {"key": "batch_id", "header": "Batch ID (UUID)", "type": "uuid", "width": 38},
        {"key": "created_at", "header": "Created Timestamp", "type": "datetime", "width": 20}
    ]
    total_moved_units = sum(r.get("qty_moved", 0) or 0 for r in raw_movements)
    style_data_sheet(
        ws_movements,
        "Factory Stage Movements Ledger",
        f"Workstation Transitions & Component Consumption • Total Moved: {total_moved_units:,} Units",
        movements_cols,
        movements_enriched,
        tab_color=TAB_OPS,
        total_keys=["qty_moved", "cap_qty_used", "atomizer_qty_used", "box_qty_used"]
    )

    # 10. Sheet: Dispatches (Enriched)
    raw_dispatches = tables.get("dispatches", [])
    dispatches_enriched = []
    for d in raw_dispatches:
        b = lookups["batches"].get(d.get("batch_id"), {})
        item = lookups["items"].get(b.get("item_id"), {})
        box = lookups["items"].get(d.get("box_item_id"), {})
        dispatches_enriched.append({
            "dispatched_on": d.get("dispatched_on"),
            "invoice_no": d.get("invoice_no"),
            "customer_name": d.get("customer_name"),
            "batch_no": b.get("batch_no", "Unknown Batch"),
            "item_name": item.get("name", "Unknown Item"),
            "qty": d.get("qty"),
            "color": d.get("color"),
            "product_specs": d.get("product_specs"),
            "printing_design": d.get("printing_design"),
            "variant_name": d.get("variant_name"),
            "cap_name": d.get("cap_name"),
            "atomizer_name": d.get("atomizer_name"),
            "box_name": d.get("box_name") or box.get("name", ""),
            "id": d.get("id"),
            "batch_id": d.get("batch_id"),
            "created_at": d.get("created_at")
        })
    ws_dispatches = wb.create_sheet(title="Dispatches")
    dispatches_cols = [
        {"key": "dispatched_on", "header": "Dispatched Date", "type": "date", "width": 14},
        {"key": "invoice_no", "header": "Invoice Number", "align": ALIGN_LEFT, "width": 18},
        {"key": "customer_name", "header": "Customer Name", "align": ALIGN_LEFT, "width": 24},
        {"key": "batch_no", "header": "Batch Number", "align": ALIGN_LEFT, "width": 18},
        {"key": "item_name", "header": "Item / SKU Name", "align": ALIGN_LEFT, "width": 28},
        {"key": "qty", "header": "Qty Dispatched", "type": "int", "width": 14},
        {"key": "color", "header": "Color", "align": ALIGN_LEFT, "width": 14},
        {"key": "product_specs", "header": "Product Specifications", "type": "wrap", "width": 38},
        {"key": "printing_design", "header": "Printing Design", "align": ALIGN_LEFT, "width": 22},
        {"key": "variant_name", "header": "Variant", "align": ALIGN_LEFT, "width": 18},
        {"key": "cap_name", "header": "Cap Spec", "align": ALIGN_LEFT, "width": 18},
        {"key": "atomizer_name", "header": "Pump Spec", "align": ALIGN_LEFT, "width": 18},
        {"key": "box_name", "header": "Box Spec", "align": ALIGN_LEFT, "width": 18},
        {"key": "id", "header": "Dispatch ID (UUID)", "type": "uuid", "width": 38},
        {"key": "batch_id", "header": "Batch ID (UUID)", "type": "uuid", "width": 38},
        {"key": "created_at", "header": "Created Timestamp", "type": "datetime", "width": 20}
    ]
    total_dispatch_units = sum(r.get("qty", 0) or 0 for r in raw_dispatches)
    style_data_sheet(
        ws_dispatches,
        "Finished Goods Dispatches",
        f"Customer Deliveries • Total Dispatched: {total_dispatch_units:,} Units",
        dispatches_cols,
        dispatches_enriched,
        tab_color=TAB_OPS,
        total_keys=["qty"]
    )

    # 11. Sheet: Batch Allocations (Enriched)
    raw_alloc = tables.get("batch_allocations", [])
    alloc_enriched = []
    for a in raw_alloc:
        sb = lookups["batches"].get(a.get("source_batch_id"), {})
        db = lookups["batches"].get(a.get("destination_batch_id"), {})
        it = lookups["items"].get(a.get("item_id"), {})
        alloc_enriched.append({
            "allocated_on": a.get("allocated_on"),
            "source_batch_no": sb.get("batch_no", "Unknown"),
            "dest_batch_no": db.get("batch_no", "Unknown"),
            "item_name": it.get("name", ""),
            "qty": a.get("qty"),
            "allocation_type": a.get("allocation_type"),
            "remarks": a.get("remarks"),
            "allocated_by": a.get("allocated_by"),
            "id": a.get("id"),
            "source_batch_id": a.get("source_batch_id"),
            "destination_batch_id": a.get("destination_batch_id"),
            "created_at": a.get("created_at")
        })
    ws_alloc = wb.create_sheet(title="Batch Allocations")
    alloc_cols = [
        {"key": "allocated_on", "header": "Allocated Date", "type": "date", "width": 14},
        {"key": "source_batch_no", "header": "Source Batch", "align": ALIGN_LEFT, "width": 18},
        {"key": "dest_batch_no", "header": "Destination Batch", "align": ALIGN_LEFT, "width": 18},
        {"key": "item_name", "header": "Allocated Item", "align": ALIGN_LEFT, "width": 26},
        {"key": "qty", "header": "Qty Allocated", "type": "int", "width": 14},
        {"key": "allocation_type", "header": "Type", "type": "status", "width": 14},
        {"key": "remarks", "header": "Remarks / Reason", "type": "wrap", "width": 35},
        {"key": "allocated_by", "header": "Allocated By", "align": ALIGN_LEFT, "width": 20},
        {"key": "id", "header": "Allocation ID (UUID)", "type": "uuid", "width": 38},
        {"key": "created_at", "header": "Created Timestamp", "type": "datetime", "width": 20}
    ]
    style_data_sheet(
        ws_alloc,
        "Batch Stock Allocations",
        "Transfers and reservations between production batches",
        alloc_cols,
        alloc_enriched,
        tab_color=TAB_OPS,
        total_keys=["qty"]
    )

    # 12. Sheet: Production Orders (Enriched)
    raw_orders = tables.get("production_orders", [])
    orders_enriched = []
    for po in raw_orders:
        client = lookups["clients"].get(po.get("client_id"), {})
        variants_raw = po.get("variants")
        variants_str = ""
        if isinstance(variants_raw, str):
            try:
                v_list = json.loads(variants_raw)
                variants_str = ", ".join([f"{v.get('name', 'Variant')}: {v.get('qty', '')}" for v in v_list if isinstance(v, dict)])
            except Exception:
                variants_str = variants_raw
        elif isinstance(variants_raw, list):
            variants_str = ", ".join([f"{v.get('name', 'Variant')}: {v.get('qty', '')}" for v in variants_raw if isinstance(v, dict)])
            
        orders_enriched.append({
            "order_no": po.get("order_no"),
            "client_name": client.get("name") or client.get("company_name", "Unknown Client"),
            "product_name": po.get("product_name"),
            "total_qty": po.get("total_qty"),
            "order_date": po.get("order_date"),
            "due_date": po.get("due_date"),
            "status": po.get("status"),
            "variants_summary": variants_str or "Standard Batch",
            "notes": po.get("notes"),
            "completed_at": po.get("completed_at"),
            "id": po.get("id"),
            "client_id": po.get("client_id"),
            "created_at": po.get("created_at")
        })
    orders_enriched.sort(key=lambda x: str(x.get("created_at") or ""), reverse=True)
    ws_orders = wb.create_sheet(title="Production Orders")
    orders_cols = [
        {"key": "order_no", "header": "Order Number", "align": ALIGN_CENTER, "width": 16},
        {"key": "client_name", "header": "Client Name", "align": ALIGN_LEFT, "width": 26},
        {"key": "product_name", "header": "Product Name", "align": ALIGN_LEFT, "width": 26},
        {"key": "total_qty", "header": "Total Order Qty", "type": "int", "width": 16},
        {"key": "status", "header": "Status", "type": "status", "width": 14},
        {"key": "order_date", "header": "Order Date", "type": "date", "width": 14},
        {"key": "due_date", "header": "Due Date", "type": "date", "width": 14},
        {"key": "variants_summary", "header": "Variants Breakdown", "type": "wrap", "width": 30},
        {"key": "notes", "header": "Order Notes", "type": "wrap", "width": 30},
        {"key": "completed_at", "header": "Completed Timestamp", "type": "datetime", "width": 20},
        {"key": "id", "header": "Order ID (UUID)", "type": "uuid", "width": 38},
        {"key": "created_at", "header": "Created Timestamp", "type": "datetime", "width": 20}
    ]
    style_data_sheet(
        ws_orders,
        "Client Production Orders",
        "Active and historical manufacturing orders with due dates and quantities",
        orders_cols,
        orders_enriched,
        tab_color=TAB_OPS,
        total_keys=["total_qty"]
    )

    # 13. Sheet: Material Allocations (Enriched)
    raw_mat = tables.get("material_allocations", [])
    mat_enriched = []
    for ma in raw_mat:
        po = lookups["orders"].get(ma.get("order_id"), {})
        cl = lookups["clients"].get(po.get("client_id"), {})
        vd = lookups["suppliers"].get(ma.get("vendor_id"), {})
        st = lookups["items"].get(ma.get("stock_item_id"), {})
        ib = lookups["batches"].get(ma.get("inward_batch_id"), {})
        
        pd_raw = ma.get("printing_details")
        if isinstance(pd_raw, list) and pd_raw:
            pd_str = ", ".join([
                f"{p.get('type', 'Print')}: {p.get('qty', 0)}"
                for p in pd_raw if isinstance(p, dict)
            ])
        else:
            pd_str = safe_str(pd_raw) if pd_raw not in (None, [], "") else ""

        mat_enriched.append({
            "order_no": po.get("order_no", "Unknown Order"),
            "client_name": cl.get("name") or cl.get("company_name", ""),
            "component_name": ma.get("component_name"),
            "source": ma.get("source"),
            "vendor_name": vd.get("name", ""),
            "stock_item_name": st.get("name", ""),
            "qty": ma.get("qty"),
            "qty_received": ma.get("qty_received"),
            "status": ma.get("status"),
            "timeline": ma.get("timeline"),
            "location": ma.get("location"),
            "printing_details": pd_str,
            "remarks": ma.get("remarks"),
            "inward_batch_no": ib.get("batch_no", ""),
            "sort_order": ma.get("sort_order"),
            "received_at": ma.get("received_at"),
            "updated_at": ma.get("updated_at"),
            "id": ma.get("id"),
            "order_id": ma.get("order_id"),
            "created_at": ma.get("created_at")
        })
    mat_enriched.sort(key=lambda x: (x.get("order_no") or "", x.get("sort_order") or 0))
    ws_mat = wb.create_sheet(title="Material Allocations")
    mat_cols = [
        {"key": "order_no", "header": "Order Number", "align": ALIGN_CENTER, "width": 16},
        {"key": "client_name", "header": "Client", "align": ALIGN_LEFT, "width": 22},
        {"key": "component_name", "header": "Component Name", "align": ALIGN_LEFT, "width": 22},
        {"key": "source", "header": "Source", "align": ALIGN_CENTER, "width": 12},
        {"key": "vendor_name", "header": "Assigned Vendor", "align": ALIGN_LEFT, "width": 24},
        {"key": "stock_item_name", "header": "Stock Catalog Item", "align": ALIGN_LEFT, "width": 26},
        {"key": "qty", "header": "Required Qty", "type": "int", "width": 14},
        {"key": "qty_received", "header": "Received Qty", "type": "int", "width": 14},
        {"key": "status", "header": "Status", "type": "status", "width": 14},
        {"key": "timeline", "header": "Target Timeline", "type": "date", "width": 14},
        {"key": "location", "header": "Location", "align": ALIGN_LEFT, "width": 16},
        {"key": "printing_details", "header": "Printing Details", "type": "wrap", "width": 28},
        {"key": "inward_batch_no", "header": "Inward Batch Linked", "align": ALIGN_LEFT, "width": 20},
        {"key": "remarks", "header": "Remarks", "type": "wrap", "width": 28},
        {"key": "received_at", "header": "Received Timestamp", "type": "datetime", "width": 20},
        {"key": "updated_at", "header": "Updated Timestamp", "type": "datetime", "width": 20},
        {"key": "id", "header": "Allocation ID (UUID)", "type": "uuid", "width": 38},
        {"key": "created_at", "header": "Created Timestamp", "type": "datetime", "width": 20}
    ]
    style_data_sheet(
        ws_mat,
        "Order Material & Component Tracking",
        "BOM line-item allocations, procurement status, and vendor fulfillment",
        mat_cols,
        mat_enriched,
        tab_color=TAB_OPS,
        total_keys=["qty", "qty_received"]
    )

    # 13b. Sheet: Order Batch Details
    raw_obd = tables.get("order_batch_details", [])
    obd_enriched = []
    for bd in raw_obd:
        po = lookups["orders"].get(bd.get("order_id"), {})
        v_raw = bd.get("variants")
        v_str = safe_str(v_raw)
        if isinstance(v_raw, list):
            v_str = ", ".join([f"{v.get('name', 'Variant')}: {v.get('qty', 0)}" for v in v_raw if isinstance(v, dict)])
        obd_enriched.append({
            "order_no": po.get("order_no", "Unknown Order"),
            "sort_order": bd.get("sort_order"),
            "fragrance_name": bd.get("fragrance_name"),
            "party_name": bd.get("party_name"),
            "variants_summary": v_str,
            "total_qty": bd.get("total_qty"),
            "updated_by": bd.get("updated_by"),
            "updated_at": bd.get("updated_at"),
            "id": bd.get("id"),
            "order_id": bd.get("order_id"),
            "created_at": bd.get("created_at")
        })
    obd_enriched.sort(key=lambda x: (x.get("order_no") or "", x.get("sort_order") or 0))
    ws_obd = wb.create_sheet(title="Order Batch Details")
    obd_cols = [
        {"key": "order_no", "header": "Order Number", "align": ALIGN_CENTER, "width": 16},
        {"key": "sort_order", "header": "Seq", "type": "int", "align": ALIGN_CENTER, "width": 10},
        {"key": "fragrance_name", "header": "Fragrance Name", "align": ALIGN_LEFT, "width": 24},
        {"key": "party_name", "header": "Party Name", "align": ALIGN_LEFT, "width": 22},
        {"key": "variants_summary", "header": "Variants Breakdown", "type": "wrap", "width": 32},
        {"key": "total_qty", "header": "Total Qty", "type": "int", "width": 14},
        {"key": "updated_by", "header": "Updated By", "align": ALIGN_LEFT, "width": 20},
        {"key": "updated_at", "header": "Updated Timestamp", "type": "datetime", "width": 20},
        {"key": "id", "header": "Detail ID (UUID)", "type": "uuid", "width": 38},
        {"key": "created_at", "header": "Created Timestamp", "type": "datetime", "width": 20}
    ]
    style_data_sheet(
        ws_obd,
        "Order Batch Details",
        "Per-order fragrance, party, and variant quantity specifications",
        obd_cols,
        obd_enriched,
        tab_color=TAB_OPS,
        total_keys=["total_qty"]
    )

    # 13c. Sheet: Follow-Up Stages (Master Config)
    raw_fstages = tables.get("follow_up_stages", [])
    fstages_sorted = sorted(raw_fstages, key=lambda x: x.get("sort_order") or 0)
    fstages_formatted = []
    for fs_row in fstages_sorted:
        row_copy = dict(fs_row)
        row_copy["is_active"] = "Active" if fs_row.get("is_active") else "Inactive"
        fstages_formatted.append(row_copy)
    ws_fstages = wb.create_sheet(title="Follow-Up Stages")
    fstages_cols = [
        {"key": "sort_order", "header": "Sort Order", "type": "int", "align": ALIGN_CENTER, "width": 12},
        {"key": "step_key", "header": "Step Key", "align": ALIGN_LEFT, "width": 28},
        {"key": "label", "header": "Display Label", "align": ALIGN_LEFT, "width": 30},
        {"key": "group_name", "header": "Group Name", "align": ALIGN_LEFT, "width": 20},
        {"key": "party_type", "header": "Party Type", "align": ALIGN_CENTER, "width": 14},
        {"key": "is_active", "header": "Active Status", "type": "status", "width": 14},
        {"key": "id", "header": "Stage ID (UUID)", "type": "uuid", "width": 38},
        {"key": "created_at", "header": "Created Timestamp", "type": "datetime", "width": 20}
    ]
    style_data_sheet(
        ws_fstages,
        "Order Follow-Up Master Stages",
        "Configured order checklist stages and party responsibilities",
        fstages_cols,
        fstages_formatted,
        tab_color=TAB_MASTER
    )

    # 13d. Sheet: Order Follow-Up Steps
    raw_fsteps = tables.get("order_follow_up_steps", [])
    fsteps_enriched = []
    for step in raw_fsteps:
        po = lookups["orders"].get(step.get("order_id"), {})
        fsteps_enriched.append({
            "order_no": po.get("order_no", "Unknown Order"),
            "sort_order": step.get("sort_order"),
            "step_key": step.get("step_key"),
            "label": step.get("label"),
            "group_name": step.get("group_name"),
            "party_type": step.get("party_type"),
            "status": step.get("status"),
            "custom_message": step.get("custom_message"),
            "updated_by": step.get("updated_by"),
            "updated_at": step.get("updated_at"),
            "id": step.get("id"),
            "order_id": step.get("order_id"),
            "created_at": step.get("created_at")
        })
    fsteps_enriched.sort(key=lambda x: (x.get("order_no") or "", x.get("sort_order") or 0))
    ws_fsteps = wb.create_sheet(title="Order Follow-Up Steps")
    fsteps_cols = [
        {"key": "order_no", "header": "Order Number", "align": ALIGN_CENTER, "width": 16},
        {"key": "sort_order", "header": "Seq", "type": "int", "align": ALIGN_CENTER, "width": 10},
        {"key": "label", "header": "Checklist Step", "align": ALIGN_LEFT, "width": 28},
        {"key": "group_name", "header": "Group", "align": ALIGN_LEFT, "width": 18},
        {"key": "party_type", "header": "Party", "align": ALIGN_CENTER, "width": 12},
        {"key": "status", "header": "Status", "type": "status", "width": 14},
        {"key": "custom_message", "header": "Custom Message / Notes", "type": "wrap", "width": 34},
        {"key": "updated_by", "header": "Updated By", "align": ALIGN_LEFT, "width": 20},
        {"key": "updated_at", "header": "Updated Timestamp", "type": "datetime", "width": 20},
        {"key": "step_key", "header": "Step Key", "align": ALIGN_LEFT, "width": 26},
        {"key": "id", "header": "Step ID (UUID)", "type": "uuid", "width": 38},
        {"key": "created_at", "header": "Created Timestamp", "type": "datetime", "width": 20}
    ]
    style_data_sheet(
        ws_fsteps,
        "Order Follow-Up Checklist Steps",
        "Per-order follow-up statuses, notes, and audit timestamps",
        fsteps_cols,
        fsteps_enriched,
        tab_color=TAB_OPS
    )

    # 14. Sheet: Stock Receipts
    raw_rcpt = tables.get("item_stock_receipts", [])
    ws_rcpt = wb.create_sheet(title="Stock Receipts")
    rcpt_cols = [
        {"key": "received_on", "header": "Received Date", "type": "date", "width": 14},
        {"key": "invoice_no", "header": "Invoice Number", "align": ALIGN_LEFT, "width": 18},
        {"key": "qty", "header": "Qty Received", "type": "int", "width": 14},
        {"key": "location", "header": "Location", "align": ALIGN_LEFT, "width": 16},
        {"key": "remarks", "header": "Remarks", "type": "wrap", "width": 28},
        {"key": "id", "header": "Receipt ID (UUID)", "type": "uuid", "width": 38},
        {"key": "item_id", "header": "Item ID (UUID)", "type": "uuid", "width": 38},
        {"key": "supplier_id", "header": "Supplier ID (UUID)", "type": "uuid", "width": 38},
        {"key": "created_at", "header": "Created Timestamp", "type": "datetime", "width": 20}
    ]
    style_data_sheet(
        ws_rcpt,
        "Direct Stock Receipts",
        "Direct item stock receipt ledger records",
        rcpt_cols,
        raw_rcpt,
        tab_color=TAB_OPS,
        total_keys=["qty"]
    )

    # 15. Sheet: Component Stock View (Computed BOM Stock)
    raw_cstock = views.get("v_component_stock", [])
    cstock_sorted = sorted(raw_cstock, key=lambda x: (-(x.get("available_stock") or 0), x.get("item_name") or ""))
    ws_cstock = wb.create_sheet(title="Component Stock")
    cstock_cols = [
        {"key": "item_name", "header": "Item / SKU Name", "align": ALIGN_LEFT, "width": 30},
        {"key": "category", "header": "Category", "align": ALIGN_LEFT, "width": 18},
        {"key": "unit", "header": "Unit", "align": ALIGN_CENTER, "width": 10},
        {"key": "available_stock", "header": "Available Net Stock", "type": "int", "width": 18},
        {"key": "total_inwarded", "header": "Total Inwarded", "type": "int", "width": 16},
        {"key": "inward_batch_count", "header": "Inward Batches", "type": "int", "width": 14},
        {"key": "total_used", "header": "Total Assembly Used", "type": "int", "width": 18},
        {"key": "used_in_batch_count", "header": "Used In Batches", "type": "int", "width": 14},
        {"key": "total_scrapped", "header": "Total Scrapped", "type": "int", "width": 14},
        {"key": "total_dispatched", "header": "Total Dispatched", "type": "int", "width": 16},
        {"key": "item_id", "header": "Item ID (UUID)", "type": "uuid", "width": 38}
    ]
    total_cstock_units = sum(r.get("available_stock", 0) or 0 for r in raw_cstock)
    style_data_sheet(
        ws_cstock,
        "Real-Time Component Stock Ledger",
        f"Calculated SKU Stock Balance • Total Net Available: {total_cstock_units:,} Units ({total_cstock_units/100000:.2f} Lakh Pcs)",
        cstock_cols,
        cstock_sorted,
        tab_color=TAB_VIEWS,
        total_keys=["available_stock", "total_inwarded", "total_used", "total_scrapped", "total_dispatched"]
    )

    # 15b. Sheet: Order Reserved Stock View
    raw_ors = views.get("v_order_reserved_stock", [])
    ors_enriched = []
    for row in raw_ors:
        it = lookups["items"].get(row.get("item_id"), {})
        ors_enriched.append({
            "item_name": it.get("name", "Unknown SKU"),
            "category": it.get("category", ""),
            "order_reserved_qty": row.get("order_reserved_qty"),
            "reserved_order_count": row.get("reserved_order_count"),
            "item_id": row.get("item_id")
        })
    ors_enriched.sort(key=lambda x: -(x.get("order_reserved_qty") or 0))
    ws_ors = wb.create_sheet(title="Order Reserved Stock")
    ors_cols = [
        {"key": "item_name", "header": "Item / SKU Name", "align": ALIGN_LEFT, "width": 30},
        {"key": "category", "header": "Category", "align": ALIGN_LEFT, "width": 18},
        {"key": "order_reserved_qty", "header": "Order Reserved Qty", "type": "int", "width": 18},
        {"key": "reserved_order_count", "header": "Reserved Orders", "type": "int", "width": 16},
        {"key": "item_id", "header": "Item ID (UUID)", "type": "uuid", "width": 38}
    ]
    style_data_sheet(
        ws_ors,
        "Order Reserved Stock View",
        "In-house stock reserved against active planning and in-progress production orders",
        ors_cols,
        ors_enriched,
        tab_color=TAB_VIEWS,
        total_keys=["order_reserved_qty", "reserved_order_count"]
    )

    # 16. Sheet: Stage Stock View
    raw_sstock = views.get("v_stage_stock", [])
    sstock_sorted = sorted(raw_sstock, key=lambda x: x.get("sequence_no") or 0)
    ws_sstock = wb.create_sheet(title="Stage Stock")
    sstock_cols = [
        {"key": "sequence_no", "header": "Sequence No", "type": "int", "align": ALIGN_CENTER, "width": 14},
        {"key": "stage_name", "header": "Production Stage", "align": ALIGN_LEFT, "width": 26},
        {"key": "qty", "header": "Current Units in Stage", "type": "int", "width": 22},
        {"key": "stage_id", "header": "Stage ID (UUID)", "type": "uuid", "width": 38}
    ]
    total_sstock_units = sum(r.get("qty", 0) or 0 for r in raw_sstock)
    style_data_sheet(
        ws_sstock,
        "Current Stock by Factory Stage",
        f"Factory Workstation Stock Distribution • Total Units: {total_sstock_units:,} Units ({total_sstock_units/100000:.2f} Lakh Pcs)",
        sstock_cols,
        sstock_sorted,
        tab_color=TAB_VIEWS,
        total_keys=["qty"]
    )

    # 17. Sheet: Location Stock View
    raw_lstock = views.get("v_location_stock", [])
    lstock_sorted = sorted(raw_lstock, key=lambda x: -(x.get("qty") or 0))
    ws_lstock = wb.create_sheet(title="Location Stock")
    lstock_cols = [
        {"key": "location", "header": "Warehouse Room / Bay", "align": ALIGN_LEFT, "width": 28},
        {"key": "qty", "header": "Total Physical Quantity", "type": "int", "width": 22}
    ]
    total_lstock_units = sum(r.get("qty", 0) or 0 for r in raw_lstock)
    style_data_sheet(
        ws_lstock,
        "Warehouse Location Distribution",
        f"Physical Inventory by Room/Bay • Total Units: {total_lstock_units:,} Units ({total_lstock_units/100000:.2f} Lakh Pcs)",
        lstock_cols,
        lstock_sorted,
        tab_color=TAB_VIEWS,
        total_keys=["qty"]
    )

    # 18. Sheet: Batch Stage Stock View (Enriched with Batch No & Item Name)
    raw_bstock = views.get("v_batch_stock", [])
    bstock_enriched = []
    for bs in raw_bstock:
        bt = lookups["batches"].get(bs.get("batch_id"), {})
        it = lookups["items"].get(bt.get("item_id"), {})
        qty_val = bs.get("qty") or 0
        bstock_enriched.append({
            "batch_no": bt.get("batch_no", "Unknown Batch"),
            "item_name": it.get("name", "Unknown SKU"),
            "category": it.get("category", ""),
            "stage_name": bs.get("stage_name"),
            "sequence_no": bs.get("sequence_no"),
            "qty": qty_val,
            "status": "Active Stock" if qty_val > 0 else "Zero Balance",
            "batch_id": bs.get("batch_id"),
            "stage_id": bs.get("stage_id")
        })
    # Sort: active stock first, then batch_no, sequence_no
    bstock_enriched.sort(key=lambda x: (0 if x["qty"] > 0 else 1, x["batch_no"], x["sequence_no"]))
    ws_bstock = wb.create_sheet(title="Batch Stage Stock")
    bstock_cols = [
        {"key": "batch_no", "header": "Batch Number", "align": ALIGN_LEFT, "width": 18},
        {"key": "item_name", "header": "Item / SKU Name", "align": ALIGN_LEFT, "width": 28},
        {"key": "category", "header": "Category", "align": ALIGN_LEFT, "width": 16},
        {"key": "stage_name", "header": "Factory Stage", "align": ALIGN_LEFT, "width": 22},
        {"key": "sequence_no", "header": "Stage Seq", "type": "int", "align": ALIGN_CENTER, "width": 12},
        {"key": "qty", "header": "Batch Stock Qty", "type": "int", "width": 16},
        {"key": "status", "header": "Stock Status", "type": "status", "width": 14},
        {"key": "batch_id", "header": "Batch ID (UUID)", "type": "uuid", "width": 38},
        {"key": "stage_id", "header": "Stage ID (UUID)", "type": "uuid", "width": 38}
    ]
    style_data_sheet(
        ws_bstock,
        "Batch Inventory Across Factory Stages",
        f"Complete matrix of all {len(raw_batches):,} batches tracked through factory stages • Active Stock: {total_sstock_units:,} Units ({total_sstock_units/100000:.2f} Lakh Pcs)",
        bstock_cols,
        bstock_enriched,
        tab_color=TAB_VIEWS,
        total_keys=["qty"]
    )

    # Destination Paths
    timestamp_str = backup.get("metadata", {}).get("timestamp", "unknown")
    date_tag = timestamp_str[:10]
    
    is_pre_reset = "2026-11-21" in date_tag or "2026-09-25" in date_tag
    
    output_paths = []
    if is_pre_reset:
        version_name = f"Stock_Track_Backup_{date_tag}_{total_inward_units/100000:.2f}_Lakh_Stock.xlsx"
        output_paths.append(os.path.join(PROJECT_ROOT, "backups", version_name))
        if ARTIFACT_DIR:
            output_paths.append(os.path.join(ARTIFACT_DIR, version_name))
    else:
        version_name = f"Stock_Track_Enterprise_Backup_{date_tag}_LATEST.xlsx"
        output_paths.append(os.path.join(PROJECT_ROOT, "backups", version_name))
        if ARTIFACT_DIR:
            output_paths.append(os.path.join(ARTIFACT_DIR, version_name))

    print(f"\nSaving Excel workbooks for {version_name}...")
    unique_paths = list(dict.fromkeys(output_paths))
    for p in unique_paths:
        try:
            os.makedirs(os.path.dirname(p), exist_ok=True)
            wb.save(p)
            print(f"✓ Saved ({os.path.getsize(p):,} bytes): {p}")
        except Exception as e:
            print(f"✗ Error saving {p}: {e}")

if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--all":
        sep25_file = os.path.join(PROJECT_ROOT, "backups", "backup_2026-09-25T10-19-12-961Z.json")
        nov21_file = os.path.join(PROJECT_ROOT, "backups", "backup_2026-11-21T13-26-10-552Z.json")
        if os.path.exists(sep25_file):
            print("\n=== EXPORTING 25-SEP-2026 (2.31 LAKH STOCK) ===")
            export_all(sep25_file)
        if os.path.exists(nov21_file):
            print("\n=== EXPORTING 21-NOV-2026 (2.40 LAKH STOCK) ===")
            export_all(nov21_file)
    else:
        target = sys.argv[1] if len(sys.argv) > 1 else None
        export_all(target)
