> **Archival Status:** Historical Follow Up specification (`docs/01`–`docs/10`). See [`../ARCHITECTURE.md`](../ARCHITECTURE.md) and [`../IMPLEMENTATION_PLAN_FINAL.md`](../IMPLEMENTATION_PLAN_FINAL.md) for current architecture.

# 03. System Architecture and Technical Design

## 1. Architectural Pattern & Boundaries

`ffstock` uses a **2-tier client-heavy SPA + PostgreSQL/PostgREST (Supabase) architecture**:

- **Frontend (`src/`):** React 18 + TypeScript SPA organized by view (`src/views/*`), shared UI primitives (`src/components/ui/*`), domain query modules (`src/lib/queries/*`), and centralized RBAC (`src/lib/auth.tsx`).
- **Backend (`supabase/`):** Managed PostgreSQL 15+ accessed via Supabase JS (`@supabase/supabase-js`), using database triggers, atomic `PL/pgSQL` RPC functions, Row-Level Security (RLS) policies, and `postgres_changes` Realtime subscriptions.

### Frontend vs. Backend Boundary for Follow Up

| Concern                    | Frontend Responsibility                                                                                                                                                                                                                                                                                                                                                       | Backend (Supabase PostgreSQL) Responsibility                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Checklist Template         | Renders steps sorted by `sort_order` and grouped by `group_name`; uses `fetchFollowUpStages()` to populate the Step Filter Dropdown                                                                                                                                                                                                                                           | `follow_up_stages` master catalog table (15 canonical rows)                                                                                                                                                                                                                                                                                                                                                            |
| Step Provisioning          | Calls `initOrderFollowUp` **only** on non-silent loads if `canPerform('manage_follow_ups')` and an active (`planning`/`in_progress`) order lacks steps (guarded by an attempted-order `Set` ref); read-only roles never issue write RPCs                                                                                                                                      | `AFTER INSERT OR UPDATE OF status ON production_orders` trigger (`trg_production_order_init_follow_up`, `SECURITY DEFINER`) + idempotent `init_order_follow_up` (`SECURITY DEFINER`, enforces `is_follow_up_editor()` and active order when `pg_trigger_depth() = 0 AND (auth.uid() IS NOT NULL OR COALESCE(auth.role(), '') IN ('authenticated', 'anon') OR session_user NOT IN ('postgres', 'supabase_admin'))`) RPC |
| Status & Message Writes    | Blur/Enter/button `custom_message` save; field-scoped optimistic `Yes`/`No`/`Pending` toggle with per-step-field sequence guard (gating both success commit reconciliation—merging **only** the mutated field + server audit columns, never spreading the untouched field—and scalar-field-only error rollback) & disabled for read-only roles and completed/cancelled orders | `CHECK (status IN ('yes','no','pending'))`, `BEFORE UPDATE` trigger (locks immutable columns, normalizes `custom_message`, stamps `updated_at`/`updated_by_user_id`/`updated_by` only on real change and resets to `OLD.*` otherwise), RLS `UPDATE` guard (`admin`/`vendor_manager` + active parent order; direct `INSERT` and `DELETE` revoked from `anon` and `authenticated`)                                       |
| Filtering, Chunking & KPIs | Client-side memoized filtering/progress calculation (`followUpUtils.ts`, KPIs scoped to active orders only); deduplicates `pinnedOrderId` (fetching `.maybeSingle()` only when not already in active/archive results) and chunks `order_follow_up_steps` queries (40 order IDs/batch) to avoid PostgREST `1000`-row cap even if stages grow up to 25                          | Indexed queries on `(order_id, sort_order)`, `(status)`, and `(step_key, status)`                                                                                                                                                                                                                                                                                                                                      |
| Multi-Tab Sync             | Debounced (`250ms`) silent reload on `postgres_changes` with `loadSeqRef` stale-response discard + `inFlightMutationsRef`/`pendingSilentReloadRef` deferral so silent refreshes cannot overwrite in-flight optimistic writes, preserving `expandedOrderIds` and active `draftMessage` inputs, with unmount cleanup                                                            | Realtime replication enabled for both `order_follow_up_steps` AND `production_orders` in `supabase_realtime`                                                                                                                                                                                                                                                                                                           |

---

## 2. Module & Component Architecture

