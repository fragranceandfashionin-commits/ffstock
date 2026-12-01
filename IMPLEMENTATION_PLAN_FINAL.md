# IMPLEMENTATION_PLAN_FINAL.md — Order Follow Up Module & Baseline Remediation

**Status:** EXECUTED (Code, SQL Migration, Automated Tests & Production Build Complete; Live Supabase Migration & Vercel Deploy Pending External Access)  
**Baseline Commit:** `e4e7ff4` (`main`) + local `scripts/` modifications preserved  
**Authoritative Planning Reference:** [docs/07-implementation-roadmap.md](docs/07-implementation-roadmap.md) & [docs/FOLLOW_UP_AUDIT_REPORT.md](docs/FOLLOW_UP_AUDIT_REPORT.md) (pre-audit baseline preserved in [docs/archive/original-follow-up-plan/](docs/archive/original-follow-up-plan/))

---

## 1. Independent Technical Audit Summary

Inspection of the codebase (`package.json`, `src/`, `supabase/`, `scripts/`) confirmed:

1. **Pre-Implementation Baseline:**
   - `npm run typecheck`: **9 pre-existing errors** in `src/views/VendorPendingView.tsx` and `src/views/vendor-pending/__tests__/vendorPendingGrouping.test.ts`.
   - `npm run lint`: **4 pre-existing errors** and **6 pre-existing warnings**.
   - `npm run test`: **11 test files, 127 tests passing** (`vitest` running in `environment: 'node'`).
   - `npm run build`: Passed cleanly.
2. **Database & Security Findings:**
   - `supabase/migrations/20260922000000_implement_factory_rbac_and_ledger_protection.sql` left `user_profiles` writable by any `authenticated` user (`admin_manage_user_profiles`), allowing self-promotion.
   - `supabase_realtime` did not include `production_orders` or `order_follow_up_steps`.
   - `scripts/backup.js` authenticates with `VITE_SUPABASE_ANON_KEY` and has pre-existing uncommitted local edits adding `user_profiles` — preserved untouched during `FU-00`–`FU-08` and scoped for `FU-09` post-deploy.
3. **Repository & UI Findings:**
   - `src/views/AccessDeniedView.tsx` defines exhaustive `VIEW_NAMES: Record<View, string>`.
   - `src/lib/auth.tsx` lacked `is_active === false` UI downgrade and emitted `42501` warnings on fallback `user_profiles.upsert`.
   - `src/lib/utils.ts` `getErrorMessage` checked numeric `code === 42501` instead of also matching string `'42501'` and lacked Follow Up `PGRST205` guidance.
   - `src/components/AppShell.tsx` header needed `min-w-0 flex-1 justify-end` and desktop breakpoint tightening for 9 tabs inside `max-w-7xl`, plus `print:hidden` on offline banner and `ToastContainer`.

---

## 2. Corrections & Refinements Applied

1. **Database & Security (`supabase/migrations/20261130000000_add_order_follow_ups.sql` & `supabase/setup.sql`):**
   - Added `SECURITY DEFINER` `get_my_user_role()` and `is_follow_up_editor()` helpers (`REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO authenticated`).
   - Hardened `user_profiles`: revoked `anon` writes and restricted `INSERT`/`UPDATE`/`DELETE` to `get_my_user_role() = 'admin'`.
   - Created `follow_up_stages` (15 canonical steps seeded idempotently) and `order_follow_up_steps` with 3 indexes (`(order_id, sort_order)`, `(status)`, `(step_key, status)`).
   - Hardened `update_order_follow_up_step_audit()` (`BEFORE UPDATE`, `SECURITY DEFINER SET search_path = public`) to lock structural columns, normalize blank `custom_message` to `NULL`, resolve `updated_by` server-side, handle `auth.uid() IS NULL` SQL edits cleanly, and reset audit fields on metadata-only updates.
   - Revoked direct `INSERT` and `DELETE` on `order_follow_up_steps` from `anon` and `authenticated`; provisioned steps exclusively via `AFTER INSERT OR UPDATE OF status` trigger (`trg_production_order_init_follow_up`) and `SECURITY DEFINER` `init_order_follow_up(uuid)` (enforcing `is_follow_up_editor()` + active parent order for direct client calls).
   - Restricted `order_follow_up_steps` `UPDATE` RLS (`USING` and `WITH CHECK`) to `is_follow_up_editor()` AND active parent order (`planning` / `in_progress`).
   - Added `order_follow_up_steps` and `production_orders` to `supabase_realtime` inside a guarded `DO $$` block.
