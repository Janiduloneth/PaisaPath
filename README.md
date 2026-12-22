# PaisaPath

**Your Money. Your Dreams. Your Future.**

PaisaPath is a full-stack personal finance SaaS application built with React, Vite, Express 5, and MongoDB/Mongoose, standardized on **`Asia/Colombo` (`UTC+05:30`)** calendar boundaries.

---

## Core Capabilities (Phases 1 – 8)

- **Authentication & Session Security:** Dual-transport HS256 authentication supporting `HttpOnly` + `SameSite` + production `Secure` session cookies (zero raw JWT in `localStorage`) alongside backward-compatible `Authorization: Bearer <token>`, stateless HMAC-SHA256 `X-CSRF-Token` + `Origin`/`Referer` verification, atomic `tokenVersion` session revocation, `/api/auth/session` & `/api/auth/refresh` rotation, strict per-user data isolation, `CLIENT_URL` CORS allowlist, IPv6-normalized rate limiting, hardened HTTP security headers, and sanitized JSON error handling.
- **Transactions & Reporting:** Full CRUD with optional pagination (`?page=&limit=`), monthly/yearly/custom financial reports, CSV export (formula-injection protected), and print-ready PDF views.
- **Smart Budgets & Alerts:** Monthly and weekly budgets (overall and category-based) with duplicate prevention, live `Asia/Colombo` spending progress, and supportive budget alerts at 50%, 75%, 90%, 100%, and over-100%.
- **Recurring Transactions:** Daily, weekly, monthly (month-end anchor-preserving), and yearly (leap-day aware) schedules with idempotent transaction generation and pause/resume/cancel controls.
- **Bills & Subscriptions:** Due-date tracking, overdue/due-soon reminders, one-click payment recording, optional recurring linkage, and monthly/yearly subscription cost summaries.
- **Savings Intelligence:** Goal milestone notifications (25% / 50% / 75% / 100%), flexible user-confirmed Savings Plans (tracking-only — never moves real bank funds automatically), grounded savings recommendations, and goal completion forecasting with explicit assumptions.
- **Financial Intelligence:** Advanced spending behavior & month-over-month category trends, transparent 100-point educational Financial Health Score, 6-month Cash Flow Forecast (Baseline / Best-Case / Conservative), Net Worth Tracking (Verified vs. Estimate + snapshots), and Debt Amortization & Payoff Planning.
- **PaisaPath AI:** Conversational natural-language financial assistant grounded strictly in authenticated user records, explainable dismissible recommendations, statistical spending pattern analysis, and strict AI safety guards.
- **PaisaPath Companion:** Unified Notification Center (Budget Alerts + Goal Milestones + Bill/Goal Reminders) with persisted notification preferences, customizable Overview dashboard sections, Quick Actions, and responsive mobile navigation drawer.
- **Advanced Finance:** Multi-account management with double-count-proof transfers, multi-currency decimal handling (`LKR`, `USD`, `EUR`, `GBP`, `INR`, `AUD`, `SGD`, zero-decimal `JPY`) with explicit exchange-rate transparency, long-term prioritized goal planning, and manual investment portfolio tracking (never fabricates market prices or executes trades).

---

## Architecture Overview

```text
PaisaPath/
├── client/                  # React 19 + Vite 8 SPA
│   ├── src/                 # Feature pages, NotificationCenter, api client, Asia/Colombo dateUtils
│   ├── tests/               # Node built-in frontend unit tests
│   └── .env.example         # Documents VITE_API_URL
├── server/                  # Express 5 + Mongoose 9 REST API (ESM)
│   ├── config/              # MongoDB connection
│   ├── controllers/         # Domain controllers (auth, transactions, budgets, alerts, recurring, bills, savings, intelligence, ai, preferences, accounts, investments)
│   ├── middleware/          # JWT auth, rate limiter, centralized error handler
│   ├── models/              # Mongoose schemas & compound indexes
│   ├── routes/              # JWT-protected Express routers
│   ├── services/            # Alert sync, milestone sync, reminder sync, recurring engine, grounded AI engine
│   ├── utils/               # Validation, Asia/Colombo date math, multi-currency helpers
│   ├── tests/               # Node built-in backend automated test suite
│   └── .env.example         # Documents server environment variables
└── .github/workflows/ci.yml # GitHub Actions CI verification pipeline
```

---

## Installation & Local Setup

### Prerequisites
- Node.js 20+ (Node 22 recommended)
- MongoDB Atlas cluster or local MongoDB instance

### 1. Install Dependencies
```bash
npm --prefix server install
npm --prefix client install
```

### 2. Configure Environment Variables
Copy the safe templates (never commit real `.env` files):

```bash
cp server/.env.example server/.env
cp client/.env.example client/.env
```

Required `server/.env` variables:
- `PORT` (default `5001`)
- `NODE_ENV` (`development` or `production`)
- `MONGO_URI` (MongoDB Atlas or local connection URI)
- `JWT_SECRET` (strong random 32+ character string)
- `CLIENT_URL` (allowed frontend origin(s), comma-separated)
- Optional: `TRUST_PROXY=1` behind a reverse proxy, `AI_API_KEY` for optional external LLM enhancement

Required `client/.env` variable:
- `VITE_API_URL` (e.g., `http://localhost:5001` locally or `https://api.yourdomain.com` in production)

