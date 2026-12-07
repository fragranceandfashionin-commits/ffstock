> **Archival Status:** This Follow Up initiative specification (`docs/01`–`docs/10`) is preserved for historical context. For current production architecture and Orders Hardening specifications, see [`../ARCHITECTURE.md`](../ARCHITECTURE.md) and [`../IMPLEMENTATION_PLAN_FINAL.md`](../IMPLEMENTATION_PLAN_FINAL.md).

# 01. Product Discovery and Project Audit

> **Scope Note:** Previous revisions of `docs/01-product-discovery.md` through `docs/10-risks-and-open-decisions.md` documented the completed BOM component line duplication feature (commit `e4e7ff4`, preserved in git history). This document suite covers the **Order Follow Up Tracking Page (`follow-up`)** initiative grounded in the current repository baseline.

---

## 1. Executive Summary & Product Context

**Product Name:** `ffstock` — Fragrance & Fashion Integrated Factory Ledger & Vendor Production Portal  
**Primary Domain:** Fragrance, cosmetics, and contract manufacturing operations (bottle sourcing, coating/coloring, silk-screen/foil printing, filling, packaging, and dispatch).  
**Initiative Objective:** Introduce a dedicated **Follow Up** page (`follow-up` view) enabling the follow-up coordinator to track every pre-production, client approval, artwork, printing positive, and component order milestone per production order—each with **`Yes` / `No` / `Pending`** status controls and a per-milestone **Custom Message** field.

---

## 2. Technology Stack Inventory

Observed directly in `package.json`, `tsconfig.app.json`, `vite.config.ts`, `vitest.config.ts`, `vercel.json`, and local runtime:

| Layer          | Technology                 | Declared / Observed Version                     | Purpose                                                   |
| -------------- | -------------------------- | ----------------------------------------------- | --------------------------------------------------------- |
| Runtime        | Node.js / npm              | Node `v24.18.1` (`engines >=18`), npm `11.16.0` | Development, build, and backup scripts                    |
| Bundler        | Vite                       | `^6.2.0` (resolved `6.4.3`)                     | Dev server, code splitting, production bundling           |
| Language       | TypeScript                 | `^5.5.3`                                        | Strict static type checking (`tsconfig.app.json`)         |
| UI Framework   | React / React DOM          | `^18.3.1`                                       | Lazy-loaded views, hooks, context providers               |
| Styling        | Tailwind CSS / PostCSS     | `^3.4.1` / `^10.4.35`                           | Utility-first styling and responsive breakpoints          |
| Icons          | Lucide React               | `^0.446.0`                                      | Consistent iconography across shell and views             |
| Backend & Auth | Supabase JS                | `^2.57.4`                                       | PostgreSQL, RLS, Auth, RPCs, Realtime channels            |
| Testing        | Vitest                     | `^5.0.1`                                        | Unit and domain logic test suite                          |
| Linting        | ESLint / typescript-eslint | `^9.20.0` / `^8.24.0`                           | Code quality and React Hooks rules                        |
| Hosting        | Vercel                     | `vercel.json`                                   | Static SPA hosting (`dist/`) with rewrite to `index.html` |

---

## 3. Repository Architecture & Module Inventory

### 3.1 Existing Views (`src/views/`) & Routing (`src/App.tsx`, `src/components/AppShell.tsx`)

Navigation is state-driven via `View` union in `src/lib/types.ts` (no URL router library; `vercel.json` rewrites `/(.*)` to `/index.html`). Currently 8 views exist:

| View ID          | Component                         | Primary Responsibility                                                                             |
| ---------------- | --------------------------------- | -------------------------------------------------------------------------------------------------- |
| `dashboard`      | `src/views/DashboardView.tsx`     | Stage pipeline matrix, KPIs, batch inspection, dispatches, component stock                         |
| `orders`         | `src/views/OrdersView.tsx`        | Production orders (`planning` / `in_progress`), 10+ row BOM allocation matrix, printable job cards |
| `vendor-pending` | `src/views/VendorPendingView.tsx` | Expediting vendor-sourced pending BOM lines, WhatsApp vendor reminders, bulk receipts              |
| `clients`        | `src/views/ClientsView.tsx`       | Client / party CRM (`clients` table: name, company, email, phone, preferences, status)             |
| `items`          | `src/views/ItemsView.tsx`         | Item catalogue (`items`), inward batches (`inward_batches`), stock receipts, batch allocations     |
| `suppliers`      | `src/views/SuppliersView.tsx`     | Supplier / vendor directory (`suppliers` table with categories & contact fields)                   |
| `outward`        | `src/views/OutwardView.tsx`       | Stage transitions (`stage_movements`), multi-batch splits, scrap, customer dispatches              |
| `order-history`  | `src/views/OrderHistoryView.tsx`  | Completed orders archive, reopen, and `repeat_production_order` cloning                            |

### 3.2 Core Infrastructure (`src/lib/`, `src/components/`)

