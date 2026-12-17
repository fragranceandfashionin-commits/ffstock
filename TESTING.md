# Testing Guide

See [docs/08-testing-strategy.md](docs/08-testing-strategy.md) (archived follow-up baseline) and [IMPLEMENTATION_PLAN_FINAL.md](IMPLEMENTATION_PLAN_FINAL.md) for current acceptance criteria and SQL verification checks.

## Automated Commands

```bash
npm run typecheck   # tsc --noEmit across tsconfig.app.json, tsconfig.node.json, tsconfig.e2e.json
npm run lint        # eslint . --max-warnings=0
npm run test        # vitest run (node unit tests + jsdom React Testing Library UI suites)
npm run test:e2e    # playwright test (Chromium desktop, tablet, mobile responsive smoke checks)
npm run build       # vite build -> dist/
npm run check       # runs typecheck + lint + test + build sequentially
```

## Current Automated Coverage

- **Unit, Query & Component UI Tests (Vitest + RTL):** Run `npm run test` for live suite and test counts covering:
  - `src/components/__tests__/ReversalModal.test.tsx` (`jsdom` RTL): unified reversal modal validation, RBAC enforcement, `insertReversalMovement` submission, and safe modal-close on refresh error.
  - `src/views/orders/__tests__/BatchDetailsPanel.test.tsx` (`jsdom` RTL): `+ Add Fragrance` draft with Party Name auto-default, `+ Add Variant` & quick preset chips, subtotal math, validation (blank fragrance, duplicate variants, invalid qty), persisted row blur-commit & delete, and read-only lock.
  - `src/views/orders/__tests__/OrderPrintSheet.test.tsx` (`jsdom` RTL): `combined` (`orderConfirmationStep` + interleaved `orderedSlots` + `Batch Details`), `job_card` (section-grouped BOM + `Batch Details`), `follow_up` (gate + canonical 9 steps), and exclusion of all deprecated step keys.
  - `src/views/orders/__tests__/OrdersFilterAndKpi.test.tsx`, `OrdersSectionOrdering.test.tsx`, & `OrdersComponentMode.test.tsx` (`jsdom` RTL): `Overdue Vendor` KPI deep-link filtering, unconfirmed follow-up warnings on `Complete Order`, `Edit Order` BOM quantity sync toggle, `OD-03` finishing confirmation warning, DOM ordering (`1,5,2,7,8,3` in Section 1; `2,3,4,1` in Section 2; `Sticker Dimension to Party` → `Sticker Design Received` → `Sticker` in Section 4; `Raw Material` → `Batch Details` in Section 6), By Component mode, Checklist Matrix popover, and exclusion of all 8 deprecated step keys.
  - `src/views/orders/__tests__/OrderHistoryView.test.tsx` (`jsdom` RTL): `order.notes`, follow-up progress pill, read-only `Batch Details` summary, SKU/vendor metadata, clickable `batch_no` deep-linking, `Reopen Order Instead` protection guard on received/linked orders, and clean deletion for zero-received orders.
  - `src/views/orders/__tests__/ReceiveAllocationModal.test.tsx` (`jsdom` RTL): quantity Backspace clearing/validation, unassigned warehouse bottle batch fetching & submission (`inwardBatchId`), `OD-02` ledger-pure stock verification copy & reserved qty, LIFO Escape close.
  - `src/lib/__tests__/backup-script.test.ts`: verifies `scripts/backup.js` exports all 16 operational tables (including `order_batch_details`), 4 analytical stock views, and DDL coverage.
  - `src/lib/__tests__/orders-unified.test.ts`: 0-order short-circuit, 40-order chunking across `material_allocations`, `order_follow_up_steps`, and `order_batch_details`, `PGRST205` fallback, `.limit(100)` archive cap, and `pinnedOrderId` deduplication.
  - `src/views/orders/__tests__/orderContextualSections.test.ts`: interleaved `orderedSlots`, 0-based `displayIndexStart` (with duplicate rows), Section 6 `sort_order <= 10` vs `> 10` routing, `batch_details` search & CSV export.
  - `src/views/follow-up/__tests__/followUpUtils.test.ts`, `follow-up.test.ts`, `vendor-portal.test.ts` (`addOrderBatchDetail`, `updateOrderBatchDetail`, `deleteOrderBatchDetail`, `fetchCompletedOrders`), `orderBomSku.test.ts`, `orderBomUtils.test.ts`, `auth.test.ts`, `vendorPendingGrouping.test.ts`, `dashboardCalculations`, `outwardCalculations`, `fifo`, `cache`, `logger`, `search`, and `utils`.
- **Browser E2E Smoke Suite (Playwright Chromium):** `e2e/orders.spec.ts` (3 tests across `1440x900`, `768x1024`, and `375x812`) verifying initial bundle render, zero console/page errors, logo asset load, and zero horizontal overflow (requires local port binding outside sandbox).

## Live Database Verification (Pending Live DB Admin Credentials)

1. Run `SUPABASE_SERVICE_ROLE_KEY=... npm run backup` before applying migrations.
2. Apply `supabase/migrations/20261208000000_update_order_sections_and_batch_details.sql` (also synced in `supabase/setup.sql` Parts 29 & 33) and verify:
   - `follow_up_stages` contains 9 canonical active steps (`1..9`), active non-cancelled orders received `sticker_dimension_to_party` & `sticker_design_received`, and removed step notes were preserved in `production_orders.notes`.
   - `order_batch_details` enforces `is_follow_up_editor()` + active-order RLS, `anon` fails closed (`42501`), `deleteProductionOrder()` cascade and `auth.users` `ON DELETE SET NULL` succeed, and `repeat_production_order` clones `order_batch_details`.
3. Execute authenticated multi-role E2E QA (`admin`, `vendor_manager`, `stock_manager`, `viewer`) against staging Supabase.
