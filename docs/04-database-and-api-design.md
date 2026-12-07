> **Archival Status:** Historical Follow Up specification (`docs/01`–`docs/10`). See [`../ARCHITECTURE.md`](../ARCHITECTURE.md), [`../supabase/migrations/`](../supabase/migrations/), and [`../IMPLEMENTATION_PLAN_FINAL.md`](../IMPLEMENTATION_PLAN_FINAL.md) for current schema & RLS.

# 04. Database and API Design

## 1. Entity Relationship Diagram

```mermaid
erDiagram
    clients ||--o{ production_orders : "places"
    production_orders ||--o{ material_allocations : "has BOM lines"
    production_orders ||--o{ order_follow_up_steps : "tracks 15 steps"
    follow_up_stages ||--o{ order_follow_up_steps : "templates"

    follow_up_stages {
        uuid id PK
        text step_key UK
        text label
        text group_name
        int sort_order
        text party_type
        boolean is_active
        timestamptz created_at
    }

    order_follow_up_steps {
        uuid id PK
        uuid order_id FK
        text step_key
        text label
        text group_name
        int sort_order
        text party_type
        text status "yes | no | pending"
        text custom_message
        text updated_by
        uuid updated_by_user_id FK
        timestamptz updated_at
        timestamptz created_at
    }
```

---

## 2. Database Schema & Migration Specification

**Target Migration File:** `supabase/migrations/20261130000000_add_order_follow_ups.sql`  
_(Also append idempotently to `supabase/setup.sql` per repository convention.)_

### 2.1 Pre-Requisite RBAC Hardening (`user_profiles` Privilege-Escalation Fix)

Audit of `supabase/migrations/20260922000000_implement_factory_rbac_and_ledger_protection.sql` (lines 491–493) revealed that `user_profiles` currently has `"admin_manage_user_profiles" FOR ALL TO authenticated USING (true) WITH CHECK (true)`, which allows any authenticated `viewer` or operator to update their own `role` to `'admin'`. Before enforcing `user_profiles`-backed RLS on Follow Up tables, `20261130000000_add_order_follow_ups.sql` **must**:

```sql
CREATE OR REPLACE FUNCTION public.get_my_user_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.user_profiles WHERE id = auth.uid() AND is_active = true LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_follow_up_editor()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.get_my_user_role() IN ('admin', 'vendor_manager'), false);
$$;

REVOKE ALL ON FUNCTION public.get_my_user_role() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_follow_up_editor() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_user_role() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_follow_up_editor() TO authenticated;

-- Lock user_profiles writes strictly to verified admins
REVOKE INSERT, UPDATE, DELETE ON public.user_profiles FROM anon;
DROP POLICY IF EXISTS "admin_manage_user_profiles" ON public.user_profiles;
CREATE POLICY "admin_insert_user_profiles" ON public.user_profiles
  FOR INSERT TO authenticated WITH CHECK (public.get_my_user_role() = 'admin');
CREATE POLICY "admin_update_user_profiles" ON public.user_profiles
  FOR UPDATE TO authenticated
  USING (public.get_my_user_role() = 'admin')
  WITH CHECK (public.get_my_user_role() = 'admin');
CREATE POLICY "admin_delete_user_profiles" ON public.user_profiles
  FOR DELETE TO authenticated USING (public.get_my_user_role() = 'admin');
```

### 2.2 Master Catalog: `follow_up_stages`

```sql
CREATE TABLE IF NOT EXISTS public.follow_up_stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  step_key text NOT NULL UNIQUE CHECK (char_length(trim(step_key)) > 0),
  label text NOT NULL CHECK (char_length(trim(label)) > 0),
  group_name text NOT NULL CHECK (char_length(trim(group_name)) > 0),
  sort_order integer NOT NULL DEFAULT 0,
  party_type text NOT NULL DEFAULT 'internal' CHECK (party_type IN ('client', 'vendor', 'internal')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
```

**Seeded 15 Canonical Steps (`ON CONFLICT (step_key) DO UPDATE`):**

