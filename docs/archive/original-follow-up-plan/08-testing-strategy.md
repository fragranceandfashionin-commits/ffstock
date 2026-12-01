# 08. Testing and Quality Assurance Strategy

## 1. Baseline Status (Pre-Implementation)

Observed during Gate 1 discovery:
- `npm run test` (`vitest run`): **PASS** — 11 test files, 127 tests passing (`2.24s`).
- `npm run build` (`vite build`): **PASS** — `dist/` built cleanly (`6.96s`).
- `npm run typecheck`: **FAIL (9 pre-existing errors)** in `src/views/VendorPendingView.tsx:50` and `src/views/vendor-pending/__tests__/vendorPendingGrouping.test.ts`.
- `npm run lint`: **FAIL (4 pre-existing errors, 6 warnings)** in the same two files + 3 fast-refresh warnings files.

*(All new Follow Up code must introduce **zero** TypeScript errors and **zero** ESLint errors/warnings.)*

---

## 2. Multi-Layer Testing Matrix

### 2.1 Unit Testing (Vitest)
- **`src/lib/__tests__/auth.test.ts` (Extend existing):**
  - Add `'follow-up'` to `allViews`.
  - Verify `canAccessView` returns `true` for `admin`, `viewer`, `vendor_manager`, `dispatch_manager` and `false` for `inward_manager` and `*_operator` roles.
  - Verify `canPerformAction(..., 'manage_follow_ups')` returns `true` ONLY for `admin` and `vendor_manager`, and `false` for all other 8 roles.
- **`src/views/follow-up/__tests__/followUpUtils.test.ts` (New):**
  - `sortFollowUpSteps`: sorts `1..15` deterministically regardless of DB return order.
  - `groupStepsByPhase`: preserves all 4 phases and exact step membership.
  - `computeOrderFollowUpStats`: computes `yesCount`, `noCount`, `pendingCount`, `completionPct`, `isConfirmed` (`order_confirmed === 'yes'`), `isBlocked` (`noCount > 0`).
  - `filterFollowUpOrders`: matches order number, client name/company, product name, `custom_message` text, readiness buckets (`unconfirmed`, `blocked`, `pending`, `ready`), and specific step filter.
  - `buildWhatsAppFollowUpMessage`: formats order summary + `No`/`Pending` items + custom messages safely with no undefined/null leaks.
  - `buildFollowUpCsvRows`: exports all 15 steps and custom messages cleanly for RFC 4180 CSV.
- **`src/lib/__tests__/follow-up.test.ts` (New):**
  - Tests `updateFollowUpStep` message trimming / empty-to-null normalization and `fetchOrdersWithFollowUps` query invocation using mocked `supabase` (matching `src/lib/__tests__/vendor-portal.test.ts`).

### 2.2 Integration Testing (Supabase SQL & Auth Boundary)
Verify directly against Supabase test/staging environment after running `20261130000000_add_order_follow_ups.sql`:
1. Creating a new `production_order` via `create_production_order_with_allocations` automatically inserts 15 `order_follow_up_steps` rows in `'pending'` status.
2. Calling `repeat_production_order` creates a new order with 15 fresh `'pending'` steps (does **not** inherit `'yes'` or old `custom_message` from the source order).
3. Calling `init_order_follow_up(existing_order_id)` twice is idempotent (row count stays 15).
4. Attempting `UPDATE order_follow_up_steps` as `anon` or authenticated `viewer` fails with permission/RLS error; `vendor_manager` and `admin` succeed and `updated_at` + `updated_by_user_id` update automatically.
5. Inserting invalid status (`'done'`) or `custom_message` > 1000 chars fails `CHECK` constraint.

### 2.3 End-to-End & User Journey Testing (Manual / Browser Verification)
1. **15-Step Checklist Verification:** Confirm all 15 requested milestones appear in exact order (`Order Confirmed`, `Box Keyline Received`, `Send Box Keyline to Party`, `Box Design Received`, `Box Order Status`, `Bottle Order Status`, `Bottle Colour Approval`, `Bottle Colour Order Status`, `Bottle Design Status`, `Bottle Printing (+Positive)`, `Bottle Printing Status`, `Cap Status`, `Card Design Status`, `Card Order Status`, `Sticker Order Status`), each with `Yes`, `No`, `Pending` + `Custom Message`.
2. **Persistence & Refresh:** Toggle `Order Confirmed` -> `Yes`, `Bottle Colour Approval` -> `No` with custom message `"Shade too dark, resending sample"`, reload browser, verify both persist.
3. **Draft Preservation During Realtime Sync:** Start typing a custom message in Tab A; toggle a step status in Tab B; verify Tab A refreshes Tab B's status without wiping out Tab A's active unsaved input draft.
4. **Error Rollback:** Simulate offline mode (`navigator.onLine = false` or network block), click `Yes`, verify UI rolls back to previous status and shows toast error.
5. **Cross-Navigation:** Click `Follow Up` button inside `OrdersView` for a specific order -> lands on `FollowUpView` with that exact order expanded.
6. **Responsive & Accessibility Audit:** Check layout at `375px` (iPhone SE), `768px` (iPad), `1024px` (`lg` desktop header overflow check), and `1440px` desktop; keyboard-tab through `Yes`/`No`/`Pending` radiogroup and custom message fields.

### 2.4 Regression Testing
- Re-run all 11 existing Vitest suites (127 tests).
- Smoke-test `OrdersView` (create order, BOM edit, duplicate `+`), `VendorPendingView`, and `OrderHistoryView` (repeat order) to verify the `AFTER INSERT ON production_orders` trigger adds zero regressions.

---

## 3. Bug Severity & Release Gate

| Severity | Definition | Release Gate |
|---|---|---|
| **S0** | RLS bypass allowing `anon`/`viewer` writes, data loss, or order creation failure due to trigger | **Zero S0 allowed** |
| **S1** | Follow Up view fails to load, status/message fails to save, or desktop nav overflows/breaks | **Zero S1 allowed** |
| **S2** | Filter edge case, CSV formatting glitch, or minor realtime flicker | Document or fix before release |
| **S3** | Minor alignment/spacing polish | Document as known issue if deferred |
