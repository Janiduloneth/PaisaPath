import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';

import app from '../app.js';
import User from '../models/User.js';
import Transaction from '../models/Transaction.js';
import SavingsGoal from '../models/SavingsGoal.js';
import DebtAccount from '../models/DebtAccount.js';
import SavingsPlan from '../models/SavingsPlan.js';
import BillSubscription from '../models/BillSubscription.js';
import Account from '../models/Account.js';
import AccountTransfer from '../models/AccountTransfer.js';
import Budget from '../models/Budget.js';
import Notification from '../models/Notification.js';
import UserPreference from '../models/UserPreference.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import { parseReminderDays } from '../utils/validation.js';
import { syncAllNotificationsForUser } from '../services/notificationSyncService.js';
import {
  loginRateLimiter,
  loginEmailRateLimiter,
} from '../middleware/rateLimitMiddleware.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'phase3-audit-remediation-test-secret-32chars';

describe('Phase 3 Final Audit Remediation — Regression Suite', () => {
  let prevJwtSecret;
  let userId;
  let token;
  let restoreUser;

  beforeEach(() => {
    prevJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    userId = new mongoose.Types.ObjectId();
    token = jwt.sign({ id: String(userId), tv: 0 }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
      issuer: 'paisapath-api',
      audience: 'paisapath-client',
    });

    restoreUser = stubProperties(User, {
      findById(id) {
        const u =
          String(id) === String(userId)
            ? {
                _id: userId,
                name: 'Audit User',
                email: 'audit@example.com',
                tokenVersion: 0,
              }
            : null;
        return {
          select: async () => u,
          lean: async () => u,
        };
      },
    });
  });

  afterEach(() => {
    restoreUser();
    loginRateLimiter.reset();
    loginEmailRateLimiter.reset();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('rejects sub-cent amounts (< 0.01) across monetary endpoints and tiny investment quantities (< 0.000001)', async () => {
    const fakeId = String(new mongoose.Types.ObjectId());
    const fakeId2 = String(new mongoose.Types.ObjectId());

    const checks = [
      {
        method: 'POST',
        url: '/api/transactions',
        body: { name: 'Micro', amount: 0.004, category: 'Food', type: 'expense' },
      },
      {
        method: 'POST',
        url: `/api/savings-goals/${fakeId}/add-money`,
        body: { amount: 0.004 },
      },
      {
        method: 'PATCH',
        url: `/api/debts/${fakeId}/payment`,
        body: { amount: 0.004 },
      },
      {
        method: 'POST',
        url: `/api/savings-plans/${fakeId}/record-contribution`,
        body: { amount: 0.004 },
      },
      {
        method: 'POST',
        url: '/api/accounts/transfer',
        body: { fromAccountId: fakeId, toAccountId: fakeId2, amount: 0.004 },
      },
      {
        method: 'POST',
        url: '/api/bills',
        body: {
          name: 'Micro Bill',
          kind: 'bill',
          amount: 0.004,
          category: 'Bills',
          billingFrequency: 'monthly',
          dueDate: '2026-12-25',
        },
      },
      {
        method: 'POST',
        url: '/api/investments',
        body: {
          name: 'Micro Share',
          assetClass: 'stock',
          quantity: 0.0000001,
          averageCost: 100,
          currency: 'LKR',
        },
      },
    ];

    for (const reqSpec of checks) {
      const res = await invokeApp(app, {
        ...reqSpec,
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(
        res.status,
        400,
        `Expected 400 for ${reqSpec.method} ${reqSpec.url}, got ${res.status}: ${res.body?.message}`
      );
    }
  });

  it('rejects Idempotency-Key with recordTransaction=false on markBillPaid and returns 409 on duplicate one_time retry', async () => {
    const billId = new mongoose.Types.ObjectId();

    const rejected = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/bills/${billId}/pay`,
      headers: {
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': 'bill-idem-1',
      },
      body: { recordTransaction: false },
    });
    assert.equal(rejected.status, 400);
    assert.match(rejected.body.message, /recordTransaction/i);

    const restoreBill = stubProperties(BillSubscription, {
      async findOne() {
        return {
          _id: billId,
          user: userId,
          billingFrequency: 'one_time',
          status: 'paid',
          dueDate: '2026-12-20',
          paidCount: 1,
        };
      },
    });
    const restoreTx = stubProperties(Transaction, {
      async findOne() {
        return {
          _id: new mongoose.Types.ObjectId(),
          user: userId,
          billSubscription: billId,
          billPaymentKey: 'idem:bill-idem-dup',
        };
      },
    });

    try {
      const dupRes = await invokeApp(app, {
        method: 'PATCH',
        url: `/api/bills/${billId}/pay`,
        headers: {
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': 'bill-idem-dup',
        },
        body: { recordTransaction: true },
      });
      assert.equal(dupRes.status, 409);
      assert.equal(dupRes.body.duplicate, true);
    } finally {
      restoreBill();
      restoreTx();
    }
  });

  it('rejects account transfers whose convertedAmount exceeds MAX_AMOUNT', async () => {
    const acc1 = new mongoose.Types.ObjectId();
    const acc2 = new mongoose.Types.ObjectId();
    const restoreAcc = stubProperties(Account, {
      async findOne(query) {
        if (String(query._id) === String(acc1)) {
          return { _id: acc1, user: userId, currency: 'USD', balance: 5_000_000_000 };
        }
        if (String(query._id) === String(acc2)) {
          return { _id: acc2, user: userId, currency: 'LKR', balance: 0 };
        }
        return null;
      },
    });
    const restoreTrf = stubProperties(AccountTransfer, {
      async findOne() {
        return null;
      },
    });

    try {
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts/transfer',
        headers: { Authorization: `Bearer ${token}` },
        body: {
          fromAccountId: String(acc1),
          toAccountId: String(acc2),
          amount: 5_000_000_000,
          exchangeRate: 300,
        },
      });
      assert.equal(res.status, 400);
      assert.match(res.body.message, /maximum allowed limit/i);
    } finally {
      restoreAcc();
      restoreTrf();
    }
  });

  it('rejects changePassword with 401 when tokenVersion changed concurrently (logout-all TOCTOU)', async () => {
    const hash = await bcrypt.hash('OldPass123!', 4);
    const restoreAuthUser = stubProperties(User, {
      findById(id) {
        const u =
          String(id) === String(userId)
            ? {
                _id: userId,
                name: 'Audit User',
                email: 'audit@example.com',
                password: hash,
                tokenVersion: 0,
              }
            : null;
        return {
          select: async () => u,
          lean: async () => u,
        };
      },
      async findOneAndUpdate() {
        // Simulate concurrent logout-all incrementing tokenVersion before update commits
        return null;
      },
    });

    try {
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/auth/change-password',
        headers: { Authorization: `Bearer ${token}` },
        body: {
          currentPassword: 'OldPass123!',
          newPassword: 'NewStrongPass456!',
        },
      });
      assert.equal(res.status, 401);
      assert.match(res.body.message, /revoked/i);
    } finally {
      restoreAuthUser();
    }
  });

  it('exposes RateLimit-* headers via CORS and preserves stricter RateLimit-Remaining across chained login limiters', async () => {
    const corsRes = await invokeApp(app, {
      method: 'OPTIONS',
      url: '/api/auth/login',
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Method': 'POST',
      },
    });
    assert.equal(corsRes.status, 204);
    const exposed = String(corsRes.headers['access-control-expose-headers'] || '');
    assert.match(exposed, /RateLimit-Remaining/i);
    assert.match(exposed, /Retry-After/i);

    const restoreLoginUser = stubProperties(User, {
      findOne() {
        return { select: async () => null };
      },
    });

    try {
      // Exhaust 8 of 10 IP-level login attempts with one email, then switch email
      for (let i = 0; i < 8; i += 1) {
        await invokeApp(app, {
          method: 'POST',
          url: '/api/auth/login',
          ip: '203.0.113.55',
          body: { email: 'first@example.com', password: 'WrongPassword1!' },
        });
      }
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/auth/login',
        ip: '203.0.113.55',
        body: { email: 'second@example.com', password: 'WrongPassword1!' },
      });
      assert.equal(res.status, 401);
      assert.equal(res.headers['ratelimit-limit'], '10');
      assert.equal(res.headers['ratelimit-remaining'], '1');
    } finally {
      restoreLoginUser();
    }
  });

  it('strips CR/LF from sanitizeLogMessage and handles whitespace in parseReminderDays', () => {
    const sanitized = sanitizeLogMessage('Line1\r\nFakeLog: admin@example.com');
    assert.equal(sanitized.includes('\n'), false);
    assert.equal(sanitized.includes('\r'), false);
    assert.equal(sanitized.includes('[REDACTED_EMAIL]'), true);

    assert.deepEqual(parseReminderDays('   ', { defaultValue: 3 }), { value: 3 });
  });

  it('degrades gracefully in syncAllNotificationsForUser when an optional collection fails', async () => {
    const restorePref = stubProperties(UserPreference, {
      findOne: () => ({ select: () => ({ lean: async () => null }) }),
    });
    const restoreBudget = stubProperties(Budget, {
      find: () => ({ select: () => ({ lean: async () => [] }) }),
    });
    const restoreGoal = stubProperties(SavingsGoal, {
      find: () => ({
        select: () => ({
          lean: async () => {
            throw new Error('Transient SavingsGoal read error');
          },
        }),
      }),
    });
    const restoreBill = stubProperties(BillSubscription, {
      find: () => ({ select: () => ({ lean: async () => [] }) }),
    });
    const restoreNotif = stubProperties(Notification, {
      find: () => ({ sort: () => ({ lean: async () => [] }) }),
    });

    try {
      const result = await syncAllNotificationsForUser(userId);
      assert.ok(result);
      assert.deepEqual(result.goalSummary, { createdCount: 0, removedCount: 0 });
    } finally {
      restorePref();
      restoreBudget();
      restoreGoal();
      restoreBill();
      restoreNotif();
    }
  });
});
