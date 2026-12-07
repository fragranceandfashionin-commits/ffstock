# IMPLEMENTATION_PLAN_FINAL.md — Orders & Procurement Hub Production-Readiness Fixes & UX/UI Upgrade

**Project:** `ffstock` — Fragrance & Fashion Integrated Factory Ledger & Vendor Production Portal  
**Initiative:** Orders & Procurement Hub Production-Readiness Fixes, Database Sync, Concurrency Hardening & Contextual UX/UI Upgrade  
**Prior Plan Preserved:** [docs/archive/2026-12-04-orders-consolidation-plan/IMPLEMENTATION_PLAN_FINAL.md](docs/archive/2026-12-04-orders-consolidation-plan/IMPLEMENTATION_PLAN_FINAL.md)  
**Verified Baseline:** `npm run check` exits `0` (`tsc`: `0` errors, `eslint`: `0` errors / `6` pre-existing `react-refresh` warnings, `vitest`: `15` files / `167` tests passing, `vite build`: clean).

---

## 1. Audit Summary & Root-Cause Findings

A full end-to-end inspection of the `Orders` module (PostgreSQL migrations & `supabase/setup.sql`, query layer, `useUnifiedOrdersData` state hook, UI components, `OrderHistoryView`, `GlobalSearchModal`, and RBAC rules) uncovered **12 grouped categories of concrete logic, security, data-integrity, concurrency, and UX defects** that prevent the Orders system from being production-ready.

### Critical Database, RPC & Ledger Logic Bugs

1. **`supabase/setup.sql` is incomplete for fresh deployments**
   - `supabase/setup.sql` (Part 30) currently assumes `20261118000000_sync_order_allocations_to_inward_stock.sql` was run separately and omits `material_allocations` / `inward_batches` / `item_stock_receipts` backlink columns, `prevent_received_allocation_delete`, `allow_unconsumed_receipt_delete`, `allow_empty_batch_delete` (v14), `receive_material_allocation_rpc`, `revert_material_allocation_rpc`, `batch_receive_material_allocations_rpc`, and `batch_revert_material_allocations_rpc`, while Part 23 still defines `prevent_ledger_mutation_item_stock_receipts`.
   - Running `supabase/setup.sql` on a clean Supabase project leaves every `Receive`, `Mark Done`, `Revert`, and `Bulk Receive` action broken with `PGRST202`.

2. **RBAC deadlock in `revert_material_allocation_rpc` for `stock_manager`**
   - In `20261118000000_sync_order_allocations_to_inward_stock.sql`, `revert_material_allocation_rpc` clears `inward_batch_id = NULL` and `receipt_id = NULL` in separate `UPDATE` statements **while `status` is still `'received'`**, before updating `status = 'pending'`.
   - `guard_material_allocations_update()` (`20261204000000`) only allows `stock_manager` when `OLD.status = 'received' AND NEW.status = 'pending'`, otherwise requiring `is_follow_up_editor()` (`admin` / `vendor_manager`). As a result, `stock_manager` is blocked with `42501 Permission denied` on every revert!
   - Additionally, `revert_material_allocation_rpc`, `batch_receive_material_allocations_rpc`, and `batch_revert_material_allocations_rpc` lack explicit top-level RBAC checks before performing work.

3. **Phantom bottle stock creation when receiving `source = 'stock'` Bottles**
   - In `receive_material_allocation_rpc`, when `v_alloc.source = 'stock'` and `v_is_bottle = true` and no unassigned pristine `inward_batches` row exists, the RPC **inserts a brand-new `inward_batches` row**, creating new warehouse bottle stock out of thin air instead of failing with an actionable error requiring existing warehouse stock or `source = 'vendor'`.
   - Also, `revert_material_allocation_rpc` should only preserve `cap_item_id`/`atomizer_item_id`/`box_item_id` on an unlinked pre-existing bottle batch if another received allocation on the order still points to that exact `inward_batch_id` (otherwise unlinking `order_id = NULL` must clear order-attached component links so orphaned links do not remain on free warehouse batches, and `allocation_id = v_alloc.id` must use `COALESCE` to avoid `NULL` comparison ambiguity).

