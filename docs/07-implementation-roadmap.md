# 07. Implementation Breakdown and Execution Roadmap (Audited & Corrected)

> **Audit Status:** Independently audited and corrected against the repository baseline (`e4e7ff4` + local working tree). The original pre-audit version is preserved at [docs/archive/original-follow-up-plan/07-implementation-roadmap.md](archive/original-follow-up-plan/07-implementation-roadmap.md).

---

## 1. Dependency Graph, Critical Path & Parallelization Plan

```mermaid
flowchart LR
    FU00["FU-00: Baseline TS/Lint Remediation"] --> FU07["FU-07: Full Quality Gate (npm run check)"]
    FU01["FU-01: DB Schema, RBAC Hardening, Triggers & Realtime"] --> FU02["FU-02: Types, AccessDeniedView & Auth RBAC"]
    FU01 --> FU08["FU-08: DB Apply, Vercel Deploy & Smoke Test"]
    FU02 --> FU03["FU-03: Chunked Query Layer & PGRST205 Error Mapping"]
    FU02 --> FU04["FU-04: Pure Follow-Up Utils & Vitest Suite"]
    FU03 --> FU05["FU-05: FollowUpView, OrderCard & StepRow UI"]
    FU04 --> FU05
    FU05 --> FU06["FU-06: AppShell Nav, App Routing & Cross-View Links"]
    FU06 --> FU07
    FU07 --> FU08
    FU08 --> FU09["FU-09: Post-Deploy Monitoring & Backup Scope Update"]
```

### Critical Path & Parallel Execution Rules
- **True Critical Path (Sequential):** `FU-01` → `FU-02` → `FU-03` → `FU-05` → `FU-06` → `FU-07` → `FU-08` → `FU-09`.
- **Safe Parallel Tracks (No Shared-File Conflicts):**
  1. **`FU-00` (Pre-existing TS/Lint fixes)** touches only `src/views/VendorPendingView.tsx` and `src/views/vendor-pending/__tests__/vendorPendingGrouping.test.ts`; it can run in parallel with `FU-01` through `FU-06` and merges before `FU-07`.
  2. **`FU-04` (Pure Domain Logic)** creates only `src/views/follow-up/followUpUtils.ts` and `src/views/follow-up/__tests__/followUpUtils.test.ts`; once `FU-02` defines `OrderFollowUpStep` / `ProductionOrderWithFollowUp` types, **`FU-03` and `FU-04` execute safely in parallel**.
- **Must Remain Sequential:**
  - `FU-01` before `FU-08` (SQL migration must apply cleanly in Supabase before frontend deploys to Vercel).
  - `FU-02` before `FU-03` and `FU-04` (shared `src/lib/types/database.ts` contracts).
  - `FU-03` + `FU-04` before `FU-05` (`FollowUpView` consumes both query APIs and pure utils).
  - `FU-05` before `FU-06` (`App.tsx` lazy-imports `FollowUpView`).

---

## 2. Verified File-by-File Implementation Plan

