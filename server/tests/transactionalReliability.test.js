import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import Account from '../models/Account.js';
import AccountTransfer from '../models/AccountTransfer.js';
import BillSubscription from '../models/BillSubscription.js';
import Transaction from '../models/Transaction.js';
import {
  TransactionNotSupportedError,
  isStandaloneFallbackAllowed,
  parseIdempotencyKey,
  runInMongoTransaction,
} from '../utils/mongoTransaction.js';
import { computeFinancialIntelligence } from '../controllers/financialIntelligenceController.js';
import { computeNetWorthSummary } from '../controllers/netWorthController.js';
import { answerFinancialQuery } from '../services/aiAssistantService.js';
import { roundCurrency } from '../utils/currencyUtils.js';
import { getColomboTodayKey } from '../utils/recurringDateUtils.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Phase 2A Transactional Utilities, Idempotency & Standalone Policy', () => {
  it('validates Idempotency-Key header and body inputs strictly', () => {
    assert.deepEqual(parseIdempotencyKey({ headers: {}, body: {} }), { value: null });
    assert.deepEqual(
      parseIdempotencyKey({ headers: { 'idempotency-key': 'trf_abc-123:01' }, body: {} }),
      { value: 'trf_abc-123:01' }
    );
    assert.deepEqual(
      parseIdempotencyKey({ headers: {}, body: { idempotencyKey: 'bill.pay_99' } }),
      { value: 'bill.pay_99' }
    );

    // Header takes precedence over body
    assert.deepEqual(
      parseIdempotencyKey({
        headers: { 'idempotency-key': 'from-header' },
        body: { idempotencyKey: 'from-body' },
      }),
      { value: 'from-header' }
    );

    // Rejects invalid types, blank whitespace, control chars, or oversized keys
    assert.ok(parseIdempotencyKey({ headers: {}, body: { idempotencyKey: 12345 } }).error);
    assert.ok(parseIdempotencyKey({ headers: {}, body: { idempotencyKey: '   ' } }).error);
    assert.ok(parseIdempotencyKey({ headers: {}, body: { idempotencyKey: 'bad key with spaces' } }).error);
    assert.ok(parseIdempotencyKey({ headers: {}, body: { idempotencyKey: 'x'.repeat(129) } }).error);
  });

  it('refuses silent non-atomic fallback in production when connected to standalone MongoDB', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevFallbackEnv = process.env.ALLOW_STANDALONE_TRANSACTIONS_FALLBACK;
    const origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
    const origGetClient = mongoose.connection.getClient;

    try {
      process.env.NODE_ENV = 'production';
      delete process.env.ALLOW_STANDALONE_TRANSACTIONS_FALLBACK;
      assert.equal(isStandaloneFallbackAllowed(), false);

      Object.defineProperty(mongoose.connection, 'readyState', {
        configurable: true,
        get: () => 1,
      });
      mongoose.connection.getClient = () => ({
        topology: {
          description: {
            type: 'Single',
            servers: new Map([['127.0.0.1:27017', { type: 'Standalone', setName: null }]]),
          },
        },
      });

      await assert.rejects(
        () => runInMongoTransaction(async () => 'should-not-run'),
        (err) => err instanceof TransactionNotSupportedError && err.status === 503
      );

      // Explicit opt-in allows standalone fallback and honestly flags atomic=false
      process.env.ALLOW_STANDALONE_TRANSACTIONS_FALLBACK = 'true';
      const fallbackResult = await runInMongoTransaction(async (session, ctx) => ({
        session,
        ctx,
      }));
      assert.equal(fallbackResult.atomic, false);
      assert.equal(fallbackResult.executionMode, 'standalone_fallback');
      assert.equal(fallbackResult.result.session, null);
    } finally {
      if (origReadyState) {
        Object.defineProperty(mongoose.connection, 'readyState', origReadyState);
      } else {
        delete mongoose.connection.readyState;
      }
      mongoose.connection.getClient = origGetClient;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevFallbackEnv === undefined) delete process.env.ALLOW_STANDALONE_TRANSACTIONS_FALLBACK;
      else process.env.ALLOW_STANDALONE_TRANSACTIONS_FALLBACK = prevFallbackEnv;
    }
  });
});

