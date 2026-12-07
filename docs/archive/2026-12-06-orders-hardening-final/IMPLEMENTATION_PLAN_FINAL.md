# Authoritative Implementation Plan (Audited & Decision-Locked) — `ffstock` Orders, RBAC, Inventory Sync & Production Hardening

> **Plan Status:** **EXECUTED & VERIFIED** — All 4 stakeholder policy decisions (`OD-01`–`OD-04`), test tooling (`T-11a`), and phases `T-01`–`T-11b` implemented locally and verified (`npm run check`: `tsc` 0 errors, `eslint` 0 errors / 6 pre-existing `react-refresh` warnings, `vitest` 20 files / 193 tests passing, `vite build` clean; `node --check scripts/backup.js` clean; `npx playwright test` 3/3 Chromium responsive checks passing). Live SQL deployment of `20261206000000_orders_rbac_stock_and_rls_hardening.sql` awaits Supabase admin credentials.  
> **Audited Source Plan Preserved:** [docs/orders-hardening-plan/IMPLEMENTATION_PLAN_AUDITED.md](./docs/orders-hardening-plan/IMPLEMENTATION_PLAN_AUDITED.md)  
> **Original Stage-1 Plan Preserved:** [docs/orders-hardening-plan/IMPLEMENTATION_PLAN_ORIGINAL.md](./docs/orders-hardening-plan/IMPLEMENTATION_PLAN_ORIGINAL.md)  
> **Prior Consolidation Record Preserved:** [docs/archive/2026-12-04-orders-hardening-prior/IMPLEMENTATION_PLAN_FINAL.md](./docs/archive/2026-12-04-orders-hardening-prior/IMPLEMENTATION_PLAN_FINAL.md)

---

## 1. Confirmed Stakeholder Policy Decisions (`OD-01`–`OD-04` & `T-11a`)

| Decision ID | Policy Question                                                                  | Confirmed Resolution                                                                                                                                                                                                                                                                       |
| ----------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **OD-01**   | Reversal & Orders RBAC (`stock_manager` vs `vendor_manager`)                     | Grant `stock_manager` access to `Orders` view (Read + Stock BOM allocation + Revert); allow `vendor_manager` inline `items` `INSERT` (create SKUs from Orders); allow `vendor_manager` to revert unmoved/unconsumed received BOM allocations alongside `admin` and `stock_manager`.        |
| **OD-02**   | In-house (`source = 'stock'`) non-bottle components                              | Keep `v_component_stock.available_stock` ledger-pure (deducted on floor `stage_movements`); relabel UI status to `"Stock Verified (Consumed on Floor Move)"` and expose informational `order_reserved_qty` in component stock / UI without prematurely subtracting from `available_stock`. |
| **OD-03**   | Finishing jobs (`Coating`, `Printing`, `Coloring`, etc.) while `Bottles` pending | Show an interactive confirmation warning before marking a finishing service done when `Bottles` on that order are still `pending`.                                                                                                                                                         |
| **OD-04**   | Anonymous (`anon`) `SELECT` access on operational tables                         | Revoke `anon` `SELECT` on all operational tables and require authenticated sessions; update `scripts/backup.js` to prefer `SUPABASE_SERVICE_ROLE_KEY` (with authenticated/anon fallback if explicitly provided).                                                                           |
| **T-11a**   | Test tooling dependencies                                                        | Approved installing `@testing-library/react`, `@testing-library/jest-dom`, `jsdom`, and `@playwright/test` as `devDependencies` for RTL component tests and Playwright E2E smoke tests.                                                                                                    |

---

## 2. Identified Weaknesses & Audit Findings (`F-01`–`F-12`)

Verified directly against current repository files:

1. **F-01 — RBAC / Auth Desynchronization (`CRITICAL`):**
   - `src/lib/auth.tsx:77-110` omits `'orders'` from `stock_manager` view access (`canAccessView`), preventing `stock_manager` from accessing `Orders` to allocate `stock` BOM rows or trigger `reverse_allocation`.
   - `vendor_manager` lacks `manage_items` (`items` `INSERT` for inline `AddItemModal` in `OrdersView.tsx:1772`) and `reverse_allocation`, while `20261205000000:387` and `20261204000000:213` block `vendor_manager` from reverting unmoved/unconsumed BOM allocations.
