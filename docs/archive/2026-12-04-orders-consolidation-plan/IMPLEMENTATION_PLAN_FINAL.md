# IMPLEMENTATION_PLAN_FINAL.md — Unified Orders Workspace Consolidation

**Project:** `ffstock` — Fragrance & Fashion Integrated Factory Ledger & Vendor Production Portal  
**Initiative:** Unified Orders Workspace Consolidation (Merging `Orders`, `Follow Up`, and `Vendor Pending` into One Contextual Orders Hub with Direct Inventory Inwarding)  
**Source Plan Audited:** `IMPLEMENTATION_PLAN_REVISED.md` (2026-12-04)  
**Prior Plan Preserved:** [docs/archive/2026-12-01-follow-up-plan/IMPLEMENTATION_PLAN_FINAL.md](docs/archive/2026-12-01-follow-up-plan/IMPLEMENTATION_PLAN_FINAL.md)  
**Verified Baseline:** `npm run check` exits `0` (`tsc`: `0` errors, `eslint`: `0` errors / `6` pre-existing `react-refresh` warnings, `vitest`: `13` files / `155` tests passing, `vite build`: clean).

---

## 1. Independent Technical Audit Summary

Inspection of the actual codebase (`src/`, `supabase/`, `package.json`, `scripts/`) verified all 10 findings (`AUD-C01`–`AUD-C10`) in `IMPLEMENTATION_PLAN_REVISED.md` and identified the following additional refinements required for a complete, production-ready implementation:

### Verified Strengths of Source Plan
- **Chunked Fetching (`40`-order batches):** Mirrors `src/lib/queries/follow-up.ts` to prevent PostgREST 1,000-row truncation on `material_allocations` and `order_follow_up_steps`.
- **Direct Inventory Inwarding:** Reuses `receive_material_allocation_rpc` / `revert_material_allocation_rpc` (`20261118000000`), preserving `inward_batches`, `item_stock_receipts`, `v_component_stock`, and `OrderHistoryView` contracts.
- **Cache Invalidation Fix (`AUD-C03`):** Adds missing `'item_stock_receipts'` and `'location_stock'` invalidations to all 4 receive/revert/batch functions in `src/lib/queries/vendor-portal.ts`.
- **Active-Order Filter Fix (`AUD-C06`):** Uses `!inner` parent order join `.in('order.status', ['planning', 'in_progress'])` in `fetchVendorPendingList()`.
- **Print & Modal Layering:** Avoids `fixed inset-0` print clipping by using static `hidden print:block` with `data-print-sheet` and `[data-print-sheet] table { break-inside: auto; }`, and adds `zIndexClass` to `Modal` / `AddItemModal` (`z-[70]`).

### Audit Corrections, Missing Requirements & Architectural Decisions Applied
1. **Resolved Open Decisions (`OQ-01`–`OQ-04`):**
   - **OQ-01 (Bottles Section Granularity):** Unified **"Bottles & Bottle Finish"** section containing `Bottles`, `Coating`, `Printing` BOM rows + Steps 6–11 together (because bottle design/colour approvals span all three lines).
   - **OQ-02 (Receive Behavior):** 1-click instant `Receive & Inward` when `stock_item_id` is already linked (or service milestone), paired with an adjacent **Custom Qty / Bay** button opening `ReceiveAllocationModal`, and automatic modal launch (with exact-name SKU pre-match + inline `+ Create New SKU`) when `stock_item_id` is missing.
   - **OQ-03 (Legacy File Cleanup):** Delete obsolete `src/views/FollowUpView.tsx`, `src/views/VendorPendingView.tsx`, `src/views/follow-up/FollowUpOrderCard.tsx`, and `src/views/follow-up/QuickCreateOrderModal.tsx` once all callers and tests are migrated.
   - **OQ-04 (Security Hardening for RPCs & `production_orders`):** Tighten `production_orders` `authenticated` `INSERT`/`UPDATE`/`DELETE` RLS policies to `public.is_follow_up_editor()` and harden `20261118000000` `SECURITY DEFINER` RPCs (`create_production_order_with_allocations`, `repeat_production_order`, `receive_material_allocation_rpc`, `revert_material_allocation_rpc`, `batch_receive_material_allocations_rpc`, `batch_revert_material_allocations_rpc`) by revoking `anon` `EXECUTE`, granting `EXECUTE` to `authenticated`, and enforcing caller RBAC (`is_follow_up_editor()` for order/receive RPCs; `get_my_user_role() IN ('admin', 'stock_manager')` for revert RPCs) on direct client calls (matching `init_order_follow_up` in `20261130000000`).
