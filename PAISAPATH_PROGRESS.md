# PaisaPath — Autonomous Development Progress

**Repository:** `https://github.com/Janiduloneth/PaisaPath`  
**Branch:** `main`  
**Timezone Standard:** `Asia/Colombo` (`UTC+05:30`)

---

## Completed Phases & Features

### Phase 1 — Foundation, Security, Validation & Automated Testing
- **Completed:**
  - Authentication (JWT HS256), registration/login validation, email normalization, password policy.
  - Transactions CRUD & Savings Goals CRUD with per-user ownership isolation.
  - Spending Insights & Financial Reports (monthly/yearly/custom, CSV/PDF export).
  - `Asia/Colombo` date utilities (`client/src/utils/dateUtils.js`).
  - `CLIENT_URL` CORS allowlist, zero-dependency auth rate limiting, security headers, centralized JSON error handling.
  - Permanent Node built-in backend automated test suite (`npm --prefix server test`).
- **Key Commits:** `c547131`, `b9d3127`, `565e229`, `11b1625`, `311be32`, `4e66e1d` (pushed to `origin/main`).

### Phase 2 — Smart Money Management (Completed)
- **Completed:**
  1. **Smart Budget Management** (`822f501`, pushed to `origin/main`)
     - Monthly & weekly budgets (overall and category-based), duplicate prevention, real expense spending calculations, `Asia/Colombo` period boundaries, MongoDB persistence, per-user isolation, frontend Budgets page, 8 automated backend tests.
  2. **Smart Budget Alerts & Notification Center** (`69f7018`, pushed to `origin/main`)
     - 50%, 75%, 90%, 100%, and over-100% (`exceeded`) alert generation with supportive language, MongoDB persistence, duplicate prevention (including dismissed alerts), transaction edit/delete & budget deletion reconciliation, responsive Notification Center with unread/read/dismiss states, 6 automated backend tests.
  3. **Recurring Transactions** (`82cd147`, pushed to `origin/main`)
     - Daily, weekly, monthly (month-end clamping + anchor preservation), and yearly (leap-day aware) schedules for recurring income and expenses in `Asia/Colombo`.
     - Start date, optional end date, automatic idempotent transaction generation (partial unique index on `Transaction(user, recurringRule, occurrenceKey)`), pause/resume/cancel/edit/delete lifecycle, automatic budget alert sync, frontend `Recurring` page, 5 automated backend tests.
  4. **Bills & Subscription Management** (`76cf4d3`, pushed to `origin/main`)
     - Bills & subscriptions tracking (`one_time`, `weekly`, `monthly`, `quarterly`, `yearly`), due dates & upcoming reminders (`Asia/Colombo`), paid/unpaid/overdue status computation, one-click Mark Paid (records expense transaction, syncs budget alerts, advances recurring due dates), optional Recurring Transaction linkage, monthly/yearly subscription cost summaries, frontend `Bills & Subs` page, 5 automated backend tests.

### Phase 3 — Savings Intelligence (Completed)
- **Completed:** (`198120b`, pushed to `origin/main`)
  1. **Goal Milestones** — Persisted 25%, 50%, 75%, and 100% positive milestone notifications in MongoDB (`Notification` model extended with `type: 'goal_milestone'`), encouraging non-shaming copy, dismissible from both Notification Center and Savings Goals page.
  2. **Automated Savings Plans** — Flexible user-defined savings schedules (`SavingsPlan` model + `/api/savings-plans`) with pause/resume/edit/delete and explicit user-confirmed contribution recording (never moves bank funds automatically).
  3. **Smart Savings Recommendations & Savings Forecasting** — Server-side `/api/savings-intelligence` analyzing recent `Asia/Colombo` data for grounded recommendations and baseline/optimistic/conservative completion forecasts with transparent assumptions.

### Phase 4 — Financial Intelligence (Completed)
- **Completed:** (`76ce23f`, pushed to `origin/main`)
  1. **Advanced Spending Analysis** — 6-month `Asia/Colombo` series, month-over-month category trends, weekday vs. weekend spending behavior, and average expense size.
  2. **Financial Health Score** — Transparent 0–100 educational score across 4 equal 25-point pillars (Savings Rate, Expense-to-Income Ratio, Budget Adherence, Bills & Debt Readiness) with clear per-component explanations and insufficient-data honesty.
  3. **Cash Flow Forecasting** — 6-month projected balance combining active recurring schedules, bills/subscriptions, and recent averages across Baseline, Best-Case, and Conservative scenarios.
  4. **Net Worth Tracking** — `NetWorthItem` & `NetWorthSnapshot` models (`/api/net-worth`), manual valuation updates, historical snapshots, and explicit Verified vs. Estimate distinction.
  5. **Debt Management** — `DebtAccount` model (`/api/debts`), APR monthly-compounding payoff amortization engine, underpayment warnings, Avalanche/Snowball priority ordering, user-confirmed debt payment recording, frontend `Wealth & Debt` page, and 4 automated backend tests.

