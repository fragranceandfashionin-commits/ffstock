# Authoritative Implementation Plan (Audited & Corrected) — `ffstock` Orders, RBAC, Inventory Sync & Production Hardening

> **Audit Status:** Independently red-teamed and corrected against the live repository baseline (`npm run check`: `tsc` 0 errors, `eslint` 0 errors / 6 warnings, `vitest` 16 files / 173 tests passing, `vite build` clean).  
> **Original Stage-1 Plan Preserved:** [IMPLEMENTATION_PLAN_ORIGINAL.md](./IMPLEMENTATION_PLAN_ORIGINAL.md)  
> **Prior Consolidation Record (Preserved Untouched):** [../../IMPLEMENTATION_PLAN_FINAL.md](../../IMPLEMENTATION_PLAN_FINAL.md)

---

## 1. Audit Executive Summary

- **Original Stage-1 Plan Verdict:** **FAIL** (not safe for direct execution without technical corrections).
- **Corrected Plan Verdict:** **CONDITIONAL PASS** — technically feasible, dependency-complete, and verified against actual codebase symbols; final execution awaits stakeholder confirmation on 4 locked policy decisions (`OD-01`–`OD-04`).
- **Key Corrections Applied:**
  1. Resolved the `vendor_manager` / `stock_manager` RBAC contradiction across `items`, `orders`, `receive`, and `revert` (`auth.tsx` + SQL RLS/RPCs).
  2. Prevented a `42501` crash on `OutwardView` by specifying a `SECURITY DEFINER` trigger (`AFTER INSERT ON stage_movements`) with reversal-aware logic for `planning -> in_progress`.
  3. Eliminated a live TOCTOU race condition in `receive_material_allocation_rpc` (`inward_batches ... FOR UPDATE`) and defined partial-batch splitting rules (`batch_allocations`).
  4. Fixed `T-09` infeasibility by adding `fetchCompletedOrders` / `OrderHistoryView` query enrichment (`order_follow_up_steps`, `inward_batch`, `items`, `suppliers`, pagination cap).
  5. Updated `T-01` to repair stale `TABLE_DDL` in `scripts/backup.js` (not just `TABLES`), and scoped dev-mode auth impact of `anon` `SELECT` revocation.
  6. Added missing `package.json` / `vitest.config.ts` dependencies (`jsdom`, `@testing-library/react`, `@playwright/test`) for UI/E2E testing (`T-11`).

---

## 2. Master Findings Register

