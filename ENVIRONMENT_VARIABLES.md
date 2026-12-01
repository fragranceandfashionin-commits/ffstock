# Environment Variables

`ffstock` uses Vite build-time environment variables (`.env`, gitignored; template in `.env.example`).

| Variable | Required | Scope | Description |
|---|---|---|---|
| `VITE_SUPABASE_URL` | Yes | Public (Client + Scripts) | Supabase project URL (`https://<project-ref>.supabase.co`). Validated at startup in `src/lib/supabase.ts`. |
| `VITE_SUPABASE_ANON_KEY` | Yes | Public (Client + Scripts) | Supabase project `anon` (public) key. Never place `service_role` keys in `VITE_*` variables or frontend code. |

## Setup

```bash
cp .env.example .env
```

Configure the same two `VITE_*` variables in Vercel Project Settings before running production builds.
