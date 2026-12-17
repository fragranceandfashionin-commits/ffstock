# AGENTS.md

Task-specific navigation pointers for `ffstock`:

- **Database schema / RPC / RLS changes** → `supabase/migrations/`, `supabase/setup.sql`, `scripts/backup.js`, and `src/lib/__tests__/backup-script.test.ts`.
- **Orders, contextual sections & follow-ups** → `src/views/orders/orderContextualSections.ts` and `src/lib/queries/orders-unified.ts`.
- **Authentication & role permissions** → `src/lib/auth/index.ts` (split across `AuthProvider.tsx`, `AuthContext.ts`, and `permissions.ts`).
- **Reviewing diffs or PRs** → `CODING_STANDARDS.md` (consult during code review, not implementation).

## Environment Gotchas

- `npm run test:e2e` fails with `ERR_CONNECTION_REFUSED` inside sandboxes that block local port binding; run it with local network/port access enabled.
- `src/lib/supabase.ts` throws at module load if `VITE_SUPABASE_URL` or `VITE_SUPABASE_ANON_KEY` fail format validation (CI uses placeholder values matching `^https://[a-z0-9]+\.supabase\.co$` and `sb_...`).
- Git hook activation (`npm run prepare` → `git config core.hooksPath .githooks`) and commits require write access to `.git/`.

