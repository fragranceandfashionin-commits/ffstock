# Changelog

## Unreleased — Contextual Section Re-Sequencing & Section 6 Batch Details

### Added

- **Database Migration (`supabase/migrations/20261208000000_update_order_sections_and_batch_details.sql` & `supabase/setup.sql` Parts 29 & 33):**
  - Preserved non-empty `custom_message` notes from deprecated steps into `production_orders.notes` prior to removal.
  - Removed 6 deprecated follow-up stages (`bottle_colour_order_status`, `bottle_printing_status`, `cap_status`, `card_design_status`, `card_order_status`, `sticker_order_status`) and added `sticker_dimension_to_party` and `sticker_design_received` (9 canonical steps total, aligned `group_name` and `sort_order 1..9`, backfilled on non-cancelled orders).
  - Added normalized `public.order_batch_details` table with `guard_order_batch_details()` trigger (cascade-safe `DELETE`, `auth.users` `ON DELETE SET NULL` exemption, trimmed `fragrance_name`/`party_name`, strict JSONB `variants` validation & `bigint`-safe server `total_qty` calculation), `is_follow_up_editor()` active-order RLS, `supabase_realtime` publication, and `repeat_production_order` cloning.
- **Interleaved Section Engine & Section 6 Batch Details (`orderContextualSections.ts`, `BomAllocationList.tsx`, `BatchDetailsPanel.tsx`, `UnifiedOrderCard.tsx`, `OrderPrintSheet.tsx`, `OrderHistoryView.tsx`):**
  - Implemented `orderedSlots` stream in `groupOrderIntoContextualSections()` enforcing Section 1 (`Bottles` → `Bottle Colour Approval` → `Coating` → `Bottle Design Status` → `Bottle Printing (+Positive)` → `Printing`), Section 2 (`Box Keyline Received` → `Send Box Keyline to Party` → `Box Design Received` → `Box`), BOM-only Sections 3 & 5, Section 4 (`Sticker Dimension to Party` → `Sticker Design Received` → `Sticker`), and Section 6 (`Raw Material` → `Batch Details` → custom BOM rows `sort_order > 10`).
  - Extracted shared `BomAllocationList.tsx` (`useMediaQuery` single-layout mount, cumulative 0-based `displayIndexStart`).
  - Built `BatchDetailsPanel.tsx` supporting `+ Add Fragrance` drafts, defaulted/editable `Party Name`, multi-variant `{ variant, qty }` rows with `+ Add Variant` and `PRESET_SIZES` chips, `<datalist>` fragrance suggestions, field-level `onBlur`/`Enter` commit & `Escape` revert, Realtime sync (`useUnifiedOrdersData.ts`), CSV export (`BATCH_DETAIL` rows with formula neutralization), search, `OrderPrintSheet` (`combined`, `job_card`, `follow_up`), and `OrderHistoryView` read-only display.
- **Backup & Tests (`scripts/backup.js`, `src/views/orders/__tests__/BatchDetailsPanel.test.tsx`, `OrderPrintSheet.test.tsx`):**
  - Added `order_batch_details` (`optional: true`) to `scripts/backup.js` (`16` tables) and updated `backup-script.test.ts`, `followUpUtils.test.ts`, `orderContextualSections.test.ts`, `orders-unified.test.ts`, `follow-up.test.ts`, `vendor-portal.test.ts`, `utils.test.ts`, `OrdersView.test.tsx`, and `OrderHistoryView.test.tsx`.

---

## Prior Release — Orders Hardening, RLS Lockdown & Automated UI/E2E Suite

### Added

- **Database Migration (`supabase/migrations/20261206000000_orders_rbac_stock_and_rls_hardening.sql` & `supabase/setup.sql` Part 32):**
  - Revoked `anon` read/write privileges across all 15 operational tables and 5 analytical views (`OD-04`), enforcing authenticated role-scoped RLS.
  - Added `v_order_reserved_stock` view, `can_allocate_bom_stock()`, `can_revert_bom_allocation()`, `can_insert_item_sku()`, and `trg_sync_order_in_progress_on_movement` on `stage_movements`.
  - Upgraded `receive_material_allocation_rpc` with `FOR UPDATE SKIP LOCKED` unassigned bottle batch linking, quantity-mismatch awareness, multi-row guard, expanded finishing regex (`coloring|frosting|lacquer|etching`), and `stock_manager` stock allocation (`OD-01`); aligned revert RPCs (`admin`, `stock_manager`, `vendor_manager`).
  - Hardened `create_production_order_with_allocations`, `repeat_production_order` (preserved `notes` & `NULLIF`), and `seed_factory_workstation_account` (removed hardcoded default password & revoked `anon`/`authenticated`).