2. **F-02 — Missing Floor-Movement Order Lifecycle Trigger (`CRITICAL`):**
   - Moving a bottle batch from `Raw Stock` (`sequence_no = 1`) into a production stage (`sequence_no <> 8`) in `OutwardView.tsx` does not transition a linked `'planning'` order to `'in_progress'`. A non-`SECURITY DEFINER` trigger would fail with `42501` under `production_orders_editor_update` RLS (`20261204000000:115`) when triggered by line operators or `stock_manager`.
3. **F-03 — Incomplete Backup Script & Hardcoded Seed Password (`CRITICAL`):**
   - `scripts/backup.js:43-57` omits `follow_up_stages` and `order_follow_up_steps` from `TABLES`.
   - `scripts/backup.js:68-239` `TABLE_DDL` omits `qty`, `qty_received`, `inward_batch_id`, `receipt_id`, `location` (`material_allocations`), `brand_name`, `order_id`, `allocation_id` (`inward_batches`), `order_id`, `allocation_id` (`item_stock_receipts`), `variant_name` (`stage_movements`, `dispatches`), and `follow_up_stages` / `order_follow_up_steps` tables.
   - `scripts/backup.js:33` only reads `VITE_SUPABASE_ANON_KEY`, which will fail once `anon` `SELECT` is revoked (`OD-04`).
   - `supabase/setup.sql:2281-2290` and `20260923000000:199-208` hardcode `'Factory2026!'` in seed helper calls.
4. **F-04 — Bottle Batch Selection Race & Missing Picker (`HIGH`):**
   - `receive_material_allocation_rpc` (`20261205000000:194-211`) checks `inward_batches.order_id` without a `FOR UPDATE` row lock, creating a TOCTOU race when two orders claim the same unassigned warehouse bottle batch simultaneously.
   - `ReceiveAllocationModal.tsx` has no batch picker for `source = 'stock'` Bottles, `useUnifiedOrdersData.ts` does not pass `inwardBatchId` to `markAllocationReceived`, and `ReceiveAllocationModal.tsx:224` eagerly snaps empty Backspace edits back to `1`.
5. **F-05 — Incomplete `fetchCompletedOrders` Query & `OrderHistoryView` (`HIGH`):**
   - `src/lib/queries/vendor-portal.ts:448-456` omits `order_follow_up_steps`, `inward_batch` joins, and pagination `.limit()`.
   - `src/views/OrderHistoryView.tsx` lacks the `receivedProtectionCount` Delete guard, `qty_received`, batch pills, SKU/vendor names, follow-up summary, `order.notes`, and `md:hidden` mobile cards.
   - `src/views/ClientsView.tsx:467` still uses a raw modal wrapper instead of `<Modal>`.
6. **F-06 — Non-Bottle `stock` Inventory Semantics (`HIGH`):**
   - `v_component_stock` (`20260926000000:276-467`) deducts Caps/Atomizers/Boxes on floor `stage_movements` (Filling/Packaging), while Stickers/Raw Materials/Inner Outers/Cellophane have no movement deduction columns. Per `OD-02`, keep `available_stock` ledger-pure and show `"Stock Verified (Consumed on Floor Move)"` + informational `order_reserved_qty` (`v_order_reserved_stock` / UI summary).
7. **F-07 — `OrdersView` Filter Reset & Lifecycle UX (`HIGH`):**
   - `OrdersView.tsx:410` resets only `statusFilter` after batch order creation instead of calling `clearAllFilters()`.
   - `Complete Order` (`OrdersView.tsx:1805-1823`) does not warn on blocked (`'no'`) or unconfirmed follow-up steps.
   - `Edit Order` (`OrdersView.tsx:1605-1752`) has no optional `"Sync pending BOM quantities"` toggle.
   - `useUnifiedOrdersData.ts` keeps `initialOrderId` pinned across focus/repeat/create actions and invalidates static `stages` / unnecessary queries on silent Realtime ticks.
   - Numeric inputs in `OrdersView.tsx`, `BomAllocationRow.tsx`, and `ReceiveAllocationModal.tsx` omit `step="1"`.
