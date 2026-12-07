> **Archival Status:** Historical Follow Up specification (`docs/01`–`docs/10`). See [`../ARCHITECTURE.md`](../ARCHITECTURE.md) and [`../IMPLEMENTATION_PLAN_FINAL.md`](../IMPLEMENTATION_PLAN_FINAL.md) for current UI/UX specs.

# 05. UI/UX and Design System Specification

## 1. Navigation & Information Architecture

### 1.1 Entry Points

- **Primary Navigation (`src/components/AppShell.tsx`):**
  - Insert `{ id: 'follow-up', label: 'Follow Up', icon: ListChecks, shortLabel: 'Follow' }` into `ALL_NAV_ITEMS` directly after `Orders` (`dashboard` -> `orders` -> `follow-up` -> `vendor-pending` -> `clients` -> `items` -> `suppliers` -> `outward` -> `order-history`).
  - **Responsive Header Fit Fix (`1024px` `lg`, `1280px` `xl`, & `1536px+` `2xl`):** At `1024px` (`976px` container inner width), 9 tabs with icons plus brand subtitle, search, and role badge exceed `976px`, and the right header container (`AppShell.tsx:190`) lacks `min-w-0`. Furthermore, because `AppShell.tsx:137` caps width at `max-w-7xl` (`1280px` -> `1232px` inner width even on `1440px+` and `1536px+` monitors), unhiding brand subtitle (`~195px`) + `Live Ledger` badge + `2xl:w-56` (`224px`) search + `2xl:max-w-[150px]` role badge + all 9 tab icons (`~162px`) + full tab labels inside `max-w-7xl` at `2xl` (`>= 1536px`) would total `~1,550px` (`~318px` overflow). Fix all constraints deterministically across every desktop breakpoint (`1024px`, `1280px`, `1440px`, `1536px+`):
    - Add `min-w-0 flex-1 justify-end` to the right header wrapper (`AppShell.tsx:190`), `lg:gap-2` on the outer header row (`line 137`), `min-w-0 overflow-x-auto scrollbar-none` on `<nav>` (`line 226`), and `print:hidden` on the offline banner (`line 132`).
    - Keep `"Live Ledger"` badge (`hidden sm:inline-flex lg:hidden` at `line 161`) and `"Factory Inventory & Production Portal"` subtitle (`hidden sm:block lg:hidden` at `line 165`) visible on tablet (`sm`/`md`) and hidden across desktop (`lg+`) so `ffstock` stays compact inside `max-w-7xl` (`1232px` inner width).
    - Keep `<nav>` tab icons hidden on desktop (`hidden` / `lg:hidden` at `line 243`, keeping icons in the mobile drawer and bottom bar), compact search width `w-36 lg:w-24 xl:w-36 2xl:w-40` (with `hidden xl:inline-flex` on `Ctrl K`), compact role badge (`lg:px-2 shrink-0` on `<button>` at `line 196`, `max-w-[120px] lg:max-w-[76px] xl:max-w-[115px] 2xl:max-w-[120px]` on inner `<span>` at `line 200`), and on `<nav>` tabs use `shortLabel: 'Follow'` (`xl:inline` / `xl:hidden`) and `lg:px-1.5 xl:px-2 lg:gap-1` so all 9 tabs fit completely visible at `1024px` (`~847px <= 976px`), `1280px` (`~1,134px <= 1,232px`), and `1536px+` (`~1,175px <= 1,232px`) with zero clipping or horizontal scroll. Also add `print:hidden` on `ToastContainer` (`src/components/Toast.tsx:100`) so active toast notifications never print over Follow-Up Sheets.
  - **Mobile Bottom Bar:** `visibleNavItems.slice(0, 4)` displays `Dashboard`, `Orders`, `Follow Up`, `Pending` + `More` drawer for `admin`, `viewer`, and `vendor_manager`.
- **Access Denied Mapping (`src/views/AccessDeniedView.tsx`):**
  - Register `'follow-up': 'Order Follow Up Tracking'` in `VIEW_NAMES: Record<View, string>`.
