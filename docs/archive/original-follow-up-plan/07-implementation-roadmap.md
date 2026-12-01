# 07. Implementation Breakdown and Execution Roadmap

## 1. Workstream & Dependency Overview

```mermaid
flowchart LR
    T1["FU-01: DB Schema & Migration"] --> T2["FU-02: Types & Auth RBAC"]
    T2 --> T3["FU-03: Query Layer & Error Mapping"]
    T3 --> T4["FU-04: Pure Follow-Up Utils & Tests"]
    T3 --> T5["FU-05: FollowUpView & Subcomponents"]
    T4 --> T5
    T5 --> T6["FU-06: AppShell Nav, Routing & Cross-Links"]
    T6 --> T7["FU-07: Quality Gate, Typecheck & Build"]
    T7 --> T8["FU-08: Staging/Prod DB Apply & Smoke Test"]
```

*(Note: Task `FU-00` addresses pre-existing typecheck/lint errors discovered in Audit Gate 1 if the team chooses to restore green `npm run check` prior to release; see `docs/10-risks-and-open-decisions.md`.)*

---

## 2. Prioritized Implementation Backlog

### Task `FU-01` — Database Schema, Seed Catalog, Triggers & RLS (`Database` Workstream)
- **Requirements:** `REQ-FU-002`, `REQ-FU-003`, `REQ-FU-004`, `REQ-FU-005`
- **Objective:** Create idempotent PostgreSQL tables, 15-step seed data, audit triggers, auto-seed trigger, backfill, and RLS policies.
- **Files Affected:**
  - `supabase/migrations/20261130000000_add_order_follow_ups.sql` (new)
  - `supabase/setup.sql` (append idempotently)
- **Dependencies:** None (must execute first in target Supabase before UI deployment).
- **Implementation Steps:**
  1. Create `follow_up_stages` and seed all 15 canonical steps (`ON CONFLICT (step_key) DO UPDATE`).
  2. Create `order_follow_up_steps` with `UNIQUE (order_id, step_key)`, status `CHECK ('yes','no','pending')`, `custom_message` length check, and indexes.
  3. Create `update_order_follow_up_step_audit()` `BEFORE UPDATE` trigger and `init_order_follow_up(uuid)` `SECURITY INVOKER` RPC.
  4. Attach `AFTER INSERT ON production_orders` trigger to auto-call `init_order_follow_up`.
  5. Backfill all existing non-cancelled `production_orders`.
  6. Enable RLS, grant `SELECT` to `authenticated, anon`, revoke `anon` mutations, restrict `INSERT/UPDATE/DELETE` to `authenticated` (`admin` or `vendor_manager`).
  7. Add `order_follow_up_steps` to `supabase_realtime` publication.
- **Acceptance Criteria:** Re-running migration twice produces zero errors and still 15 rows per order; `anon` write fails with `42501`; `viewer` write fails RLS; new `production_orders` row automatically gets 15 `pending` steps.
- **Required Tests:** SQL idempotency + RLS role test in Supabase SQL Editor.
- **Risk Level:** Medium (DB schema + trigger on `production_orders`).
- **Completion Definition:** Migration applied cleanly on dev/staging Supabase and verified via SQL checks.

---

### Task `FU-02` — TypeScript Types & RBAC Rules (`Authentication` Workstream)
- **Requirements:** `REQ-FU-001`, `REQ-FU-005`
- **Objective:** Register `'follow-up'` view, `'manage_follow_ups'` auth action, and database row types.
- **Files Affected:**
  - `src/lib/types.ts`
  - `src/lib/types/auth.ts`
  - `src/lib/types/database.ts`
  - `src/lib/auth.tsx`
- **Dependencies:** `FU-01` schema finalized.
- **Implementation Steps:**
  1. Add `'follow-up'` to `View` in `src/lib/types.ts`.
  2. Add `'manage_follow_ups'` to `AuthAction` in `src/lib/types/auth.ts`.
  3. Add `FollowUpStatus`, `FollowUpPartyType`, `FollowUpStage`, `OrderFollowUpStep`, `ProductionOrderWithFollowUp` to `src/lib/types/database.ts`.
  4. Update `canAccessView` (`vendor_manager`, `dispatch_manager`, `admin`, `viewer`) and `canPerformAction` (`manage_follow_ups` -> `admin`, `vendor_manager`) in `src/lib/auth.tsx`.
