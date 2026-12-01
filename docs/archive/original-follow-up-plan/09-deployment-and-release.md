# 09. Deployment, Release and Post-Deployment Monitoring Plan

## 1. Pre-Deployment Checklist

1. **Environment Variables:** Verify `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are configured in Vercel Project Settings (no `service_role` key anywhere in frontend env).
2. **Code Quality Gate:**
   - All Follow Up unit tests (`auth.test.ts`, `followUpUtils.test.ts`, `follow-up.test.ts`) pass.
   - Zero TypeScript errors and zero ESLint errors on all new/modified files (and optionally `FU-00` fixes pre-existing `VendorPendingView.tsx` / `vendorPendingGrouping.test.ts` errors so `npm run check` exits `0`).
   - `npm run build` produces clean `dist/` bundle.
3. **Database Backup Before Migration:**
   - Run `npm run backup` (or Supabase Dashboard snapshot) before executing the SQL migration in production.
4. **Security & Headers:**
   - Verify `vercel.json` SPA rewrite (`/(.*) -> /index.html`) and immutable asset caching remain intact.
   - Verify Supabase Auth Site URL & Redirect URLs include the production Vercel domain.

---

## 2. Database Migration & Rollback Strategy

### Forward Deployment (`supabase/migrations/20261130000000_add_order_follow_ups.sql`)

- Execute **before** deploying the frontend commit to Vercel (so existing users never hit `PGRST205` missing-table errors).
- Script is 100% idempotent (`CREATE TABLE IF NOT EXISTS`, `ON CONFLICT DO UPDATE / DO NOTHING`, `DROP TRIGGER IF EXISTS`).
- Verify post-SQL execution:
  ```sql
  SELECT count(*) FROM public.follow_up_stages; -- Expected: 15
  SELECT order_id, count(*) FROM public.order_follow_up_steps GROUP BY order_id HAVING count(*) <> 15; -- Expected: 0 rows
  ```

### Rollback Strategy (Safe & Non-Destructive First)

- **Frontend Rollback:** Instant 1-click rollback to previous Vercel deployment (`Vercel Dashboard -> Deployments -> Promote Previous`). Existing `OrdersView` and `VendorPendingView` continue working unaffected because `order_follow_up_steps` is additive.
- **Trigger Rollback (if order creation encounters any issue):**
  ```sql
  DROP TRIGGER IF EXISTS trg_init_order_follow_up ON public.production_orders;
  ```
- **Full Schema Revert (only if completely abandoning feature):**
  ```sql
  DROP TRIGGER IF EXISTS trg_init_order_follow_up ON public.production_orders;
  DROP FUNCTION IF EXISTS public.trg_production_order_init_follow_up();
  DROP FUNCTION IF EXISTS public.init_order_follow_up(uuid);
  DROP TABLE IF EXISTS public.order_follow_up_steps;
  DROP TABLE IF EXISTS public.follow_up_stages;
  ```

---

## 3. Production Smoke-Test Script (Post-Deploy)

Execute immediately after Vercel deployment completes:

1. Sign in as `vendor@factory.local` (`vendor_manager`).
2. Confirm **Follow Up** tab appears in header without wrapping.
3. Open **Follow Up** -> verify existing active orders appear with 15 steps each.
4. Pick a test/active order -> toggle `Order Confirmed` to `Yes`, enter a test `Custom Message`, blur/save, hard-refresh page (`Ctrl+Shift+R`), confirm persisted values remain.
5. Revert test change back to original state (or delete test order).
6. Sign in as `auditor@factory.local` (`viewer`) -> confirm **Follow Up** tab loads in read-only mode and controls are disabled.
7. Open `OrdersView` -> create a temporary test order -> confirm **Follow Up** automatically shows the new order with 15 `Pending` steps -> delete test order.

---

## 4. Post-Deployment Monitoring & Operations

| Signal                                      | Where to Monitor                                        | Threshold / Action                                                                                   |
| ------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Database & RLS errors (`42501`, `PGRST*`)   | Supabase Dashboard -> Logs -> API & Postgres            | Investigate any `42501` spikes (indicates role profile mismatch or unauthenticated mutation attempt) |
| Frontend JS runtime exceptions              | Browser console / Vercel Logs / `ErrorBoundary` reports | Hotfix or Vercel rollback on any S0/S1 UI crash                                                      |
| Query latency on `fetchOrdersWithFollowUps` | Supabase Dashboard -> Query Performance                 | Verify `idx_follow_up_steps_order_sort` index usage if active order count grows > 500                |
| Backup script coverage                      | `scripts/backup.js`                                     | Include `follow_up_stages` and `order_follow_up_steps` in regular JSON/Excel backup runs             |
| Realtime connection health                  | Supabase Realtime Inspector / client network tab        | Verify `follow_up_realtime_changes` subscribes cleanly without reconnect loops                       |

### Operational Maintenance Notes

- Adding a new standard follow-up milestone in the future only requires inserting a row into `follow_up_stages` (and optionally running `init_order_follow_up` on open orders).
- **Known Scope Limitations (MVP):**
  - Follow-up step history retains the latest status, latest `custom_message`, `updated_by`, and `updated_at` per step (not a multi-entry chat thread per step).
  - External WhatsApp sending opens `wa.me` in a new tab/app rather than automated server-side WhatsApp Business API delivery.
