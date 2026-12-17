# System Architecture — `ffstock`

## Overview

`ffstock` is a client-side React 18 + TypeScript + Vite SPA backed by Supabase (PostgreSQL, Row Level Security, PostgREST RPCs, Supabase Auth, and Supabase Realtime).

## Application Modules

- **Shell & Routing (`src/App.tsx`, `src/components/AppShell.tsx`, `src/components/GlobalSearchModal.tsx`):**
  - 7 primary navigation tabs: `Dashboard`, `Orders`, `Clients`, `Items & Stock`, `Suppliers`, `Outward`, `History`.
  - Lazy-loaded view chunks with `NavigationContext` deep-linking (`orderId`, `clientId`, `supplierId`, `ordersMode`, `batchId`, `activeTab`).
  - Role-based view and action gating (`src/lib/auth/index.ts`, `src/lib/types/auth.ts`) across 10 workstation roles.

- **Unified Orders & Procurement Hub (`src/views/OrdersView.tsx`, `src/views/orders/`):**
  - **Three Workspace Modes:** `Orders & Follow-Ups` (default), `Pending by Supplier` (`PendingBySupplierPanel.tsx`), and `Recently Inwarded` (`RecentlyInwardedPanel.tsx`).
  - **Interleaved Contextual Component Sections (`orderContextualSections.ts`, `BomAllocationList.tsx`, `BatchDetailsPanel.tsx`):** Every order presents an `Order Confirmation Gate` (Step 1) followed by 6 contextual sections (`Bottles & Bottle Finish` [`1,5,2,7,8,3`], `Box & Keyline` [`2,3,4,1`], `Cap & Atomizer`, `Sticker & Labels` [`Sticker Dimension to Party -> Sticker Design Received -> Sticker`], `Cards, Inner/Outer & Cellophane`, `Raw Material & Custom Components` [`Raw Material -> Batch Details -> Custom Components`]), combining BOM allocations (`BomAllocationRow.tsx`), canonical 9 `order_follow_up_steps` (`FollowUpStepRow.tsx`), and multi-fragrance `order_batch_details` (`BatchDetailsPanel.tsx`).
  - **Concurrency & Realtime (`useUnifiedOrdersData.ts`, `src/lib/queries/orders-unified.ts`):** Chunked `40`-order queries, field-level sequence tracking, draft-isolated inputs, and 250ms debounced Realtime subscriptions across `production_orders`, `material_allocations`, `order_follow_up_steps`, and `order_batch_details`.
  - **Direct Inventory Inwarding (`ReceiveAllocationModal.tsx`, `BulkVendorReceiveModal.tsx`, `vendor-portal.ts`):** Executes `receive_material_allocation_rpc` / `batch_receive_material_allocations_rpc` (creating `inward_batches` for bottles and `item_stock_receipts` + `inward_batches` component sync for physical items) and invalidates `'batches'`, `'clients'`, `'item_stock_receipts'`, and `'location_stock'` caches.
  - **Non-Clipping Print Engine (`OrderPrintSheet.tsx`, `src/index.css`):** Static `hidden print:block` sibling sheet supporting `job_card`, `follow_up`, `combined` (interleaved `orderedSlots` + `Batch Details`), and `vendor_pending` outputs.

- **Inventory, Pipeline & CRM (`DashboardView`, `ItemsView`, `OutwardView`, `SuppliersView`, `ClientsView`, `OrderHistoryView`):**
  - Append-only inventory ledger (`inward_batches`, `stage_movements`, `dispatches`, `batch_allocations`, `item_stock_receipts`) with DB trigger enforcement and `v_component_stock` / `v_location_stock` views.

## Database & Security Architecture (`supabase/migrations/`)

