import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import DebtAccount from '../models/DebtAccount.js';
import SavingsGoal from '../models/SavingsGoal.js';
import SavingsPlan from '../models/SavingsPlan.js';
import RecurringTransaction from '../models/RecurringTransaction.js';
import Transaction from '../models/Transaction.js';
import Account from '../models/Account.js';
import AccountTransfer from '../models/AccountTransfer.js';
import { JWT_AUDIENCE, JWT_ISSUER } from '../controllers/authController.js';
import { computeFinancialIntelligence } from '../controllers/financialIntelligenceController.js';
import { processDueRecurringTransactions } from '../services/recurringTransactionService.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import {
  createRateLimiter,
  financialMutationRateLimiter,
  heavyAnalyticsRateLimiter,
  loginEmailRateLimiter,
  loginRateLimiter,
  logoutAllRateLimiter,
  normalizeClientIp,
} from '../middleware/rateLimitMiddleware.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Stage 3A — Log Sanitization, IPv6 Rate Limiting & Prototype/Validation Safety', () => {
  it('sanitizes MongoDB credentials, Bearer tokens, JWTs, and email addresses from logs', () => {
    const syntheticJwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJpZCI6IjEyMyJ9', 'signaturePart123'].join('.');
    const raw =
      `E11000 dup key { email: "alice.smith@example.com" } via mongodb+srv://dbuser:s3cr3tPass@cluster.example/app with Bearer tok_abc123 and ${syntheticJwt}`;
    const clean = sanitizeLogMessage(new Error(raw));

    assert.doesNotMatch(clean, /dbuser:s3cr3tPass/);
    assert.doesNotMatch(clean, /alice\.smith@example\.com/);
    assert.doesNotMatch(clean, /tok_abc123/);
    assert.doesNotMatch(clean, /signaturePart123/);
    assert.match(clean, /mongodb\+srv:\/\/\[REDACTED\]@/);
    assert.match(clean, /Bearer \[REDACTED\]/);
    assert.match(clean, /\[REDACTED_JWT\]/);
    assert.match(clean, /\[REDACTED_EMAIL\]/);
  });

  it('normalizes IPv4-mapped IPv6 and masks IPv6 /64 subnets so host-bit rotation cannot bypass rate limits', () => {
    assert.equal(normalizeClientIp('::ffff:203.0.113.5'), '203.0.113.5');
    assert.equal(normalizeClientIp('::FFFF:198.51.100.7'), '198.51.100.7');
    assert.equal(normalizeClientIp('::1'), '::1');
    assert.equal(
      normalizeClientIp('2001:db8:abcd:0012:0000:0000:0000:0001'),
      '2001:db8:abcd:12::/64'
    );
    assert.equal(
      normalizeClientIp('2001:db8:abcd:12:ffff:9999:8888:7777'),
      '2001:db8:abcd:12::/64'
    );

    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2, keyPrefix: 'ipv6-test' });
    const makeRes = () => {
      const headers = {};
      return {
        statusCode: 200,
        body: null,
        setHeader(k, v) {
          headers[k] = v;
        },
        status(code) {
          this.statusCode = code;
          return this;
        },
        json(payload) {
          this.body = payload;
          return this;
        },
      };
    };

    let nextCalls = 0;
    const ips = [
      '2001:db8:abcd:12::1',
      '2001:db8:abcd:12:aaaa:bbbb:cccc:dddd',
      '2001:db8:abcd:12:ffff:1111:2222:3333',
    ];
    const results = ips.map((ip) => {
      const res = makeRes();
      limiter({ ip }, res, () => {
        nextCalls += 1;
      });
      return res;
    });

    assert.equal(nextCalls, 2);
    assert.equal(results[2].statusCode, 429);
  });

  it('handles prototype-property category names safely in computeFinancialIntelligence', () => {
    const txs = [
      { _id: new mongoose.Types.ObjectId(), name: 'A', amount: 1200, category: 'toString', type: 'expense', date: new Date('2026-06-10T06:00:00.000Z') },
      { _id: new mongoose.Types.ObjectId(), name: 'B', amount: 800, category: 'constructor', type: 'expense', date: new Date('2026-06-11T06:00:00.000Z') },
      { _id: new mongoose.Types.ObjectId(), name: 'C', amount: 500, category: '__proto__', type: 'expense', date: new Date('2026-06-12T06:00:00.000Z') },
      { _id: new mongoose.Types.ObjectId(), name: 'D', amount: 300, category: 'valueOf', type: 'expense', date: new Date('2026-06-13T06:00:00.000Z') },
    ];

    const report = computeFinancialIntelligence({ transactions: txs, todayKey: '2026-06-15' });
    const byCat = new Map(report.categoryTrends.map((c) => [c.category, c.currentAmount]));

    assert.equal(byCat.get('toString'), 1200);
    assert.equal(byCat.get('constructor'), 800);
    assert.equal(byCat.get('__proto__'), 500);
    assert.equal(byCat.get('valueOf'), 300);
    assert.equal(({}).polluted, undefined);
  });
});