8. **F-08 — `PendingBySupplierPanel` Prop & Reassign UX (`MEDIUM`):**
   - `OrdersView.tsx:809` (`Overdue Vendor` KPI) opens `supplier-pending` without pre-filtering `urgencyFilter` to `'overdue'`.
   - `vendorPendingGrouping.ts:72` sorts vendors strictly by total pending count rather than overdue vendors first.
   - `PendingBySupplierPanel.tsx:1001` reassign `<Modal>` lacks `loading={reassigning}` and an `"Unassign Supplier"` option.
   - `RecentlyInwardedPanel.tsx` & `BulkVendorReceiveModal.tsx` need clearer semantic distinction between Physical Inward, Stock Verified, and Finishing Job.
9. **F-09 — Missing Component & E2E Test Tooling (`MEDIUM`):**
   - `package.json` and `vitest.config.ts` only support `node` tests; `jsdom`, `@testing-library/react`, `@testing-library/jest-dom`, and `@playwright/test` are missing.
10. **F-10 — Double-Mounted Responsive BOM Rows (`MEDIUM`):**
    - `UnifiedOrderCard.tsx:853-938` mounts both `<div className="lg:hidden">` and `<div className="hidden lg:block">`, doubling `BomAllocationRow` instances in the DOM. Switching to `useMediaQuery('(min-width: 1024px)')` requires flushing dirty drafts on unmount and deduping `handleOpenSku`.
