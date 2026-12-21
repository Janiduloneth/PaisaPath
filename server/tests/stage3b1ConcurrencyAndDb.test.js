import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import Budget from '../models/Budget.js';
import Transaction from '../models/Transaction.js';
import SavingsGoal from '../models/SavingsGoal.js';
import BillSubscription from '../models/BillSubscription.js';
import Notification from '../models/Notification.js';
import NetWorthItem from '../models/NetWorthItem.js';
import NetWorthSnapshot from '../models/NetWorthSnapshot.js';
import DebtAccount from '../models/DebtAccount.js';
import UserPreference from '../models/UserPreference.js';
import { buildMongoConnectionOptions } from '../config/db.js';
import { syncBudgetAlertsForUser } from '../services/budgetAlertService.js';
import { syncGoalMilestonesForUser } from '../services/goalMilestoneService.js';
import { syncFinancialRemindersForUser } from '../services/financialReminderService.js';
import { createPerUserSyncCoordinator } from '../utils/syncCoordinator.js';
import { getBudgetPeriodRange } from '../utils/budgetDateUtils.js';
import {
  addDaysToDateKey,
  getColomboTodayKey,
} from '../utils/recurringDateUtils.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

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
      const t = new Date(doc[key]).getTime();
      if (expected.$gte && t < expected.$gte.getTime()) return false;
      if (expected.$lte && t > expected.$lte.getTime()) return false;
    } else if (typeof expected === 'boolean') {
      if (Boolean(doc[key]) !== expected) return false;
    } else if (String(doc[key]) !== String(expected)) {
      return false;
    }
  }
  return true;
};

describe('Stage 3B-1 — MongoDB Connection Hardening & Pool Option Parsing', () => {
  it('builds safe defaults in dev/test and disables autoIndex with warm minPoolSize in production', () => {
    const devOpts = buildMongoConnectionOptions({ NODE_ENV: 'development' });
    assert.equal(devOpts.maxPoolSize, 25);
    assert.equal(devOpts.minPoolSize, 0);
    assert.equal(devOpts.maxIdleTimeMS, 60_000);
    assert.equal(devOpts.connectTimeoutMS, 10_000);
    assert.equal(devOpts.serverSelectionTimeoutMS, 10_000);
    assert.equal(devOpts.socketTimeoutMS, 45_000);
    assert.equal(devOpts.heartbeatFrequencyMS, 10_000);
    assert.equal(devOpts.retryWrites, true);
    assert.equal(devOpts.retryReads, true);
    assert.equal(devOpts.autoIndex, true);

    const prodOpts = buildMongoConnectionOptions({ NODE_ENV: 'production' });
    assert.equal(prodOpts.maxPoolSize, 25);
    assert.equal(prodOpts.minPoolSize, 2);
    assert.equal(prodOpts.autoIndex, false);
    assert.equal(prodOpts.retryWrites, true);
    assert.equal(prodOpts.retryReads, true);
  });

  it('validates, bounds, and safely falls back on invalid connection environment variables', () => {
    const custom = buildMongoConnectionOptions({
      NODE_ENV: 'production',
      MONGO_MAX_POOL_SIZE: '40',
      MONGO_MIN_POOL_SIZE: '6',
      MONGO_MAX_IDLE_TIME_MS: '90000',
      MONGO_CONNECT_TIMEOUT_MS: '15000',
      MONGO_SERVER_SELECTION_TIMEOUT_MS: '12000',
      MONGO_SOCKET_TIMEOUT_MS: '60000',
    });
    assert.equal(custom.maxPoolSize, 40);
    assert.equal(custom.minPoolSize, 6);
    assert.equal(custom.maxIdleTimeMS, 90_000);
    assert.equal(custom.connectTimeoutMS, 15_000);
    assert.equal(custom.serverSelectionTimeoutMS, 12_000);
    assert.equal(custom.socketTimeoutMS, 60_000);
    assert.equal(custom.autoIndex, false);

    // Clamps extreme upper values and keeps minPoolSize <= maxPoolSize
    const clamped = buildMongoConnectionOptions({
      NODE_ENV: 'production',
      MONGO_MAX_POOL_SIZE: '9999',
      MONGO_MIN_POOL_SIZE: '500',
      MONGO_MAX_IDLE_TIME_MS: '9999999',
      MONGO_CONNECT_TIMEOUT_MS: '999999',
    });
    assert.equal(clamped.maxPoolSize, 100);
    assert.equal(clamped.minPoolSize, 100);
    assert.equal(clamped.maxIdleTimeMS, 300_000);
    assert.equal(clamped.connectTimeoutMS, 60_000);

    const minExceedsMax = buildMongoConnectionOptions({
      NODE_ENV: 'production',
      MONGO_MAX_POOL_SIZE: '10',
      MONGO_MIN_POOL_SIZE: '25',
    });
    assert.equal(minExceedsMax.maxPoolSize, 10);
    assert.equal(minExceedsMax.minPoolSize, 10);

    // Malformed / negative / zero values fall back safely to defaults
    const invalid = buildMongoConnectionOptions({
      NODE_ENV: 'production',
      MONGO_MAX_POOL_SIZE: '0',
      MONGO_MIN_POOL_SIZE: '-3',
      MONGO_MAX_IDLE_TIME_MS: '25ms',
      MONGO_CONNECT_TIMEOUT_MS: '12.5',
      MONGO_SOCKET_TIMEOUT_MS: 'not-a-number',
    });
    assert.equal(invalid.maxPoolSize, 25);
    assert.equal(invalid.minPoolSize, 2);
    assert.equal(invalid.maxIdleTimeMS, 60_000);
    assert.equal(invalid.connectTimeoutMS, 10_000);
    assert.equal(invalid.socketTimeoutMS, 45_000);
  });
});