### Phase 5 — PaisaPath AI (Completed)
- **Completed:** (`2e9fa7c`, pushed to `origin/main`)
  1. **AI Financial Assistant & Natural Language Financial Queries** (`/api/ai/query`) — Conversational interface grounded strictly in authenticated user MongoDB records.
  2. **Personalized Recommendations & Spending Pattern Analysis** (`/api/ai/insights`, `/api/ai/recommendations/:recId/dismiss`) — Explainable recommendations (`whyThisAppears`) with persisted per-user dismissal, plus statistical category-spike & unusual-expense detection with honest data-sufficiency checks.
  3. **AI Safety** — Per-user isolation verified, refuses unauthorized automatic transfers, never invents numbers, documents optional server-side `AI_API_KEY` in `server/.env.example`.

### Phase 6 — PaisaPath Companion (Completed)
- **Completed:** (`05ed65b`, pushed to `origin/main`)
  1. **Unified Smart Notification Center & Preferences** (`/api/preferences`, `NotificationCenter.jsx`) — Unifies Budget Alerts, Goal Milestones, and Financial Reminders with persisted user preferences.
  2. **Financial Reminders** (`financialReminderService.js`) — Deduplicated reminders for upcoming/overdue bills, subscriptions, and approaching goal target dates.
  3. **Personalized Dashboard & Mobile UX** — User-configurable Overview sections, Quick Actions bar, Upcoming Reminders summary, and touch-friendly slide-out mobile navigation drawer.

### Phase 7 — Advanced Finance (Completed)
- **Completed:** (`0d4426d`, pushed to `origin/main`)
  1. **Multiple Accounts & Double-Count-Proof Transfers** (`Account`, `AccountTransfer`, `/api/accounts`) — Multi-account tracking with per-currency balances and transfers excluded from income/expense totals.
  2. **Multiple Currencies** (`currencyUtils.js`) — LKR, USD, EUR, GBP, INR, AUD, SGD, and zero-decimal JPY with explicit exchange-rate transparency (`isConvertedEstimate`).
  3. **Financial Goal Planning** — `SavingsGoal` priority (`low | medium | high`) and horizon (`short_term | medium_term | long_term`) planning metadata + Goal Planner view.
  4. **Manual Investment Portfolio Tracking** (`InvestmentHolding`, `/api/investments`) — Manual holdings valuation & unrealized gain/loss without inventing live market prices or executing brokerage orders.

### Phase 8 — Professional Product Launch (Completed)
- **Completed:** (`76fec1e`, pushed to `origin/main`)
  1. **Advanced Security** — Hardened HTTP headers (`Permissions-Policy`, `Cross-Origin-Resource-Policy`, `Content-Security-Policy`, production `Strict-Transport-Security`), per-IP rate limiting on `/api/ai/query`, JWT auth & per-user ownership isolation across all routes.
  2. **Performance & Pagination** — Compound MongoDB query indexes on `Transaction` and `SavingsGoal`, backward-compatible optional pagination (`?page=&limit=`) on `GET /api/transactions`.
  3. **Accessibility** — Skip-to-main-content link, `#main-content` landmark, visible `:focus-visible` keyboard focus rings, touch-friendly mobile navigation.
  4. **Deployment Readiness & CI** — Structured `GET /api/health` readiness endpoint, GitHub Actions CI workflow (`.github/workflows/ci.yml`), frontend unit test suite (`npm --prefix client test`), backend launch readiness tests, and complete production `README.md` (architecture, API reference, setup, backup/recovery, deployment).

---

## Pre-Production Engineering Mission (Stages 1 – 10 Completed Locally)

### Local Live Verification (User-Confirmed Earlier)
- MongoDB Atlas live connection: **VERIFIED**
- `GET /api/health/ready`: **VERIFIED** (`ready=true`, `database=connected`)
- Frontend Vite dev server, Login, and Dashboard load: **VERIFIED**
- Expense transaction creation & persistence across browser refresh: **VERIFIED**

### Completed Pre-Production Stages & Commits (All Pushed to `origin/main`)
1. **Stage 1 — Complete Project Audit:** Exhaustive backend, database, security, financial calculation, AI, performance, frontend UX, and WCAG 2.1 AA accessibility audit completed across all `server/` and `client/` modules.
2. **Stage 2 — Security Hardening & Rotation Guide (`64fab19`):**
   - Server-side JWT session revocation (`User.tokenVersion`), `POST /api/auth/change-password`, `POST /api/auth/logout-all`.
   - Constant-time dummy `bcrypt.compare` login timing mitigation; stronger registration password policy (8–72 bytes, letter + number).
   - Transient DB fault isolation in `authMiddleware.js` (`503` vs `401`), generic `403` error handling fix, `Cache-Control: no-store` on `/api/*`, global `/api/*` rate limiter + per-user AI & password-change rate limiters, bounded AI dismissal array (`max 200`), and `isPlainObject` checks on payment bodies.
   - Created `SECURITY.md` with exact zero-secret rotation runbook for previously exposed `MONGO_URI` and `JWT_SECRET`.