| Path | Status | Intended Responsibility | Required Change | Dependencies | Regression Risk |
|---|---|---|---|---|---|
| `src/views/VendorPendingView.tsx` | **Existing (verified)** | Vendor pending procurement view | Remove unused `ProductionOrder` type import on line 50 (`FU-00`) | None | None |
| `src/views/vendor-pending/__tests__/vendorPendingGrouping.test.ts` | **Existing (verified)** | Vendor grouping unit tests | Fix all 5 `ProductionOrder` mocks (`updated_at` -> `completed_at: null`), `Client` mock (`contact` -> `preferences: null, status: 'active'`), all 7 `MaterialAllocation` mocks (`sort_order`, `received_at`, `remarks`, `created_at` across `alloc-1`..`alloc-5`, `alloc-general`, `alloc-named`), and replace the 3 `any` casts (`FU-00`) | None | Low (test-only) |
| `supabase/migrations/20261130000000_add_order_follow_ups.sql` | **New (proposed)** | Follow-up schema, seed, triggers, RLS, Realtime, `user_profiles` hardening | Create `get_my_user_role()`, `is_follow_up_editor()`, revoke `anon` writes on `user_profiles` and lock writes to `admin`, create `follow_up_stages` + 15 seeds, `order_follow_up_steps`, `SECURITY DEFINER` `BEFORE UPDATE` trigger (locks immutable columns, blocks metadata-only `updated_by` spoofing), `SECURITY DEFINER` `init_order_follow_up` (enforces `is_follow_up_editor()` + active order when `pg_trigger_depth() = 0 AND (auth.uid() IS NOT NULL OR COALESCE(auth.role(), '') IN ('authenticated', 'anon') OR session_user NOT IN ('postgres', 'supabase_admin'))`), `SECURITY DEFINER` `AFTER INSERT OR UPDATE OF status` `trg_production_order_init_follow_up()`, backfill, RLS (`INSERT` and `DELETE` revoked from `anon` and `authenticated`; `UPDATE` restricted to `is_follow_up_editor()` + active order), `supabase_realtime` for both tables | Existing `production_orders`, `user_profiles` | Medium (trigger on `production_orders`, `user_profiles` RLS) |
| `supabase/setup.sql` | **Existing (verified)** | Consolidated idempotent DB setup script | Append `20261130000000` DDL/policies/triggers idempotently | `FU-01` SQL | Low |
| `src/lib/types.ts` | **Existing (verified)** | Top-level `View` union (`line 1`) | Add `'follow-up'` to `View` | None | Low (requires `AccessDeniedView.tsx` update) |
| `src/lib/types/auth.ts` | **Existing (verified)** | `UserRole`, `ROLE_DEFINITIONS`, `AuthAction` (`lines 98-106`) | Add `'manage_follow_ups'` to `AuthAction` and export pure `resolveEffectiveUserProfile(profile)` helper | None | Low |
| `src/lib/types/database.ts` | **Existing (verified)** | Supabase table/relation TS types | Add `FollowUpStatus`, `FollowUpPartyType`, `FollowUpStage`, `OrderFollowUpStep`, `ProductionOrderWithFollowUp` | `FU-01` schema | None (additive) |
| `src/lib/auth.tsx` | **Existing (verified)** | `canAccessView` (`lines 59-79`), `canPerformAction` (`lines 81-105`), `loadProfile` (`lines 126-203`) | Permit `'follow-up'` for `admin`, `viewer`, `vendor_manager`, `dispatch_manager`; permit `'manage_follow_ups'` for `admin`, `vendor_manager`; apply `resolveEffectiveUserProfile` in `loadProfile` (downgrading `is_active === false` to `'viewer'`) and suppress expected string `'42501'` warning on fallback auto-repair upsert | `src/lib/types.ts`, `src/lib/types/auth.ts` | Low (verified by `auth.test.ts`) |
| `src/views/AccessDeniedView.tsx` | **Existing (verified)** | `VIEW_NAMES: Record<View, string>` (`lines 12-21`) | Add `'follow-up': 'Order Follow Up Tracking'` so exhaustive `Record<View, string>` compiles | `src/lib/types.ts` | None |
| `src/lib/__tests__/auth.test.ts` | **Existing (verified)** | RBAC unit tests (`20 tests`) | Add `'follow-up'` to `allViews`, test `canAccessView` across all 10 roles, add `'manage_follow_ups'` to `allActions` & assertions, and test `resolveEffectiveUserProfile` for `is_active: false` | `src/lib/auth.tsx`, `src/lib/types/auth.ts` | Low |
| `src/lib/queries/follow-up.ts` | **New (proposed)** | Follow-up data queries & mutations | Implement `fetchFollowUpStages`, separated active + capped-archive (`.limit(100)`) + conditional `pinnedOrderId` (`.maybeSingle()`) `fetchOrdersWithFollowUps` with 40-order step chunking, `initOrderFollowUp`, `updateFollowUpStep` (trim/null `custom_message`, map `PGRST116` and `'42501'` clearly) | `FU-02` types | Low |
| `src/lib/queries/index.ts` | **Existing (verified)** | Barrel exports (`lines 1-10`) | Add `export * from './follow-up';` | `follow-up.ts` | None |
| `src/lib/utils.ts` | **Existing (verified)** | Shared helpers & `getErrorMessage` (`lines 34-66`) | Add `PGRST205` branch for `order_follow_up_steps` / `follow_up_stages` and recognize string `'42501'` alongside numeric `42501` | None | Low |
| `src/lib/__tests__/utils.test.ts` | **Existing (verified)** | Utils unit tests (`25 tests`) | Add `getErrorMessage` tests for Follow Up `PGRST205` and string `'42501'` | `src/lib/utils.ts` | None |
| `src/lib/__tests__/follow-up.test.ts` | **New (proposed)** | Mocked Supabase query tests | Test `updateFollowUpStep` sanitization & `PGRST116`/`'42501'` handling, `fetchOrdersWithFollowUps` chunking (>40 orders), archive `.limit(100)` active-order isolation, `includeCancelled`, `pinnedOrderId` conditional query & deduplication, and error propagation | `follow-up.ts` | None |
| `src/views/follow-up/followUpUtils.ts` | **New (proposed)** | Pure sorting, grouping, KPIs, filters, WhatsApp & CSV helpers | Implement `sortFollowUpSteps`, `groupStepsByPhase` (4 canonical phases + dynamic append for any future `group_name`), `computeOrderFollowUpStats` (`steps.length > 0 && yesCount === steps.length`), `computeGlobalFollowUpKpis` (active `planning`/`in_progress` orders only), `filterFollowUpOrders`, `buildWhatsAppFollowUpMessage`, `buildFollowUpCsvRows` (with Excel formula-prefix neutralization across all text cells) | `FU-02` types | None |
| `src/views/follow-up/__tests__/followUpUtils.test.ts` | **New (proposed)** | Pure domain logic unit tests | Cover sorting, 4-phase grouping, active-only KPIs, search/step/readiness filters, WhatsApp & CSV formula-safe outputs | `followUpUtils.ts` | None |
| `src/views/follow-up/FollowUpStepRow.tsx` | **New (proposed)** | Single milestone row UI | Render step #, label, party badge, `role="radiogroup"` `Yes`/`No`/`Pending`, inline `Custom Message` with draft isolation (`!isFocused && !isDirty`) and `Promise<boolean>` `onMessageSave` normalizing `draftMessage` to trimmed value on `true`, Save/Escape/Enter/Blur, char count, null-safe audit footer | `FU-02`, `FU-04` | None |
| `src/views/follow-up/FollowUpOrderCard.tsx` | **New (proposed)** | Collapsible order card & 4-phase checklist | Render PO/client/product/qty/due-date header, `Order Confirmed` & status badges, `X/Y Yes` progress bar, unconfirmed banner, WhatsApp/Copy/View BOM (guarded by `canAccessView`)/Print buttons, read-only enforcement on archived orders | `FollowUpStepRow.tsx`, `followUpUtils.ts` | None |
| `src/views/FollowUpView.tsx` | **New (proposed)** | Main Follow Up view container | `PageHeader`, `<ErrorBanner />` + sibling Retry `<Button>`, 4 active-only KPI cards, search/client/readiness/step filters (Step Filter via `fetchFollowUpStages`; reset filters + set `hasInitializedExpansionRef = true` when `initialOrderId`/`navKey` triggers or Quick Order succeeds, and sync `selectedClientId` from `initialClientId` inside the same prioritized effect), `Include Completed/Cancelled` toggles, Quick Create Order modal (active `Client`s first, JS integer `total_qty >= 1` validation, Quick Create Client updating sorted `clients` state, decrementing `inFlightMutationsRef` before post-create `loadData(true)`), CSV export, React Fragment with `print:hidden` body + sibling static `print:block` `printOrder` (`afterprint` reset + `printTimerRef` cleanup), debounced Realtime (`order_follow_up_steps` + `production_orders`) with `activeNonSilentLoadsRef` (preventing stuck `loading` state), `loadSeqRef` + `inFlightMutationsRef`/`pendingSilentReloadRef` deferral draining via `loadDataRef.current(true)` (plus non-silent error isolation & superseded `loadData(false)` re-sync), `expandedOrderIds` preserved across silent reloads, field-scoped optimistic updates (commit merges only mutated field + audit columns; rollback restores only mutated scalar field), gated `initOrderFollowUp` | `FU-03`, `FU-04`, `FollowUpOrderCard.tsx` | None |
| `src/App.tsx` | **Existing (verified)** | Lazy-loaded view router (`lines 10-178`) | Lazy-import `FollowUpView`, track monotonic `navSeq` in `handleViewChange`, render for `view === 'follow-up'` passing `initialOrderId`, `initialClientId`, `navKey={navSeq}`, `onViewChange` | `FollowUpView.tsx` | Low |
| `src/components/AppShell.tsx` | **Existing (verified)** | Shell header, drawer, bottom bar (`lines 31-40`, `131-252`) | Insert `'follow-up'` (`shortLabel: 'Follow'`, `ListChecks`) after `orders`; add `print:hidden` on offline banner (`line 132`); add `lg:gap-2` on header row (`line 137`), `min-w-0 flex-1 justify-end` on right wrapper (`line 190`), `min-w-0 overflow-x-auto scrollbar-none` on `<nav>`, keep `"Live Ledger"` (`hidden sm:inline-flex lg:hidden`) & brand subtitle (`hidden sm:block lg:hidden`) hidden on `lg+`, hide `Ctrl K` below `xl` (`hidden xl:inline-flex`) and desktop `<nav>` tab icons (`hidden` / `lg:hidden` at `line 243`), compact `w-36 lg:w-24 xl:w-36 2xl:w-40` search & `lg:px-2 shrink-0` / `lg:max-w-[76px] xl:max-w-[115px] 2xl:max-w-[120px]` role badge, and `lg:px-1.5 xl:px-2` tabs so all 9 tabs fit completely visible at `1024px`, `1280px`, and `1536px+` (`2xl`) | `FU-02` | Medium (header fit at `1024px`, `1280px`, `1536px+`) |
| `src/components/Toast.tsx` | **Existing (verified)** | Global toast notifications (`line 100`) | Add `print:hidden` to `ToastContainer` wrapper (`line 100`) so active toasts never print over Follow-Up Sheets (`FU-06`) | None | None |
| `src/views/OrdersView.tsx` | **Existing (verified)** | Production orders & BOM matrix (`lines 1212-1255`) | Add `"Follow Up"` button in order header actions (`canAccessView('follow-up')`) | `FU-02` | Low |
| `src/components/GlobalSearchModal.tsx` | **Existing (verified)** | Omni-search modal (`lines 527-600`) | Add compact wrapping secondary `"Follow Up"` button (`e.stopPropagation()`) on `'order'` search results when `canAccessView('follow-up')` | `FU-02` | Low |
| `scripts/backup.js` | **Existing (locally modified)** | Manual/scheduled DB backup utility | **Untouched in `FU-00`..`FU-08`**; post-deploy (`FU-09`), add `follow_up_stages` and `order_follow_up_steps` (`optional: true`) to `TABLES` and `TABLE_DDL` while preserving local `user_profiles` edits | `FU-08` | Low (must preserve existing local diff) |

