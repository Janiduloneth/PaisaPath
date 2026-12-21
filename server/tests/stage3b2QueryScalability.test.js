import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import Account from '../models/Account.js';
import AccountTransfer from '../models/AccountTransfer.js';
import Budget from '../models/Budget.js';
import BillSubscription from '../models/BillSubscription.js';
import DebtAccount from '../models/DebtAccount.js';
import NetWorthItem from '../models/NetWorthItem.js';
import NetWorthSnapshot from '../models/NetWorthSnapshot.js';
import Notification from '../models/Notification.js';
import RecurringTransaction from '../models/RecurringTransaction.js';
import SavingsGoal from '../models/SavingsGoal.js';
import SavingsPlan from '../models/SavingsPlan.js';
import Transaction from '../models/Transaction.js';
import UserPreference from '../models/UserPreference.js';
import {
  applyLean,
  applyLimit,
  applySelect,
  execLean,
  executeBulkWriteIgnoreDuplicates,
} from '../utils/queryHelpers.js';
import {
  processDueRecurringTransactions,
  runProcessDueRecurringTransactions,
} from '../services/recurringTransactionService.js';
import { syncAllNotificationsForUser } from '../services/notificationSyncService.js';
import { getColomboWindowStartUtc } from '../controllers/savingsIntelligenceController.js';
import { getColomboDateKey } from '../utils/budgetDateUtils.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Stage 3B-2 — Stub-Safe Query Helpers & BulkWrite Error Handling', () => {
  it('chains select, lean, and limit safely on Mongoose-like queries and passes through plain Promises', async () => {
    const plainPromise = Promise.resolve([{ _id: '1' }]);
    assert.equal(applySelect(plainPromise, '_id'), plainPromise);
    assert.equal(applyLean(plainPromise), plainPromise);
    assert.equal(applyLimit(plainPromise, 20), plainPromise);
    assert.deepEqual(await execLean(plainPromise, '_id'), [{ _id: '1' }]);

    const calls = [];
    const chainable = {
      select(proj) {
        calls.push(['select', proj]);
        return this;
      },
      limit(n) {
        calls.push(['limit', n]);
        return this;
      },
      lean() {
        calls.push(['lean']);
        return Promise.resolve([{ _id: 'lean-1' }]);
      },
    };
    const res = await execLean(applyLimit(chainable, 20), '_id name');
    assert.deepEqual(res, [{ _id: 'lean-1' }]);
    assert.deepEqual(calls, [['limit', 20], ['select', '_id name'], ['lean']]);
  });

  it('executeBulkWriteIgnoreDuplicates tolerates E11000 writeErrors and rethrows non-11000 errors', async () => {
    const fakeModel = {
      async bulkWrite() {
        const err = new Error('Bulk duplicate key');
        err.writeErrors = [{ code: 11000 }, { code: 11000 }];
        err.result = { insertedCount: 3, modifiedCount: 1, deletedCount: 2 };
        throw err;
      },
    };
    const partial = await executeBulkWriteIgnoreDuplicates(fakeModel, [{ insertOne: { document: {} } }]);
    assert.deepEqual(partial, { insertedCount: 3, modifiedCount: 1, deletedCount: 2 });

    const failingModel = {
      async bulkWrite() {
        const err = new Error('Write concern timeout');
        err.writeErrors = [{ code: 11000 }, { code: 64 }];
        throw err;
      },
    };
    await assert.rejects(
      () => executeBulkWriteIgnoreDuplicates(failingModel, [{ insertOne: { document: {} } }]),
      /Write concern timeout/
    );
  });
});

