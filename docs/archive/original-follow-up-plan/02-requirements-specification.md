# 02. Product Requirements Specification (PRS)

## 1. Product Vision & Primary User Problem

**Product Vision:** Provide the follow-up coordinator and operations leadership in `ffstock` with a single, live, structured **Follow Up** workspace that tracks every commercial, artwork, approval, printing, and packaging order checkpoint from initial order confirmation through component readiness.

**Primary User Problem:** In contract fragrance manufacturing, an order cannot enter smooth production or BOM receiving until 15 interdependent handoffs with the **party (client)** and **vendors** are completed (order confirmation, box keyline exchange, box design approval, bottle order, bottle color shade approval & coating order, bottle design & `+positive` film/screen readiness, printing execution, cap, insert card design/order, and sticker order). Today, coordinators track these outside the system (spreadsheets/WhatsApp), causing missed handoffs, unclear `"No"` / `"Pending"` blockers, and lost context on why a step is stalled.

---

## 2. Target User Personas, Roles & Permissions

Mapped directly to existing `UserRole` definitions in `src/lib/types/auth.ts`:

| Persona | `UserRole` Key | Access on Follow Up Page | Permitted Actions |
|---|---|---|---|
| Plant General Manager | `admin` | Full Read & Write | View all orders, update any step (`yes`/`no`/`pending`), edit custom messages, create/initialize follow-ups, filter/export, manage custom steps |
| Procurement Officer | `vendor_manager` | Full Read & Write | Primary daily operator ("follow-up person"): update step statuses, write custom messages, send/copy WhatsApp follow-ups, quick-create orders |
| Logistics Officer | `dispatch_manager` | Read-Only | View follow-up readiness to forecast dispatch timelines; cannot edit statuses or messages |
| Inventory Controller | `stock_manager` | Read-Only *(configurable)* | Optional read visibility into bottle/cap/box order progress; cannot edit follow-up steps |
| Plant Auditor | `viewer` | Read-Only | Full read-only audit visibility across all active and completed follow-ups |
| Inward / Line Operators | `inward_manager`, `*_operator` | No Access | Restricted from Follow Up view via `canAccessView` (unchanged separation of duties) |

> **Ambiguity Flag (AF-01):** If the factory employs a dedicated coordinator login separate from `vendor@factory.local` (`vendor_manager`), confirm whether to reuse `vendor_manager` or introduce a new `follow_up_manager` role (tracked in `docs/10-risks-and-open-decisions.md`).

---

## 3. Core User Journeys

1. **Daily Follow-Up Review & Triage:** Coordinator opens the **Follow Up** tab from the top navigation bar, views summary KPIs (Total Active Follow-Ups, Unconfirmed Orders, Pending Steps, `"No"` / Blocked Steps), filters by client/status/step blocker, and opens an order's 15-step checklist.
2. **Updating a Milestone Status (`Yes` / `No` / `Pending`):** Coordinator clicks `Yes`, `No`, or `Pending` on any step (e.g., `Order Confirmed`, `Box Design Received`, `Bottle Colour Approval`). The state persists optimistically to Supabase and updates the order's completion progress bar immediately.
3. **Recording a Custom Message per Step:** Coordinator types or edits a step-specific custom message (e.g., `"Party requested matte black sample before final OK"`, `"Positive shared with printer on 30 Nov"`, `"Waiting for 50ml cap stock confirmation"`) and saves (blur / explicit save / Enter), timestamped with operator name and `updated_at`.
4. **Communicating Follow-Up Status to Party / Vendor:** Coordinator clicks **Copy Summary** or **WhatsApp Party** on an order card to generate a formatted message listing pending/blocked items and custom messages, reusing the existing `normalizePhoneForWhatsApp` utility.
5. **Cross-Navigation Between Orders & Follow Up:** Coordinator jumps directly from an order in `OrdersView` ("Open Follow Up") to that exact order on `FollowUpView`, or from `FollowUpView` ("View BOM") back to `OrdersView`.

---

## 4. Canonical 15-Step Follow-Up Checklist Specification

