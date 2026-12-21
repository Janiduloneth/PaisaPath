import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import Transaction from '../models/Transaction.js';
import Notification from '../models/Notification.js';
import Account from '../models/Account.js';
import AccountTransfer from '../models/AccountTransfer.js';
import DebtAccount from '../models/DebtAccount.js';
import InvestmentHolding from '../models/InvestmentHolding.js';
import NetWorthItem from '../models/NetWorthItem.js';
import NetWorthSnapshot from '../models/NetWorthSnapshot.js';
import UserPreference from '../models/UserPreference.js';
import BillSubscription from '../models/BillSubscription.js';
import RecurringTransaction from '../models/RecurringTransaction.js';
import SavingsGoal from '../models/SavingsGoal.js';
import SavingsPlan from '../models/SavingsPlan.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Phase 1 Pre-Launch Reliability, Schema Indexes & Extended CRUD Coverage', () => {
  let prevJwtSecret;
  let userId;
  let token;
  let restoreUser;

  beforeEach(() => {
    prevJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    userId = new mongoose.Types.ObjectId();
    token = jwt.sign({ id: String(userId), tv: 0 }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
    });

    restoreUser = stubProperties(User, {
      findById(id) {
        return {
          select: async () =>
            String(id) === String(userId)
              ? { _id: userId, name: 'QA User', email: 'qa@example.com', tokenVersion: 0 }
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

  it('uses MongoDB-valid $type partialFilterExpressions with zero forbidden $ne operators', () => {
    for (const model of [Transaction, Notification, AccountTransfer]) {
      const indexes = model.schema.indexes();
      for (const [, opts] of indexes) {
        if (opts?.partialFilterExpression) {
          const serialized = JSON.stringify(opts.partialFilterExpression);
          assert.ok(
            !serialized.includes('"$ne"'),
            `Found forbidden $ne in ${model.modelName} partialFilterExpression: ${serialized}`
          );
        }
      }
    }
  });

  it('rejects transfers that round to zero in JPY and rolls back source balance if transfer write fails', async () => {
    const usdId = new mongoose.Types.ObjectId();
    const jpyId = new mongoose.Types.ObjectId();
    const accounts = [
      { _id: usdId, user: userId, name: 'USD Checking', accountType: 'bank', currency: 'USD', balance: 500 },
      { _id: jpyId, user: userId, name: 'JPY Travel', accountType: 'cash', currency: 'JPY', balance: 10000 },
    ];

    const restoreAcc = stubProperties(Account, {
      async findOne(q) {
        return accounts.find((a) => String(a._id) === String(q._id) && String(a.user) === String(q.user)) || null;
      },
      async findOneAndUpdate(q, u) {
        const idx = accounts.findIndex((a) => String(a._id) === String(q._id) && String(a.user) === String(q.user));
        if (idx === -1) return null;
        accounts[idx] = { ...accounts[idx], ...u.$set };
        return accounts[idx];
      },
    });

    let failTransferCreate = false;
    const restoreTxfr = stubProperties(AccountTransfer, {
      async create(doc) {
        if (failTransferCreate) throw new Error('Simulated transfer write failure');
        return { _id: new mongoose.Types.ObjectId(), ...doc };
      },
    });

    try {
      // 0.01 USD * 0.1 = 0.001 JPY -> rounds to 0 JPY -> 400 BEFORE debiting USD!
      const zeroJpy = await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts/transfer',
        headers: { Authorization: `Bearer ${token}` },
        body: {
          fromAccountId: String(usdId),
          toAccountId: String(jpyId),
          amount: 0.01,
          exchangeRate: 0.1,
        },
      });
      assert.equal(zeroJpy.status, 400);
      assert.equal(accounts[0].balance, 500);
      assert.equal(accounts[1].balance, 10000);

      // Simulate failure during AccountTransfer.create -> both account balances must roll back!
      failTransferCreate = true;
      const failed = await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts/transfer',
        headers: { Authorization: `Bearer ${token}` },
        body: {
          fromAccountId: String(usdId),
          toAccountId: String(jpyId),
          amount: 10,
          exchangeRate: 150,
        },
      });
      assert.equal(failed.status, 500);
      assert.equal(accounts[0].balance, 500);
      assert.equal(accounts[1].balance, 10000);
    } finally {
      restoreAcc();
      restoreTxfr();
    }
  });

  it('supports editing extended fields on Debt (dueDayOfMonth), Investment (symbol/assetClass/currency), NetWorth (lastValuedDate), and Preferences (JPY)', async () => {
    const debtId = new mongoose.Types.ObjectId();
    const holdingId = new mongoose.Types.ObjectId();
    const nwId = new mongoose.Types.ObjectId();

    const debtDoc = {
      _id: debtId,
      user: userId,
      name: 'Auto Loan',
      debtType: 'auto_loan',
      principalBalance: 200000,
      interestRate: 10,
      minimumPayment: 15000,
      extraPayment: 0,
      dueDayOfMonth: 5,
      status: 'active',
    };
    const holdingDoc = {
      _id: holdingId,
      user: userId,
      name: 'Index ETF',
      symbol: 'VOO',
      assetClass: 'etf',
      currency: 'USD',
      quantity: 5,
      averageCost: 400,
      currentPrice: 450,
    };
    const nwDoc = {
      _id: nwId,
      user: userId,
      name: 'Apartment',
      itemType: 'asset',
      category: 'Real Estate',
      value: 15000000,
      valuationType: 'estimate',
      lastValuedDate: '2026-01-01',
    };
    let prefDoc = null;

    const restoreDebt = stubProperties(DebtAccount, {
      async findOneAndUpdate(q, u) {
        if (String(q._id) !== String(debtId)) return null;
        Object.assign(debtDoc, u.$set);
        return debtDoc;
      },
      async find() {
        return [debtDoc];
      },
    });
    const restoreInv = stubProperties(InvestmentHolding, {
      async findOneAndUpdate(q, u) {
        if (String(q._id) !== String(holdingId)) return null;
        Object.assign(holdingDoc, u.$set);
        return holdingDoc;
      },
    });
    const restoreNw = stubProperties(NetWorthItem, {
      async findOneAndUpdate(q, u) {
        if (String(q._id) !== String(nwId)) return null;
        Object.assign(nwDoc, u.$set);
        return nwDoc;
      },
      async find() {
        return [nwDoc];
      },
    });
    const restoreSnap = stubProperties(NetWorthSnapshot, {
      async findOneAndUpdate(q, u) {
        return { ...q, ...u.$set };
      },
    });
    const restorePref = stubProperties(UserPreference, {
      async findOne() {
        return prefDoc;
      },
      async findOneAndUpdate(q, u) {
        prefDoc = { ...(prefDoc || {}), ...u.$set };
        return prefDoc;
      },
    });

    try {
      const debtRes = await invokeApp(app, {
        method: 'PUT',
        url: `/api/debts/${debtId}`,
        headers: { Authorization: `Bearer ${token}` },
        body: { dueDayOfMonth: 18, extraPayment: 2500 },
      });
      assert.equal(debtRes.status, 200);
      assert.equal(debtDoc.dueDayOfMonth, 18);

      const badDueDay = await invokeApp(app, {
        method: 'PUT',
        url: `/api/debts/${debtId}`,
        headers: { Authorization: `Bearer ${token}` },
        body: { dueDayOfMonth: 35 },
      });
      assert.equal(badDueDay.status, 400);

      const invRes = await invokeApp(app, {
        method: 'PUT',
        url: `/api/investments/${holdingId}`,
        headers: { Authorization: `Bearer ${token}` },
        body: { symbol: 'vti', assetClass: 'stock', currency: 'JPY' },
      });
      assert.equal(invRes.status, 200);
      assert.equal(holdingDoc.symbol, 'VTI');
      assert.equal(holdingDoc.assetClass, 'stock');
      assert.equal(holdingDoc.currency, 'JPY');

      const nwRes = await invokeApp(app, {
        method: 'PUT',
        url: `/api/net-worth/items/${nwId}`,
        headers: { Authorization: `Bearer ${token}` },
        body: { lastValuedDate: '2026-06-15' },
      });
      assert.equal(nwRes.status, 200);
      assert.equal(nwDoc.lastValuedDate, '2026-06-15');

      const prefRes = await invokeApp(app, {
        method: 'PUT',
        url: '/api/preferences',
        headers: { Authorization: `Bearer ${token}` },
        body: { preferredCurrency: 'jpy' },
      });
      assert.equal(prefRes.status, 200);
      assert.equal(prefRes.body.data.preferredCurrency, 'JPY');
    } finally {
      restoreDebt();
      restoreInv();
      restoreNw();
      restoreSnap();
      restorePref();
    }
  });

  it('cascades cleanup when deleting linked bills, savings goals, and recurring rules', async () => {
    const billId = new mongoose.Types.ObjectId();
    const ruleId = new mongoose.Types.ObjectId();
    const goalId = new mongoose.Types.ObjectId();

    let cancelledRecurring = false;
    let cancelledPlans = false;
    let unlinkedBills = false;

    const restoreBill = stubProperties(BillSubscription, {
      async findOneAndDelete(q) {
        if (String(q._id) === String(billId)) {
          return { _id: billId, user: userId, recurringRule: ruleId };
        }
        return null;
      },
      async updateMany(q, u) {
        if (String(q.recurringRule) === String(ruleId) && u.$set.recurringRule === null) {
          unlinkedBills = true;
        }
        return { modifiedCount: 1 };
      },
    });
    const restoreRec = stubProperties(RecurringTransaction, {
      async findOneAndUpdate(q, u) {
        if (String(q._id) === String(ruleId) && u.$set.status === 'cancelled') {
          cancelledRecurring = true;
        }
        return { _id: ruleId, status: 'cancelled' };
      },
      async findOneAndDelete(q) {
        if (String(q._id) === String(ruleId)) {
          return { _id: ruleId, user: userId };
        }
        return null;
      },
    });
    const restoreGoal = stubProperties(SavingsGoal, {
      async findOneAndDelete(q) {
        if (String(q._id) === String(goalId)) {
          return { _id: goalId, user: userId };
        }
        return null;
      },
      async find() {
        return [];
      },
    });
    const restorePlan = stubProperties(SavingsPlan, {
      async updateMany(q, u) {
        if (String(q.goal) === String(goalId) && u.$set.status === 'cancelled') {
          cancelledPlans = true;
        }
        return { modifiedCount: 1 };
      },
    });
    const restoreNotif = stubProperties(Notification, {
      async find() {
        return [];
      },
      async deleteMany() {
        return { deletedCount: 0 };
      },
    });

    try {
      const delBill = await invokeApp(app, {
        method: 'DELETE',
        url: `/api/bills/${billId}`,
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(delBill.status, 200);
      assert.equal(cancelledRecurring, true);

      const delGoal = await invokeApp(app, {
        method: 'DELETE',
        url: `/api/savings-goals/${goalId}`,
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(delGoal.status, 200);
      assert.equal(cancelledPlans, true);

      const delRule = await invokeApp(app, {
        method: 'DELETE',
        url: `/api/recurring-transactions/${ruleId}`,
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(delRule.status, 200);
      assert.equal(unlinkedBills, true);
    } finally {
      restoreBill();
      restoreRec();
      restoreGoal();
      restorePlan();
      restoreNotif();
    }
  });
});
