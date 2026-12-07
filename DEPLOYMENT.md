# Deployment Guide

See [docs/09-deployment-and-release.md](docs/09-deployment-and-release.md) (archived follow-up notes) and [IMPLEMENTATION_PLAN_FINAL.md](IMPLEMENTATION_PLAN_FINAL.md) for current release and rollback procedures.

## Required Deployment Order (Contextual Sections & Batch Details Release)

1. **Back up the production database first:**
   Set `SUPABASE_SERVICE_ROLE_KEY` (or `BACKUP_EMAIL` / `BACKUP_PASSWORD`) in the backup runner environment (never in `VITE_*` client build vars):
   ```bash
   SUPABASE_SERVICE_ROLE_KEY=... npm run backup
   ```
2. **Verify and apply database migrations in Supabase SQL Editor BEFORE deploying the frontend:**
   - Ensure `20261118000000` through `20261207000000` are applied.
   - Apply `supabase/migrations/20261208000000_update_order_sections_and_batch_details.sql` (also synced in `supabase/setup.sql` Parts 29 & 33 for fresh deployments).
   - Verify in Supabase SQL Editor:
     - `follow_up_stages` has exactly 9 active canonical steps (`1..9`), including `sticker_dimension_to_party` and `sticker_design_received`, and none of the 8 deprecated step keys.
     - Existing non-cancelled `production_orders` received backfilled `sticker_dimension_to_party` and `sticker_design_received` steps (`status = 'pending'`), and any non-empty `custom_message` from removed steps was preserved in `production_orders.notes`.
     - `public.order_batch_details` exists with `trg_order_batch_details_guard`, `authenticated`-only RLS (`is_follow_up_editor()` + active-order write checks), and `anon` queries fail closed (`42501`).
     - `pg_publication_tables` under `supabase_realtime` contains `production_orders`, `order_follow_up_steps`, `material_allocations`, and `order_batch_details`.
     - `repeat_production_order(uuid)` clones `order_batch_details` deterministically.
3. **Run local quality gates:**
   ```bash
   npm run check
   npm run test:e2e
   ```
4. **Build & deploy the frontend (`dist/`) to Vercel:**
   - CI (`.github/workflows/ci.yml`) runs `npm ci` + `npm run check` on pushes and PRs.
   - Build command: `npm run build` | Output directory: `dist`
   - `vercel.json` enforces SPA rewrites, immutable asset caching, Content Security Policy (`CSP`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy`.
5. **Run post-deploy smoke verification:**
   - Sign in with real credentials (`admin`, `vendor_manager`, `stock_manager`, `viewer` workstation accounts).
   - Confirm unauthenticated API requests via `anon` key return `42501` (`permission denied`).
   - Expand an active order, verify Section 1 (`1,5,2,7,8,3`), Section 2 (`2,3,4,1`), Section 4 (`Sticker Dimension to Party` → `Sticker Design Received` → `Sticker`), add multi-fragrance `Batch Details` in Section 6, reload, and verify `Print`, `Export CSV`, `Order History`, and `Repeat Order`.