3. **Stage 3 — Database Reliability & Backup Procedures (`0d0cfb2`):**
   - Fixed 3 critical MongoDB `partialFilterExpression` unique index bugs (`$ne: null` → `$type: 'objectId'`) in `Transaction.js` and `Notification.js` so DB-level deduplication succeeds on live MongoDB Atlas.
   - Added missing currency enums, min bounds, trims, and query indexes (`{ user, account }`, `{ user, goal }`, `{ user, fromAccount }`, `{ user, toAccount }`).
   - Added atomic one-time bill payment guard, transfer compensating rollback & zero-decimal guard, delete cascades (bills → linked recurring rules, goals → linked savings plans, recurring rules → bill unlink), missing `PUT` fields (`dueDayOfMonth`, `symbol`/`assetClass`/`currency`, `lastValuedDate`), and MongoDB startup retry backoff + `reconnected` listener.
   - Created `BACKUP_AND_RECOVERY.md` covering Atlas M10+ PITR, M0/Flex encrypted `mongodump`, staging restore drills, and migration safety.
4. **Stages 4, 5 & 6 — Financial Accuracy, Functional QA & PaisaPath AI Honesty (`a5ea377`):**
   - Fixed IEEE-754 decimal rounding (`1.005`, `-1.005`, `0.1 + 0.2`) and bounded exchange rates in `currencyUtils.js`; added `JPY` to `preferenceController.js`.
   - Fixed strict calendar date validation (`2026-02-31` rejected) in `budgetDateUtils.js` and calendar-month debt payoff date stepping in `debtController.js`.
   - Fixed cash-flow forecast double-counting of linked recurring bills and zero-income active debt DTI scoring bug in `financialIntelligenceController.js`.
   - Updated `aiAssistantController.js` to honestly report `providerMode: 'deterministic_local_engine'` and `externalLlmActive: false` (zero outbound LLM calls). Fixed unreachable `n = 3` anomaly check, case-insensitive category grouping, and word-boundary category matching in `aiAssistantService.js`.
   - Added `server/tests/financialAccuracy.test.js` covering financial precision, timezone/leap-year/month-end math, cash-flow non-double-counting, debt amortization, and AI accuracy.
5. **Stages 7 & 8 — Performance, Scalability, Premium UI/UX & Accessibility (`4c1d46a`):**
   - Backend: DB-level `.skip()`/`.limit()` + `countDocuments()` pagination on `GET /api/transactions`, skipped unnecessary budget-alert sync on `income`/`saving` creates/deletes, parallelized notification syncs (`Promise.all`), and scoped reminder queries to reminder types only.
   - Frontend performance: Code-split 9 feature views via `React.lazy()` + `<Suspense>` (shrinking initial entry JS bundle from **382.93 kB → 277.16 kB**, ~28% smaller), moved Google Fonts from render-blocking CSS `@import` to `<link rel="preconnect">` in `index.html`, memoized financial aggregations, and fixed React `<StrictMode>` impure state updater for `unreadNotificationCount`.
   - UX, Accuracy & WCAG 2.1 AA: Fixed broken Overview Edit button, wired Savings Goal `priority`/`horizon` inputs, filtered budget-only notifications on Budgets page, fixed bill/goal reminder copy in Notification Center, added Sign Out All Devices in profile menu, hardened CSV formula injection & print PDF metadata in `Reports.jsx`, surfaced `unpricedHoldingsCount` and estimated liabilities, replaced mobile dual-rail bug with full-width off-canvas drawer + Escape close, made desktop sidebar sticky, and upgraded button/text contrast to WCAG 2.1 AA across PaisaPath's dark-green & mint design system.