2. **Types, RBAC, Queries & Domain Logic:**
   - Added `'follow-up'` to `View` (`src/lib/types.ts`), `'manage_follow_ups'` and `resolveEffectiveUserProfile()` (`src/lib/types/auth.ts`), Follow Up DB types (`src/lib/types/database.ts`), `VIEW_NAMES['follow-up']` (`src/views/AccessDeniedView.tsx`), and RBAC rules (`src/lib/auth.tsx`).
   - Added `PGRST205` Follow Up mapping and string `'42501'` handling in `src/lib/utils.ts`.
   - Implemented `src/lib/queries/follow-up.ts` with separated active + capped-archive (`.limit(100)`) + conditional `pinnedOrderId` `.maybeSingle()` + `40`-order step chunking + dual-cause `PGRST116`/`42501` error mapping.
   - Implemented pure helpers in `src/views/follow-up/followUpUtils.ts` (4-phase + dynamic grouping, active-only KPIs, search/client/readiness/step filters, WhatsApp builder, Excel formula-safe CSV export).
3. **UI, Concurrency & Navigation:**
   - Built `FollowUpStepRow.tsx` (with `lastSyncedSavedRef`-backed draft isolation, `Promise<boolean>` save contract, `Escape` + `skipNextBlurSaveRef`, WCAG AA `Pending` badge, null-safe audit footer), `FollowUpOrderCard.tsx`, `QuickCreateOrderModal.tsx`, and `FollowUpView.tsx` (with `loadSeqRef`, `activeNonSilentLoadsRef`, `inFlightMutationsRef`/`pendingSilentReloadRef`, field-scoped `stepFieldSeqRef`, debounced Realtime, and static `print:block` sibling print sheet).
   - Wired `App.tsx` (lazy-load + `navSeq`), `AppShell.tsx` (9-tab desktop fit + `print:hidden` offline banner), `Toast.tsx` (`print:hidden`), `OrdersView.tsx` (`Follow Up` button), and `GlobalSearchModal.tsx` (compact `Follow Up` action).

---

## 3. Execution Status & Verification Gates

| Task | Scope | Verification Result | Status |
|---|---|---|---|
| **FU-00** | Baseline TS & ESLint remediation | `tsc`: 0 errors, `lint`: 0 errors, `vendorPendingGrouping.test.ts`: 6/6 passed | COMPLETED |
| **FU-01** | DB migration & `setup.sql` | Authored `20261130000000_add_order_follow_ups.sql` & Part 29 of `setup.sql` (live Supabase SQL apply pending external dashboard access) | COMPLETED (SQL Authored; Live Apply in FU-08) |
| **FU-02** | Types, `AccessDeniedView`, RBAC & `auth.test.ts` | `auth.test.ts`: 22/22 passed; `tsc`: 0 errors | COMPLETED |
| **FU-03** | Chunked query layer & `getErrorMessage` mapping | `follow-up.test.ts`: 12/12 passed; `utils.test.ts`: 27/27 passed | COMPLETED |
| **FU-04** | Pure Follow-Up domain logic & tests | `followUpUtils.test.ts`: 12/12 passed | COMPLETED |
| **FU-05** | Follow Up UI components & main container | `tsc`: 0 errors; `lint`: 0 errors | COMPLETED |
| **FU-06** | App routing, AppShell 9-tab fit, Toast & cross-view links | `npm run check` passed cleanly | COMPLETED |
| **FU-07** | Full quality gate & bundle size check | `npm run check` exit `0` (13 files / 155 tests passed; `FollowUpView` chunk `41.90 kB` <= `45 kB`); `scripts/` untouched | COMPLETED (Automated Gate; Manual Live Browser E2E Pending FU-08) |
| **FU-08** | Production DB migration, Vercel deploy & live smoke test | Requires Supabase SQL Editor & Vercel credentials | BLOCKED (External Credentials Required) |
| **FU-09** | Post-deploy monitoring & `scripts/backup.js` scope extension | Deferred until after `FU-08` | NOT STARTED |