### 3. Run Locally
```bash
# Terminal 1 — Backend
npm --prefix server run dev

# Terminal 2 — Frontend
npm --prefix client run dev
```

---

## API Reference (Summary)

All `/api/*` routes (except `/api/health`, `/api/health/ready`, `/api/auth/register`, `/api/auth/login`, and `/api/auth/logout`) require authentication via either the `HttpOnly` `paisapath_token` session cookie (with `X-CSRF-Token` on state-changing requests) or `Authorization: Bearer <token>`.

| Domain | Endpoints |
| --- | --- |
| Health | `GET /api/health`, `GET /api/health/ready` |
| Auth & Sessions | `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/session`, `POST /api/auth/refresh`, `POST /api/auth/change-password`, `POST /api/auth/logout-all` |
| Transactions | `GET/POST /api/transactions` (optional `?page=&limit=`), `GET/PUT/DELETE /api/transactions/:id` |
| Budgets | `GET/POST /api/budgets`, `GET/PUT/DELETE /api/budgets/:id` |
| Notifications | `GET /api/notifications`, `POST /api/notifications/refresh`, `PATCH /api/notifications/read-all`, `PATCH /api/notifications/dismiss-all`, `PATCH /api/notifications/:id/read`, `PATCH /api/notifications/:id/dismiss` |
| Recurring | `GET/POST /api/recurring-transactions`, `POST /api/recurring-transactions/process`, `GET/PUT/DELETE /api/recurring-transactions/:id`, `PATCH /api/recurring-transactions/:id/(pause\|resume\|cancel)` |
| Bills & Subs | `GET/POST /api/bills`, `GET/PUT/DELETE /api/bills/:id`, `PATCH /api/bills/:id/(pay\|unpaid)` |
| Savings Goals & Plans | `GET/POST /api/savings-goals`, `GET/PUT/DELETE /api/savings-goals/:id`, `POST /api/savings-goals/:id/add-money`, `GET/POST /api/savings-plans`, `PUT/DELETE /api/savings-plans/:id`, `PATCH /api/savings-plans/:id/(pause\|resume)`, `POST /api/savings-plans/:id/record-contribution`, `GET /api/savings-intelligence` |
| Wealth, Debt & Intelligence | `GET /api/net-worth`, `POST/PUT/DELETE /api/net-worth/items`, `GET/POST/PUT/DELETE /api/debts`, `PATCH /api/debts/:id/payment`, `GET /api/financial-intelligence` |
| PaisaPath AI | `POST /api/ai/query`, `GET /api/ai/insights`, `POST /api/ai/recommendations/:recId/dismiss` |
| Companion Preferences | `GET/PUT /api/preferences` |
| Accounts & Portfolio | `GET/POST/PUT/DELETE /api/accounts`, `POST /api/accounts/transfer`, `GET/POST/PUT/DELETE /api/investments` |

---

## Testing & Verification

```bash
# Backend automated unit & security tests (Node built-in test runner)
npm --prefix server test

# Isolated MongoDB replica-set ACID & standalone compatibility integration tests
npm --prefix server run test:integration

# Backend JS syntax check
find server -name '*.js' -not -path '*/node_modules/*' -exec node --check {} +

# Frontend unit & React component tests (Node test runner + Vitest + Testing Library)
npm --prefix client test

# Frontend lint & production build
npm --prefix client run lint
npm --prefix client run build
```

---

## Production Deployment, Security & Backup Guides

- **[DEPLOYMENT.md](./DEPLOYMENT.md)** — Hosting architecture comparison (static-IP aware), complete redacted environment variable reference, CORS/HTTPS/proxy/readiness checklist, and post-deploy verification steps.
- **[SECURITY.md](./SECURITY.md)** — Implemented security controls, JWT `tokenVersion` session revocation, incident review & step-by-step `MONGO_URI` / `JWT_SECRET` credential rotation runbook, and password-reset infrastructure scope.
- **[BACKUP_AND_RECOVERY.md](./BACKUP_AND_RECOVERY.md)** — MongoDB Atlas `M10+` Cloud Backups/PITR, interim `M0`/`Flex` encrypted `mongodump` procedure, quarterly staging restore drill, and zero-downtime migration rules.

Quick summary:
1. **Backend Hosting (VPS with Static IP / Render Pro / Railway Pro / Cloud Run + Cloud NAT):**
   - Set `NODE_ENV=production`, `TRUST_PROXY=1` (or proxy hop count), `MONGO_URI`, `JWT_SECRET` (32+ chars), and `CLIENT_URL=https://your-frontend-domain`.
   - Configure readiness probe on `GET /api/health/ready` (`200` when connected, `503` when disconnected) over HTTPS.
2. **Frontend Hosting (Vercel / Cloudflare Pages / Netlify):**
   - Build command: `npm --prefix client ci && npm --prefix client run build`, output directory: `client/dist`.
   - Set `VITE_API_URL=https://your-backend-domain` (no trailing slash).
3. **MongoDB Atlas & Backups:**
   - Restrict Network Access strictly to your backend static outbound IP(s) or VPC Peering / Private Endpoint (never `0.0.0.0/0` in production).
   - Enable automated MongoDB Atlas Cloud Backups / Point-in-Time Recovery (Dedicated M10+) or scheduled encrypted `mongodump` backups, and periodically verify restore drills into staging.