6. **Final Development, Backup Drill & Premium FinTech UI/UX Mission (`585a036`, `47c303f`, final docs commit):**
   - **Phase 1 — Remaining Engineering, Tests & Isolated Backup Drill (`585a036`):**
     - Executed an isolated ephemeral local MongoDB (`mongod` on `127.0.0.1:27199`, zero impact on MongoDB Atlas) verification: **15 / 15 Mongoose models synced cleanly (55 total indexes verified, zero `CannotCreateIndex` errors)** + real `mongodump --gzip --archive` → `mongorestore --nsFrom --nsTo` round-trip **PASSED** with 100% document and decimal fidelity.
     - Added `server/tests/reliabilityAndCrud.test.js` (partial-index `$ne` guard, JPY zero-decimal transfer rejection + compensating rollback, extended `PUT` fields on Debt/Investment/NetWorth/Preferences, delete cascades) and `client/src/utils/formatUtils.js` + `client/tests/formatAndExport.test.js` (cent-safe rounding, negative/zero-decimal formatting, CSV formula-injection tests).
   - **Phase 2 — Premium International FinTech UI/UX Redesign (`47c303f`):**
     - Created `client/src/styles/fintechTheme.css` (dark obsidian-emerald canvas, translucent hairline borders, luminous mint hero balance card, elevated KPI cards, unified button hierarchy, `tabular-nums`, WCAG 2.1 AA contrast, reduced-motion support, responsive breakpoints).
     - Created `client/src/components/FinTechVisuals.jsx` with pure SVG visualizations (`HealthScoreGauge`, `CashFlowTrendChart`, `SpendingDonutChart`, `NetWorthHistoryChart`) + accessible `ConfirmDialog` (`role="alertdialog"`, Escape close) and floating `ToastBanner`.
     - Created `client/src/Settings.jsx` (**Profile & Settings** page) wired to real APIs: Change Password (`POST /api/auth/change-password`), Sign Out All Devices (`POST /api/auth/logout-all`), Preferred Display Currency (including `JPY`), Notification toggles & Default Reminder Lead Days (`0–30`), and Overview Dashboard Layout customization.
     - Added missing **Edit Account**, **Edit Debt Account**, and full **Edit Investment Holding** flows; integrated SVG charts into Dashboard Overview, Spending Insights, and Financial Intelligence; replaced native `window.confirm`/`window.alert` on Transaction & Goal deletion with `ConfirmDialog` + `ToastBanner`; converted secondary tabs (`Wealth & Debt`, `PaisaPath AI`, `Accounts & Portfolio`) to lazy on-tab-visit data loading.
   - **Phase 3 — Final Verification & Visual Browser QA (`0aae6cd` + UI polish commit):**
     - Executed an 18-step live HTTP full-stack integration suite against an isolated ephemeral local `mongod` + Express 5 + Vite 8 stack (zero touch to Atlas or real user data): **18 / 18 PASSED** (readiness, auth/weak-pw/login, transactions + real DB pagination, budget + live MongoDB partial-index alert persistence, goals/accounts/transfers/debts/investments/preferences/FI/AI, password change + session revocation + logout-all, CORS 403 rejection).
     - Executed a complete **Visual Browser QA** in an isolated ephemeral headless Chrome instance (`Chrome/159.0.8154.110`, dedicated temporary profile, zero access to personal Chrome data) against the isolated local stack (`mongod` + Express `5059` + Vite `5179`) across **Desktop (`1440×900`)**, **Tablet (`768×1024`)**, and **Mobile (`375×812`)**:
       - Inspected all 12 authenticated pages + Auth screen + `ConfirmDialog` modal + Notification Center + Mobile Off-Canvas Drawer (18 rendered PNG screenshots).
       - Confirmed **0 console errors**, **0 uncaught page exceptions**, **0 failed network requests**, and **0px horizontal overflow** across Desktop, Tablet, and Mobile viewports.
       - Identified & fixed 5 visual polish defects: (1) compacted desktop `.sidebar` vertical spacing (`profileBottom: 882px <= 900px`) + dark-mint custom scrollbar styling, (2) kept `.profile .avatar` strictly circular with single-line ellipsis truncation for long email addresses, (3) removed duplicate legacy CSS `Monthly Financial Trends` chart from `SpendingInsights.jsx` (retaining SVG `CashFlowTrendChart` + `SpendingDonutChart`), (4) fixed stretched `Financial Calendar: Asia/Colombo` badge width in `Settings`, and (5) unified `Bills & Subs` icon (`▣`) with the monochrome geometric icon set across sidebar and quick actions.

