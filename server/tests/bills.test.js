import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import BillSubscription from '../models/BillSubscription.js';
import RecurringTransaction from '../models/RecurringTransaction.js';
import Transaction from '../models/Transaction.js';
import {
  computeNextBillingDueDate,
  estimateMonthlyBillingCost,
  estimateYearlyBillingCost,
} from '../controllers/billController.js';
import {
  addDaysToDateKey,
  getColomboTodayKey,
} from '../utils/recurringDateUtils.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Bills & Subscription Billing Helpers', () => {
  it('advances recurring due dates with month-end, quarterly, and leap-day anchor accuracy', () => {
    assert.equal(computeNextBillingDueDate('2026-01-31', '2026-01-31', 'monthly'), '2026-02-28');
    assert.equal(computeNextBillingDueDate('2026-01-31', '2026-02-28', 'monthly'), '2026-03-31');
    assert.equal(computeNextBillingDueDate('2026-01-31', '2026-01-31', 'quarterly'), '2026-04-30');
    assert.equal(computeNextBillingDueDate('2024-02-29', '2024-02-29', 'yearly'), '2025-02-28');
    assert.equal(computeNextBillingDueDate('2026-12-01', '2026-12-01', 'one_time'), null);
  });

  it('estimates monthly and yearly subscription costs accurately', () => {
    assert.equal(estimateMonthlyBillingCost(12000, 'yearly'), 1000);
    assert.equal(estimateYearlyBillingCost(1000, 'monthly'), 12000);
    assert.equal(estimateMonthlyBillingCost(3000, 'quarterly'), 1000);
    assert.equal(estimateYearlyBillingCost(3000, 'quarterly'), 12000);
  });
});

