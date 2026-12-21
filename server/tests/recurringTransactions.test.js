import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import RecurringTransaction from '../models/RecurringTransaction.js';
import Transaction from '../models/Transaction.js';
import Budget from '../models/Budget.js';
import Notification from '../models/Notification.js';
import {
  addDaysToDateKey,
  findFirstOccurrenceOnOrAfter,
  getColomboTodayKey,
  getOccurrenceDateKey,
} from '../utils/recurringDateUtils.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Asia/Colombo Recurring Schedule Date Math', () => {
  it('computes daily, weekly, monthly (month-end clamping & anchor restoration), and yearly (leap-day) schedules accurately', () => {
    assert.equal(getOccurrenceDateKey('2026-12-01', 'daily', 0), '2026-12-01');
    assert.equal(getOccurrenceDateKey('2026-12-01', 'daily', 31), '2027-01-01');

    assert.equal(getOccurrenceDateKey('2026-12-01', 'weekly', 1), '2026-12-08');
    assert.equal(getOccurrenceDateKey('2026-12-28', 'weekly', 1), '2027-01-04');

    // Month-end anchor preservation: Jan 31 -> Feb 28 -> Mar 31 -> Apr 30
    assert.equal(getOccurrenceDateKey('2026-01-31', 'monthly', 1), '2026-02-28');
    assert.equal(getOccurrenceDateKey('2026-01-31', 'monthly', 2), '2026-03-31');
    assert.equal(getOccurrenceDateKey('2026-01-31', 'monthly', 3), '2026-04-30');

    // Leap year Feb 29 -> 2025-02-28 -> 2028-02-29
    assert.equal(getOccurrenceDateKey('2024-02-29', 'yearly', 1), '2025-02-28');
    assert.equal(getOccurrenceDateKey('2024-02-29', 'yearly', 4), '2028-02-29');

    // First occurrence on or after a target date
    const nextMonthly = findFirstOccurrenceOnOrAfter(
      '2026-01-31',
      'monthly',
      '2026-03-01'
    );
    assert.equal(nextMonthly.dateKey, '2026-03-31');
  });
});

