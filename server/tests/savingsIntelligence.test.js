import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import SavingsGoal from '../models/SavingsGoal.js';
import SavingsPlan from '../models/SavingsPlan.js';
import Transaction from '../models/Transaction.js';
import BillSubscription from '../models/BillSubscription.js';
import Notification from '../models/Notification.js';
import Budget from '../models/Budget.js';
import {
  buildGoalMilestoneCopy,
  evaluateGoalMilestone,
} from '../services/goalMilestoneService.js';
import { getColomboTodayKey } from '../utils/recurringDateUtils.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Goal Milestones Evaluation & Positive Messaging', () => {
  it('evaluates 25%, 50%, 75%, and 100% milestones accurately with supportive copy', () => {
    assert.equal(evaluateGoalMilestone(10000, 2499), null);
    assert.equal(evaluateGoalMilestone(10000, 2500), '25');
    assert.equal(evaluateGoalMilestone(10000, 5000), '50');
    assert.equal(evaluateGoalMilestone(10000, 7500), '75');
    assert.equal(evaluateGoalMilestone(10000, 10000), '100');

    for (const thresholdKey of ['25', '50', '75', '100']) {
      const copy = buildGoalMilestoneCopy({
        thresholdKey,
        goalName: 'Emergency Fund',
        targetAmount: 100000,
        savedAmount: Number(thresholdKey) * 1000,
        remainingAmount: 100000 - Number(thresholdKey) * 1000,
        percentageUsed: Number(thresholdKey),
      });
      assert.ok(copy.title.length > 0);
      assert.ok(copy.message.length > 0);
      assert.equal(copy.severity, 'positive');
    }
  });
});

