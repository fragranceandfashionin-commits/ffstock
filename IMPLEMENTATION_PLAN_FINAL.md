# Authoritative Implementation Plan (Audited & Corrected) — Orders Contextual Section Re-Sequencing & Section 6 Batch Details

> **Reference Source Plan:** `c:\Users\kirta\.gemini\antigravity\brain\8229782c-0098-41ae-b739-67831936023e\IMPLEMENTATION_PLAN_REVISED.md` (preserved untouched)
> **Prior Initiative Plan Archived:** [docs/archive/2026-12-06-orders-hardening-final/IMPLEMENTATION_PLAN_FINAL.md](./docs/archive/2026-12-06-orders-hardening-final/IMPLEMENTATION_PLAN_FINAL.md)
> **Status:** `COMPLETED` — Audited, implemented, and verified locally (`2026-12-07`); `npm run check` (22 Vitest files / 210 tests, `tsc`, `eslint`, `vite build`), `node --check scripts/backup.js`, and Playwright Chromium E2E (`3/3`) passed. Live Supabase SQL execution of `20261208000000_update_order_sections_and_batch_details.sql` awaits production/staging Supabase admin credentials.

---

## 1. Phase 1 & 2 Audit Summary (Weaknesses, Missing Requirements & Corrections)

### Verified Codebase Baseline
- **Stack:** React `18.3.1`, TypeScript `5.5.3`, Vite `6.2.0`, Tailwind CSS `3.4.1`, `@supabase/supabase-js` `2.57.4`, Vitest `5.0.1` + React Testing Library (`16.3.3`) + Playwright (`1.65.2`).
- **Baseline Verification (`npm run check`):** `tsc --noEmit -p tsconfig.app.json` (0 errors), `eslint .` (0 errors, 6 pre-existing `react-refresh` warnings), `vitest run` (20 files / 196 tests passed), `vite build` (passed).
- **Current Schema State:** `20261207000000_remove_box_and_bottle_order_status_steps.sql` removed `box_order_status` and `bottle_order_status` and renumbered `follow_up_stages` / `order_follow_up_steps` to `1..13`, but `supabase/setup.sql` Part 29 (`L2537-L2559`) and `followUpUtils.ts` / `orderContextualSections.ts` still reflect pre-consolidation phases and the 13-step set.

### Audit Findings & Corrections Applied to the Revised Plan
1. **Preserving Operator Notes on Removed Follow-Up Steps (Data Loss Prevention — Risk R-03):**
   - *Gap in Revised Plan:* Deleting the 6 deprecated steps (`bottle_colour_order_status`, `bottle_printing_status`, `cap_status`, `card_design_status`, `card_order_status`, `sticker_order_status`) would discard any non-empty `custom_message` values saved on live orders.
   - *Correction:* Before `DELETE FROM public.order_follow_up_steps`, the migration (`T-01`) idempotently appends non-empty `custom_message` values from those 6 steps to `production_orders.notes` under `[Archived Follow-Up Notes]`, guarded against duplicate appending.
2. **Syncing `group_name` and `label` Alongside `sort_order` in `order_follow_up_steps`:**
   - *Gap in Revised Plan:* `20261207000000` only updated `sort_order`. Because `CANONICAL_FOLLOW_UP_PHASES` is being aligned to `['Order Confirmation', 'Box & Keyline', 'Bottles & Bottle Finish', 'Sticker & Labels']`, existing `order_follow_up_steps` rows still carry legacy `group_name` strings (`'Order & Box Keyline'`, `'Box & Bottle Orders'`, `'Bottle Colour & Printing'`, `'Caps, Cards & Stickers'`).
   - *Correction:* In `T-01` and `setup.sql`, disable `trg_update_order_follow_up_step_audit` and update `sort_order`, `group_name`, and `label` from `follow_up_stages` whenever any of the three is distinct, then re-enable the trigger.
3. **Integer Overflow & JSONB Shape Hardening in `trg_order_batch_details_guard`:**
   - *Correction:* Accumulate `total_qty` in a `bigint` local variable, verify sum `<= 2147483647`, and rebuild `NEW.variants` from normalized `{ "variant": trimmed_text, "qty": integer }` objects so extra/malformed keys cannot be persisted. Also handle `OLD.party_name` / `NEW.party_name` normalization (`NULLIF(trim(...), '')`) and `auth.users` `ON DELETE SET NULL` + `ON DELETE CASCADE` exemptions identically to `guard_material_allocations_update`.
