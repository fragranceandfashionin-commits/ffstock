# Testing Guide

See [docs/08-testing-strategy.md](docs/08-testing-strategy.md) for the full test matrix, SQL red-team checks, and manual browser E2E protocol.

## Automated Commands

```bash
npm run typecheck   # tsc --noEmit -p tsconfig.app.json
npm run lint        # eslint .
npm run test        # vitest run (environment: 'node')
npm run build       # vite build -> dist/
npm run check       # runs all 4 gates sequentially
```

## Current Automated Coverage

- **Unit & Query Tests (Vitest — `environment: 'node'`):** 13 test files, 155 tests covering:
  - `src/lib/__tests__/auth.test.ts` (RBAC view/action permissions & `resolveEffectiveUserProfile` inactive downgrade)
  - `src/lib/__tests__/utils.test.ts` (`PGRST205` Follow Up error mapping, `'42501'` permission errors, CSV/phone utilities)
  - `src/lib/__tests__/follow-up.test.ts` (40-order step chunking, `.limit(100)` archive isolation, `pinnedOrderId` conditional query, payload sanitization, `PGRST116`/`'42501'` mapping)
  - `src/views/follow-up/__tests__/followUpUtils.test.ts` (15-step sorting, 4-phase + dynamic grouping, active-only KPIs, filters, WhatsApp formatting, formula-safe CSV rows)
  - `src/views/vendor-pending/__tests__/vendorPendingGrouping.test.ts` (6 tests, baseline types remediated in `FU-00`)
  - Plus existing suites (`dashboardCalculations`, `outwardCalculations`, `orderBomSku`, `fifo`, `cache`, `logger`, `search`, `vendor-portal`).

## Live Database & Browser Verification (Pending `FU-08`)

1. Execute the 8 SQL integration & red-team checks in [docs/08-testing-strategy.md](docs/08-testing-strategy.md) §2.2 inside Supabase SQL Editor after applying `20261130000000_add_order_follow_ups.sql`.
2. Execute the 6 manual browser E2E checks in [docs/08-testing-strategy.md](docs/08-testing-strategy.md) §2.3 using `vendor@ffstock.internal` and `auditor@ffstock.internal` (not dev mock presets, which execute as `anon`).