4. **Non-atomic Bulk Vendor Receive (`executeBulkVendorReceive`)**
   - `PendingBySupplierPanel` -> `useUnifiedOrdersData.executeBulkVendorReceive` runs N sequential `updateMaterialAllocation(id, { stock_item_id })` HTTP calls before calling `batchMarkAllocationsReceived(ids, location)`.
   - If the batch RPC fails mid-way, earlier rows keep mutated `stock_item_id` values in Postgres while local UI state is out of sync, and N separate Realtime events fire.
   - Fix: drop the old 2-arg signature and accept `p_sku_mappings jsonb DEFAULT '{}'::jsonb` directly inside `batch_receive_material_allocations_rpc` so SKU mapping + inwarding run in a single atomic transaction.

5. **Order Lifecycle & Status Edge Cases**
   - `completeProductionOrder` / `reopenProductionOrder` / `cancelOrder` / `deleteOrder`:
     - `OrdersView` has an `Include Cancelled` filter checkbox, yet there is **no way to cancel or reopen a cancelled order** in the UI, and **no way to edit an active order's header** (`product_name`, `total_qty`, `due_date`, `variants`, `notes`) after creation, even though `updateProductionOrder` exists in `src/lib/queries/vendor-portal.ts`.
     - `reopenProductionOrder` blindly sets status to `'in_progress'` even when pending BOM items remain (should restore `'in_progress'` only if BOM allocations exist and all are received or batches have `stage_movements`, otherwise `'planning'`).
     - `OrdersView`'s Delete Order `ConfirmModal` falsely tells users that orders with received BOM allocations will cascade-delete, whereas `prevent_received_allocation_delete()` blocks `DELETE` on received allocations (users must revert received items first or cancel the order instead).

---

### High-Severity Frontend State, Concurrency & Data-Sync Bugs

6. **Double-fetch / dropped-load race in `useUnifiedOrdersData.ts`**
   - `handleCompleteOrder` and `handleCreateBatchOrders` increment `inFlightMutationsRef.current` and then call `await loadData(false)` **before** `finally` decrements `inFlightMutationsRef`.
   - Inside `loadData`, `if (seq !== loadSeqRef.current || inFlightMutationsRef.current > 0)` discards the freshly fetched payload and triggers a second full 6-table reload via `pendingSilentReloadRef`.
   - Also, changing `recentSourceFilter` triggers a full-page `loadData(false)` skeleton reload of all 6 tables instead of refreshing only `recentlyReceived`.

7. **Toast `UNDO` & `executeBulkVendorReceive` state races**
   - Clicking `UNDO` on the toast in `executeReceiveAllocation` and `executeBulkVendorReceive` calls `revertAllocationToPending` / `batchRevertAllocationsToPending` without tracking `inFlightMutationsRef`, checking `isMountedRef`, or optimistically updating `orders` in bulk undo.
   - `enrichedRecent` in `executeReceiveAllocation` and `executeBulkVendorReceive` uses stale `items` closures (and omits updating `stock_item` in `executeBulkVendorReceive`) when a new SKU was just created or mapped inline, temporarily showing `-` instead of the new SKU name.

8. **Draft isolation & flush bugs in `BomAllocationRow.tsx` & `useUnifiedOrdersData.ts`**
   - `commitLocation()` resets the DB to `null` when cleared, but leaves `draftLocation` as `''` while setting `lastSyncedRef.current.location = 'Raw Stock Bay A'`, permanently desyncing future Realtime updates for that cell.
   - `flushAllocationDrafts()` ignores `false` return values from `handleAllocationFieldChange()` and proceeds to `executeReceiveAllocation()` even when a draft save failed.
   - Clicking `Receive` directly from an edited cell triggers `onBlur` commit and `onClick` draft flush in the same tick, causing duplicate `updateMaterialAllocation` requests.
   - `source` toggle from `'vendor'` -> `'stock'` leaves stale `vendor_id` selected (greyed out) in the UI and DB; hiding/showing `In-House Stock (N/A)` in the UI and clearing `vendor_id` on `'stock'` receive prevents confusion.
   - `orderBomUtils.ts` contains dead DOM helper `getSpecificationText` referencing non-existent `alloc-spec-*` IDs.

