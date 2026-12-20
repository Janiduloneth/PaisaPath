import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import Budget from '../models/Budget.js';
import Transaction from '../models/Transaction.js';
import {
  getBudgetPeriodRange,
  getColomboDateKey,
  isDateInBudgetRange,
} from '../utils/budgetDateUtils.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Asia/Colombo Budget Date Boundary Utilities', () => {
  it('computes exact monthly boundaries in Asia/Colombo across UTC midnight edge cases and leap years', () => {
    const decRange = getBudgetPeriodRange('monthly', new Date('2026-12-15T10:00:00.000Z'));
    assert.equal(decRange.startKey, '2026-12-01');
    assert.equal(decRange.endKey, '2026-12-31');
    assert.equal(decRange.timeZone, 'Asia/Colombo');

    // 2026-11-30T18:30:00.000Z === 2026-12-01T00:00:00.000+05:30 (inside Dec)
    assert.equal(getColomboDateKey('2026-11-30T18:30:00.000Z'), '2026-12-01');
    assert.equal(isDateInBudgetRange('2026-11-30T18:30:00.000Z', decRange), true);

    // 2026-11-30T18:29:59.999Z === 2026-11-30T23:59:59.999+05:30 (outside Dec)
    assert.equal(getColomboDateKey('2026-11-30T18:29:59.999Z'), '2026-11-30');
    assert.equal(isDateInBudgetRange('2026-11-30T18:29:59.999Z', decRange), false);

    // 2026-12-31T18:29:59.999Z === 2026-12-31T23:59:59.999+05:30 (inside Dec)
    assert.equal(isDateInBudgetRange('2026-12-31T18:29:59.999Z', decRange), true);

    // 2026-12-31T18:30:00.000Z === 2027-01-01T00:00:00.000+05:30 (outside Dec)
    assert.equal(isDateInBudgetRange('2026-12-31T18:30:00.000Z', decRange), false);

    // Leap year vs non-leap year February
    const febLeap = getBudgetPeriodRange('monthly', new Date('2024-02-10T06:00:00.000Z'));
    assert.equal(febLeap.endKey, '2024-02-29');

    const febRegular = getBudgetPeriodRange('monthly', new Date('2026-02-10T06:00:00.000Z'));
    assert.equal(febRegular.endKey, '2026-02-28');
  });

  it('computes exact Monday–Sunday weekly boundaries in Asia/Colombo including year transitions', () => {
    // 2026-12-20 is Sunday in Asia/Colombo -> week is Mon 2026-12-14 to Sun 2026-12-20
    const weekRange = getBudgetPeriodRange('weekly', new Date('2026-12-20T12:00:00.000Z'));
    assert.equal(weekRange.startKey, '2026-12-14');
    assert.equal(weekRange.endKey, '2026-12-20');

    // 2026-12-20T18:30:00.000Z is Monday 2026-12-21 00:00:00+05:30 -> next week!
    const nextWeekRange = getBudgetPeriodRange('weekly', new Date('2026-12-20T18:30:00.000Z'));
    assert.equal(nextWeekRange.startKey, '2026-12-21');
    assert.equal(nextWeekRange.endKey, '2026-12-27');
    assert.equal(isDateInBudgetRange('2026-12-20T18:30:00.000Z', weekRange), false);
    assert.equal(isDateInBudgetRange('2026-12-20T18:30:00.000Z', nextWeekRange), true);

    // Cross-year week: Wed 2026-12-30 -> Mon 2026-12-28 to Sun 2027-01-03
    const crossYearWeek = getBudgetPeriodRange('weekly', new Date('2026-12-30T06:00:00.000Z'));
    assert.equal(crossYearWeek.startKey, '2026-12-28');
    assert.equal(crossYearWeek.endKey, '2027-01-03');
  });
});