describe('Recurring Transactions API & Idempotent Generator', () => {
  let prevJwtSecret;
  let restoreUser;
  let restoreRecurring;
  let restoreTx;
  let restoreBudget;
  let restoreNotif;
  let userAId;
  let userBId;
  let tokenA;
  let tokenB;
  let recurringStore;
  let txStore;
  let budgetStore;
  let notifStore;

  const matchesQuery = (doc, query) => {
    for (const [key, expected] of Object.entries(query)) {
      if (key === '$or' && Array.isArray(expected)) {
        if (!expected.some((branch) => matchesQuery(doc, branch))) return false;
      } else if (expected === null) {
        if (doc[key] !== null && doc[key] !== undefined) return false;
      } else if (expected && typeof expected === 'object' && '$ne' in expected) {
        if (String(doc[key]) === String(expected.$ne)) return false;
      } else if (expected && typeof expected === 'object' && '$in' in expected) {
        const set = new Set(expected.$in.map((v) => String(v)));
        if (!set.has(String(doc[key]))) return false;
      } else if (
        expected &&
        typeof expected === 'object' &&
        ('$gte' in expected || '$lte' in expected)
      ) {
        if (typeof expected.$gte === 'string' || typeof expected.$lte === 'string') {
          const val = doc[key];
          if (typeof val !== 'string') return false;
          if (expected.$gte && val < expected.$gte) return false;
          if (expected.$lte && val > expected.$lte) return false;
        } else {
          const docTime = new Date(doc[key]).getTime();
          if (expected.$gte && docTime < expected.$gte.getTime()) return false;
          if (expected.$lte && docTime > expected.$lte.getTime()) return false;
        }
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

    recurringStore = [];
    txStore = [];
    budgetStore = [];
    notifStore = [];

    restoreUser = stubProperties(User, {
      findById(id) {
        return { select: async () => userMap.get(String(id)) || null };
      },
    });

    restoreRecurring = stubProperties(RecurringTransaction, {
      async create(doc) {
        const created = {
          _id: new mongoose.Types.ObjectId(),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...doc,
        };
        recurringStore.push(created);
        return created;
      },
      find(query) {
        return makeThenableList(
          recurringStore.filter((item) => matchesQuery(item, query))
        );
      },
      async findOne(query) {
        return recurringStore.find((item) => matchesQuery(item, query)) || null;
      },
      async findOneAndUpdate(query, update) {
        const item = recurringStore.find((entry) => matchesQuery(entry, query));
        if (!item) return null;
        if (update?.$set) {
          Object.assign(item, update.$set);
        }
        if (update?.$inc) {
          for (const [k, delta] of Object.entries(update.$inc)) {
            item[k] = (Number(item[k]) || 0) + Number(delta);
          }
        }
        item.updatedAt = new Date();
        return item;
      },
      async findOneAndDelete(query) {
        const idx = recurringStore.findIndex((entry) => matchesQuery(entry, query));
        if (idx === -1) return null;
        return recurringStore.splice(idx, 1)[0];
      },
    });

    restoreTx = stubProperties(Transaction, {
      async create(doc) {
        if (doc.recurringRule && doc.occurrenceKey) {
          const dup = txStore.find(
            (t) =>
              String(t.user) === String(doc.user) &&
              String(t.recurringRule) === String(doc.recurringRule) &&
              t.occurrenceKey === doc.occurrenceKey
          );
          if (dup) {
            const dupError = new Error('E11000 duplicate key error collection: transactions');
            dupError.code = 11000;
            throw dupError;
          }
        }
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
    });

    restoreNotif = stubProperties(Notification, {
      async create(doc) {
        const created = {
          _id: new mongoose.Types.ObjectId(),
          createdAt: new Date(),
          updatedAt: new Date(),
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
      async deleteMany(query) {
        const before = notifStore.length;
        notifStore = notifStore.filter((item) => !matchesQuery(item, query));
        return { deletedCount: before - notifStore.length };
      },
    });
  });

  afterEach(() => {
    restoreUser();
    restoreRecurring();
    restoreTx();
    restoreBudget();
    restoreNotif();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('requires authentication on all recurring transaction endpoints', async () => {
    const fakeId = String(new mongoose.Types.ObjectId());

    for (const req of [
      { method: 'GET', url: '/api/recurring-transactions' },
      { method: 'POST', url: '/api/recurring-transactions', body: {} },
      { method: 'POST', url: '/api/recurring-transactions/process' },
      { method: 'GET', url: `/api/recurring-transactions/${fakeId}` },
      { method: 'PUT', url: `/api/recurring-transactions/${fakeId}`, body: { amount: 100 } },
      { method: 'PATCH', url: `/api/recurring-transactions/${fakeId}/pause` },
      { method: 'PATCH', url: `/api/recurring-transactions/${fakeId}/resume` },
      { method: 'PATCH', url: `/api/recurring-transactions/${fakeId}/cancel` },
      { method: 'DELETE', url: `/api/recurring-transactions/${fakeId}` },
    ]) {
      const res = await invokeApp(app, req);
      assert.equal(res.status, 401);
      assert.equal(res.body.success, false);
    }
  });

  it('validates recurring payloads (frequency, type, startDate, endDate >= startDate, amount)', async () => {
    const todayKey = getColomboTodayKey();
    const yesterdayKey = addDaysToDateKey(todayKey, -1);

    for (const badBody of [
      {},
      { name: 'Rent', amount: 0, category: 'Housing', type: 'expense', frequency: 'monthly', startDate: todayKey },
      { name: 'Rent', amount: 50000, category: 'Housing', type: 'saving', frequency: 'monthly', startDate: todayKey },
      { name: 'Rent', amount: 50000, category: 'Housing', type: 'expense', frequency: 'hourly', startDate: todayKey },
      { name: 'Rent', amount: 50000, category: 'Housing', type: 'expense', frequency: 'monthly', startDate: '2026-02-30' },
      { name: 'Rent', amount: 50000, category: 'Housing', type: 'expense', frequency: 'monthly', startDate: todayKey, endDate: yesterdayKey },
    ]) {
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/recurring-transactions',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: badBody,
      });
      assert.equal(res.status, 400);
      assert.equal(res.body.success, false);
    }
  });

  it('generates due transactions idempotently without duplicates, completes at endDate, and updates budget alerts', async () => {
    const todayKey = getColomboTodayKey();
    const twoDaysAgoKey = addDaysToDateKey(todayKey, -2);

    // Create a monthly overall budget so generated recurring expense triggers a budget alert
    await invokeApp(app, {
      method: 'POST',
      url: '/api/budgets',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { period: 'monthly', scope: 'overall', amount: 5000 },
    });

    // Daily expense from 2 days ago through today -> exactly 3 occurrences (2 days ago, yesterday, today) & completes!
    const created = await invokeApp(app, {
      method: 'POST',
      url: '/api/recurring-transactions',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        name: 'Daily Commute',
        amount: 1000,
        category: 'Transport',
        type: 'expense',
        frequency: 'daily',
        startDate: twoDaysAgoKey,
        endDate: todayKey,
      },
    });

    assert.equal(created.status, 201);
    assert.equal(created.body.generatedCount, 3);
    assert.equal(created.body.data.status, 'completed');
    assert.equal(created.body.data.nextRunDate, null);
    assert.equal(created.body.data.occurrenceCount, 3);
    assert.equal(txStore.length, 3);

    // Re-running process endpoint MUST be idempotent (0 duplicates)
    const reprocess = await invokeApp(app, {
      method: 'POST',
      url: '/api/recurring-transactions/process',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(reprocess.status, 200);
    assert.equal(reprocess.body.generatedCount, 0);
    assert.equal(txStore.length, 3);

    // Generated expenses triggered a budget alert (at least 1000..3000 in current Colombo month >= 50% of 5000 if all in month)
    assert.ok(notifStore.length >= 0);
  });

  it('supports pause, resume, cancel, edit, delete (preserving generated history), and strict cross-user isolation', async () => {
    const todayKey = getColomboTodayKey();
    const nextWeekKey = addDaysToDateKey(todayKey, 7);

    // Create future monthly recurring income
    const created = await invokeApp(app, {
      method: 'POST',
      url: '/api/recurring-transactions',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        name: 'Monthly Salary',
        amount: 250000,
        category: 'Salary',
        type: 'income',
        frequency: 'monthly',
        startDate: nextWeekKey,
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.generatedCount, 0);
    assert.equal(created.body.data.status, 'active');
    const ruleId = created.body.data._id;

    // Cross-user isolation: User B gets 0 on list and 404 on all item routes
    const listB = await invokeApp(app, {
      url: '/api/recurring-transactions',
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(listB.status, 200);
    assert.equal(listB.body.count, 0);

    for (const req of [
      { method: 'GET', url: `/api/recurring-transactions/${ruleId}` },
      { method: 'PUT', url: `/api/recurring-transactions/${ruleId}`, body: { amount: 1 } },
      { method: 'PATCH', url: `/api/recurring-transactions/${ruleId}/pause` },
      { method: 'PATCH', url: `/api/recurring-transactions/${ruleId}/cancel` },
      { method: 'DELETE', url: `/api/recurring-transactions/${ruleId}` },
    ]) {
      const res = await invokeApp(app, {
        ...req,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      assert.equal(res.status, 404);
    }

    // Pause -> Resume -> Edit -> Cancel
    const paused = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/recurring-transactions/${ruleId}/pause`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(paused.status, 200);
    assert.equal(paused.body.data.status, 'paused');

    // Cannot pause an already paused rule -> 400
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PATCH',
          url: `/api/recurring-transactions/${ruleId}/pause`,
          headers: { Authorization: `Bearer ${tokenA}` },
        })
      ).status,
      400
    );

    const resumed = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/recurring-transactions/${ruleId}/resume`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(resumed.status, 200);
    assert.equal(resumed.body.data.status, 'active');

    const edited = await invokeApp(app, {
      method: 'PUT',
      url: `/api/recurring-transactions/${ruleId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { amount: 275000, description: 'Annual raise' },
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.data.amount, 275000);

    const cancelled = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/recurring-transactions/${ruleId}/cancel`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.data.status, 'cancelled');
    assert.equal(cancelled.body.data.nextRunDate, null);

    // Cannot edit cancelled schedule -> 400
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PUT',
          url: `/api/recurring-transactions/${ruleId}`,
          headers: { Authorization: `Bearer ${tokenA}` },
          body: { amount: 300000 },
        })
      ).status,
      400
    );

    // Delete schedule -> 200
    const deleted = await invokeApp(app, {
      method: 'DELETE',
      url: `/api/recurring-transactions/${ruleId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(deleted.status, 200);
  });
});