describe('Phase 3 Savings Intelligence, Plans & Goal Milestones API', () => {
  let prevJwtSecret;
  let restoreUser;
  let restoreGoal;
  let restorePlan;
  let restoreTx;
  let restoreBill;
  let restoreNotif;
  let restoreBudget;
  let userAId;
  let userBId;
  let tokenA;
  let tokenB;
  let goalStore;
  let planStore;
  let txStore;
  let billStore;
  let notifStore;

  const matchesQuery = (doc, query) => {
    for (const [key, expected] of Object.entries(query)) {
      if (expected && typeof expected === 'object' && '$in' in expected) {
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

    goalStore = [];
    planStore = [];
    txStore = [];
    billStore = [];
    notifStore = [];

    restoreUser = stubProperties(User, {
      findById(id) {
        return { select: async () => userMap.get(String(id)) || null };
      },
    });

    restoreGoal = stubProperties(SavingsGoal, {
      async create(doc) {
        const created = {
          _id: new mongoose.Types.ObjectId(),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...doc,
        };
        goalStore.push(created);
        return created;
      },
      find(query) {
        return makeThenableList(goalStore.filter((g) => matchesQuery(g, query)));
      },
      async findOne(query) {
        return goalStore.find((g) => matchesQuery(g, query)) || null;
      },
      async findOneAndUpdate(query, update) {
        const item = goalStore.find((g) => matchesQuery(g, query));
        if (!item) return null;
        Object.assign(item, update.$set, { updatedAt: new Date() });
        return item;
      },
      async findOneAndDelete(query) {
        const idx = goalStore.findIndex((g) => matchesQuery(g, query));
        if (idx === -1) return null;
        return goalStore.splice(idx, 1)[0];
      },
    });

    restorePlan = stubProperties(SavingsPlan, {
      async create(doc) {
        const created = {
          _id: new mongoose.Types.ObjectId(),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...doc,
        };
        planStore.push(created);
        return created;
      },
      find(query) {
        return makeThenableList(planStore.filter((p) => matchesQuery(p, query)));
      },
      async findOne(query) {
        return planStore.find((p) => matchesQuery(p, query)) || null;
      },
      async findOneAndUpdate(query, update) {
        const item = planStore.find((p) => matchesQuery(p, query));
        if (!item) return null;
        Object.assign(item, update.$set, { updatedAt: new Date() });
        return item;
      },
      async findOneAndDelete(query) {
        const idx = planStore.findIndex((p) => matchesQuery(p, query));
        if (idx === -1) return null;
        return planStore.splice(idx, 1)[0];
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
        return makeThenableList(txStore.filter((t) => matchesQuery(t, query)));
      },
    });

    restoreBill = stubProperties(BillSubscription, {
      find(query) {
        return makeThenableList(billStore.filter((b) => matchesQuery(b, query)));
      },
    });

    restoreBudget = stubProperties(Budget, {
      find() {
        return makeThenableList([]);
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
        return makeThenableList(notifStore.filter((n) => matchesQuery(n, query)));
      },
      async findOneAndUpdate(query, update) {
        const item = notifStore.find((n) => matchesQuery(n, query));
        if (!item) return null;
        Object.assign(item, update.$set, { updatedAt: new Date() });
        return item;
      },
      async deleteMany(query) {
        const before = notifStore.length;
        notifStore = notifStore.filter((n) => !matchesQuery(n, query));
        return { deletedCount: before - notifStore.length };
      },
    });
  });

  afterEach(() => {
    restoreUser();
    restoreGoal();
    restorePlan();
    restoreTx();
    restoreBill();
    restoreBudget();
    restoreNotif();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('requires authentication on savings plans and savings intelligence endpoints', async () => {
    assert.equal((await invokeApp(app, { url: '/api/savings-plans' })).status, 401);
    assert.equal((await invokeApp(app, { url: '/api/savings-intelligence' })).status, 401);
  });

  it('supports savings plans lifecycle, explicit user-confirmed contributions, milestone notifications, and cross-user isolation', async () => {
    const todayKey = getColomboTodayKey();

    // Create a goal for User A
    const goalRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/savings-goals',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        name: 'Emergency Fund',
        targetAmount: 100000,
        savedAmount: 20000,
        category: 'Emergency Fund',
      },
    });
    assert.equal(goalRes.status, 201);
    const goalId = goalRes.body.goal._id;

    // User B cannot create a plan on User A's goal -> 404
    const spoofPlan = await invokeApp(app, {
      method: 'POST',
      url: '/api/savings-plans',
      headers: { Authorization: `Bearer ${tokenB}` },
      body: {
        goalId,
        contributionAmount: 10000,
        frequency: 'monthly',
        startDate: todayKey,
      },
    });
    assert.equal(spoofPlan.status, 404);

    // User A creates a monthly savings plan
    const planRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/savings-plans',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        goalId,
        name: 'Monthly Emergency Boost',
        contributionAmount: 10000,
        frequency: 'monthly',
        startDate: todayKey,
      },
    });
    assert.equal(planRes.status, 201);
    assert.equal(planRes.body.data.status, 'active');
    assert.ok(planRes.body.data.autoTransferDisclaimer.includes('never move bank funds'));
    const planId = planRes.body.data._id;

    // Pause -> cannot record while paused -> Resume
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PATCH',
          url: `/api/savings-plans/${planId}/pause`,
          headers: { Authorization: `Bearer ${tokenA}` },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await invokeApp(app, {
          method: 'POST',
          url: `/api/savings-plans/${planId}/record-contribution`,
          headers: { Authorization: `Bearer ${tokenA}` },
        })
      ).status,
      400
    );
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PATCH',
          url: `/api/savings-plans/${planId}/resume`,
          headers: { Authorization: `Bearer ${tokenA}` },
        })
      ).status,
      200
    );

    // Explicitly confirm contribution (+10,000 -> 30,000 / 100,000 = 30% -> triggers 25% goal milestone!)
    const contribRes = await invokeApp(app, {
      method: 'POST',
      url: `/api/savings-plans/${planId}/record-contribution`,
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { recordTransaction: true },
    });
    assert.equal(contribRes.status, 200);
    assert.equal(contribRes.body.goal.savedAmount, 30000);
    assert.equal(txStore.length, 1);
    assert.equal(txStore[0].type, 'saving');

    // Milestone notification for 25% persisted in Notification Center without duplicates
    const notifs = await invokeApp(app, {
      url: '/api/notifications',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(notifs.status, 200);
    const milestoneNotif = notifs.body.data.find((n) => n.type === 'goal_milestone');
    assert.ok(milestoneNotif);
    assert.equal(milestoneNotif.thresholdKey, '25');
    assert.equal(milestoneNotif.severity, 'positive');

    // Cross-user isolation on plans
    assert.equal(
      (
        await invokeApp(app, {
          method: 'DELETE',
          url: `/api/savings-plans/${planId}`,
          headers: { Authorization: `Bearer ${tokenB}` },
        })
      ).status,
      404
    );
  });

  it('computes grounded smart savings recommendations and goal forecasts with assumptions', async () => {
    const todayKey = getColomboTodayKey();

    txStore.push(
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Monthly Salary',
        amount: 200000,
        category: 'Salary',
        type: 'income',
        date: new Date(`${todayKey}T00:00:00.000Z`),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Dining & Groceries',
        amount: 60000,
        category: 'Food',
        type: 'expense',
        date: new Date(`${todayKey}T00:00:00.000Z`),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        user: userAId,
        name: 'Monthly Savings Transfer',
        amount: 20000,
        category: 'Savings',
        type: 'saving',
        date: new Date(`${todayKey}T00:00:00.000Z`),
      }
    );

    const goalId = new mongoose.Types.ObjectId();
    goalStore.push({
      _id: goalId,
      user: userAId,
      name: 'New Laptop',
      targetAmount: 240000,
      savedAmount: 60000,
      category: 'Technology',
      targetDate: new Date('2027-12-20T00:00:00.000Z'),
    });

    planStore.push({
      _id: new mongoose.Types.ObjectId(),
      user: userAId,
      goal: goalId,
      name: 'Laptop Plan',
      contributionAmount: 30000,
      frequency: 'monthly',
      startDate: todayKey,
      status: 'active',
    });

    const res = await invokeApp(app, {
      url: '/api/savings-intelligence',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.summary.avgMonthlyIncome, 200000);
    assert.equal(res.body.data.summary.avgMonthlyExpenses, 60000);
    assert.equal(res.body.data.summary.monthlySurplus, 120000);
    assert.ok(res.body.data.recommendations.length >= 2);

    const forecast = res.body.data.forecasts[0];
    assert.equal(forecast.goalName, 'New Laptop');
    assert.equal(forecast.baselineMonthlyRate, 30000);
    assert.ok(forecast.estimatedCompletionDate);
    assert.ok(forecast.optimisticCompletionDate <= forecast.estimatedCompletionDate);
    assert.ok(forecast.conservativeCompletionDate >= forecast.estimatedCompletionDate);
    assert.ok(forecast.assumptions.length >= 1);
    assert.ok(forecast.uncertaintyNote.length > 0);
  });
});
