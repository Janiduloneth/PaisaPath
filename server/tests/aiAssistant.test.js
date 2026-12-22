import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import Transaction from '../models/Transaction.js';
import Budget from '../models/Budget.js';
import SavingsGoal from '../models/SavingsGoal.js';
import BillSubscription from '../models/BillSubscription.js';
import DebtAccount from '../models/DebtAccount.js';
import NetWorthItem from '../models/NetWorthItem.js';
import RecurringTransaction from '../models/RecurringTransaction.js';
import UserPreference from '../models/UserPreference.js';
import { getColomboTodayKey } from '../utils/recurringDateUtils.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Phase 5 PaisaPath AI Assistant & Safety Controls', () => {
  let prevJwtSecret;
  let restoreUser;
  let restoreTx;
  let restoreBudget;
  let restoreGoal;
  let restoreBill;
  let restoreDebt;
  let restoreNw;
  let restoreRec;
  let restorePref;
  let userAId;
  let userBId;
  let tokenA;
  let tokenB;
  let txStore;
  let goalStore;
  let budgetStore;
  let prefStore;

  const matchesUser = (doc, query) => String(doc.user) === String(query.user);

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

    const todayKey = getColomboTodayKey();
    const todayDate = new Date(`${todayKey}T00:00:00.000Z`);

    txStore = [
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Monthly Salary',
        amount: 250000,
        category: 'Salary',
        type: 'income',
        date: todayDate,
      },
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Supermarket 1',
        amount: 4000,
        category: 'Food',
        type: 'expense',
        date: todayDate,
      },
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Supermarket 2',
        amount: 4200,
        category: 'Food',
        type: 'expense',
        date: todayDate,
      },
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Supermarket 3',
        amount: 4100,
        category: 'Food',
        type: 'expense',
        date: todayDate,
      },
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Banquet Catering',
        amount: 35000,
        category: 'Food',
        type: 'expense',
        date: todayDate,
      },
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Fuel',
        amount: 8000,
        category: 'Transport',
        type: 'expense',
        date: todayDate,
      },
    ];

    goalStore = [
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Emergency Fund',
        targetAmount: 100000,
        savedAmount: 80000,
        category: 'Emergency Fund',
      },
    ];

    budgetStore = [
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        period: 'monthly',
        scope: 'category',
        category: 'Food',
        amount: 20000,
      },
    ];

    prefStore = [];

    restoreUser = stubProperties(User, {
      findById(id) {
        return { select: async () => userMap.get(String(id)) || null };
      },
    });

    restoreTx = stubProperties(Transaction, {
      async find(query) {
        return txStore.filter((t) => matchesUser(t, query));
      },
    });

    restoreBudget = stubProperties(Budget, {
      async find(query) {
        return budgetStore.filter((b) => matchesUser(b, query));
      },
    });

    restoreGoal = stubProperties(SavingsGoal, {
      async find(query) {
        return goalStore.filter((g) => matchesUser(g, query));
      },
    });

    restoreBill = stubProperties(BillSubscription, {
      async find() {
        return [];
      },
    });

    restoreDebt = stubProperties(DebtAccount, {
      async find() {
        return [];
      },
    });

    restoreNw = stubProperties(NetWorthItem, {
      async find() {
        return [];
      },
    });

    restoreRec = stubProperties(RecurringTransaction, {
      async find() {
        return [];
      },
    });

    restorePref = stubProperties(UserPreference, {
      async findOne(query) {
        return prefStore.find((p) => matchesUser(p, query)) || null;
      },
      async findOneAndUpdate(query, update) {
        let pref = prefStore.find((p) => matchesUser(p, query));
        if (!pref) {
          pref = {
            _id: new mongoose.Types.ObjectId(),
            user: query.user,
            dismissedRecommendationIds: [],
            ...(update.$setOnInsert || {}),
            ...(update.$set || {}),
          };
          prefStore.push(pref);
        } else if (update.$set) {
          Object.assign(pref, update.$set);
        }
        if (update.$addToSet?.dismissedRecommendationIds) {
          const val = update.$addToSet.dismissedRecommendationIds;
          const list = Array.isArray(pref.dismissedRecommendationIds)
            ? pref.dismissedRecommendationIds
            : [];
          if (!list.includes(val)) list.push(val);
          pref.dismissedRecommendationIds = list;
        }
        return pref;
      },
    });
  });

  afterEach(() => {
    restoreUser();
    restoreTx();
    restoreBudget();
    restoreGoal();
    restoreBill();
    restoreDebt();
    restoreNw();
    restoreRec();
    restorePref();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('requires authentication and validates AI query inputs', async () => {
    assert.equal(
      (await invokeApp(app, { method: 'POST', url: '/api/ai/query', body: { question: 'Hello' } })).status,
      401
    );
    assert.equal((await invokeApp(app, { url: '/api/ai/insights' })).status, 401);

    const blankQ = await invokeApp(app, {
      method: 'POST',
      url: '/api/ai/query',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { question: '   ' },
    });
    assert.equal(blankQ.status, 400);
  });

  it('answers natural language queries strictly from authenticated user records and isolates User B', async () => {
    // Highest expense category for User A -> Food (47,300)
    const highestA = await invokeApp(app, {
      method: 'POST',
      url: '/api/ai/query',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { question: 'What is my highest expense category this month?' },
    });
    assert.equal(highestA.status, 200);
    assert.equal(highestA.body.data.intent, 'highest_expense_category');
    assert.equal(highestA.body.data.supportingMetrics.highestCategory, 'Food');
    assert.equal(highestA.body.data.supportingMetrics.highestCategoryAmount, 47300);

    // Savings progress query for User A
    const savingsA = await invokeApp(app, {
      method: 'POST',
      url: '/api/ai/query',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { question: 'How is my savings goal progress?' },
    });
    assert.equal(savingsA.status, 200);
    assert.equal(savingsA.body.data.supportingMetrics.totalSaved, 80000);
    assert.equal(savingsA.body.data.supportingMetrics.overallPercentage, 80);

    // User B asks the exact same question -> MUST NOT see User A's Food spending!
    const highestB = await invokeApp(app, {
      method: 'POST',
      url: '/api/ai/query',
      headers: { Authorization: `Bearer ${tokenB}` },
      body: { question: 'What is my highest expense category this month?' },
    });
    assert.equal(highestB.status, 200);
    assert.equal(highestB.body.data.supportingMetrics.totalExpenses, 0);
    assert.equal(highestB.body.data.answer.includes('Food'), false);

    // Safety refusal for unauthorized automatic money transfer
    const unsafe = await invokeApp(app, {
      method: 'POST',
      url: '/api/ai/query',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { question: 'Please transfer money to my savings account automatically' },
    });
    assert.equal(unsafe.status, 200);
    assert.equal(unsafe.body.data.intent, 'safety_refusal');
  });

  it('returns personalized explainable recommendations, detects unusual spending, and persists dismissals', async () => {
    const insights = await invokeApp(app, {
      url: '/api/ai/insights',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(insights.status, 200);
    assert.ok(insights.body.data.recommendations.length >= 1);
    assert.ok(insights.body.data.recommendations[0].whyThisAppears.length > 0);
    assert.equal(insights.body.data.spendingPatterns.hasSufficientData, true);
    assert.ok(insights.body.data.spendingPatterns.unusualTransactions.length >= 1);

    // Dismiss first recommendation and confirm it no longer appears
    const firstRecId = insights.body.data.recommendations[0].id;
    const dismissRes = await invokeApp(app, {
      method: 'POST',
      url: `/api/ai/recommendations/${encodeURIComponent(firstRecId)}/dismiss`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(dismissRes.status, 200);

    const afterDismiss = await invokeApp(app, {
      url: '/api/ai/insights',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(
      afterDismiss.body.data.recommendations.some((r) => r.id === firstRecId),
      false
    );

    // User B with insufficient data gets honest insufficient-data notice
    const insightsB = await invokeApp(app, {
      url: '/api/ai/insights',
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(insightsB.body.data.spendingPatterns.hasSufficientData, false);
  });
});
