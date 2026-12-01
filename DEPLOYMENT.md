# Deployment Guide

See [docs/09-deployment-and-release.md](docs/09-deployment-and-release.md) for the complete release runbook and rollback SQL.

## Required Deployment Order (Follow Up Release)

1. **Back up the production database first:**
   ```bash
   npm run backup
   ```
2. **Apply the database migration in Supabase SQL Editor BEFORE deploying the frontend:**
   - Run `supabase/migrations/20261130000000_add_order_follow_ups.sql` (idempotent; also included as Part 29 in `supabase/setup.sql`).
   - Run the verification queries in [docs/09-deployment-and-release.md](docs/09-deployment-and-release.md) §2 to confirm:
     - `follow_up_stages` has `15` rows.
     - Zero non-cancelled `production_orders` have `<> 15` rows in `order_follow_up_steps`.
     - `supabase_realtime` includes both `order_follow_up_steps` and `production_orders`.
3. **Build & deploy the frontend (`dist/`) to Vercel:**
   - Build command: `npm run build`
   - Output directory: `dist`
   - `vercel.json` handles SPA rewrites (`/(.*) -> /index.html`) and immutable asset headers.
4. **Run the post-deploy smoke test** ([docs/09-deployment-and-release.md](docs/09-deployment-and-release.md) §3) using `@ffstock.internal` credentials (`vendor@ffstock.internal` and `auditor@ffstock.internal`).
5. **Post-deploy (`FU-09`):** After rollout stabilizes, extend `scripts/backup.js` (`TABLES` and `TABLE_DDL`) to include `follow_up_stages` and `order_follow_up_steps` (`optional: true`).