- **Acceptance Criteria:** Strict TypeScript types compile; unauthorized roles cannot access `'follow-up'` or perform `'manage_follow_ups'`.
- **Required Tests:** Expand `src/lib/__tests__/auth.test.ts` to cover `'follow-up'` in `allViews` and `'manage_follow_ups'` for all 10 roles.
- **Risk Level:** Low.
- **Completion Definition:** Updated `auth.test.ts` passes 100%.

---

### Task `FU-03` — Follow-Up Query Layer & Error Mapping (`Backend` / Client Data Workstream)
- **Requirements:** `REQ-FU-002`, `REQ-FU-003`, `REQ-FU-004`, `REQ-FU-011`
- **Objective:** Implement typed Supabase query and mutation functions with caching and user-friendly migration error messages.
- **Files Affected:**
  - `src/lib/queries/follow-up.ts` (new)
  - `src/lib/queries/index.ts`
  - `src/lib/utils.ts`
- **Dependencies:** `FU-02`.
- **Implementation Steps:**
  1. Implement `fetchFollowUpStages`, `fetchOrdersWithFollowUps`, `initOrderFollowUp`, `updateFollowUpStep`.
  2. Export from `src/lib/queries/index.ts`.
  3. Update `getErrorMessage` in `src/lib/utils.ts` to detect missing `order_follow_up_steps` / `follow_up_stages` (`PGRST205`).
- **Acceptance Criteria:** All functions handle PostgREST errors cleanly, trim/null-normalize `custom_message`, and return strongly typed data.
- **Required Tests:** Unit tests mocking Supabase client in `src/lib/__tests__/follow-up.test.ts` (following `vendor-portal.test.ts` pattern).
- **Risk Level:** Low.
- **Completion Definition:** Query unit tests pass with 0 TS errors in modified files.

---

### Task `FU-04` — Pure Follow-Up Domain Logic (`Backend` / `Quality` Workstream)
- **Requirements:** `REQ-FU-006`, `REQ-FU-007`, `REQ-FU-010`, `REQ-FU-012`
- **Objective:** Extract pure functions for sorting, phase grouping, KPI aggregation, filtering, WhatsApp summary generation, and CSV row mapping.
- **Files Affected:**
  - `src/views/follow-up/followUpUtils.ts` (new)
  - `src/views/follow-up/__tests__/followUpUtils.test.ts` (new)
- **Dependencies:** `FU-02`.
- **Implementation Steps:**
  1. Implement `sortFollowUpSteps`, `groupStepsByPhase`, `computeOrderFollowUpStats` (`yesCount`, `noCount`, `pendingCount`, `isConfirmed`, `isFullyReady`, `completionPct`).
  2. Implement `computeGlobalFollowUpKpis` across orders.
  3. Implement `filterFollowUpOrders` (search query including `custom_message`, client, readiness filter, specific stalled step filter).
  4. Implement `buildWhatsAppFollowUpMessage` and `buildFollowUpCsvRows`.
- **Acceptance Criteria:** Pure functions are deterministic, null-safe, and handle empty or partial step lists gracefully.
- **Required Tests:** Comprehensive Vitest suite (`followUpUtils.test.ts`) covering all edge cases.
- **Risk Level:** Low.
- **Completion Definition:** All `followUpUtils.test.ts` assertions pass.

---

### Task `FU-05` — FollowUpView UI & Subcomponents (`Frontend` Workstream)
- **Requirements:** `REQ-FU-003`, `REQ-FU-004`, `REQ-FU-006`, `REQ-FU-007`, `REQ-FU-008`, `REQ-FU-010`, `REQ-FU-011`, `REQ-FU-012`, `REQ-FU-013`
- **Objective:** Build the responsive, accessible Follow Up workspace reusing `ffstock` UI primitives.
- **Files Affected:**
  - `src/views/FollowUpView.tsx` (new)
  - `src/views/follow-up/FollowUpOrderCard.tsx` (new)
  - `src/views/follow-up/FollowUpStepRow.tsx` (new)
- **Dependencies:** `FU-03`, `FU-04`.
- **Implementation Steps:**
  1. Build `FollowUpStepRow.tsx`: label, party badge, 3-button `Yes`/`No`/`Pending` radiogroup, inline `Custom Message` input with draft preservation, blur/Enter/button save, dirty/saving/saved indicator, and `updated_by` / `updated_at` footer.
  2. Build `FollowUpOrderCard.tsx`: collapsible card with PO/client/product/qty/due-date metadata, `Order Confirmed` status pill, `X/15 Yes` progress bar, `No` alert badge, unconfirmed notice banner, WhatsApp/Copy/View BOM buttons, and 4 phase groups.
  3. Build `FollowUpView.tsx`: `PageHeader`, 4 KPI cards, filter/search bar, Quick Create Order modal (reusing `createProductionOrder`), CSV export (`downloadCSV`), debounced Realtime subscription on `order_follow_up_steps` and `production_orders`, and `initialOrderId` auto-expansion.