- **Authentication & RBAC (`src/lib/auth.tsx`, `src/lib/types/auth.ts`):**
  - 10 roles defined in `ROLE_DEFINITIONS`: `admin`, `inward_manager`, `coloring_operator`, `printing_operator`, `filling_operator`, `packaging_operator`, `stock_manager`, `dispatch_manager`, `vendor_manager`, `viewer`.
  - View gating via `canAccessView(role, view)` and action gating via `canPerformAction(role, action)` (`inward`, `stage_move`, `dispatch`, `manage_orders`, `manage_items`, `manage_suppliers`, `manage_clients`, `reverse_allocation`).
  - Fetches `user_profiles` from Supabase on session init with metadata fallback; supports `ffstock_dev_mock_role` in `import.meta.env.DEV` only.
- **Query & Cache Layer (`src/lib/queries/`, `src/lib/cache.ts`):**
  - Modularized queries: `vendor-portal.ts`, `batches.ts`, `components.ts`, `core.ts`, `dispatches.ts`, `items.ts`, `movements.ts`, `stages.ts`, `suppliers.ts`, `allocations.ts`, re-exported via `src/lib/queries/index.ts` and `src/lib/queries.ts`.
  - In-memory TTL & in-flight deduplication via `fetchWithCache` and `invalidateCache`.
- **Shared UI Primitives (`src/components/ui/`):**
  - `PageHeader`, `Card`, `Field`, `TableScrollContainer` (`layout.tsx`)
  - `Button` (`Button.tsx`), `Modal`, `ConfirmModal` (`Modal.tsx`)
  - `Badge`, `ItemCategoryBadge`, `ColorBadge`, `PrintingBadge` (`badges.tsx`)
  - `SearchInput`, `Select`, etc. (`inputs.tsx`), `ErrorBanner`, `EmptyState`, `TableSkeleton`, `CardSkeleton` (`feedback.tsx`)
  - `inputClass`, `buttonPrimary`, `buttonGhost` (`styles.ts`), `ToastProvider` / `useToast` (`Toast.tsx`)
  - `GlobalSearchModal.tsx` (Ctrl+K / `/` omni-search navigating via `NavigationContext`).

---

## 4. Database, Migrations, Auth & Integrations

### 4.1 Existing Order-Related Schema (`supabase/migrations/20260920000000_add_vendor_portal_schema.sql`, `20261118000000_sync_order_allocations_to_inward_stock.sql`)

- `clients`: `id`, `name`, `company_name`, `email`, `phone`, `preferences`, `status` (`active` | `inactive`), `created_at`.
- `production_orders`: `id`, `order_no` (auto `PO-YYYY-XXX` via `generate_order_no()`), `client_id` (FK `clients`), `product_name`, `variants` (`jsonb`), `total_qty`, `due_date`, `status` (`planning` | `in_progress` | `completed` | `cancelled`), `notes`, `completed_at`, `created_at`.
- `bom_categories`: 10 seeded component categories (`Bottles`, `Raw Material`, `Sticker`, `Box`, `Atomizer`, `Cap`, `Coating`, `Printing`, `Inner Outer`, `Cellophane`).
- `material_allocations`: Tracks physical procurement & service milestone receipt (`vendor` vs `stock`, `status`: `'pending' | 'received'`, `inward_batch_id`, `receipt_id`).

### 4.2 Security & RLS Baseline (`supabase/migrations/20260923000000_secure_rbac_profiles_and_rls.sql`)

- RLS is enabled on all tables.
- Mutation privileges (`INSERT`, `UPDATE`, `DELETE`) were revoked from `anon` on core operational tables (`inward_batches`, `stage_movements`, `dispatches`, `batch_allocations`, `item_stock_receipts`, `items`, `suppliers`, `clients`, `production_orders`) and granted to `authenticated`; `anon` retains `SELECT` for kiosk displays.
- Note: `material_allocations` and `bom_categories` in `20260920000000` had `shared_*` policies for `anon, authenticated`; any new Follow Up tables must follow the stricter `20260923000000` pattern (`SELECT` for `authenticated`/`anon` as appropriate, mutations strictly for `authenticated` with role enforcement).

### 4.3 Environment & Third-Party Dependencies

- `.env.example` requires only `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. No secrets are committed; `service_role` is never used in the frontend.
- `VendorPendingView.tsx` uses `normalizePhoneForWhatsApp` (`src/lib/utils.ts`) to construct `https://wa.me/...` deep links and clipboard copy reminders (zero external paid API dependencies).

---

## 5. Gap Analysis: Why a Dedicated Follow Up Page Is Needed

