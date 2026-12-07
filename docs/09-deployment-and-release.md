> **Archival Status:** Historical Follow Up deployment notes (`docs/01`–`docs/10`). See [`../DEPLOYMENT.md`](../DEPLOYMENT.md) and [`../ENVIRONMENT_VARIABLES.md`](../ENVIRONMENT_VARIABLES.md) for current deployment procedures.

# 09. Deployment, Release and Post-Deployment Monitoring Plan

## 1. Pre-Deployment Checklist

1. **Environment Variables:** Verify `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are configured in Vercel Project Settings (no `service_role` key anywhere in frontend env).
2. **Code Quality Gate:**
   - Task `FU-00` + all Follow Up changes complete (`auth.test.ts`, `utils.test.ts`, `followUpUtils.test.ts`, `follow-up.test.ts` pass).
   - `npm run check` (`typecheck && lint && test && build`) exits **`0`** cleanly.
3. **Database Backup Before Migration:**
   - Run `npm run backup` (or Supabase Dashboard snapshot) before executing the SQL migration in production.
4. **Security & Headers:**
   - Verify `vercel.json` SPA rewrite (`/(.*) -> /index.html`) and immutable asset caching remain intact.
   - Verify Supabase Auth Site URL & Redirect URLs include the production Vercel domain.

---

## 2. Database Migration & Rollback Strategy

### Forward Deployment (`supabase/migrations/20261130000000_add_order_follow_ups.sql`)

- Execute **before** deploying the frontend commit to Vercel (so existing users never hit `PGRST205` missing-table errors).
- Script is 100% idempotent (`CREATE TABLE IF NOT EXISTS`, `ON CONFLICT DO UPDATE / DO NOTHING`, `DROP TRIGGER IF EXISTS`, guarded `ALTER PUBLICATION`).
- Verify post-SQL execution:
  ```sql
  SELECT count(*) FROM public.follow_up_stages; -- Expected: 15
  SELECT po.id, po.order_no, count(s.id) AS step_count
  FROM public.production_orders po
  LEFT JOIN public.order_follow_up_steps s ON s.order_id = po.id
  WHERE po.status <> 'cancelled'
  GROUP BY po.id, po.order_no
  HAVING count(s.id) <> 15; -- Expected: 0 rows
  SELECT tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename IN ('order_follow_up_steps', 'production_orders'); -- Expected: 2 rows
  ```

### Rollback Strategy (Safe & Non-Destructive First)

- **Frontend Rollback:** Instant 1-click rollback to previous Vercel deployment (`Vercel Dashboard -> Deployments -> Promote Previous`). Existing `OrdersView` and `VendorPendingView` continue working unaffected because `order_follow_up_steps` is additive.
- **Trigger Rollback (if order creation encounters any issue):**
  ```sql
  DROP TRIGGER IF EXISTS trg_init_order_follow_up ON public.production_orders;
  ```
- **Full Schema Revert (only if completely abandoning Follow Up tables; keep `user_profiles` hardening intact):**
  ```sql
  DROP TRIGGER IF EXISTS trg_init_order_follow_up ON public.production_orders;
  DROP FUNCTION IF EXISTS public.trg_production_order_init_follow_up();
  DROP FUNCTION IF EXISTS public.init_order_follow_up(uuid);
  DROP TABLE IF EXISTS public.order_follow_up_steps;
  DROP FUNCTION IF EXISTS public.update_order_follow_up_step_audit();
  DROP TABLE IF EXISTS public.follow_up_stages;
  DROP FUNCTION IF EXISTS public.is_follow_up_editor();
  ```

---

## 3. Production Smoke-Test Script (Post-Deploy)

_(Note: Seeded production accounts from `20260926000000_production_readiness_consolidation.sql` use `@ffstock.internal`.)_

Execute immediately after Vercel deployment completes:

1. Sign in as `vendor@ffstock.internal` (`vendor_manager`).
2. Confirm **Follow Up** tab appears in header without wrapping or overflowing at `1024px`, `1280px`, and `1536px+`.
3. Open **Follow Up** -> verify existing active orders appear with 15 steps each and untouched steps show no false `"Updated by"` timestamp.
4. Pick a test/active order -> toggle `Order Confirmed` to `Yes`, enter a test `Custom Message`, blur/save, hard-refresh page (`Ctrl+Shift+R`), confirm persisted values and server-stamped `updated_by` (`Procurement Officer`) remain.
5. Revert test change back to original state (or delete test order).
6. Sign in as `auditor@ffstock.internal` (`viewer`) -> confirm **Follow Up** tab loads in read-only mode, controls are disabled, and direct DB write/escalation attempts fail.
7. Sign back in as `vendor@ffstock.internal`, open `OrdersView` -> create a temporary test order -> click `"Follow Up"` button on the card -> confirm **Follow Up** opens that exact order expanded with 15 `Pending` steps -> delete temporary test order.

---

## 4. Post-Deployment Monitoring & Operations

| Signal                                      | Where to Monitor                                        | Threshold / Action                                                                                                                                                                           |
| ------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database & RLS errors (`42501`, `PGRST*`)   | Supabase Dashboard -> Logs -> API & Postgres            | Investigate any `42501` spikes (indicates role profile mismatch or unauthenticated mutation attempt)                                                                                         |
| Frontend JS runtime exceptions              | Browser console / Vercel Logs / `ErrorBoundary` reports | Hotfix or Vercel rollback on any S0/S1 UI crash                                                                                                                                              |
| Query latency on `fetchOrdersWithFollowUps` | Supabase Dashboard -> Query Performance                 | Verify `idx_follow_up_steps_order_sort` index usage & chunking if active order count grows > 500                                                                                             |
| Backup script coverage                      | `scripts/backup.js`                                     | Post-release operational task (`FU-09`): add `follow_up_stages` and `order_follow_up_steps` (with `optional: true`) to `TABLES` and `TABLE_DDL` while preserving local `user_profiles` edits |
| Realtime connection health                  | Supabase Realtime Inspector / client network tab        | Verify `follow_up_realtime_changes` subscribes cleanly without reconnect loops                                                                                                               |

### Operational Maintenance Notes

- Adding a new standard follow-up milestone in the future only requires inserting a row into `follow_up_stages` (and optionally running `init_order_follow_up` on open orders).
- **Known Scope Limitations (MVP):**
  - Follow-up step history retains the latest status, latest `custom_message`, `updated_by`, and `updated_at` per step (not a multi-entry chat thread per step).
  - External WhatsApp sending opens `wa.me` in a new tab/app rather than automated server-side WhatsApp Business API delivery.