Every order tracked on the **Follow Up** page includes the following ordered milestones (matching the user's exact workflow sequence), grouped into 4 logical phases for scannability:

| # | `step_key` | Display Label | Phase Group | Primary Counterparty | Status Options | Custom Message |
|---|---|---|---|---|---|---|
| 1 | `order_confirmed` | Order Confirmed | 1. Order & Box Keyline | Client (Party) | `Yes` / `No` / `Pending` | Yes (free text) |
| 2 | `box_keyline_received` | Box Keyline Received | 1. Order & Box Keyline | Box Vendor / Internal | `Yes` / `No` / `Pending` | Yes (free text) |
| 3 | `box_keyline_sent_to_party` | Send Box Keyline to Party | 1. Order & Box Keyline | Client (Party) | `Yes` / `No` / `Pending` | Yes (free text) |
| 4 | `box_design_received` | Box Design Received | 2. Box & Bottle Orders | Client (Party) | `Yes` / `No` / `Pending` | Yes (free text) |
| 5 | `box_order_status` | Box Order Status | 2. Box & Bottle Orders | Box Vendor | `Yes` / `No` / `Pending` | Yes (free text) |
| 6 | `bottle_order_status` | Bottle Order Status | 2. Box & Bottle Orders | Bottle Vendor | `Yes` / `No` / `Pending` | Yes (free text) |
| 7 | `bottle_colour_approval` | Bottle Colour Approval | 3. Bottle Colour & Printing | Client (Party) | `Yes` / `No` / `Pending` | Yes (free text) |
| 8 | `bottle_colour_order_status` | Bottle Colour Order Status | 3. Bottle Colour & Printing | Coating Vendor | `Yes` / `No` / `Pending` | Yes (free text) |
| 9 | `bottle_design_status` | Bottle Design Status | 3. Bottle Colour & Printing | Client / Designer | `Yes` / `No` / `Pending` | Yes (free text) |
| 10 | `bottle_printing_positive` | Bottle Printing (+Positive) | 3. Bottle Colour & Printing | Designer / Printer | `Yes` / `No` / `Pending` | Yes (free text) |
| 11 | `bottle_printing_status` | Bottle Printing Status | 3. Bottle Colour & Printing | Printing Vendor | `Yes` / `No` / `Pending` | Yes (free text) |
| 12 | `cap_status` | Cap Status | 4. Caps, Cards & Stickers | Cap Vendor | `Yes` / `No` / `Pending` | Yes (free text) |
| 13 | `card_design_status` | Card Design Status | 4. Caps, Cards & Stickers | Client / Designer | `Yes` / `No` / `Pending` | Yes (free text) |
| 14 | `card_order_status` | Card Order Status | 4. Caps, Cards & Stickers | Card Printer | `Yes` / `No` / `Pending` | Yes (free text) |
| 15 | `sticker_order_status` | Sticker Order Status | 4. Caps, Cards & Stickers | Sticker Printer | `Yes` / `No` / `Pending` | Yes (free text) |

> **Ambiguity Flag (AF-02):** Step 2 (`Box Keyline Received`) and Step 3 (`Send Box Keyline to Party`) are derived from `"box keyline send ,received etc, send box keyline to the party"`. Confirm whether "etc" implies a 3rd keyline step (e.g., `Box Keyline Approved`) or if Steps 2 & 3 fully cover keyline receipt and dispatch.

---

## 5. Traceable Functional Requirements

| Req ID | Priority | Description | Dependencies | Acceptance Criteria | Validation Method |
|---|---|---|---|---|---|
| **REQ-FU-001** | **P0** | Add `Follow Up` view & navigation tab | `View` type, `AppShell.tsx`, `App.tsx` | `Follow Up` appears in desktop nav, mobile drawer, and bottom bar for authorized roles; clicking opens lazy-loaded `FollowUpView`. | Unit test (`auth.test.ts`) + UI navigation check |
| **REQ-FU-002** | **P0** | Automatic 15-step checklist initialization per order | DB migration (`follow_up_stages`, `order_follow_up_steps`) | Creating a `production_order` automatically provisions all 15 ordered steps with `status = 'pending'` and `custom_message = null`; existing active orders backfill idempotently. | SQL migration check + integration test |
| **REQ-FU-003** | **P0** | Uniform `Yes` / `No` / `Pending` status control on every step | `order_follow_up_steps` update API | Every one of the 15 steps renders a 3-state segmented control (`Yes`, `No`, `Pending`); clicking updates DB, sets `updated_at` & `updated_by`, and shows instant visual feedback. | Component/unit test + DB constraint check |
| **REQ-FU-004** | **P0** | Per-step Custom Message input & persistence | `order_follow_up_steps.custom_message` | Every step provides a `Custom Message` text input/expandable note field supporting up to 1,000 chars; persists on blur/save, clears cleanly if emptied, and survives reload. | Unit test + manual E2E persistence test |
| **REQ-FU-005** | **P0** | RBAC & RLS enforcement | `auth.tsx`, Supabase RLS policies | Only `admin` and `vendor_manager` (`manage_follow_ups`) can mutate statuses/messages; `viewer` and read-only roles see disabled controls and DB rejects unauthorized `anon` writes. | `auth.test.ts` + SQL RLS verification |
| **REQ-FU-006** | **P1** | Search, client filter, status/blocker filter & step filter | `FollowUpView` filter state | Coordinator can filter orders by Order No / Product / Client name, by Client dropdown, by overall state (All, Unconfirmed, Blocked/`No`, Pending, All `Yes`), or by specific stalled step (e.g., `Bottle Colour Approval = Pending`). | Pure calculation unit test (`followUpUtils.test.ts`) |
| **REQ-FU-007** | **P1** | Progress summary & KPI cards | `followUpUtils.ts` | Header displays KPIs (Active Orders, Confirmed Orders, Blocked/`No` Items, Fully Ready Orders); each order card shows `X/15 Yes` progress bar, `No` alert count, and `Order Confirmed` badge. | Unit test for aggregation helpers |
| **REQ-FU-008** | **P1** | Real-time multi-terminal sync | Supabase `postgres_changes` | Updates to `order_follow_up_steps` or `production_orders` from one browser session automatically refresh other open Follow Up sessions without collapsing expanded cards. | Multi-tab manual verification |
| **REQ-FU-009** | **P1** | Cross-view navigation (`OrdersView` <-> `FollowUpView`) | `NavigationContext` in `AppShell.tsx` | `OrdersView` order header has a `Follow Up` button opening that order in `FollowUpView`; `FollowUpView` has a `View BOM` button opening `OrdersView`. | UI integration verification |
| **REQ-FU-010** | **P1** | WhatsApp & Copy Follow-Up Message generator | `normalizePhoneForWhatsApp`, `clients.phone` | Coordinator can click `Copy Follow-Up` or `WhatsApp Party` on any order to share a structured message of pending/`No` steps and their custom messages. | Unit test for message formatter |
| **REQ-FU-011** | **P2** | Quick Create Order from Follow Up + Completed Orders toggle | `createProductionOrder` RPC | Coordinator can create a new order directly from Follow Up (auto-initializing its 15 steps) and toggle viewing `completed` orders in read-only/audit mode. | Integration verification |
| **REQ-FU-012** | **P2** | Repeat Order follow-up reset & CSV export | `repeat_production_order`, `downloadCSV` | Repeating an order creates fresh `pending` follow-up steps (does not copy old `yes` approvals); coordinator can export filtered follow-up matrix to RFC 4180 CSV. | Unit test for CSV row builder |
| **REQ-FU-013** | **P3** | Printable Follow-Up Sheet | Browser `@media print` | Clean print summary for an order's 15 steps, statuses, and custom messages. | Visual print preview check |

---

## 6. Business Rules, Error States & Edge Cases

1. **Order Confirmation Gate (Informational vs Hard Lock):**
   - When `order_confirmed` is `'no'` or `'pending'`, the UI displays a prominent warning banner (`Order not yet confirmed by party`), **but does not hard-block** updating downstream steps (e.g., vendor inquiries for bottle or keyline often start in parallel before formal PO sign-off).
2. **Cancelled / Completed Orders:**
   - Cancelled orders (`status === 'cancelled'`) are hidden by default (toggleable via filter) and read-only. Completed orders (`status === 'completed'`) appear only when "Include Completed" is toggled on.
3. **Concurrent Edits / Network Failure:**
   - Optimistic UI update rolls back cleanly to the previous state and triggers `toast.error(getErrorMessage(err))` if the Supabase update fails or offline mode is detected (`!navigator.onLine`).
4. **Input Validation & Empty States:**
   - Custom messages are trimmed on save (`''` normalized to `null`), capped at `1000` characters, and rendered safely via React text interpolation (XSS-safe).
   - Empty states cover: (a) zero active orders exist, (b) active filters match zero orders (with "Clear Filters" action), and (c) pending DB migration (`PGRST205` actionable message in `getErrorMessage`).
5. **Accessibility & Responsive Expectations:**
   - `Yes` / `No` / `Pending` controls use `role="radiogroup"` / `aria-pressed` or semantic radio buttons with `>= 40px` touch target height on mobile (`sm:` compact `32px–36px` on desktop), distinct color + icon + text labels (never color-only), and full keyboard navigation.
   - Desktop (`>=1024px`) displays compact step rows or grouped matrix; tablet/mobile (`<768px`) stacks step cards cleanly with zero horizontal overflow.

**Gate 2 Status:** Passed with 2 explicit ambiguity flags (`AF-01`, `AF-02`) documented for stakeholder sign-off before implementation.