---

## 3. Corrected Engineering Execution Roadmap

### Phase 1: Foundation & Quality Baseline

#### Task `FU-00` — Remediate Pre-Existing Typecheck & ESLint Errors
- **Phase:** Foundation | **Module:** `VendorPending` Baseline
- **Priority:** P1 | **Severity if omitted:** HIGH (blocks green `npm run check` gate) | **Complexity:** Low | **Risk:** Low
- **Dependencies:** None (runs in parallel with `FU-01`–`FU-06`; must complete before `FU-07`).
- **Files Affected:**
  - `src/views/VendorPendingView.tsx` (existing)
  - `src/views/vendor-pending/__tests__/vendorPendingGrouping.test.ts` (existing)
- **Implementation Details:**
  1. Remove unused `ProductionOrder` import in `src/views/VendorPendingView.tsx:50`.
  2. Fix all TS object-literal mismatches in `src/views/vendor-pending/__tests__/vendorPendingGrouping.test.ts`: replace `updated_at` with `completed_at: null` on all 5 `ProductionOrder` mocks; remove `contact: null` and add `preferences: null, status: 'active'` on the `Client` mock (line 36); add missing `sort_order`, `received_at`, `remarks`, `created_at` on **all 7** `MaterialAllocation` mocks (`alloc-1` at line 12, `alloc-2` at line 53, `alloc-3` at line 84, `alloc-4` at line 115, `alloc-5` at line 145, `alloc-general` at line 210, `alloc-named` at line 222); and replace the 3 `any` casts (`order_id: ''` for falsy-order coverage, `vendor_id: null` directly since `string | null` is already valid).
- **Acceptance Criteria:** `npm run typecheck` returns 0 errors; `npm run lint` returns 0 errors; all 6 tests in `vendorPendingGrouping.test.ts` continue passing.
- **Testing Requirements:** Re-run `npx vitest run src/views/vendor-pending/__tests__/vendorPendingGrouping.test.ts`.
- **Verification:** `npm run typecheck && npm run lint` reports 0 errors on baseline codebase.

---

### Phase 2: Database & Security

#### Task `FU-01` — Database Schema, RBAC Hardening, Triggers, Backfill & Realtime
- **Phase:** Data & Backend + Authentication & Security | **Module:** Supabase PostgreSQL
- **Priority:** P0 | **Severity if omitted:** CRITICAL | **Complexity:** Medium | **Risk:** High
- **Dependencies:** None (must execute in Supabase before frontend deploy `FU-08`).
- **Files Affected:**
  - `supabase/migrations/20261130000000_add_order_follow_ups.sql` (new)
  - `supabase/setup.sql` (existing — append idempotently)