- **Cross-View Shortcuts:**
  - `OrdersView.tsx`: Add a subtle `"Follow Up"` button in each order summary header (`canAccessView('follow-up') && onViewChange?.('follow-up', { orderId: order.id })`).
  - `GlobalSearchModal.tsx`: On `'order'` result cards when `canAccessView('follow-up')`, add a compact secondary `"Follow Up"` action button using `e.stopPropagation()` (allowing clean `flex-wrap` / compact sizing on `375px` mobile screens) so clicking it navigates directly to `onNavigate('follow-up', { orderId: item.order.id })` while clicking the row continues opening `OrdersView` / `OrderHistoryView`.
  - `FollowUpView.tsx`: `"View BOM"` button (shown only when `canAccessView(order.status === 'completed' ? 'order-history' : 'orders')`) routes active or cancelled orders (`planning` / `in_progress` / `cancelled`) to `onViewChange?.('orders', { orderId: order.id })` and completed orders to `onViewChange?.('order-history', { clientId: order.client_id })`. Disable `"Export CSV"` when `filteredOrders.length === 0`.

---

## 2. Screen Layout & Component Hierarchy (`FollowUpView.tsx`)

```text
FollowUpView
├── PageHeader ("Order Follow Up" + subtitle + Read-Only badge + "+ Quick Order" / "Export CSV" actions)
├── KPI Summary Strip (4 cards: Active Orders | Order Confirmed | Blocked "No" Items | Ready 15/15)
├── Filter & Search Bar
│   ├── SearchInput (Order No, Product, Client, or Custom Message text)
│   ├── Client Select Dropdown (initialized from initialClientId if provided)
│   ├── Readiness Filter Pills (All | Unconfirmed | Has "No" Blockers | Pending | All "Yes")
│   ├── Step Filter Dropdown (Filter orders where specific step is Pending or No)
│   └── Toggles ("Include Completed", "Include Cancelled", Expand All / Collapse All)
└── Order Follow-Up List
    └── FollowUpOrderCard (Collapsible Accordion per Order)
        ├── Card Header: PO No | Client | Product & Variants | Qty | Due Date | Order Status / Confirmed Badge | Progress Bar (X/15 Yes) | Blocked Count | Actions (WhatsApp Party, Copy Summary, View BOM, Print)
        └── Expanded 4-Phase Checklist Grid
            ├── Phase 1: Order & Box Keyline (Steps 1–3)
            ├── Phase 2: Box & Bottle Orders (Steps 4–6)
            ├── Phase 3: Bottle Colour & Printing (Steps 7–11)
            └── Phase 4: Caps, Cards & Stickers (Steps 12–15)
                └── FollowUpStepRow (per step)
                    ├── Step # + Label + Counterparty Badge (Party / Vendor / Internal)
                    ├── 3-State Segmented Control: [ ✓ Yes ] [ ✕ No ] [ ◷ Pending ]
                    ├── Custom Message Input + Save/Saved indicator + Char counter (>850)
                    └── Audit footer (shown ONLY when step.updated_by || step.updated_by_user_id is non-null)
```

---

## 3. Design Tokens & Visual Conventions

Strictly reuse existing Tailwind CSS v3 (`^3.4.1`) tokens from `src/components/ui/`:

- **Surface & Cards:** `rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm` (`Card`), `bg-slate-50` page background.
- **Inputs:** `inputClass` (`rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm`).
- **Typography:** `text-2xl font-bold tracking-tight text-slate-900` page heading; uppercase `text-[11px] font-bold tracking-wider text-slate-500` phase headers.
- **Status Pill Semantics (Color + Icon + Text + WCAG AA >= 4.5:1 Contrast):**

| Status    | Active Pill Classes                                      | Inactive / Hover Classes                                                                   | Icon (`lucide-react`) |
| --------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------- |
| `yes`     | `bg-emerald-600 text-white border-emerald-600 shadow-sm` | `bg-white text-slate-600 border-slate-200 hover:border-emerald-300 hover:text-emerald-700` | `CheckCircle2`        |
| `no`      | `bg-rose-600 text-white border-rose-600 shadow-sm`       | `bg-white text-slate-600 border-slate-200 hover:border-rose-300 hover:text-rose-700`       | `XCircle`             |
| `pending` | `bg-amber-600 text-white border-amber-600 shadow-sm`     | `bg-white text-slate-600 border-slate-200 hover:border-amber-300 hover:text-amber-700`     | `Clock`               |