- **Acceptance Criteria:** All 15 steps render in exact sequence; `Yes`/`No`/`Pending` and `Custom Message` persist across reloads; read-only users cannot mutate; responsive on mobile (`375px`) and desktop (`1280px+`).
- **Required Tests:** Manual E2E & responsive layout checklist + build verification.
- **Risk Level:** Medium (UI complexity, Realtime draft preservation).
- **Completion Definition:** All P0 and P1 UI acceptance criteria verified in dev server.

---

### Task `FU-06` — Shell Navigation, App Routing & Cross-View Integration (`Frontend` / `Integrations` Workstream)
- **Requirements:** `REQ-FU-001`, `REQ-FU-009`
- **Objective:** Wire `FollowUpView` into `App.tsx`, `AppShell.tsx`, `OrdersView.tsx`, and `GlobalSearchModal.tsx`.
- **Files Affected:**
  - `src/App.tsx`
  - `src/components/AppShell.tsx`
  - `src/views/OrdersView.tsx` (minimal button addition in order card header)
  - `src/components/GlobalSearchModal.tsx` (optional `"Follow Up"` secondary action on order search results)
- **Dependencies:** `FU-05`.
- **Implementation Steps:**
  1. Lazy-load `FollowUpView` in `src/App.tsx` and render when `view === 'follow-up'` with `initialOrderId`, `initialClientId`, and `onViewChange`.
  2. Add `Follow Up` (`ListChecks` icon) to `ALL_NAV_ITEMS` in `src/components/AppShell.tsx`; check desktop header fit across `lg` (`1024px`) and `xl` (`1280px`).
  3. Add `"Follow Up"` quick-jump button on each order card in `OrdersView.tsx`.
- **Acceptance Criteria:** Navigating via tab, mobile drawer, mobile bottom bar, or `OrdersView` opens the exact order expanded in `FollowUpView` without breaking existing navigation or header layout.
- **Required Tests:** Regression check on `AppShell` nav width + `OrdersView` existing tests.
- **Risk Level:** Low-Medium (touching `OrdersView.tsx` requires careful diff review to avoid regression).
- **Completion Definition:** Clean navigation between `Orders`, `Follow Up`, and `Vendor Pending`.

---

### Task `FU-07` — Quality Assurance, Pre-existing Lint/Type Check & Build Verification (`Quality` Workstream)
- **Requirements:** All P0/P1 requirements + Section 7 Release Rules
- **Objective:** Run full automated verification suite (`vitest`, `eslint`, `tsc`, `vite build`).
- **Files Affected:** Any test or view fixes required for Follow Up (and optionally `FU-00` if approved to fix pre-existing `VendorPendingView.tsx` / `vendorPendingGrouping.test.ts` errors).
- **Dependencies:** `FU-06`.
- **Implementation Steps:**
  1. Run `npm run test` (verify all 11 existing test files + 2 new Follow Up test files pass).
  2. Run `npx eslint` on all touched/new files (0 errors, 0 new warnings).
  3. Run `npm run typecheck` and `npm run build` (verify zero errors in all Follow Up code and clean production bundle).
- **Acceptance Criteria:** Zero new TS errors, zero new ESLint errors/warnings, 100% unit tests passing, `npm run build` succeeds.
- **Risk Level:** Low.

---

### Task `FU-08` — Database Deployment, Smoke Test & Operations Handover (`Operations` Workstream)
- **Requirements:** Section 8 & 9 Operational Readiness
- **Objective:** Apply migration in production Supabase, deploy Vercel build, execute smoke tests, and update backup script scope if needed.
- **Dependencies:** `FU-01`..`FU-07`.
- **Implementation Steps:**
  1. Execute `20261130000000_add_order_follow_ups.sql` in Supabase SQL Editor.
  2. Verify 15 rows seeded for existing active orders.
  3. Deploy `main` to Vercel and run production smoke test checklist (`docs/09-deployment-and-release.md`).
  4. Monitor Supabase logs & Vercel runtime for 24 hours.
- **Acceptance Criteria:** Smoke tests pass with `admin` and `vendor_manager` accounts; `viewer` blocked from writes; zero S0/S1 defects.