- **Implementation Details:**
  1. Create `SECURITY DEFINER` helpers `public.get_my_user_role()` and `public.is_follow_up_editor()` (checking `is_active = true` and `role IN ('admin', 'vendor_manager')`), revoking `PUBLIC` execute and granting to `authenticated`.
  2. Revoke `INSERT/UPDATE/DELETE` on `public.user_profiles` from `anon`, and replace permissive `"admin_manage_user_profiles"` policy with strict `admin`-only `INSERT`/`UPDATE`/`DELETE` policies using `public.get_my_user_role() = 'admin'`.
  3. Create `public.follow_up_stages` and seed all 15 canonical steps idempotently (`ON CONFLICT (step_key) DO UPDATE`).
  4. Create `public.order_follow_up_steps` with `UNIQUE (order_id, step_key)`, `status CHECK ('yes','no','pending')`, `custom_message` length check (`<= 1000`), and 3 indexes (`(order_id, sort_order)`, `(status)`, `(step_key, status)`).
  5. Create `update_order_follow_up_step_audit()` `BEFORE UPDATE` trigger (`SECURITY DEFINER SET search_path = public`): lock immutable columns (`id`, `order_id`, `step_key`, `label`, `group_name`, `sort_order`, `party_type`, `created_at`), normalize `custom_message := NULLIF(trim(NEW.custom_message), '')`; when `status` or `custom_message` changes, set `updated_at := now()`, `updated_by_user_id := auth.uid()`, and resolve `updated_by := COALESCE((SELECT NULLIF(trim(display_name), '') FROM public.user_profiles WHERE id = auth.uid() LIMIT 1), 'Authenticated Operator')` (or when `auth.uid()` is null, set `updated_by_user_id := NULL` and `updated_by := COALESCE(NULLIF(trim(CASE WHEN NEW.updated_by IS DISTINCT FROM OLD.updated_by THEN NEW.updated_by ELSE NULL END), ''), 'System SQL')`); otherwise reset `updated_at`/`updated_by`/`updated_by_user_id` to `OLD.*`.
  6. Create `init_order_follow_up(p_order_id uuid)` (`SECURITY DEFINER SET search_path = public`): **first** enforce `public.is_follow_up_editor()` (`SQLSTATE '42501'`) when `pg_trigger_depth() = 0 AND (auth.uid() IS NOT NULL OR COALESCE(auth.role(), '') IN ('authenticated', 'anon') OR session_user NOT IN ('postgres', 'supabase_admin'))` (note: inside `SECURITY DEFINER`, `current_user` is always the function owner `'postgres'`, so `auth.role()`/`session_user` must be checked instead of `current_user`), **second** validate `p_order_id` exists in `production_orders` and enforce `po.status IN ('planning', 'in_progress')` (`SQLSTATE '42501'` when called directly outside a trigger by a non-superuser/JWT session), then insert missing active stages with `updated_by = NULL`, `updated_by_user_id = NULL`, and `ON CONFLICT (order_id, step_key) DO NOTHING`. Restrict `EXECUTE` to `authenticated`.
  7. Create `trg_production_order_init_follow_up()` (`SECURITY DEFINER SET search_path = public`, `REVOKE ALL FROM PUBLIC`) + `AFTER INSERT OR UPDATE OF status ON public.production_orders` trigger `trg_init_order_follow_up` calling `init_order_follow_up(NEW.id)` when `(TG_OP = 'INSERT' AND NEW.status <> 'cancelled') OR (TG_OP = 'UPDATE' AND NEW.status IN ('planning', 'in_progress') AND OLD.status IS DISTINCT FROM NEW.status AND OLD.status IN ('cancelled', 'completed'))`, and backfill existing non-cancelled `production_orders`.
  8. Enable RLS on both tables: `GRANT SELECT` to `authenticated, anon`; revoke `INSERT` and `DELETE` on `order_follow_up_steps` from both `anon` and `authenticated` (no client `INSERT`/`DELETE` policies); revoke `UPDATE` from `anon` and `GRANT UPDATE` to `authenticated`; restrict `order_follow_up_steps` `UPDATE` (`USING` and `WITH CHECK`) to `public.is_follow_up_editor()` AND active parent order (`po.status IN ('planning', 'in_progress')`); restrict `follow_up_stages` mutations to `admin`.
  9. Add **both** `public.order_follow_up_steps` and `public.production_orders` to `supabase_realtime` inside a guarded `DO $$` block checking `pg_publication` and `pg_publication_tables`.
  10. Append idempotent SQL block to `supabase/setup.sql`.
- **Acceptance Criteria:** Re-running migration twice produces 0 errors and 15 steps per non-cancelled order; `viewer` `user_profiles` `UPDATE` affects 0 rows and `INSERT` fails (`42501`); `anon` write fails (`42501`); `vendor_manager` write on `completed` order affects 0 rows (`PGRST116`); `vendor_manager` spoofed `updated_by` (with or without status change) is blocked/overwritten by trigger; new/repeated `production_orders` row auto-gets 15 `pending` steps.
- **Testing Requirements:** Execute all 8 SQL integration & red-team checks in `docs/08-testing-strategy.md` §2.2.
- **Verification:** SQL verification queries in Supabase SQL Editor confirm 15 stages, 0 active orders with `<> 15` steps, 2 Realtime publication rows, and all RLS checks pass.

---

### Phase 3: Types, Auth & Data Layer

#### Task `FU-02` — TypeScript Types, AccessDeniedView Mapping & RBAC Rules
- **Phase:** Authentication & Security | **Module:** Types & Auth
- **Priority:** P0 | **Severity if omitted:** CRITICAL | **Complexity:** Low | **Risk:** Low
- **Dependencies:** `FU-01` schema finalized.
- **Files Affected:**
  - `src/lib/types.ts` (existing)
  - `src/lib/types/auth.ts` (existing)
  - `src/lib/types/database.ts` (existing)
  - `src/lib/auth.tsx` (existing)
  - `src/views/AccessDeniedView.tsx` (existing)
  - `src/lib/__tests__/auth.test.ts` (existing)
- **Implementation Details:**
  1. Add `'follow-up'` to `View` in `src/lib/types.ts`.
  2. Add `'manage_follow_ups'` to `AuthAction` and export pure `resolveEffectiveUserProfile(profile: UserProfile): UserProfile` in `src/lib/types/auth.ts` (downgrading `is_active === false` to `'viewer'`).
  3. Add `FollowUpStatus`, `FollowUpPartyType`, `FollowUpStage`, `OrderFollowUpStep`, `ProductionOrderWithFollowUp` to `src/lib/types/database.ts`.
  4. Update `canAccessView` (`admin`, `viewer`, `vendor_manager`, `dispatch_manager`) and `canPerformAction` (`manage_follow_ups` -> `admin`, `vendor_manager`) in `src/lib/auth.tsx`; apply `resolveEffectiveUserProfile` in `loadProfile` and suppress expected string `'42501'` console warnings (`upsertErr.code !== '42501'`) on fallback profile auto-repair upsert.
  5. Add `'follow-up': 'Order Follow Up Tracking'` to `VIEW_NAMES` in `src/views/AccessDeniedView.tsx`.
  6. Update `src/lib/__tests__/auth.test.ts` (`allViews`, `allActions`, role assertions for all 10 roles, and `resolveEffectiveUserProfile` unit tests).
- **Acceptance Criteria:** `AccessDeniedView.tsx` and `auth.tsx` compile cleanly; unauthorized roles cannot access `'follow-up'` or perform `'manage_follow_ups'`.
- **Testing Requirements:** `npx vitest run src/lib/__tests__/auth.test.ts`.
- **Verification:** `auth.test.ts` passes 100% and `npx tsc --noEmit` shows 0 errors in `src/lib/` and `AccessDeniedView.tsx`.

#### Task `FU-03` — Chunked Follow-Up Query Layer & PGRST205 Error Mapping
- **Phase:** Data & Backend | **Module:** Query Layer & Utils
- **Priority:** P0 | **Severity if omitted:** HIGH | **Complexity:** Medium | **Risk:** Low
- **Dependencies:** `FU-02`.
- **Files Affected:**
  - `src/lib/queries/follow-up.ts` (new)
  - `src/lib/queries/index.ts` (existing)
  - `src/lib/utils.ts` (existing)
  - `src/lib/__tests__/utils.test.ts` (existing)
  - `src/lib/__tests__/follow-up.test.ts` (new)