```text
src/
├── App.tsx                                    # Lazy-load FollowUpView; route view === 'follow-up'
├── components/
│   ├── AppShell.tsx                           # Add 'follow-up' to ALL_NAV_ITEMS; ensure lg nav fit
│   └── GlobalSearchModal.tsx                  # Add secondary "Follow Up" button on order search results
├── lib/
│   ├── types.ts                               # Add 'follow-up' to View union
│   ├── types/
│   │   ├── auth.ts                            # Add 'manage_follow_ups' & pure resolveEffectiveUserProfile()
│   │   └── database.ts                        # FollowUpStage, OrderFollowUpStep, ProductionOrderWithFollowUp
│   ├── auth.tsx                               # Update canAccessView() & canPerformAction()
│   ├── utils.ts                               # Add PGRST205 migration hint for follow_up tables
│   ├── queries/
│   │   ├── follow-up.ts                       # NEW: Follow-up chunked queries & mutations
│   │   └── index.ts                           # Re-export follow-up.ts
│   └── __tests__/
│       ├── auth.test.ts                       # Extend for 'follow-up' & 'manage_follow_ups'
│       ├── utils.test.ts                      # Extend for PGRST205 follow-up error message
│       └── follow-up.test.ts                  # NEW: Query & payload sanitization unit tests
└── views/
    ├── AccessDeniedView.tsx                   # Add 'follow-up' to VIEW_NAMES: Record<View, string>
    ├── OrdersView.tsx                         # Add "Follow Up" quick-jump button on order card headers
    ├── FollowUpView.tsx                       # NEW: Main page container, filters, KPIs, realtime, Quick Create modal
    └── follow-up/
        ├── followUpUtils.ts                   # NEW: Pure grouping, progress, blocker, WhatsApp & CSV helpers
        ├── FollowUpOrderCard.tsx              # NEW: Collapsible order card header + phase-grouped 15-step checklist
        ├── FollowUpStepRow.tsx                # NEW: Single milestone row (Yes/No/Pending pills + Custom Message)
        └── __tests__/
            └── followUpUtils.test.ts          # NEW: Unit tests for step sorting, KPIs, filters, WhatsApp & CSV
```

### Separation of Concerns

- **`FollowUpView.tsx`** owns data fetching, Supabase Realtime subscription + debounce/unmount cleanup, filter state, `expandedOrderIds` preservation across silent reloads, and Quick Create Order/Client modal triggers.
- **`FollowUpOrderCard.tsx` & `FollowUpStepRow.tsx`** are pure presentational/interactive components receiving typed props (`isReadOnly`, `onStatusChange`, `onMessageSave`, etc.) and callbacks, avoiding monolithic view files.
- **`followUpUtils.ts`** isolates all pure business rules (phase grouping, progress computation, blocker detection, WhatsApp message formatting, CSV export formatting) so they are 100% unit-testable in Vitest (`environment: 'node'`) without DOM/network dependencies.

---

## 3. Data-Flow Diagram

```mermaid
flowchart TD
    subgraph Client_Browser["React Client (FollowUpView.tsx)"]
        A["Load Orders (planning/in_progress) + Chunked Steps"] --> B["Render KPIs & FollowUpOrderCard List"]
        B --> C["Editor clicks Yes/No/Pending or saves Custom Message"]
        C --> D["Optimistic Local State Update (snapshot saved)"]
        D --> E["updateFollowUpStep(stepId, payload)"]
        E -.->|"If error / offline"| F["Rollback Snapshot + Toast Error (keep draftMessage)"]
    end

    subgraph Query_Layer["src/lib/queries/follow-up.ts"]
        E --> G["supabase.from('order_follow_up_steps').update(...)"]
    end

    subgraph Supabase_PG["Supabase PostgreSQL + RLS"]
        G --> H["RLS: is_follow_up_editor() AND parent order active"]
        H --> I[("order_follow_up_steps")]
        I --> J["BEFORE UPDATE Trigger: updated_at, auth.uid(), user_profiles.display_name"]
        I -.->|"postgres_changes"| K["Realtime Channel: follow_up_realtime_changes"]
        P[("production_orders")] -.->|"postgres_changes"| K
    end

    K -.->|"Debounced 250ms Silent Reload (preserves expanded & drafts)"| A
```

---

## 4. State Management, Chunking & Caching Strategy

