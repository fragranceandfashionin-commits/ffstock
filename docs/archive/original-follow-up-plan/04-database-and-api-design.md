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
*(Also append idempotently to `supabase/setup.sql` per repository convention.)*

### 2.1 Master Catalog: `follow_up_stages`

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

| `sort_order` | `step_key` | `label` | `group_name` | `party_type` |
|---|---|---|---|---|
| 1 | `order_confirmed` | Order Confirmed | Order & Box Keyline | `client` |
| 2 | `box_keyline_received` | Box Keyline Received | Order & Box Keyline | `vendor` |
| 3 | `box_keyline_sent_to_party` | Send Box Keyline to Party | Order & Box Keyline | `client` |
| 4 | `box_design_received` | Box Design Received | Box & Bottle Orders | `client` |
| 5 | `box_order_status` | Box Order Status | Box & Bottle Orders | `vendor` |
| 6 | `bottle_order_status` | Bottle Order Status | Box & Bottle Orders | `vendor` |
| 7 | `bottle_colour_approval` | Bottle Colour Approval | Bottle Colour & Printing | `client` |
| 8 | `bottle_colour_order_status` | Bottle Colour Order Status | Bottle Colour & Printing | `vendor` |
| 9 | `bottle_design_status` | Bottle Design Status | Bottle Colour & Printing | `client` |
| 10 | `bottle_printing_positive` | Bottle Printing (+Positive) | Bottle Colour & Printing | `internal` |
| 11 | `bottle_printing_status` | Bottle Printing Status | Bottle Colour & Printing | `vendor` |
| 12 | `cap_status` | Cap Status | Caps, Cards & Stickers | `vendor` |
| 13 | `card_design_status` | Card Design Status | Caps, Cards & Stickers | `client` |
| 14 | `card_order_status` | Card Order Status | Caps, Cards & Stickers | `vendor` |
| 15 | `sticker_order_status` | Sticker Order Status | Caps, Cards & Stickers | `vendor` |

### 2.2 Order Steps Table: `order_follow_up_steps`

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

### 2.3 Triggers & Idempotent RPCs

1. **Audit Metadata Trigger (`BEFORE UPDATE` on `order_follow_up_steps`):**
   - Automatically sets `NEW.updated_at := now()` and `NEW.updated_by_user_id := COALESCE(auth.uid(), NEW.updated_by_user_id)`.
   - Normalizes blank `custom_message` (`NULLIF(trim(NEW.custom_message), '')`).
2. **Idempotent Initialization RPC (`init_order_follow_up(p_order_id uuid)`):**
   - Inserts missing active stages from `follow_up_stages` into `order_follow_up_steps` using `ON CONFLICT (order_id, step_key) DO NOTHING`.
   - Returns `SETOF public.order_follow_up_steps` ordered by `sort_order ASC`.
3. **Auto-Seed Trigger (`AFTER INSERT` on `production_orders`):**
   - Calls `PERFORM public.init_order_follow_up(NEW.id);` so every new or repeated order immediately receives all 15 steps in `'pending'` state.
4. **Migration Backfill:**
   - Idempotently inserts default steps for all existing `production_orders` (`WHERE status <> 'cancelled'`) using `ON CONFLICT (order_id, step_key) DO NOTHING`.
5. **Realtime Publication:**
   - Ensure `order_follow_up_steps` is added to `supabase_realtime` publication (`ALTER PUBLICATION supabase_realtime ADD TABLE public.order_follow_up_steps;` guarded against duplicate membership).

### 2.4 Row-Level Security (RLS) & Grants

Aligned with `20260923000000_secure_rbac_profiles_and_rls.sql`:
- `SELECT` on `follow_up_stages` and `order_follow_up_steps`: granted to `authenticated, anon` (consistent with `production_orders` read access).
- `INSERT`, `UPDATE`, `DELETE` on `order_follow_up_steps`: **revoked from `anon`**, granted to `authenticated` ONLY when caller's `public.user_profiles.role IN ('admin', 'vendor_manager')` (and `is_active = true`).
- `follow_up_stages` mutations restricted to `admin` only.

---

## 3. TypeScript Type Definitions (`src/lib/types/database.ts`, `src/lib/types.ts`, `src/lib/types/auth.ts`)

```ts
// src/lib/types.ts
export type View =
  | 'dashboard'
  | 'orders'
  | 'follow-up'
  | 'vendor-pending'
  | 'clients'
  | 'items'
  | 'suppliers'
  | 'outward'
  | 'order-history';

// src/lib/types/auth.ts
export type AuthAction =
  | 'inward'
  | 'stage_move'
  | 'dispatch'
  | 'manage_orders'
  | 'manage_follow_ups'
  | 'manage_items'
  | 'manage_suppliers'
  | 'manage_clients'
  | 'reverse_allocation';

// src/lib/types/database.ts
export type FollowUpStatus = 'yes' | 'no' | 'pending';
export type FollowUpPartyType = 'client' | 'vendor' | 'internal';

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

| Function | Supabase Operation | Payload / Params | Return Type | Error Handling |
|---|---|---|---|---|
| `fetchFollowUpStages()` | `SELECT * FROM follow_up_stages WHERE is_active = true ORDER BY sort_order` | None (cached `CACHE_TTL.STAGES`) | `Promise<FollowUpStage[]>` | Throws on PostgREST error |
| `fetchOrdersWithFollowUps(options?)` | `SELECT *, client:clients(*), follow_up_steps:order_follow_up_steps(*) FROM production_orders` | `{ includeCompleted?: boolean; includeCancelled?: boolean }` | `Promise<ProductionOrderWithFollowUp[]>` | Throws; UI maps via `getErrorMessage` |
| `initOrderFollowUp(orderId)` | `RPC init_order_follow_up({ p_order_id })` | `orderId: string` | `Promise<OrderFollowUpStep[]>` | Throws on invalid order / RLS error |
| `updateFollowUpStep(stepId, payload)` | `UPDATE order_follow_up_steps SET ... WHERE id = stepId` | `{ status?: FollowUpStatus; custom_message?: string | null; updated_by?: string | null }` | `Promise<OrderFollowUpStep>` | Throws on constraint/RLS failure; UI rolls back |
| `bulkSetOrderFollowUpStatus(orderId, stepIds, status, updatedBy)` | `UPDATE order_follow_up_steps SET status, updated_by WHERE order_id = ... AND id IN (...)` | Optional batch helper | `Promise<OrderFollowUpStep[]>` | Throws on RLS failure |
