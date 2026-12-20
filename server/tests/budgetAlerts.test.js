import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import Budget from '../models/Budget.js';
import Transaction from '../models/Transaction.js';
import Notification from '../models/Notification.js';
import {
  buildSupportiveBudgetAlertCopy,
  evaluateBudgetThreshold,
} from '../services/budgetAlertService.js';
import { getBudgetPeriodRange } from '../utils/budgetDateUtils.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Budget Alert Threshold Evaluation & Supportive Copy', () => {
  it('evaluates 50%, 75%, 90%, 100%, and over-100% thresholds accurately', () => {
    assert.equal(evaluateBudgetThreshold(10000, 0), null);
    assert.equal(evaluateBudgetThreshold(10000, 4999.99), null);
    assert.equal(evaluateBudgetThreshold(10000, 5000), '50');
    assert.equal(evaluateBudgetThreshold(10000, 7499), '50');
    assert.equal(evaluateBudgetThreshold(10000, 7500), '75');
    assert.equal(evaluateBudgetThreshold(10000, 8999), '75');
    assert.equal(evaluateBudgetThreshold(10000, 9000), '90');
    // 99.99% must stay at 90% and not prematurely trigger 100%
    assert.equal(evaluateBudgetThreshold(10000, 9999), '90');
    assert.equal(evaluateBudgetThreshold(10000, 10000), '100');
    assert.equal(evaluateBudgetThreshold(10000, 10000.01), 'exceeded');
    assert.equal(evaluateBudgetThreshold(10000, 12500), 'exceeded');
  });

  it('generates positive, supportive, non-shaming messaging for every threshold', () => {
    for (const thresholdKey of ['50', '75', '90', '100', 'exceeded']) {
      const copy = buildSupportiveBudgetAlertCopy({
        thresholdKey,
        period: 'monthly',
        scope: 'category',
        category: 'Food',
        periodLabel: 'December 2026',
        budgetAmount: 20000,
        spentAmount: thresholdKey === 'exceeded' ? 22000 : 15000,
        remainingAmount: thresholdKey === 'exceeded' ? -2000 : 5000,
        percentageUsed: thresholdKey === 'exceeded' ? 110 : 75,
      });

      assert.ok(copy);
      assert.ok(copy.title.length > 0);
      assert.ok(copy.message.length > 0);
      assert.equal(copy.isOverBudget, thresholdKey === 'exceeded');
      assert.equal(/failed|shame|bad|terrible|guilty/i.test(copy.message), false);
    }
  });
});

