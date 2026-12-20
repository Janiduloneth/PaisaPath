import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app, { getAllowedOrigins, parseTrustProxy } from '../app.js';
import { sanitizeMongoMessage } from '../config/db.js';
import User from '../models/User.js';
import Transaction from '../models/Transaction.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Phase 8 Launch Readiness — Health, Security Headers & Pagination', () => {
  let prevJwtSecret;
  let prevNodeEnv;
  let restoreUser;
  let restoreTx;
  let userId;
  let token;

  beforeEach(() => {
    prevJwtSecret = process.env.JWT_SECRET;
    prevNodeEnv = process.env.NODE_ENV;
    process.env.JWT_SECRET = TEST_JWT_SECRET;

    userId = new mongoose.Types.ObjectId();
    token = jwt.sign({ id: String(userId) }, TEST_JWT_SECRET, { algorithm: 'HS256' });

    const sampleTxs = Array.from({ length: 5 }, (_, idx) => ({
      _id: new mongoose.Types.ObjectId(),
      user: userId,
      name: `Tx ${idx + 1}`,
      amount: 1000 * (idx + 1),
      category: 'Food',
      type: 'expense',
      date: new Date('2026-12-10T00:00:00.000Z'),
    }));

    restoreUser = stubProperties(User, {
      findById(id) {
        return {
          select: async () =>
            String(id) === String(userId)
              ? { _id: userId, name: 'Test User', email: 'test@example.com' }
              : null,
        };
      },
    });

    restoreTx = stubProperties(Transaction, {
      find() {
        return {
          sort: async () => sampleTxs,
        };
      },
    });
  });

  afterEach(() => {
    restoreUser();
    restoreTx();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  });

  it('serves /api/health with readiness metadata and hardened security headers (including HSTS in production)', async () => {
    process.env.NODE_ENV = 'production';
    const res = await invokeApp(app, { url: '/api/health' });

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.status, 'ok');
    assert.equal(res.body.ready, false);
    assert.equal(res.body.database, 'disconnected');
    assert.equal(res.body.timeZone, 'Asia/Colombo');
    assert.equal(typeof res.body.uptimeSeconds, 'number');
    assert.ok(res.headers['permissions-policy']);
    assert.ok(res.headers['content-security-policy']);
    assert.equal(res.headers['cross-origin-resource-policy'], 'same-site');
    assert.ok(res.headers['strict-transport-security']);
  });

  it('returns 503 on /api/health/ready when disconnected and 200 when connected', async () => {
    const disconnected = await invokeApp(app, { url: '/api/health/ready' });
    assert.equal(disconnected.status, 503);
    assert.equal(disconnected.body.success, false);
    assert.equal(disconnected.body.status, 'not_ready');
    assert.equal(disconnected.body.ready, false);

    const prevDescriptor = Object.getOwnPropertyDescriptor(
      mongoose.connection,
      'readyState'
    );
    Object.defineProperty(mongoose.connection, 'readyState', {
      configurable: true,
      get: () => 1,
    });
    try {
      const connected = await invokeApp(app, { url: '/api/health/ready' });
      assert.equal(connected.status, 200);
      assert.equal(connected.body.success, true);
      assert.equal(connected.body.status, 'ready');
      assert.equal(connected.body.ready, true);
      assert.equal(connected.body.database, 'connected');
    } finally {
      if (prevDescriptor) {
        Object.defineProperty(mongoose.connection, 'readyState', prevDescriptor);
      } else {
        delete mongoose.connection.readyState;
      }
    }
  });

  it('redacts MongoDB connection credentials in sanitized error messages', () => {
    const redacted = sanitizeMongoMessage(
      'Failed to connect to mongodb+srv://dbuser:supersecret@cluster0.example.mongodb.net/paisapath'
    );
    assert.ok(!redacted.includes('supersecret'));
    assert.ok(!redacted.includes('dbuser'));
    assert.ok(redacted.includes('mongodb+srv://[REDACTED]@cluster0.example.mongodb.net/paisapath'));
  });

  it('parses TRUST_PROXY hop counts safely and strips wildcard CORS entries', () => {
    assert.equal(parseTrustProxy(undefined), false);
    assert.equal(parseTrustProxy('0'), false);
    assert.equal(parseTrustProxy('false'), false);
    assert.equal(parseTrustProxy('true'), 1);
    assert.equal(parseTrustProxy('1'), 1);
    assert.equal(parseTrustProxy('2'), 2);
    assert.equal(parseTrustProxy('99'), false);
    assert.equal(parseTrustProxy('invalid'), false);

    const prevClientUrl = process.env.CLIENT_URL;
    try {
      process.env.CLIENT_URL = '*, https://app.paisapath.example/ , ';
      assert.deepEqual(getAllowedOrigins(), ['https://app.paisapath.example']);

      process.env.NODE_ENV = 'production';
      delete process.env.CLIENT_URL;
      assert.deepEqual(getAllowedOrigins(), []);
    } finally {
      if (prevClientUrl === undefined) delete process.env.CLIENT_URL;
      else process.env.CLIENT_URL = prevClientUrl;
    }
  });

  it('supports optional transaction pagination while preserving backward compatibility', async () => {
    // Unpaginated default returns all 5
    const all = await invokeApp(app, {
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(all.status, 200);
    assert.equal(all.body.count, 5);
    assert.equal(all.body.pagination, undefined);

    // Paginated page 2, limit 2 returns 2 items with metadata
    const page2 = await invokeApp(app, {
      url: '/api/transactions?page=2&limit=2',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(page2.status, 200);
    assert.equal(page2.body.count, 2);
    assert.deepEqual(page2.body.pagination, {
      page: 2,
      limit: 2,
      total: 5,
      totalPages: 3,
    });

    // Invalid pagination bounds -> 400
    assert.equal(
      (
        await invokeApp(app, {
          url: '/api/transactions?page=0&limit=10',
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status,
      400
    );
    assert.equal(
      (
        await invokeApp(app, {
          url: '/api/transactions?page=1&limit=500',
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status,
      400
    );
  });
});