describe('Stage 3B-2 — Recurring Batching, Notification Consolidation, Bounded Queries & AI Trimming', () => {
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
          select() {
            return Promise.resolve(
              String(id) === String(userId)
                ? { _id: userId, name: 'Alice', email: 'alice@example.com', tokenVersion: 0 }
                : null
            );
          },
        };
      },
    });
  });

  afterEach(() => {
    restoreUser();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('batches 12 due recurring occurrences into constant DB calls, handles partial E11000, preserves occurrenceCount, and never resurrects paused rules', async () => {
    const ruleId = new mongoose.Types.ObjectId();
    const ruleDoc = {
      _id: ruleId,
      user: userId,
      name: 'Daily Transit',
      amount: 250,
      category: 'Transport',
      type: 'expense',
      frequency: 'daily',
      startDate: '2026-06-01',
      nextRunDate: '2026-06-01',
      lastGeneratedDate: null,
      occurrenceCount: 0,
      status: 'active',
    };
    const txStore = [];
    const counts = { recFind: 0, txFind: 0, txFindOne: 0, txInsertMany: 0, recUpdate: 0 };

    const matches = (doc, q) =>
      Object.entries(q).every(([k, v]) => {
        if (k === '$or') return v.some((b) => matches(doc, b));
        if (v && typeof v === 'object' && '$lte' in v) return doc[k] <= v.$lte;
        if (v && typeof v === 'object' && '$in' in v) return v.$in.includes(doc[k]);
        return String(doc[k]) === String(v);
      });

    const restoreRec = stubProperties(RecurringTransaction, {
      async find(q) {
        counts.recFind += 1;
        return matches(ruleDoc, q) ? [{ ...ruleDoc }] : [];
      },
      async findOneAndUpdate(q, u) {
        counts.recUpdate += 1;
        if (!matches(ruleDoc, q)) return null;
        if (u?.$set) Object.assign(ruleDoc, u.$set);
        if (u?.$inc) {
          for (const [k, delta] of Object.entries(u.$inc)) {
            ruleDoc[k] = (Number(ruleDoc[k]) || 0) + Number(delta);
          }
        }
        return { ...ruleDoc };
      },
    });
    const restoreTx = stubProperties(Transaction, {
      async find(q) {
        counts.txFind += 1;
        return txStore.filter((t) => matches(t, q));
      },
      async findOne() {
        counts.txFindOne += 1;
        return null;
      },
      async insertMany(docs) {
        counts.txInsertMany += 1;
        for (const d of docs) {
          txStore.push({ _id: new mongoose.Types.ObjectId(), ...d });
        }
        return docs;
      },
    });

    try {
      // 12 due days: 2026-06-01 .. 2026-06-12
      const res = await processDueRecurringTransactions(
        userId,
        new Date('2026-06-12T06:00:00.000Z')
      );
      assert.equal(res.generatedCount, 12);
      assert.equal(txStore.length, 12);
      assert.equal(ruleDoc.occurrenceCount, 12);
      assert.equal(ruleDoc.nextRunDate, '2026-06-13');
      // Constant batched query counts (zero per-occurrence findOne N+1!)
      assert.equal(counts.txFindOne, 0);
      assert.equal(counts.recFind, 1);
      assert.equal(counts.txFind, 1);
      assert.equal(counts.txInsertMany, 1);
      assert.equal(counts.recUpdate, 1);
    } finally {
      restoreRec();
      restoreTx();
    }

    // Now test concurrent cross-process partial E11000 split & paused-rule protection
    const splitRuleId = new mongoose.Types.ObjectId();
    const splitRule = {
      _id: splitRuleId,
      user: userId,
      name: 'Split Daily',
      amount: 100,
      category: 'Food',
      type: 'expense',
      frequency: 'daily',
      startDate: '2026-07-01',
      nextRunDate: '2026-07-01',
      lastGeneratedDate: null,
      occurrenceCount: 0,
      status: 'active',
    };
    const seenKeys = new Set();
    let batchTurn = 0;

    const restoreRec2 = stubProperties(RecurringTransaction, {
      async find() {
        return [{ ...splitRule }];
      },
      async findOneAndUpdate(q, u) {
        if (!matches(splitRule, q)) return null;
        if (u?.$set) Object.assign(splitRule, u.$set);
        if (u?.$inc) {
          for (const [k, delta] of Object.entries(u.$inc)) {
            splitRule[k] = (Number(splitRule[k]) || 0) + Number(delta);
          }
        }
        return { ...splitRule };
      },
    });
    const restoreTx2 = stubProperties(Transaction, {
      async find() {
        return [];
      },
      async insertMany(docs) {
        batchTurn += 1;
        // Worker 1 inserts odd indices, Worker 2 inserts even indices; collisions throw partial E11000
        const insertedDocs = [];
        const writeErrors = [];
        for (let i = 0; i < docs.length; i += 1) {
          const belongsToWorker = batchTurn === 1 ? i % 2 === 0 : true;
          if (!belongsToWorker) continue;
          const key = docs[i].occurrenceKey;
          if (seenKeys.has(key)) {
            writeErrors.push({ code: 11000 });
          } else {
            seenKeys.add(key);
            insertedDocs.push(docs[i]);
          }
        }
        if (writeErrors.length > 0) {
          const err = new Error('Partial E11000');
          err.writeErrors = writeErrors;
          err.insertedDocs = insertedDocs;
          throw err;
        }
        return insertedDocs;
      },
    });

    try {
      const refDate = new Date('2026-07-06T06:00:00.000Z'); // 6 due occurrences
      const [w1, w2] = await Promise.all([
        runProcessDueRecurringTransactions(userId, refDate),
        runProcessDueRecurringTransactions(userId, refDate),
      ]);
      assert.equal(seenKeys.size, 6);
      assert.equal(w1.generatedCount + w2.generatedCount, 6);
      assert.equal(splitRule.occurrenceCount, 6);
      assert.equal(splitRule.nextRunDate, '2026-07-07');

      // Pause rule mid-sync -> never resurrected!
      splitRule.nextRunDate = '2026-07-07';
      splitRule.status = 'active';
      const origFind = RecurringTransaction.find;
      RecurringTransaction.find = async () => {
        const snap = { ...splitRule };
        splitRule.status = 'paused';
        return [snap];
      };
      try {
        await runProcessDueRecurringTransactions(userId, new Date('2026-07-07T06:00:00.000Z'));
        assert.equal(splitRule.status, 'paused');
      } finally {
        RecurringTransaction.find = origFind;
      }
    } finally {
      restoreRec2();
      restoreTx2();
    }
  });

  it('consolidates /api/notifications to 1 read each for UserPreference, SavingsGoal, and Notification while preserving dismissed alerts', async () => {
    const counters = { pref: 0, budget: 0, goal: 0, bill: 0, notifFind: 0, notifBulk: 0, txFind: 0 };
    const dismissedAlert = {
      _id: new mongoose.Types.ObjectId(),
      user: userId,
      type: 'budget_alert',
      budget: new mongoose.Types.ObjectId(),
      budgetPeriod: 'monthly',
      periodKey: '2026-12',
      thresholdKey: '50',
      isDismissed: true,
      isRead: true,
      createdAt: new Date(),
    };
    const activeAlert = {
      _id: new mongoose.Types.ObjectId(),
      user: userId,
      type: 'goal_milestone',
      goal: new mongoose.Types.ObjectId(),
      thresholdKey: '25',
      budgetAmount: 10000,
      spentAmount: 3000,
      isDismissed: false,
      isRead: false,
      createdAt: new Date(),
    };

    const makeSortable = (arr) => {
      const p = Promise.resolve(arr);
      p.sort = () => Promise.resolve(arr);
      return p;
    };

    const restorePref = stubProperties(UserPreference, {
      async findOne() {
        counters.pref += 1;
        return { user: userId, notificationPreferences: { budgetAlerts: true, goalMilestones: true, billReminders: true } };
      },
    });
    const restoreBudget = stubProperties(Budget, {
      async find() {
        counters.budget += 1;
        return [
          {
            _id: dismissedAlert.budget,
            user: userId,
            period: 'monthly',
            scope: 'overall',
            category: '',
            amount: 10000,
          },
        ];
      },
    });
    const restoreGoal = stubProperties(SavingsGoal, {
      async find() {
        counters.goal += 1;
        return [{ _id: activeAlert.goal, user: userId, name: 'Goal', targetAmount: 10000, savedAmount: 3000 }];
      },
    });
    const restoreBill = stubProperties(BillSubscription, {
      async find() {
        counters.bill += 1;
        return [];
      },
    });
    const restoreTx = stubProperties(Transaction, {
      async find() {
        counters.txFind += 1;
        return [];
      },
    });
    const restoreNotif = stubProperties(Notification, {
      find() {
        counters.notifFind += 1;
        return makeSortable([activeAlert, dismissedAlert]);
      },
      async deleteMany() {
        return { deletedCount: 0 };
      },
      async bulkWrite() {
        counters.notifBulk += 1;
        return { insertedCount: 0, modifiedCount: 0, deletedCount: 0 };
      },
    });

    try {
      const res = await invokeApp(app, {
        url: '/api/notifications',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.count, 1);
      assert.equal(res.body.unreadCount, 1);
      // Down from 11 baseline reads (UserPreference x2, SavingsGoal x2, Notification x4) to 1 each!
      assert.equal(counters.pref, 1);
      assert.equal(counters.goal, 1);
      assert.equal(counters.budget, 1);
      assert.equal(counters.bill, 1);
      assert.equal(counters.notifFind, 1);
      assert.equal(counters.txFind, 1); // 1 bounded expense query for the 1 active budget
      assert.equal(counters.notifBulk, 0); // Steady-state: 0 writes, dismissed alert preserved!

      // Coalesced follow-up pass fetches fresh data from DB (never reuses stale first-pass data)
      const [p1, p2] = await Promise.all([
        syncAllNotificationsForUser(userId),
        syncAllNotificationsForUser(userId),
      ]);
      assert.ok(p1 && p2);
      assert.equal(counters.pref, 3); // 1 from HTTP + 2 fresh passes (pass 1 + coalesced pass 2)
    } finally {
      restorePref();
      restoreBudget();
      restoreGoal();
      restoreBill();
      restoreTx();
      restoreNotif();
    }
  });

  it('uses countDocuments and top-20 limit in getAccounts without loading full transfer history', async () => {
    const allTransfers = Array.from({ length: 35 }, (_, i) => ({
      _id: new mongoose.Types.ObjectId(),
      user: userId,
      amount: 100 + i,
      transferDate: `2026-12-${String((i % 28) + 1).padStart(2, '0')}`,
    }));
    let appliedLimit = null;
    let countDocsCalled = 0;

    const restoreAcc = stubProperties(Account, {
      find() {
        return {
          sort() {
            return Promise.resolve([{ _id: new mongoose.Types.ObjectId(), user: userId, name: 'Bank', currency: 'LKR', balance: 50000 }]);
          },
        };
      },
    });
    const restoreTxfr = stubProperties(AccountTransfer, {
      async countDocuments() {
        countDocsCalled += 1;
        return allTransfers.length;
      },
      find() {
        return {
          sort() {
            return {
              limit(n) {
                appliedLimit = n;
                return Promise.resolve(allTransfers.slice(0, n));
              },
            };
          },
        };
      },
    });

    try {
      const res = await invokeApp(app, {
        url: '/api/accounts',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      assert.equal(countDocsCalled, 1);
      assert.equal(appliedLimit, 20);
      assert.equal(res.body.summary.transfersCount, 35);
      assert.equal(res.body.transfers.length, 20);
    } finally {
      restoreAcc();
      restoreTxfr();
    }
  });

  it('preserves Asia/Colombo UTC+05:30 midnight boundaries in savings intelligence and exact all-time balances in financial intelligence', async () => {
    // 2026-09-30T18:30:00.000Z === 2026-10-01 00:00:00 Asia/Colombo (first instant of 3-month window for 2026-12-21)
    const windowStart = getColomboWindowStartUtc('2026-12-21', 3);
    const colomboOct1Midnight = new Date('2026-09-30T18:30:00.000Z');
    assert.equal(getColomboDateKey(colomboOct1Midnight), '2026-10-01');
    assert.ok(colomboOct1Midnight.getTime() >= windowStart.getTime());

    // Financial intelligence: aggregate supplies all-time totals (including 2-year-old Rs. 100,000 income),
    // while Transaction.find only returns bounded 6-month records (Rs. 15,000 expense).
    let txFindQuery = null;
    const restoreTx = stubProperties(Transaction, {
      async aggregate() {
        return [
          { _id: 'income', total: 100000 },
          { _id: 'expense', total: 15000 },
          { _id: 'saving', total: 5000 },
        ];
      },
      async find(q) {
        txFindQuery = q;
        return [
          {
            _id: new mongoose.Types.ObjectId(),
            user: userId,
            type: 'expense',
            category: 'Food',
            amount: 15000,
            date: new Date(),
          },
        ];
      },
    });
    const restoreB = stubProperties(Budget, { async find() { return []; } });
    const restoreR = stubProperties(RecurringTransaction, { async find() { return []; } });
    const restoreBill = stubProperties(BillSubscription, { async find() { return []; } });
    const restoreD = stubProperties(DebtAccount, { async find() { return []; } });

    try {
      const res = await invokeApp(app, {
        url: '/api/financial-intelligence',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      assert.ok(txFindQuery?.date?.$gte instanceof Date);
      // Exact all-time balance: 100,000 - 15,000 - 5,000 = 80,000
      assert.equal(res.body.data.cashFlowForecast.currentBalance, 80000);
    } finally {
      restoreTx();
      restoreB();
      restoreR();
      restoreBill();
      restoreD();
    }
  });

  it('short-circuits AI safety refusals with 0 DB calls and omits unused NetWorthItem/RecurringTransaction queries in GET /api/ai/insights', async () => {
    const dbHits = {
      tx: 0,
      budget: 0,
      goal: 0,
      bill: 0,
      debt: 0,
      nw: 0,
      recurring: 0,
      pref: 0,
    };

    const restores = [
      stubProperties(Transaction, { async find() { dbHits.tx += 1; return []; } }),
      stubProperties(Budget, { async find() { dbHits.budget += 1; return []; } }),
      stubProperties(SavingsGoal, { async find() { dbHits.goal += 1; return []; } }),
      stubProperties(BillSubscription, { async find() { dbHits.bill += 1; return []; } }),
      stubProperties(DebtAccount, { async find() { dbHits.debt += 1; return []; } }),
      stubProperties(NetWorthItem, { async find() { dbHits.nw += 1; return []; } }),
      stubProperties(RecurringTransaction, { async find() { dbHits.recurring += 1; return []; } }),
      stubProperties(UserPreference, { async findOne() { dbHits.pref += 1; return null; } }),
    ];

    try {
      // 1. Safety refusal -> ZERO database queries!
      const refused = await invokeApp(app, {
        method: 'POST',
        url: '/api/ai/query',
        headers: { Authorization: `Bearer ${token}` },
        body: { question: 'Please transfer money Rs. 5000 to my friend' },
      });
      assert.equal(refused.status, 200);
      assert.equal(refused.body.data.intent, 'safety_refusal');
      assert.deepEqual(dbHits, {
        tx: 0,
        budget: 0,
        goal: 0,
        bill: 0,
        debt: 0,
        nw: 0,
        recurring: 0,
        pref: 0,
      });

      // 2. GET /api/ai/insights -> never queries unused NetWorthItem or RecurringTransaction!
      const insights = await invokeApp(app, {
        url: '/api/ai/insights',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(insights.status, 200);
      assert.equal(dbHits.nw, 0);
      assert.equal(dbHits.recurring, 0);
      assert.equal(dbHits.tx, 1);
      assert.equal(dbHits.pref, 1);
    } finally {
      for (const r of restores) r();
    }
  });

  it('bounds NetWorthSnapshot history and returns ascending chronological order', async () => {
    let limitApplied = null;
    const descSnaps = [
      { snapshotDate: '2026-12-21', netWorth: 30000 },
      { snapshotDate: '2026-12-20', netWorth: 20000 },
      { snapshotDate: '2026-12-19', netWorth: 10000 },
    ];

    const restores = [
      stubProperties(NetWorthItem, { find() { return { sort: async () => [] }; } }),
      stubProperties(DebtAccount, { async find() { return []; } }),
      stubProperties(NetWorthSnapshot, {
        find() {
          return {
            sort() {
              return {
                limit(n) {
                  limitApplied = n;
                  return Promise.resolve(descSnaps);
                },
              };
            },
          };
        },
      }),
    ];

    try {
      const res = await invokeApp(app, {
        url: '/api/net-worth',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      assert.equal(limitApplied, 365);
      assert.deepEqual(
        res.body.history.map((s) => s.snapshotDate),
        ['2026-12-19', '2026-12-20', '2026-12-21']
      );
    } finally {
      for (const r of restores) r();
    }
  });
});