- **RBAC, Inventory Fidelity & Stock UX (`auth.tsx`, `types/auth.ts`, `ReceiveAllocationModal.tsx`, `OrdersView.tsx`, `OrderHistoryView.tsx`, `ClientsView.tsx`):**
  - Granted `stock_manager` `orders` view access + `allocate_stock_bom` + `revert_bom_allocation`; kept `reverse_allocation` restricted to `admin` + `stock_manager`.
  - Fixed Backspace quantity input snap-back in `ReceiveAllocationModal`, added unassigned bottle batch picker (`inwardBatchId`), added `OD-02` `"Stock Verified (Consumed on Floor Move)"` copy & reserved qty display, added `OD-03` finishing confirmation modal, wired `Overdue Vendor` KPI urgency filter, `Complete Order` pending follow-up warning, `Edit Order` BOM qty sync toggle, and `OrderHistoryView` `Reopen Order Instead` delete guard & metadata fidelity.
  - Migrated `ClientsView` modal to accessible `Modal` (`loading={saving}`) and switched `UnifiedOrderCard` / `OrderHistoryView` responsive breakpoints to single-mount `useMediaQuery`.
- **Security, DevOps, Assets & Automated Testing (`ci.yml`, `vercel.json`, `scripts/backup.js`, `vitest.config.ts`, `playwright.config.ts`):**
  - Updated `scripts/backup.js` to prefer `SUPABASE_SERVICE_ROLE_KEY`, cover `follow_up_stages` / `order_follow_up_steps`, and export schema helpers; added GitHub Actions CI (`.github/workflows/ci.yml`), strict CSP & security headers (`vercel.json`), and compressed `public/logo.png` (`717 KB` → `18.7 KB`).
  - Added React Testing Library UI component tests (`ReceiveAllocationModal.test.tsx`, `OrdersView.test.tsx`, `OrderHistoryView.test.tsx`), `backup-script.test.ts` (20 Vitest files / 193 tests total), and Playwright Chromium E2E tests (`e2e/orders.spec.ts`).

---

## Prior Release — Orders & Procurement Hub Production-Readiness Fixes

### Added

- **Database Migration (`supabase/migrations/20261205000000_fix_orders_rpcs_and_lifecycle.sql` & `supabase/setup.sql` Parts 30–31):**
  - Synchronized `supabase/setup.sql` completely with `20261118000000` + `20261204000000` + `20261205000000` (dropping legacy `prevent_ledger_mutation_item_stock_receipts` before installing `allow_unconsumed_receipt_delete_trigger`).
  - Fixed `stock_manager` revert RBAC deadlock in `revert_material_allocation_rpc`, prevented phantom bottle stock synthesis on `source = 'stock'` (`STOCK_BATCH_REQUIRED`), cleared `vendor_id = NULL` on `'stock'` receives, and upgraded `batch_receive_material_allocations_rpc` (dropping the 2-arg overload) with atomic `p_sku_mappings`.
  - Added `reopen_production_order_rpc(p_order_id uuid)` restoring `'in_progress'` vs `'planning'` accurately.
- **Orders Lifecycle, Filters & Responsive Mobile Cards (`OrdersView.tsx`, `UnifiedOrderCard.tsx`, `BomAllocationRow.tsx`, `PendingBySupplierPanel.tsx`, `RecentlyInwardedPanel.tsx`):**
  - Added **Edit Order** modal, **Cancel Order** confirmation, **Reopen** / **Repeat** shortcuts on archived orders, **Revert Allocation** confirmation modal, and `prevent_received_allocation_delete` guard messaging in the Delete Order modal.
  - Added stacked mobile card layouts (`lg:hidden`/`md:hidden`) alongside desktop tables (`hidden lg:block`/`hidden md:block`), active KPI card highlights, `order.notes` display, overdue badges, and `"Unassigned Supplier"` filtering.
  - Added `orderBomUtils.test.ts` and expanded `vendor-portal.test.ts`, `orderContextualSections.test.ts`, and `followUpUtils.test.ts` (16 test files, 173 tests passing).

### Changed

- **State & Concurrency (`useUnifiedOrdersData.ts`, `vendor-portal.ts`, `orders-unified.ts`):**
  - Fixed double-load mutation races, isolated `recentSourceFilter` reloads, added `itemsRef`/`suppliersRef` lookups for inline-created SKUs, made `flushAllocationDrafts` abort on save errors and dedupe blur+click commits, and hardened Toast `UNDO` handlers.