| `sort_order` | `step_key`                   | `label`                     | `group_name`             | `party_type` |
| ------------ | ---------------------------- | --------------------------- | ------------------------ | ------------ |
| 1            | `order_confirmed`            | Order Confirmed             | Order & Box Keyline      | `client`     |
| 2            | `box_keyline_received`       | Box Keyline Received        | Order & Box Keyline      | `vendor`     |
| 3            | `box_keyline_sent_to_party`  | Send Box Keyline to Party   | Order & Box Keyline      | `client`     |
| 4            | `box_design_received`        | Box Design Received         | Box & Bottle Orders      | `client`     |
| 5            | `box_order_status`           | Box Order Status            | Box & Bottle Orders      | `vendor`     |
| 6            | `bottle_order_status`        | Bottle Order Status         | Box & Bottle Orders      | `vendor`     |
| 7            | `bottle_colour_approval`     | Bottle Colour Approval      | Bottle Colour & Printing | `client`     |
| 8            | `bottle_colour_order_status` | Bottle Colour Order Status  | Bottle Colour & Printing | `vendor`     |
| 9            | `bottle_design_status`       | Bottle Design Status        | Bottle Colour & Printing | `client`     |
| 10           | `bottle_printing_positive`   | Bottle Printing (+Positive) | Bottle Colour & Printing | `internal`   |
| 11           | `bottle_printing_status`     | Bottle Printing Status      | Bottle Colour & Printing | `vendor`     |
| 12           | `cap_status`                 | Cap Status                  | Caps, Cards & Stickers   | `vendor`     |
| 13           | `card_design_status`         | Card Design Status          | Caps, Cards & Stickers   | `client`     |
| 14           | `card_order_status`          | Card Order Status           | Caps, Cards & Stickers   | `vendor`     |
| 15           | `sticker_order_status`       | Sticker Order Status        | Caps, Cards & Stickers   | `vendor`     |

### 2.3 Order Steps Table: `order_follow_up_steps`

```sql
CREATE TABLE IF NOT EXISTS public.order_follow_up_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.production_orders(id) ON DELETE CASCADE,
  step_key text NOT NULL CHECK (char_length(trim(step_key)) > 0),
  label text NOT NULL CHECK (char_length(trim(label)) > 0),
  group_name text NOT NULL DEFAULT 'General',
  sort_order integer NOT NULL DEFAULT 0,
  party_type text NOT NULL DEFAULT 'internal' CHECK (party_type IN ('client', 'vendor', 'internal')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('yes', 'no', 'pending')),
  custom_message text CHECK (custom_message IS NULL OR char_length(custom_message) <= 1000),
  updated_by text,
  updated_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, step_key)
);

CREATE INDEX IF NOT EXISTS idx_follow_up_steps_order_sort
  ON public.order_follow_up_steps(order_id, sort_order ASC);

CREATE INDEX IF NOT EXISTS idx_follow_up_steps_status
  ON public.order_follow_up_steps(status);

CREATE INDEX IF NOT EXISTS idx_follow_up_steps_key_status
  ON public.order_follow_up_steps(step_key, status);
```

### 2.4 Triggers, Idempotent RPCs & Realtime Publication

