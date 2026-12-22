# PaisaPath Production Deployment Guide

This guide documents PaisaPath's verified production architecture requirements, environment variables, security controls, MongoDB Atlas configuration, AI behavior, and post-deploy verification checklist.

> **Important:** Platform-specific manifests (such as `vercel.json`, `render.yaml`, or `Dockerfile`) should be added **only** after selecting and approving your target hosting platform. Never commit `.env` files, secrets, or `0.0.0.0/0` database access rules.

---

## 1. Architecture & Hosting Requirements

| Component | Directory | Stack | Runtime / Build Command | Output / Port |
| --- | --- | --- | --- | --- |
| Frontend SPA | `client/` | React 19 + Vite 8 (no `react-router-dom`) | Build: `npm --prefix client ci && npm --prefix client run build` | Static files in `client/dist/` |
| Backend API | `server/` | Node.js 22+ (ESM), Express 5, Mongoose 9 | Install: `npm --prefix server ci --omit=dev` <br> Start: `npm --prefix server start` | Listens on `process.env.PORT` (default `5001`) |
| Database | External | MongoDB Atlas (replica set via `mongodb+srv://`) | Managed cluster | TLS required, strict IP allowlist or Private Endpoint |

### Recommended Hosting Options (Static Egress IP Aware)

Because MongoDB Atlas production access must **not** use `0.0.0.0/0`, backend hosting must provide static outbound IPv4 address(es) or private networking:

1. **Frontend (Static CDN + Automatic HTTPS):**
   - **Vercel** (Free Hobby or Pro) or **Cloudflare Pages** (Free tier, global CDN, unlimited bandwidth).
   - Both automatically serve `client/dist` over HTTPS with GitHub push deployments and build-time `VITE_API_URL` injection.