9. **KPI Cards, Status Filters, & Batch Modal Validation Bugs (`OrdersView.tsx`)**
   - Clicking the **"Order Confirmed"** KPI card sets `readinessFilter = 'all'` instead of filtering to confirmed orders (missing `'confirmed'` readiness filter).
   - Clicking the **"Pending BOM Items"** KPI card sets `readinessFilter = 'pending'` (which filters by *follow-up steps pending*, NOT *orders with pending BOM allocations*).
   - When `includeCompleted` or `includeCancelled` is checked (or a completed order is pinned via search), there is no `'completed'` / `'cancelled'` filter pill in the status bar, and the `"All Active"` label only flips when checkboxes are checked (ignoring pinned completed orders).
   - **Batch Order Creation Modal**:
     - Does not validate `total_qty > 0` or `Number.isFinite` (`typeof NaN === 'number'` passes!).
     - Silently drops text typed in `variantInput` if the user didn't press `Enter`/`Add` before submitting.
     - Partial failure error mapping matches by `product_name` instead of original row `index`, misattributing errors when two lines share a product name.
     - Raw modal wrapper lacks Escape-key close, backdrop click, `role="dialog"`, and `aria-modal="true"`.

10. **Navigation & Cross-View Integration Gaps**
    - `OrderHistoryView` ignores `initialOrderId` when navigated from `GlobalSearchModal` (`src/App.tsx` doesn't pass `orderId` or `navKey` to `OrderHistoryView`), and `OrderHistoryView` uses raw `setTimeout` print state without `afterprint` cleanup, unmount timer cleanup, or hiding the main view during print (`print:hidden`).
    - `OrdersView` navigation from `ClientsView` (`initialClientId`) does not reset stale `searchQuery`, `statusFilter`, `readinessFilter`, `stepFilter`, or `bomFilter`.
    - `PendingBySupplierPanel` supplier dropdown cannot filter specifically to **Unassigned Supplier** items, and `RecentlyInwardedPanel` / `BomAllocationRow` `Revert` has no confirmation guard against accidental single-click reversal of historical receipts/batches.

---

### UI/UX, Responsive Design & Accessibility Improvements

11. **Modal & Dropdown Accessibility (WCAG 2.2 AA)**
    - `src/components/ui/Modal.tsx` (`Modal` and `ConfirmModal`) lacks `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, and Escape-key dismissal (including LIFO top-most handling when stacked).
    - `UnifiedOrderCard` Print dropdown uses `onMouseLeave` (broken on touch devices and keyboard), lacks `aria-haspopup`/`aria-expanded`/outside-click/Escape handling, and relies on mouse hover.

12. **Mobile & Small-Screen Responsiveness (`OrdersView`, `BomAllocationRow`, `PendingBySupplierPanel`, `RecentlyInwardedPanel`)**
    - Horizontal BOM and Recently Inwarded tables have minimum widths that require awkward horizontal scrolling on `320px–430px` screens, and action buttons/inputs should meet `40px` touch-target ergonomics on mobile via stacked mobile card layouts (`lg:hidden`/`md:hidden`) matching `DashboardView`/`ItemsView`/`OutwardView` without breaking the dense desktop procurement matrix.
    - `OrdersView` Create Multi-Order Modal and `UnifiedOrderCard` headers need clean responsive stacking at `320px–375px` and `768px`, plus visibility of `order.notes`, active KPI rings, and overdue indicators.

---

## 2. Implementation Sequence

### Phase A — Database Migration & `supabase/setup.sql` Synchronization

- **[NEW]** `supabase/migrations/20261205000000_fix_orders_rpcs_and_lifecycle.sql`
- **[MODIFY]** `supabase/setup.sql`
  1. Sync `supabase/setup.sql` completely with `20261118000000` + `20261204000000` + `20261205000000` (including dropping Part 23's legacy `prevent_ledger_mutation_item_stock_receipts` trigger before installing `allow_unconsumed_receipt_delete_trigger`).
  2. Fix `receive_material_allocation_rpc` (fetch `v_order` before idempotency check, raise `STOCK_BATCH_REQUIRED` instead of fabricating `inward_batches` on `source = 'stock'` bottles, clear `vendor_id = NULL` on `source = 'stock'`).
  3. Fix `revert_material_allocation_rpc` (top-level `admin`/`stock_manager` RBAC guard, `set_config('app.reverting_allocation', 'true', true)` upfront, reset `material_allocations` to `'pending'` in one `UPDATE` before deleting batches/receipts, `COALESCE(allocation_id = v_alloc.id, false)`, preserve component links on unlinked pre-existing batches only if another received allocation on the order still references that batch).
  4. Upgrade `batch_receive_material_allocations_rpc` (`DROP` old 2-arg signature, add `p_sku_mappings jsonb DEFAULT '{}'::jsonb`, top-level `is_follow_up_editor()` guard) & `batch_revert_material_allocations_rpc` (top-level `admin`/`stock_manager` guard).
  5. Add `reopen_production_order_rpc(p_order_id uuid)` (`is_follow_up_editor()`, restores `'in_progress'` vs `'planning'` accurately, clears `completed_at = NULL`).

### Phase B — Query Layer & Shared Types

- **[MODIFY]** `src/lib/queries/vendor-portal.ts`: `batchMarkAllocationsReceived` `p_sku_mappings`, `cancelProductionOrder`, `reopenProductionOrder` (`reopen_production_order_rpc`), `updateProductionOrder` string trimming.
- **[MODIFY]** `src/lib/queries/orders-unified.ts`: Deterministic sorting (`sortAllocations` / `sortFollowUpSteps`).

### Phase C — Unified State, Concurrency & Pure Logic Fixes

- **[MODIFY]** `src/views/orders/useUnifiedOrdersData.ts`: Fix double-load race (`released` guard before `loadData(false)`), independent `recentSourceFilter` refresh, safe Toast `UNDO` (mounted + `inFlightMutationsRef` + optimistic patching), `itemsRef`/`suppliersRef` fresh SKU lookup + `'stock'` `vendor_id: null`, atomic bulk receive via `p_sku_mappings`, reliable `{ ok, alloc }` `flushAllocationDrafts` + blur/click dedupe, and `handleUpdateOrder`/`handleCancelOrder`/`handleReopenOrder`/`handleRepeatOrder`/`handleInitFollowUpSteps`.
- **[MODIFY]** `src/views/orders/orderBomUtils.ts`: Remove dead `getSpecificationText`, extract pure batch validation / variant-token commit / failure-index mapping helpers.
- **[MODIFY]** `src/views/follow-up/followUpUtils.ts`: Add `'confirmed'` to `FollowUpReadinessFilter` and `filterFollowUpOrders`.
- **[MODIFY]** `src/views/orders/orderContextualSections.ts`: Support `statusFilter: 'all' | 'planning' | 'in_progress' | 'completed' | 'cancelled'`, `readiness: ... | 'confirmed'`, and `bomFilter?: 'all' | 'pending_bom'`.

### Phase D — Orders UI, Modals, Accessibility & Cross-View Integration

- **[MODIFY]** `src/components/ui/Modal.tsx`: `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, `loading?: boolean`, `zIndexClass?: string` on `ConfirmModal`, LIFO open-modal stack Escape dismissal, backdrop click-to-close.
- **[MODIFY]** `src/views/orders/BomAllocationRow.tsx` & `ReceiveAllocationModal.tsx`: `commitLocation` sync fix, blur+click dedupe, `In-House Stock (N/A)` display when `source === 'stock'`, `Due Date` `onChange` commit + overdue indicator, revert confirmation trigger, stacked mobile card (`lg:hidden`) + desktop table (`hidden lg:table-row`), and accurate `"Links Existing Warehouse Bottle Batch"` copy in `ReceiveAllocationModal`.
- **[MODIFY]** `src/views/orders/UnifiedOrderCard.tsx`: Accessible Print dropdown, `order.notes` display, overdue `due_date` cue, `variant={allBomReceived ? 'success' : 'primary'}`, Edit/Cancel/Repeat/Reopen actions cleanly grouped, missing `follow_up_steps` fallback + archived alert suppression, responsive mobile card list container (`lg:hidden`) + desktop BOM table (`hidden lg:block`).
- **[MODIFY]** `src/views/OrdersView.tsx`: Active KPI rings + `confirmed`/`pending_bom` wiring, dynamic `Completed`/`Cancelled` status pills + `"All Loaded"` label, filter reset on navigation/Repeat/Reopen, `<Modal>` for Create Batch & Quick Add Client, unsubmitted `variantInput` auto-commit, `Number.isFinite` qty validation, index-based error mapping, Edit Order Modal, Cancel Order ConfirmModal, Revert Allocation ConfirmModal, and accurate Delete Order ConfirmModal guard when `receivedCount > 0`.
- **[MODIFY]** `src/views/orders/PendingBySupplierPanel.tsx`: `"Unassigned Supplier"` filter option, filter reset on `navKey`/deep-link, stacked mobile cards (`md:hidden`) + desktop table (`hidden md:block`), `>= 40px` touch targets.
- **[MODIFY]** `src/views/orders/RecentlyInwardedPanel.tsx`: Revert confirmation trigger + stacked mobile cards (`md:hidden`) + desktop table (`hidden md:block`).
- **[MODIFY]** `src/App.tsx` & `src/views/OrderHistoryView.tsx`: `initialOrderId` & `navKey` deep-linking, `afterprint` + `printTimerRef` cleanup + `print:hidden` wrapper, dynamic BOM/status copy.

### Phase E — Automated Tests & Production Verification

- **[MODIFY]** `src/lib/__tests__/vendor-portal.test.ts`
- **[MODIFY]** `src/views/orders/__tests__/orderContextualSections.test.ts`
- **[MODIFY]** `src/views/follow-up/__tests__/followUpUtils.test.ts`
- **[MODIFY/NEW]** `src/views/orders/__tests__/orderBomSku.test.ts` / `orderBomUtils.test.ts`
- Run `npm run check` (`typecheck`, `lint`, `test`, `build`), verify browser UI across `1440px`/`768px`/`375px` if available, and update `IMPLEMENTATION_PROGRESS.md`, `DEPLOYMENT.md`, `TESTING.md`, `CHANGELOG.md`.

---

## 3. Acceptance & Release Criteria

- `npm run check` exits `0` with `0` TypeScript errors, `0` ESLint errors, 100% Vitest tests passing (`0` skipped), and clean `dist/` build.
- All database RPCs (`receive_material_allocation_rpc`, `revert_material_allocation_rpc`, `batch_receive_material_allocations_rpc`, `batch_revert_material_allocations_rpc`, `reopen_production_order_rpc`) enforce RBAC, prevent phantom stock creation, eliminate `stock_manager` revert deadlocks, and are completely synchronized in `supabase/setup.sql`.
- Live Supabase SQL deployment (`20261205000000_fix_orders_rpcs_and_lifecycle.sql`) and live E2E checks remain documented in `DEPLOYMENT.md` if direct Supabase DB credentials are not present locally.