- **Implementation Details:**
  1. Implement `fetchFollowUpStages()` (cached with `CACHE_TTL.STAGES`), `fetchOrdersWithFollowUps(options?)` (query active `production_orders` `['planning', 'in_progress']` separately from optional `includeCompleted`/`includeCancelled` archive query capped at `.limit(100)`, and if `pinnedOrderId` is not already present fetch via `.eq('id', pinnedOrderId).maybeSingle()` so deleted pinned orders do not throw `PGRST116` and active deep-links avoid extra round-trips, merge & deduplicate by `id` sorted deterministically active-first `created_at DESC`, short-circuit returning `[]` on 0 orders without calling `.in('order_id', [])`, then fetch `order_follow_up_steps` in chunks of 40 order IDs ordered by `sort_order ASC` to prevent PostgREST `1000`-row truncation up to 25 stages and archive-cap active-order loss).
  2. Implement `initOrderFollowUp(orderId)` and `updateFollowUpStep(stepId, payload)` (rejects empty payloads where neither `status` nor `custom_message` is provided and trimmed messages `> 1000` chars; trims `custom_message`, normalizes `''` to `null`, does not send `updated_by`, and translates `PGRST116` 0-row RLS rejection and `'42501'` into actionable dual-cause messages covering archived orders and missing/inactive edit permissions).
  3. Re-export `./follow-up` from `src/lib/queries/index.ts`.
  4. Update `getErrorMessage` in `src/lib/utils.ts` to handle `PGRST205` mentioning `order_follow_up_steps` or `follow_up_stages` and string `'42501'`.
  5. Write mocked unit tests in `src/lib/__tests__/follow-up.test.ts` (including chunking > 40 orders, active-order preservation under `.limit(100)`, `includeCancelled`, `pinnedOrderId` conditional query, deduplication & missing-order `null` handling, `PGRST116`/`'42501'` translation, and whitespace-only message normalization) and add `PGRST205` Follow Up + `'42501'` tests in `src/lib/__tests__/utils.test.ts`.
- **Acceptance Criteria:** Query functions handle PostgREST errors cleanly, chunk step fetches at <= 40 orders/batch, normalize `custom_message`, and pass all unit tests.
- **Testing Requirements:** `npx vitest run src/lib/__tests__/follow-up.test.ts src/lib/__tests__/utils.test.ts`.
- **Verification:** Both test files pass 100% with 0 TS/ESLint issues.

---

### Phase 4: Domain Logic

#### Task `FU-04` — Pure Follow-Up Domain Logic & Vitest Suite
- **Phase:** Core Functionality | **Module:** Follow-Up Domain Utils
- **Priority:** P1 | **Severity if omitted:** MEDIUM | **Complexity:** Low | **Risk:** Low
- **Dependencies:** `FU-02` (runs in parallel with `FU-03`).
- **Files Affected:**
  - `src/views/follow-up/followUpUtils.ts` (new)
  - `src/views/follow-up/__tests__/followUpUtils.test.ts` (new)
- **Implementation Details:**
  1. Implement `sortFollowUpSteps`, `groupStepsByPhase` (grouping by the 4 canonical `group_name` keys from `follow_up_stages`: `'Order & Box Keyline'`, `'Box & Bottle Orders'`, `'Bottle Colour & Printing'`, `'Caps, Cards & Stickers'`, plus dynamically appending any future `group_name` buckets so extra DB stages never drop), `computeOrderFollowUpStats` (`yesCount`, `noCount`, `pendingCount`, `totalSteps`, `isConfirmed`, `isBlocked`, `isFullyReady` as `steps.length > 0 && yesCount === steps.length`, `completionPct`, handling `undefined` / `[]` steps).
  2. Implement `computeGlobalFollowUpKpis` filtering strictly to active (`planning` | `in_progress`) orders so `includeCompleted`/`includeCancelled`/`pinnedOrderId` never inflate active KPIs (handling empty arrays cleanly).
  3. Implement `filterFollowUpOrders` (search query matching `order_no`, `product_name`, `client.name`, `client.company_name`, `custom_message`; `clientId`; readiness bucket `all | unconfirmed | blocked | pending [pendingCount > 0] | ready`; stalled `stepKey` matching `step && (step.status === 'pending' || step.status === 'no')`).
  4. Implement `buildWhatsAppFollowUpMessage` (null-safe, highlights `No` blockers and `Pending` items + custom messages, with ready fallback when all steps are `Yes`) and `buildFollowUpCsvRows` (returning `{ headers, rows }` for `downloadCSV`, applying a shared `sanitizeCsvCell` helper that neutralizes `/^[\s\t\r]*[=+\-@]|^[\t\r]/` with leading `'` uniformly across all exported string cells, including `variants` if exported).
- **Acceptance Criteria:** Pure functions are deterministic, null-safe, handle partial/empty step lists, and have 0 React/Supabase imports.
- **Testing Requirements:** `npx vitest run src/views/follow-up/__tests__/followUpUtils.test.ts`.
- **Verification:** All assertions in `followUpUtils.test.ts` pass.

---

### Phase 5: Frontend & Core Integration

#### Task `FU-05` — FollowUpView, FollowUpOrderCard & FollowUpStepRow
- **Phase:** Frontend & Core Functionality | **Module:** Follow Up UI
- **Priority:** P0 | **Severity if omitted:** CRITICAL | **Complexity:** High | **Risk:** Medium
- **Dependencies:** `FU-03`, `FU-04`.
- **Files Affected:**
  - `src/views/FollowUpView.tsx` (new)
  - `src/views/follow-up/FollowUpOrderCard.tsx` (new)
  - `src/views/follow-up/FollowUpStepRow.tsx` (new)
