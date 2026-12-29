# `ffstock` Performance Ledger (`PERF.md`)

Baseline measurements captured before code optimizations (on top of the uncommitted coating-sync working tree). Every phase records a focused metric delta and a **keep** / **revert** verdict.

## Baseline vs Final Summary

| Metric | Baseline | Final | Delta |
|---|---:|---:|---:|
| **Entry chunk (`index-*.js`)** | `118.57 KB` / `34.11 KB gz` | `63.87 KB` / `18.93 KB gz` | **-44.5% gz** |
| **Initial boot JS (entry + preloads)** | `417.73 KB` / `119.80 KB gz` | `363.03 KB` / `104.62 KB gz` | **-12.7% gz** |
| **`OrdersView` initial chunk** | `395.38 KB` / `92.88 KB gz` | `236.00 KB` / `58.14 KB gz` | **-37.4% gz** |
| **`DashboardView` initial chunk** | `272.42 KB` / `51.01 KB gz` | `169.97 KB` / `31.21 KB gz` | **-38.8% gz** |
| **CSS (`index-*.css`)** | `101.77 KB` / `15.65 KB gz` | `101.77 KB` / `15.65 KB gz` | `0.0%` |
| **Orders UI token leaks in entry chunk** | `3` (`bottles_finish`, `box_keyline`, `sticker_labels`) | `0` | **Eliminated** |
| **Automated tests failing** | `11` (`vendor-portal.test.ts`) | `0` | **100% green** |

## Experiment Log