| ID | Category | Severity | Evidence | Consequence if Unfixed | Correction |
|---|---|---|---|---|---|
| **F-01** | RBAC / Auth | **CRITICAL** | `src/lib/auth.tsx:77-110` (`stock_manager` lacks `'orders'` view; `vendor_manager` lacks `manage_items` & `reverse_allocation`) vs `OrdersView.tsx:1772` (`AddItemModal` for `vendor_manager`) & `20261205:387` | `stock_manager` cannot access `Orders` to use `reverse_allocation`; tightening `items` RLS breaks `vendor_manager` inline SKU creation. | Define exact RBAC matrix (`T-02`, `T-04`): grant `stock_manager` `'orders'` view (read + Revert + Stock Allocation), permit `vendor_manager` `items` `INSERT`, and settle `vendor_manager` revert policy via `OD-01`. |
| **F-02** | DB Triggers | **CRITICAL** | Stage-1 §9 proposed `stage_movements` updating `production_orders.status`; `production_orders_editor_update` RLS (`20261204:115`) requires `is_follow_up_editor()` | Non-`SECURITY DEFINER` trigger crashes `OutwardView` with `42501` for all line operators and `stock_manager`. | Implement `sync_order_in_progress_on_movement()` as `SECURITY DEFINER SET search_path = public`, firing only when `s_from.sequence_no = 1 AND s_to.sequence_no <> 8` (`T-03`). |
| **F-03** | Backup & DevOps | **CRITICAL** | `scripts/backup.js:68-239` (`TABLE_DDL` omits `qty`, `qty_received`, `inward_batch_id`, `receipt_id`, `location`, `order_id`, `allocation_id`, `brand_name`, `follow_up_stages`, `order_follow_up_steps`); `auth.tsx:246-260` uses `anon` in `DEV` preset mode | `backup_*.sql` cannot restore the live DB schema; revoking `anon` `SELECT` breaks `DEV` mock presets silently. | Update both `TABLES` and `TABLE_DDL` in `scripts/backup.js` (`T-01`), support `SUPABASE_SERVICE_ROLE_KEY`, and document `DEV` real-auth testing requirement (`T-02`). |
| **F-04** | DB Concurrency | **HIGH** | `20261205000000:194-211` checks `inward_batches.order_id` without `FOR UPDATE` row lock; `ReceiveAllocationModal.tsx` passes no `inwardBatchId` | Two concurrent orders selecting the same warehouse bottle batch can both claim it; large warehouse batches get locked for small orders. | Add `SELECT * FROM public.inward_batches WHERE id = v_inward_batch_id FOR UPDATE` (`T-03`), add batch picker + qty warning/split guidance (`T-05`). |
| **F-05** | Query Layer | **HIGH** | `src/lib/queries/vendor-portal.ts:448-456` (`fetchCompletedOrders`) omits `order_follow_up_steps`, `inward_batches`, and pagination `.limit()` | Stage-1 `T-09` could not display follow-up summary, batch numbers, or SKU names in `OrderHistoryView.tsx`. | Upgrade `fetchCompletedOrders` (or add chunked `fetchCompletedOrdersWithDetails`) + `items`/`suppliers` lookup (`T-09a` before `T-09b`). |
| **F-06** | Inventory Math | **HIGH** | `20260926000000:276-467` (`v_component_stock`): `Sticker`/`Raw Material`/`Inner Outer`/`Cellophane` lack `stage_movements` deduction columns | Subtracting `source = 'stock'` allocations from `v_component_stock` without stage consumption columns would permanently freeze stock. | Keep `v_component_stock.available_stock` ledger-pure; add informational `order_reserved_qty` or explicit UI `"Stock Verified (Consumed on Floor Move)"` (`OD-02`). |
| **F-07** | Orders UX | **HIGH** | `OrdersView.tsx:408-411` resets only `statusFilter` after batch order creation | Newly created orders disappear if `selectedClientId`, `readinessFilter`, `stepFilter`, `bomFilter`, or `searchQuery` are active. | Call `clearAllFilters()` + `setActiveMode('orders')` on successful batch creation (`T-06`). |
| **F-08** | Component API | **MEDIUM** | `PendingBySupplierPanel.tsx:89` (`urgencyFilter` is local state) | `OrdersView` `Overdue Vendor` KPI cannot open `PendingBySupplierPanel` pre-filtered to `'overdue'`. | Add `initialUrgencyFilter` / `urgencyFilterNonce` prop to `PendingBySupplierPanel` (`T-06` / `T-08`). |
| **F-09** | Test Tooling | **MEDIUM** | `package.json` has `vitest` (`environment: 'node'`) only; no `jsdom`, `@testing-library/react`, or `@playwright/test` | Stage-1 `T-11` could not run without explicit package installation & `vitest.config.ts` updates. | Add explicit `T-11a` (install devDeps + configure `vitest.config.ts`) gated on user approval of devDependencies. |
| **F-10** | Responsive State | **MEDIUM** | `src/lib/useMediaQuery.ts:7-36` + `UnifiedOrderCard.tsx:853-938` | Switching to `useMediaQuery` unmounts `BomAllocationRow` if window crosses `1024px` mid-edit. | Flush/commit active `BomAllocationRow` dirty drafts on unmount via `useRef` cleanup or lift draft guard (`T-07`). |
| **F-11** | Docs Sync | **MEDIUM** | `docs/01`–`docs/10` reference deleted `FollowUpView.tsx` & `VendorPendingView.tsx` | Misleads new engineers about active component topology. | Add archival deprecation header to `docs/01`–`docs/10` pointing to `ARCHITECTURE.md` & `docs/orders-hardening-plan/IMPLEMENTATION_PLAN_AUDITED.md` (`T-10`). |
| **F-12** | Input Validation | **LOW** | `create_production_order_with_allocations` (`20261204:263`) allows `p_total_qty = 0` | Direct RPC calls can create 0-unit orders. | Enforce `p_total_qty >= 1` and `trim(p_product_name) <> ''` in RPC (`T-03`). |