- **Accessibility & Cross-View Integration (`Modal.tsx`, `App.tsx`, `OrderHistoryView.tsx`):**
  - Added `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, `loading` guard, and LIFO stacked Escape dismissal to `Modal` / `ConfirmModal`.
  - Replaced `onMouseLeave` Print dropdown in `UnifiedOrderCard` with accessible click-outside/Escape `role="menu"`.
  - Passed `initialOrderId` & `navKey` to `OrderHistoryView` and added `afterprint` + `printTimerRef` cleanup + `print:hidden` sibling print layout.

---

## Prior Release — Unified Orders Workspace Consolidation

### Added

- **Database Migration (`supabase/migrations/20261204000000_orders_consolidation_realtime_and_fixes.sql` & `supabase/setup.sql` Part 30):**
  - Added `material_allocations` to `supabase_realtime` publication and created composite index `idx_material_allocations_source_status`.
  - Revoked `anon` writes on `material_allocations` (retaining `SELECT`) and enforced `is_follow_up_editor()` + active-order RLS on `material_allocations` and editor RLS on `production_orders`.
  - Added `guard_material_allocations_update()` `BEFORE UPDATE` trigger blocking mutations on archived (`completed`/`cancelled`) orders (while exempting referential `ON DELETE SET NULL` cascades) and enforcing RPC caller RBAC.
  - Restricted `EXECUTE` on production order and allocation RPCs from `anon` to `authenticated` + `is_follow_up_editor()`.
- **Unified Orders Query, State & UI (`src/lib/queries/orders-unified.ts`, `src/views/orders/`):**
  - Chunked `fetchUnifiedOrders` (`40`-order slices) loading `production_orders`, `material_allocations` (with `inward_batch`), and `order_follow_up_steps`.
  - `orderContextualSections.ts`: Maps Order Confirmation Gate + 6 Contextual Component Sections (`Bottles & Bottle Finish`, `Box & Keyline`, `Cap & Atomizer`, `Sticker & Labels`, `Cards, Inner/Outer & Cellophane`, `Raw Material & Custom Components`), active-only KPIs, unified filters, and formula-safe CSV export.
  - `useUnifiedOrdersData.ts`: Concurrency-safe state, 3-table debounced Realtime sync with lookup cache invalidation, `recentlyReceived` sync, and direct inventory inwarding with `reverse_allocation`-gated `UNDO` toast.
  - `BomAllocationRow.tsx`, `UnifiedOrderCard.tsx`, `PendingBySupplierPanel.tsx`, `RecentlyInwardedPanel.tsx`, `ReceiveAllocationModal.tsx`, `BulkVendorReceiveModal.tsx`, and non-clipping `OrderPrintSheet.tsx`.
- **Tests & Documentation:**
  - Added `src/lib/__tests__/orders-unified.test.ts` and `src/views/orders/__tests__/orderContextualSections.test.ts`; extended `orderBomSku.test.ts` and `vendor-portal.test.ts`; updated `auth.test.ts` for the 7-view model.
  - Added `ARCHITECTURE.md`; updated `IMPLEMENTATION_PLAN_FINAL.md`, `IMPLEMENTATION_PROGRESS.md`, `DEPLOYMENT.md`, `TESTING.md`, and `README.md`.

### Changed

- **7-Tab Navigation Consolidation (`AppShell.tsx`, `App.tsx`, `types.ts`, `auth.tsx`, `AccessDeniedView.tsx`, `DashboardView.tsx`, `GlobalSearchModal.tsx`):**
  - Consolidated `Orders`, `Follow Up`, and `Vendor Pending` into the single `Orders` hub (`Orders & Follow-Ups` | `Pending by Supplier` | `Recently Inwarded`), shrinking primary navigation from 9 tabs to 7.
- **Cache Invalidation & Pending Queue Fixes (`src/lib/queries/vendor-portal.ts`, `src/views/dashboard/useDashboardData.ts`):**
  - Invalidated `'item_stock_receipts'` and `'location_stock'` on all receive/revert/batch operations and declared `qty_received` return types.
  - Filtered `fetchVendorPendingList()` to active orders (`planning`, `in_progress`) via `production_orders!inner`.
  - Updated `Modal.tsx` / `AddItemModal.tsx` with `zIndexClass` for nested modal layering and `src/index.css` with `[data-print-sheet] table { break-inside: auto; }`.
  - Fixed finishing/processing stages (`Printing`, `Coating`, `Stamping`, `Metallizing`, `Embossing`) in `receive_material_allocation_rpc` and Orders UI so they reuse the order's already-inwarded bottles without creating duplicate `inward_batches` or `item_stock_receipts`.

### Removed

- Deleted obsolete top-level duplicate views (`src/views/FollowUpView.tsx`, `src/views/VendorPendingView.tsx`, `src/views/follow-up/FollowUpOrderCard.tsx`, `src/views/follow-up/QuickCreateOrderModal.tsx`).

---

## Prior Release — Order Follow Up Module & Quality Baseline (`2d6c71d`)

- Added `20261130000000_add_order_follow_ups.sql` (`follow_up_stages`, `order_follow_up_steps`, `user_profiles` hardening, `init_order_follow_up`), `FollowUpStepRow.tsx`, `followUpUtils.ts`, and `follow-up.ts`.