- **Implementation Details:**
  1. Build `FollowUpStepRow.tsx`: step `#`, label, counterparty badge (`Party`/`Vendor`/`Internal`), accessible `role="radiogroup"` (`Yes`/`No`/`Pending` with WCAG AA `bg-amber-600 text-white` for `Pending`, `>= 40px` mobile height), inline `<input type="text" maxLength={1000} />` `Custom Message` (char counter `> 850`, local `draftMessage` synced **only** when `!isFocused && !isDirty`), `Promise<boolean>` `onMessageSave` normalizing `draftMessage` to trimmed text on `true`, `onBlur` (skipping DB write if `draftMessage.trim() === (step.custom_message ?? '')` and normalizing trailing whitespace locally)/`Enter`/button save, `Escape` setting `skipNextBlurSaveRef.current = true` before reverting & blurring, saving/saved indicators, and audit footer rendered **only** when `updated_by || updated_by_user_id` is non-null.
  2. Build `FollowUpOrderCard.tsx`: collapsible card with PO/client/product/qty/due-date metadata, `Order Confirmed` & order status badges, `X/Y Yes` progress bar, `No` alert badge, unconfirmed notice banner, WhatsApp Party (`normalizePhoneForWhatsApp`), Copy Summary, View BOM (guarded by `canAccessView`: active/cancelled -> `'orders'`, completed -> `'order-history'`), Print trigger (`onPrint(order)`), 4 phase groups, and strict read-only lock when `!canEdit || order.status === 'completed' || order.status === 'cancelled'`.
  3. Build `FollowUpView.tsx`: render a React Fragment (`<>...</>`) with (a) the interactive wrapper using `className={printOrder ? 'print:hidden' : undefined}` and (b) a top-level sibling static `<div className="hidden print:block bg-white p-6 text-black">` for `printOrder` (outside the `print:hidden` wrapper, no `fixed inset-0` and no `<button>` children inside print block; clear `printTimerRef.current` before scheduling `window.print()` and on unmount, and clear `printOrder` on `window` `afterprint`); `PageHeader` (`+ Quick Order` gated by `canPerform('manage_orders')`, `Export CSV` disabled when `filteredOrders.length === 0`, Read-Only badge), `<ErrorBanner message={error} />` with an adjacent Retry `<Button onClick={() => loadData()}>`, 4 active-only KPI cards, search/client/readiness/step filters (Step Filter via `fetchFollowUpStages`; reset filters and set `hasInitializedExpansionRef.current = true` when `initialOrderId` or `navKey` changes or Quick Order creation succeeds, and initialize/sync `selectedClientId` from `initialClientId` when no `initialOrderId` inside the same prioritized effect), `Include Completed` & `Include Cancelled` toggles, Quick Create Order modal (filtering active `Client`s first and validating JS `Number.isInteger(qty) && qty >= 1`, with inline Quick Create Client if `canPerform('manage_clients')` updating sorted `clients` state, and decrementing `inFlightMutationsRef.current` as soon as `createProductionOrder` settles before triggering `loadData(true)`), debounced (`250ms`) Realtime subscription on `order_follow_up_steps` and `production_orders` with `activeNonSilentLoadsRef` guarding `setLoading(false)` (independent of `loadSeqRef.current` so concurrent mutations/silent reloads never leave `loading` stuck `true`), `loadSeqRef` incremented on both `loadData` starts and local mutations plus `inFlightMutationsRef`/`pendingSilentReloadRef` deferral draining via `loadDataRef.current(true)` (also queuing `pendingSilentReloadRef` if a non-silent `loadData(false)` is superseded by a concurrent local mutation, and suppressing full-page `error` state on failed silent reloads), `expandedOrderIds` initialized once via `hasInitializedExpansionRef` (preserved across silent reloads and archive-toggle reloads), field-scoped optimistic updates with per-step-field `stepFieldSeqRef` guards checked in **both** success commit reconciliation (`try`, merging **only** the mutated field + server audit metadata, never spreading `...saved`) and error rollback (`catch`, restoring **only** the mutated scalar field), and gated `initOrderFollowUp` (called **only** on non-silent loads when `canPerform('manage_follow_ups')`, order is active with `0` steps, and order ID not yet attempted in a `Set` ref).
- **Acceptance Criteria:** All 15 steps render in exact sequence; `Yes`/`No`/`Pending` and `Custom Message` persist across reload; concurrent status+message saves don't clobber each other; snapshot rollback works offline; completed/cancelled orders and read-only roles cannot mutate; expanded orders and active drafts survive Realtime updates; printing prints only the selected order; responsive on `375px` and `1280px+`.
- **Testing Requirements:** `npm run typecheck` and `npm run lint` pass with 0 errors across `FollowUpView.tsx`, `FollowUpOrderCard.tsx`, and `FollowUpStepRow.tsx` (full manual browser E2E runs in `FU-07` once `FU-06` wiring is complete).
- **Verification:** Static typecheck and lint pass cleanly for the Follow Up view component tree.

#### Task `FU-06` — AppShell Navigation, App Routing & Cross-View Integration
- **Phase:** Frontend & Integrations | **Module:** Shell & Cross-Links
- **Priority:** P0 | **Severity if omitted:** HIGH | **Complexity:** Medium | **Risk:** Medium
- **Dependencies:** `FU-05`.
- **Files Affected:**
  - `src/App.tsx` (existing)
  - `src/components/AppShell.tsx` (existing)
  - `src/components/Toast.tsx` (existing)
  - `src/views/OrdersView.tsx` (existing)
  - `src/components/GlobalSearchModal.tsx` (existing)
- **Implementation Details:**
  1. Lazy-load `FollowUpView` in `src/App.tsx`, track a monotonic `navSeq` counter incremented inside `handleViewChange`, and render inside `view === 'follow-up'` with `initialOrderId={navContext?.orderId}`, `initialClientId={navContext?.clientId}`, `navKey={navSeq}`, and `onViewChange={handleViewChange}`.
  2. Insert `{ id: 'follow-up', label: 'Follow Up', icon: ListChecks, shortLabel: 'Follow' }` into `ALL_NAV_ITEMS` after `orders` in `src/components/AppShell.tsx`; add `print:hidden` on the offline banner (`line 132`) and on `ToastContainer` (`src/components/Toast.tsx:100`); add `lg:gap-2` on header row (`line 137`), `min-w-0 flex-1 justify-end` to right wrapper (`line 190`), `min-w-0 overflow-x-auto scrollbar-none` to desktop `<nav>` (`line 226`), keep `"Live Ledger"` (`hidden sm:inline-flex lg:hidden` at `line 161`) & brand subtitle (`hidden sm:block lg:hidden` at `line 165`) hidden on `lg+`, hide `Ctrl K` below `xl` (`hidden xl:inline-flex` at `line 183`) and desktop `<nav>` tab icons (`hidden` / `lg:hidden` at `line 243`, keeping icons in mobile drawer & bottom bar), tighten `w-36 lg:w-24 xl:w-36 2xl:w-40` search (`line 173`), add `lg:px-2 shrink-0` on role `<button>` (`line 196`) & `max-w-[120px] lg:max-w-[76px] xl:max-w-[115px] 2xl:max-w-[120px]` on inner `<span>` (`line 200`), and use `lg:px-1.5 xl:px-2 lg:gap-1` on `<nav>` tabs so all 9 tabs fit completely visible at `1024px` (`lg`), `1280px` (`xl`), and `1536px+` (`2xl`) inside `max-w-7xl`.
  3. Add `"Follow Up"` button on each order card header in `src/views/OrdersView.tsx` (visible when `canAccessView('follow-up')`, calling `onViewChange?.('follow-up', { orderId: order.id })`).
  4. Add a compact, mobile-wrapping secondary `"Follow Up"` pill button on `'order'` result cards in `src/components/GlobalSearchModal.tsx` (`e.stopPropagation()`, gated by `canAccessView('follow-up')`, calling `onNavigate('follow-up', { orderId: item.order.id })`).