- **Counterparty Badges:**
  - `client` ("Party"): `bg-indigo-50 text-indigo-700 border-indigo-200`
  - `vendor` ("Vendor"): `bg-orange-50 text-orange-700 border-orange-200`
  - `internal` ("Internal"): `bg-slate-100 text-slate-700 border-slate-200`

---

## 4. Interaction Design for `Yes / No / Pending` & `Custom Message`

1. **Instant Status Toggle:**
   - Clicking `Yes`, `No`, or `Pending` immediately updates UI optimistically and persists via `updateFollowUpStep` (no-op if already selected or `isReadOnly`).
2. **Low-Friction Custom Message Entry & Draft Preservation:**
   - Every `FollowUpStepRow` renders an inline `<input type="text" maxLength={1000} />` for `Custom Message` (desktop: right column; mobile: directly below pills).
   - Syncs `draftMessage` from `step.custom_message` **only** when `!isFocused && !isDirty` (where `isDirty = draftMessage !== (step.custom_message ?? '')`).
   - `onMessageSave` returns `Promise<boolean>`; when it resolves `true`, `FollowUpStepRow` updates `draftMessage` to the normalized trimmed string (`draftMessage.trim()`), clearing `isDirty` cleanly even if trailing spaces were trimmed; when it resolves `false` (save failure/offline), `draftMessage` remains unchanged so operator text is never lost.
   - Saves on `onBlur` (only when `draftMessage.trim() !== (step.custom_message ?? '')` and `!skipNextBlurSaveRef.current`; if only trailing spaces differ, normalizes `draftMessage` locally without a DB write), `Enter`, or explicit compact `Save` button; `Escape` sets `skipNextBlurSaveRef.current = true`, reverts `draftMessage`, and blurs safely without firing a save.
   - Displays character counter when length `> 850` (max `1000`).
3. **Unconfirmed Order Callout:**
   - If `order_confirmed !== 'yes'`, display an amber/rose notice strip inside the expanded card (`Order confirmation is currently Pending/No — confirm commercial specs with party`) while keeping downstream steps editable on active orders.
4. **Quick Create Order Modal (`+ Quick Order`):**
   - Gated by `canPerform('manage_orders')`; allows selecting an existing `Client` (showing `status === 'active'` clients first/filtered, or quick-creating a new client inline when `canPerform('manage_clients')`, updating local `clients` state sorted by `name` and auto-selecting the created client), entering `product_name`, `total_qty` (`min="1"` plus explicit JS validation `Number.isInteger(qty) && qty >= 1`), `variants` (reusing preset size chips + tag input), `due_date`, `notes`, invoking `createProductionOrder` (handling errors via `toast.error(getErrorMessage(err))`), resetting any conflicting active filters (`searchQuery`, `selectedClientId`, `readinessFilter`, `stepFilter`), setting `hasInitializedExpansionRef.current = true` and explicitly expanding the created order ID in `expandedOrderIds`, decrementing `inFlightMutationsRef.current` once `createProductionOrder` settles, and reloading silently (`loadData(true)`).