- `20261118000000_sync_order_allocations_to_inward_stock.sql`: Order BOM-to-inventory inwarding and reversal RPCs.
- `20261130000000_add_order_follow_ups.sql`: `follow_up_stages`, `order_follow_up_steps`, `user_profiles` hardening, audit trigger, and `init_order_follow_up`.
- `20261204000000_orders_consolidation_realtime_and_fixes.sql`: Enables `supabase_realtime` on `material_allocations`, revokes `anon` writes on `material_allocations`, enforces `is_follow_up_editor()` + active-order RLS on `material_allocations` and `production_orders`, adds `guard_material_allocations_update()` `BEFORE UPDATE` trigger (with FK `ON DELETE SET NULL` exemption and RPC RBAC), and restricts `anon` `EXECUTE` on production order/allocation RPCs.
- `20261205000000_fix_orders_rpcs_and_lifecycle.sql` (synced in `supabase/setup.sql` Parts 30–31): Fixes `stock_manager` revert RBAC deadlock in `revert_material_allocation_rpc`, prevents phantom bottle batch synthesis on `source = 'stock'`, replaces 2-arg `batch_receive_material_allocations_rpc` with atomic `p_sku_mappings` support, adds `reopen_production_order_rpc`, and synchronizes `setup.sql` for clean fresh deployments.
- `20261206000000_orders_rbac_stock_and_rls_hardening.sql` (synced in `supabase/setup.sql` Parts 30–32): Revokes `anon` read/write privileges across all 15 tables and 5 analytical views (`authenticated` role-scoped RLS), adds `v_order_reserved_stock`, grants `stock_manager` Orders read & stock BOM allocation/revert permissions (`OD-01`), keeps `v_component_stock.available_stock` ledger-pure (`OD-02`), adds `FOR UPDATE SKIP LOCKED` bottle batch linking, adds `trg_sync_order_in_progress_on_movement` on `stage_movements`, hardens `create_production_order_with_allocations` & `repeat_production_order`, and removes hardcoded credentials from `seed_factory_workstation_account`.
- `20261207000000_remove_box_and_bottle_order_status_steps.sql`: Removes `box_order_status` and `bottle_order_status` and renumbers remaining steps `1..13`.
- `20261208000000_update_order_sections_and_batch_details.sql` (synced in `supabase/setup.sql` Parts 29 & 33): Preserves non-empty notes from removed steps, removes 6 deprecated follow-up stages (`bottle_colour_order_status`, `bottle_printing_status`, `cap_status`, `card_design_status`, `card_order_status`, `sticker_order_status`), adds `sticker_dimension_to_party` and `sticker_design_received` (9 canonical steps total), creates `order_batch_details` with `trg_order_batch_details_guard` (cascade-safe, `ON DELETE SET NULL`-safe, JSONB `variants` & `total_qty` server computation), active-order `is_follow_up_editor()` RLS, `supabase_realtime`, and `repeat_production_order` cloning.
- `20261209000000_add_printing_details_to_allocations.sql`: Adds `printing_details` JSONB column, validation/normalization trigger, received-row lock, and `repeat_production_order` cloning on `material_allocations`.
- `20261209120000_harden_batch_images_storage_rls.sql`: Revokes anonymous access on `storage.objects` (`batch-images`), restricts uploads to active operational roles (10 MB cap, blocks `image/svg+xml`), and restricts deletes to `admin`, `inward_manager`, or `stock_manager`.
- `20261210000000_add_order_date_and_mandatory_due_date.sql` & `20261210120000_fix_orders_printing_and_date_constraints.sql`: Adds `production_orders.order_date` (`NOT NULL DEFAULT CURRENT_DATE`), mandatory `due_date >= order_date` checks, and updated `create_production_order_with_allocations` / `repeat_production_order`.
- `20261210140000_concurrency_performance_and_locking_hardening.sql`: Adds `material_allocations.updated_at` optimistic concurrency checks inside `guard_material_allocations_update()`, hardens multi-batch/split/dispatch RPCs with `ORDER BY id FOR UPDATE`, adds composite indexes, and wraps RLS auth helpers in `(SELECT ...)` InitPlans.
- `20261211000000_add_coloring_vendor_to_stage_movements.sql`: Adds `coloring_vendor_id` and `coloring_vendor_name` to `stage_movements`, fixes `_assert_stage_movement_caller_rbac` (`stages.sequence_no`), and updates movement RPCs.

> For a detailed flow diagram of the Order Vendor BOM & Inward Stock pipeline introduced in `20261118000000`, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