- **Acceptance Criteria:** Desktop nav fits at `1024px`, `1280px`, and `1536px+` without horizontal page overflow or tab clipping; mobile drawer & bottom bar work; jumping from `OrdersView` or `GlobalSearchModal` opens the exact order expanded in `FollowUpView`.
- **Testing Requirements:** Navigation & responsive viewport checks (`375px`, `1024px`, `1280px`, `1536px+`) + `OrdersView` BOM regression smoke test (executed with `FU-07`).
- **Verification:** Clean compilation and navigation between `Orders`, `GlobalSearchModal`, `Follow Up`, `Order History`, and `Vendor Pending`.

---

### Phase 6: Testing & Hardening

#### Task `FU-07` — Full Quality Gate Verification (`npm run check`) & E2E Browser Validation
- **Phase:** Testing & Hardening | **Module:** Whole Workspace
- **Priority:** P0 | **Severity if omitted:** HIGH | **Complexity:** Low | **Risk:** Low
- **Dependencies:** `FU-00`, `FU-06` (and migrated dev/staging Supabase DB for §2.3 E2E).
- **Files Affected:** Any Follow Up test or view polish fixes if needed.
- **Implementation Details:**
  1. Run `npm run check` (`npm run typecheck && npm run lint && npm run test && npm run build`).
  2. Verify `FollowUpView` lazy chunk size in `vite build` output (`<= 45 kB` minified target, matching `OrdersView`/`VendorPendingView`).
  3. Execute full manual browser E2E, offline rollback, multi-tab Realtime, print preview, and responsive (`375px`, `768px`, `1024px`, `1280px`, `1536px+`) checks (`docs/08` §2.3) using real Supabase credentials (`vendor@ffstock.internal` and `auditor@ffstock.internal`) against a migrated dev/staging DB.
  4. Verify `git status` confirms pre-existing local changes in `scripts/backup.js`, `scripts/export_backup_to_excel.py`, and `scripts/reset_inventory_to_zero.sql` are preserved intact without unintended edits.
- **Acceptance Criteria:** `npm run check` exits **`0`** (0 TS errors, 0 ESLint errors, 0 new warnings, 100% Vitest tests passing, clean `dist/` build); all `docs/08` §2.3 checklist items pass.
- **Testing Requirements:** Full automated `npm run check` execution + `docs/08` §2.3 manual verification.
- **Verification:** Saved command output showing exit code `0` across all 4 scripts and signed §2.3 checklist.

---

### Phase 7: Deployment & Post-Deployment Verification

#### Task `FU-08` — Database Migration, Vercel Production Deploy & Smoke Test
- **Phase:** Deployment | **Module:** Supabase + Vercel
- **Priority:** P0 | **Severity if omitted:** CRITICAL | **Complexity:** Medium | **Risk:** High
- **Dependencies:** `FU-01`, `FU-07`.
- **Files Affected:** Production Supabase DB, Vercel deployment.
- **Implementation Details:**
  1. Take pre-migration backup (`npm run backup` / Supabase snapshot).
  2. Execute `supabase/migrations/20261130000000_add_order_follow_ups.sql` in production Supabase SQL Editor and run §2 SQL verification queries (`docs/09`).
  3. Deploy `main` to Vercel.
  4. Execute all 7 steps of Production Smoke-Test Script (`docs/09` §3) using `vendor@ffstock.internal` and `auditor@ffstock.internal`, plus SQL red-team checks (`docs/08` §2.2).
- **Acceptance Criteria:** Migration verified (15 stages, 15 steps per active order, 2 Realtime tables); smoke tests pass for `vendor_manager` and `viewer`; zero S0/S1 defects.
- **Testing Requirements:** Production smoke test + SQL verification queries.
- **Verification:** Completed sign-off checklist (`docs/09` §3).

#### Task `FU-09` — Post-Deploy Monitoring & Backup Script Scope Update
- **Phase:** Post-Deployment Verification | **Module:** Operations & `scripts/backup.js`
- **Priority:** P2 | **Severity if omitted:** MEDIUM | **Complexity:** Low | **Risk:** Low
- **Dependencies:** `FU-08`.
- **Files Affected:**
  - `scripts/backup.js` (existing — post-deploy operational update, preserving local `user_profiles` work)
- **Implementation Details:**
  1. Monitor Supabase Postgres/API logs for `42501` / `PGRST*` spikes and Vercel runtime errors for 24 hours.
  2. After feature rollout stabilizes, add `follow_up_stages` and `order_follow_up_steps` (with `optional: true`) to `TABLES` and `TABLE_DDL` in `scripts/backup.js` without reverting the user's existing `user_profiles` edits.
  3. Run `npm run backup` to confirm the new tables export cleanly to JSON/SQL backups.
- **Acceptance Criteria:** Zero unaddressed S0/S1 runtime alerts over 24h; `npm run backup` successfully exports `follow_up_stages` and `order_follow_up_steps`.
- **Testing Requirements:** Dry/live `npm run backup` run verifying row counts.
- **Verification:** Backup output log showing `follow_up_stages (15 rows)` and `order_follow_up_steps` backed up cleanly.

---

## 4. Requirements-to-Architecture-to-Task-to-Test Traceability Matrix