5. **Deep-Link Expansion (`initialOrderId`) & Print Sheet Without Realtime Collapse:**
   - If `initialOrderId` refers to a `completed` or `cancelled` order, `FollowUpView` passes `pinnedOrderId: initialOrderId` to `fetchOrdersWithFollowUps` (deduplicated by `id`) so the card is always found and expanded.
   - Whenever `initialOrderId` or `navKey` (incremented in `App.tsx` `handleViewChange` so repeated `GlobalSearchModal` jumps to the same order while already on `FollowUpView` still apply) changes with `initialOrderId` set, `FollowUpView` sets `hasInitializedExpansionRef.current = true` and clears active `searchQuery`, `selectedClientId`, `readinessFilter`, and `stepFilter` so the target order is never hidden by prior filters (if only `initialClientId` is passed without `initialOrderId`, `selectedClientId` initializes/updates to `initialClientId` inside the same prioritized effect so the two props never race).
   - `expandedOrderIds` initializes strictly once on first non-empty mount (tracked via `hasInitializedExpansionRef = useRef(false)`) or updates on explicit user toggle/Expand All, Quick Order creation, or `initialOrderId`/`navKey` trigger—never inside silent Realtime reloads (`isSilent = true`) or non-silent `Include Completed`/`Include Cancelled` toggle reloads. `activeNonSilentLoadsRef` guards `setLoading(false)` independently of `loadSeqRef.current` so concurrent mutations or silent reloads never leave `loading` stuck `true`. `loadSeqRef` (advanced on both `loadData` starts and local mutations) plus `inFlightMutationsRef` / `pendingSilentReloadRef` (deferring silent refreshes until in-flight mutations finish, and queuing `pendingSilentReloadRef` if a non-silent `loadData(false)` is superseded by a concurrent local mutation, draining via `loadDataRef.current(true)` so stale filter closures are never used) prevent overlapping fetches from overwriting optimistic edits. Silent reloads (`isSilent = true`) never set blocking full-page `error` state on transient fetch failures. Fallback `initOrderFollowUp` runs only on non-silent loads for active orders with `0` steps and tracks attempted IDs in a `Set` ref so failures never loop.
   - **Print Sheet (`REQ-FU-013`):** Return a React Fragment (`<>...</>`) whose **top-level siblings** are: (1) the interactive `FollowUpView` wrapper with `className={printOrder ? 'print:hidden' : undefined}` (so `Ctrl+P` when `printOrder === null` still works), and (2) `{printOrder && <div className="hidden print:block bg-white p-6 text-black">...</div>}` outside the `print:hidden` wrapper (avoiding `fixed inset-0` so multi-page sheets don't clip, and without `<button>` elements which `index.css` hides globally in `@media print`). Clear any pending `printTimerRef.current` before scheduling `window.print()` (`250ms`) and on unmount, and clear `printOrder` on `window` `afterprint`. (`AppShell.tsx:132` offline banner and `Toast.tsx:100` `ToastContainer` also carry `print:hidden`.)

---

## 5. Responsive Breakpoints & UI States

| Breakpoint                | Layout Behavior                                                                                                                                                                                                |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mobile (`< 640px`)        | 2x2 KPI grid; stacked filter controls; each `FollowUpStepRow` stacks label, full-width 3-column `Yes / No / Pending` button group (`min-h-[40px]`), and full-width `Custom Message` input.                     |
| Tablet (`640px – 1023px`) | 2x2 or 4-column KPI grid; compact filter bar; step label + pills on top row, custom message below.                                                                                                             |
| Desktop (`>= 1024px`)     | 4-column KPI strip; single-row filter bar; structured 12-column step row (`col-span-4` step title & party badge, `col-span-3` `Yes/No/Pending` segmented control, `col-span-5` `Custom Message` + audit meta). |

### Required UI States

- **Loading:** `TableSkeleton` matching `OrdersView.tsx`.
- **Empty (No Orders):** `EmptyState` with CTA `"Create First Order"` (if `canPerform('manage_orders')`) or `"Go to Orders"`.
- **Empty (Filtered):** `EmptyState` with `"Clear All Filters"` button.
- **Read-Only (`!canPerform('manage_follow_ups')` OR `order.status === 'completed' || order.status === 'cancelled'`):** Status pills and message input rendered disabled (`disabled`, `opacity-75`, cursor-default) with a `"Read-Only Mode"` / `"Completed (Read-Only)"` / `"Cancelled (Read-Only)"` badge.
- **Missing Steps on Read-Only/Archived Order:** If an order has 0 steps and the user/order is read-only, display a clean non-error notice instead of calling `initOrderFollowUp`.
- **Error:** `<ErrorBanner message={error} />` paired with an adjacent Retry `<Button onClick={() => loadData()}>` on initial load failure (`ErrorBanner` in `src/components/ui/feedback.tsx` accepts only `{ message: string }`); `Toast` notification + snapshot rollback on step save failure.

---

## 6. Accessibility Checklist

- Segmented `Yes / No / Pending` group uses `role="radiogroup"` with `aria-label="{step.label} status"` and `role="radio"` + `aria-checked`.
- Every `Custom Message` input has `aria-label="Custom message for {step.label}"`.
- Accordion expand/collapse buttons have `aria-expanded={isExpanded}`.
- Active status pills meet WCAG AA (`>= 4.5:1` contrast) and pair color with icon + label.
