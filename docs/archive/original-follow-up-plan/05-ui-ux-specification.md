# 05. UI/UX and Design System Specification

## 1. Navigation & Information Architecture

### 1.1 Entry Points
- **Primary Navigation (`src/components/AppShell.tsx`):**
  - Insert `{ id: 'follow-up', label: 'Follow Up', icon: ListChecks, shortLabel: 'Follow Up' }` into `ALL_NAV_ITEMS` directly after `Orders` (`dashboard` -> `orders` -> `follow-up` -> `vendor-pending` -> `clients` -> `items` -> `suppliers` -> `outward` -> `order-history`).
  - **Responsive Header Fit Check:** Because desktop nav now holds 9 items at `lg` (`1024px–1279px`), verify `shortLabel` width or compact `px-2` padding so the nav pill container never wraps or collides with the `Ctrl K` search bar.
  - **Mobile Bottom Bar:** Shows first 4 visible tabs (`Dashboard`, `Orders`, `Follow Up`, `Pending`) + `More` drawer for authorized roles.
- **Cross-View Shortcuts:**
  - `OrdersView.tsx`: Add a subtle `"Follow Up"` action button on each order header (`onViewChange('follow-up', { orderId: order.id })`).
  - `FollowUpView.tsx`: Add a `"View BOM"` link button on each order card (`onViewChange('orders', { orderId: order.id })`).

---

## 2. Screen Layout & Component Hierarchy (`FollowUpView.tsx`)

```
FollowUpView
├── PageHeader ("Order Follow Up" + subtitle + "+ Quick Order" / "Export CSV" actions)
├── KPI Summary Strip (4 cards: Active Orders | Order Confirmed | Blocked "No" Items | Ready 15/15)
├── Filter & Search Bar
│   ├── SearchInput (Order No, Product, Client, or Custom Message text)
│   ├── Client Select Dropdown
│   ├── Readiness Filter Pills (All | Unconfirmed | Has "No" Blockers | Pending | All "Yes")
│   ├── Step Filter Dropdown (Filter orders where specific step is Pending or No)
│   └── Toggle ("Include Completed" + Expand All / Collapse All)
└── Order Follow-Up List
    └── FollowUpOrderCard (Collapsible Accordion per Order)
        ├── Card Header: PO No | Client | Product & Variants | Qty | Due Date | Order Confirmed Badge | Progress Bar (e.g. 9/15 Yes) | Blocked Count | Actions (WhatsApp Party, Copy Summary, View BOM)
        └── Expanded 4-Phase Checklist Grid
            ├── Phase 1: Order & Box Keyline (Steps 1–3)
            ├── Phase 2: Box & Bottle Orders (Steps 4–6)
            ├── Phase 3: Bottle Colour & Printing (Steps 7–11)
            └── Phase 4: Caps, Cards & Stickers (Steps 12–15)
                └── FollowUpStepRow (per step)
                    ├── Step # + Label + Counterparty Badge (Client / Vendor / Internal)
                    ├── 3-State Segmented Control: [ ✓ Yes ] [ ✕ No ] [ ◷ Pending ]
                    ├── Custom Message Input / Inline Editor + Save indicator + Last updated meta
                    └── Validation / Saving / Error inline state
```

---

## 3. Design Tokens & Visual Conventions

Strictly reuse existing Tailwind CSS tokens from `src/components/ui/`:
- **Surface & Cards:** `rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm` (`Card`), `bg-slate-50` page background.
- **Inputs:** `inputClass` (`rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm`).
- **Typography:** `text-2xl font-bold tracking-tight text-slate-900` page heading; uppercase `text-[11px] font-bold tracking-wider text-slate-500` phase headers.
- **Status Pill Semantics (Color + Icon + Text — never color-only):**

| Status | Active Pill Classes | Inactive / Hover Classes | Icon (`lucide-react`) |
|---|---|---|---|
| `yes` | `bg-emerald-600 text-white border-emerald-600 shadow-2xs` | `bg-white text-slate-600 border-slate-200 hover:border-emerald-300 hover:text-emerald-700` | `CheckCircle2` |
| `no` | `bg-rose-600 text-white border-rose-600 shadow-2xs` | `bg-white text-slate-600 border-slate-200 hover:border-rose-300 hover:text-rose-700` | `XCircle` |
| `pending` | `bg-amber-500 text-white border-amber-500 shadow-2xs` | `bg-white text-slate-600 border-slate-200 hover:border-amber-300 hover:text-amber-700` | `Clock` |