| Existing Capability     | What Exists Today                                                                    | What Is Missing for Follow Up                                                                                                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OrdersView.tsx`        | Tracks BOM procurement/stock receipt (`pending` / `received`) across 10+ components. | Does not track pre-order confirmation, artwork/keyline exchange with the party, color shade approval, printing `+positive` readiness, or step-wise custom follow-up messages.                                             |
| `VendorPendingView.tsx` | Aggregates vendor-sourced BOM rows awaiting physical delivery.                       | Only shows `source = 'vendor'` & `status = 'pending'` rows; does not capture `Yes` / `No` / `Pending` states or client-side approvals (order confirm, box keyline to party, box design received, bottle colour approval). |
| `OrderHistoryView.tsx`  | Archives completed orders.                                                           | Has no pre-production follow-up history or step notes.                                                                                                                                                                    |

**Conclusion:** The Follow Up coordinator currently has no structured screen to track the 15 end-to-end commercial, artwork, approval, and vendor ordering checkpoints per order.

---

## 6. Git Status & Technical Debt Baseline

### 6.1 Git Working Tree (Preserved)

Branch `main` is aligned with `origin/main` (`e4e7ff4`). Existing local user work in the working tree **must not be overwritten or reverted**:

- Modified: `scripts/backup.js`
- Untracked: `scripts/export_backup_to_excel.py`, `scripts/reset_inventory_to_zero.sql`

### 6.2 Existing Build, Lint, Typecheck & Test Baseline

Executed prior to any design/code changes (`npm run check` and individual scripts):

| Check            | Command             | Baseline Result                 | Observed Details                                                                                                                                                                                                                                                                |
| ---------------- | ------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TypeScript       | `npm run typecheck` | **FAIL (9 errors)**             | Pre-existing errors: 1 unused import (`ProductionOrder`) in `src/views/VendorPendingView.tsx:50`; 8 type mismatches in `src/views/vendor-pending/__tests__/vendorPendingGrouping.test.ts` (`updated_at`, `contact`, missing `sort_order`/`received_at`/`remarks`/`created_at`). |
| ESLint           | `npm run lint`      | **FAIL (4 errors, 6 warnings)** | Pre-existing errors: unused `ProductionOrder` in `VendorPendingView.tsx:50`; 3 `@typescript-eslint/no-explicit-any` in `vendorPendingGrouping.test.ts`. Warnings: 6 `react-refresh/only-export-components` in `Toast.tsx`, `ui.tsx`, `auth.tsx`.                                |
| Unit Tests       | `npm run test`      | **PASS (11 files, 127 tests)**  | `vitest run` completed in `2.24s`; all 127 existing tests pass.                                                                                                                                                                                                                 |
| Production Build | `npm run build`     | **PASS**                        | `vite build` (`v6.4.3`) bundled `dist/` cleanly in `6.96s` (Vite does not run `tsc`).                                                                                                                                                                                           |

### 6.3 Existing Technical Debt Register

| ID    | Observation                                                                                                                  | Impact on Follow Up Feature                                                                                                                                                                                  |
| ----- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| TD-01 | Pre-existing `typecheck` and `lint` failures in `VendorPendingView.tsx` and `vendorPendingGrouping.test.ts`.                 | `npm run check` (`typecheck && lint && test && build`) will continue to fail unless those pre-existing errors are remediated or verified separately.                                                         |
| TD-02 | `AppShell.tsx` top desktop nav currently holds 8 items (`lg:flex`).                                                          | Adding a 9th tab (`Follow Up`) requires verifying horizontal fit at `1024px` (`lg`) and `1280px` (`xl`) and mobile bottom-bar ordering (`slice(0, 4)` + `More`).                                             |
| TD-03 | `supabase/setup.sql` ends at `20260926000000` (already missing `20261118000000_sync_order_allocations_to_inward_stock.sql`). | Incremental `supabase/migrations/*.sql` is the authoritative schema chain; append `20261130000000` idempotently to `supabase/setup.sql` for Follow Up parity without altering out-of-scope `20261118` drift. |
| TD-04 | Client-side state routing (`View` in `src/App.tsx`) has no URL query/hash deep-linking.                                      | Cross-view navigation (e.g., from `OrdersView` or `GlobalSearchModal` to `Follow Up`) must pass `initialOrderId` / `initialClientId` via `NavigationContext`.                                                |

---

## 7. Missing Information & Assumptions Register

The following ambiguities are flagged explicitly here (and detailed in `docs/10-risks-and-open-decisions.md`) so they are resolved rather than silently assumed:

1. **Scope of Orders on Follow Up Page:** Should Follow Up automatically track every active `production_orders` record (including `'planning'` and `'in_progress'`), or should coordinators also be able to create a pre-order inquiry before a `production_order` exists? _(Proposed default: 1:1 link with `production_orders` + a "Quick Create Order" button on the Follow Up page.)_
2. **Exact Keyline Step Split:** User specified `"order confirm ke baad aayega box keyline send ,received etc, send box keyline to the party"`. Plan models two sequential steps (`Box Keyline Received` from vendor/die-maker and `Send Box Keyline to Party` to client), both with `Yes / No / Pending` + `Custom Message`. Confirm whether both steps are needed or should be merged.
3. **Optional "N/A" State:** For clear/uncoated bottles or orders without insert cards/stickers, confirm whether `Yes / No / Pending` is sufficient (using Custom Message e.g. `"Not required"`) or if a 4th `N/A` state should be added later.
4. **Role Permissions:** Should `dispatch_manager` or `stock_manager` have read-only visibility on Follow Up, and is `vendor_manager` + `admin` the right write boundary?

**Gate 1 Status:** Passed. Repository, stack, schema, RBAC, UI conventions, and baseline defects are fully audited.