| Req ID | Requirement | Architecture Component | Implementation Task | Test ID / Verification | Status |
|---|---|---|---|---|---|
| `REQ-FU-001` | `Follow Up` view, nav tab, `AccessDeniedView` label | `App.tsx`, `AppShell.tsx`, `AccessDeniedView.tsx`, `types.ts` | `FU-02`, `FU-06` | `auth.test.ts` + `tsc` + `1024px` header check | Covered |
| `REQ-FU-002` | Auto 15-step checklist init + idempotent backfill | `follow_up_stages`, `order_follow_up_steps`, `init_order_follow_up`, trigger | `FU-01` | SQL §2.2 checks #1, #2, #3 | Covered |
| `REQ-FU-003` | Uniform `Yes`/`No`/`Pending` control + server audit stamp | `FollowUpStepRow`, `updateFollowUpStep`, `BEFORE UPDATE` trigger | `FU-01`, `FU-03`, `FU-05` | `follow-up.test.ts` + SQL §2.2 #7 + Manual E2E #1, #2 | Covered |
| `REQ-FU-004` | Per-step `Custom Message` input, trimming & persistence | `FollowUpStepRow` (`draftMessage`), `updateFollowUpStep` | `FU-01`, `FU-03`, `FU-05` | `follow-up.test.ts` + SQL §2.2 #8 + Manual E2E #2, #3 | Covered |
| `REQ-FU-005` | RBAC, `user_profiles` hardening, RLS & archived guard | `auth.tsx`, `get_my_user_role()`, `is_follow_up_editor()`, RLS | `FU-01`, `FU-02` | `auth.test.ts` + SQL §2.2 #4, #5, #6 | Covered |
| `REQ-FU-006` | Search, client, readiness & step filters | `followUpUtils.filterFollowUpOrders`, `FollowUpView` | `FU-04`, `FU-05` | `followUpUtils.test.ts` | Covered |
| `REQ-FU-007` | Progress bar (`X/15`) & 4 KPI cards | `followUpUtils.computeOrderFollowUpStats`, `computeGlobalFollowUpKpis` | `FU-04`, `FU-05` | `followUpUtils.test.ts` | Covered |
| `REQ-FU-008` | Realtime multi-tab sync preserving expanded cards & drafts | `supabase_realtime`, `FollowUpView` debounced channel, `FollowUpStepRow` | `FU-01`, `FU-05` | SQL publication check + Manual E2E #3 | Covered |
| `REQ-FU-009` | Cross-view navigation (`OrdersView`, `GlobalSearchModal` <-> `FollowUpView`) | `NavigationContext`, `OrdersView`, `GlobalSearchModal`, `FollowUpView` | `FU-05`, `FU-06` | Manual E2E #5 | Covered |
| `REQ-FU-010` | WhatsApp Party & Copy Follow-Up generator | `buildWhatsAppFollowUpMessage`, `normalizePhoneForWhatsApp` | `FU-04`, `FU-05` | `followUpUtils.test.ts` | Covered |
| `REQ-FU-011` | Quick Create Order (+ Client) & Read-Only Completed Toggle | `FollowUpView`, `createProductionOrder`, RLS active-order guard | `FU-01`, `FU-03`, `FU-05` | `follow-up.test.ts` + SQL §2.2 #6 + Manual E2E #5 | Covered |
| `REQ-FU-012` | Repeat Order fresh step reset & RFC 4180 CSV export | `repeat_production_order` + trigger, `buildFollowUpCsvRows`, `downloadCSV` | `FU-01`, `FU-04`, `FU-05` | `followUpUtils.test.ts` + SQL §2.2 #2 | Covered |
| `REQ-FU-013` | Printable Follow-Up Sheet | `FollowUpView` (`print:hidden` body + top-level `print:block` `printOrder` sheet + `afterprint`) | `FU-05` | Manual E2E #6 (print preview) | Covered |
| Baseline | Green `npm run check` (`typecheck && lint && test && build`) | `VendorPendingView.tsx`, `vendorPendingGrouping.test.ts` | `FU-00`, `FU-07` | `npm run check` exit `0` | Covered |

---

## 5. Final Quality Gate Summary

| Dimension | Verdict | Evidence / Verification Method |
|---|---|---|
| Architectural Correctness | **PASS** | Matches 2-tier React+Supabase architecture; chunked & deduplicated step loading (`40` orders/batch, safe up to 25 stages) avoids PostgREST `1000`-row cap; `loadSeqRef` + `inFlightMutationsRef`/`pendingSilentReloadRef` + field-scoped optimistic guards prevent race clobbers; `initOrderFollowUp` gated behind `manage_follow_ups`. |
| Technical Feasibility | **PASS** | Verified against React `18.3.1`, TypeScript `5.5.3`, Vite `^6.2.0`, Tailwind `3.4.1`, Vitest `5.0.1` (`environment: 'node'`). Zero new dependencies. |
| Repository Compatibility | **PASS** | Every existing file path verified (`App.tsx`, `AppShell.tsx`, `Toast.tsx`, `AccessDeniedView.tsx`, `OrdersView.tsx`, `GlobalSearchModal.tsx`, `auth.tsx`, `utils.ts`, `queries/index.ts`, `scripts/backup.js`). |
| Database Integrity & Security | **PASS** | Resolves `user_profiles` self-promotion vulnerability (`anon` revoked, `admin`-only writes), extracts testable `resolveEffectiveUserProfile` for `is_active === false` UI downgrade, hardens `BEFORE UPDATE` trigger (`SECURITY DEFINER`, locks structural columns, prevents metadata-only `updated_by` spoofing, and fixes `auth.uid() IS NULL` SQL attribution), revokes both direct `INSERT` and `DELETE` on `order_follow_up_steps` (`init_order_follow_up` `SECURITY DEFINER` with `is_follow_up_editor()` + active-order guard using `auth.role()`/`session_user` rather than `current_user`), unifies `AFTER INSERT OR UPDATE OF status` provisioning condition, guards completed/cancelled orders in RLS, and puts both tables in `supabase_realtime`. |
| UI/UX Completeness | **PASS** | Fixes `AppShell.tsx:190` missing `min-w-0` & `1024px`/`1280px`/`1536px+` 9-tab header overflow (`:132`, `:137`, `:161`, `:165`, `:173` `2xl:w-40`, `:183`, `:196`, `:200` `2xl:max-w-[120px]`, `:243`), adds `print:hidden` on `Toast.tsx:100`, WCAG AA contrast (`bg-amber-600 text-white`), `draftMessage` trimmed-sync on `Promise<boolean>` save + `skipNextBlurSaveRef` for `Escape`, deep-link filter reset + `hasInitializedExpansionRef`, active-only KPI scoping, conditional static `print:hidden`/`print:block` print sheet, completed order `View BOM` routing (`order-history` guarded by `canAccessView`), and null audit footers on untouched steps. |
| Test Coverage & Release Gate | **PASS** | Covers all new logic in Vitest (`auth.test.ts`, `utils.test.ts`, `followUpUtils.test.ts`, `follow-up.test.ts`), accurate SQL red-team checks (`0 rows`/`PGRST116` vs `42501` with `SET LOCAL ROLE authenticated`), manual E2E protocol, and `FU-00` for `npm run check` exit `0`. |
| Cross-Document Consistency | **PASS** | `docs/02`–`docs/10` updated and cross-verified with zero unresolved contradictions. |
