import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import app, { getAllowedOrigins } from '../app.js';
import { errorHandler } from '../middleware/errorMiddleware.js';
import {
  createRateLimiter,
  loginRateLimiter,
  registerRateLimiter,
} from '../middleware/rateLimitMiddleware.js';
import { invokeApp } from './helpers/httpTestHelper.js';

describe('CORS Restrictions, Rate Limiting & Error Handling', () => {
  let prevClientUrl;
  let prevNodeEnv;

  beforeEach(() => {
    prevClientUrl = process.env.CLIENT_URL;
    prevNodeEnv = process.env.NODE_ENV;
    loginRateLimiter.reset();
    registerRateLimiter.reset();
  });

  afterEach(() => {
    if (prevClientUrl === undefined) delete process.env.CLIENT_URL;
    else process.env.CLIENT_URL = prevClientUrl;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    loginRateLimiter.reset();
    registerRateLimiter.reset();
  });

  it('parses CLIENT_URL allowlist across development and production modes', () => {
    process.env.CLIENT_URL = 'https://app.paisapath.com/ , http://localhost:5173/';
    process.env.NODE_ENV = 'production';
    assert.deepEqual(getAllowedOrigins(), [
      'https://app.paisapath.com',
      'http://localhost:5173',
    ]);

    delete process.env.CLIENT_URL;
    process.env.NODE_ENV = 'development';
    assert.deepEqual(getAllowedOrigins(), [
      'http://localhost:5173',
      'http://127.0.0.1:5173',
    ]);

    process.env.NODE_ENV = 'production';
    assert.deepEqual(getAllowedOrigins(), []);
  });

  it('allows configured CORS origins on GET/OPTIONS and rejects disallowed origins with 403 JSON', async () => {
    process.env.CLIENT_URL = 'http://localhost:5173,https://paisapath.example.com';

    const okGet = await invokeApp(app, {
      url: '/',
      headers: { Origin: 'http://localhost:5173' },
    });
    assert.equal(okGet.status, 200);
    assert.equal(okGet.headers['access-control-allow-origin'], 'http://localhost:5173');

    const okPreflight = await invokeApp(app, {
      method: 'OPTIONS',
      url: '/api/transactions',
      headers: {
        Origin: 'https://paisapath.example.com',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type, Authorization',
      },
    });
    assert.equal(okPreflight.status, 204);
    assert.equal(
      okPreflight.headers['access-control-allow-origin'],
      'https://paisapath.example.com'
    );

    const blocked = await invokeApp(app, {
      url: '/',
      headers: { Origin: 'https://evil.example.org' },
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.headers['access-control-allow-origin'], undefined);
    assert.equal(blocked.body.success, false);
    assert.match(blocked.body.message, /CORS/i);

    // No Origin header (e.g. health check) -> allowed
    const noOrigin = await invokeApp(app, { url: '/' });
    assert.equal(noOrigin.status, 200);
    assert.equal(noOrigin.body.success, true);
  });

  it('rate-limits /api/auth/login (10 req/window) and /api/auth/register (5 req/window) per IP', async () => {
    process.env.CLIENT_URL = 'http://localhost:5173';

    for (let i = 1; i <= 10; i += 1) {
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: '198.51.100.10',
        body: { email: '', password: '' },
      });
      assert.equal(res.status, 400);
      assert.equal(res.headers['ratelimit-limit'], '10');
      assert.equal(res.headers['ratelimit-remaining'], String(10 - i));
    }

    const blockedLogin = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: '198.51.100.10',
      body: { email: 'user@example.com', password: 'Password123!' },
    });
    assert.equal(blockedLogin.status, 429);
    assert.ok(Number(blockedLogin.headers['retry-after']) >= 1);
    assert.equal(blockedLogin.body.success, false);

    // Different IP is unaffected
    const otherIpLogin = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: '198.51.100.11',
      body: { email: '', password: '' },
    });
    assert.equal(otherIpLogin.status, 400);

    for (let i = 1; i <= 5; i += 1) {
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/auth/register',
        remoteAddress: '198.51.100.20',
        body: { name: '', email: '', password: '' },
      });
      assert.equal(res.status, 400);
      assert.equal(res.headers['ratelimit-limit'], '5');
      assert.equal(res.headers['ratelimit-remaining'], String(5 - i));
    }

    const blockedRegister = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: '198.51.100.20',
      body: { name: 'Test', email: 'test@example.com', password: 'Password123!' },
    });
    assert.equal(blockedRegister.status, 429);
    assert.ok(Number(blockedRegister.headers['retry-after']) >= 1);
  });

  it('createRateLimiter resets counters after window expiry', async () => {
    const limiter = createRateLimiter({
      windowMs: 60,
      maxRequests: 1,
      keyPrefix: 'expiry-test',
    });

    const invokeLimiter = () => {
      let nextCalled = false;
      let status = 200;
      const res = {
        setHeader() {},
        status(c) { status = c; return this; },
        json() { return this; },
      };
      limiter({ ip: '192.0.2.1' }, res, () => { nextCalled = true; });
      return { nextCalled, status };
    };

    assert.equal(invokeLimiter().nextCalled, true);
    assert.equal(invokeLimiter().status, 429);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(invokeLimiter().nextCalled, true);
  });

  it('returns security headers and JSON errors for 404, malformed JSON, oversized payloads, and 500 redaction', async () => {
    const root = await invokeApp(app, { url: '/' });
    assert.equal(root.headers['x-powered-by'], undefined);
    assert.equal(root.headers['x-content-type-options'], 'nosniff');
    assert.equal(root.headers['x-frame-options'], 'DENY');
    assert.equal(root.headers['referrer-policy'], 'no-referrer');

    const notFound = await invokeApp(app, { url: '/api/does-not-exist' });
    assert.equal(notFound.status, 404);
    assert.match(notFound.headers['cache-control'] || '', /no-store/i);
    assert.deepEqual(notFound.body, { success: false, message: 'Route not found.' });

    const badJson = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      rawBody: '{malformed',
    });
    assert.equal(badJson.status, 400);
    assert.deepEqual(badJson.body, { success: false, message: 'Invalid JSON payload.' });

    const tooLarge = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      rawBody: JSON.stringify({ email: 'a@b.com', padding: 'x'.repeat(110_000) }),
    });
    assert.equal(tooLarge.status, 413);
    assert.equal(tooLarge.body.success, false);

    // Direct errorHandler credential redaction check
    const logged = [];
    const origError = console.error;
    console.error = (...args) => logged.push(args.join(' '));
    try {
      let statusCode = 200;
      let payload = null;
      const res = {
        headersSent: false,
        status(c) { statusCode = c; return this; },
        json(p) { payload = p; return this; },
      };
      errorHandler(
        new Error('mongodb+srv://placeholder:test-only-pass@cluster0.example.test/db'),
        {},
        res,
        () => {}
      );
      assert.equal(statusCode, 500);
      assert.deepEqual(payload, { success: false, message: 'Internal server error.' });
      assert.match(logged.join('\n'), /\[REDACTED\]/);
      assert.doesNotMatch(logged.join('\n'), /test-only-pass/);

      // Generic 403 error should not be misclassified as a CORS policy error
      const generic403 = new Error('Forbidden resource');
      generic403.status = 403;
      errorHandler(generic403, {}, res, () => {});
      assert.equal(statusCode, 403);
      assert.deepEqual(payload, { success: false, message: 'Access denied.' });
    } finally {
      console.error = origError;
    }
  });
});
