# IMPLEMENTATION_PLAN_FINAL.md — Order Follow Up Module & Baseline Remediation (Archived 2026-12-01)

> Preserved as historical reference for the completed 2026-12-01 `2d6c71d` Order Follow Up & RBAC Hardening initiative prior to the 2026-12-04 Unified Orders Workspace Consolidation.

**Status:** EXECUTED (`2d6c71d` on `main`)  
**Baseline Commit:** `e4e7ff4` (`main`) + local `scripts/` modifications preserved  
**Authoritative Planning Reference:** [docs/07-implementation-roadmap.md](../../07-implementation-roadmap.md) & [docs/FOLLOW_UP_AUDIT_REPORT.md](../../FOLLOW_UP_AUDIT_REPORT.md) (pre-audit baseline preserved in [docs/archive/original-follow-up-plan/](../original-follow-up-plan/))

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
3. **Repository & UI Findings:**
   - `src/views/AccessDeniedView.tsx` defines exhaustive `VIEW_NAMES: Record<View, string>`.
   - `src/lib/auth.tsx` lacked `is_active === false` UI downgrade and emitted `42501` warnings on fallback `user_profiles.upsert`.
   - `src/lib/utils.ts` `getErrorMessage` checked numeric `code === 42501` instead of also matching string `'42501'` and lacked Follow Up `PGRST205` guidance.
   - `src/components/AppShell.tsx` header needed `min-w-0 flex-1 justify-end` and desktop breakpoint tightening for 9 tabs inside `max-w-7xl`, plus `print:hidden` on offline banner and `ToastContainer`.

---

## 2. Execution Status & Verification Gates

| Task | Scope | Verification Result | Status |
|---|---|---|---|
| **FU-00** | Baseline TS & ESLint remediation | `tsc`: 0 errors, `lint`: 0 errors, `vendorPendingGrouping.test.ts`: 6/6 passed | COMPLETED |
| **FU-01** | DB migration & `setup.sql` | Authored `20261130000000_add_order_follow_ups.sql` & Part 29 of `setup.sql` | COMPLETED (SQL Authored) |
| **FU-02** | Types, `AccessDeniedView`, RBAC & `auth.test.ts` | `auth.test.ts`: 22/22 passed; `tsc`: 0 errors | COMPLETED |
| **FU-03** | Chunked query layer & `getErrorMessage` mapping | `follow-up.test.ts`: 12/12 passed; `utils.test.ts`: 27/27 passed | COMPLETED |
| **FU-04** | Pure Follow-Up domain logic & tests | `followUpUtils.test.ts`: 12/12 passed | COMPLETED |
| **FU-05** | Follow Up UI components & main container | `tsc`: 0 errors; `lint`: 0 errors | COMPLETED |
| **FU-06** | App routing, AppShell 9-tab fit, Toast & cross-view links | `npm run check` passed cleanly | COMPLETED |
| **FU-07** | Full quality gate & bundle size check | `npm run check` exit `0` (13 files / 155 tests passed) | COMPLETED (Automated Gate) |
