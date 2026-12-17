# Coding Standards

Judgement guidelines for reviewing changes in `ffstock`. Mechanical rules (TypeScript strictness, `--max-warnings=0`, `<input type="number">` ban) live in `eslint.config.js` and `tsconfig.*.json` and are enforced automatically.

## Append-Only Inventory Ledger

- Record compensating reversals via `insertReversalMovement` (`src/lib/queries/movements.ts`) rather than mutating existing rows in `inward_batches`, `stage_movements`, `dispatches`, or `item_stock_receipts`.
- Pair any ledger table or RPC change with matching PostgreSQL `BEFORE UPDATE` triggers and authenticated role-scoped RLS policies.

## Concurrency & Stale-Write Protection

- Isolate debounced field edits and optimistic mutations using field-sequence guards (`src/views/orders/ordersFieldMutationController.ts`), `inFlightMutationsRef`, and `updated_at` optimistic checks (`receive_material_allocation_rpc` / `revert_material_allocation_rpc`).
- Keep `Realtime` subscription handlers non-destructive so background refreshes do not overwrite active user drafts.

## Migration & Backup Parity

- Sync every `supabase/migrations/*.sql` schema, view, or RPC change into `supabase/setup.sql` so fresh deployments match incremental migrations.
- Update `scripts/backup.js` and `src/lib/__tests__/backup-script.test.ts` whenever tables or analytical views are added, renamed, or removed.

## Deep Modules & Typed Test Boundaries

- Design shared UI and query modules with small interfaces that own their state, RBAC guards, and error feedback (`src/components/ReversalModal.tsx`) rather than duplicating controlled modals or shallow pass-through wrappers across views.
- Type boundary mocks against `src/lib/types/` instead of `any` casts so test suites catch schema drift.