describe('Phase 2A/2D Transfer & Bill Payment Atomicity, Idempotency, Rollback & Security', () => {
  let prevJwtSecret;
  let userAId;
  let userBId;
  let tokenA;
  let tokenB;
  let restoreUser;

  beforeEach(() => {
    prevJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    userAId = new mongoose.Types.ObjectId();
    userBId = new mongoose.Types.ObjectId();
    tokenA = jwt.sign({ id: String(userAId), tv: 0 }, TEST_JWT_SECRET, { algorithm: 'HS256' });
    tokenB = jwt.sign({ id: String(userBId), tv: 0 }, TEST_JWT_SECRET, { algorithm: 'HS256' });

    const users = new Map([
      [String(userAId), { _id: userAId, name: 'Alice', email: 'alice@example.com', tokenVersion: 0 }],
      [String(userBId), { _id: userBId, name: 'Bob', email: 'bob@example.com', tokenVersion: 0 }],
    ]);

    restoreUser = stubProperties(User, {
      findById(id) {
        return { select: async () => users.get(String(id)) || null };
      },
    });
  });

  afterEach(() => {
    restoreUser();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('prevents duplicate account transfers with Idempotency-Key and enforces cross-user IDOR isolation', async () => {
    const acc1Id = new mongoose.Types.ObjectId();
    const acc2Id = new mongoose.Types.ObjectId();
    const accounts = [
      { _id: acc1Id, user: userAId, name: 'Savings', accountType: 'bank', currency: 'LKR', balance: 50000 },
      { _id: acc2Id, user: userAId, name: 'Cash', accountType: 'cash', currency: 'LKR', balance: 10000 },
    ];
    const transfers = [];

    const matches = (doc, q) =>
      Object.entries(q).every(([k, v]) => String(doc[k]) === String(v));

    const restoreAcc = stubProperties(Account, {
      async findOne(q) {
        return accounts.find((a) => matches(a, q)) || null;
      },
      async findOneAndUpdate(q, u) {
        const item = accounts.find((a) => matches(a, q));
        if (!item) return null;
        Object.assign(item, u.$set);
        return item;
      },
    });

    const restoreTxfr = stubProperties(AccountTransfer, {
      async findOne(q) {
        return transfers.find((t) => matches(t, q)) || null;
      },
      async create(doc) {
        const created = { _id: new mongoose.Types.ObjectId(), ...doc };
        transfers.push(created);
        return created;
      },
    });

    try {
      // IDOR: User B cannot transfer between User A's accounts -> 404 & balances untouched
      const idorRes = await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts/transfer',
        headers: { Authorization: `Bearer ${tokenB}` },
        body: { fromAccountId: String(acc1Id), toAccountId: String(acc2Id), amount: 5000 },
      });
      assert.equal(idorRes.status, 404);
      assert.equal(accounts[0].balance, 50000);
      assert.equal(accounts[1].balance, 10000);

      // First transfer with Idempotency-Key succeeds
      const first = await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts/transfer',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Idempotency-Key': 'trf-unique-001',
        },
        body: { fromAccountId: String(acc1Id), toAccountId: String(acc2Id), amount: 5000 },
      });
      assert.equal(first.status, 201);
      assert.equal(accounts[0].balance, 45000);
      assert.equal(accounts[1].balance, 15000);
      assert.equal(transfers.length, 1);

      // Replay with the same Idempotency-Key returns 409 Conflict without double-debiting
      const duplicate = await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts/transfer',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Idempotency-Key': 'trf-unique-001',
        },
        body: { fromAccountId: String(acc1Id), toAccountId: String(acc2Id), amount: 5000 },
      });
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.body.duplicate, true);
      assert.equal(accounts[0].balance, 45000);
      assert.equal(accounts[1].balance, 15000);
      assert.equal(transfers.length, 1);
    } finally {
      restoreAcc();
      restoreTxfr();
    }
  });

  it('rolls back bill status and dueDate if expense creation fails, and blocks duplicate/stale bill payments', async () => {
    const billId = new mongoose.Types.ObjectId();
    const billDoc = {
      _id: billId,
      user: userAId,
      name: 'Fiber Internet',
      kind: 'bill',
      provider: 'SLT',
      amount: 6500,
      category: 'Utilities',
      billingFrequency: 'monthly',
      dueDate: '2026-06-25',
      anchorStartDate: '2026-06-25',
      reminderDaysBefore: 3,
      status: 'unpaid',
      lastPaidDate: null,
      paidCount: 0,
      notes: '',
    };
    const txStore = [];
    let failTxCreate = true;

    const matches = (doc, q) =>
      Object.entries(q).every(([k, v]) => String(doc[k]) === String(v));

    const restoreBill = stubProperties(BillSubscription, {
      async findOne(q) {
        return matches(billDoc, q) ? { ...billDoc } : null;
      },
      async findOneAndUpdate(q, u) {
        if (!matches(billDoc, q)) return null;
        Object.assign(billDoc, u.$set);
        return { ...billDoc };
      },
    });

    const restoreTx = stubProperties(Transaction, {
      async findOne(q) {
        return txStore.find((t) => matches(t, q)) || null;
      },
      async create(doc) {
        if (failTxCreate) {
          throw new Error('Simulated DB error with mongodb+srv://user:secret@cluster.example/db');
        }
        const created = { _id: new mongoose.Types.ObjectId(), ...doc };
        txStore.push(created);
        return created;
      },
    });

    try {
      // 1. Expense write fails -> 500, NO leaked URI in response, and bill state rolled back completely!
      const failedPay = await invokeApp(app, {
        method: 'PATCH',
        url: `/api/bills/${billId}/pay`,
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Idempotency-Key': 'bill-pay-001',
        },
        body: { recordTransaction: true, expectedDueDate: '2026-06-25' },
      });
      assert.equal(failedPay.status, 500);
      assert.doesNotMatch(JSON.stringify(failedPay.body), /mongodb\+srv|secret/i);
      assert.equal(billDoc.dueDate, '2026-06-25');
      assert.equal(billDoc.paidCount, 0);
      assert.equal(billDoc.lastPaidDate, null);
      assert.equal(txStore.length, 0);

      // 2. Retry succeeds cleanly -> advances dueDate & records 1 expense transaction
      failTxCreate = false;
      const okPay = await invokeApp(app, {
        method: 'PATCH',
        url: `/api/bills/${billId}/pay`,
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Idempotency-Key': 'bill-pay-001',
        },
        body: { recordTransaction: true, expectedDueDate: '2026-06-25' },
      });
      assert.equal(okPay.status, 200);
      assert.equal(billDoc.dueDate, '2026-07-25');
      assert.equal(billDoc.paidCount, 1);
      assert.equal(txStore.length, 1);

      // 3. Stale expectedDueDate replay -> 409 Conflict, no second advance, no duplicate expense
      const staleReplay = await invokeApp(app, {
        method: 'PATCH',
        url: `/api/bills/${billId}/pay`,
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { recordTransaction: true, expectedDueDate: '2026-06-25' },
      });
      assert.equal(staleReplay.status, 409);
      assert.equal(billDoc.dueDate, '2026-07-25');
      assert.equal(billDoc.paidCount, 1);
      assert.equal(txStore.length, 1);

      // 4. Same Idempotency-Key replay even with new expectedDueDate -> 409 Conflict, zero duplicates
      const idemReplay = await invokeApp(app, {
        method: 'PATCH',
        url: `/api/bills/${billId}/pay`,
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Idempotency-Key': 'bill-pay-001',
        },
        body: { recordTransaction: true, expectedDueDate: '2026-07-25' },
      });
      assert.equal(idemReplay.status, 409);
      assert.equal(idemReplay.body.duplicate, true);
      assert.equal(billDoc.dueDate, '2026-07-25');
      assert.equal(billDoc.paidCount, 1);
      assert.equal(txStore.length, 1);
    } finally {
      restoreBill();
      restoreTx();
    }
  });

  it('reconciles exact financial totals consistently across Transactions, Transfers, Bills, Budgets, Net Worth, FI, and AI', () => {
    const todayKey = getColomboTodayKey();
    const txDate = new Date(`${todayKey}T06:00:00.000Z`);

    // 1. Recorded transactions (income, regular expense, bill payment expense, saving)
    // Note: Account transfers are in AccountTransfer (NOT Transaction) so they never double-count!
    const transactions = [
      { _id: new mongoose.Types.ObjectId(), name: 'Salary', amount: 150000.5, category: 'Salary', type: 'income', date: txDate },
      { _id: new mongoose.Types.ObjectId(), name: 'Groceries', amount: 12450.25, category: 'Food', type: 'expense', date: txDate },
      { _id: new mongoose.Types.ObjectId(), name: 'Lunch', amount: 1549.75, category: 'food', type: 'expense', date: txDate },
      { _id: new mongoose.Types.ObjectId(), name: 'Fiber Bill', amount: 6500, category: 'Utilities', type: 'expense', date: txDate },
      { _id: new mongoose.Types.ObjectId(), name: 'Emergency Reserve', amount: 25000, category: 'Emergency', type: 'saving', date: txDate },
    ];

    const expectedIncome = 150000.5;
    const expectedExpenses = roundCurrency(12450.25 + 1549.75 + 6500); // 20500
    const expectedSavings = 25000;
    const expectedAvailableBalance = roundCurrency(expectedIncome - expectedExpenses - expectedSavings); // 104500.5

    // 2. Financial Intelligence reconciliation
    const fi = computeFinancialIntelligence({
      transactions,
      budgets: [{ _id: new mongoose.Types.ObjectId(), scope: 'category', category: 'Food', period: 'monthly', amount: 20000 }],
      todayKey,
    });
    const currentSeries = fi.monthlySeries[fi.monthlySeries.length - 1];
    assert.equal(currentSeries.income, expectedIncome);
    assert.equal(currentSeries.expenses, expectedExpenses);
    assert.equal(currentSeries.savings, expectedSavings);
    assert.equal(fi.cashFlowForecast.currentBalance, expectedAvailableBalance);
    const foodTrend = fi.categoryTrends.find((c) => c.category.toLowerCase() === 'food');
    assert.equal(foodTrend.currentAmount, 14000);

    // 3. PaisaPath AI reconciliation
    const aiSummary = answerFinancialQuery({
      question: 'What is my monthly spending summary?',
      transactions,
      todayKey,
    });
    assert.equal(aiSummary.supportingMetrics.periodIncome, expectedIncome);
    assert.equal(aiSummary.supportingMetrics.periodExpenses, expectedExpenses);
    assert.equal(aiSummary.supportingMetrics.availableBalance, expectedAvailableBalance);

    // 4. Net Worth reconciliation (verified + estimated === total)
    const nw = computeNetWorthSummary(
      [
        { itemType: 'asset', valuationType: 'verified', value: expectedAvailableBalance },
        { itemType: 'liability', valuationType: 'estimate', value: 4500.5 },
      ],
      [{ status: 'active', principalBalance: 30000 }]
    );
    assert.equal(nw.totalAssets, 104500.5);
    assert.equal(nw.verifiedLiabilities, 30000);
    assert.equal(nw.estimatedLiabilities, 4500.5);
    assert.equal(nw.totalLiabilities, 34500.5);
    assert.equal(nw.netWorth, 70000);
  });
});