---

## 3. Target RBAC Matrix (Aligned UI + PostgreSQL)

| Role | View `orders` | View `order-history` | Edit Orders / Follow-Ups | Receive BOM (`vendor`) | Allocate `stock` BOM | Inline Create SKU (`items`) | Revert BOM (`Revert` / `Undo`) |
|---|---|---|---|---|---|---|---|
| `admin` | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| `vendor_manager` | Yes | Yes | Yes | Yes | Yes (verify) | Yes (`INSERT` items) | **Per `OD-01`** (Proposed: Yes for unmoved/unconsumed) |
| `stock_manager` | **Yes (Read + Stock/Revert)** | Yes | No | No | **Proposed Yes** | Yes | Yes |
| `dispatch_manager` | Yes (Read-Only) | Yes (Read-Only) | No | No | No | No | No |
| `viewer` | Yes (Read-Only) | Yes (Read-Only) | No | No | No | No | No |
| Other 5 Roles | No | No | No | No | No | No (`inward_manager` on `items` if needed) | No |

---

## 4. Corrected File-by-File Implementation Plan

| Path | Status | Responsibility | Required Change | Deps | Risk |
|---|---|---|---|---|---|
| [scripts/backup.js](file:///c:/stock%20track/project/scripts/backup.js) | Existing | Full DB & repo backup | Update `TABLES` (add `follow_up_stages`, `order_follow_up_steps`) and sync `TABLE_DDL` to match current 2026-12 schema; prefer `SUPABASE_SERVICE_ROLE_KEY` | None | Low |
| `supabase/migrations/20261206000000_orders_rbac_stock_and_rls_hardening.sql` | **New (Proposed)** | Security, concurrency & lifecycle hardening | 1) Lock `inward_batches ... FOR UPDATE` on `source = 'stock'` bottle receive + qty mismatch check; 2) Prevent multi-row Cap/Atomizer/Box overwrite (`WHERE cap_item_id IS NULL`); 3) `SECURITY DEFINER` `stage_movements` trigger `planning -> in_progress` when moving from `Raw Stock` (`seq 1`) to non-Scrap; 4) Fix `repeat_production_order` (`notes` preservation + `NULLIF(qty, 0)`); 5) Enforce `p_total_qty >= 1` in `create_production_order_with_allocations`; 6) Harden `clients`/`suppliers`/`items`/ledger RLS + revoke `anon` `SELECT` (per `OD-04`); 7) Align `revert_material_allocation_rpc` RBAC (per `OD-01`) | `T-01`, `OD-01`–`OD-04` | High |
| [supabase/setup.sql](file:///c:/stock%20track/project/supabase/setup.sql) | Existing | Idempotent full setup | Sync Parts 25–31 with `20261206` and remove hardcoded `'Factory2026!'` password from seed calls | `T-02`/`T-03` | High |
| [src/lib/auth.tsx](file:///c:/stock%20track/project/src/lib/auth.tsx) & [src/lib/__tests__/auth.test.ts](file:///c:/stock%20track/project/src/lib/__tests__/auth.test.ts) | Existing | Frontend RBAC | Grant `stock_manager` `'orders'` view access; align `reverse_allocation` (`OD-01`) and `manage_items` / inline SKU permission; update tests | `T-03` | Med |
| [src/lib/queries/vendor-portal.ts](file:///c:/stock%20track/project/src/lib/queries/vendor-portal.ts) & [src/lib/__tests__/vendor-portal.test.ts](file:///c:/stock%20track/project/src/lib/__tests__/vendor-portal.test.ts) | Existing | Order queries & RPCs | Upgrade `fetchCompletedOrders` (limit + `order_follow_up_steps` + `inward_batch` join); support optional `syncPendingBomQty` on `updateProductionOrder` | `T-03` | Med |
| [src/views/orders/ReceiveAllocationModal.tsx](file:///c:/stock%20track/project/src/views/orders/ReceiveAllocationModal.tsx) | Existing | Single BOM receive modal | Replace eager `parseInt \|\| 1` with string `qtyInput` + submit/blur validation; add unassigned `inward_batches` picker for `source = 'stock'` Bottles | `T-03` | Med |
| [src/views/orders/useUnifiedOrdersData.ts](file:///c:/stock%20track/project/src/views/orders/useUnifiedOrdersData.ts) | Existing | Orders state hook | Pass `inwardBatchId` in `executeReceiveAllocation`; unpin `initialOrderId` via local state cleared on explicit focus/create; avoid invalidating static `stages` on silent Realtime ticks | `T-03` | Med |
| [src/views/OrdersView.tsx](file:///c:/stock%20track/project/src/views/OrdersView.tsx) | Existing | Orders hub container | Wire `Overdue Vendor` KPI to `urgencyFilter = 'overdue'`; reset conflicting filters on KPI clicks & batch order creation; warn on blocked/unconfirmed follow-ups in `Complete Order`; add `"Sync pending BOM quantities"` toggle in `Edit Order`; add `step="1"` on numeric inputs | `T-08` prop | Med |
| [src/views/orders/UnifiedOrderCard.tsx](file:///c:/stock%20track/project/src/views/orders/UnifiedOrderCard.tsx), [BomAllocationRow.tsx](file:///c:/stock%20track/project/src/views/orders/BomAllocationRow.tsx), [orderBomUtils.ts](file:///c:/stock%20track/project/src/views/orders/orderBomUtils.ts) | Existing | Order card & BOM rows | Use `useMediaQuery('(min-width: 1024px)')` for single-layout mount + unmount draft flush; dedupe `handleOpenSku` via `flushAllocationDrafts`; show `"Qty != Order"` mismatch badge; warn when marking finishing done while `Bottles` pending; expand `isServiceComponent` (`coloring`, `frosting`, `lacquer`, `etching`) | None | Low |
| [src/views/orders/PendingBySupplierPanel.tsx](file:///c:/stock%20track/project/src/views/orders/PendingBySupplierPanel.tsx), [vendorPendingGrouping.ts](file:///c:/stock%20track/project/src/views/vendor-pending/vendorPendingGrouping.ts), [RecentlyInwardedPanel.tsx](file:///c:/stock%20track/project/src/views/orders/RecentlyInwardedPanel.tsx), [BulkVendorReceiveModal.tsx](file:///c:/stock%20track/project/src/views/orders/BulkVendorReceiveModal.tsx) | Existing | Supplier & Recent panels | Add `initialUrgencyFilter` + `urgencyFilterNonce` prop; add `loading={reassigning}` + unassign option; sort overdue vendors first; distinguish Physical Inward vs Stock Verified vs Finishing Job | None | Low |
| [src/views/OrderHistoryView.tsx](file:///c:/stock%20track/project/src/views/OrderHistoryView.tsx) & [src/views/ClientsView.tsx](file:///c:/stock%20track/project/src/views/ClientsView.tsx) | Existing | History & CRM | Port `receivedProtectionCount` Delete guard, `qty_received`, batch pills, SKU/vendor names, follow-up summary, `order.notes`, and `md:hidden` mobile cards to `OrderHistoryView`; use `<Modal>` in `ClientsView` | `fetchCompletedOrders` upgrade | Med |
| `vercel.json`, `.github/workflows/ci.yml` **[NEW]**, `public/logo.png`, `docs/01`–`docs/10` | Existing + New | DevOps & docs | Add CSP/security headers in `vercel.json`, CI `npm run check` workflow, optimize `logo.png` (`< 30 KB`), add archival note to `docs/01`–`docs/10` | None | Low |
| `package.json`, `vitest.config.ts`, `src/views/orders/__tests__/*.test.tsx`, `e2e/*.spec.ts` | Existing + **New (Proposed)** | Component & E2E tests | Add `jsdom`, `@testing-library/react`, `@playwright/test` (`T-11a`), RTL component tests, Playwright smoke suite (`T-11b`) | `T-05`–`T-09` | Low |

---

## 5. Corrected Engineering Execution Roadmap

| Task ID | Phase | Task | Deps | Pri | Severity if Omitted | Acceptance Criteria & Verification |
|---|---|---|---|---|---|---|
| **T-01** | Foundation | Repair & secure `scripts/backup.js` (`TABLES`, `TABLE_DDL`, `SERVICE_ROLE`) | None | **P0** | **CRITICAL** | Backup runs cleanly; SQL dump restores all 15 tables including `follow_up_*`; manifest verified. |
| **T-02** | DB & Security | Harden RLS (`clients`, `suppliers`, `items`, ledger), revoke `anon` `SELECT`, drop hardcoded passwords | `T-01`, `OD-04` | **P0** | **CRITICAL** | `anon` gets `42501` on all operational tables; `viewer` cannot mutate `clients`/`items`; SQL assertions pass. |
| **T-03** | DB & Logic | Lock `inward_batches FOR UPDATE` on stock bottle receive, fix `repeat` notes/qty, guard multi-row component sync, add `SECURITY DEFINER` stage-move `in_progress` trigger, align revert RBAC | `OD-01`, `OD-02` | **P0** | **CRITICAL** | Concurrent bottle stock receives serialize cleanly; `OutwardView` moves succeed for all operators; `repeat` keeps notes & qty; `revert` RBAC matches matrix. |
| **T-04** | Auth & RBAC | Align `src/lib/auth.tsx` & `auth.test.ts` with `T-03` RBAC | `T-03`, `OD-01` | **P0** | **HIGH** | `auth.test.ts` passes for all 10 roles; zero UI/DB permission mismatches. |
| **T-05** | Orders Logic & UX | Fix `ReceiveAllocationModal` Backspace qty snap-back & add unassigned bottle batch picker (`inwardBatchId`); unpin `initialOrderId` in `useUnifiedOrdersData` | `T-03` | **P1** | **HIGH** | Backspacing qty to empty does not snap to `1`; user can pick specific bottle batch; Repeat/New Order clears old pin. |
| **T-06** | Orders Logic & UX | Fix `OrdersView` KPI filters (`Overdue Vendor`, resets), batch create filter clear, `Complete` follow-up warning, `Edit` BOM qty sync, `step="1"` | `T-08a` (prop) | **P1** | **HIGH** | Clicking every KPI matches displayed count; creating batch orders clears stale filters; `Complete` warns on follow-up blockers. |
| **T-07** | Orders Perf & Contextual UX | `UnifiedOrderCard` single-layout `useMediaQuery` + draft flush, `handleOpenSku` dedupe, qty mismatch badge, finishing-vs-bottles warning, expanded service keywords | None | **P1** | **MEDIUM** | Only 1 layout mounted per breakpoint; finishing warns if Bottles pending; `orderBomSku.test.ts` passes. |
| **T-08a** | Supplier UI | Add `initialUrgencyFilter` prop, `loading={reassigning}` + unassign in `PendingBySupplierPanel`; sort overdue vendors first in `vendorPendingGrouping` | None | **P1** | **MEDIUM** | Overdue vendors render first; Escape blocked during reassign; `vendorPendingGrouping.test.ts` passes. |
| **T-08b** | Recent & Bulk UI | Distinguish Physical Inward vs Stock Verified vs Finishing in `RecentlyInwardedPanel` & `BulkVendorReceiveModal` | None | **P1** | **MEDIUM** | Clear semantic badges and dynamic button/count copy. |
| **T-09a** | History Query | Upgrade `fetchCompletedOrders` (limit + `order_follow_up_steps` + `inward_batch` join + tests) | None | **P1** | **HIGH** | `vendor-portal.test.ts` verifies follow-up steps & batch join returned cleanly. |
| **T-09b** | History & CRM UI | Port `receivedProtectionCount` Delete guard, follow-up summary, `qty_received`, batch pills, notes & mobile cards to `OrderHistoryView`; `<Modal>` in `ClientsView` | `T-09a` | **P1** | **HIGH** | Deleting completed order with received BOMs shows actionable guard; `375px` mobile layout has no horizontal overflow. |
| **T-10** | DevOps & Docs | Add `.github/workflows/ci.yml`, `vercel.json` headers, optimize `public/logo.png`, add deprecation header to `docs/01`–`docs/10` | None | **P2** | **MEDIUM** | CI runs `npm run check`; `logo.png < 30 KB`. |
| **T-11a** | Test Infra | Install `@testing-library/react`, `jsdom`, `@playwright/test` & configure `vitest.config.ts` | User devDep approval | **P2** | **MEDIUM** | `vitest` runs both `node` and `jsdom` specs cleanly. |
| **T-11b** | QA Suites | Implement RTL component tests (`ReceiveAllocationModal`, `OrdersView`, `OrderHistoryView`) & Playwright E2E smoke suite | `T-05`–`T-09b`, `T-11a` | **P2** | **MEDIUM** | Critical Orders lifecycle & responsive viewports pass automated tests. |

---

## 6. Critical Path & Safe Parallelization

- **Sequential Critical Path:** `OD-01..OD-04` -> `T-01` -> `T-02` + `T-03` -> `T-04` -> `T-05` -> `T-06` -> `T-11b` -> Release Gate (`npm run check` + live SQL/E2E smoke).
- **Safe Parallel Tracks:**
  - Track A (Database/Auth): `T-01` -> `T-02` + `T-03` -> `T-04`
  - Track B (Pure Utils & Supplier/Recent Panels — no shared files with Track A): `T-08a`, `T-08b`, `T-09a` -> `T-09b`
  - Track C (Card/Row Polish): `T-07`
  - Track D (DevOps/Docs): `T-10`

---

## 7. Traceability Matrix (Core Requirements -> Tasks -> Tests)

| Req ID | Requirement | Architecture Component | Task ID | Verification / Test |
|---|---|---|---|---|
| **REQ-01** | Reversal RBAC consistency (`stock_manager` & `vendor_manager`) | `auth.tsx`, `revert_material_allocation_rpc` | `T-03`, `T-04` | `auth.test.ts` + SQL `42501` check |
| **REQ-02** | Race-free `source = 'stock'` bottle batch selection & qty check | `receive_material_allocation_rpc`, `ReceiveAllocationModal` | `T-03`, `T-05` | SQL concurrency check + RTL modal test |
| **REQ-03** | Accurate non-bottle `stock` & finishing service semantics | `v_component_stock`, `orderBomUtils`, `RecentlyInwardedPanel` | `T-07`, `T-08b` | `orderBomSku.test.ts` + E2E check |
| **REQ-04** | KPI cross-filter accuracy & batch creation filter reset | `OrdersView`, `PendingBySupplierPanel` | `T-06`, `T-08a` | RTL filter test + Playwright E2E |
| **REQ-05** | Lifecycle integrity (`Complete`, `Edit` qty sync, `Repeat`, `History` Delete guard) | `OrdersView`, `OrderHistoryView`, `repeat_production_order` | `T-03`, `T-06`, `T-09a`, `T-09b` | `vendor-portal.test.ts` + SQL + E2E |
| **REQ-06** | Zero `anon` PII exposure & complete schema backups | `scripts/backup.js`, `20261206` RLS | `T-01`, `T-02` | `npm run backup` + PostgREST anon curl (`401`/`42501`) |
| **REQ-07** | Single-layout DOM performance & WCAG modal accessibility | `UnifiedOrderCard`, `ClientsView`, `Modal` | `T-07`, `T-09b` | `useMediaQuery` unit/RTL + Escape key test |