describe('Bills & Subscription Management API', () => {
  let prevJwtSecret;
  let restoreUser;
  let restoreBill;
  let restoreRecurring;
  let restoreTx;
  let userAId;
  let userBId;
  let tokenA;
  let tokenB;
  let billStore;
  let recurringStore;
  let txStore;

  const matchesQuery = (doc, query) => {
    for (const [key, expected] of Object.entries(query)) {
      if (String(doc[key]) !== String(expected)) return false;
    }
    return true;
  };

  const makeThenableList = (items) => {
    const promise = Promise.resolve(items);
    promise.sort = async () =>
      [...items].sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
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

    billStore = [];
    recurringStore = [];
    txStore = [];

    restoreUser = stubProperties(User, {
      findById(id) {
        return { select: async () => userMap.get(String(id)) || null };
      },
    });

    restoreBill = stubProperties(BillSubscription, {
      async create(doc) {
        const created = {
          _id: new mongoose.Types.ObjectId(),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...doc,
        };
        billStore.push(created);
        return created;
      },
      find(query) {
        return makeThenableList(billStore.filter((item) => matchesQuery(item, query)));
      },
      async findOne(query) {
        return billStore.find((item) => matchesQuery(item, query)) || null;
      },
      async findOneAndUpdate(query, update) {
        const item = billStore.find((entry) => matchesQuery(entry, query));
        if (!item) return null;
        Object.assign(item, update.$set, { updatedAt: new Date() });
        return item;
      },
      async findOneAndDelete(query) {
        const idx = billStore.findIndex((entry) => matchesQuery(entry, query));
        if (idx === -1) return null;
        return billStore.splice(idx, 1)[0];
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
        return makeThenableList(txStore.filter((item) => matchesQuery(item, query)));
      },
    });
  });

  afterEach(() => {
    restoreUser();
    restoreBill();
    restoreRecurring();
    restoreTx();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('requires authentication on all bill and subscription endpoints', async () => {
    const fakeId = String(new mongoose.Types.ObjectId());

    for (const req of [
      { method: 'GET', url: '/api/bills' },
      { method: 'POST', url: '/api/bills', body: {} },
      { method: 'GET', url: `/api/bills/${fakeId}` },
      { method: 'PUT', url: `/api/bills/${fakeId}`, body: { amount: 500 } },
      { method: 'PATCH', url: `/api/bills/${fakeId}/pay` },
      { method: 'PATCH', url: `/api/bills/${fakeId}/unpaid` },
      { method: 'DELETE', url: `/api/bills/${fakeId}` },
    ]) {
      const res = await invokeApp(app, req);
      assert.equal(res.status, 401);
    }
  });

  it('validates bill payloads and query filters', async () => {
    const todayKey = getColomboTodayKey();

    for (const badBody of [
      {},
      { name: 'Netflix', kind: 'invalid', amount: 2500, category: 'Subscriptions', billingFrequency: 'monthly', dueDate: todayKey },
      { name: 'Netflix', kind: 'subscription', amount: -10, category: 'Subscriptions', billingFrequency: 'monthly', dueDate: todayKey },
      { name: 'Netflix', kind: 'subscription', amount: 2500, category: 'Subscriptions', billingFrequency: 'biweekly', dueDate: todayKey },
      { name: 'Netflix', kind: 'subscription', amount: 2500, category: 'Subscriptions', billingFrequency: 'monthly', dueDate: '2026-02-30' },
      { name: 'Netflix', kind: 'subscription', amount: 2500, category: 'Subscriptions', billingFrequency: 'monthly', dueDate: todayKey, reminderDaysBefore: 45 },
    ]) {
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/bills',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: badBody,
      });
      assert.equal(res.status, 400);
    }

    assert.equal(
      (
        await invokeApp(app, {
          url: '/api/bills?kind=invalid',
          headers: { Authorization: `Bearer ${tokenA}` },
        })
      ).status,
      400
    );
  });

  it('tracks overdue, due-soon reminders, subscription cost summaries, recurring linkage, and pay/unpaid flows', async () => {
    const todayKey = getColomboTodayKey();
    const twoDaysAgo = addDaysToDateKey(todayKey, -2);
    const inTwoDays = addDaysToDateKey(todayKey, 2);

    // 1. Overdue one-time bill
    const overdueBill = await invokeApp(app, {
      method: 'POST',
      url: '/api/bills',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        name: 'Electricity Bill',
        kind: 'bill',
        provider: 'CEB',
        amount: 8500,
        category: 'Utilities',
        billingFrequency: 'one_time',
        dueDate: twoDaysAgo,
        reminderDaysBefore: 3,
      },
    });
    assert.equal(overdueBill.status, 201);
    assert.equal(overdueBill.body.data.effectiveStatus, 'overdue');
    assert.equal(overdueBill.body.data.isOverdue, true);
    const overdueId = overdueBill.body.data._id;

    // 2. Monthly subscription due in 2 days with recurring linkage
    const subRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/bills',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        name: 'Cloud Storage',
        kind: 'subscription',
        provider: 'Google One',
        amount: 1500,
        category: 'Subscriptions',
        billingFrequency: 'monthly',
        dueDate: inTwoDays,
        reminderDaysBefore: 5,
        linkRecurring: true,
      },
    });
    assert.equal(subRes.status, 201);
    assert.equal(subRes.body.data.isDueSoon, true);
    assert.ok(subRes.body.data.recurringRule);
    assert.equal(recurringStore.length, 1);
    const subId = subRes.body.data._id;

    // Check summary & upcoming reminders
    const listRes = await invokeApp(app, {
      url: '/api/bills',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.summary.overdueCount, 1);
    assert.equal(listRes.body.summary.dueSoonCount, 1);
    assert.equal(listRes.body.summary.monthlySubscriptionCost, 1500);
    assert.equal(listRes.body.summary.yearlySubscriptionCost, 18000);
    assert.equal(listRes.body.summary.upcomingReminders.length, 2);

    // Pay one-time bill -> creates expense transaction, marks paid
    const payBillRes = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/bills/${overdueId}/pay`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(payBillRes.status, 200);
    assert.equal(payBillRes.body.data.effectiveStatus, 'paid');
    assert.equal(txStore.length, 1);

    // Revert paid one-time bill back to unpaid
    const unpaidRes = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/bills/${overdueId}/unpaid`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(unpaidRes.status, 200);
    assert.equal(unpaidRes.body.data.status, 'unpaid');

    // Pay recurring subscription -> creates expense transaction AND advances dueDate to next month
    const paySubRes = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/bills/${subId}/pay`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(paySubRes.status, 200);
    assert.equal(paySubRes.body.data.paidCount, 1);
    assert.ok(paySubRes.body.data.dueDate > inTwoDays);
    assert.equal(txStore.length, 2);

    // Cross-user isolation: User B gets 0 on list and 404 on item routes
    const listB = await invokeApp(app, {
      url: '/api/bills',
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(listB.body.count, 0);

    for (const req of [
      { method: 'GET', url: `/api/bills/${subId}` },
      { method: 'PUT', url: `/api/bills/${subId}`, body: { amount: 1 } },
      { method: 'PATCH', url: `/api/bills/${subId}/pay` },
      { method: 'DELETE', url: `/api/bills/${subId}` },
    ]) {
      const res = await invokeApp(app, {
        ...req,
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      assert.equal(res.status, 404);
    }

    // Owner deletes bill -> 200
    assert.equal(
      (
        await invokeApp(app, {
          method: 'DELETE',
          url: `/api/bills/${overdueId}`,
          headers: { Authorization: `Bearer ${tokenA}` },
        })
      ).status,
      200
    );
  });
});
