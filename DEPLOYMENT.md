# Deployment Guide

See [docs/09-deployment-and-release.md](docs/09-deployment-and-release.md) (archived follow-up notes) and [IMPLEMENTATION_PLAN_FINAL.md](IMPLEMENTATION_PLAN_FINAL.md) for current release and rollback procedures.

## Required Deployment Order (Printing Details & Storage Hardening Release)

1. **Back up the production database first:**
   Set `SUPABASE_SERVICE_ROLE_KEY` (or `BACKUP_EMAIL` / `BACKUP_PASSWORD`) in the backup runner environment (never in `VITE_*` client build vars):
   ```bash
   SUPABASE_SERVICE_ROLE_KEY=... npm run backup
   ```
2. **Verify and apply database migrations in Supabase SQL Editor BEFORE deploying the frontend:**
   - Ensure `20261118000000` through `20261208000000` are applied.
   - Apply `supabase/migrations/20261209000000_add_printing_details_to_allocations.sql` (adds structured `printing_details` JSONB + normalization/guard triggers + `repeat_production_order` cloning; also synced in `supabase/setup.sql`).
   - Apply `supabase/migrations/20261209120000_harden_batch_images_storage_rls.sql` (revokes anonymous `storage.objects` listing/upload/delete on `batch-images` and blocks `image/svg+xml`; also synced in `supabase/setup.sql` Part 34).
   - Apply `supabase/migrations/20261210000000_add_order_date_and_mandatory_due_date.sql` (adds `order_date`, enforces mandatory `due_date` on create, updates `repeat_production_order`).
   - Apply `supabase/migrations/20261210120000_fix_orders_printing_and_date_constraints.sql` (idempotent `order_date` + `printing_details` repair, `due_date >= order_date` table constraint, and canonical `repeat_production_order`).
   - Apply `supabase/migrations/20261210140000_concurrency_performance_and_locking_hardening.sql` (adds `material_allocations.updated_at` optimistic concurrency, deadlocking/RBAC hardening for stage movement & dispatch RPCs, composite indexes, and InitPlan RLS optimizations).
   - Verify in Supabase SQL Editor:
     - `follow_up_stages` has exactly 9 active canonical steps (`1..9`), including `sticker_dimension_to_party` and `sticker_design_received`, and none of the 8 deprecated step keys.
     - Existing non-cancelled `production_orders` received backfilled `sticker_dimension_to_party` and `sticker_design_received` steps (`status = 'pending'`), and any non-empty `custom_message` from removed steps was preserved in `production_orders.notes`.
     - `public.order_batch_details` exists with `trg_order_batch_details_guard`, `authenticated`-only RLS (`is_follow_up_editor()` + active-order write checks), and `anon` queries fail closed (`42501`).
     - `material_allocations.printing_details` exists with `trg_guard_material_allocations_insert` and updated `guard_material_allocations_update()`.
     - `storage.objects` has only `batch_images_authenticated_read`, `batch_images_authenticated_insert`, and `batch_images_authenticated_delete` for `bucket_id = 'batch-images'`.
     - `pg_publication_tables` under `supabase_realtime` contains `production_orders`, `order_follow_up_steps`, `material_allocations`, and `order_batch_details`.
     - `repeat_production_order(uuid)` clones `order_batch_details` and `printing_details` deterministically.
3. **Production Auth & Credential Hygiene (Supabase Dashboard):**
   - Rotate all workstation passwords originally seeded by `20260923000000_secure_rbac_profiles_and_rls.sql` (never leave the default `Factory2026!` password active in production).
   - Confirm public email signups are disabled in Supabase Dashboard → **Authentication → Providers → Email** if operators are provisioned solely by admins.
4. **Run local quality gates & vulnerability audit:**
   ```bash
   npm audit --omit=dev
   npm run check
   npm run test:e2e
   ```
5. **Build & deploy the frontend (`dist/`) to Vercel:**
   - CI (`.github/workflows/ci.yml`) runs `npm ci` + `npm run check` on pushes and PRs.
   - Build command: `npm run build` | Output directory: `dist`
   - `vercel.json` enforces SPA rewrites, immutable asset caching, Content Security Policy (`CSP` permitting self + Supabase + Google Fonts), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy`.
6. **Run post-deploy smoke verification:**
   - Sign in with real credentials (`admin`, `vendor_manager`, `stock_manager`, `viewer` workstation accounts).
   - Confirm unauthenticated API requests via `anon` key return `42501` (`permission denied`) and anonymous `batch-images` storage uploads/deletes are rejected.
   - Expand an active order, verify Section 1 (`1,5,2,7,8,3`), Section 2 (`2,3,4,1`), Section 4 (`Sticker Dimension to Party` → `Sticker Design Received` → `Sticker`), edit structured Printing details, add multi-fragrance `Batch Details` in Section 6, reload, and verify `Print`, `Export CSV`, `Order History`, and `Repeat Order`.
