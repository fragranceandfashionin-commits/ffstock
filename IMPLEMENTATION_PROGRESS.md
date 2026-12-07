# IMPLEMENTATION_PROGRESS.md

**Current Initiative:** Orders Contextual Section Re-Sequencing & Section 6 Batch Details (`T-01`–`T-13`)  
**Overall Status:** COMPLETED (Code, Docs & Automated Verification Verified; Live Supabase Migration Pending Admin Credentials)  
**Last Updated:** 2026-12-07  
**Authoritative Plan:** [IMPLEMENTATION_PLAN_FINAL.md](./IMPLEMENTATION_PLAN_FINAL.md)  
**Prior Hardening Plan Archived:** [docs/archive/2026-12-06-orders-hardening-final/IMPLEMENTATION_PLAN_FINAL.md](./docs/archive/2026-12-06-orders-hardening-final/IMPLEMENTATION_PLAN_FINAL.md)

---

## Active Initiative Tracking (`T-01`–`T-13`)

| Task / Phase | Name | Status | Tests Executed | Issues / Notes |
|---|---|---|---|---|
| Phase 1 & 2 | Project Discovery, Audit & `IMPLEMENTATION_PLAN_FINAL.md` | COMPLETED | Baseline `npm run check`: `tsc` (0 errors), `eslint` (0 errors, 6 pre-existing warnings), `vitest` (20 files / 196 tests passed), `vite build` passed | Audited `IMPLEMENTATION_PLAN_REVISED.md`; archived prior `IMPLEMENTATION_PLAN_FINAL.md`; added note preservation, `group_name`/`label` sync, `bigint` `total_qty` guard, and `sort_order <= 10` vs `> 10` Section 6 separation. |
| `T-01` | DB Migration `20261208000000_update_order_sections_and_batch_details.sql` | COMPLETED (Local SQL Ready; Live DB Pending) | SQL structure & trigger/RLS parity audited against `20261204000000`–`20261207000000` | Preserves removed-step notes in `production_orders.notes`, sets 9 canonical stages (`sticker_dimension_to_party`, `sticker_design_received`), backfills active orders, creates `order_batch_details` + guard trigger + RLS + Realtime, updates `repeat_production_order`. |
| `T-02` | Sync `supabase/setup.sql` | COMPLETED | Diff-verified against `20261208000000` | Updated Part 29 (`follow_up_stages` + step sync), `repeat_production_order`, and appended Part 33 (`order_batch_details`). |
| `T-03` | Update `scripts/backup.js` & `backup-script.test.ts` | COMPLETED | `node --check scripts/backup.js` (exit 0); `src/lib/__tests__/backup-script.test.ts` (3/3 passed) | Updated to 16 tables + `order_batch_details` DDL (`optional: true`). |
| `T-04` | Add TypeScript Domain Types (`database.ts`) | COMPLETED | `npm run typecheck` (0 errors) | Added `OrderBatchDetailVariant`, `OrderBatchDetail`, `UnifiedProductionOrder.batch_details?`. |
| `T-05` | Update `followUpUtils.ts` | COMPLETED | `src/views/follow-up/__tests__/followUpUtils.test.ts` (13/13 passed) | Excluded all 8 deprecated keys; multi-version `from: readonly number[]` remap; 4 aligned `CANONICAL_FOLLOW_UP_PHASES`. |
| `T-06` | Implement `orderedSlots`, Search & CSV (`orderContextualSections.ts`, `orderBomUtils.ts`) | COMPLETED | `src/views/orders/__tests__/orderContextualSections.test.ts` (10/10 passed) | Implemented `orderedSlots` (`1,5,2,7,8,3` in Sec 1; `2,3,4,1` in Sec 2; BOM-only Sec 3 & 5; Sticker steps -> BOM in Sec 4; Raw Material -> Batch Details -> Custom in Sec 6), `batch_details` search & CSV export (`BATCH_DETAIL`). |
| `T-07` | Update Queries (`orders-unified.ts`, `vendor-portal.ts`, `utils.ts`) | COMPLETED | `orders-unified.test.ts` (4/4), `vendor-portal.test.ts` (18/18), `utils.test.ts` (27/27), `follow-up.test.ts` (13/13) | 40-order chunked `order_batch_details` fetch with `PGRST205` fallback; `addOrderBatchDetail`, `updateOrderBatchDetail`, `deleteOrderBatchDetail`. |
| `T-08` | Wire Realtime & CRUD in `useUnifiedOrdersData.ts` | COMPLETED | `npm run typecheck` (0 errors), `OrdersView.test.tsx` (5/5) | 4-table Realtime subscription (`order_batch_details`); `handleAdd/Update/DeleteBatchDetail` with optimistic updates, `total_qty` recalc, `batchFieldSeqRef`, rollback, offline & `inFlightMutationsRef` guards. |
| `T-09` | Extract `BomAllocationList.tsx` | COMPLETED | `OrdersView.test.tsx` (5/5) | Single-layout mount (`useMediaQuery`) with 0-based `displayIndexStart` indexing. |
| `T-10` | Create `BatchDetailsPanel.tsx` | COMPLETED | `src/views/orders/__tests__/BatchDetailsPanel.test.tsx` (4/4 passed) | `+ Add Fragrance` draft & explicit `Save`, Party Name default/edit, multi-variant rows + `+ Add Variant` + `PRESET_SIZES` chips, `<datalist>` fragrance suggestions, blur/Enter/Escape/unmount flush, read-only lock. |
| `T-11` | Integrate `orderedSlots` & `BatchDetailsPanel` (`UnifiedOrderCard.tsx`, `OrdersView.tsx`) | COMPLETED | `OrdersView.test.tsx` (5/5 passed) | Renders `orderedSlots`; `actionNeededOnly` preserves `Batch Details` whenever Section 6 is visible; shared `PRESET_SIZES`. |
| `T-12` | Update `OrderPrintSheet.tsx` & `OrderHistoryView.tsx` | COMPLETED | `OrderPrintSheet.test.tsx` (3/3 passed); `OrderHistoryView.test.tsx` (3/3 passed) | `combined`, `job_card`, and `follow_up` print modes reflect updated sections & `Batch Details`; `OrderHistoryView` displays & searches `Batch Details`. |
| `T-13` | Tests, Docs & Full Validation | COMPLETED | `npm run check`: `tsc` (0 errors), `eslint` (0 errors / 6 pre-existing warnings), `vitest` (22 files / 210 tests passed), `vite build` passed; `npm run test:e2e` (3/3 Chromium viewports passed) | Updated `ARCHITECTURE.md`, `DEPLOYMENT.md`, `TESTING.md`, `CHANGELOG.md`, `IMPLEMENTATION_PLAN_FINAL.md`, and `IMPLEMENTATION_PROGRESS.md`. |