describe('Stage 3A — JWT iss/aud, Atomic tokenVersion, Per-Email Login Throttle & Validation', () => {
  let prevJwtSecret;
  let prevRequireIssAud;
  let userAId;
  let userBId;
  let tokenA;
  let tokenB;
  let users;
  let updateCalls;
  let restoreUser;

  beforeEach(() => {
    prevJwtSecret = process.env.JWT_SECRET;
    prevRequireIssAud = process.env.JWT_REQUIRE_ISS_AUD;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    delete process.env.JWT_REQUIRE_ISS_AUD;

    userAId = new mongoose.Types.ObjectId();
    userBId = new mongoose.Types.ObjectId();
    tokenA = jwt.sign({ id: String(userAId), tv: 0 }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    tokenB = jwt.sign({ id: String(userBId), tv: 0 }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });

    users = [
      { _id: userAId, name: 'Alice', email: 'alice@example.com', tokenVersion: 0 },
      { _id: userBId, name: 'Bob', email: 'bob@example.com', tokenVersion: 0 },
    ];
    updateCalls = [];

    restoreUser = stubProperties(User, {
      findOne(query) {
        const found = users.find((u) => u.email === query.email) || null;
        return { select: async () => found };
      },
      findById(id) {
        const found = users.find((u) => String(u._id) === String(id)) || null;
        return { select: async () => found };
      },
      async findOneAndUpdate(query, update) {
        updateCalls.push({ id: String(query._id), query, update });
        const idx = users.findIndex(
          (u) =>
            String(u._id) === String(query._id) &&
            (query.tokenVersion === undefined ||
              (Number(u.tokenVersion) || 0) === query.tokenVersion)
        );
        if (idx === -1) return null;
        if (update?.$set) Object.assign(users[idx], update.$set);
        if (update?.$inc) {
          for (const [k, d] of Object.entries(update.$inc)) {
            users[idx][k] = (Number(users[idx][k]) || 0) + Number(d);
          }
        }
        return users[idx];
      },
      async findByIdAndUpdate(id, update) {
        updateCalls.push({ id: String(id), update });
        const idx = users.findIndex((u) => String(u._id) === String(id));
        if (idx === -1) return null;
        if (update?.$set) Object.assign(users[idx], update.$set);
        if (update?.$inc) {
          for (const [k, d] of Object.entries(update.$inc)) {
            users[idx][k] = (Number(users[idx][k]) || 0) + Number(d);
          }
        }
        return users[idx];
      },
    });
  });

  afterEach(() => {
    restoreUser();
    loginRateLimiter.reset();
    loginEmailRateLimiter.reset();
    logoutAllRateLimiter.reset();
    heavyAnalyticsRateLimiter.reset();
    financialMutationRateLimiter.reset();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevRequireIssAud === undefined) delete process.env.JWT_REQUIRE_ISS_AUD;
    else process.env.JWT_REQUIRE_ISS_AUD = prevRequireIssAud;
  });

  it('validates JWT iss/aud claims backward-compatibly and uses atomic $inc on logout-all', async () => {
    const restoreTx = stubProperties(Transaction, {
      find() {
        return { sort: async () => [] };
      },
    });

    try {
      // Legacy token without iss/aud remains valid by default
      const legacyToken = jwt.sign({ id: String(userAId), tv: 0 }, TEST_JWT_SECRET, {
        algorithm: 'HS256',
      });
      const legacyRes = await invokeApp(app, {
        url: '/api/transactions',
        headers: { Authorization: `Bearer ${legacyToken}` },
      });
      assert.equal(legacyRes.status, 200);
      assert.equal(legacyRes.headers['cross-origin-opener-policy'], 'same-origin');

      // Wrong issuer -> immediately rejected (401)
      const wrongIss = jwt.sign({ id: String(userAId), tv: 0 }, TEST_JWT_SECRET, {
        algorithm: 'HS256',
        issuer: 'evil-issuer',
        audience: JWT_AUDIENCE,
      });
      assert.equal(
        (
          await invokeApp(app, {
            url: '/api/transactions',
            headers: { Authorization: `Bearer ${wrongIss}` },
          })
        ).status,
        401
      );

      // Wrong audience -> immediately rejected (401)
      const wrongAud = jwt.sign({ id: String(userAId), tv: 0 }, TEST_JWT_SECRET, {
        algorithm: 'HS256',
        issuer: JWT_ISSUER,
        audience: 'other-service',
      });
      assert.equal(
        (
          await invokeApp(app, {
            url: '/api/transactions',
            headers: { Authorization: `Bearer ${wrongAud}` },
          })
        ).status,
        401
      );

      // Strict mode rejects legacy tokens missing iss/aud
      process.env.JWT_REQUIRE_ISS_AUD = 'true';
      assert.equal(
        (
          await invokeApp(app, {
            url: '/api/transactions',
            headers: { Authorization: `Bearer ${legacyToken}` },
          })
        ).status,
        401
      );
      assert.equal(
        (
          await invokeApp(app, {
            url: '/api/transactions',
            headers: { Authorization: `Bearer ${tokenA}` },
          })
        ).status,
        200
      );

      // logout-all uses atomic $inc: { tokenVersion: 1 }
      const logoutAllRes = await invokeApp(app, {
        method: 'POST',
        url: '/api/auth/logout-all',
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      assert.equal(logoutAllRes.status, 200);
      assert.equal(updateCalls.length, 1);
      assert.deepEqual(updateCalls[0].update, { $inc: { tokenVersion: 1 } });
      assert.equal(users[0].tokenVersion, 1);
    } finally {
      restoreTx();
    }
  });

  it('throttles repeated logins per email across distinct IPs without leaking account existence', async () => {
    const prevMax = process.env.LOGIN_EMAIL_RATE_LIMIT_MAX;
    process.env.LOGIN_EMAIL_RATE_LIMIT_MAX = '2';

    try {
      const targetEmail = 'nonexistent.target@example.com';
      const r1 = await invokeApp(app, {
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: '198.51.100.1',
        body: { email: targetEmail, password: 'WrongPassword123' },
      });
      const r2 = await invokeApp(app, {
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: '198.51.100.2',
        body: { email: targetEmail, password: 'WrongPassword123' },
      });
      const r3 = await invokeApp(app, {
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: '198.51.100.3',
        body: { email: targetEmail, password: 'WrongPassword123' },
      });

      assert.equal(r1.status, 401);
      assert.equal(r2.status, 401);
      assert.equal(r3.status, 429);
      assert.equal(r3.body.message, 'Too many login attempts. Please try again later.');
    } finally {
      if (prevMax === undefined) delete process.env.LOGIN_EMAIL_RATE_LIMIT_MAX;
      else process.env.LOGIN_EMAIL_RATE_LIMIT_MAX = prevMax;
    }
  });

  it('enforces strict dueDayOfMonth and AI recommendation ID validation', async () => {
    for (const badDueDay of [true, false, [15], { $gt: 1 }, 0, 32, 12.5]) {
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/debts',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: {
          name: 'Card',
          principalBalance: 5000,
          interestRate: 18,
          dueDayOfMonth: badDueDay,
        },
      });
      assert.equal(res.status, 400);
    }

    for (const badRecId of ['bad id!', 'rec$ne', encodeURIComponent('a<script>')]) {
      const res = await invokeApp(app, {
        method: 'POST',
        url: `/api/ai/recommendations/${badRecId}/dismiss`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      assert.equal(res.status, 400);
    }
  });

  it('hardens debt payment, savings plan contribution, savings goal add-money, transfer 409, and recurring sync safety', async () => {
    const debtId = new mongoose.Types.ObjectId();
    const goalId = new mongoose.Types.ObjectId();
    const planId = new mongoose.Types.ObjectId();

    const debtDoc = {
      _id: debtId,
      user: userAId,
      name: 'Personal Loan',
      lender: 'Bank',
      debtType: 'personal_loan',
      principalBalance: 10000,
      interestRate: 12,
      minimumPayment: 2000,
      extraPayment: 0,
      status: 'active',
    };
    const goalDoc = {
      _id: goalId,
      user: userAId,
      name: 'House Fund',
      targetAmount: 10000,
      savedAmount: 2000,
      category: 'Housing',
    };
    const planDoc = {
      _id: planId,
      user: userAId,
      goal: goalId,
      name: 'Monthly Plan',
      contributionAmount: 1500,
      frequency: 'monthly',
      startDate: '2026-01-01',
      nextContributionDate: '2026-06-01',
      contributionsCount: 0,
      status: 'active',
    };
    const txStore = [];
    let failTxCreate = true;
    let failPlanUpdate = false;

    const matches = (doc, q) =>
      Object.entries(q).every(([k, v]) => String(doc[k]) === String(v));

    const restoreDebt = stubProperties(DebtAccount, {
      async findOne(q) {
        return matches(debtDoc, q) ? { ...debtDoc } : null;
      },
      async findOneAndUpdate(q, u) {
        if (!matches(debtDoc, q)) return null;
        Object.assign(debtDoc, u.$set);
        return { ...debtDoc };
      },
    });
    const restoreGoal = stubProperties(SavingsGoal, {
      async findOne(q) {
        return matches(goalDoc, q) ? { ...goalDoc } : null;
      },
      async findOneAndUpdate(q, u) {
        if (!matches(goalDoc, q)) return null;
        Object.assign(goalDoc, u.$set);
        return { ...goalDoc };
      },
    });
    const restorePlan = stubProperties(SavingsPlan, {
      async findOne(q) {
        return matches(planDoc, q) ? { ...planDoc } : null;
      },
      async findOneAndUpdate(q, u) {
        if (failPlanUpdate || !matches(planDoc, q)) return null;
        Object.assign(planDoc, u.$set);
        return { ...planDoc };
      },
    });
    const restoreTx = stubProperties(Transaction, {
      async find() {
        return txStore;
      },
      async findOne(q) {
        return txStore.find((t) => matches(t, q)) || null;
      },
      async create(doc) {
        if (failTxCreate) throw new Error('Simulated DB write failure');
        const created = { _id: new mongoose.Types.ObjectId(), ...doc };
        txStore.push(created);
        return created;
      },
      async findOneAndDelete(q) {
        const idx = txStore.findIndex((t) => matches(t, q));
        if (idx === -1) return null;
        return txStore.splice(idx, 1)[0];
      },
    });

    try {
      // 1. Debt payment: Transaction.create fails -> 500 & debt balance rolled back to 10000
      const failDebtPay = await invokeApp(app, {
        method: 'PATCH',
        url: `/api/debts/${debtId}/payment`,
        headers: { Authorization: `Bearer ${tokenA}`, 'Idempotency-Key': 'debt-k1' },
        body: { amount: 2500 },
      });
      assert.equal(failDebtPay.status, 500);
      assert.equal(debtDoc.principalBalance, 10000);
      assert.equal(txStore.length, 0);

      // 2. Debt payment succeeds, replay with same Idempotency-Key returns 409, User B IDOR returns 404
      failTxCreate = false;
      const okDebtPay = await invokeApp(app, {
        method: 'PATCH',
        url: `/api/debts/${debtId}/payment`,
        headers: { Authorization: `Bearer ${tokenA}`, 'Idempotency-Key': 'debt-k1' },
        body: { amount: 2500 },
      });
      assert.equal(okDebtPay.status, 200);
      assert.equal(debtDoc.principalBalance, 7500);
      assert.equal(txStore.length, 1);

      const dupDebtPay = await invokeApp(app, {
        method: 'PATCH',
        url: `/api/debts/${debtId}/payment`,
        headers: { Authorization: `Bearer ${tokenA}`, 'Idempotency-Key': 'debt-k1' },
        body: { amount: 2500 },
      });
      assert.equal(dupDebtPay.status, 409);
      assert.equal(debtDoc.principalBalance, 7500);

      const idorDebtPay = await invokeApp(app, {
        method: 'PATCH',
        url: `/api/debts/${debtId}/payment`,
        headers: { Authorization: `Bearer ${tokenB}` },
        body: { amount: 1000 },
      });
      assert.equal(idorDebtPay.status, 404);

      // 3. Savings plan contribution: step 3 fails -> rolls back BOTH goal balance AND created transaction!
      failPlanUpdate = true;
      const conflictPlan = await invokeApp(app, {
        method: 'POST',
        url: `/api/savings-plans/${planId}/record-contribution`,
        headers: { Authorization: `Bearer ${tokenA}`, 'Idempotency-Key': 'plan-k1' },
        body: { amount: 1500 },
      });
      assert.equal(conflictPlan.status, 409);
      assert.equal(goalDoc.savedAmount, 2000);
      assert.equal(txStore.length, 1); // Only the debt tx exists; saving tx was rolled back!

      // Retry succeeds, duplicate Idempotency-Key returns 409
      failPlanUpdate = false;
      const okPlan = await invokeApp(app, {
        method: 'POST',
        url: `/api/savings-plans/${planId}/record-contribution`,
        headers: { Authorization: `Bearer ${tokenA}`, 'Idempotency-Key': 'plan-k1' },
        body: { amount: 1500 },
      });
      assert.equal(okPlan.status, 200);
      assert.equal(goalDoc.savedAmount, 3500);
      assert.equal(planDoc.contributionsCount, 1);
      assert.equal(txStore.length, 2);

      const dupPlan = await invokeApp(app, {
        method: 'POST',
        url: `/api/savings-plans/${planId}/record-contribution`,
        headers: { Authorization: `Bearer ${tokenA}`, 'Idempotency-Key': 'plan-k1' },
        body: { amount: 1500 },
      });
      assert.equal(dupPlan.status, 409);
      assert.equal(goalDoc.savedAmount, 3500);

      // 4. Atomic Savings Goal Add Money: succeeds, rejects overflow, isolates User B
      const addOk = await invokeApp(app, {
        method: 'POST',
        url: `/api/savings-goals/${goalId}/add-money`,
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { amount: 500 },
      });
      assert.equal(addOk.status, 200);
      assert.equal(goalDoc.savedAmount, 4000);

      const addOverflow = await invokeApp(app, {
        method: 'POST',
        url: `/api/savings-goals/${goalId}/add-money`,
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { amount: 7000 },
      });
      assert.equal(addOverflow.status, 400);
      assert.equal(goalDoc.savedAmount, 4000);

      const idorAdd = await invokeApp(app, {
        method: 'POST',
        url: `/api/savings-goals/${goalId}/add-money`,
        headers: { Authorization: `Bearer ${tokenB}` },
        body: { amount: 100 },
      });
      assert.equal(idorAdd.status, 404);

      // 5. Recurring sync never resurrects a rule that was paused mid-sync
      const ruleId = new mongoose.Types.ObjectId();
      const ruleDoc = {
        _id: ruleId,
        user: userAId,
        name: 'Rent',
        amount: 20000,
        category: 'Housing',
        type: 'expense',
        frequency: 'monthly',
        startDate: '2026-06-01',
        nextRunDate: '2026-06-01',
        lastGeneratedDate: null,
        occurrenceCount: 0,
        status: 'active',
      };
      const restoreRec = stubProperties(RecurringTransaction, {
        async find() {
          // Simulate rule being paused concurrently right after initial active read!
          const snapshot = { ...ruleDoc };
          ruleDoc.status = 'paused';
          return [snapshot];
        },
        async findOneAndUpdate(q, u) {
          if (!matches(ruleDoc, q)) return null;
          if (u.$set) Object.assign(ruleDoc, u.$set);
          return ruleDoc;
        },
      });
      try {
        await processDueRecurringTransactions(userAId, new Date('2026-06-05T06:00:00.000Z'));
        assert.equal(ruleDoc.status, 'paused');
      } finally {
        restoreRec();
      }
    } finally {
      restoreDebt();
      restoreGoal();
      restorePlan();
      restoreTx();
    }
  });

  it('maps transferBetweenAccounts concurrency conflict to 409 instead of 500', async () => {
    const acc1 = new mongoose.Types.ObjectId();
    const acc2 = new mongoose.Types.ObjectId();

    const restoreAcc = stubProperties(Account, {
      async findOne(q) {
        if (String(q._id) === String(acc1)) {
          return { _id: acc1, user: userAId, currency: 'LKR', balance: 5000 };
        }
        if (String(q._id) === String(acc2)) {
          return { _id: acc2, user: userAId, currency: 'LKR', balance: 1000 };
        }
        return null;
      },
      async findOneAndUpdate() {
        // Simulate balance modified concurrently on every attempt
        return null;
      },
    });
    const restoreTxfr = stubProperties(AccountTransfer, {
      async findOne() {
        return null;
      },
    });

    try {
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts/transfer',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { fromAccountId: String(acc1), toAccountId: String(acc2), amount: 500 },
      });
      assert.equal(res.status, 409);
    } finally {
      restoreAcc();
      restoreTxfr();
    }
  });

  it('rejects Idempotency-Key with recordTransaction=false (400) and guards standalone rollbacks against overwriting concurrent writes', async () => {
    const debtId = new mongoose.Types.ObjectId();
    const goalId = new mongoose.Types.ObjectId();
    const planId = new mongoose.Types.ObjectId();

    // 1. Explicit 400 when combining Idempotency-Key with recordTransaction=false
    const badDebt = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/debts/${debtId}/payment`,
      headers: { Authorization: `Bearer ${tokenA}`, 'Idempotency-Key': 'no-tx-key-1' },
      body: { amount: 500, recordTransaction: false },
    });
    assert.equal(badDebt.status, 400);
    assert.match(badDebt.body.message, /recordTransaction/i);

    const badPlan = await invokeApp(app, {
      method: 'POST',
      url: `/api/savings-plans/${planId}/record-contribution`,
      headers: { Authorization: `Bearer ${tokenA}`, 'Idempotency-Key': 'no-tx-key-2' },
      body: { amount: 500, recordTransaction: false },
    });
    assert.equal(badPlan.status, 400);
    assert.match(badPlan.body.message, /recordTransaction/i);

    // 2. Standalone rollback must NOT overwrite a concurrent balance update (logs reconciliation warning instead)
    const debtDoc = {
      _id: debtId,
      user: userAId,
      name: 'Auto Loan',
      lender: 'Bank',
      debtType: 'auto_loan',
      principalBalance: 10000,
      interestRate: 9,
      minimumPayment: 1000,
      extraPayment: 0,
      status: 'active',
    };
    const goalDoc = {
      _id: goalId,
      user: userAId,
      name: 'Emergency',
      targetAmount: 10000,
      savedAmount: 2000,
      category: 'Savings',
    };
    const planDoc = {
      _id: planId,
      user: userAId,
      goal: goalId,
      name: 'Emergency Plan',
      contributionAmount: 1000,
      frequency: 'monthly',
      startDate: '2026-01-01',
      nextContributionDate: '2026-06-01',
      contributionsCount: 0,
      status: 'active',
    };

    const matches = (doc, q) =>
      Object.entries(q).every(([k, v]) => String(doc[k]) === String(v));

    const warnings = [];
    const origWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));

    const restoreDebt = stubProperties(DebtAccount, {
      async findOne(q) {
        return matches(debtDoc, q) ? { ...debtDoc } : null;
      },
      async findOneAndUpdate(q, u) {
        if (!matches(debtDoc, q)) return null;
        Object.assign(debtDoc, u.$set);
        return { ...debtDoc };
      },
    });
    const restoreGoal = stubProperties(SavingsGoal, {
      async findOne(q) {
        return matches(goalDoc, q) ? { ...goalDoc } : null;
      },
      async findOneAndUpdate(q, u) {
        if (!matches(goalDoc, q)) return null;
        Object.assign(goalDoc, u.$set);
        return { ...goalDoc };
      },
    });
    const restorePlan = stubProperties(SavingsPlan, {
      async findOne(q) {
        return matches(planDoc, q) ? { ...planDoc } : null;
      },
      async findOneAndUpdate() {
        // Simulate concurrent deposit changing goalDoc.savedAmount from 3000 -> 4500 before step 3 fails!
        goalDoc.savedAmount = 4500;
        return null;
      },
    });
    const restoreTx = stubProperties(Transaction, {
      async findOne() {
        return null;
      },
      async create(payload) {
        if (payload.debtAccount) {
          // Simulate concurrent payment changing debtDoc.principalBalance from 8000 -> 6000 before Tx fails!
          debtDoc.principalBalance = 6000;
          throw new Error('Simulated standalone debt tx failure');
        }
        return { _id: new mongoose.Types.ObjectId(), ...payload };
      },
      async findOneAndDelete() {
        return null;
      },
    });

    try {
      const debtRes = await invokeApp(app, {
        method: 'PATCH',
        url: `/api/debts/${debtId}/payment`,
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { amount: 2000 },
      });
      assert.equal(debtRes.status, 500);
      // Concurrent payment (6000) MUST NOT be clobbered back to 10000!
      assert.equal(debtDoc.principalBalance, 6000);
      assert.ok(
        warnings.some((w) => w.includes('DEBT PAYMENT ROLLBACK RECONCILIATION WARNING'))
      );

      const planRes = await invokeApp(app, {
        method: 'POST',
        url: `/api/savings-plans/${planId}/record-contribution`,
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { amount: 1000 },
      });
      assert.equal(planRes.status, 409);
      // Concurrent deposit (4500) MUST NOT be clobbered back to 2000!
      assert.equal(goalDoc.savedAmount, 4500);
      assert.ok(
        warnings.some((w) => w.includes('SAVINGS PLAN ROLLBACK RECONCILIATION WARNING'))
      );
    } finally {
      console.warn = origWarn;
      restoreDebt();
      restoreGoal();
      restorePlan();
      restoreTx();
    }
  });

  it('returns structured INVALID_CURRENT_PASSWORD code on wrong change-password attempt', async () => {
    const bcrypt = (await import('bcryptjs')).default;
    const realHash = await bcrypt.hash('CorrectPass123', 4);
    const restoreUser = stubProperties(User, {
      findById(id) {
        const makeResult = (doc) => ({
          select() {
            return Promise.resolve(doc);
          },
          then(resolve, reject) {
            return Promise.resolve(doc).then(resolve, reject);
          },
        });
        if (String(id) === String(userAId)) {
          return makeResult({
            _id: userAId,
            name: 'Alice',
            email: 'alice@example.com',
            password: realHash,
            tokenVersion: 0,
          });
        }
        return makeResult(null);
      },
    });
    try {
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/auth/change-password',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { currentPassword: 'WrongPassword99', newPassword: 'NewPassword456' },
      });
      assert.equal(res.status, 401);
      assert.equal(res.body.code, 'INVALID_CURRENT_PASSWORD');
      assert.match(res.body.message, /current password is incorrect/i);
    } finally {
      restoreUser();
    }
  });

  it('preserves exact occurrenceCount when concurrent recurring syncs split multiple due occurrences', async () => {
    const ruleId = new mongoose.Types.ObjectId();
    const ruleDoc = {
      _id: ruleId,
      user: userAId,
      name: 'Daily Coffee',
      amount: 350,
      category: 'Food',
      type: 'expense',
      frequency: 'daily',
      startDate: '2026-06-01',
      nextRunDate: '2026-06-01',
      lastGeneratedDate: null,
      occurrenceCount: 0,
      status: 'active',
    };
    const txStore = [];
    const uniqueKeys = new Set();

    const matches = (doc, q) =>
      Object.entries(q).every(([k, v]) => String(doc[k]) === String(v));

    let createCallCount = 0;
    const restoreRec = stubProperties(RecurringTransaction, {
      async find() {
        return [{ ...ruleDoc }];
      },
      async findOneAndUpdate(q, u) {
        if (!matches(ruleDoc, q)) return null;
        if (u?.$set) Object.assign(ruleDoc, u.$set);
        if (u?.$inc) {
          for (const [k, delta] of Object.entries(u.$inc)) {
            ruleDoc[k] = (Number(ruleDoc[k]) || 0) + Number(delta);
          }
        }
        return { ...ruleDoc };
      },
    });
    const restoreTx = stubProperties(Transaction, {
      async find() {
        return txStore;
      },
      async findOne() {
        // Force both concurrent workers to race into Transaction.create()
        await new Promise((r) => setTimeout(r, 5));
        return null;
      },
      async create(payload) {
        createCallCount += 1;
        // Stagger second worker slightly so Worker A wins day 1 & Worker B wins day 2
        if (createCallCount === 2) {
          await new Promise((r) => setTimeout(r, 10));
        }
        const composite = `${payload.user}:${payload.recurringRule}:${payload.occurrenceKey}`;
        if (uniqueKeys.has(composite)) {
          const dupErr = new Error('E11000 duplicate key');
          dupErr.code = 11000;
          throw dupErr;
        }
        uniqueKeys.add(composite);
        const created = { _id: new mongoose.Types.ObjectId(), ...payload };
        txStore.push(created);
        return created;
      },
    });

    try {
      const refDate = new Date('2026-06-02T06:00:00.000Z'); // 2 due dates: 2026-06-01 & 2026-06-02
      const [r1, r2] = await Promise.all([
        processDueRecurringTransactions(userAId, refDate),
        processDueRecurringTransactions(userAId, refDate),
      ]);

      assert.equal(txStore.length, 2);
      assert.equal(r1.generatedCount + r2.generatedCount, 2);
      assert.equal(ruleDoc.occurrenceCount, 2);
      assert.equal(ruleDoc.nextRunDate, '2026-06-03');
      assert.equal(ruleDoc.status, 'active');
    } finally {
      restoreRec();
      restoreTx();
    }
  });
});
