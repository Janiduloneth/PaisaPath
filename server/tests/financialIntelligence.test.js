import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import NetWorthItem from '../models/NetWorthItem.js';
import NetWorthSnapshot from '../models/NetWorthSnapshot.js';
import DebtAccount from '../models/DebtAccount.js';
import Transaction from '../models/Transaction.js';
import Budget from '../models/Budget.js';
import RecurringTransaction from '../models/RecurringTransaction.js';
import BillSubscription from '../models/BillSubscription.js';
import { calculateDebtPayoffProjection } from '../controllers/debtController.js';
import { computeNetWorthSummary } from '../controllers/netWorthController.js';
import { getColomboTodayKey } from '../utils/recurringDateUtils.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Debt Amortization & Net Worth Calculations', () => {
  it('computes accurate amortization payoff and warns when payment does not cover interest', () => {
    const valid = calculateDebtPayoffProjection(100000, 12, 10000, '2026-12-20');
    assert.equal(valid.isPayable, true);
    assert.equal(valid.monthsToPayoff, 11);
    assert.ok(valid.totalInterest > 0);
    assert.ok(valid.estimatedPayoffDate > '2026-12-20');

    // Monthly interest on 100,000 at 24% APR = 2,000 -> payment of 1,500 cannot pay off
    const underpaying = calculateDebtPayoffProjection(100000, 24, 1500, '2026-12-20');
    assert.equal(underpaying.isPayable, false);
    assert.ok(underpaying.warning.includes('does not exceed'));
  });

  it('distinguishes verified balances from manual estimates in net worth summary', () => {
    const summary = computeNetWorthSummary(
      [
        { itemType: 'asset', value: 500000, valuationType: 'verified' },
        { itemType: 'asset', value: 1500000, valuationType: 'estimate' },
        { itemType: 'liability', value: 100000, valuationType: 'verified' },
      ],
      [{ status: 'active', principalBalance: 200000 }]
    );

    assert.equal(summary.totalAssets, 2000000);
    assert.equal(summary.verifiedAssets, 500000);
    assert.equal(summary.estimatedAssets, 1500000);
    assert.equal(summary.totalLiabilities, 300000);
    assert.equal(summary.netWorth, 1700000);
    assert.equal(summary.hasEstimatedValues, true);
  });
});