- **Counterparty Badges:**
  - `client` ("Party"): `bg-indigo-50 text-indigo-700 border-indigo-200`
  - `vendor` ("Vendor"): `bg-orange-50 text-orange-700 border-orange-200`
  - `internal` ("Internal"): `bg-slate-100 text-slate-700 border-slate-200`

---

## 4. Interaction Design for `Yes / No / Pending` & `Custom Message`

1. **Instant Status Toggle:**
   - Clicking `Yes`, `No`, or `Pending` immediately updates the UI optimistically and persists via `updateFollowUpStep`.
   - Clicking the already-selected pill is a no-op (avoids accidental double requests).
2. **Low-Friction Custom Message Entry:**
   - Every `FollowUpStepRow` displays the `Custom Message` input directly inline (desktop: right side of the row; mobile: directly below the `Yes/No/Pending` segmented control)—never hidden behind a separate modal that forces 3 extra clicks per step.
   - Supports:
     - Auto-save on `onBlur` when dirty (`draft !== saved`).
     - Explicit compact Save button (`Save` / `✓ Saved`) appearing when dirty, plus `Enter` key to save (or `Ctrl+Enter` if textarea) and `Escape` to revert unsaved draft.
     - Character counter warning when approaching `1000` chars (e.g., `> 850`).
3. **Unconfirmed Order Callout:**
   - If `order_confirmed !== 'yes'`, display a crisp amber/rose notice strip inside the expanded card (`Order confirmation is currently Pending/No — confirm commercial specs with party`) while keeping downstream steps editable.

---

## 5. Responsive Breakpoints & UI States

| Breakpoint | Layout Behavior |
|---|---|
| Mobile (`< 640px`) | 2x2 KPI grid; stacked filter controls; each `FollowUpStepRow` stacks label, full-width 3-column `Yes / No / Pending` button group (`min-h-[40px]`), and full-width `Custom Message` input. |
| Tablet (`640px – 1023px`) | 4-column or 2x2 KPI grid; single-row search + filters; step label + pills on top row, custom message below. |
| Desktop (`>= 1024px`) | 4-column KPI strip; single-row filter bar; structured 12-column step row (`col-span-4` step title & party badge, `col-span-3` `Yes/No/Pending` segmented control, `col-span-5` `Custom Message` + timestamp). |

### Required UI States
- **Loading:** `TableSkeleton` matching `OrdersView.tsx`.
- **Empty (No Orders):** `EmptyState` with CTA `"Create First Order"` (if `canPerform('manage_orders')`) or `"Go to Orders"`.
- **Empty (Filtered):** `EmptyState` with `"Clear All Filters"` button.
- **Read-Only (`viewer` / `dispatch_manager`):** Status pills and message input rendered disabled (`disabled`, `opacity-75`, cursor-default) with a subtle `"Read-Only Mode"` badge in the header.
- **Error:** `ErrorBanner` with Retry button on initial load failure; `Toast` notification + rollback on step save failure.

---

## 6. Accessibility Checklist

- Segmented `Yes / No / Pending` group uses `role="radiogroup"` with `aria-label="{step.label} status"` and `role="radio"` + `aria-checked` (or native `aria-pressed` buttons).
- Every `Custom Message` input has an accessible `<label className="sr-only">` or `aria-label="Custom message for {step.label}"`.
- Accordion expand/collapse buttons have `aria-expanded={isExpanded}`.
- Color contrast meets WCAG AA (`text-white` on `bg-emerald-600`, `bg-rose-600`, `bg-slate-900`; `text-slate-950` or dark badge text where `amber` is used — verify `bg-amber-600 text-white` vs `bg-amber-500 text-slate-950` for >= 4.5:1 contrast!).

> **Accessibility Design Note:** On active `Pending` pill, prefer `bg-amber-600 text-white` (or `bg-amber-100 text-amber-900 border-amber-400`) rather than `bg-amber-500 text-white` to guarantee WCAG AA contrast >= 4.5:1.
