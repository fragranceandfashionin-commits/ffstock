> **Archival Status:** Historical Follow Up QA strategy (`docs/01`–`docs/10`). Current automated testing strategy (Vitest + RTL + Playwright) is in [`../TESTING.md`](../TESTING.md) and [`../IMPLEMENTATION_PLAN_FINAL.md`](../IMPLEMENTATION_PLAN_FINAL.md).

# 08. Testing and Quality Assurance Strategy

## 1. Baseline Status (Pre-Implementation Verified)

Observed directly via `npm run typecheck`, `npm run lint`, `npm run test`, and `npm run build`:
- `npm run test` (`vitest run`): **PASS** — 11 test files, 127 tests passing (`2.21s`), running in `environment: 'node'` (`vitest.config.ts`).
- `npm run build` (`vite build`): **PASS** — `dist/` built cleanly (`6.57s`).
- `npm run typecheck`: **FAIL (9 pre-existing errors)** in `src/views/VendorPendingView.tsx:50` (`ProductionOrder` unused) and `src/views/vendor-pending/__tests__/vendorPendingGrouping.test.ts` (8 property/type mismatches).
- `npm run lint`: **FAIL (4 pre-existing errors, 6 warnings)** in those same two files + 3 `react-refresh/only-export-components` warning files.

> **Test Environment Constraint:** `vitest.config.ts` uses `environment: 'node'` and `package.json` includes no `@testing-library/react` or `jsdom`. Therefore, automated unit tests cover RBAC rules, error mapping, query contracts (mocked Supabase), and all pure domain helpers (`followUpUtils.ts`), while UI interactions (`FollowUpStepRow`, `FollowUpOrderCard`, `FollowUpView`, responsive layouts) are verified via a structured manual browser verification protocol.

> **Quality Gate Policy:** Task `FU-00` remediates the 9 pre-existing TS errors and 4 pre-existing ESLint errors so the full release gate `npm run check` (`typecheck && lint && test && build`) exits `0` prior to production deployment.

---

## 2. Multi-Layer Testing Matrix

### 2.1 Unit Testing (Vitest — `environment: 'node'`)
- **`src/lib/__tests__/auth.test.ts` (Extend existing):**
  - Add `'follow-up'` to `allViews`.
  - Verify `canAccessView` returns `true` for `admin`, `viewer`, `vendor_manager`, `dispatch_manager` and `false` for `stock_manager`, `inward_manager`, and all 4 `*_operator` roles.
  - Verify `canPerformAction(..., 'manage_follow_ups')` returns `true` ONLY for `admin` and `vendor_manager`, and `false` for all other 8 roles; verify pure `resolveEffectiveUserProfile` (`src/lib/types/auth.ts`) downgrades `is_active: false` to `'viewer'`.
- **`src/lib/__tests__/utils.test.ts` (Extend existing):**
  - Verify `getErrorMessage` translates `PGRST205` mentioning `order_follow_up_steps` or `follow_up_stages` into the actionable Follow Up migration message and recognizes string `'42501'` errors.