1. **Audit Metadata & Column-Protection Trigger (`update_order_follow_up_step_audit()` — `BEFORE UPDATE` on `order_follow_up_steps`, `SECURITY DEFINER SET search_path = public`):**
   - Locks immutable structural columns (`NEW.id := OLD.id; NEW.order_id := OLD.order_id; NEW.step_key := OLD.step_key; NEW.label := OLD.label; NEW.group_name := OLD.group_name; NEW.sort_order := OLD.sort_order; NEW.party_type := OLD.party_type; NEW.created_at := OLD.created_at;`).
   - Normalizes blank `custom_message`: `NEW.custom_message := NULLIF(trim(NEW.custom_message), '');`.
   - When `NEW.status IS DISTINCT FROM OLD.status OR NEW.custom_message IS DISTINCT FROM OLD.custom_message`:
     - Sets `NEW.updated_at := now();`.
     - If `auth.uid() IS NOT NULL`: sets `NEW.updated_by_user_id := auth.uid()` and resolves `NEW.updated_by` server-side via a null-safe scalar subquery `COALESCE((SELECT NULLIF(trim(display_name), '') FROM public.user_profiles WHERE id = auth.uid() LIMIT 1), 'Authenticated Operator')` (preventing client-side display-name spoofing and avoiding PL/pgSQL `SELECT INTO` 0-row `NULL` pitfalls).
     - Else (`auth.uid() IS NULL`, e.g., SQL Editor): sets `NEW.updated_by_user_id := NULL` and `NEW.updated_by := COALESCE(NULLIF(trim(CASE WHEN NEW.updated_by IS DISTINCT FROM OLD.updated_by THEN NEW.updated_by ELSE NULL END), ''), 'System SQL')` (so SQL Editor edits without an explicit `updated_by` stamp `'System SQL'` rather than retaining the previous operator's name).
   - Else (if neither `status` nor `custom_message` changed): preserves `NEW.updated_at := OLD.updated_at; NEW.updated_by := OLD.updated_by; NEW.updated_by_user_id := OLD.updated_by_user_id;` so metadata-only `UPDATE` payloads cannot spoof `updated_by` or `updated_at`.
2. **Idempotent Initialization RPC (`init_order_follow_up(p_order_id uuid)`):**
   - `SECURITY DEFINER SET search_path = public`.
   - **First**, when invoked directly outside a trigger by a non-superuser/JWT-bearing session (`pg_trigger_depth() = 0 AND (auth.uid() IS NOT NULL OR COALESCE(auth.role(), '') IN ('authenticated', 'anon') OR session_user NOT IN ('postgres', 'supabase_admin'))`): enforces `public.is_follow_up_editor()`, raising `insufficient_privilege` (`SQLSTATE '42501'`) immediately before inspecting `production_orders` (preventing unauthorized UUID existence probing and failing closed even if a PostgREST JWT lacks `sub`; note: inside `SECURITY DEFINER`, `current_user` is always the function owner `'postgres'`, so `auth.role()` / `session_user` must be checked rather than `current_user`).
   - **Second**, validates `p_order_id` exists in `public.production_orders` (raises exception if missing), and under the same direct-call condition (`pg_trigger_depth() = 0 AND (auth.uid() IS NOT NULL OR COALESCE(auth.role(), '') IN ('authenticated', 'anon') OR session_user NOT IN ('postgres', 'supabase_admin'))`) enforces `production_orders.status IN ('planning', 'in_progress')` (`SQLSTATE '42501'` otherwise).
   - Inserts missing active stages from `follow_up_stages` into `order_follow_up_steps` with `updated_by = NULL`, `updated_by_user_id = NULL` using `ON CONFLICT (order_id, step_key) DO NOTHING`.
   - Returns `SETOF public.order_follow_up_steps` ordered by `sort_order ASC`.
   - Grants: `REVOKE ALL ON FUNCTION public.init_order_follow_up(uuid) FROM PUBLIC, anon; GRANT EXECUTE ON FUNCTION public.init_order_follow_up(uuid) TO authenticated;`.
3. **Auto-Seed Trigger (`trg_production_order_init_follow_up()` + `trg_init_order_follow_up` — `AFTER INSERT OR UPDATE OF status` on `production_orders`):**
   - Declared `SECURITY DEFINER SET search_path = public` (with `REVOKE ALL ON FUNCTION public.trg_production_order_init_follow_up() FROM PUBLIC;`) so order creation, repeat cloning, or un-cancellation always provisions steps cleanly regardless of caller role; fires when `(TG_OP = 'INSERT' AND NEW.status <> 'cancelled') OR (TG_OP = 'UPDATE' AND NEW.status IN ('planning', 'in_progress') AND OLD.status IS DISTINCT FROM NEW.status AND OLD.status IN ('cancelled', 'completed'))`, calling `PERFORM public.init_order_follow_up(NEW.id);` so every eligible order immediately receives all 15 steps in `'pending'` state.
   - Note: `create_production_order_with_allocations` and `repeat_production_order` (`20261118000000`) remain untouched while guaranteeing every new or repeated order receives 15 fresh `'pending'` steps.
4. **Migration Backfill:**
   - Idempotently inserts default steps for all existing `production_orders` (`WHERE status <> 'cancelled'`) using `ON CONFLICT (order_id, step_key) DO NOTHING` (with `updated_by = NULL`, `updated_by_user_id = NULL`).
5. **Realtime Publication:**
   - Guarded `DO $$` block checking `pg_publication` (`pubname = 'supabase_realtime'`) and `pg_publication_tables`, adding **both** `public.order_follow_up_steps` AND `public.production_orders` if not already present.

### 2.5 Row-Level Security (RLS) & Grants

Aligned with `20260923000000_secure_rbac_profiles_and_rls.sql`:

- `SELECT` on `follow_up_stages` and `order_follow_up_steps`: explicitly granted via `GRANT SELECT ON public.follow_up_stages, public.order_follow_up_steps TO anon, authenticated;` with `FOR SELECT TO anon, authenticated USING (true)` policies (consistent with `production_orders` read access).
- `DELETE` and direct `INSERT` on `order_follow_up_steps`: **revoked from both `anon` and `authenticated`** (`REVOKE INSERT, UPDATE, DELETE ON public.order_follow_up_steps FROM anon; REVOKE INSERT, DELETE ON public.order_follow_up_steps FROM authenticated;`, no client `INSERT` or `DELETE` policies); steps are provisioned exclusively via `trg_production_order_init_follow_up` or `init_order_follow_up(uuid)` RPC (preventing direct-`INSERT` spoofing of labels, sort order, or `updated_by`), and deleted only via `ON DELETE CASCADE` when parent `production_orders` is deleted.
- `UPDATE` on `order_follow_up_steps`: granted via `GRANT UPDATE ON public.order_follow_up_steps TO authenticated;` with policy `FOR UPDATE TO authenticated` specifying **both** `USING` and `WITH CHECK`:
  - `public.is_follow_up_editor()` is `true` (`role IN ('admin', 'vendor_manager')` and `is_active = true`), **AND**
  - Parent order is active: `EXISTS (SELECT 1 FROM public.production_orders po WHERE po.id = order_id AND po.status IN ('planning', 'in_progress'))`.
- `follow_up_stages`: `REVOKE INSERT, UPDATE, DELETE ON public.follow_up_stages FROM anon; GRANT INSERT, UPDATE, DELETE ON public.follow_up_stages TO authenticated;`, restricted by `INSERT`/`UPDATE`/`DELETE` policies (`USING`/`WITH CHECK`) where `public.get_my_user_role() = 'admin'`.

---

## 3. TypeScript Type Definitions (`src/lib/types/database.ts`, `src/lib/types.ts`, `src/lib/types/auth.ts`)

```ts
// src/lib/types.ts
export type View =
  | "dashboard"
  | "orders"
  | "follow-up"
  | "vendor-pending"
  | "clients"
  | "items"
  | "suppliers"
  | "outward"
  | "order-history";

// src/lib/types/auth.ts
export type AuthAction =
  | "inward"
  | "stage_move"
  | "dispatch"
  | "manage_orders"
  | "manage_follow_ups"
  | "manage_items"
  | "manage_suppliers"
  | "manage_clients"
  | "reverse_allocation";

// src/lib/types/database.ts
export type FollowUpStatus = "yes" | "no" | "pending";
export type FollowUpPartyType = "client" | "vendor" | "internal";

export type FollowUpStage = {
  id: string;
  step_key: string;
  label: string;
  group_name: string;
  sort_order: number;
  party_type: FollowUpPartyType;
  is_active: boolean;
  created_at: string;
};

export type OrderFollowUpStep = {
  id: string;
  order_id: string;
  step_key: string;
  label: string;
  group_name: string;
  sort_order: number;
  party_type: FollowUpPartyType;
  status: FollowUpStatus;
  custom_message: string | null;
  updated_by: string | null;
  updated_by_user_id: string | null;
  updated_at: string;
  created_at: string;
};

export type ProductionOrderWithFollowUp = ProductionOrder & {
  client: Client | null;
  follow_up_steps?: OrderFollowUpStep[];
};
```

---

## 4. Query API Contract (`src/lib/queries/follow-up.ts`)

| Function                              | Supabase Operation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Payload / Params                                                                     | Return Type                              | Error & Scale Handling                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fetchFollowUpStages()`               | `SELECT * FROM follow_up_stages WHERE is_active = true ORDER BY sort_order`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | None (cached `CACHE_TTL.STAGES`)                                                     | `Promise<FollowUpStage[]>`               | Populates Step Filter Dropdown; throws on PostgREST error                                                                                                                                                                                                                                                                                                                                                           |
| `fetchOrdersWithFollowUps(options?)`  | 1. Query active `production_orders` + `client:clients(*)` (`status IN ('planning', 'in_progress')`) **separately** from optional archived orders (`completed`/`cancelled` capped at `.limit(100)`, `order('created_at', { ascending: false })`), and if `pinnedOrderId` is not already present, fetch via `.eq('id', pinnedOrderId).maybeSingle()` (so deleted pinned orders never throw `PGRST116` and active deep-links avoid an extra query); merge & deduplicate by `id` (deterministic sort: active `created_at DESC`, then archived `created_at DESC`), and short-circuit returning `[]` if `mergedOrders.length === 0`<br>2. Query `order_follow_up_steps` in chunks of 40 `order_id`s (`<= 600` rows/call at 15 stages, safe up to 25 stages) ordered by `sort_order ASC` | `{ includeCompleted?: boolean; includeCancelled?: boolean; pinnedOrderId?: string }` | `Promise<ProductionOrderWithFollowUp[]>` | Prevents PostgREST `1000`-row silent truncation, archive-cap active-order loss, empty `.in()` calls, deleted-order `PGRST116` errors, and duplicate pinned orders; maps errors via `getErrorMessage`                                                                                                                                                                                                                |
| `initOrderFollowUp(orderId)`          | `RPC init_order_follow_up({ p_order_id })`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `orderId: string`                                                                    | `Promise<OrderFollowUpStep[]>`           | UI calls only when `canPerform('manage_follow_ups')` and order is active                                                                                                                                                                                                                                                                                                                                            |
| `updateFollowUpStep(stepId, payload)` | `UPDATE order_follow_up_steps SET ... WHERE id = stepId`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `{ status?: FollowUpStatus; custom_message?: string \| null }`                       | `Promise<OrderFollowUpStep>`             | Rejects empty update payloads (`status === undefined && custom_message === undefined`) and trimmed messages `> 1000` chars; trims/null-normalizes `custom_message`; server trigger sets `updated_by` / `updated_by_user_id` / `updated_at`; maps `PGRST116` (0-row RLS rejection) and `'42501'` to explicit dual-cause messages covering archived (completed/cancelled) orders and missing/inactive edit permission |
