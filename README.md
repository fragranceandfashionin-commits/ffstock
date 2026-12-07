# ffstock — Batch Ledger Inventory System

Batch-wise inventory ledger for bottle production. Tracks **inward batches** from suppliers, **movements** between production stages (Raw Stock → Coloring → Printing → Filling → Packaging → Ready), and **dispatches** to customers with invoice numbers.

Current stock is **never stored** — it is computed from the ledger (inward − movements − dispatches), and quantity rules are enforced **at the database level** with triggers, so the UI cannot record impossible numbers.

## Stack

- [Vite](https://vitejs.dev/) + [React 18](https://react.dev/) + [TypeScript](https://www.typescriptlang.org/) (strict mode)
- [Tailwind CSS](https://tailwindcss.com/) v3
- [Supabase](https://supabase.com/) (PostgreSQL + Row Level Security)

## One-time setup

### 1. Create a Supabase project

Create a project at [supabase.com](https://supabase.com). Note your **project ref** (the part of the URL before `.supabase.co`).

### 2. Run the database migrations

In the Supabase Dashboard → **SQL Editor**, paste and run the single consolidated `supabase/setup.sql` (or apply the individual migrations in `supabase/migrations/` sequentially):

- `supabase/setup.sql` executes all schema definitions, stages, append-only ledger integrity triggers, public storage buckets, BOM component tracking, atomic movement/split RPCs, and server-side analytical stock views in a single idempotent script.

> All migrations and `supabase/setup.sql` are 100% idempotent and can be safely re-run without data loss.

### 3. Configure environment variables

```bash
cp .env.example .env
```

Then open `.env` and fill in:

| Variable                 | Where to find it                                                                   |
| ------------------------ | ---------------------------------------------------------------------------------- |
| `VITE_SUPABASE_URL`      | Supabase Dashboard → **Project Settings → API → Project URL**                      |
| `VITE_SUPABASE_ANON_KEY` | Supabase Dashboard → **Project Settings → API → Project API keys → `anon public`** |

Use the **anon** key, never `service_role` — the anon key is designed to be safe in the browser, `service_role` bypasses RLS and would be a critical leak.

### 4. Install and run

```bash
npm ci        # install dependencies (reproducible)
npm run dev   # start the dev server at http://localhost:5173
```

If `.env` is missing or misconfigured, the app shows a readable error screen explaining exactly what to fix — it never fails silently.

## Scripts

| Command             | Purpose                                                                        |
| ------------------- | ------------------------------------------------------------------------------ |
| `npm run dev`       | Start the Vite dev server                                                      |
| `npm run build`     | Production build to `dist/`                                                    |
| `npm run preview`   | Serve the production build locally                                             |
| `npm run typecheck` | TypeScript strict type checking (no emit)                                      |
| `npm run lint`      | ESLint over the whole project                                                  |
| `npm run test`      | Run Vitest unit, query, and RTL component tests                                |
| `npm run test:e2e`  | Run Playwright Chromium responsive smoke tests                                 |
| `npm run backup`    | Export full JSON + SQL schema backup (`SUPABASE_SERVICE_ROLE_KEY` recommended) |
| `npm run check`     | Everything: typecheck + lint + test + build (run before deploy)                |

## Security model

- **Authenticated Row Level Security is enforced on every table and view.** Migration `20261206000000_orders_rbac_stock_and_rls_hardening.sql` revokes `anon` read/write access on operational tables and views, requiring authenticated Supabase sessions with role-scoped RLS across 10 workstation roles. Server maintenance scripts (`scripts/backup.js`) prefer `SUPABASE_SERVICE_ROLE_KEY` (server-side only, never exposed to `VITE_*`).
- **Least privilege.** Policies grant the anon role exactly what the UI does and nothing more:

  | table                           | anon / authenticated                                                                            |
  | ------------------------------- | ----------------------------------------------------------------------------------------------- |
  | `stages`                        | SELECT                                                                                          |
  | `suppliers`, `items`            | SELECT, INSERT, DELETE                                                                          |
  | `inward_batches`                | SELECT, INSERT, DELETE (only while the batch has no movements/dispatches — enforced by trigger) |
  | `stage_movements`, `dispatches` | SELECT, INSERT                                                                                  |

- **Append-only ledger.** `inward_batches`, `stage_movements`, and `dispatches` reject `UPDATE` at the database level — recorded history cannot be silently altered, which is what makes the computed stock trustworthy. A batch can be `DELETE`d only while it has no movements or dispatches (a typo caught before any stock moves); once it has history it is locked, and corrections are made by inserting a **reversal movement** (SQL pattern is in the migration file).
- **Quantity integrity.** Positive-integer checks on every quantity column, and `BEFORE INSERT` triggers reject movements/dispatches that exceed available stock for the batch.
- **No secrets in the repo.** `.env` is gitignored; `.env.example` documents the variables with placeholders only. `service_role` is never used.
- **Strict tooling.** `strict` TypeScript with `noUnusedLocals`/`noUnusedParameters`, ESLint, and an error boundary that surfaces configuration failures instead of a blank page.

## Deployment

Any static host works — the app is a pure client-side bundle.

- **Vercel:** import the repo; build command `npm run build`, output `dist/`.
- **Netlify:** build command `npm run build`, publish directory `dist`.
- Add the two `VITE_*` variables as build-time environment variables on the host.
- In Supabase Dashboard → **Project Settings → API → Authentication → URL Configuration**, add your production domain to the allowed **Site URL / Redirect URLs** (or enable a permissive CORS setting for the anon key if needed).

## Project structure

```
src/
  components/       UI shell, shared primitives, error boundary
  lib/
    supabase.ts     Supabase client + config validation + shared row types
    queries.ts      Data access (stages, batches, stock calculations)
    types.ts        App-level types
    utils.ts        Formatting helpers
  views/            7 primary navigation views (dashboard, orders, clients, items, suppliers, outward, order-history)
supabase/migrations/  Database schema + security hardening (apply in order)
```

See [IMPLEMENTATION_PLAN_FINAL.md](IMPLEMENTATION_PLAN_FINAL.md), [DEPLOYMENT.md](DEPLOYMENT.md), [ENVIRONMENT_VARIABLES.md](ENVIRONMENT_VARIABLES.md), [TESTING.md](TESTING.md), and [CHANGELOG.md](CHANGELOG.md) for operational details.

## FAQ

**Why is stock computed instead of stored?**
Storing running totals invites drift and desync. Computing from the append-only ledger means any two queries always agree, and every unit is traceable to an inward batch.

**I made a typo in a movement — how do I fix it?**
You don't edit it — you record the reversal. See the SQL pattern at the bottom of `supabase/migrations/20260813120000_harden_rls_and_ledger_integrity.sql`.

**Can I add login/roles later?**
Yes — the migrations already reference an `authenticated` role. Add Supabase Auth, a sign-in screen, and tighten the policies per role without changing the schema.