7. **Final Complete Pre-Deployment Application Audit & Hardening Mission:**
   - **Financial Calculation Reconciliation (`-Rs. 600` vs `-Rs. 100`):** Traced via read-only MongoDB Atlas inspection (zero writes, zero secret/PII exposure): the user has two recorded expenses (`Rs. 500` in Nov 2026 + `Rs. 100` in Dec 2026, zero UTC/`Asia/Colombo` boundary diffs). Confirmed `-Rs. 100` is the **December Period Net Balance** while `-Rs. 600` is the **All-Time Available Balance**.
   - **Calculation & Clarity Fixes:**
     - Fixed `formatRs` negative formatting in `server/services/aiAssistantService.js` (`-Rs. 600` instead of `Rs. -600`) and updated `spending_and_balance_summary` to report both **Period Net Balance** and **All-Time Available Balance** with explicit prior-period reconciliation.
     - Clarified the Dashboard Overview hero balance card (`All-time net across recorded transactions · As of <Month>`) in `client/src/App.jsx`.
     - Unified case-insensitive category aggregation + cent-safe `roundMoney` across `App.jsx`, `SpendingInsights.jsx`, and `Reports.jsx` (matching Budgets & PaisaPath AI).
     - Fixed `CashFlowTrendChart` bar baseline positioning for small values and zero-value month rendering in `client/src/components/FinTechVisuals.jsx`.
   - **Screenshot-Identified UI & Accessibility Fixes:**
     - **Settings (`client/src/styles/fintechTheme.css`):** Added responsive `.customize-grid` and `.customize-checkbox-label` card styles so Dashboard Layout checkboxes and labels never overlap (verified `minGapPx: 12`, 0 overlap on Desktop `1440×900` and Mobile `375×812`).
     - **Reports (`client/src/Reports.jsx`, `fintechTheme.css`):** Fixed Transaction History table column alignment & visibility (right-aligned signed `Amount` column, zero clipping on Desktop `1440×900`, plus automatic stacked mobile transaction cards on `<= 640px` with 0px horizontal overflow).
     - **Accounts & Portfolio (`client/src/AdvancedFinance.jsx`, `server/controllers/accountController.js`):** Added backend `409 Conflict` deletion safeguard protecting accounts with transfer history + `Transaction.account` unlinking on safe deletion; linked form `<label htmlFor>` attributes; fixed negative currency formatting and `JPY` transfer step.
     - **Zero Native Browser Dialogs:** Replaced all remaining `window.confirm` and `alert()` popups across `AdvancedFinance.jsx`, `FinancialIntelligence.jsx`, `Budgets.jsx`, `RecurringTransactions.jsx`, `BillsSubscriptions.jsx`, and `SavingsIntelligence.jsx` with accessible `ConfirmDialog` (`role="alertdialog"`) modals and inline `role="alert"` banners.

