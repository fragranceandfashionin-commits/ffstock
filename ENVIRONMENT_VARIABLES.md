# Environment Variables

`ffstock` uses Vite build-time environment variables (`.env`, gitignored; template in `.env.example`).

| Variable | Required | Scope | Description |
|---|---|---|---|
| `VITE_SUPABASE_URL` | Yes | Public (Client + Scripts) | Supabase project URL (`https://<project-ref>.supabase.co`). Validated at startup in `src/lib/supabase.ts`. |
| `VITE_SUPABASE_ANON_KEY` | Yes | Public (Client + Scripts) | Supabase project `anon` (public) key. Never place `service_role` keys in `VITE_*` variables or frontend code. |
| `SUPABASE_SERVICE_ROLE_KEY` | For CLI Backups | Server / Local CLI Only (`scripts/backup.js`) | Privileged service role key used exclusively by `npm run backup` when `anon` `SELECT` is revoked. Never prefix with `VITE_` or expose to Vercel client builds. |
| `BACKUP_EMAIL` / `BACKUP_PASSWORD` | Optional | Server / Local CLI Only (`scripts/backup.js`) | Alternative authenticated user credentials for `npm run backup` if `SUPABASE_SERVICE_ROLE_KEY` is not used. |

## Setup

```bash
cp .env.example .env
```

Configure the same two `VITE_*` variables in Vercel Project Settings before running production builds.