4. **Section 6 Slot Partitioning (`sort_order <= 10` vs `sort_order > 10`):**
   - *Gap:* If a user creates a custom component in Section 6 whose name contains `"raw"` or `"bottle"` (e.g., `"Velvet Bottle Pouch"`), `resolveSectionForAllocation` sends it to `raw_material_custom` because `sort_order > 10`.
   - *Correction:* `groupOrderIntoContextualSections` must explicitly partition Section 6 allocations into: (a) `Raw Material` (`sort_order <= 10` matching `raw`), (b) any unmatched `sort_order <= 10` fallback rows, and (c) `custom_allocations` (`sort_order > 10`, placed **after** `batch_details_slot`).
5. **Section 5 Title Preservation (`cards_packaging`):**
   - Keep `"Cards, Inner/Outer & Cellophane"` as the section title for familiarity while updating the subtitle to `"Inner Outer & Cellophane BOM"`.
6. **CSV Export & Search Consistency (`orderContextualSections.ts` & `OrderHistoryView.tsx`):**
   - Ensure `buildUnifiedOrdersCsvRows` checks `allocs.length === 0 && steps.length === 0 && batchDetails.length === 0` before emitting the empty `ORDER` placeholder row, and emits `BATCH_DETAIL` rows sanitized with `sanitizeCsvCell()`.
   - Ensure `filterUnifiedOrders` and `OrderHistoryView` search also match `batch_details` (`fragrance_name`, `party_name`, variant names).
7. **Live Supabase Migration & Backup Caveat:**
   - Local workspace does not run a live Supabase instance or hold `SUPABASE_SERVICE_ROLE_KEY`; SQL migration `20261208000000_update_order_sections_and_batch_details.sql` and `setup.sql` will be authored, diff-checked, and documented in `DEPLOYMENT.md` for execution after `npm run backup`.

---

## 2. Target Contextual Section & Follow-Up Architecture

### Canonical 9 Follow-Up Stages (`follow_up_stages`)
| `#` (`sort_order`) | `step_key` | `label` | `group_name` | `party_type` | Placement |
|---|---|---|---|---|---|
| `1` | `order_confirmed` | `Order Confirmed` | `Order Confirmation` | `client` | Order Confirmation Gate |
| `2` | `box_keyline_received` | `Box Keyline Received` | `Box & Keyline` | `vendor` | Section 2 (slot 1) |
| `3` | `box_keyline_sent_to_party` | `Send Box Keyline to Party` | `Box & Keyline` | `client` | Section 2 (slot 2) |
| `4` | `box_design_received` | `Box Design Received` | `Box & Keyline` | `client` | Section 2 (slot 3) |
| `5` | `bottle_colour_approval` | `Bottle Colour Approval` | `Bottles & Bottle Finish` | `client` | Section 1 (slot 2) |
| `6` | `bottle_design_status` | `Bottle Design Status` | `Bottles & Bottle Finish` | `client` | Section 1 (slot 4) |
| `7` | `bottle_printing_positive` | `Bottle Printing (+Positive)` | `Bottles & Bottle Finish` | `internal` | Section 1 (slot 5) |
| `8` | `sticker_dimension_to_party` | `Sticker Dimension to Party` | `Sticker & Labels` | `client` | Section 4 (slot 1) |
| `9` | `sticker_design_received` | `Sticker Design Received` | `Sticker & Labels` | `client` | Section 4 (slot 2) |

### Removed Step Keys (Excluded in SQL + `REMOVED_FOLLOW_UP_STEP_KEYS`)
- Previously removed (`20261207000000`): `box_order_status`, `bottle_order_status`.
- Newly removed (`20261208000000`): `bottle_colour_order_status`, `bottle_printing_status`, `cap_status`, `card_design_status`, `card_order_status`, `sticker_order_status`.

### Interleaved Contextual Section Order (`orderedSlots`)
1. **Section 1 — Bottles & Bottle Finish (`1, 5, 2, 7, 8, 3`)**:
   `Bottles` BOM (`#1`) → `Bottle Colour Approval` → `Coating` BOM (`#2`) → `Bottle Design Status` → `Bottle Printing (+Positive)` → `Printing` BOM (`#3`) → *(unmatched fallback BOM <= 10 if any)*.
2. **Section 2 — Box & Keyline (`2, 3, 4, 1`)**:
   `Box Keyline Received` → `Send Box Keyline to Party` → `Box Design Received` → `Box` BOM (`#1`).
