import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import UserPreference from '../models/UserPreference.js';
import BillSubscription from '../models/BillSubscription.js';
import SavingsGoal from '../models/SavingsGoal.js';
import Notification from '../models/Notification.js';
import Budget from '../models/Budget.js';
import {
  addDaysToDateKey,
  getColomboTodayKey,
} from '../utils/recurringDateUtils.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Phase 6 PaisaPath Companion — Preferences & Deduplicated Reminders', () => {
  let prevJwtSecret;
  let restoreUser;
  let restorePref;
  let restoreBill;
  let restoreGoal;
  let restoreNotif;
  let restoreBudget;
  let userAId;
  let userBId;
  let tokenA;
  let tokenB;
  let prefStore;
  let billStore;
  let goalStore;
  let notifStore;

  const matchesQuery = (doc, query) => {
    for (const [key, expected] of Object.entries(query)) {
      if (expected && typeof expected === 'object' && '$in' in expected) {
        const set = new Set(expected.$in.map((v) => String(v)));
        if (!set.has(String(doc[key]))) return false;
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

    prefStore = [];
    billStore = [];
    goalStore = [];
    notifStore = [];

    restoreUser = stubProperties(User, {
      findById(id) {
        return { select: async () => userMap.get(String(id)) || null };
      },
    });

    restorePref = stubProperties(UserPreference, {
      async findOne(query) {
        return prefStore.find((p) => String(p.user) === String(query.user)) || null;
      },
      async findOneAndUpdate(query, update) {
        let pref = prefStore.find((p) => String(p.user) === String(query.user));
        if (!pref) {
          pref = { _id: new mongoose.Types.ObjectId(), ...update.$set };
          prefStore.push(pref);
        } else {
          Object.assign(pref, update.$set);
        }
        return pref;
      },
    });

    restoreBill = stubProperties(BillSubscription, {
      find(query) {
        return makeThenableList(billStore.filter((b) => matchesQuery(b, query)));
      },
    });

    restoreGoal = stubProperties(SavingsGoal, {
      find(query) {
        return makeThenableList(goalStore.filter((g) => matchesQuery(g, query)));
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
        Object.assign(item, update.$set);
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
    restorePref();
    restoreBill();
    restoreGoal();
    restoreNotif();
    restoreBudget();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('persists notification & personalized dashboard preferences with validation and user isolation', async () => {
    assert.equal((await invokeApp(app, { url: '/api/preferences' })).status, 401);

    const defaults = await invokeApp(app, {
      url: '/api/preferences',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(defaults.status, 200);
    assert.equal(defaults.body.data.notificationPreferences.billReminders, true);
    assert.ok(defaults.body.data.dashboardSections.length >= 5);

    // Invalid currency -> 400
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PUT',
          url: '/api/preferences',
          headers: { Authorization: `Bearer ${tokenA}` },
          body: { preferredCurrency: 'XYZ' },
        })
      ).status,
      400
    );

    // Valid update for User A
    const updated = await invokeApp(app, {
      method: 'PUT',
      url: '/api/preferences',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        notificationPreferences: { billReminders: false, defaultReminderDaysBefore: 5 },
        dashboardSections: [
          { id: 'balance_summary', enabled: true },
          { id: 'quick_actions', enabled: false },
          { id: 'upcoming_reminders', enabled: true },
          { id: 'savings_goals', enabled: true },
          { id: 'spending_insights', enabled: true },
          { id: 'recent_transactions', enabled: true },
        ],
      },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.notificationPreferences.billReminders, false);
    assert.equal(updated.body.data.dashboardSections[1].enabled, false);

    // User B still sees default preferences
    const userB = await invokeApp(app, {
      url: '/api/preferences',
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(userB.body.data.notificationPreferences.billReminders, true);
  });

  it('generates deduplicated bill and goal reminders and respects notification preferences', async () => {
    const todayKey = getColomboTodayKey();
    const inTwoDays = addDaysToDateKey(todayKey, 2);

    billStore.push({
      _id: new mongoose.Types.ObjectId(),
      user: userAId,
      name: 'Fiber Internet',
      kind: 'bill',
      amount: 6500,
      category: 'Utilities',
      dueDate: inTwoDays,
      reminderDaysBefore: 3,
      status: 'unpaid',
    });

    goalStore.push({
      _id: new mongoose.Types.ObjectId(),
      user: userAId,
      name: 'Holiday Trip',
      targetAmount: 100000,
      savedAmount: 60000,
      targetDate: new Date(`${inTwoDays}T00:00:00.000Z`),
      category: 'Travel',
    });

    // First fetch creates 1 bill_reminder + 1 goal_reminder + 1 goal_milestone (50%)
    const first = await invokeApp(app, {
      url: '/api/notifications',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(first.status, 200);
    assert.ok(first.body.data.some((n) => n.type === 'bill_reminder'));
    assert.ok(first.body.data.some((n) => n.type === 'goal_reminder'));

    const countAfterFirst = first.body.count;

    // Second fetch MUST NOT duplicate reminders!
    const second = await invokeApp(app, {
      url: '/api/notifications',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(second.body.count, countAfterFirst);

    // Disabling billReminders hides bill/goal reminders while keeping goal milestones
    await invokeApp(app, {
      method: 'PUT',
      url: '/api/preferences',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { notificationPreferences: { billReminders: false } },
    });

    const filtered = await invokeApp(app, {
      url: '/api/notifications',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(filtered.body.data.some((n) => n.type === 'bill_reminder'), false);
    assert.equal(filtered.body.data.some((n) => n.type === 'goal_reminder'), false);
  });
});