- **Local View State + Optimistic Updates:** Matches `OrdersView.tsx` and `VendorPendingView.tsx`. No Redux/Zustand dependency is introduced.
- **Draft Message Isolation:** Each `FollowUpStepRow` holds local `draftMessage` state synced from `step.custom_message` **only** when `!isFocused && !isDirty`, and `onMessageSave` returns `Promise<boolean>` so `FollowUpStepRow` normalizes `draftMessage` to the trimmed saved string on `true` (clearing `isDirty`) while preserving unsaved text on `false` (offline/error).
- **Accordion & Filter State Preservation:** `expandedOrderIds` is initialized strictly once on first non-empty mount (via a `hasInitializedExpansionRef` guard, expanding the first active order) or updated on explicit user toggle/Expand All, Quick Order creation, or `initialOrderId`/`navKey` trigger (setting `hasInitializedExpansionRef.current = true` in each case, and clearing active search/client/readiness/step filters when `initialOrderId` is applied; if only `initialClientId` is passed without `initialOrderId`, `selectedClientId` initializes/updates to `initialClientId` inside a single prioritized effect) — **never** overwritten inside silent Realtime reloads (`loadData(true)`) or non-silent `Include Completed`/`Include Cancelled` toggle reloads. `activeNonSilentLoadsRef` guards `setLoading(false)` independently of `loadSeqRef.current` so concurrent mutations or silent reloads never leave the view stuck on `<TableSkeleton />`. `loadSeqRef.current` increments on both `loadData` starts **and** local mutations (`updateFollowUpStep`, `initOrderFollowUp`, Quick Create Order); additionally, `inFlightMutationsRef` + `pendingSilentReloadRef` defer/discard silent `loadData(true)` results while any local mutation is still in flight (decrementing `inFlightMutationsRef.current` as soon as Quick Create Order settles before calling `loadData(true)`, and also queuing `pendingSilentReloadRef.current = true` if a non-silent `loadData(false)` is discarded due to a concurrent local mutation, re-syncing via `loadDataRef.current(true)` once `inFlightMutationsRef` returns to `0` so the reload never reads a stale `includeCompleted`/`includeCancelled` closure), preventing stale or concurrent refreshes from overwriting optimistic edits. Silent reloads (`isSilent = true`) also avoid setting blocking full-page `error` state on transient fetch failures. `stepFieldSeqRef` guards **both** server-response commit reconciliation (merging only the mutated field + server audit metadata so concurrent `status` and `custom_message` saves cannot clobber each other) and scalar-field-only error rollback per step field.
- **PostgREST `1000`-Row Cap Protection:** Because 100 orders × 15 steps = 1,500 rows exceeds Supabase PostgREST's default `db-max-rows = 1000`, `fetchOrdersWithFollowUps` queries active `production_orders` (`planning`, `in_progress`) separately from optional archived orders (`completed`/`cancelled` capped at `.limit(100)`) and optional `pinnedOrderId` (queried via `.maybeSingle()` only when not already in active/archive results), merges & deduplicates by `id`, and then fetches `order_follow_up_steps` in chunks of 40 `order_id`s (`<= 600` rows/query at 15 stages, safe up to 25 active stages).
- **Cache Invalidation:** Follow-up step data bypasses TTL caching (`fetchOrdersWithFollowUps` queries fresh state); `fetchFollowUpStages` uses `CACHE_TTL.STAGES`, and `fetchClients` reuses `CACHE_TTL.SHORT` with `invalidateCache('clients')` after creating a client or order.
- **Concurrency:** Realtime reloads are debounced (`250ms`) with timer cleanup and `isMounted` guards on unmount.

---

## 5. Architecture Decision Records (ADRs)

### ADR-001: Normalized `order_follow_up_steps` Table vs. JSONB Column on `production_orders`

- **Decision:** Store follow-up milestones in a normalized `order_follow_up_steps` child table seeded from `follow_up_stages`, rather than a `jsonb` blob on `production_orders`.
- **Rationale:** Enables row-level `CHECK` constraints, per-step server-enforced `updated_at`/`updated_by`, atomic single-step updates without overwriting concurrent edits on other steps of the same order, and indexed SQL filtering.

### ADR-002: Coupling Follow Up 1:1 with `production_orders`

- **Decision:** Link `order_follow_up_steps.order_id` directly to `production_orders(id) ON DELETE CASCADE` (with a Quick Create Order modal inside `FollowUpView`).
- **Rationale:** Reuses existing `clients`, auto-generated `PO-YYYY-XXX` numbering, and `OrdersView` / `OrderHistoryView` lifecycle without duplicating order metadata.

### ADR-003: Trigger-Based Provisioning + Hardened Idempotent Backfill RPC

- **Decision:** Provision the 15 steps via an `AFTER INSERT OR UPDATE OF status ON production_orders` trigger AND provide an `init_order_follow_up(p_order_id)` `SECURITY DEFINER` RPC (`ON CONFLICT (order_id, step_key) DO NOTHING`) restricted to `authenticated`, which checks `is_follow_up_editor()` and active parent order status (`planning`/`in_progress`) whenever called directly (`pg_trigger_depth() = 0 AND auth.uid() IS NOT NULL`), while revoking direct `INSERT` and `DELETE` table privileges on `order_follow_up_steps` from both `anon` and `authenticated`.
- **Rationale:** Keeps `create_production_order_with_allocations` and `repeat_production_order` (`SECURITY DEFINER`) untouched, guarantees every new/repeated/un-cancelled order receives 15 fresh `'pending'` steps, prevents read-only roles from triggering RPC errors, and eliminates direct-`INSERT` spoofing of step labels, sort order, or `updated_by` metadata via PostgREST.

### ADR-004: Zero-External-API WhatsApp Integration

- **Decision:** Reuse `normalizePhoneForWhatsApp` (`src/lib/utils.ts`) and `navigator.clipboard` for party/vendor follow-up messages, matching `VendorPendingView.tsx`.
- **Rationale:** No paid WhatsApp Business API credentials, secrets, or Edge Functions are required.

**Gate 3 Status:** Passed (Corrected). All module boundaries, PostgREST limits, Realtime preservation, and RBAC dependencies are verified against the repository.