8. **Master Development Mission — Step 1: Complete Project Inspection & Financial Reliability Audit:**
   - **Scope:** Full codebase/schema/test inspection + 14-domain financial accuracy audit + low-risk financial bug fixes + regression tests (zero deployment, zero Atlas writes, zero database-wide schema migrations).
   - **6 Verified Low-Risk Financial Bugs Fixed:**
     1. **Large-Value Half-Up Rounding Drift:** Fixed `roundDecimal` (`server/utils/currencyUtils.js`) and `roundMoney` (`client/src/utils/formatUtils.js`) to scale IEEE-754 epsilon proportionally (`Number.EPSILON * Math.max(1, scaled)`), restoring exact half-up symmetry for both small decimals (`1.005`, `35.855`, `-1.015`, `-0.001 → 0`) and large values (`1_000_000_000.005 → 1_000_000_000.01`).
     2. **Unified Canonical Monetary & Percentage Rounding (0 Naive Copies Remaining):** Replaced all 14 duplicate `Math.round(... * 100) / 100` / naive rounding helpers across `netWorthController.js`, `financialIntelligenceController.js`, `savingsIntelligenceController.js`, `budgetController.js`, `debtController.js`, `investmentController.js`, `billController.js`, `recurringTransactionController.js`, `savingsPlanController.js`, `budgetAlertService.js`, `goalMilestoneService.js`, `aiAssistantService.js`, `financialReminderService.js`, `recurringDateUtils.js`, and `validation.js` with canonical `roundCurrency` / `roundDecimal` / `roundPercentage` from `currencyUtils.js`.
     3. **Net Worth `verifiedLiabilities` Accounting Gap (`netWorthController.js`):** Included `activeDebtsTotal` in `verifiedLiabilities` so `verifiedLiabilities + estimatedLiabilities === totalLiabilities` always holds while preserving separate `manualLiabilities` and `debtAccountsLiabilities` breakdowns.
     4. **Case-Sensitive Category Splitting (`financialIntelligenceController.js`, `savingsIntelligenceController.js`):** Unified `"Food"` / `"food"` / `"FOOD"` case-insensitively in `categoryTrends` and `top-category-trim` savings recommendations so all analytics views reconcile with Overview, Budgets, Reports, and PaisaPath AI.
     5. **Negative Currency Formatting (`savingsIntelligenceController.js`):** Fixed `formatRs(-500)` to render `-Rs. 500` instead of `Rs. -500`.
     6. **Client Rounding Consistency (`client/src/App.jsx`, `client/src/Budgets.jsx`):** Unified `App.jsx` `round2` & `handleAddMoney` calculations and `Budgets.jsx` `periodExpenses` summation on `roundMoney`.
   - **Technical Decision — IEEE-754 `Number` vs. MongoDB `Decimal128`:**
     - Retained `Number` + unified scaled-epsilon `roundDecimal` across all 15 models for v1 launch (exact integer representation up to `2^53 - 1`, i.e., cent-exact to `±90 trillion`, well above PaisaPath's `1 trillion` validation cap).
     - Deferred any database-wide `Decimal128` (or integer minor-unit) ledger migration to a dedicated explicitly approved v2 ledger phase with dual-read Mongoose getters/setters, `$toDecimal` Atlas migration script, staging backup/restore verification, and `toJSON` numeric compatibility serialization.
   - **Regression Tests Added:** 3 new backend test cases in `server/tests/financialAccuracy.test.js` (`84 / 84` backend tests passing) + expanded large-number/negative-symmetry assertions in `client/tests/formatAndExport.test.js` (`4 / 4` client tests passing).

9. **Master Development Mission — Phase 2: Transactional Reliability & Automated Frontend Testing:**
   - **Phase 2A — MongoDB Multi-Document ACID Transactions & Standalone Compatibility:**
     - Verified live Atlas topology read-only (zero writes, zero secret exposure): 3-node `ReplicaSetWithPrimary` (`supportsTransactions: true`).
     - Added `server/utils/mongoTransaction.js` (`getMongoTopologyInfo`, `runInMongoTransaction`, `parseIdempotencyKey`, `HttpAbortError`, `TransactionNotSupportedError`, `maxCommitTimeMS: 10000`).
     - Upgraded `accountController.js` (`POST /api/accounts/transfer`) and `billController.js` (`PATCH /api/bills/:id/pay`, `POST /api/bills` with `linkRecurring: true`, `PATCH /api/bills/:id/unpaid`) to execute inside real `session.withTransaction()` ACID transactions with partial unique idempotency indexes on `AccountTransfer(user, idempotencyKey)` and `Transaction(user, billSubscription, billPaymentKey)`, optimistic concurrency guards (`balance`, `dueDate`/`paidCount`/`status`), sequential session operations (caught & fixed a real MongoDB 8.2 concurrent-`Promise.all`-on-shared-`ClientSession` bug during replica-set testing), and explicit standalone fallback refusal (`503`) in production.
     - Updated `server/app.js` (CORS `Idempotency-Key` allowed header + non-sensitive `transactionsSupported` boolean on `/api/health` and `/api/health/ready`) and wired client-side `idempotencyKey` (`AdvancedFinance.jsx`) + `expectedDueDate` (`BillsSubscriptions.jsx`, `client/src/api/api.js`) + `role="alert"` error semantics (`App.jsx`, `Budgets.jsx`, `AdvancedFinance.jsx`).
   - **Phase 2B — Automated React Component Testing Suite (Vitest 5.1.2 + React Testing Library 16.3.3 + jsdom):**
     - Configured Vitest in `client/vite.config.js` and wired `npm --prefix client test` to run both `test:unit` (`4` utility tests) and `test:components` (`14` React component tests).
     - Added 6 focused, semantic component test suites in `client/tests/components/`: `TransactionsForm.test.jsx`, `Budgets.test.jsx`, `AccountsTransfers.test.jsx`, `Reports.test.jsx`, `Settings.test.jsx`, and `FinancialSummaryComponents.test.jsx` covering rendering, interactions, validation, invalid financial values, submissions, API errors, loading/empty states, `role="alert"` accessibility, and `ConfirmDialog` (`role="alertdialog"`) flows.
   - **Phase 2C & 2D — Isolated Replica-Set ACID Integration, Concurrency & Security Suite:**
     - Added `server/tests/transactionalReliability.test.js` (`5` offline policy, rollback, idempotency, security, and reconciliation tests) and `server/tests/integration/replicaSetTransactions.integration.test.js` (`npm --prefix server run test:integration`, `--test-timeout=90000`, `--logpath` pipe-deadlock fix, bounded timeouts, and idempotent cleanup).
     - Verified in `3.68s` against real ephemeral local MongoDB `8.2.7` (`rs0` replica set + standalone `mongod`): real ACID commits/rollbacks on transfers & bill payments, 5-way concurrent distinct transfers (0 lost updates), 5-way concurrent duplicate transfer & recurring bill races (`1` winner / `4 × 409`), 9-domain financial reconciliation, cross-user IDOR isolation, and standalone production `503` refusal vs. non-production compensating rollback.

10. **Phase 3 — Production-Grade Security, Database Scalability, Session Hardening & Final Audits (All Pushed to `origin/main`):**
    - **Stage 3A — Financial Concurrency, Auth Atomicity & Security Hardening (`30dc476`):**
      - ACID transactions + optimistic concurrency + idempotency across `recordDebtPayment`, `recordPlanContribution`, atomic `POST /api/savings-goals/:id/add-money`, `deleteAccount`, and recurring occurrence generation; atomic `$inc` `tokenVersion`, JWT `iss`/`aud` validation, IPv4-mapped IPv6 & IPv6 `/64` rate-limiter normalization, per-email login throttling, centralized `sanitizeLogMessage`, and bounded `AbortController` client timeouts.
    - **Stage 3B-1, 3B-2 & 3B-3 — Database Concurrency, Query Scalability & Index Optimization (`ee8a355`, `e3a8ad3`, `51c5cce`):**
      - Fixed `NetWorthSnapshot` concurrent upsert `E11000` race, added per-user single-flight `syncCoordinator` + optimistic stale-delete guards across notification services, hardened bounded MongoDB connection pool settings (`autoIndex: false` in production), applied `.lean()` + minimal projections + bounded date windows + `insertMany`/`bulkWrite` batching, and optimized the 15-collection MongoDB index catalog (`59 → 48` indexes: `15` `_id_` + `33` secondary, verified sort-free `IXSCAN` via `explain("executionStats")` and documented in `INDEX_MIGRATION_GUIDE.md`).
    - **Phase 3 Final Audit Remediation (`4aeb8d9`):**
      - Remediated all 6 High, 15 Medium, and 10 Low audit findings across 48 files (`min: 0.01` monetary guards, `Idempotency-Key` + `recordTransaction: false` validation, standalone rollback hardening, `changePassword` `tokenVersion` TOCTOU fix, CORS `exposedHeaders`, frontend sticky `Idempotency-Key` retries, `ConfirmDialog` focus trap, Mongoose `{ returnDocument: 'after' }` migration).
    - **Phase 3C — Frontend Performance & WCAG Accessibility (`87566bd`):**
      - Deferred `getBudgets()` and `getRecurringTransactions()` to lazy tab-visit loading (reducing initial Overview mount requests from `7 → 5` and eliminating duplicate login recurring-sync contention), added bounded `Intl.DateTimeFormat` caching in `client/src/utils/dateUtils.js`, memoized transaction sorting/filtering, added unique `useId()` SVG gradient/dialog IDs, enriched chart screen-reader summaries, added `role="progressbar"` + form `aria-label`/`htmlFor` semantics, and added profile-menu click-outside + `Escape` focus return.
    - **Phase 3D — Comprehensive Test Coverage & CI Reliability (`6840402`):**
      - Added backend `MAX_AMOUNT`, leap-day/month-end/`Asia/Colombo`, zero-decimal `JPY`, malformed JSON, `413` payload, and invalid `ObjectId` boundary tests; added component coverage across all 6 remaining frontend views (`NotificationCenter`, `RecurringTransactions`, `BillsSubscriptions`, `SavingsIntelligence`, `FinancialIntelligence`, `PaisaPathAI`); expanded isolated replica-set integration tests; added an automated `mongo-integration` job in `.github/workflows/ci.yml`; verified live `npm audit` (`0` vulnerabilities on server and client).
    - **Phase 3E — HttpOnly Cookie Sessions, HMAC CSRF & Session Lifecycle (`f323d69`):**
      - Implemented zero-dependency `HttpOnly` + `SameSite` + production `Secure` session cookies (`paisapath_token`) and stateless HMAC-SHA256 `(userId, tokenVersion, nonce)`-bound CSRF protection (`X-CSRF-Token` + `Origin`/`Referer` verification), `/api/auth/session`, `/api/auth/refresh` rotation, and `/api/auth/logout` cookie clearing, eliminating raw JWT storage in `localStorage` for browser cookie sessions while preserving 100% `Authorization: Bearer` backward compatibility.
    - **Phases 4 & 5 — Complete Security & 19-Module Financial Audit (`a5bc0b4`):**
      - Hardened currency aggregation maps (`balancesByCurrency`, `summaryByCurrency`) with null-prototype objects against prototype-key collisions, added `X-Permitted-Cross-Domain-Policies: none`, enforced consistent 2-decimal `roundCurrency` on `SavingsGoal`, `NetWorthItem`, and `DebtAccount` fields, fixed dismissed AI recommendation fallback to `steady-check-in`, and verified cross-module financial reconciliation.

### Latest Verified Pre-Deployment Quality Gate Results
- **Automated Quality & Security Suites (Executed & PASSED):**
   - **Backend Automated Unit & Security Tests (`npm --prefix server test`):** **141 / 141 PASSED** (`38` suites)
   - **Isolated MongoDB `8.2.7` Replica-Set & Standalone Integration Tests (`npm --prefix server run test:integration`):** **6 / 6 PASSED** (`2` suites, `0` Mongoose deprecation warnings)
   - **Backend JS Syntax Checks (`node --check`):** **96 / 96 PASSED**
   - **Frontend Unit Tests (`npm --prefix client run test:unit`):** **5 / 5 PASSED** (`2` suites)
   - **Frontend React Component Tests (`npm --prefix client run test:components`):** **31 / 31 PASSED** (`9` test files covering all 12 views)
   - **Frontend ESLint (`npm --prefix client run lint`):** **PASSED** (`0` errors, `0` warnings)
   - **Frontend Production Build (`npm --prefix client run build`):** **PASSED** (`10` lazy-split route chunks, entry `296.46 kB` / `88.57 kB` gzip)
   - **Backend production dependency audit (`npm --prefix server audit --omit=dev`):** **0 vulnerabilities**
   - **Frontend dependency audit (`npm --prefix client audit`):** **0 vulnerabilities**
- **Isolated Local Live Integration & Browser Checks (Executed & PASSED — Zero Atlas Impact):**
  - Ephemeral `mongod 8.2.7` Replica-Set (`rs0`) ACID Transaction, Concurrency, 9-Domain Reconciliation & Standalone Policy Suite (`npm --prefix server run test:integration`): **3 / 3 PASSED** (`3.68s`)
  - Ephemeral `mongod` 15-model `syncIndexes()` (55 indexes) + `mongodump`/`mongorestore` drill: **PASSED**
  - Ephemeral full-stack HTTP E2E integration (18 checks across Express + MongoDB + Vite): **18 / 18 PASSED**
  - Ephemeral headless Chrome Visual Browser QA (all 12 pages + Auth + Modal + Drawer + Reports Table/Cards + Settings Layout across `1440×900`, `768×1024`, `375×812`; **20 / 20 checks PASSED**, 0 console/page/network/overflow errors): **PASSED**
  - Ephemeral 11-Workflow Full-Stack Financial Verification (React UI + Express API + direct MongoDB verification across Auth/Sessions, Transactions CRUD, Accounts CRUD, Cross-Currency Transfers + 409 Safeguard, Recurring Idempotency, Bills & Subs Mark Paid, Budgets + 409 Duplicates + Alerts, Savings Goals + Milestones, Net Worth + Snapshots, Investments + Debt Payoff Amortization, and exact-cent Cross-View Reconciliation across DB/Overview/Spending Insights/Reports/AI): **14 / 14 PASSED**, 0 console/page/network errors. Fixed negative category delta formatting (`-Rs.`) in `FinancialIntelligence.jsx`, wired visible `loadError` + Retry banners on secondary tabs (`Wealth & Debt`, `Accounts & Portfolio`, `PaisaPath AI`), and tuned general `/api/*` IP rate-limiter headroom (`300 → 600 / 15m` while keeping auth/password/AI limits strictly tight).
- **Live Read-Only Atlas & Secret Verification (Executed & PASSED — Zero Writes, Zero Exposure):**
  - Rotated MongoDB Atlas user connectivity (`readyState: connected`, custom least-privilege role `paisapathReadWrite`): **PASSED**
  - Rotated 96-char `JWT_SECRET` HS256 sign/verify/wrong-secret rejection: **PASSED**
  - Read-only 15-collection live Atlas integrity audit: all 55 indexes verified live, `0` duplicates, `0` financial anomalies; flagged `2` legacy orphan records (`1` transaction + `1` savings goal whose `user` is absent from `users`, untouched per safety policy).
  - Isolated local DBRE backup, AES-256-CBC/PBKDF2 (`0600`) encryption + tamper detection, separate-DB restore (16 collections, 100% doc/index/financial/BSON `Decimal128` precision match), live DB outage (`503` not `401`) & auto-reconnection, graceful `SIGTERM` restart (`exit 0`), and simulated catastrophic DB-loss recovery drill: **7 / 7 PASSED**. Hardened `sanitizeMongoMessage` log redaction in `authMiddleware.js` and `server.js`, and corrected collection/index/encryption procedures in `BACKUP_AND_RECOVERY.md`.
- **Live External / Deployment Checks (NOT YET RUN / Awaiting User):**
  - Production hosting deployment & live HTTPS smoke tests: **NOT YET DEPLOYED** (explicitly paused per user instruction)

---

## Outstanding Pre-Launch Human Actions (Before Deployment)

1. **Confirm Old Atlas User Removal (`SECURITY.md`):** Ensure any legacy pre-rotation MongoDB Atlas database user has been deleted in Atlas → Database Access (local rotated credentials are verified working).
2. **Approve Hosting Platform & Billing Tier (`DEPLOYMENT.md`):** Confirm chosen Frontend host (Vercel / Cloudflare Pages) and static-outbound-IP Backend host (VPS with static IPv4, Render Pro + Dedicated IPs, Railway Pro, or Cloud Run + Cloud NAT) plus MongoDB Atlas backup tier (`M10+` Cloud Backups/PITR vs. interim encrypted `mongodump`).
3. **Deploy & Run Live HTTPS Verification:** Only after your approval, add platform-specific deployment config, allowlist production static egress IP(s) in Atlas (never `0.0.0.0/0`), and verify all live HTTPS URLs.
