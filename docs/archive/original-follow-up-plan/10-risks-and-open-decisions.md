# 10. Risks, Assumptions, and Open Decisions

## 1. Open Decisions Requiring Stakeholder Confirmation (Before Coding)

| ID | Topic | Options | Recommended Default | Impact if Changed |
|---|---|---|---|---|
| **OD-01** | **Order Scope: Linked vs. Standalone Pre-Order Leads** | **A:** Every Follow Up entry corresponds to a `production_orders` row (created via `Orders` or Quick Create Order inside `Follow Up`).<br>**B:** Allow standalone Follow Up records before a `production_orders` row exists. | **Option A** (1:1 with `production_orders`, plus Quick Create Order modal on Follow Up page). | Option B requires nullable `order_id`, duplicate client/product fields, and a "Convert to Order" flow. |
| **OD-02** | **Box Keyline Steps (`1` step vs. `2` steps)** | **A:** Two sequential steps: `Box Keyline Received` (from vendor/maker) and `Send Box Keyline to Party` (to client).<br>**B:** Single combined step or 3rd step (`Box Keyline Approved`). | **Option A** (matches `"box keyline send ,received etc, send box keyline to the party"`). | Minor seed/UI adjustment before migration is applied. |
| **OD-03** | **`N/A` (Not Applicable) Status Option** | **A:** Strictly 3 options (`Yes` / `No` / `Pending`) matching prompt.<br>**B:** 4 options (`Yes` / `No` / `Pending` / `N/A`) for clear bottles without coloring or orders without cards/stickers. | **Option A** for MVP (use `Custom Message` `"N/A"` if unneeded, or `Yes` when skipped); easy additive `CHECK` constraint change later for `N/A`. | Affects KPI denominator (`X/15` vs `X/applicable`) if Option B is chosen. |
| **OD-04** | **RBAC Write Access Role** | **A:** Reuse `vendor_manager` (Procurement Officer) + `admin` for editing Follow Up.<br>**B:** Create a dedicated `follow_up_coordinator` account/role in `auth.tsx` & DB seed. | **Option A** for zero auth disruption; add `follow_up_coordinator` only if a separate login is needed. | Requires updating `ROLE_DEFINITIONS`, `auth.test.ts`, and `seed_factory_workstation_account`. |
| **OD-05** | **Single Latest Custom Message vs. Timestamped Comment Thread** | **A:** One editable `custom_message` field per step (latest note + `updated_by` / `updated_at`).<br>**B:** Append-only comment log per step. | **Option A** (matches `"ek option milega custom message ka"` — fast inline table editing). | Option B adds an extra `order_follow_up_comments` table and drawer UI. |
| **OD-06** | **Pre-Existing Typecheck & Lint Errors (`VendorPendingView.tsx`)** | **A:** Leave unrelated files untouched during Follow Up implementation.<br>**B:** Include task `FU-00` to fix the 9 pre-existing TS errors and 4 ESLint errors in `VendorPendingView.tsx` & `vendorPendingGrouping.test.ts` so `npm run check` passes 100%. | **Option B** (small 2-file cleanup with stakeholder approval) so CI/release `npm run check` is green. | Without Option B, `npm run check` continues exiting `1` due to pre-existing errors. |

---

## 2. Technical Risk Register

| Risk ID | Risk Description | Likelihood | Impact | Mitigation Strategy |
|---|---|---|---|---|
| **RSK-01** | **Desktop Top Navigation Overflow (9 Tabs)** | Medium | Medium | `AppShell.tsx` currently fits 8 tabs at `lg` (`1024px`). Adding `Follow Up` makes 9. Use compact `shortLabel: 'Follow'` at `lg` (`xl:inline` full `'Follow Up'`) or adjust nav spacing and visually verify at `1024px` and `1280px`. |
| **RSK-02** | **Realtime Reload Overwriting Unsaved Custom Message Draft** | Medium | High | `FollowUpStepRow` maintains local `draftMessage` state and ignores incoming prop updates while `isFocused` or `isDirty` is true. |
| **RSK-03** | **Migration Not Applied Before Frontend Deploy (`PGRST205`)** | Medium | High | Enforce deployment order: apply `20261130000000_add_order_follow_ups.sql` first, AND update `getErrorMessage` in `src/lib/utils.ts` to render an actionable migration message. |
| **RSK-04** | **Trigger Failure Breaking Existing `OrdersView` / `OrderHistoryView`** | Low | High | `init_order_follow_up` uses `ON CONFLICT DO NOTHING` and only inserts into `order_follow_up_steps`; test `createProductionOrder` and `repeatOrder` directly after migration. |
| **RSK-05** | **Performance Degradation as Order Volume Grows** | Low | Medium | Default to active (`planning`, `in_progress`) orders only; collapse order cards by default except first/target order; index `(order_id, sort_order)`. |
| **RSK-06** | **User's Uncommitted Local Changes in `scripts/`** | Low | High | Preserve `scripts/backup.js`, `scripts/export_backup_to_excel.py`, and `scripts/reset_inventory_to_zero.sql` untouched throughout implementation. |

---

## 3. Readiness Sign-Off

All 10 pre-implementation engineering documents (`docs/01`–`docs/10`) are complete and grounded in the audited repository baseline. Implementation may begin immediately once Open Decisions **OD-01** through **OD-06** are confirmed.