describe('Smart Budget Alerts & Notification Center API', () => {
  let prevJwtSecret;
  let restoreUser;
  let restoreBudget;
  let restoreTx;
  let restoreNotif;
  let userAId;
  let userBId;
  let tokenA;
  let tokenB;
  let budgetStore;
  let txStore;
  let notifStore;

  const matchesQuery = (doc, query) => {
    for (const [key, expected] of Object.entries(query)) {
      if (expected && typeof expected === 'object' && '$ne' in expected) {
        if (String(doc[key]) === String(expected.$ne)) return false;
      } else if (expected && typeof expected === 'object' && '$in' in expected) {
        const set = new Set(expected.$in.map((v) => String(v)));
        if (!set.has(String(doc[key]))) return false;
      } else if (
        expected &&
        typeof expected === 'object' &&
        ('$gte' in expected || '$lte' in expected)
      ) {
        const docTime = new Date(doc[key]).getTime();
        if (expected.$gte && docTime < expected.$gte.getTime()) return false;
        if (expected.$lte && docTime > expected.$lte.getTime()) return false;
      } else if (typeof expected === 'boolean') {
        if (Boolean(doc[key]) !== expected) return false;
      } else if (String(doc[key]) !== String(expected)) {
        return false;
      }
    }
    return true;
  };

  const makeThenableList = (items) => {
    const promise = Promise.resolve(items);
    promise.sort = async () =>
      [...items].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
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

    budgetStore = [];
    txStore = [];
    notifStore = [];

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
        return makeThenableList(budgetStore.filter((item) => matchesQuery(item, query)));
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
      async create(doc) {
        const created = {
          _id: new mongoose.Types.ObjectId(),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...doc,
        };
        txStore.push(created);
        return created;
      },
      find(query) {
        return makeThenableList(txStore.filter((tx) => matchesQuery(tx, query)));
      },
      async findOne(query) {
        return txStore.find((tx) => matchesQuery(tx, query)) || null;
      },
      async findOneAndUpdate(query, update) {
        const item = txStore.find((tx) => matchesQuery(tx, query));
        if (!item) return null;
        Object.assign(item, update.$set, { updatedAt: new Date() });
        return item;
      },
      async findOneAndDelete(query) {
        const idx = txStore.findIndex((tx) => matchesQuery(tx, query));
        if (idx === -1) return null;
        return txStore.splice(idx, 1)[0];
      },
    });

    let notifTick = 0;
    restoreNotif = stubProperties(Notification, {
      async create(doc) {
        const duplicate = notifStore.find(
          (item) =>
            String(item.user) === String(doc.user) &&
            String(item.budget) === String(doc.budget) &&
            item.periodKey === doc.periodKey &&
            item.thresholdKey === doc.thresholdKey
        );
        if (duplicate) {
          const dupError = new Error('E11000 duplicate key error collection: notifications');
          dupError.code = 11000;
          throw dupError;
        }
        notifTick += 1000;
        const created = {
          _id: new mongoose.Types.ObjectId(),
          createdAt: new Date(Date.now() + notifTick),
          updatedAt: new Date(Date.now() + notifTick),
          ...doc,
        };
        notifStore.push(created);
        return created;
      },
      find(query) {
        return makeThenableList(notifStore.filter((item) => matchesQuery(item, query)));
      },
      async findOneAndUpdate(query, update) {
        const item = notifStore.find((entry) => matchesQuery(entry, query));
        if (!item) return null;
        Object.assign(item, update.$set, { updatedAt: new Date() });
        return item;
      },
      async updateMany(query, update) {
        let modifiedCount = 0;
        for (const item of notifStore) {
          if (matchesQuery(item, query)) {
            Object.assign(item, update.$set, { updatedAt: new Date() });
            modifiedCount += 1;
          }
        }
        return { modifiedCount };
      },
      async deleteMany(query) {
        const before = notifStore.length;
        notifStore = notifStore.filter((item) => !matchesQuery(item, query));
        return { deletedCount: before - notifStore.length };
      },
    });
  });

  afterEach(() => {
    restoreUser();
    restoreBudget();
    restoreTx();
    restoreNotif();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('requires authentication on all notification endpoints', async () => {
    const fakeId = String(new mongoose.Types.ObjectId());

    for (const req of [
      { method: 'GET', url: '/api/notifications' },
      { method: 'POST', url: '/api/notifications/refresh' },
      { method: 'PATCH', url: '/api/notifications/read-all' },
      { method: 'PATCH', url: '/api/notifications/dismiss-all' },
      { method: 'PATCH', url: `/api/notifications/${fakeId}/read` },
      { method: 'PATCH', url: `/api/notifications/${fakeId}/dismiss` },
    ]) {
      const res = await invokeApp(app, req);
      assert.equal(res.status, 401);
      assert.equal(res.body.success, false);
    }
  });

  it('triggers 50%, 75%, 90%, 100%, and exceeded alerts from real spending without duplicating thresholds (monthly & weekly)', async () => {
    const weeklyRange = getBudgetPeriodRange('weekly');
    const inPeriodDate = new Date(weeklyRange.startDate.getTime() + 60 * 60 * 1000).toISOString();

    // Create Monthly Food budget (10,000) and Weekly Overall budget (10,000)
    await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { period: 'monthly', scope: 'category', category: 'Food', amount: 10000 },
    });
    await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { period: 'weekly', scope: 'overall', amount: 10000 },
    });

    // Income transaction of 50,000 must NOT trigger any budget alerts
    await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        name: 'Salary',
        amount: 50000,
        category: 'Food',
        type: 'income',
        date: inPeriodDate,
      },
    });

    let res = await invokeApp(app, {
      url: '/api/notifications',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.count, 0);

    // Step 1: 50% (5,000) -> triggers '50' for both monthly Food and weekly overall
    await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        name: 'Groceries 1',
        amount: 5000,
        category: 'Food',
        type: 'expense',
        date: inPeriodDate,
      },
    });

    // Step 1b: add 500 (55%) -> still in 50% tier, MUST NOT duplicate '50'
    await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        name: 'Snacks',
        amount: 500,
        category: 'Food',
        type: 'expense',
        date: inPeriodDate,
      },
    });

    res = await invokeApp(app, {
      url: '/api/notifications',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(res.body.count, 2);
    assert.ok(res.body.data.every((n) => n.thresholdKey === '50'));
    assert.ok(res.body.data.some((n) => n.budgetPeriod === 'monthly'));
    assert.ok(res.body.data.some((n) => n.budgetPeriod === 'weekly'));

    // Step 2: +2,000 -> 7,500 (75%) -> adds '75'
    await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { name: 'Groceries 2', amount: 2000, category: 'Food', type: 'expense', date: inPeriodDate },
    });

    // Step 3: +1,500 -> 9,000 (90%) -> adds '90'
    await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { name: 'Groceries 3', amount: 1500, category: 'Food', type: 'expense', date: inPeriodDate },
    });

    // Step 4: +1,000 -> 10,000 (100%) -> adds '100'
    await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { name: 'Groceries 4', amount: 1000, category: 'Food', type: 'expense', date: inPeriodDate },
    });

    // Step 5: +1,500 -> 11,500 (115% > 100%) -> adds 'exceeded'
    await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { name: 'Dinner Out', amount: 1500, category: 'Food', type: 'expense', date: inPeriodDate },
    });

    // Step 5b: +500 -> 12,000 (120%) -> MUST NOT duplicate 'exceeded', updates figures
    await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { name: 'Coffee', amount: 500, category: 'Food', type: 'expense', date: inPeriodDate },
    });

    res = await invokeApp(app, {
      url: '/api/notifications',
      headers: { Authorization: `Bearer ${tokenA}` },
    });

    const monthlyThresholds = res.body.data
      .filter((n) => n.budgetPeriod === 'monthly')
      .map((n) => n.thresholdKey)
      .sort();
    assert.deepEqual(monthlyThresholds, ['100', '50', '75', '90', 'exceeded']);

    const monthlyExceeded = res.body.data.find(
      (n) => n.budgetPeriod === 'monthly' && n.thresholdKey === 'exceeded'
    );
    assert.equal(monthlyExceeded.isOverBudget, true);
    assert.equal(monthlyExceeded.spentAmount, 12000);
    assert.equal(monthlyExceeded.percentageUsed, 120);
  });

  it('reconciles alerts properly after transaction edits, transaction deletions, and budget deletions', async () => {
    const monthlyRange = getBudgetPeriodRange('monthly');
    const inMonthDate = new Date(monthlyRange.startDate.getTime() + 60 * 60 * 1000).toISOString();

    const budgetRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { period: 'monthly', scope: 'category', category: 'Transport', amount: 10000 },
    });
    const budgetId = budgetRes.body.data._id;

    // Create expense of 11,000 (110% -> exceeded)
    const txRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        name: 'Flight Ticket',
        amount: 11000,
        category: 'Transport',
        type: 'expense',
        date: inMonthDate,
      },
    });
    const txId = txRes.body.data._id;

    let notifs = await invokeApp(app, {
      url: '/api/notifications',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(notifs.body.count, 1);
    assert.equal(notifs.body.data[0].thresholdKey, 'exceeded');

    // Edit transaction down to 6,000 (60% -> stale 'exceeded' removed, '50' created)
    await invokeApp(app, {
      method: 'PUT',
      url: `/api/transactions/${txId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { amount: 6000 },
    });

    notifs = await invokeApp(app, {
      url: '/api/notifications',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(notifs.body.count, 1);
    assert.equal(notifs.body.data[0].thresholdKey, '50');
    assert.equal(notifs.body.data[0].spentAmount, 6000);

    // Delete transaction -> spending drops to 0% -> '50' alert removed
    await invokeApp(app, {
      method: 'DELETE',
      url: `/api/transactions/${txId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });

    notifs = await invokeApp(app, {
      url: '/api/notifications',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(notifs.body.count, 0);

    // Re-trigger an alert, then delete the budget -> alerts cleaned up
    await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { name: 'Fuel', amount: 8000, category: 'Transport', type: 'expense', date: inMonthDate },
    });
    assert.equal(
      (
        await invokeApp(app, {
          url: '/api/notifications',
          headers: { Authorization: `Bearer ${tokenA}` },
        })
      ).body.count,
      1
    );

    await invokeApp(app, {
      method: 'DELETE',
      url: `/api/budgets/${budgetId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });

    notifs = await invokeApp(app, {
      url: '/api/notifications',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(notifs.body.count, 0);
  });

  it('supports read/unread states, dismissal without re-triggering, validation, and strict per-user isolation', async () => {
    const monthlyRange = getBudgetPeriodRange('monthly');
    const inMonthDate = new Date(monthlyRange.startDate.getTime() + 60 * 60 * 1000).toISOString();

    await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { period: 'monthly', scope: 'overall', amount: 10000 },
    });

    await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { name: 'Rent Share', amount: 7800, category: 'Housing', type: 'expense', date: inMonthDate },
    });

    // User A sees 1 unread notification
    const initial = await invokeApp(app, {
      url: '/api/notifications',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(initial.status, 200);
    assert.equal(initial.body.count, 1);
    assert.equal(initial.body.unreadCount, 1);
    const notifId = initial.body.data[0]._id;

    // Invalid filter query & invalid ObjectId & invalid isRead type -> 400
    assert.equal(
      (
        await invokeApp(app, {
          url: '/api/notifications?filter=invalid',
          headers: { Authorization: `Bearer ${tokenA}` },
        })
      ).status,
      400
    );
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PATCH',
          url: '/api/notifications/bad-id/read',
          headers: { Authorization: `Bearer ${tokenA}` },
        })
      ).status,
      400
    );
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PATCH',
          url: `/api/notifications/${notifId}/read`,
          headers: { Authorization: `Bearer ${tokenA}` },
          body: { isRead: 'yes' },
        })
      ).status,
      400
    );

    // Per-user isolation: User B sees 0 notifications and gets 404 on read/dismiss of User A's notification
    const listB = await invokeApp(app, {
      url: '/api/notifications',
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(listB.status, 200);
    assert.equal(listB.body.count, 0);

    assert.equal(
      (
        await invokeApp(app, {
          method: 'PATCH',
          url: `/api/notifications/${notifId}/read`,
          headers: { Authorization: `Bearer ${tokenB}` },
        })
      ).status,
      404
    );
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PATCH',
          url: `/api/notifications/${notifId}/dismiss`,
          headers: { Authorization: `Bearer ${tokenB}` },
        })
      ).status,
      404
    );

    // Mark as read -> unread filter returns 0, all filter returns 1 with unreadCount 0
    const markedRead = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/notifications/${notifId}/read`,
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { isRead: true },
    });
    assert.equal(markedRead.status, 200);
    assert.equal(markedRead.body.data.isRead, true);

    const unreadOnly = await invokeApp(app, {
      url: '/api/notifications?filter=unread',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(unreadOnly.body.count, 0);
    assert.equal(unreadOnly.body.unreadCount, 0);

    // Toggle back to unread -> mark-all-read resets unreadCount to 0
    await invokeApp(app, {
      method: 'PATCH',
      url: `/api/notifications/${notifId}/read`,
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { isRead: false },
    });
    const readAll = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/notifications/read-all',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(readAll.status, 200);
    assert.equal(readAll.body.unreadCount, 0);

    // Dismiss notification -> disappears from active list AND stays dismissed after refresh / another small expense in same tier
    const dismissed = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/notifications/${notifId}/dismiss`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(dismissed.status, 200);

    // Second dismiss -> 404
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PATCH',
          url: `/api/notifications/${notifId}/dismiss`,
          headers: { Authorization: `Bearer ${tokenA}` },
        })
      ).status,
      404
    );

    // Adding 200 (now 80%, still 75% tier) and refreshing MUST NOT recreate dismissed '75' notification
    await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { name: 'Water Bill', amount: 200, category: 'Utilities', type: 'expense', date: inMonthDate },
    });

    const refreshed = await invokeApp(app, {
      method: 'POST',
      url: '/api/notifications/refresh',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.body.count, 0);
  });
});
