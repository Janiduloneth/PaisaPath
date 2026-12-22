import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import Transaction from '../models/Transaction.js';
import {
  CSRF_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  generateCsrfToken,
  parseCookies,
  resolveCookiePolicy,
} from '../utils/cookieSecurity.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import {
  loginEmailRateLimiter,
  loginRateLimiter,
  logoutAllRateLimiter,
  logoutRateLimiter,
  passwordChangeRateLimiter,
  registerRateLimiter,
  sessionRefreshRateLimiter,
} from '../middleware/rateLimitMiddleware.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'phase3e-cookie-csrf-session-security-secret-32chars';

const extractCookieValue = (setCookies, name) => {
  const match = setCookies.find((c) => c.startsWith(`${name}=`));
  if (!match) return null;
  const firstPart = match.split(';')[0];
  return decodeURIComponent(firstPart.slice(name.length + 1));
};

describe('Phase 3E — HttpOnly Cookie Sessions, HMAC CSRF Protection & Session Lifecycle', () => {
  let prevJwtSecret;
  let prevNodeEnv;
  let prevClientUrl;
  let prevCookieSameSite;
  let prevCookieSecure;
  let userRecord;
  let restoreUser;

  beforeEach(async () => {
    prevJwtSecret = process.env.JWT_SECRET;
    prevNodeEnv = process.env.NODE_ENV;
    prevClientUrl = process.env.CLIENT_URL;
    prevCookieSameSite = process.env.COOKIE_SAME_SITE;
    prevCookieSecure = process.env.COOKIE_SECURE;

    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.NODE_ENV = 'test';
    process.env.CLIENT_URL = 'http://localhost:5173';
    delete process.env.COOKIE_SAME_SITE;
    delete process.env.COOKIE_SECURE;

    const passwordHash = await bcrypt.hash('Password123', 10);
    userRecord = {
      _id: new mongoose.Types.ObjectId(),
      name: 'Kasun Jayawardena',
      email: 'kasun@example.com',
      password: passwordHash,
      tokenVersion: 0,
    };

    restoreUser = stubProperties(User, {
      findOne(query) {
        const match =
          query?.email === userRecord.email ? { ...userRecord } : null;
        return {
          select: async () => match,
          lean: async () => match,
          then(resolve, reject) {
            return Promise.resolve(match).then(resolve, reject);
          },
        };
      },
      findById(id) {
        const match =
          String(id) === String(userRecord._id) ? { ...userRecord } : null;
        return {
          select: async () =>
            match
              ? {
                  _id: match._id,
                  name: match.name,
                  email: match.email,
                  password: match.password,
                  tokenVersion: match.tokenVersion,
                }
              : null,
          lean: async () =>
            match
              ? {
                  _id: match._id,
                  name: match.name,
                  email: match.email,
                  tokenVersion: match.tokenVersion,
                }
              : null,
        };
      },
      async findByIdAndUpdate(id, update) {
        if (String(id) !== String(userRecord._id)) return null;
        if (update?.$inc?.tokenVersion) {
          userRecord.tokenVersion += update.$inc.tokenVersion;
        }
        return { ...userRecord };
      },
      async findOneAndUpdate(filter, update) {
        if (
          String(filter?._id) !== String(userRecord._id) ||
          filter?.tokenVersion !== userRecord.tokenVersion
        ) {
          return null;
        }
        if (update?.$set?.password) {
          userRecord.password = update.$set.password;
        }
        if (update?.$inc?.tokenVersion) {
          userRecord.tokenVersion += update.$inc.tokenVersion;
        }
        return { ...userRecord };
      },
    });
  });

  afterEach(() => {
    restoreUser();
    loginRateLimiter.reset();
    loginEmailRateLimiter.reset();
    registerRateLimiter.reset();
    passwordChangeRateLimiter.reset();
    logoutAllRateLimiter.reset();
    logoutRateLimiter.reset();
    sessionRefreshRateLimiter.reset();

    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevClientUrl === undefined) delete process.env.CLIENT_URL;
    else process.env.CLIENT_URL = prevClientUrl;
    if (prevCookieSameSite === undefined) delete process.env.COOKIE_SAME_SITE;
    else process.env.COOKIE_SAME_SITE = prevCookieSameSite;
    if (prevCookieSecure === undefined) delete process.env.COOKIE_SECURE;
    else process.env.COOKIE_SECURE = prevCookieSecure;
  });

  it('issues HttpOnly session cookies, production Secure/SameSite flags, and redacts cookie values in logs', async () => {
    const loginRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      headers: { Origin: 'http://localhost:5173' },
      body: { email: 'kasun@example.com', password: 'Password123' },
    });

    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.cookieSession, true);
    assert.ok(loginRes.body.token);
    assert.ok(loginRes.body.csrfToken);
    assert.equal(loginRes.headers['x-csrf-token'], loginRes.body.csrfToken);
    assert.equal(loginRes.headers['access-control-allow-credentials'], 'true');

    const sessionSetCookie = loginRes.setCookies.find((c) =>
      c.startsWith(`${SESSION_COOKIE_NAME}=`)
    );
    const csrfSetCookie = loginRes.setCookies.find((c) =>
      c.startsWith(`${CSRF_COOKIE_NAME}=`)
    );
    assert.ok(sessionSetCookie);
    assert.ok(csrfSetCookie);
    assert.match(sessionSetCookie, /\bHttpOnly\b/);
    assert.match(sessionSetCookie, /\bPath=\/api\b/);
    assert.match(sessionSetCookie, /\bSameSite=Lax\b/);
    assert.match(sessionSetCookie, /\bMax-Age=604800\b/);
    assert.doesNotMatch(csrfSetCookie, /\bHttpOnly\b/);

    // Production / HTTPS / SameSite=None automatically enforces Secure flag
    process.env.NODE_ENV = 'production';
    assert.deepEqual(resolveCookiePolicy({ headers: {} }), {
      sameSite: 'Lax',
      secure: true,
    });
    process.env.NODE_ENV = 'test';
    process.env.COOKIE_SAME_SITE = 'none';
    assert.deepEqual(resolveCookiePolicy({ headers: {} }), {
      sameSite: 'None',
      secure: true,
    });

    // Prototype pollution defense in parseCookies + log sanitization of cookie secrets
    const parsed = parseCookies('__proto__=polluted; constructor=bad; paisapath_token=abc');
    assert.equal(Object.getPrototypeOf(parsed), null);
    assert.equal(parsed.paisapath_token, 'abc');
    assert.equal(parsed.__proto__, undefined);

    const sanitized = sanitizeLogMessage(
      'Cookie: paisapath_token=secretValue123; paisapath_csrf=nonce.mac'
    );
    assert.ok(!sanitized.includes('secretValue123'));
    assert.ok(!sanitized.includes('nonce.mac'));
    assert.match(sanitized, /paisapath_token=\[REDACTED_COOKIE\]/);
  });

  it('enforces CSRF token & Origin checks on cookie-authenticated mutations while preserving Bearer backward compatibility', async () => {
    const loginRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'kasun@example.com', password: 'Password123' },
    });
    const sessionJwt = extractCookieValue(loginRes.setCookies, SESSION_COOKIE_NAME);
    const csrfToken = extractCookieValue(loginRes.setCookies, CSRF_COOKIE_NAME);
    const cookieHeader = `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionJwt)}; ${CSRF_COOKIE_NAME}=${encodeURIComponent(csrfToken)}`;

    let createdCount = 0;
    const restoreTx = stubProperties(Transaction, {
      find() {
        return {
          sort: () => ({ lean: async () => [] }),
        };
      },
      async create(doc) {
        createdCount += 1;
        return { _id: new mongoose.Types.ObjectId(), ...doc };
      },
    });

    try {
      // 1. Safe GET via HttpOnly cookie succeeds without X-CSRF-Token and exposes X-CSRF-Token response header
      const sessionCheck = await invokeApp(app, {
        method: 'GET',
        url: '/api/auth/session',
        headers: { Cookie: cookieHeader },
      });
      assert.equal(sessionCheck.status, 200);
      assert.equal(sessionCheck.body.authTransport, 'cookie');
      assert.ok(sessionCheck.headers['x-csrf-token']);

      // 2. Cookie POST without X-CSRF-Token -> 403 CSRF_TOKEN_MISSING
      const missingCsrf = await invokeApp(app, {
        method: 'POST',
        url: '/api/transactions',
        headers: {
          Cookie: cookieHeader,
          Origin: 'http://localhost:5173',
        },
        body: { name: 'Lunch', amount: 1200, category: 'Food', type: 'expense', date: '2026-12-20' },
      });
      assert.equal(missingCsrf.status, 403);
      assert.equal(missingCsrf.body.code, 'CSRF_TOKEN_MISSING');

      // 3a. Cookie POST from untrusted cross-site Origin -> blocked at CORS layer (403)
      const evilOrigin = await invokeApp(app, {
        method: 'POST',
        url: '/api/transactions',
        headers: {
          Cookie: cookieHeader,
          Origin: 'https://evil-attacker.example',
          'X-CSRF-Token': csrfToken,
        },
        body: { name: 'Lunch', amount: 1200, category: 'Food', type: 'expense', date: '2026-12-20' },
      });
      assert.equal(evilOrigin.status, 403);
      assert.match(evilOrigin.body.message, /not allowed by cors/i);

      // 3b. Cookie POST with stripped Origin but untrusted Referer -> blocked at CSRF layer (403 CSRF_ORIGIN_DENIED)
      const evilReferer = await invokeApp(app, {
        method: 'POST',
        url: '/api/transactions',
        headers: {
          Cookie: cookieHeader,
          Referer: 'https://evil-attacker.example/csrf-form.html',
          'X-CSRF-Token': csrfToken,
        },
        body: { name: 'Lunch', amount: 1200, category: 'Food', type: 'expense', date: '2026-12-20' },
      });
      assert.equal(evilReferer.status, 403);
      assert.equal(evilReferer.body.code, 'CSRF_ORIGIN_DENIED');

      // 4. Cookie POST with forged / another user's CSRF token -> 403 CSRF_TOKEN_INVALID
      const otherUserCsrf = generateCsrfToken(new mongoose.Types.ObjectId(), 0);
      const wrongUserCsrf = await invokeApp(app, {
        method: 'POST',
        url: '/api/transactions',
        headers: {
          Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionJwt)}`,
          Origin: 'http://localhost:5173',
          'X-CSRF-Token': otherUserCsrf,
        },
        body: { name: 'Lunch', amount: 1200, category: 'Food', type: 'expense', date: '2026-12-20' },
      });
      assert.equal(wrongUserCsrf.status, 403);
      assert.equal(wrongUserCsrf.body.code, 'CSRF_TOKEN_INVALID');

      // 5. Cookie POST with mismatched cookie vs header CSRF token -> 403 CSRF_TOKEN_MISMATCH
      const secondValidCsrf = generateCsrfToken(userRecord._id, 0);
      const mismatchCsrf = await invokeApp(app, {
        method: 'POST',
        url: '/api/transactions',
        headers: {
          Cookie: cookieHeader,
          Origin: 'http://localhost:5173',
          'X-CSRF-Token': secondValidCsrf,
        },
        body: { name: 'Lunch', amount: 1200, category: 'Food', type: 'expense', date: '2026-12-20' },
      });
      assert.equal(mismatchCsrf.status, 403);
      assert.equal(mismatchCsrf.body.code, 'CSRF_TOKEN_MISMATCH');

      // 6. Cookie POST with valid X-CSRF-Token + allowed Origin -> 201 Created!
      const validCookieMutation = await invokeApp(app, {
        method: 'POST',
        url: '/api/transactions',
        headers: {
          Cookie: cookieHeader,
          Origin: 'http://localhost:5173',
          'X-CSRF-Token': csrfToken,
        },
        body: { name: 'Lunch', amount: 1200, category: 'Food', type: 'expense', date: '2026-12-20' },
      });
      assert.equal(validCookieMutation.status, 201);
      assert.equal(createdCount, 1);

      // 7. Explicit Authorization: Bearer <token> succeeds without X-CSRF-Token (100% backward compatible)
      const bearerMutation = await invokeApp(app, {
        method: 'POST',
        url: '/api/transactions',
        headers: {
          Authorization: `Bearer ${loginRes.body.token}`,
        },
        body: { name: 'Dinner', amount: 1800, category: 'Food', type: 'expense', date: '2026-12-20' },
      });
      assert.equal(bearerMutation.status, 201);
      assert.equal(createdCount, 2);

      // 8. Malformed explicit Authorization header MUST fail 401 even when valid Cookie is present
      const malformedBearerWithCookie = await invokeApp(app, {
        method: 'GET',
        url: '/api/auth/session',
        headers: {
          Authorization: 'Basic invalid',
          Cookie: cookieHeader,
        },
      });
      assert.equal(malformedBearerWithCookie.status, 401);
    } finally {
      restoreTx();
    }
  });

  it('supports session rotation (/api/auth/refresh), cookie clearing (/api/auth/logout), and tokenVersion revocation', async () => {
    const loginRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'kasun@example.com', password: 'Password123' },
    });
    const sessionJwt = extractCookieValue(loginRes.setCookies, SESSION_COOKIE_NAME);
    const csrfToken = extractCookieValue(loginRes.setCookies, CSRF_COOKIE_NAME);
    const cookieHeader = `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionJwt)}; ${CSRF_COOKIE_NAME}=${encodeURIComponent(csrfToken)}`;

    // 1. Refresh rotates session cookie and issues a fresh CSRF nonce
    const refreshRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/refresh',
      headers: {
        Cookie: cookieHeader,
        Origin: 'http://localhost:5173',
        'X-CSRF-Token': csrfToken,
      },
    });
    assert.equal(refreshRes.status, 200);
    assert.notEqual(refreshRes.body.csrfToken, csrfToken);
    const rotatedJwt = extractCookieValue(refreshRes.setCookies, SESSION_COOKIE_NAME);
    const rotatedCsrf = extractCookieValue(refreshRes.setCookies, CSRF_COOKIE_NAME);
    assert.ok(rotatedJwt);
    assert.equal(rotatedCsrf, refreshRes.body.csrfToken);
    const decoded = jwt.verify(rotatedJwt, TEST_JWT_SECRET);
    assert.equal(decoded.id, String(userRecord._id));

    // 2. Cross-site forced logout from untrusted Origin is denied (403)
    const crossSiteLogout = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/logout',
      headers: {
        Cookie: cookieHeader,
        Origin: 'https://attacker.example',
      },
    });
    assert.equal(crossSiteLogout.status, 403);

    // 3. Valid logout clears both paisapath_token and paisapath_csrf cookies (Max-Age=0)
    const logoutRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/logout',
      headers: {
        Cookie: cookieHeader,
        Origin: 'http://localhost:5173',
      },
    });
    assert.equal(logoutRes.status, 200);
    assert.ok(
      logoutRes.setCookies.some(
        (c) => c.startsWith(`${SESSION_COOKIE_NAME}=;`) && c.includes('Max-Age=0')
      )
    );
    assert.ok(
      logoutRes.setCookies.some(
        (c) => c.startsWith(`${CSRF_COOKIE_NAME}=;`) && c.includes('Max-Age=0')
      )
    );

    // 4. Global logout-all increments tokenVersion, revoking previously issued cookies & clearing current cookies
    const rotatedCookieHeader = `${SESSION_COOKIE_NAME}=${encodeURIComponent(rotatedJwt)}; ${CSRF_COOKIE_NAME}=${encodeURIComponent(rotatedCsrf)}`;
    const logoutAllRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/logout-all',
      headers: {
        Cookie: rotatedCookieHeader,
        Origin: 'http://localhost:5173',
        'X-CSRF-Token': rotatedCsrf,
      },
    });
    assert.equal(logoutAllRes.status, 200);
    assert.equal(userRecord.tokenVersion, 1);

    // Replaying the pre-revocation cookie now fails with 401
    const replayAfterRevoke = await invokeApp(app, {
      method: 'GET',
      url: '/api/auth/session',
      headers: { Cookie: rotatedCookieHeader },
    });
    assert.equal(replayAfterRevoke.status, 401);
  });
});
