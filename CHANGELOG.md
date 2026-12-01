# Changelog

## Unreleased — Order Follow Up Module & Quality Baseline

### Added
- **Database Migration (`supabase/migrations/20261130000000_add_order_follow_ups.sql` & `supabase/setup.sql` Part 29):**
  - `public.follow_up_stages` master catalog seeded with 15 canonical manufacturing milestones across 4 phases.
  - `public.order_follow_up_steps` child table with indexes, `ON DELETE CASCADE`, and idempotent backfill for non-cancelled orders.
  - `SECURITY DEFINER` triggers `update_order_follow_up_step_audit()` (column locks, server-side `updated_by` resolution, SQL attribution) and `trg_production_order_init_follow_up()` + `init_order_follow_up(uuid)` RPC.
  - `get_my_user_role()`, `is_follow_up_editor()`, hardened `user_profiles` write policies (admin-only), strict active-order RLS on `order_follow_up_steps`, and `supabase_realtime` publication for `order_follow_up_steps` & `production_orders`.
- **Follow Up UI & Domain Layer:**
  - `src/views/FollowUpView.tsx`, `src/views/follow-up/FollowUpOrderCard.tsx`, `src/views/follow-up/FollowUpStepRow.tsx`, `src/views/follow-up/QuickCreateOrderModal.tsx`, and `src/views/follow-up/followUpUtils.ts`.
  - `src/lib/queries/follow-up.ts` with 40-order chunked step fetching, separated active/archive queries, and conditional `pinnedOrderId` loading.
  - Cross-view navigation links in `OrdersView.tsx`, `GlobalSearchModal.tsx`, `AppShell.tsx`, and `App.tsx`.
- **Tests & Documentation:**
  - Added `src/lib/__tests__/follow-up.test.ts` (12 tests) and `src/views/follow-up/__tests__/followUpUtils.test.ts` (12 tests); extended `auth.test.ts` and `utils.test.ts`.
  - Added `IMPLEMENTATION_PLAN_FINAL.md`, `IMPLEMENTATION_PROGRESS.md`, `DEPLOYMENT.md`, `ENVIRONMENT_VARIABLES.md`, `TESTING.md`, and `CHANGELOG.md`.

### Changed
- `src/components/AppShell.tsx`: Added `'follow-up'` nav tab, `min-w-0` flex-shrink header layout for 9 desktop tabs across `1024px`–`1536px+`, and `print:hidden` on offline banner.
- `src/components/Toast.tsx`: Added `print:hidden` to `ToastContainer`.
- `src/lib/auth.tsx` & `src/lib/types/auth.ts`: Added `'manage_follow_ups'`, `'follow-up'` access rules, `resolveEffectiveUserProfile` inactive downgrade, and `'42501'` warning suppression.
- `src/views/AccessDeniedView.tsx`: Registered `'follow-up'` in `VIEW_NAMES`.

### Fixed
- `FU-00`: Resolved 9 pre-existing TypeScript errors and 4 pre-existing ESLint errors in `src/views/VendorPendingView.tsx` and `src/views/vendor-pending/__tests__/vendorPendingGrouping.test.ts`.
