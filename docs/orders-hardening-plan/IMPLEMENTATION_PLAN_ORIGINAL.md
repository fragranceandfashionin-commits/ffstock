# Original Implementation Plan (Pre-Audit Snapshot — 2026-12-04)

> **Status:** Preserved verbatim summary of the Stage-1 25-section plan prior to independent Red-Team Audit. Superseded by [IMPLEMENTATION_PLAN_AUDITED.md](./IMPLEMENTATION_PLAN_AUDITED.md).

## Original Open Decisions (OD-01 to OD-04)
- **OD-01:** Allow `vendor_manager` to revert own received BOMs, or grant `stock_manager` access to `Orders` view (`canAccessView('orders')`).
- **OD-02:** `source = 'stock'` non-bottle components (`Cap`, `Atomizer`, `Box`, `Sticker`, `Raw Material`) — no deduction currently happens in `v_component_stock`. Proposed informational `reserved_for_orders` indicator + relabel UI `"Stock Verified (Reserved)"`.
- **OD-03:** Should `Coating` / `Printing` (`Mark Done`) require `Bottles` on that order to be `received` first, or show a confirmation warning?
- **OD-04:** Confirm no unauthenticated kiosk displays rely on `anon` `SELECT` before revoking `anon` `SELECT`.

## Original Task Breakdown (T-01 to T-11)
- **T-01 (P0):** Complete & secure `scripts/backup.js` (`follow_up_stages`, `order_follow_up_steps`, `SUPABASE_SERVICE_ROLE_KEY`).
- **T-02 (P0):** Harden RLS on `clients`, `suppliers`, `items`, ledger tables; revoke `anon` `SELECT`; remove hardcoded password from `supabase/setup.sql`.
- **T-03 (P0):** Align reversal RBAC, fix `repeat_production_order` notes & `NULLIF(qty, 0)`, guard multi-row Cap/Atomizer/Box sync, transition `planning -> in_progress` on `stage_movements`.
- **T-04 (P0):** Sync `src/lib/auth.tsx` `canAccessView` / `canPerformAction` with DB.
- **T-05 (P1):** Fix `ReceiveAllocationModal.tsx` qty Backspace snap-back and add unassigned bottle batch picker (`inwardBatchId`).
- **T-06 (P1):** Fix `OrdersView.tsx` KPI cross-filtering, `Complete Order` follow-up warning, `Edit Order` BOM qty sync, unpin `initialOrderId` on focus/create, add `step="1"`.
- **T-07 (P1):** Single-layout `UnifiedOrderCard.tsx` via `useMediaQuery`, dedupe `handleOpenSku`, qty mismatch badge, finishing vs Bottles warning, expand `isServiceComponent`.
- **T-08 (P1):** Overdue vendor sorting in `vendorPendingGrouping.ts`, `loading={reassigning}` + unassign in `PendingBySupplierPanel.tsx`, distinguish physical vs stock vs finishing in `RecentlyInwardedPanel.tsx` & `BulkVendorReceiveModal.tsx`.
- **T-09 (P1):** Port `receivedProtectionCount` Delete guard, `qty_received`, batch pills, notes, follow-up summary, and mobile cards to `OrderHistoryView.tsx`; `<Modal>` in `ClientsView.tsx`.
- **T-10 (P2):** Add `.github/workflows/ci.yml`, `vercel.json` security headers, optimize `public/logo.png`, reduce Realtime cache invalidations.
- **T-11 (P2):** Add React component (`jsdom`) & Playwright E2E tests.