2. **Draft-Isolated `BomAllocationRow` Component (Upgrade over `defaultValue` + DOM lookup):**
   - Replace `OrdersView.tsx`'s `defaultValue` inputs and `document.getElementById('alloc-spec-...')` lookup (`orderBomUtils.ts`) with a dedicated `src/views/orders/BomAllocationRow.tsx` using `isFocused` + `lastSynced` draft state (mirroring `FollowUpStepRow.tsx`). Live draft values (`qty`, `description`, `timeline`, `location`) are passed directly on `Receive & Inward`, `Custom Qty / Bay`, and `+ Create New SKU`, eliminating unblurred data loss and enabling clean Realtime updates when idle.
3. **Dashboard Active Orders Accuracy (`src/views/dashboard/useDashboardData.ts`):**
   - `activeOrdersCount` previously checked `o.status !== 'completed'`, which counted `'cancelled'` orders. Update to `o.status === 'planning' || o.status === 'in_progress'`.
4. **Completed Order Dossier Deep-Linking (`src/components/GlobalSearchModal.tsx`):**
   - Completed orders still navigate to `'order-history'` on primary click, with a compact `"Dossier"` button routing `{ orderId }` to `'orders'` (loaded via `pinnedOrderId` in read-only audit mode) so users can inspect all 15 follow-ups + BOM on completed orders.
5. **Preserve Shared Utilities & Co-Located Tests In Place:**
   - Keep `src/views/follow-up/FollowUpStepRow.tsx`, `src/views/follow-up/followUpUtils.ts`, and `src/views/vendor-pending/vendorPendingGrouping.ts` (and their existing Vitest suites) in place rather than churning file paths unnecessarily, while adding `src/views/orders/orderContextualSections.ts` and new tests.
6. **Supplier / Item Deletion Safety (`BEFORE UPDATE` Trigger Guard):**
   - In `20261204000000_orders_consolidation_realtime_and_fixes.sql`, the `BEFORE UPDATE` archived-order guard on `material_allocations` explicitly permits FK `ON DELETE SET NULL` transitions (when `vendor_id`/`stock_item_id`/`inward_batch_id`/`receipt_id` transitions to `NULL` while the referenced parent row no longer exists and all non-FK columns remain unchanged), preventing `SuppliersView` / `ItemsView` deletions from failing on historical orders.
7. **Sync `supabase/setup.sql`:**
   - Ensure `supabase/setup.sql` includes the `20261118000000` schema additions (if missing) or clearly documents/syncs Part 30 (`20261204000000`) so fresh database bootstraps stay consistent.

---

## 2. Revised Implementation Sequence

1. **UOH-01 — Database Migration & `supabase/setup.sql` Sync:**
   - Create `supabase/migrations/20261204000000_orders_consolidation_realtime_and_fixes.sql`:
     - Add `material_allocations` to `supabase_realtime` publication (idempotent).
     - Revoke `INSERT, UPDATE, DELETE` on `material_allocations` from `anon`; retain `SELECT`; grant CRUD to `authenticated`.
     - Replace permissive `material_allocations` and `production_orders` write policies with `is_follow_up_editor()` + active-order checks (`planning`, `in_progress`) for `material_allocations`.
     - Add `BEFORE UPDATE` archived-order guard trigger on `material_allocations` with FK `ON DELETE SET NULL` exemption.
     - Harden `20261118000000` / `20260920000000` RPC grants & caller RBAC (`receive`, `revert`, `batch_receive`, `batch_revert`, `create_production_order_with_allocations`, `repeat_production_order`).
     - Add `idx_material_allocations_source_status`.
   - Sync Part 30 into `supabase/setup.sql`.
2. **UOH-02 — Types, Query Layer & Cache Fixes:**
   - Update `src/lib/types/database.ts` (`InwardBatchSummary`, `MaterialAllocation.inward_batch`, `MaterialAllocationWithVendorRelations.inward_batch`, `UnifiedProductionOrder`).
   - Update `src/lib/queries/vendor-portal.ts` (`invalidateCache('item_stock_receipts')`, `'location_stock'`, `qty_received` return types, `!inner` active-order filter in `fetchVendorPendingList`, `inward_batch` embed).
   - Create `src/lib/queries/orders-unified.ts` (`fetchUnifiedOrders`) and export from `src/lib/queries/index.ts`.
   - Export `isServiceComponent` in `src/views/orders/orderBomUtils.ts` and test in `orderBomSku.test.ts`.
   - Add `src/lib/__tests__/orders-unified.test.ts` and update `src/lib/__tests__/vendor-portal.test.ts`.
