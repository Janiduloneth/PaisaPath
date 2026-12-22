# PaisaPath Security Architecture & Credential Rotation Guide

This document describes PaisaPath's implemented security controls, incident response requirements for previously exposed credentials, and password-recovery readiness.

---

## 1. Security Incident Review & Mandatory Credential Rotation

During earlier local development troubleshooting, the project's local `MONGO_URI` (MongoDB Atlas database credentials) and `JWT_SECRET` were treated as potentially exposed in developer logs/history.

> **Verification Status (Local Environment):** Read-only verification confirmed that the rotated MongoDB Atlas database user connects cleanly (`readyState: connected`, zero destructive operations) and `JWT_SECRET` is configured at 96 characters (48 bytes) and passes HS256 sign/verify/rejection checks without exposing either secret. Remember to confirm the legacy compromised Atlas user has been removed in Atlas → Database Access and to configure fresh production secrets in your hosting provider's encrypted secret manager.

> Never print, share, commit, or paste secret values into Git, chat logs, screenshots, or `client/` `VITE_*` variables.

### A. Rotate MongoDB Atlas Database Password (`MONGO_URI`)
1. Sign in to **MongoDB Atlas** → your project → **Security → Database Access**.
2. Create a **new least-privilege database user** (or edit the existing app user):
   - Role: **`readWrite`** scoped **only** to the `paisapath` database (do **not** assign `atlasAdmin` or cluster-wide roles).
   - Generate a new high-entropy random password (32+ alphanumeric characters — avoid URL-reserved symbols like `@`, `:`, `/`, `?`, `#`, `%` unless percent-encoded).
3. Update `MONGO_URI` in your local `server/.env` (untracked) and in your production host's encrypted secret manager to use the new credentials.
4. Restart the backend and verify `GET /api/health/ready` returns `200` (`ready: true`, `database: "connected"`).
5. Return to **MongoDB Atlas → Database Access** and **delete** the old compromised database user (or confirm the old password is no longer accepted).
6. In **MongoDB Atlas → Network Access**, confirm **no** `0.0.0.0/0` entry exists and remove any expired temporary developer IP entries once production static egress IP(s) are allowlisted.

### B. Rotate JWT Signing Secret (`JWT_SECRET`)
1. Generate a fresh 48-byte (96-hex-char) cryptographically random secret locally:
   ```bash
   node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
   ```
2. Replace `JWT_SECRET` in local `server/.env` and your production secret manager.
3. Restart the backend service.
4. **Expected impact:** All previously issued JWT tokens are immediately invalidated; users simply sign in again to obtain freshly signed tokens.

---

## 2. Implemented Security Controls

