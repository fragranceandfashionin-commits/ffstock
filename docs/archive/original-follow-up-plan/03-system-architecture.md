# 03. System Architecture and Technical Design

## 1. Architectural Pattern & Boundaries

`ffstock` uses a **2-tier client-heavy SPA + PostgreSQL/PostgREST (Supabase) architecture**:
- **Frontend (`src/`):** React 18 + TypeScript SPA organized by view (`src/views/*`), shared UI primitives (`src/components/ui/*`), domain query modules (`src/lib/queries/*`), and centralized RBAC (`src/lib/auth.tsx`).
- **Backend (`supabase/`):** Managed PostgreSQL 15+ accessed via Supabase JS (`@supabase/supabase-js`), using database triggers, atomic `PL/pgSQL` RPC functions, Row-Level Security (RLS) policies, and `postgres_changes` Realtime subscriptions.

### Frontend vs. Backend Boundary for Follow Up

| Concern | Frontend Responsibility | Backend (Supabase PostgreSQL) Responsibility |
|---|---|---|
| Checklist Template | Renders steps sorted by `sort_order` and grouped by `group_name` | `follow_up_stages` master catalog table (15 canonical rows) |
| Step Provisioning | Calls `ensureOrderFollowUp` only if legacy order lacks steps; handles optimistic local state | `AFTER INSERT ON production_orders` trigger + idempotent `init_order_follow_up` RPC |
| Status & Message Writes | Debounced / blur-triggered `custom_message` save; instant optimistic `Yes`/`No`/`Pending` toggle with rollback | `CHECK (status IN ('yes','no','pending'))`, `updated_at` trigger, `updated_by_user_id` audit binding, RLS write guard |
| Filtering & KPIs | Client-side memoized filtering/progress calculation (`followUpUtils.ts`) over active orders | Indexed queries on `(order_id, sort_order)` and `(status)` |
| Multi-Tab Sync | Debounced silent reload on `postgres_changes` | Realtime replication on `order_follow_up_steps` & `production_orders` |

---

## 2. Module & Component Architecture

```
src/
├── App.tsx                                    # Lazy-load FollowUpView; route view === 'follow-up'
├── components/
│   ├── AppShell.tsx                           # Add 'follow-up' to ALL_NAV_ITEMS
│   └── GlobalSearchModal.tsx                  # Optional: jump to Follow Up from order search result
├── lib/
│   ├── types.ts                               # Add 'follow-up' to View union
│   ├── types/
│   │   ├── auth.ts                            # Add 'manage_follow_ups' to AuthAction
│   │   └── database.ts                        # FollowUpStage, OrderFollowUpStep, ProductionOrderWithFollowUp
│   ├── auth.tsx                               # Update canAccessView() & canPerformAction()
│   ├── utils.ts                               # Add PGRST205 migration hint for follow_up tables
│   └── queries/
│       ├── follow-up.ts                       # NEW: Follow-up queries & mutations
│       └── index.ts                           # Re-export follow-up.ts
└── views/
    ├── FollowUpView.tsx                       # NEW: Main page container, filters, KPIs, realtime, order list
    └── follow-up/
        ├── followUpUtils.ts                   # NEW: Pure grouping, progress, blocker, WhatsApp & CSV helpers
        ├── FollowUpOrderCard.tsx              # NEW: Collapsible order card header + phase-grouped 15-step checklist
        ├── FollowUpStepRow.tsx                # NEW: Single milestone row (Yes/No/Pending pills + Custom Message)
        └── __tests__/
            └── followUpUtils.test.ts          # NEW: Unit tests for step sorting, KPIs, filters & WhatsApp text
```

### Separation of Concerns
- **`FollowUpView.tsx`** owns data fetching, Supabase Realtime subscription, filter state, and modal triggers (Quick Create Order).
- **`FollowUpOrderCard.tsx` & `FollowUpStepRow.tsx`** are pure presentational/interactive components receiving typed props and callbacks, avoiding monolithic 2,000-line view files.
- **`followUpUtils.ts`** isolates all pure business rules (phase grouping, progress computation, blocker detection, WhatsApp message formatting, CSV export formatting) so they are 100% unit-testable in Vitest without DOM/network dependencies.

---

## 3. Data-Flow Diagram