3. **UOH-03 — Contextual Component Sections & Pure Domain Logic:**
   - Create `src/views/orders/orderContextualSections.ts` (Order Gate + 6 Contextual Component Sections, unified search/filter helpers, active-only combined KPIs, formula-safe CSV export).
   - Create `src/views/orders/__tests__/orderContextualSections.test.ts`.
4. **UOH-04 — Unified State, Concurrency & Direct Inwarding Hook:**
   - Create `src/views/orders/useUnifiedOrdersData.ts` (`loadSeqRef`, `inFlightMutationsRef`, `pendingSilentReloadRef`, `attemptedInitOrderIdsRef`, `stepFieldSeqRef`, `allocFieldSeqRef`, debounced 3-table Realtime + cache invalidation, `recentlyReceived` sync, 1-click inward + `reverse_allocation`-gated `UNDO` toast).
5. **UOH-05 — Modals & Non-Clipping Print Templates:**
   - Add `zIndexClass` prop to `src/components/ui/Modal.tsx` and `src/views/items/AddItemModal.tsx`.
   - Update `src/index.css` with `[data-print-sheet] table { break-inside: auto; }`.
   - Create `src/views/orders/ReceiveAllocationModal.tsx`, `src/views/orders/BulkVendorReceiveModal.tsx`, and `src/views/orders/OrderPrintSheet.tsx`.
6. **UOH-06 — Contextual Order UI, Supplier Queue, Recently Inwarded & `OrdersView`:**
   - Create `src/views/orders/BomAllocationRow.tsx`, `src/views/orders/UnifiedOrderCard.tsx`, `src/views/orders/PendingBySupplierPanel.tsx`, `src/views/orders/RecentlyInwardedPanel.tsx`.
   - Refactor `src/views/OrdersView.tsx` to orchestrate all 3 modes (`orders`, `supplier-pending`, `recent-inward`), unified filters, Batch Order Builder, and Print Sheet.
7. **UOH-07 — Navigation Consolidation, Cross-View Integration & Cleanup:**
   - Update `src/lib/types.ts`, `src/lib/auth.tsx`, `src/components/AppShell.tsx`, `src/App.tsx`, `src/views/AccessDeniedView.tsx`, `src/views/DashboardView.tsx`, `src/views/dashboard/useDashboardData.ts`, `src/components/GlobalSearchModal.tsx`, and `src/lib/__tests__/auth.test.ts`.
   - Delete `FollowUpView.tsx`, `VendorPendingView.tsx`, `FollowUpOrderCard.tsx`, `QuickCreateOrderModal.tsx`.
8. **UOH-08 — Comprehensive Testing, Docs & Production Readiness:**
   - Run `npm run check` (`typecheck`, `lint`, `test`, `build`), verify zero residual references (`rg "follow-up|vendor-pending" src/`), verify `scripts/` untouched, and update `IMPLEMENTATION_PROGRESS.md`, `README.md`, `ARCHITECTURE.md`, `DEPLOYMENT.md`, `TESTING.md`, and `CHANGELOG.md`.

---

## 3. Acceptance & Release Criteria

- `npm run check` exits `0` with `0` TypeScript errors, `0` ESLint errors, 100% Vitest tests passing (`0` skipped), and a clean Vite production build.
- Top-level navigation shows **7 tabs** (`Dashboard`, `Orders`, `Clients`, `Items & Stock`, `Suppliers`, `Outward`, `History`) with zero dead references to `'follow-up'` or `'vendor-pending'`.
- Inside `Orders`, every order renders `Order Confirmation` + 6 Contextual Component Sections combining BOM allocations and follow-up steps cleanly, with direct inventory inwarding (`inward_batches` / `item_stock_receipts`) and complete cache invalidation.
- Live Supabase SQL deployment (`20261118000000`, `20261130000000`, `20261204000000`) and Vercel deployment remain documented in `DEPLOYMENT.md` if external credentials are not present in this local workspace.