2. **Backend (Node.js API with Static Outbound IP for Atlas):**
   - **Option A — DigitalOcean Droplet / AWS Lightsail / Hetzner Cloud VPS (Lowest-cost dedicated static IP, ~$4–$6/mo):**
     - Provides a single dedicated static IPv4 out of the box (ideal for locking MongoDB Atlas Network Access down to one `/32` IP) in Singapore/Mumbai close to `Asia/Colombo`.
     - Pair with Caddy (automatic Let's Encrypt HTTPS) + `systemd` or PM2.
   - **Option B — Render Web Service (Managed PaaS, Singapore region):**
     - Simplest GitHub push deployment with native health checks on `GET /api/health/ready` and automatic TLS.
     - *IP allowlist note:* Guaranteed dedicated static outbound IPv4s (3 per region) require Render **Pro + Dedicated IPs**; lower tiers share regional outbound IP pools that can change.
   - **Option C — Railway (Pro Plan) or Google Cloud Run + Cloud NAT:**
     - Railway native Static Outbound IPs require the **Pro** plan.
     - Google Cloud Run + Serverless VPC Access + Cloud NAT supports dedicated static egress IP (and future VPC Peering / Private Service Connect with Atlas M10+).

### Single-Instance vs. Multi-Instance Scaling Note
- Authentication (`loginRateLimiter`, `registerRateLimiter`) and AI (`aiQueryRateLimiter`) rate limiters currently use bounded in-memory `Map` stores in `server/middleware/rateLimitMiddleware.js`.
- This is appropriate for a single backend instance. Before scaling horizontally across multiple backend replicas, move rate-limit state to a shared store (e.g., Redis).

---

## 2. Production Environment Variables (Safe Placeholders Only)

Never commit real `.env` files. Configure all production secrets exclusively in your hosting provider's encrypted secret manager.

### Backend (`server/`)

| Variable | Required in Production | Example / Format | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | **Yes** | `production` | Enables HSTS, fail-closed CORS when `CLIENT_URL` is unset, and startup `JWT_SECRET` length enforcement |
| `PORT` | Recommended | `5001` (or host-injected `PORT`) | HTTP listening port |
| `MONGO_URI` | **Yes** | `mongodb+srv://<db-user>:<db-password>@<cluster-host>/paisapath?retryWrites=true&w=majority` | MongoDB Atlas connection string (least-privilege DB user) |
| `JWT_SECRET` | **Yes** | `<64-byte random hex/base64 string>` (32+ chars enforced at startup) | Signs & verifies HS256 JWT tokens |
| `CLIENT_URL` | **Yes** | `https://app.example.com` (comma-separated for multiple origins) | Exact browser origin(s) permitted by CORS; wildcards (`*`) are stripped |
| `TRUST_PROXY` | **Yes** (behind proxy) | `1` (or `2` if Cloudflare sits in front of your host proxy) | Ensures `req.ip` reflects real client IP for per-IP rate limiting |
| `AUTH_RATE_LIMIT_WINDOW_MS` | Optional | `900000` (15 min default) | Auth rate-limit window in milliseconds |
| `LOGIN_RATE_LIMIT_MAX` | Optional | `10` | Max login requests per IP per window |
| `LOGIN_EMAIL_RATE_LIMIT_MAX` | Optional | `15` | Max login requests per normalized email per window |
| `REGISTER_RATE_LIMIT_MAX` | Optional | `5` | Max registration requests per IP per window |
| `PASSWORD_CHANGE_RATE_LIMIT_MAX` | Optional | `10` | Max password-change requests per user per window |
| `LOGOUT_ALL_RATE_LIMIT_MAX` | Optional | `10` | Max logout-all requests per user per window |
| `API_RATE_LIMIT_MAX` | Optional | `600` | Global `/api/*` rate limit per IP per 15-min window |
| `ANALYTICS_RATE_LIMIT_MAX` | Optional | `60` | Per-user rate limit on heavy analytics/notification endpoints |
| `FINANCIAL_MUTATION_RATE_LIMIT_MAX` | Optional | `60` | Per-user rate limit on critical financial mutations |
| `AI_RATE_LIMIT_MAX` | Optional | `60` | Per-user rate limit on `/api/ai/*` endpoints |
| `JWT_REQUIRE_ISS_AUD` | Recommended | `true` | Strictly rejects JWTs lacking `iss`/`aud` claims (enable after any 7-day legacy token window) |
| `MONGO_MAX_POOL_SIZE` | Optional | `25` (`5–100`) | Bounded MongoDB connection pool ceiling (also `MONGO_MIN_POOL_SIZE`, `MONGO_MAX_IDLE_TIME_MS`, `MONGO_CONNECT_TIMEOUT_MS`, `MONGO_SOCKET_TIMEOUT_MS`) |
| `ALLOW_STANDALONE_TRANSACTIONS_FALLBACK` | Optional | `false` | Production defaults to refusing non-atomic standalone writes with `503`; keep unset/`false` on Atlas replica sets |
| `AI_API_KEY` | Optional (reserved) | `replace-with-your-provider-api-key` | Reserved for a future external LLM adapter; **not required today** |

Generate a strong `JWT_SECRET` locally without storing it in Git:
```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

### Frontend (`client/`)

| Variable | Required in Production | Example / Format | Purpose |
| --- | --- | --- | --- |
| `VITE_API_URL` | **Yes** | `https://api.example.com` (no trailing slash, no `/api` suffix) | Baked into the Vite bundle at build time by `client/src/api/api.js` |

> Never put `JWT_SECRET`, `MONGO_URI`, or `AI_API_KEY` into `VITE_*` variables — Vite exposes every `VITE_*` variable publicly in the browser bundle.

---

## 3. Verified Production Security, Health & Error Controls

- **CORS (`server/app.js`):** Strict allowlist via `CLIENT_URL`; strips `*`, fails closed (`[]`) in `NODE_ENV=production` if `CLIENT_URL` is missing, rejects disallowed origins with `403` JSON (`CORS_NOT_ALLOWED`).
- **HTTPS & Security Headers (`server/app.js`):**
  - `x-powered-by` disabled.
  - Sends `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Cross-Origin-Resource-Policy: same-site`, `Cross-Origin-Opener-Policy: same-origin`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`.
  - Sends `Strict-Transport-Security: max-age=31536000; includeSubDomains` when `NODE_ENV=production`.
  - Edge TLS / HTTP→HTTPS redirect must be enforced by the hosting platform or reverse proxy.
- **Trust Proxy (`server/server.js`, `server/app.js`):** `parseTrustProxy(process.env.TRUST_PROXY)` safely accepts hop counts `1`–`10` (or `true` → `1`) and defaults to `false`.
- **Health & Readiness Endpoints (`server/app.js`):**
  - `GET /api/health` — Liveness probe (`200`), reports `{ success, status, ready, service, uptimeSeconds, database, transactionsSupported, timeZone: 'Asia/Colombo' }`.
  - `GET /api/health/ready` — Readiness probe (`200` when MongoDB `readyState === 1`, `503` otherwise). Configure load balancers and uptime monitors on `/api/health/ready`.
- **Graceful Shutdown & DB Error Handling (`server/server.js`, `server/config/db.js`, `server/middleware/errorMiddleware.js`):**
  - Handles `SIGINT`/`SIGTERM` by closing the HTTP server and MongoDB connection cleanly (10s failsafe timeout).
  - Explicit bounded MongoDB connection pool and timeout settings (`maxPoolSize: 25` configurable via `MONGO_MAX_POOL_SIZE` [5–100], `minPoolSize: 2` in production, `maxIdleTimeMS: 60000`, `connectTimeoutMS: 10000`, `serverSelectionTimeoutMS: 10000`, `socketTimeoutMS: 45000`, `retryWrites: true`, `retryReads: true`, `autoIndex: false` in production) and runtime `error`/`disconnected`/`reconnected` listeners.
  - All logged MongoDB errors pass through `sanitizeMongoMessage` to redact embedded credentials.
  - Centralized JSON error handler covers `404`, `400` malformed JSON, `403` CORS, `413` payloads > `100kb`, and `500` generic messages (never leaks stack traces or DB internals).

---

## 4. MongoDB Atlas Production Network Access & Backups

1. **Network Access (No `0.0.0.0/0`):**
   - Remove temporary local developer IP entries after local verification expires.
   - Allowlist **only** your production backend host's static outbound IPv4 address(es) (`/32`), or configure **VPC Peering / Private Endpoint** (available on Atlas Dedicated **M10+**).
2. **Least-Privilege Database User:**
   - Use a dedicated production MongoDB Atlas database user scoped strictly to `readWrite` on the `paisapath` database (do not use an Atlas Admin / `atlasAdmin` role for the runtime app).
3. **Backups & Recovery:**
   - **Dedicated Clusters (M10+):** Enable automated MongoDB Atlas Cloud Backups (daily snapshots + Point-in-Time Recovery / Continuous Cloud Backup).
   - **Shared M0 / Flex Clusters:** Automated Cloud Backups / PITR are limited or unavailable on M0 Free; if launching temporarily on M0/Flex, run scheduled encrypted `mongodump` backups to private encrypted object storage (and upgrade to M10+ before onboarding real customer financial data).
   - Perform quarterly restore drills into an isolated staging database before declaring backups reliable.
4. **Production Index Management (`autoIndex: false`):**
   - Production disables Mongoose `autoIndex` at startup to prevent unexpected index build locks on Atlas.
   - Before or during schema-index releases, follow the exact create-first → verify → drop-superseded rollout and rollback commands in [INDEX_MIGRATION_GUIDE.md](INDEX_MIGRATION_GUIDE.md).

---

## 5. PaisaPath AI Behavior in Production

- Verified in `server/controllers/aiAssistantController.js` and `server/services/aiAssistantService.js`:
  - PaisaPath AI runs **100% deterministically on the Express server** using authenticated user records from MongoDB.
  - It makes **zero outbound HTTP calls to external LLM APIs**, even if `AI_API_KEY` is present (setting `AI_API_KEY` currently only changes response metadata `providerMode` to `grounded_hybrid_ready` and updates the configuration note).
  - **Production implication:** No external AI subscription, API key, or outbound AI firewall rule is required for launch, and user financial records never leave your database/API boundary.
  - If an external LLM provider (e.g., Gemini or OpenAI) is integrated in a future release, add an explicit server-side adapter with data-minimization controls, timeout/circuit-breaker handling, user privacy disclosure, and secret management for `AI_API_KEY`.

---

## 6. Post-Deploy Live Verification Checklist

Do not declare production deployment complete until every item below is verified against the **actual live HTTPS URLs**:

1. `GET https://<api-domain>/api/health/ready` returns HTTP `200`, `ready: true`, `database: "connected"`, `timeZone: "Asia/Colombo"`, and `Strict-Transport-Security` header.
2. `OPTIONS` / `GET` from `https://<frontend-domain>` succeeds with matching `Access-Control-Allow-Origin`; requests from an unauthorized origin return HTTP `403` JSON.
3. Frontend loads cleanly over HTTPS with zero mixed-content or CORS console errors.
4. Register / login flow works over HTTPS, JWT-protected routes reject unauthenticated requests (`401`), and a test transaction persists across reload (clean up synthetic test account afterward, never touching real user data).
5. Rate-limit headers (`RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`) appear on `/api/auth/login` and reflect the real client IP (confirming `TRUST_PROXY` is set accurately).
6. Atlas Network Access contains **no** `0.0.0.0/0` entry and expired local developer IPs are removed.
