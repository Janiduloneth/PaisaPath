import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import Transaction from '../models/Transaction.js';
import {
  loginEmailRateLimiter,
  loginRateLimiter,
  logoutAllRateLimiter,
  passwordChangeRateLimiter,
  registerRateLimiter,
} from '../middleware/rateLimitMiddleware.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Authentication & JWT Protected Route Access', () => {
  let prevJwtSecret;
  let restoreUser;
  let restoreTx;
  let users;

  beforeEach(() => {
    prevJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    loginRateLimiter.reset();
    loginEmailRateLimiter.reset();
    logoutAllRateLimiter.reset();
    passwordChangeRateLimiter.reset();
    registerRateLimiter.reset();

    users = [];

    restoreUser = stubProperties(User, {
      findOne(query) {
        const found = users.find((u) => u.email === query.email) || null;
        const promise = Promise.resolve(found);
        promise.select = async () => found;
        return promise;
      },
      findById(id) {
        const found = users.find((u) => String(u._id) === String(id)) || null;
        return {
          select: async (projection) => {
            if (!found) return null;
            if (projection === '-password') {
              const safe = { ...found };
              delete safe.password;
              return safe;
            }
            return found;
          },
        };
      },
      async create(doc) {
        if (users.some((u) => u.email === doc.email)) {
          const dupErr = new Error('E11000 duplicate key');
          dupErr.code = 11000;
          throw dupErr;
        }
        const created = {
          _id: new mongoose.Types.ObjectId(),
          tokenVersion: 0,
          ...doc,
        };
        users.push(created);
        return created;
      },
      async findOneAndUpdate(query, update) {
        const idx = users.findIndex(
          (u) =>
            String(u._id) === String(query._id) &&
            (query.tokenVersion === undefined ||
              (Number(u.tokenVersion) || 0) === query.tokenVersion)
        );
        if (idx === -1) return null;
        if (update?.$set) {
          users[idx] = { ...users[idx], ...update.$set };
        }
        if (update?.$inc) {
          for (const [k, delta] of Object.entries(update.$inc)) {
            users[idx][k] = (Number(users[idx][k]) || 0) + Number(delta);
          }
        }
        return users[idx];
      },
      async findByIdAndUpdate(id, update) {
        const idx = users.findIndex((u) => String(u._id) === String(id));
        if (idx === -1) return null;
        if (update?.$set) {
          users[idx] = { ...users[idx], ...update.$set };
        }
        if (update?.$inc) {
          for (const [k, delta] of Object.entries(update.$inc)) {
            users[idx][k] = (Number(users[idx][k]) || 0) + Number(delta);
          }
        }
        return users[idx];
      },
    });

    restoreTx = stubProperties(Transaction, {
      find() {
        return { sort: async () => [] };
      },
    });
  });

  afterEach(() => {
    restoreUser();
    restoreTx();
    loginRateLimiter.reset();
    loginEmailRateLimiter.reset();
    logoutAllRateLimiter.reset();
    passwordChangeRateLimiter.reset();
    registerRateLimiter.reset();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('rejects malformed registration bodies, NoSQL operator payloads, and weak passwords', async () => {
    for (const body of [
      {},
      { name: 'Alice', email: { $ne: '' }, password: 'Password123!' },
      { name: 'Alice', email: 'bad-email', password: 'Password123!' },
      { name: 'Alice', email: 'alice@example.com', password: 'short' },
      { name: 'Alice', email: 'alice@example.com', password: '        ' },
      { name: 'Alice', email: 'alice@example.com', password: '12345678' },
      { name: 'Alice', email: 'alice@example.com', password: 'onlyletters' },
    ]) {
      registerRateLimiter.reset();
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/auth/register',
        body,
      });
      assert.equal(res.status, 400);
      assert.equal(res.body.success, false);
    }
  });

  it('registers a user, normalizes email, blocks duplicates (409), and never returns password', async () => {
    const reg = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: '  Alice Test  ',
        email: '  ALICE@Example.COM  ',
        password: 'StrongPassword123!',
      },
    });

    assert.equal(reg.status, 201);
    assert.equal(reg.body.success, true);
    assert.equal(reg.body.user.name, 'Alice Test');
    assert.equal(reg.body.user.email, 'alice@example.com');
    assert.equal(reg.body.user.password, undefined);
    assert.ok(reg.body.token);

    // Duplicate email -> 409
    const dup = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: 'Alice Two',
        email: 'alice@example.com',
        password: 'StrongPassword123!',
      },
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.success, false);
  });

  it('handles login validation, wrong password (401), and valid login (200)', async () => {
    await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: 'Bob Test',
        email: 'bob@example.com',
        password: 'StrongPassword123!',
      },
    });

    // NoSQL operator injection -> 400
    const noSql = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: { $ne: '' }, password: { $ne: '' } },
    });
    assert.equal(noSql.status, 400);

    // Wrong password -> 401
    const wrongPw = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'bob@example.com', password: 'WrongPassword!' },
    });
    assert.equal(wrongPw.status, 401);
    assert.equal(wrongPw.body.message, 'Invalid email or password.');

    // Valid login with mixed-case email -> 200
    const ok = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: '  BOB@Example.com ', password: 'StrongPassword123!' },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.success, true);
    assert.equal(ok.body.user.email, 'bob@example.com');
    assert.equal(ok.body.user.password, undefined);
    assert.ok(ok.body.token);
  });

  it('protects /api/transactions and /api/savings-goals against missing, malformed, expired, and wrong-secret JWTs', async () => {
    const reg = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: 'Carol',
        email: 'carol@example.com',
        password: 'StrongPassword123!',
      },
    });
    const validToken = reg.body.token;
    const userId = reg.body.user.id;

    // Missing Authorization header -> 401
    assert.equal((await invokeApp(app, { url: '/api/transactions' })).status, 401);
    assert.equal((await invokeApp(app, { url: '/api/savings-goals' })).status, 401);

    // Malformed Bearer header -> 401
    assert.equal(
      (
        await invokeApp(app, {
          url: '/api/transactions',
          headers: { Authorization: 'Bearer token extra' },
        })
      ).status,
      401
    );

    // Wrong secret -> 401
    const wrongSecretToken = jwt.sign({ id: userId }, 'different-secret', {
      algorithm: 'HS256',
    });
    assert.equal(
      (
        await invokeApp(app, {
          url: '/api/transactions',
          headers: { Authorization: `Bearer ${wrongSecretToken}` },
        })
      ).status,
      401
    );

    // Expired token -> 401
    const expiredToken = jwt.sign({ id: userId }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
      expiresIn: -10,
    });
    assert.equal(
      (
        await invokeApp(app, {
          url: '/api/transactions',
          headers: { Authorization: `Bearer ${expiredToken}` },
        })
      ).status,
      401
    );

    // Invalid ObjectId claim -> 401
    const badIdToken = jwt.sign({ id: 'not-an-objectid' }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
    });
    assert.equal(
      (
        await invokeApp(app, {
          url: '/api/transactions',
          headers: { Authorization: `Bearer ${badIdToken}` },
        })
      ).status,
      401
    );

    // Valid token -> 200
    const allowed = await invokeApp(app, {
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${validToken}` },
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.success, true);

    // Missing JWT_SECRET -> 500 without leaking secret details
    delete process.env.JWT_SECRET;
    const misconfigured = await invokeApp(app, {
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${validToken}` },
    });
    assert.equal(misconfigured.status, 500);
    assert.equal(misconfigured.body.success, false);
  });

  it('supports password change and logout-all session revocation via tokenVersion and returns 503 on transient DB failure', async () => {
    const reg = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: 'Dana',
        email: 'dana@example.com',
        password: 'InitialPass123!',
      },
    });
    assert.equal(reg.status, 201);
    const oldToken = reg.body.token;

    // Change password with wrong current password -> 401
    const badChange = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { Authorization: `Bearer ${oldToken}` },
      body: {
        currentPassword: 'WrongPass123!',
        newPassword: 'UpdatedPass456!',
      },
    });
    assert.equal(badChange.status, 401);

    // Valid password change -> 200 with fresh token; old token is revoked
    const okChange = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { Authorization: `Bearer ${oldToken}` },
      body: {
        currentPassword: 'InitialPass123!',
        newPassword: 'UpdatedPass456!',
      },
    });
    assert.equal(okChange.status, 200);
    assert.ok(okChange.body.token);
    assert.notEqual(okChange.body.token, oldToken);

    const revokedAttempt = await invokeApp(app, {
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${oldToken}` },
    });
    assert.equal(revokedAttempt.status, 401);
    assert.match(revokedAttempt.body.message, /revoked/i);

    // Fresh token works
    const freshAttempt = await invokeApp(app, {
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${okChange.body.token}` },
    });
    assert.equal(freshAttempt.status, 200);

    // Logout all devices invalidates the fresh token too
    const logoutAll = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/logout-all',
      headers: { Authorization: `Bearer ${okChange.body.token}` },
    });
    assert.equal(logoutAll.status, 200);

    const afterLogoutAll = await invokeApp(app, {
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${okChange.body.token}` },
    });
    assert.equal(afterLogoutAll.status, 401);

    // Transient DB error during auth lookup -> 503 (not 401)
    const restoreDbErr = stubProperties(User, {
      findById() {
        return {
          select: async () => {
            throw new Error('Transient MongoDB network blip');
          },
        };
      },
    });
    try {
      const dbDown = await invokeApp(app, {
        url: '/api/transactions',
        headers: { Authorization: `Bearer ${okChange.body.token}` },
      });
      assert.equal(dbDown.status, 503);
      assert.equal(dbDown.body.success, false);
    } finally {
      restoreDbErr();
    }
  });
});