| Phase | Change | Metric | Baseline | Result | Verdict | Reason |
|---|---|---|---|---|---|---|
| 0 | Local midday fake clock `new Date(2026, 11, 9, 12, 0, 0)` + `mockRpc.mockReset()` / `mockFrom.mockReset()` in `vendor-portal.test.ts` | Failing tests | 11 failed | 0 failed (23/23 passing) | **Keep** | Timezone-safe green test gate before optimizing |
| 1A | Stable `useCallback` handlers + `matchedContextByOrderId` per-order cache in `OrdersView.tsx` | Broken `React.memo(UnifiedOrderCard)` closures | Inline arrows + fresh context every change | Stable refs across unrelated edits | **Keep** | Preserves memoization on collapsed sibling cards |
| 1B | Single-pass `computeOrdersViewFacets()` + `useDeferredValue(searchQuery)` / `deferredHasFocusedFilter` | Filter passes per keystroke | 5× `filterUnifiedOrders` | 1× loop, verified exact parity (`ordersFacets.test.ts`) | **Keep** | 5× less synchronous work while keeping search input immediate |
| 1C | Early-return nested lookup + ref-keyed `Set` caches in `ordersRealtimeSubscription.ts` | Allocations per Realtime event | `flatMap().find()` + 2× `new Set()` | 0 intermediate arrays when refs unchanged | **Keep** | Cuts GC churn during active floor updates |
| 1D | Signature-keyed `matrixStages` memo in `OrdersChecklistView.tsx` | `matrixColumns` identity churn | New array on every order edit | Stable unless stage keys/order/labels change | **Keep** | Avoids redundant `StickyChecklistTable` `useLayoutEffect` measurements |
| 2A | Synchronous `previewRef` helper + unmount revoke in `InwardStockModal.tsx` | Blob URL leak on unmount | Never revoked if unmounted open | Revoked synchronously & on unmount | **Keep** | Stops blob memory growth over long shifts |
| 2B | Clear `Promise.race` timeouts in `finally` in `AuthProvider.tsx` | Dangling 10s/5s timers | Left active after resolution | Always cleared | **Keep** | Prevents leaked timeout handles |
| 2C | Bounded LRU (`maxEntries = 100`) + expired-read cleanup + dual-hash `buildCompactIdListKey()` | Cache growth / key length | Unbounded `Map`, ~18 KB keys | Bounded LRU, <60-char keys, prefix preserved | **Keep** | Stops unbounded growth; verified in `cache.test.ts` |
| 2D | Cache sticky chrome nodes + CSS `top` with `resize`/detach/`MutationObserver` refresh in `StickyChecklistTable.tsx` | Scroll rAF DOM queries | `querySelectorAll` + `getComputedStyle` every frame | Geometry reads only during scroll | **Keep** | Eliminates per-frame style recalculation |
| 3A | Pure `computeComponentStockSummary` memoized on `asOfDate` + surgical `suppliers`/`items` Realtime patching in `useDashboardData.ts` | Network requests on `asOfDate` change / supplier edit | 11 full queries | 0 queries on `asOfDate`; 1 table patch on `suppliers`/`items` | **Keep** | Huge drop in redundant Supabase traffic |
| 3B | Chunk `linkedOrderIds` (≤40), check `error`, slim columns, gate `suppliers`-only `refreshItemData`, remove duplicate `finishing_receipts` reload in `useOutwardData.ts` | Unchunked `.in()` + redundant refreshes | Unbounded `.in('*')` + ignored error + unconditional reload | Chunked, checked, scoped | **Keep** | Prevents HTTP 414 / silent truncation and wasted reloads |
| 3C | Reuse `filterCaps`/`filterAtomizers`/`filterBoxes` via `useMemo` + surgical `suppliers` Realtime patch in `ItemsView.tsx` | Redundant state/calls + supplier reload storm | 3 extra fetches + 9-query reload | Derived from `items` + 1-table patch | **Keep** | Zero drift via shared helpers |
| 3D | Extracted pure `normalizeComponentEntities` + O(I+B+M+D) pre-indexed `computeComponentStockSummary` in `components.ts` | Asymptotic complexity | `O(I×B×M)` + `O(I×D)` linear scans | `O(I+B+M+D)` indexed maps (parity tested) | **Keep** | Reusable synchronously in Dashboard `useMemo` |
| 3E | Removed hoisted duplicate `isMissingBatchDetailsTableError` in `orders-unified.ts` | Dead/duplicate code | Duplicated inside function body | Reuses top-level `isMissingTableError` | **Keep** | Zero-risk hygiene cleanup |
| 5A | Extracted `src/lib/orderSorting.ts` + direct `@/lib/queries/search` import in `GlobalSearchModal.tsx` (+ updated test mock) | Orders UI leak in entry chunk | 3 leaked section tokens | `0` leaked tokens | **Keep** | Breaks entry-chunk import chain cleanly |
| 5B | Lazy-loaded `GlobalSearchModal` & `LoginView` (in both `App.tsx` and `AppShell.tsx`) | Entry chunk gz | `34.11 KB gz` | `18.93 KB gz` | **Keep** | -44.5% entry JS gzipped |
| 5C | Lazy-loaded closed modals/panels in `OrdersView.tsx` & `DashboardView.tsx` + print-chunk resolution guard | Route chunk gz | `OrdersView 92.88`, `DashboardView 51.01` | `OrdersView 58.14`, `DashboardView 31.21` | **Keep** | Both well under 60 KB gz budget |
| 5D | Removing `vendor-icons` from `manualChunks` in `vite.config.ts` | Boot JS gz vs HTTP requests | `104.62 KB gz` (1 icon chunk) | `100.13 KB gz` (**28** tiny icon chunks, +1.44 KB `OrdersView`, +2.16 KB `vendor-react`) | **Revert** | 28 extra HTTP requests hurt real-world factory Wi-Fi/4G far more than 4.5 KB gz saves |
| 5E | Non-blocking Google Fonts preload + `<noscript>` fallback in `index.html` | Render-blocking font stylesheet | Blocking `<link rel="stylesheet">` | Async preload + swap | **Keep** | Faster FCP/LCP (CSP `'unsafe-inline'` verified) |
| 6 | Added `scripts/check-bundle-budget.mjs` | Automated regression guard | None | Enforces boot/entry/route/CSS budgets + leak check | **Keep** | Prevents future bundle bloat |

## Deferred — Requires Live Database (`EXPLAIN ANALYZE`)
**Phase 4** (`get_used_batch_ids()` RPC, `get_batches_stock(uuid[])` RPC, and `v_component_stock` parity migration) was **intentionally not shipped** without live Postgres access for `EXPLAIN ANALYZE` verification. Note that the confirmed **live `v_component_stock` bottle-scrap double-subtraction bug** (`20260926000000_production_readiness_consolidation.sql:449-450`) and `COALESCE` vs `NULLIF(..., 0)` / `batch_allocations` parity gaps should be audited and fixed against production data in the next DB-enabled session (preserving `security_invoker = true` and `authenticated`-only grants).