describe('Phase 4 Financial Intelligence, Net Worth & Debt API', () => {
  let prevJwtSecret;
  let restoreUser;
  let restoreNw;
  let restoreSnap;
  let restoreDebt;
  let restoreTx;
  let restoreBudget;
  let restoreRecurring;
  let restoreBill;
  let userAId;
  let userBId;
  let tokenA;
  let tokenB;
  let nwStore;
  let snapStore;
  let debtStore;
  let txStore;

  const matchesQuery = (doc, query) => {
    for (const [key, expected] of Object.entries(query)) {
      if (String(doc[key]) !== String(expected)) return false;
    }
    return true;
  };

  const makeThenableList = (items) => {
    const promise = Promise.resolve(items);
    promise.sort = async () => [...items];
    return promise;
  };

  beforeEach(() => {
    prevJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;

    userAId = new mongoose.Types.ObjectId();
    userBId = new mongoose.Types.ObjectId();
    tokenA = jwt.sign({ id: String(userAId) }, TEST_JWT_SECRET, { algorithm: 'HS256' });
    tokenB = jwt.sign({ id: String(userBId) }, TEST_JWT_SECRET, { algorithm: 'HS256' });

    const userMap = new Map([
      [String(userAId), { _id: userAId, name: 'User A', email: 'a@example.com' }],
      [String(userBId), { _id: userBId, name: 'User B', email: 'b@example.com' }],
    ]);

    nwStore = [];
    snapStore = [];
    debtStore = [];
    txStore = [];

    restoreUser = stubProperties(User, {
      findById(id) {
        return { select: async () => userMap.get(String(id)) || null };
      },
    });

    restoreNw = stubProperties(NetWorthItem, {
      async create(doc) {
        const created = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...doc };
        nwStore.push(created);
        return created;
      },
      find(query) {
        return makeThenableList(nwStore.filter((i) => matchesQuery(i, query)));
      },
      async findOneAndUpdate(query, update) {
        const item = nwStore.find((i) => matchesQuery(i, query));
        if (!item) return null;
        Object.assign(item, update.$set);
        return item;
      },
      async findOneAndDelete(query) {
        const idx = nwStore.findIndex((i) => matchesQuery(i, query));
        if (idx === -1) return null;
        return nwStore.splice(idx, 1)[0];
      },
    });

    restoreSnap = stubProperties(NetWorthSnapshot, {
      find(query) {
        return makeThenableList(snapStore.filter((s) => matchesQuery(s, query)));
      },
      async findOneAndUpdate(query, update) {
        let snap = snapStore.find((s) => matchesQuery(s, query));
        if (!snap) {
          snap = { _id: new mongoose.Types.ObjectId(), ...update.$set };
          snapStore.push(snap);
        } else {
          Object.assign(snap, update.$set);
        }
        return snap;
      },
    });

    restoreDebt = stubProperties(DebtAccount, {
      async create(doc) {
        const created = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...doc };
        debtStore.push(created);
        return created;
      },
      find(query) {
        return makeThenableList(debtStore.filter((d) => matchesQuery(d, query)));
      },
      async findOne(query) {
        return debtStore.find((d) => matchesQuery(d, query)) || null;
      },
      async findOneAndUpdate(query, update) {
        const item = debtStore.find((d) => matchesQuery(d, query));
        if (!item) return null;
        Object.assign(item, update.$set);
        return item;
      },
      async findOneAndDelete(query) {
        const idx = debtStore.findIndex((d) => matchesQuery(d, query));
        if (idx === -1) return null;
        return debtStore.splice(idx, 1)[0];
      },
    });

    restoreTx = stubProperties(Transaction, {
      async create(doc) {
        const created = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...doc };
        txStore.push(created);
        return created;
      },
      find(query) {
        return makeThenableList(txStore.filter((t) => matchesQuery(t, query)));
      },
    });

    restoreBudget = stubProperties(Budget, {
      find() {
        return makeThenableList([]);
      },
    });

    restoreRecurring = stubProperties(RecurringTransaction, {
      find() {
        return makeThenableList([]);
      },
    });

    restoreBill = stubProperties(BillSubscription, {
      find() {
        return makeThenableList([]);
      },
    });
  });

  afterEach(() => {
    restoreUser();
    restoreNw();
    restoreSnap();
    restoreDebt();
    restoreTx();
    restoreBudget();
    restoreRecurring();
    restoreBill();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('protects net worth, debt, and financial intelligence routes with JWT auth', async () => {
    assert.equal((await invokeApp(app, { url: '/api/net-worth' })).status, 401);
    assert.equal((await invokeApp(app, { url: '/api/debts' })).status, 401);
    assert.equal((await invokeApp(app, { url: '/api/financial-intelligence' })).status, 401);
  });

  it('tracks assets/liabilities with snapshots, debt payoff & repayment, financial health score, and cross-user isolation', async () => {
    const todayKey = getColomboTodayKey();

    // Add verified cash asset + estimated vehicle asset
    const asset1 = await invokeApp(app, {
      method: 'POST',
      url: '/api/net-worth/items',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        name: 'Savings Bank Account',
        itemType: 'asset',
        category: 'Cash & Bank',
        value: 450000,
        valuationType: 'verified',
      },
    });
    assert.equal(asset1.status, 201);
    assert.equal(snapStore.length, 1);

    // Add debt account & record partial repayment
    const debtRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/debts',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        name: 'Personal Loan',
        lender: 'Commercial Bank',
        debtType: 'personal_loan',
        principalBalance: 100000,
        interestRate: 12,
        minimumPayment: 10000,
        extraPayment: 2000,
      },
    });
    assert.equal(debtRes.status, 201);
    assert.equal(debtRes.body.data.projection.isPayable, true);
    const debtId = debtRes.body.data._id;

    // Cross-user isolation on debt & net worth
    assert.equal(
      (
        await invokeApp(app, {
          method: 'DELETE',
          url: `/api/debts/${debtId}`,
          headers: { Authorization: `Bearer ${tokenB}` },
        })
      ).status,
      404
    );

    const paymentRes = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/debts/${debtId}/payment`,
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { amount: 25000, recordTransaction: true },
    });
    assert.equal(paymentRes.status, 200);
    assert.equal(paymentRes.body.data.principalBalance, 75000);
    assert.equal(txStore.length, 1);

    // Seed income & saving transactions, then test Financial Intelligence
    txStore.push(
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Salary',
        amount: 200000,
        category: 'Salary',
        type: 'income',
        date: new Date(`${todayKey}T00:00:00.000Z`),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Savings Deposit',
        amount: 40000,
        category: 'Savings',
        type: 'saving',
        date: new Date(`${todayKey}T00:00:00.000Z`),
      }
    );

    const intelRes = await invokeApp(app, {
      url: '/api/financial-intelligence',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(intelRes.status, 200);
    assert.equal(intelRes.body.data.healthScore.hasSufficientData, true);
    assert.ok(intelRes.body.data.healthScore.score >= 0 && intelRes.body.data.healthScore.score <= 100);
    assert.equal(intelRes.body.data.healthScore.components.length, 4);
    assert.equal(intelRes.body.data.cashFlowForecast.projections.length, 6);
    assert.ok(
      intelRes.body.data.cashFlowForecast.projections[5].bestCaseBalance >=
        intelRes.body.data.cashFlowForecast.projections[5].conservativeBalance
    );
  });
});