describe('Stage 3B-1 — NetWorthSnapshot Concurrent E11000 Retry & Error Propagation', () => {
  let prevJwtSecret;
  let userId;
  let token;
  let restoreUser;

  beforeEach(() => {
    prevJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    userId = new mongoose.Types.ObjectId();
    token = jwt.sign({ id: String(userId) }, TEST_JWT_SECRET, { algorithm: 'HS256' });
    restoreUser = stubProperties(User, {
      findById(id) {
        return {
          select: async () =>
            String(id) === String(userId)
              ? { _id: userId, name: 'Alice', email: 'alice@example.com', tokenVersion: 0 }
              : null,
        };
      },
    });
  });

  afterEach(() => {
    restoreUser();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('retries E11000 snapshot upsert after re-reading latest concurrent totals and produces one accurate snapshot', async () => {
    const itemsStore = [];
    const snapshotsStore = [];
    let upsertCalls = 0;

    const restoreItems = stubProperties(NetWorthItem, {
      async create(doc) {
        const created = { _id: new mongoose.Types.ObjectId(), ...doc };
        itemsStore.push(created);
        return created;
      },
      async find(q) {
        return itemsStore.filter((i) => matchesQuery(i, q));
      },
    });
    const restoreDebts = stubProperties(DebtAccount, {
      async find() {
        return [{ _id: new mongoose.Types.ObjectId(), user: userId, status: 'active', principalBalance: 10000 }];
      },
    });
    const restoreSnap = stubProperties(NetWorthSnapshot, {
      async findOneAndUpdate(query, update) {
        upsertCalls += 1;
        if (upsertCalls === 1) {
          // Simulate a second concurrent asset being committed right as attempt 1 hits E11000
          itemsStore.push({
            _id: new mongoose.Types.ObjectId(),
            user: userId,
            name: 'Concurrent Savings',
            itemType: 'asset',
            category: 'Cash & Bank',
            value: 30000,
            valuationType: 'verified',
          });
          const dupErr = new Error('E11000 duplicate key error collection: networthsnapshots');
          dupErr.code = 11000;
          throw dupErr;
        }
        const existingIdx = snapshotsStore.findIndex(
          (s) => String(s.user) === String(query.user) && s.snapshotDate === query.snapshotDate
        );
        const doc = { _id: new mongoose.Types.ObjectId(), ...update.$set };
        if (existingIdx >= 0) snapshotsStore[existingIdx] = doc;
        else snapshotsStore.push(doc);
        return doc;
      },
    });

    try {
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/net-worth/items',
        headers: { Authorization: `Bearer ${token}` },
        body: {
          name: 'Checking Account',
          itemType: 'asset',
          category: 'Cash & Bank',
          value: 50000,
          valuationType: 'verified',
        },
      });

      assert.equal(res.status, 201);
      assert.equal(upsertCalls, 2);
      assert.equal(snapshotsStore.length, 1);
      // Must include BOTH the 50,000 item and the 30,000 concurrent item minus 10,000 debt
      assert.equal(snapshotsStore[0].totalAssets, 80000);
      assert.equal(snapshotsStore[0].totalLiabilities, 10000);
      assert.equal(snapshotsStore[0].netWorth, 70000);
      assert.equal(res.body.summary.netWorth, 70000);
    } finally {
      restoreItems();
      restoreDebts();
      restoreSnap();
    }
  });

  it('does not hide unrelated non-11000 database errors during snapshot upsert', async () => {
    const restoreItems = stubProperties(NetWorthItem, {
      async create(doc) {
        return { _id: new mongoose.Types.ObjectId(), ...doc };
      },
      async find() {
        return [];
      },
    });
    const restoreDebts = stubProperties(DebtAccount, {
      async find() {
        return [];
      },
    });
    const restoreSnap = stubProperties(NetWorthSnapshot, {
      async findOneAndUpdate() {
        throw new Error('Transient socket timeout');
      },
    });

    try {
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/net-worth/items',
        headers: { Authorization: `Bearer ${token}` },
        body: {
          name: 'Gold',
          itemType: 'asset',
          category: 'Other',
          value: 25000,
          valuationType: 'estimate',
        },
      });
      assert.equal(res.status, 500);
    } finally {
      restoreItems();
      restoreDebts();
      restoreSnap();
    }
  });

  it('stops E11000 snapshot retries after exactly 3 attempts and propagates the error', async () => {
    let attempts = 0;
    const restoreItems = stubProperties(NetWorthItem, {
      async create(doc) {
        return { _id: new mongoose.Types.ObjectId(), ...doc };
      },
      async find() {
        return [];
      },
    });
    const restoreDebts = stubProperties(DebtAccount, {
      async find() {
        return [];
      },
    });
    const restoreSnap = stubProperties(NetWorthSnapshot, {
      async findOneAndUpdate() {
        attempts += 1;
        const dupErr = new Error('E11000 persistent duplicate key error');
        dupErr.code = 11000;
        throw dupErr;
      },
    });

    try {
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/net-worth/items',
        headers: { Authorization: `Bearer ${token}` },
        body: {
          name: 'Retry Exhaust Asset',
          itemType: 'asset',
          category: 'Cash & Bank',
          value: 15000,
          valuationType: 'verified',
        },
      });
      assert.equal(res.status, 500);
      assert.equal(attempts, 3);
    } finally {
      restoreItems();
      restoreDebts();
      restoreSnap();
    }
  });
});