- **`src/views/follow-up/__tests__/followUpUtils.test.ts` (New):**
  - `sortFollowUpSteps`: sorts `1..15` deterministically regardless of DB return order.
  - `groupStepsByPhase`: preserves all 4 canonical phases in order and dynamically appends any future `group_name` without dropping steps.
  - `computeOrderFollowUpStats`: computes `yesCount`, `noCount`, `pendingCount`, `totalSteps`, `completionPct`, `isConfirmed` (`order_confirmed === 'yes'`), `isFullyReady` (`steps.length > 0 && yesCount === steps.length`), and `isBlocked` (`noCount > 0`), including `undefined` / `[]` step arrays.
  - `computeGlobalFollowUpKpis`: aggregates totals strictly across active (`planning`/`in_progress`) orders (excluding `completed`/`cancelled` and handling 0-order edge case).
  - `filterFollowUpOrders`: matches order number, client name/company, product name, `custom_message` text, readiness buckets (`unconfirmed`, `blocked`, `pending`, `ready`), and specific step filter.
  - `buildWhatsAppFollowUpMessage`: formats order summary + `No`/`Pending` items + custom messages safely with no `undefined`/`null` leaks.
  - `buildFollowUpCsvRows`: exports all 15 steps and custom messages cleanly (`{ headers, rows }`) for RFC 4180 CSV and applies a shared `sanitizeCsvCell` helper neutralizing Excel formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`, including after leading whitespace) uniformly across **all** exported string cells (`order_no`, `client.name`, `client.company_name`, `product_name`, `variants`, `label`, `custom_message`, `updated_by`).
- **`src/lib/__tests__/follow-up.test.ts` (New):**
  - Tests `updateFollowUpStep` message trimming / whitespace-only-to-`null` normalization, empty-payload & `> 1000` char validation, omission of client-supplied `updated_by`/`updated_by_user_id` from `.update(...)` payloads, and `PGRST116` / `'42501'` RLS rejection error translation.
  - Tests `fetchOrdersWithFollowUps` status filtering (`planning`, `in_progress` by default; `includeCompleted` / `includeCancelled` separate `.limit(100)` archive query preserving all active orders; `pinnedOrderId` `.maybeSingle()` fallback invoked only when not already present, with deduplication and non-throwing `null` handling when deleted), deterministic post-merge sort order (active `created_at DESC`, then archived `created_at DESC`), 0-order short-circuit (no `.in('order_id', [])`), and **chunked step fetching** (> 40 orders triggers multiple `.in('order_id', chunk)` calls so no single request exceeds PostgREST's 1,000-row limit).

### 2.2 Integration & Red-Team SQL Testing (Supabase SQL Editor / Staging)
Verify directly against Supabase after executing `20261130000000_add_order_follow_ups.sql` *(Note: in Supabase SQL Editor, simulate JWT roles using `BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claims', json_build_object('sub', '<user_uuid>', 'role', 'authenticated')::text, true); SELECT auth.uid(), public.get_my_user_role(); ... ROLLBACK;` — verify `auth.uid()` and role are non-null before executing role checks)*:
1. Creating a new `production_order` via `create_production_order_with_allocations` automatically inserts 15 `order_follow_up_steps` rows in `'pending'` status with `updated_by = NULL`.
2. Calling `repeat_production_order` creates a new order with 15 fresh `'pending'` steps (does **not** inherit `'yes'` or old `custom_message` from source order).
3. Calling `init_order_follow_up(existing_order_id)` twice is idempotent (row count stays 15); calling it with a non-existent UUID raises an exception.
4. **Privilege-Escalation Red-Team Check:** As `authenticated` `viewer` (`auditor@ffstock.internal`), `UPDATE public.user_profiles SET role = 'admin' WHERE id = auth.uid()` **MUST update `0` rows** (blocked by `USING`), and `INSERT INTO public.user_profiles ...` **MUST fail** with `42501`.
5. **RLS Boundary Check:** `UPDATE`/`INSERT`/`DELETE` `order_follow_up_steps` as `anon` fails with `42501`; direct `INSERT` or `DELETE` as `authenticated` `vendor_manager` fails with `42501`; `UPDATE` as `viewer` or `dispatch_manager` updates `0` rows (`PGRST116` via PostgREST `.single()`); `init_order_follow_up` as `anon`, `viewer`, or an `authenticated` JWT lacking `sub` fails (`42501`).
6. **Archived Order Protection Check:** As `authenticated` `vendor_manager` (`vendor@ffstock.internal`), `UPDATE order_follow_up_steps` on a `completed` or `cancelled` order **MUST update `0` rows** (`PGRST116` via PostgREST `.single()`).
7. **Anti-Spoofing & Immutable Column Trigger Check:** `UPDATE order_follow_up_steps` as `vendor_manager` passing fake `updated_by = 'Fake Admin'` (both with and without changing `status`/`custom_message`, or trying to alter `step_key`/`sort_order`) preserves structural columns and stamps `updated_by = 'Procurement Officer'` (only on real change) and `updated_by_user_id = auth.uid()`.
8. **Constraint Check:** Inserting/updating status `'done'` or `custom_message` > 1,000 chars fails `CHECK` constraint (`23514`).

### 2.3 End-to-End & User Journey Testing (Manual Browser Verification)
*(Note: Sign in using real Supabase credentials `vendor@ffstock.internal` / `Factory2026!`—not dev 1-click presets—so JWT/RLS are exercised.)*
1. **15-Step Checklist Verification:** Confirm all 15 requested milestones appear in exact order (`Order Confirmed` .. `Sticker Order Status`), each with `Yes`, `No`, `Pending` + `Custom Message`.
2. **Persistence & Refresh:** Toggle `Order Confirmed` -> `Yes`, `Bottle Colour Approval` -> `No` with custom message `"Shade too dark, resending sample"`, hard-refresh browser, verify both persist with server-stamped `updated_by` and `updated_at`.
3. **Draft Preservation & Accordion Stability During Realtime Sync:** Start typing a custom message in Tab A and keep 2 orders expanded (including via `initialOrderId` navigation); toggle a step status in Tab B; verify Tab A refreshes Tab B's status without collapsing Tab A's expanded orders or wiping Tab A's active unsaved input draft.
4. **Error Rollback:** Simulate offline mode (`DevTools -> Offline`), click `Yes`, verify UI rolls back to previous status, shows toast error, and retains unsaved `draftMessage`.
5. **Cross-Navigation & Completed Read-Only:** Click `Follow Up` inside `OrdersView` and `GlobalSearchModal` -> lands on `FollowUpView` with that order expanded; toggle `Include Completed` -> completed orders display strictly in read-only mode; click `View BOM` -> active goes to `OrdersView`, completed goes to `OrderHistoryView`.
6. **Responsive & Accessibility Audit:** Check layout at `375px` (mobile), `768px` (tablet), `1024px` (`lg`), `1280px` (`xl`), and `1536px+` (`2xl`) desktop header overflow checks with all 9 tabs; keyboard-tab through `Yes`/`No`/`Pending` radiogroup and custom message fields; verify `@media print` sheet (confirming offline banner and active `Toast` notifications stay hidden).

### 2.4 Regression Testing
- Re-run full `npm run check` (`typecheck && lint && test && build`) -> exit code `0`.
- Smoke-test `OrdersView` (create order, BOM edit, duplicate `+`), `VendorPendingView`, and `OrderHistoryView` (repeat order) to verify the `AFTER INSERT ON production_orders` trigger adds zero regressions.

---

## 3. Bug Severity & Release Gate

| Severity | Definition | Release Gate |
|---|---|---|
| **S0** | Privilege escalation (`user_profiles`), RLS bypass allowing `anon`/`viewer`/archived-order writes, data loss, or order creation failure due to trigger | **Zero S0 allowed** |
| **S1** | Follow Up view fails to load, status/message fails to save, PostgREST truncates steps, or desktop nav overflows/breaks | **Zero S1 allowed** |
| **S2** | Filter edge case, CSV formatting glitch, or minor realtime flicker | Document or fix before release |
| **S3** | Minor alignment/spacing polish | Document as known issue if deferred |