```mermaid
flowchart TD
    subgraph Client_Browser["React Client (FollowUpView.tsx)"]
        A["Load Active Orders + Follow-Up Steps"] --> B["Render KPIs & FollowUpOrderCard List"]
        B --> C["User clicks Yes / No / Pending or saves Custom Message"]
        C --> D["Optimistic Local State Update"]
        D --> E["updateFollowUpStep(stepId, payload)"]
        C -.->|"If error / offline"| F["Rollback State + Toast Error"]
    end

    subgraph Query_Layer["src/lib/queries/follow-up.ts"]
        E --> G["supabase.from('order_follow_up_steps').update(...)"]
    end

    subgraph Supabase_PG["Supabase PostgreSQL + RLS"]
        G --> H["RLS Policy: authenticated + role in (admin, vendor_manager)"]
        H --> I[("order_follow_up_steps")]
        I --> J["BEFORE UPDATE Trigger: set updated_at, updated_by_user_id"]
        I -.->|"postgres_changes"| K["Realtime Channel: follow_up_realtime_changes"]
    end

    K -.->|"Debounced Silent Reload"| A
```

---

## 4. State Management & Caching Strategy

- **Local View State + Optimistic Updates:** Matches `OrdersView.tsx` and `VendorPendingView.tsx`. No Redux/Zustand dependency is introduced.
- **Draft Message Isolation:** Each `FollowUpStepRow` holds local `draftMessage` state synced from `step.custom_message` when not actively focused. This prevents a background Realtime refresh from wiping out text the operator is actively typing!
- **Cache Invalidation:** Follow-up data changes frequently, so `fetchFollowUpOrders` bypasses long TTL caching (or uses `invalidateCache` only for shared `clients` list when quick-creating an order/client).
- **Concurrency:** Realtime reloads are debounced (`250ms`) to coalesce rapid multi-step updates.

---

## 5. Architecture Decision Records (ADRs)

### ADR-001: Normalized `order_follow_up_steps` Table vs. JSONB Column on `production_orders`
- **Decision:** Store follow-up milestones in a normalized `order_follow_up_steps` child table seeded from `follow_up_stages`, rather than a `jsonb` blob on `production_orders`.
- **Rationale:**
  1. Enables row-level `CHECK (status IN ('yes', 'no', 'pending'))`, per-step `updated_at`, `updated_by`, and atomic single-step updates without overwriting concurrent edits on other steps of the same order.
  2. Supports SQL indexing and cross-order queries (e.g., "all orders where `bottle_colour_approval = 'pending'`") cleanly.
  3. Mirrors the proven `bom_categories` → `material_allocations` pattern already established in this codebase.
- **Trade-off:** Requires 1 migration and an auto-seed trigger on `production_orders`, slightly more SQL than a JSONB column, with vastly superior data integrity and concurrency safety.

### ADR-002: Coupling Follow Up 1:1 with `production_orders`
- **Decision:** Link `order_follow_up_steps.order_id` directly to `production_orders(id) ON DELETE CASCADE` (with an optional Quick Create Order modal inside `FollowUpView`).
- **Rationale:** Reuses existing `clients`, auto-generated `PO-YYYY-XXX` numbering, and `OrdersView` / `OrderHistoryView` lifecycle without duplicating client/product/order metadata.
- **Trade-off:** Tracking an inquiry before a `production_order` exists requires creating the order in `'planning'` status (which is already the semantics of `planning`). See `docs/10-risks-and-open-decisions.md` (`OD-01`) for stakeholder confirmation.

### ADR-003: Trigger-Based Provisioning + Idempotent Lazy Backfill RPC
- **Decision:** Provision the 15 steps via an `AFTER INSERT ON production_orders` trigger AND provide an `init_order_follow_up(p_order_id)` idempotent RPC (`ON CONFLICT (order_id, step_key) DO NOTHING`), plus migration backfill for existing active orders.
- **Rationale:** Ensures zero changes are required inside `create_production_order_with_allocations` or `repeat_production_order` RPCs while guaranteeing that every newly created, repeated, or legacy order always has its 15 steps.

### ADR-004: Zero-External-API WhatsApp Integration
- **Decision:** Reuse `normalizePhoneForWhatsApp` (`src/lib/utils.ts`) and `navigator.clipboard` for party/vendor follow-up messages, matching `VendorPendingView.tsx`.
- **Rationale:** No paid WhatsApp Business API credentials, secrets, or Edge Functions are required.

**Gate 3 Status:** Passed. Architecture aligns cleanly with `ffstock` conventions, RBAC, and deployment constraints.