describe('Stage 3B-1 — Notification Concurrency, Stale-Delete Protection & Single-Flight Coalescing', () => {
  it('coalesces concurrent syncs per user sequentially without blocking distinct users', async () => {
    const coordinator = createPerUserSyncCoordinator();
    let activeForA = 0;
    let maxConcurrentForA = 0;
    let runsForA = 0;
    let stateVersion = 1;

    const workForA = async (label) => {
      activeForA += 1;
      maxConcurrentForA = Math.max(maxConcurrentForA, activeForA);
      runsForA += 1;
      const seenVersion = stateVersion;
      await new Promise((r) => setTimeout(r, 15));
      activeForA -= 1;
      return { label, seenVersion, run: runsForA };
    };

    // Kick off first sync for User A, mutate state mid-flight, then burst 5 concurrent calls
    const p1 = coordinator.run('user-A', ['first'], workForA);
    stateVersion = 2;
    const burst = [
      coordinator.run('user-A', ['burst-1'], workForA),
      coordinator.run('user-A', ['burst-2'], workForA),
      coordinator.run('user-A', ['burst-3'], workForA),
      coordinator.run('user-A', ['burst-4'], workForA),
      coordinator.run('user-A', ['burst-5'], workForA),
    ];

    // Distinct User B must run without waiting for User A's follow-up
    let userBFinished = false;
    const pB = coordinator.run('user-B', ['b'], async () => {
      userBFinished = true;
      return 'ok-B';
    });

    const [r1, rB, ...burstResults] = await Promise.all([p1, pB, ...burst]);
    assert.equal(userBFinished, true);
    assert.equal(rB, 'ok-B');
    assert.equal(r1.seenVersion, 1);
    assert.equal(maxConcurrentForA, 1);
    // 6 total calls for User A coalesced into exactly 2 sequential executions!
    assert.equal(runsForA, 2);
    for (const r of burstResults) {
      assert.equal(r.seenVersion, 2);
      assert.equal(r.run, 2);
    }
    assert.equal(coordinator.getActiveCount(), 0);
  });

  it('prevents stale-delete race from removing a concurrently updated or dismissed budget alert', async () => {
    const userId = new mongoose.Types.ObjectId();
    const budgetId = new mongoose.Types.ObjectId();
    const monthlyRange = getBudgetPeriodRange('monthly');
    const periodKey = monthlyRange.startKey.slice(0, 7);
    const inMonthDate = new Date(monthlyRange.startDate.getTime() + 3600_000);

    const budgetDoc = {
      _id: budgetId,
      user: userId,
      period: 'monthly',
      scope: 'category',
      category: 'Food',
      amount: 10000,
    };

    // Active 50% alert with spentAmount=5500, plus a dismissed 75% alert
    const activeAlert = {
      _id: new mongoose.Types.ObjectId(),
      user: userId,
      type: 'budget_alert',
      budget: budgetId,
      budgetPeriod: 'monthly',
      budgetScope: 'category',
      budgetCategory: 'Food',
      periodKey,
      thresholdKey: '50',
      budgetAmount: 10000,
      spentAmount: 5500,
      remainingAmount: 4500,
      percentageUsed: 55,
      isDismissed: false,
    };
    const dismissedAlert = {
      _id: new mongoose.Types.ObjectId(),
      user: userId,
      type: 'budget_alert',
      budget: budgetId,
      budgetPeriod: 'monthly',
      budgetScope: 'category',
      budgetCategory: 'Food',
      periodKey,
      thresholdKey: '75',
      budgetAmount: 10000,
      spentAmount: 7800,
      remainingAmount: 2200,
      percentageUsed: 78,
      isDismissed: true,
    };
    let notifStore = [activeAlert, dismissedAlert];

    const restoreBudget = stubProperties(Budget, {
      async find() {
        return [budgetDoc];
      },
    });
    const restoreTx = stubProperties(Transaction, {
      async find() {
        // Stale sync reads only 4000 spent (< 50%), while another process already updated activeAlert to 6200!
        activeAlert.spentAmount = 6200;
        return [
          {
            _id: new mongoose.Types.ObjectId(),
            user: userId,
            type: 'expense',
            category: 'Food',
            amount: 4000,
            date: inMonthDate,
          },
        ];
      },
    });
    const restoreNotif = stubProperties(Notification, {
      async find() {
        // Return snapshot taken BEFORE concurrent update bumped spentAmount to 6200
        return notifStore.map((n) => ({ ...n }));
      },
      async deleteMany(q) {
        const before = notifStore.length;
        notifStore = notifStore.filter((n) => !matchesQuery(n, q));
        return { deletedCount: before - notifStore.length };
      },
      async create(doc) {
        const created = { _id: new mongoose.Types.ObjectId(), ...doc };
        notifStore.push(created);
        return created;
      },
      async findOneAndUpdate(q, u) {
        const item = notifStore.find((n) => matchesQuery(n, q));
        if (!item) return null;
        Object.assign(item, u.$set);
        return item;
      },
    });

    try {
      const result = await syncBudgetAlertsForUser(userId);
      assert.equal(result.removedCount, 0);
      // Concurrently updated activeAlert (spentAmount 6200 != stale 5500) MUST survive!
      assert.ok(notifStore.some((n) => String(n._id) === String(activeAlert._id)));
      // Dismissed 75% alert MUST survive so it is never recreated later!
      assert.ok(notifStore.some((n) => String(n._id) === String(dismissedAlert._id) && n.isDismissed));
    } finally {
      restoreBudget();
      restoreTx();
      restoreNotif();
    }
  });

  it('preserves dismissed goal milestones and financial reminders across dips and refreshes', async () => {
    const userId = new mongoose.Types.ObjectId();
    const goalId = new mongoose.Types.ObjectId();
    const billId = new mongoose.Types.ObjectId();
    const todayKey = getColomboTodayKey();
    const farFutureKey = addDaysToDateKey(todayKey, 20);

    const dismissedMilestone = {
      _id: new mongoose.Types.ObjectId(),
      user: userId,
      type: 'goal_milestone',
      goal: goalId,
      thresholdKey: '50',
      budgetAmount: 10000,
      spentAmount: 5000,
      isDismissed: true,
    };
    const dismissedBillReminder = {
      _id: new mongoose.Types.ObjectId(),
      user: userId,
      type: 'bill_reminder',
      bill: billId,
      reminderKey: `bill:${String(billId)}:${todayKey}:upcoming`,
      isDismissed: true,
    };
    let notifStore = [dismissedMilestone, dismissedBillReminder];

    const restoreGoal = stubProperties(SavingsGoal, {
      async find() {
        // Goal savedAmount temporarily edited below 50% (4000 / 10000)
        return [{ _id: goalId, user: userId, name: 'Trip', targetAmount: 10000, savedAmount: 4000 }];
      },
    });
    const restoreBill = stubProperties(BillSubscription, {
      async find() {
        // Bill dueDate moved far out (not currently due), yet dismissed reminder for existing bill stays preserved
        return [{ _id: billId, user: userId, name: 'Internet', kind: 'bill', amount: 3000, dueDate: farFutureKey, status: 'unpaid', reminderDaysBefore: 3 }];
      },
    });
    const restorePref = stubProperties(UserPreference, {
      async findOne() {
        return { user: userId, notificationPreferences: { billReminders: true, defaultReminderDaysBefore: 3 } };
      },
    });
    const restoreNotif = stubProperties(Notification, {
      async find(q) {
        return notifStore.filter((n) => matchesQuery(n, q)).map((n) => ({ ...n }));
      },
      async deleteMany(q) {
        const before = notifStore.length;
        notifStore = notifStore.filter((n) => !matchesQuery(n, q));
        return { deletedCount: before - notifStore.length };
      },
      async create(doc) {
        const created = { _id: new mongoose.Types.ObjectId(), ...doc };
        notifStore.push(created);
        return created;
      },
    });

    try {
      const mRes = await syncGoalMilestonesForUser(userId);
      assert.equal(mRes.removedCount, 0);
      assert.ok(notifStore.some((n) => String(n._id) === String(dismissedMilestone._id) && n.isDismissed));

      const rRes = await syncFinancialRemindersForUser(userId);
      assert.equal(rRes.removedCount, 0);
      assert.ok(notifStore.some((n) => String(n._id) === String(dismissedBillReminder._id) && n.isDismissed));
    } finally {
      restoreGoal();
      restoreBill();
      restorePref();
      restoreNotif();
    }
  });

  it('recovers cleanly from Pass 1 and Pass 2 syncCoordinator rejections with zero leaked state', async () => {
    const coordinator = createPerUserSyncCoordinator();

    // 1. Pass 1 rejects while Pass 2 waiters are queued -> Pass 2 still runs and succeeds
    let callNum = 0;
    const pass1Fail = coordinator.run('user-err', ['p1'], async () => {
      callNum += 1;
      await new Promise((r) => setTimeout(r, 10));
      throw new Error('Pass 1 failure');
    });
    const pass2WaiterA = coordinator.run('user-err', ['p2-a'], async (arg) => {
      callNum += 1;
      return `recovered:${arg}`;
    });
    const pass2WaiterB = coordinator.run('user-err', ['p2-b'], async (arg) => {
      callNum += 1;
      return `recovered:${arg}`;
    });

    await assert.rejects(pass1Fail, /Pass 1 failure/);
    const [resA, resB] = await Promise.all([pass2WaiterA, pass2WaiterB]);
    assert.equal(resA, 'recovered:p2-b');
    assert.equal(resB, 'recovered:p2-b');
    assert.equal(callNum, 2);
    assert.equal(coordinator.getActiveCount(), 0);

    // 2. Pass 2 rejects -> queued waiters receive rejection and active map cleans up to 0
    const pass1Ok = coordinator.run('user-err-2', ['ok'], async () => {
      await new Promise((r) => setTimeout(r, 10));
      return 'pass1-ok';
    });
    const pass2Fail = coordinator.run('user-err-2', ['fail'], async () => {
      throw new Error('Pass 2 failure');
    });

    assert.equal(await pass1Ok, 'pass1-ok');
    await assert.rejects(pass2Fail, /Pass 2 failure/);
    assert.equal(coordinator.getActiveCount(), 0);
  });

  it('does not overwrite a notification dismissed mid-sync during budgetAlertService snapshot refresh', async () => {
    const userId = new mongoose.Types.ObjectId();
    const budgetId = new mongoose.Types.ObjectId();
    const monthlyRange = getBudgetPeriodRange('monthly');
    const periodKey = monthlyRange.startKey.slice(0, 7);
    const inMonthDate = new Date(monthlyRange.startDate.getTime() + 3600_000);

    const storedAlert = {
      _id: new mongoose.Types.ObjectId(),
      user: userId,
      type: 'budget_alert',
      budget: budgetId,
      budgetPeriod: 'monthly',
      budgetScope: 'category',
      budgetCategory: 'Food',
      periodKey,
      thresholdKey: '50',
      budgetAmount: 10000,
      spentAmount: 5500,
      remainingAmount: 4500,
      percentageUsed: 55,
      isDismissed: false,
      title: 'Original Title',
    };

    const restoreBudget = stubProperties(Budget, {
      async find() {
        return [{ _id: budgetId, user: userId, period: 'monthly', scope: 'category', category: 'Food', amount: 10000 }];
      },
    });
    const restoreTx = stubProperties(Transaction, {
      async find() {
        // User dismisses the alert concurrently AFTER syncBudgetAlertsForUser read it as isDismissed:false
        // while spending also increased from 5500 -> 6500 (triggering hasSnapshotChanged=true)
        storedAlert.isDismissed = true;
        return [
          {
            _id: new mongoose.Types.ObjectId(),
            user: userId,
            type: 'expense',
            category: 'Food',
            amount: 6500,
            date: inMonthDate,
          },
        ];
      },
    });
    const restoreNotif = stubProperties(Notification, {
      async find() {
        return [{ ...storedAlert }];
      },
      async findOneAndUpdate(q, u) {
        if (!matchesQuery(storedAlert, q)) return null;
        Object.assign(storedAlert, u.$set);
        return storedAlert;
      },
      async deleteMany() {
        return { deletedCount: 0 };
      },
    });

    try {
      const result = await syncBudgetAlertsForUser(userId);
      assert.equal(result.updatedCount, 0);
      assert.equal(storedAlert.isDismissed, true);
      assert.equal(storedAlert.spentAmount, 5500);
      assert.equal(storedAlert.title, 'Original Title');
    } finally {
      restoreBudget();
      restoreTx();
      restoreNotif();
    }
  });
});