3. **Section 3 — Cap & Atomizer**:
   `Atomizer` & `Cap` BOM rows (`#1`, `#2`). *(Cap Status removed).*
4. **Section 4 — Sticker & Labels**:
   `Sticker Dimension to Party` → `Sticker Design Received` → `Sticker` BOM (`#1`). *(Sticker Order Status removed).*
5. **Section 5 — Cards, Inner/Outer & Cellophane**:
   `Inner Outer` & `Cellophane` BOM rows (`#1`, `#2`). *(Card Design & Order Status removed).*
6. **Section 6 — Raw Material & Custom Components**:
   `Raw Material` BOM (`#1`) → **`Batch Details`** (`batch_details_slot`) → Ad-hoc Custom BOM rows (`sort_order > 10`) + `+ Add Component` bar → *(unknown future steps if any)*.

---

## 3. Database & Security Design (`order_batch_details`)

- **Table `public.order_batch_details`:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `order_id uuid NOT NULL REFERENCES public.production_orders(id) ON DELETE CASCADE`
  - `sort_order integer NOT NULL DEFAULT 1`
  - `fragrance_name text NOT NULL CHECK (char_length(trim(fragrance_name)) > 0 AND char_length(fragrance_name) <= 120)`
  - `party_name text CHECK (party_name IS NULL OR char_length(party_name) <= 120)`
  - `variants jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(variants) = 'array' AND jsonb_array_length(variants) >= 1)`
  - `total_qty integer NOT NULL DEFAULT 0 CHECK (total_qty >= 0)`
  - `updated_by text`, `updated_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL`, `updated_at timestamptz NOT NULL DEFAULT now()`, `created_at timestamptz NOT NULL DEFAULT now()`
- **Trigger `trg_order_batch_details_guard` (`BEFORE INSERT OR UPDATE OR DELETE`, `SECURITY DEFINER`):**
  - Allows `DELETE` cascade when parent `production_orders` row is `NOT FOUND`; blocks (`42501`) direct `DELETE` on `completed`/`cancelled` orders.
  - Allows `UPDATE` `ON DELETE SET NULL` when `auth.users` row is deleted and no other fields changed.
  - Blocks `INSERT`/`UPDATE` when parent order is missing or `completed`/`cancelled` (`42501`).
  - Locks `id`, `order_id`, `created_at`; trims `fragrance_name` & `party_name`; validates & normalizes `variants` array elements (`variant` trimmed `1..60` chars, numeric integer `qty` `1..99999999`), sums `total_qty` safely with `bigint`, and stamps `updated_at`, `updated_by`, `updated_by_user_id`.
- **RLS & Grants:**
  - `REVOKE ALL ON public.order_batch_details FROM PUBLIC, anon;`
  - `GRANT SELECT, INSERT, UPDATE, DELETE ON public.order_batch_details TO authenticated;`
  - `SELECT` for `authenticated` (`USING (true)`); `INSERT`/`UPDATE`/`DELETE` gated by `public.is_follow_up_editor()` AND active parent order (`status IN ('planning', 'in_progress')`).
- **Realtime:** Added to `supabase_realtime` publication.
- **Backup (`scripts/backup.js`):** Added to `TABLES` (`optional: true`, after `production_orders`) and `TABLE_DDL` (16 tables total).

---

## 4. Revised Implementation Sequence (`T-01`–`T-13`)