---

## Remaining Manual Deployment Steps (Requires Live Supabase Admin Credentials)

1. Run `SUPABASE_SERVICE_ROLE_KEY=... npm run backup` against live Supabase before applying schema changes.
2. Execute `supabase/migrations/20261208000000_update_order_sections_and_batch_details.sql` in Supabase Dashboard → SQL Editor and verify:
   - 9 canonical stages (`1..9`), active orders backfilled with `sticker_dimension_to_party` & `sticker_design_received`, and removed step notes preserved in `production_orders.notes`.
   - `order_batch_details` RLS (`anon` denied `42501`, `is_follow_up_editor()` + active-order enforced), `supabase_realtime` publication, and `repeat_production_order` cloning.
3. Run authenticated browser smoke checks across active & archived orders (Section 1 `1,5,2,7,8,3`, Section 2 `2,3,4,1`, Section 4 sticker steps, Section 6 `Batch Details`, Print, CSV Export, History, Repeat Order).

---

## Completed Baseline Record (2026-12-06 Hardening Initiative `T-01`–`T-11b`)

- Completed `T-01`–`T-11b` (RBAC alignment `OD-01`, ledger-pure stock `OD-02`, finishing confirmation `OD-03`, `anon` revocation `OD-04`, RTL + Playwright tooling) with 20 Vitest files / 196 tests passing. See [docs/archive/2026-12-06-orders-hardening-final/IMPLEMENTATION_PLAN_FINAL.md](./docs/archive/2026-12-06-orders-hardening-final/IMPLEMENTATION_PLAN_FINAL.md).