11. **F-11 — Stale Legacy Docs, Heavy Logo & Missing CI/Headers (`MEDIUM`):**
    - `docs/01`–`docs/10` reference deleted `FollowUpView.tsx` & `VendorPendingView.tsx`.
    - `public/logo.png` is `717,820` bytes (`1254x1254` RGB).
    - `.github/workflows/ci.yml` does not exist and `vercel.json` lacks security headers (CSP, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`).
12. **F-12 — RPC Input & Multi-Row Guard Gaps (`LOW`–`HIGH`):**
    - `create_production_order_with_allocations` allows `p_total_qty = 0`.
    - `receive_material_allocation_rpc` (`20261205000000:300-313`) overwrites `cap_item_id`/`atomizer_item_id`/`box_item_id` when multiple rows exist (`WHERE ... AND cap_item_id IS NULL` missing).
    - `repeat_production_order` (`20261204000000:304-314`) discards original `v_source.notes` and does not use `NULLIF(v_alloc.qty, 0)`.

---

## 3. Target RBAC Matrix (Aligned UI + PostgreSQL)

| Role                     | View `orders`             | View `order-history` | Edit Orders / Follow-Ups | Receive BOM (`vendor`) | Allocate `stock` BOM | Inline Create SKU (`items` `INSERT`)      | Revert BOM (`Revert` / `Undo`) |
| ------------------------ | ------------------------- | -------------------- | ------------------------ | ---------------------- | -------------------- | ----------------------------------------- | ------------------------------ |
| `admin`                  | Yes                       | Yes                  | Yes                      | Yes                    | Yes                  | Yes                                       | Yes                            |
| `vendor_manager`         | Yes                       | Yes                  | Yes                      | Yes                    | Yes                  | Yes (`INSERT` items)                      | Yes (unmoved/unconsumed)       |
| `stock_manager`          | Yes (Read + Stock/Revert) | Yes                  | No                       | No                     | Yes                  | Yes                                       | Yes                            |
| `dispatch_manager`       | Yes (Read-Only)           | Yes (Read-Only)      | No                       | No                     | No                   | No                                        | No                             |
| `viewer`                 | Yes (Read-Only)           | Yes (Read-Only)      | No                       | No                     | No                   | No                                        | No                             |
| `inward_manager`         | No                        | No                   | No                       | No                     | No                   | Yes (`items` `INSERT` on Items/Suppliers) | No                             |
| Line Operators (4 roles) | No                        | No                   | No                       | No                     | No                   | No                                        | No                             |

---

## 4. Revised Implementation Sequence (`T-01`–`T-11b`)

### Phase 1 (`T-01`) — Backup & Recovery Repair

- **Modify `scripts/backup.js`:**
  - Prefer `SUPABASE_SERVICE_ROLE_KEY` (falling back to `VITE_SUPABASE_ANON_KEY` with clear warning if service key is absent).
  - Add `follow_up_stages` and `order_follow_up_steps` to `TABLES`.
  - Synchronize `TABLE_DDL` (all 15 tables + `v_component_stock`, `v_stage_stock`, `v_batch_stock`, `v_location_stock`) with the live 2026-12 schema so SQL dumps restore cleanly.

### Phase 2 (`T-02` & `T-03`) — Database Security, Concurrency & Lifecycle Hardening

- **New Migration `supabase/migrations/20261206000000_orders_rbac_stock_and_rls_hardening.sql`:**
  1. **Revoke `anon` `SELECT` & Harden Operational RLS (`OD-04`):** Revoke `SELECT` (and any leftover write grants) from `anon` on operational tables and views (`inward_batches`, `stage_movements`, `dispatches`, `batch_allocations`, `item_stock_receipts`, `items`, `suppliers`, `clients`, `production_orders`, `material_allocations`, `bom_categories`, `follow_up_stages`, `order_follow_up_steps`, `user_profiles`, `stages`, and views); replace open `shared_*` policies on `clients`, `suppliers`, `items`, `inward_batches`, `stage_movements`, `dispatches`, `batch_allocations`, `item_stock_receipts`, `bom_categories` with role-enforced `authenticated` RLS policies (`items` `INSERT` allows `admin`, `stock_manager`, `inward_manager`, `vendor_manager`; `items` `UPDATE`/`DELETE` restricted to `admin`/`stock_manager`; `clients` write restricted to `admin`/`vendor_manager`; `suppliers` write restricted to `admin`/`vendor_manager`/`inward_manager`; ledger tables restricted to appropriate operational roles; `viewer` strictly read-only).
  2. **Lock `inward_batches ... FOR UPDATE` & Qty Mismatch Check:** In `receive_material_allocation_rpc`, lock the selected/auto-picked `inward_batches` row `FOR UPDATE`, verify `order_id IS NULL OR order_id = v_order.id`, check qty mismatch (emit `stock_warning` when batch `qty_received <> v_effective_qty`), and allow `stock_manager` to receive `source = 'stock'` allocations (`OD-01`).
  3. **Multi-Row Cap/Atomizer/Box Guard:** Update `inward_batches` component links only `WHERE order_id = v_order.id AND cap_item_id IS NULL` (and same for `atomizer_item_id`, `box_item_id`).
  4. **Revert RBAC Alignment (`OD-01`):** Update `guard_material_allocations_update()`, `revert_material_allocation_rpc`, and `batch_revert_material_allocations_rpc` to allow `admin`, `stock_manager`, and `vendor_manager` (still enforcing unmoved/unconsumed ledger guards).
  5. **`SECURITY DEFINER` Stage-Movement Order Lifecycle Trigger:** Add `AFTER INSERT ON public.stage_movements` trigger `sync_order_in_progress_on_movement()` (`SECURITY DEFINER SET search_path = public`) transitioning linked `'planning'` orders to `'in_progress'` when moving from `Raw Stock` (`sequence_no = 1`) to a non-Scrap stage (`sequence_no <> 8`), and handle reversals cleanly.
  6. **Fix `repeat_production_order` & `create_production_order_with_allocations`:** Enforce `p_total_qty >= 1` and non-empty trimmed `p_product_name`; preserve `v_source.notes` in `repeat_production_order` with `'Cloned from ' || v_source.order_no` prefix and use `COALESCE(NULLIF(v_alloc.qty, 0), NULLIF(v_source.total_qty, 0), 1)`.
  7. **Informational Order Reservation View (`OD-02`):** Add/expose `v_order_reserved_stock` (or query helper) summarizing `source = 'stock'` non-bottle allocations on active orders without altering `v_component_stock.available_stock`.
  8. **Remove Hardcoded Seed Password:** Update `seed_factory_workstation_account` / `supabase/setup.sql` to avoid hardcoded literal `'Factory2026!'` password provisioning in SQL (require caller-supplied password / environment variable or disabled default).
- **Sync `supabase/setup.sql`** with `20261206000000`.

### Phase 3 (`T-04` & `T-09a`) — Frontend RBAC & Query Layer

- **Modify `src/lib/auth.tsx` & `src/lib/__tests__/auth.test.ts`:**
  - Grant `stock_manager` `'orders'` view access.
  - Align `canPerformAction` (`reverse_allocation`: `['admin', 'stock_manager', 'vendor_manager']`; add or align `'allocate_stock_bom'` / `'create_inline_sku'` permissions cleanly so UI matches PostgreSQL RLS).
  - Update `auth.test.ts` covering all 10 roles.
- **Modify `src/lib/queries/vendor-portal.ts`, `src/lib/queries/orders-unified.ts`, & `src/lib/__tests__/vendor-portal.test.ts`:**
  - Add `fetchUnassignedBottleBatches(itemId)` for `ReceiveAllocationModal` batch picker.
  - Upgrade `fetchCompletedOrders(limit = 100)` to include `inward_batch:inward_batches!inward_batch_id(id, batch_no, location)` and chunked `order_follow_up_steps` (returning `UnifiedProductionOrder[]`).
  - Support optional `syncPendingBomQty?: boolean` in `updateProductionOrder` (or dedicated helper) to sync pending BOM rows when requested.

### Phase 4 (`T-05`, `T-06`, `T-07`) — Orders UX, Modals & Card Responsiveness

- **Modify `src/views/orders/ReceiveAllocationModal.tsx`:**
  - Replace eager `parseInt || 1` with string `qtyInput` + blur/submit validation (`step="1"`).
  - Add unassigned `inward_batches` picker (`inwardBatchId`) when receiving `source = 'stock'` Bottles.
  - Show `"Stock Verified (Consumed on Floor Move)"` copy for `source = 'stock'` non-bottle items (`OD-02`).
- **Modify `src/views/orders/useUnifiedOrdersData.ts`:**
  - Pass `inwardBatchId` in `executeReceiveAllocation` / `handleInitiateReceive`.
  - Unpin `initialOrderId` via local `pinnedOrderId` state cleared/updated on explicit focus, repeat, or create.
  - Avoid invalidating static `stages` / redundant caches on silent Realtime ticks; expose `stock_manager` stock-BOM allocation & revert capabilities cleanly.
- **Modify `src/views/OrdersView.tsx`:**
  - Wire `Overdue Vendor` KPI to open `PendingBySupplierPanel` pre-filtered to `'overdue'` (`initialUrgencyFilter` + `urgencyFilterNonce`).
  - Reset conflicting filters on KPI clicks and call `clearAllFilters()` on successful batch order creation.
  - Warn in `Complete Order` modal when blocked (`'no'`) or unconfirmed follow-up steps remain.
  - Add `"Sync pending BOM quantities"` checkbox in `Edit Order` modal.
  - Add `step="1"` to numeric inputs.
  - Respect `stock_manager` read + stock-BOM allocation + revert boundary (disable vendor/follow-up/order-header edits for `stock_manager`).
- **Modify `src/views/orders/UnifiedOrderCard.tsx`, `BomAllocationRow.tsx`, `orderBomUtils.ts`:**
  - Switch `UnifiedOrderCard` to single-layout rendering via `useMediaQuery('(min-width: 1024px)')` + unmount dirty draft flush ref in `BomAllocationRow`.
  - Dedupe `handleOpenSku` via draft flush; add `step="1"` on qty input; show `"Qty != Order"` mismatch badge when `alloc.qty` differs from `order.total_qty` (or `qty_received !== alloc.qty`).
  - Show confirmation warning before marking finishing service (`isServiceComponent`) done while `Bottles` on that order are still `pending` (`OD-03`).
  - Expand `isServiceComponent` keywords to include `coloring`, `frosting`, `lacquer`, `etching`.
  - Show `"Stock Verified (Consumed on Floor Move)"` badge for `stock` non-bottle received rows (`OD-02`).

### Phase 5 (`T-08a`, `T-08b`, `T-09b`) — Supplier, Recent, History & Clients UI

- **Modify `src/views/vendor-pending/vendorPendingGrouping.ts` & `src/views/vendor-pending/__tests__/vendorPendingGrouping.test.ts`:**
  - Sort vendor groups with overdue items first (higher overdue count first), then by total pending count.
- **Modify `src/views/orders/PendingBySupplierPanel.tsx`:**
  - Accept `initialUrgencyFilter` + `urgencyFilterNonce` props.
  - Add `loading={reassigning}` and an `"Unassign Supplier"` option in Reassign Vendor `<Modal>`.
- **Modify `src/views/orders/RecentlyInwardedPanel.tsx` & `BulkVendorReceiveModal.tsx`:**
  - Distinguish Physical Inward (`Batch BAT-...` / `Receipt Logged`) vs `Stock Verified (Floor Move)` vs `Finishing Job (No Inward)` with dynamic button/count copy.
- **Modify `src/views/OrderHistoryView.tsx`:**
  - Port `receivedProtectionCount` Delete guard, `qty_received`, batch pills (linking to `Items & Stock`), SKU & supplier names, follow-up readiness summary, `order.notes`, and `md:hidden` mobile cards.
- **Modify `src/views/ClientsView.tsx`:**
  - Replace raw modal wrapper with accessible `<Modal>`.

### Phase 6 (`T-10`) — DevOps, Security Headers, Asset Optimization & Docs

- **Create `.github/workflows/ci.yml`** running `npm ci` + `npm run check`.
- **Update `vercel.json`** with security headers (`Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`).
- **Optimize `public/logo.png`** from `717 KB` to `< 30 KB` (256x256 quantized PNG) while keeping sharp visual fidelity.
- **Add archival deprecation header** to `docs/01-product-discovery.md` through `docs/10-risks-and-open-decisions.md` pointing to `ARCHITECTURE.md` and `IMPLEMENTATION_PLAN_FINAL.md`.
- **Update operational docs** (`README.md`, `ARCHITECTURE.md`, `DEPLOYMENT.md`, `ENVIRONMENT_VARIABLES.md`, `TESTING.md`, `CHANGELOG.md`) after implementation.

### Phase 7 (`T-11a` & `T-11b`) — Component & E2E Testing & Release Gate

- **Install devDependencies:** `@testing-library/react`, `@testing-library/jest-dom`, `jsdom`, `@playwright/test` (`T-11a`).
- **Configure `vitest.config.ts`** (supporting both existing `node` tests and `jsdom` RTL component tests via `environmentMatchGlobs` or per-file `@vitest-environment jsdom` + `setupFiles`, excluding `e2e/**`).
- **Implement RTL Component Tests:** `ReceiveAllocationModal.test.tsx`, `OrdersView.test.tsx`, `OrderHistoryView.test.tsx` (testing qty input Backspace, bottle batch picker, KPI filters, Complete follow-up warning, History Delete guard, modal Escape dismissal).
- **Implement Playwright E2E Smoke Suite (`e2e/orders.spec.ts` + `playwright.config.ts`):** Verify login/render, responsive viewports (`1440x900`, `768x1024`, `375x812`) with zero horizontal overflow and zero console errors.
- **Final Verification Gate:** Run `npm run check`, RTL tests, Playwright E2E checks, and live backup/security checks (documenting any live Supabase migration deployment steps in `DEPLOYMENT.md`).