describe('Smart Budget Management API', () => {
  let prevJwtSecret;
  let restoreUser;
  let restoreBudget;
  let restoreTx;
  let userAId;
  let userBId;
  let tokenA;
  let tokenB;
  let budgetStore;
  let txStore;

  const matchesQuery = (doc, query) => {
    for (const [key, expected] of Object.entries(query)) {
      if (expected && typeof expected === 'object' && '$ne' in expected) {
        if (String(doc[key]) === String(expected.$ne)) return false;
      } else if (expected && typeof expected === 'object' && ('$gte' in expected || '$lte' in expected)) {
        const docTime = new Date(doc[key]).getTime();
        if (expected.$gte && docTime < expected.$gte.getTime()) return false;
        if (expected.$lte && docTime > expected.$lte.getTime()) return false;
      } else if (String(doc[key]) !== String(expected)) {
        return false;
      }
    }
    return true;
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

    budgetStore = [];
    txStore = [];

    restoreUser = stubProperties(User, {
      findById(id) {
        return { select: async () => userMap.get(String(id)) || null };
      },
    });

    restoreBudget = stubProperties(Budget, {
      async create(doc) {
        const created = {
          _id: new mongoose.Types.ObjectId(),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...doc,
        };
        budgetStore.push(created);
        return created;
      },
      find(query) {
        return {
          sort: async () => budgetStore.filter((item) => matchesQuery(item, query)),
        };
      },
      async findOne(query) {
        return budgetStore.find((item) => matchesQuery(item, query)) || null;
      },
      async findOneAndUpdate(query, update) {
        const item = budgetStore.find((entry) => matchesQuery(entry, query));
        if (!item) return null;
        Object.assign(item, update.$set, { updatedAt: new Date() });
        return item;
      },
      async findOneAndDelete(query) {
        const idx = budgetStore.findIndex((entry) => matchesQuery(entry, query));
        if (idx === -1) return null;
        return budgetStore.splice(idx, 1)[0];
      },
    });

    restoreTx = stubProperties(Transaction, {
      async find(query) {
        return txStore.filter((tx) => matchesQuery(tx, query));
      },
    });
  });

  afterEach(() => {
    restoreUser();
    restoreBudget();
    restoreTx();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('requires authentication on all budget endpoints', async () => {
    const fakeId = String(new mongoose.Types.ObjectId());

    for (const req of [
      { method: 'GET', url: '/api/budgets' },
      { method: 'POST', url: '/api/budgets', body: { period: 'monthly', scope: 'overall', amount: 50000 } },
      { method: 'GET', url: `/api/budgets/${fakeId}` },
      { method: 'PUT', url: `/api/budgets/${fakeId}`, body: { amount: 60000 } },
      { method: 'DELETE', url: `/api/budgets/${fakeId}` },
    ]) {
      const res = await invokeApp(app, req);
      assert.equal(res.status, 401);
      assert.equal(res.body.success, false);
    }
  });

  it('rejects invalid budget payloads, query filters, and malformed ObjectIds', async () => {
    for (const badBody of [
      {},
      { period: 'yearly', scope: 'overall', amount: 10000 },
      { period: 'monthly', scope: 'custom', amount: 10000 },
      { period: 'monthly', scope: 'category', category: '   ', amount: 10000 },
      { period: 'monthly', scope: 'category', amount: 10000 },
      { period: 'monthly', scope: 'overall', category: 'Food', amount: 10000 },
      { period: 'monthly', scope: 'overall', amount: 0 },
      { period: 'monthly', scope: 'overall', amount: -500 },
      { period: 'monthly', scope: 'overall', amount: true },
      { period: 'weekly', scope: 'overall', amount: 'not-a-number' },
    ]) {
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/budgets',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: badBody,
      });
      assert.equal(res.status, 400);
      assert.equal(res.body.success, false);
    }

    const badFilter = await invokeApp(app, {
      url: '/api/budgets?period=daily',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(badFilter.status, 400);

    const badId = await invokeApp(app, {
      url: '/api/budgets/not-a-valid-object-id',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(badId.status, 400);
  });

  it('prevents duplicate budgets for the same user, period, and category (case-insensitive) while allowing distinct periods and users', async () => {
    // Create overall monthly budget for User A
    const overallMonthly = await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { period: 'monthly', scope: 'overall', amount: 100000 },
    });
    assert.equal(overallMonthly.status, 201);

    // Duplicate overall monthly for User A -> 409
    const dupOverall = await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { period: 'monthly', scope: 'overall', amount: 120000 },
    });
    assert.equal(dupOverall.status, 409);

    // Overall weekly for User A is distinct -> 201
    const overallWeekly = await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { period: 'weekly', scope: 'overall', amount: 25000 },
    });
    assert.equal(overallWeekly.status, 201);

    // Category monthly "Food" for User A -> 201
    const foodMonthly = await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { period: 'monthly', scope: 'category', category: 'Food', amount: 30000 },
    });
    assert.equal(foodMonthly.status, 201);

    // Duplicate category monthly "  food  " (different casing/spaces) for User A -> 409
    const dupFood = await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { period: 'monthly', scope: 'category', category: '  food  ', amount: 35000 },
    });
    assert.equal(dupFood.status, 409);

    // Same category "Food" in weekly period for User A -> 201
    const foodWeekly = await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { period: 'weekly', scope: 'category', category: 'Food', amount: 8000 },
    });
    assert.equal(foodWeekly.status, 201);

    // Same category "Food" monthly for User B -> 201 (isolated per user)
    const userBFood = await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenB}` },
      body: { period: 'monthly', scope: 'category', category: 'Food', amount: 40000 },
    });
    assert.equal(userBFood.status, 201);
  });

  it('calculates real spending, remaining amount, percentage used, and over-budget state using Asia/Colombo period bounds', async () => {
    const monthlyRange = getBudgetPeriodRange('monthly');
    const weeklyRange = getBudgetPeriodRange('weekly');

    // Inside current Colombo week & month
    const inWeekAndMonthDate = new Date(weeklyRange.startDate.getTime() + 60 * 60 * 1000);
    // Exact Colombo month start (00:00:00+05:30)
    const monthStartBoundary = new Date(monthlyRange.startDate.getTime());
    // 1 ms before Colombo month start (previous month in Asia/Colombo)
    const beforeMonthBoundary = new Date(monthlyRange.startDate.getTime() - 1);

    txStore.push(
      // User A Food expense inside current week & month
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Groceries',
        amount: 6000,
        category: 'food', // tests case-insensitive matching
        type: 'expense',
        date: inWeekAndMonthDate,
      },
      // User A Transport expense inside current week & month
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Bus Pass',
        amount: 2500,
        category: 'Transport',
        type: 'expense',
        date: inWeekAndMonthDate,
      },
      // User A Food expense at exact Colombo month start (inside month)
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Early Month Lunch',
        amount: 1500,
        category: 'Food',
        type: 'expense',
        date: monthStartBoundary,
      },
      // User A Food expense 1ms before Colombo month start (must be excluded)
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Last Month Dinner',
        amount: 9999,
        category: 'Food',
        type: 'expense',
        date: beforeMonthBoundary,
      },
      // User A income & saving in same period/category (must be excluded)
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Food Refund Income',
        amount: 5000,
        category: 'Food',
        type: 'income',
        date: inWeekAndMonthDate,
      },
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Emergency Transfer',
        amount: 10000,
        category: 'Food',
        type: 'saving',
        date: inWeekAndMonthDate,
      },
      // User B expense in same period (must never leak into User A spending)
      {
        _id: new mongoose.Types.ObjectId(),
        user: userBId,
        name: 'Other User Food',
        amount: 50000,
        category: 'Food',
        type: 'expense',
        date: inWeekAndMonthDate,
      }
    );

    // Create Monthly Overall (amount 20000), Monthly Food (amount 5000 -> over budget!), Weekly Overall (amount 10000)
    await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { period: 'monthly', scope: 'overall', amount: 20000 },
    });
    await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { period: 'monthly', scope: 'category', category: 'Food', amount: 5000 },
    });
    await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { period: 'weekly', scope: 'overall', amount: 10000 },
    });

    const listAll = await invokeApp(app, {
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(listAll.status, 200);
    assert.equal(listAll.body.count, 3);

    const monthlyOverall = listAll.body.data.find(
      (b) => b.period === 'monthly' && b.scope === 'overall'
    );
    const monthlyFood = listAll.body.data.find(
      (b) => b.period === 'monthly' && b.scope === 'category'
    );
    const weeklyOverall = listAll.body.data.find(
      (b) => b.period === 'weekly' && b.scope === 'overall'
    );

    // Monthly overall: 6000 (if in month) + 2500 (if in month) + 1500
    // Note: if weeklyRange.startDate falls in previous month (cross-month week), check dynamically
    const inWeekIsInMonth = isDateInBudgetRange(inWeekAndMonthDate, monthlyRange);
    const expectedMonthlyOverallSpent = (inWeekIsInMonth ? 8500 : 0) + 1500;
    const expectedMonthlyFoodSpent = (inWeekIsInMonth ? 6000 : 0) + 1500;
    const monthStartIsInWeek = isDateInBudgetRange(monthStartBoundary, weeklyRange);
    const expectedWeeklyOverallSpent = 8500 + (monthStartIsInWeek ? 1500 : 0);

    assert.equal(monthlyOverall.spentAmount, expectedMonthlyOverallSpent);
    assert.equal(monthlyOverall.remainingAmount, 20000 - expectedMonthlyOverallSpent);
    assert.equal(
      monthlyOverall.percentageUsed,
      Math.round((expectedMonthlyOverallSpent / 20000) * 1000) / 10
    );
    assert.equal(monthlyOverall.isOverBudget, false);
    assert.equal(monthlyOverall.periodRange.timeZone, 'Asia/Colombo');

    assert.equal(monthlyFood.spentAmount, expectedMonthlyFoodSpent);
    assert.equal(monthlyFood.remainingAmount, 5000 - expectedMonthlyFoodSpent);
    assert.equal(monthlyFood.isOverBudget, expectedMonthlyFoodSpent > 5000);

    assert.equal(weeklyOverall.spentAmount, expectedWeeklyOverallSpent);
    assert.equal(weeklyOverall.remainingAmount, 10000 - expectedWeeklyOverallSpent);

    // Period filter query returns only weekly budgets
    const listWeekly = await invokeApp(app, {
      url: '/api/budgets?period=weekly',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(listWeekly.status, 200);
    assert.equal(listWeekly.body.count, 1);
    assert.equal(listWeekly.body.data[0].period, 'weekly');
  });

  it('supports editing, duplicate-collision checks on edit, deleting, mass-assignment protection, and cross-user isolation', async () => {
    const first = await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        user: String(userBId), // mass-assignment attempt
        period: 'monthly',
        scope: 'category',
        category: '  Food  ',
        amount: 25000,
      },
    });
    assert.equal(first.status, 201);
    assert.equal(first.body.data.user, String(userAId));
    assert.equal(first.body.data.category, 'Food');
    const firstId = first.body.data._id;

    const second = await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        period: 'monthly',
        scope: 'category',
        category: 'Transport',
        amount: 12000,
      },
    });
    assert.equal(second.status, 201);
    const secondId = second.body.data._id;

    // Empty / disallowed update -> 400
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PUT',
          url: `/api/budgets/${firstId}`,
          headers: { Authorization: `Bearer ${tokenA}` },
          body: { user: String(userBId) },
        })
      ).status,
      400
    );

    // Updating second budget to duplicate "food" monthly -> 409
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PUT',
          url: `/api/budgets/${secondId}`,
          headers: { Authorization: `Bearer ${tokenA}` },
          body: { category: 'food' },
        })
      ).status,
      409
    );

    // Valid edit: update amount and switch scope to overall
    const updated = await invokeApp(app, {
      method: 'PUT',
      url: `/api/budgets/${secondId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { scope: 'overall', amount: 80000 },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.scope, 'overall');
    assert.equal(updated.body.data.category, '');
    assert.equal(updated.body.data.amount, 80000);

    // Switching overall back to category without category -> 400
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PUT',
          url: `/api/budgets/${secondId}`,
          headers: { Authorization: `Bearer ${tokenA}` },
          body: { scope: 'category' },
        })
      ).status,
      400
    );

    // Cross-user isolation: User B sees 0 budgets and gets 404 on GET/PUT/DELETE of User A's budget
    const listB = await invokeApp(app, {
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(listB.status, 200);
    assert.equal(listB.body.count, 0);

    for (const req of [
      { method: 'GET', url: `/api/budgets/${firstId}` },
      { method: 'PUT', url: `/api/budgets/${firstId}`, body: { amount: 1 } },
      { method: 'DELETE', url: `/api/budgets/${firstId}` },
    ]) {
      const res = await invokeApp(app, {
        ...req,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      assert.equal(res.status, 404);
    }

    // Owner deletes budget -> 200, second delete -> 404
    const deleted = await invokeApp(app, {
      method: 'DELETE',
      url: `/api/budgets/${firstId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(deleted.status, 200);

    const deletedAgain = await invokeApp(app, {
      method: 'DELETE',
      url: `/api/budgets/${firstId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(deletedAgain.status, 404);
  });

  it('handles MongoDB E11000 duplicate key race conditions with 409 and hides raw DB errors on 500', async () => {
    const restoreErrorStub = stubProperties(Budget, {
      async findOne() {
        return null;
      },
      async create() {
        const dupError = new Error('E11000 duplicate key error collection: budgets');
        dupError.code = 11000;
        throw dupError;
      },
    });

    try {
      const dupRes = await invokeApp(app, {
        method: 'POST',
        url: '/api/budgets',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { period: 'monthly', scope: 'overall', amount: 50000 },
      });
      assert.equal(dupRes.status, 409);
      assert.equal(dupRes.body.success, false);
    } finally {
      restoreErrorStub();
    }

    const restoreDbFailure = stubProperties(Budget, {
      find() {
        return {
          sort: async () => {
            throw new Error('Sensitive internal connection details');
          },
        };
      },
    });

    try {
      const failRes = await invokeApp(app, {
        url: '/api/budgets',
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      assert.equal(failRes.status, 500);
      assert.equal(failRes.body.success, false);
      assert.equal(failRes.body.message.includes('Sensitive'), false);
    } finally {
      restoreDbFailure();
    }
  });
});