| Control | Implementation |
| --- | --- |
| **JWT Signing & Dual-Transport Session Cookies** | HS256-pinned signing (`expiresIn: '7d'`, `iss: 'paisapath-api'`, `aud: 'paisapath-client'`) and verification (`algorithms: ['HS256']`, optional strict `JWT_REQUIRE_ISS_AUD=true`) in `server/controllers/authController.js` and `server/middleware/authMiddleware.js`. Auth endpoints issue an `HttpOnly` session cookie (`paisapath_token`, `Path=/api`, `SameSite=Lax` by default or configurable via `COOKIE_SAME_SITE`, `Secure` enabled automatically in production/HTTPS) so browser sessions never store raw JWTs in `localStorage`, while preserving full `Authorization: Bearer <token>` backward compatibility. Production boot fails fast if `JWT_SECRET` is missing, `< 32` chars, or matches a placeholder template (`server/server.js`). |
| **CSRF & Origin Defense-in-Depth** | Cookie-authenticated state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) enforce both `Origin`/`Referer` allowlist validation and stateless HMAC-SHA256 CSRF verification (`X-CSRF-Token` cryptographically bound to `(userId, tokenVersion, nonce)` via `crypto.timingSafeEqual` in `server/utils/cookieSecurity.js`). `POST /api/auth/logout` validates `Origin` before clearing cookies to prevent cross-site forced-logout nuisance attacks. |
| **Server-Side Session Lifecycle & Revocation** | `User.tokenVersion` claim (`tv`) validated on every protected request. `GET /api/auth/session` inspects active sessions and synchronizes CSRF headers; `POST /api/auth/refresh` rotates session cookies and CSRF nonces; `POST /api/auth/logout` expires `HttpOnly` cookies (`Max-Age=0`); `POST /api/auth/change-password` and `POST /api/auth/logout-all` atomically `$inc` `tokenVersion`, immediately revoking all prior JWTs, cookies, and CSRF tokens across devices. |
| **Password Hashing & Policy** | `bcryptjs` with cost factor `12`. Registration and password changes enforce `8–72` bytes with at least one letter and one number (`server/utils/validation.js`). Login runs a constant-time dummy `bcrypt.compare` when an email does not exist to mitigate user-enumeration timing side-channels. |
| **Transient DB Fault Isolation** | `server/middleware/authMiddleware.js` separates JWT errors (`401`) from MongoDB lookup errors (`503`) so transient database hiccups do not spuriously log users out. |
| **Per-User Data Isolation** | Every non-auth, non-health API router enforces `protect`. All queries scope records strictly by `{ user: req.user._id }` with explicit field allowlists (blocking mass assignment and cross-user IDOR). |
| **Input Validation & NoSQL Injection Defense** | Strict plain-object body checks (`isPlainObject`), type-checked parsers (`parseRequiredString`, `parseEmail`, `parsePositiveAmount`, `parseDateKeyString`, `isValidObjectId`) reject MongoDB operator objects (`$ne`, `$gt`, etc.) across all routes. |
| **CORS Allowlist** | Environment-driven `CLIENT_URL` allowlist (`server/config/corsOrigins.js`, `server/app.js`) with `credentials: true` for `HttpOnly` cookies. Strips wildcards (`*`), fails closed (`[]`) in `NODE_ENV=production` when unset, and rejects unauthorized origins with `403` JSON (`CORS_NOT_ALLOWED`). |
| **Rate Limiting** | In-memory bounded rate limiters (`server/middleware/rateLimitMiddleware.js`) with IPv4-mapped IPv6 and IPv6 `/64` subnet normalization: global `/api/*` (`600/15m` per IP), `/api/auth/login` (`10/15m` per IP + `15/15m` per normalized email), `/api/auth/register` (`5/15m`), `/api/auth/change-password` (`10/15m` per user), `/api/auth/logout-all` (`10/15m` per user), `/api/auth/refresh` (`30/15m` per user), `/api/auth/logout` (`30/15m` per IP), heavy analytics/notifications (`60/15m` per user), financial mutations (`60/15m` per user), and `/api/ai/*` (`60/15m` per user). Supports `TRUST_PROXY` hop counts `1–10` and exposes `RateLimit-*` / `Retry-After` headers via CORS. *Move to Redis before running multiple backend replicas.* |
| **Security Headers & No-Cache** | Disables `x-powered-by`; sends `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `X-Permitted-Cross-Domain-Policies: none`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Cross-Origin-Resource-Policy: same-site`, `Cross-Origin-Opener-Policy: same-origin`, `Content-Security-Policy`, production `Strict-Transport-Security`, and `Cache-Control: no-store` on `/api/*`. |
| **Error & Secret Sanitization** | Centralized JSON error handler (`server/middleware/errorMiddleware.js`) and `sanitizeLogMessage` (`server/utils/logSanitizer.js`) redact MongoDB credentials, Bearer/JWT tokens, `paisapath_token`/`paisapath_csrf` cookies, email PII, and CR/LF control characters before logging and never return stack traces or raw DB internals to clients. |
| **File Upload Surface** | PaisaPath does not accept multipart file uploads; JSON request bodies are capped at `100kb` (`express.json({ limit: '100kb' })`). |
| **Secret Leak Prevention** | Local `.githooks/pre-commit` + `scripts/check-staged-secrets.mjs` block `.env*` files, private keys, tokens, and MongoDB URIs with embedded credentials from entering Git history. |

---

## 3. Password Reset & Recovery Requirements (Pre-Launch Scope Note)

- **Implemented:** Authenticated password changes (`POST /api/auth/change-password`) and full cross-device session revocation (`POST /api/auth/logout-all`).
- **Not Yet Implemented (Requires External Email Infrastructure):** Self-service *"Forgot Password"* email reset requires an external transactional email provider (e.g., Resend, Postmark, AWS SES, or SMTP) with SPF/DKIM/DMARC configured on your production domain, hashed single-use short-TTL reset tokens (`15–30 min`), per-IP + per-email rate limiting, and non-enumerating responses. Do not mock or fake email delivery without a real configured provider.
