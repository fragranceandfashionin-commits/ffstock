# 06. Security, Reliability and Performance Plan

## 1. Security Checklist & Verification Procedures

| Control Area | Requirement & Implementation | Verification Procedure |
|---|---|---|
| **Input Validation** | Database `CHECK` constraints enforce `status IN ('yes', 'no', 'pending')` and `char_length(custom_message) <= 1000`. Frontend trims whitespace, enforces `maxLength={1000}`, and converts empty strings to `null`. | SQL migration verification + unit tests on sanitization helpers |
| **Authorization (RBAC)** | Frontend gates `follow-up` route in `canAccessView` and mutations via `canPerform('manage_follow_ups')` (`admin`, `vendor_manager`). Backend RLS revokes `INSERT`/`UPDATE`/`DELETE` from `anon` and restricts writes on `order_follow_up_steps` to `authenticated` users whose `public.user_profiles` has `role IN ('admin', 'vendor_manager')` and `is_active = true`. | `src/lib/__tests__/auth.test.ts` + Supabase SQL verification as `anon`, `viewer`, and `vendor_manager` |
| **Injection & XSS Prevention** | All Supabase queries use parameterized PostgREST / RPC bindings (no raw SQL string interpolation). All `custom_message` values render as React text nodes (no `dangerouslySetInnerHTML`). WhatsApp links encode text via `encodeURIComponent`. | Code review + unit tests on WhatsApp message builder |
| **Audit Trail Integrity** | `BEFORE UPDATE` trigger stamps `updated_at = now()` and `updated_by_user_id = auth.uid()`, preventing spoofing of user IDs. | SQL trigger inspection & update check |
| **Secrets & Env Protection** | Only `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are used client-side; `service_role` is never referenced. | `.env.example` check + `rg "service_role" src/` |
| **Security Headers** | Verify `vercel.json` / Vercel project headers (`X-Content-Type-Options`, `Referrer-Policy`, HTTPS enforced by Vercel & Supabase). | Post-deploy HTTP header inspection |
| **Dependency Hygiene** | Zero new npm packages required for Follow Up (`lucide-react`, `react`, `tailwindcss`, `@supabase/supabase-js` suffice). | `package.json` diff check + `npm audit` |

---

## 2. Reliability & Data Integrity

1. **Idempotent Provisioning (Duplicate Execution Protection):**
   - `init_order_follow_up(p_order_id)` uses `INSERT ... ON CONFLICT (order_id, step_key) DO NOTHING`. Trigger + manual call + repeated migration runs can never create duplicate step rows for the same `(order_id, step_key)`.
2. **Optimistic Update with Deterministic Rollback:**
   - Every status toggle or custom message save snapshots the previous step state; on Supabase error or timeout, the UI restores the exact previous state and shows an actionable `toast.error(getErrorMessage(err))`.
3. **Offline / Degraded Network Handling:**
   - `AppShell.tsx` already monitors `navigator.onLine`. In `FollowUpView.tsx`, unsaved `custom_message` drafts remain in local component state (`draftMessage`) if a save fails so the operator does not lose typed notes and can click Save again once reconnected.
4. **Graceful Migration Gap Handling:**
   - Extend `getErrorMessage` in `src/lib/utils.ts` for `PGRST205` mentioning `order_follow_up_steps` or `follow_up_stages` so an unmigrated database displays an exact SQL migration instruction instead of a cryptic PostgREST error.
5. **Backup & Recovery:**
   - Confirm `scripts/backup.js` (currently modified in user's local workspace — inspect before touching!) includes or does not break with the new `follow_up_stages` and `order_follow_up_steps` tables; document adding them to scheduled exports in `docs/09-deployment-and-release.md`.

---

## 3. Performance Plan & Measurable Targets

| Metric | Target | Design Mechanism |
|---|---|---|
| Initial `FollowUpView` query payload | `< 300ms` for 100 active orders (~1,500 step rows) | Single relational PostgREST query `production_orders` + `clients` + `order_follow_up_steps` backed by composite index `idx_follow_up_steps_order_sort(order_id, sort_order ASC)` |
| Single step status toggle latency (perceived) | `< 50ms` UI response; `< 250ms` DB commit | Optimistic state update + primary key `UPDATE ... WHERE id = $1` |
| Typing in `Custom Message` | Zero lag (`60fps`), zero network call per keystroke | Local `draftMessage` state per `FollowUpStepRow`; network write occurs only on `onBlur` / `Enter` / explicit Save when `draft !== saved` |
| Bundle size impact | Lazy-loaded chunk `<= 35 kB` minified | `React.lazy(() => import('@/views/FollowUpView'))` matching existing views |
| Realtime storm prevention | Max 1 silent reload per `250ms` burst | Debounced `postgres_changes` handler in `FollowUpView.tsx` |
| Rendering scalability | Smooth scrolling up to 100+ active orders | Default accordion pattern (first order or `initialOrderId` expanded; others collapsed until clicked or `Expand All`) |