| Task ID | Scope | Target Files | Acceptance Criteria |
|---|---|---|---|
| **T-01** | DB Migration | `supabase/migrations/20261208000000_update_order_sections_and_batch_details.sql` | Preserves non-empty deleted step notes, sets 9 canonical stages, backfills active orders, syncs existing steps without altering audit metadata, creates `order_batch_details` + guard trigger + RLS + Realtime, updates `repeat_production_order`. |
| **T-02** | `setup.sql` Sync | `supabase/setup.sql` | Mirrors T-01 in Part 29, `repeat_production_order`, and Part 33. |
| **T-03** | Backup & Test | `scripts/backup.js`, `src/lib/__tests__/backup-script.test.ts` | 16 tables + `order_batch_details` DDL; test passes. |
| **T-04** | Domain Types | `src/lib/types/database.ts` | `OrderBatchDetailVariant`, `OrderBatchDetail`, `UnifiedProductionOrder.batch_details?`. |
| **T-05** | Follow-Up Utils | `src/views/follow-up/followUpUtils.ts` | Excludes all 8 deprecated keys; multi-version `from: readonly number[]` remap; 4 aligned `CANONICAL_FOLLOW_UP_PHASES`. |
| **T-06** | Section Engine | `src/views/orders/orderContextualSections.ts`, `src/views/orders/orderBomUtils.ts` | `orderedSlots` with 0-based `displayIndexStart`, normalized keyword matching, `sort_order <= 10` vs `> 10` Section 6 separation, `batch_details` search & CSV export, shared `PRESET_SIZES`. |
| **T-07** | Query Layer | `src/lib/queries/orders-unified.ts`, `src/lib/queries/vendor-portal.ts`, `src/lib/utils.ts` | 40-order chunked `order_batch_details` fetch in `fetchUnifiedOrders` & `fetchCompletedOrders` with `PGRST205` fallback; `addOrderBatchDetail`, `updateOrderBatchDetail`, `deleteOrderBatchDetail`; `getErrorMessage` hint. |
| **T-08** | Hook & Realtime | `src/views/orders/useUnifiedOrdersData.ts` | 4-table Realtime subscription (`order_batch_details`); `handleAdd/Update/DeleteBatchDetail` with optimistic updates, `total_qty` recalc, `batchFieldSeqRef`, `inFlightMutationsRef`, `drainPendingSilentReload`, offline guard. |
| **T-09** | BOM List Extract | `src/views/orders/BomAllocationList.tsx` | Single-layout mount (`useMediaQuery`), shared 11-column table & mobile cards with `index={displayIndexStart + idx}`. |
| **T-10** | Batch Details UI | `src/views/orders/BatchDetailsPanel.tsx` | `+ Add Fragrance` local draft with explicit `Save`/`Enter`, Fragrance `<datalist>`, Party Name row, multi-variant `{ variant, qty }` rows + `+ Add Variant` + `PRESET_SIZES` chips, persisted `onBlur`/`Enter` commit + `Escape` revert + unmount flush, read-only archive lock. |
| **T-11** | Card & View Wiring | `src/views/orders/UnifiedOrderCard.tsx`, `src/views/OrdersView.tsx` | Renders `orderedSlots` via `BomAllocationList`, `FollowUpStepRow`, `BatchDetailsPanel`; respects `actionNeededOnly` while keeping `Batch Details` visible in Section 6. |
| **T-12** | Print & History | `src/views/orders/OrderPrintSheet.tsx`, `src/views/OrderHistoryView.tsx` | `combined` renders `orderConfirmationStep` + section `orderedSlots` (incl. `Batch Details`); `job_card` renders section BOM + `Batch Details`; `follow_up` renders gate + section steps; `OrderHistoryView` & archive print sheet render read-only `Batch Details` and search them. |
| **T-13** | Tests & Docs | All affected unit/RTL tests + `BatchDetailsPanel.test.tsx`, `OrderPrintSheet.test.tsx`, docs | `npm run check` (`typecheck`, `lint`, `vitest run`, `vite build`) passes 100%; docs (`ARCHITECTURE.md`, `DEPLOYMENT.md`, `TESTING.md`, `CHANGELOG.md`, `IMPLEMENTATION_PROGRESS.md`) updated. |

---

## 5. Testing, Acceptance & Release Gate

- **Static & Unit/Integration Gate:** `npm run check` (`tsc --noEmit -p tsconfig.app.json && eslint . && vitest run && vite build`) with zero errors and 100% passing tests.
- **Backup Script Gate:** `node --check scripts/backup.js` and `backup-script.test.ts` (16 tables).
- **Playwright E2E:** Run `npx playwright test` to confirm no regressions in workstation responsive smoke checks.
- **Manual Production Release Sequence:**
  1. `SUPABASE_SERVICE_ROLE_KEY=... npm run backup`
  2. Apply `supabase/migrations/20261208000000_update_order_sections_and_batch_details.sql` in Supabase SQL Editor.
  3. Deploy frontend build to Vercel (`vercel.json` CSP headers intact).
  4. Smoke-check Section 1 (`1,5,2,7,8,3`), Section 2 (`2,3,4,1`), Section 3 (no Cap Status), Section 4 (`Sticker Dimension to Party` → `Sticker Design Received` → `Sticker`), Section 5 (no Card steps), Section 6 (`Raw Material` → `Batch Details`), Print, CSV Export, History, and Repeat Order.
