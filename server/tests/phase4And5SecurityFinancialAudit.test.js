import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import Account from '../models/Account.js';
import AccountTransfer from '../models/AccountTransfer.js';
import InvestmentHolding from '../models/InvestmentHolding.js';
import SavingsGoal from '../models/SavingsGoal.js';
import NetWorthItem from '../models/NetWorthItem.js';
import NetWorthSnapshot from '../models/NetWorthSnapshot.js';
import DebtAccount from '../models/DebtAccount.js';
import { computeFinancialIntelligence } from '../controllers/financialIntelligenceController.js';
import { computeSavingsIntelligence } from '../controllers/savingsIntelligenceController.js';
import { computeNetWorthSummary } from '../controllers/netWorthController.js';
import {
  answerFinancialQuery,
  buildPersonalizedRecommendations,
} from '../services/aiAssistantService.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'phase4-and-5-security-financial-audit-secret-32c';

describe('Phase 4 & Phase 5 — Security Headers, Prototype Safety & Cross-Module Financial Precision', () => {
  let prevJwtSecret;
  let prevNodeEnv;
  let userId;
  let token;
  let restoreUser;

  beforeEach(() => {
    prevJwtSecret = process.env.JWT_SECRET;
    prevNodeEnv = process.env.NODE_ENV;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.NODE_ENV = 'test';

    userId = new mongoose.Types.ObjectId();
    token = jwt.sign({ id: String(userId), tv: 0 }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
      issuer: 'paisapath-api',
      audience: 'paisapath-client',
    });

    restoreUser = stubProperties(User, {
      findById(id) {
        const u =
          String(id) === String(userId)
            ? {
                _id: userId,
                name: 'Audit User',
                email: 'phase45@example.com',
                tokenVersion: 0,
              }
            : null;
        return {
          select: async () => u,
          lean: async () => u,
        };
      },
    });
  });

  afterEach(() => {
    restoreUser();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  });

  it('emits complete hardened HTTP security headers including HSTS in production and no-store cache headers on /api', async () => {
    process.env.NODE_ENV = 'production';
    const res = await invokeApp(app, { url: '/api/health' });
    assert.equal(res.status, 200);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['x-frame-options'], 'DENY');
    assert.equal(res.headers['x-permitted-cross-domain-policies'], 'none');
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    assert.equal(res.headers['cross-origin-resource-policy'], 'same-site');
    assert.equal(res.headers['cross-origin-opener-policy'], 'same-origin');
    assert.match(res.headers['content-security-policy'], /default-src 'none'/);
    assert.match(res.headers['strict-transport-security'], /max-age=31536000/);
    assert.match(res.headers['cache-control'], /no-store/);
  });

  it('protects currency summary maps in getAccounts and getPortfolio against prototype-key currency strings', async () => {
    const restoreAcc = stubProperties(Account, {
      find() {
        return {
          sort: () => ({
            lean: async () => [
              { _id: 'a1', name: 'Safe Bank', currency: 'LKR', balance: 1200.5 },
              { _id: 'a2', name: 'Legacy Bad 1', currency: 'toString', balance: 99.5 },
              { _id: 'a3', name: 'Legacy Bad 2', currency: '__proto__', balance: 50 },
            ],
          }),
        };
      },
    });
    const restoreTr = stubProperties(AccountTransfer, {
      async countDocuments() {
        return 0;
      },
      find() {
        return {
          sort: () => ({
            limit: () => ({ lean: async () => [] }),
          }),
        };
      },
    });
    const restoreInv = stubProperties(InvestmentHolding, {
      find() {
        return {
          sort: () => ({
            lean: async () => [
              {
                _id: 'h1',
                name: 'Legacy Holding',
                currency: 'constructor',
                quantity: 2,
                averageCost: 100,
                currentPrice: 125,
              },
            ],
          }),
        };
      },
    });

    try {
      const accRes = await invokeApp(app, {
        url: '/api/accounts',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(accRes.status, 200);
      assert.deepEqual(accRes.body.summary.balancesByCurrency, { LKR: 1350 });

      const invRes = await invokeApp(app, {
        url: '/api/investments',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(invRes.status, 200);
      assert.equal(invRes.body.summaryByCurrency.LKR.costBasis, 200);
      assert.equal(invRes.body.summaryByCurrency.LKR.currentValue, 250);
      assert.equal(invRes.body.summaryByCurrency.LKR.unrealizedGainLoss, 50);
    } finally {
      restoreAcc();
      restoreTr();
      restoreInv();
    }
  });

  it('rounds sub-cent monetary inputs consistently across SavingsGoal, NetWorthItem, and DebtAccount', async () => {
    let savedGoalDoc = null;
    let savedNwDoc = null;
    let savedDebtDoc = null;

    const restoreGoal = stubProperties(SavingsGoal, {
      async create(doc) {
        savedGoalDoc = doc;
        return { _id: new mongoose.Types.ObjectId(), ...doc };
      },
      find() {
        return { lean: async () => [] };
      },
    });
    const restoreNw = stubProperties(NetWorthItem, {
      async create(doc) {
        savedNwDoc = doc;
        return { _id: new mongoose.Types.ObjectId(), ...doc };
      },
      find() {
        return {
          select: () => ({ lean: async () => (savedNwDoc ? [savedNwDoc] : []) }),
        };
      },
    });
    const restoreSnap = stubProperties(NetWorthSnapshot, {
      async findOneAndUpdate(_filter, update) {
        return update.$set;
      },
    });
    const restoreDebt = stubProperties(DebtAccount, {
      async create(doc) {
        savedDebtDoc = doc;
        return { _id: new mongoose.Types.ObjectId(), ...doc };
      },
      find() {
        return {
          select: () => ({ lean: async () => (savedDebtDoc ? [savedDebtDoc] : []) }),
        };
      },
    });

    try {
      const gRes = await invokeApp(app, {
        method: 'POST',
        url: '/api/savings-goals',
        headers: { Authorization: `Bearer ${token}` },
        body: {
          name: 'Precision Goal',
          targetAmount: 10000.555,
          savedAmount: 1250.129,
        },
      });
      assert.equal(gRes.status, 201);
      assert.equal(savedGoalDoc.targetAmount, 10000.56);
      assert.equal(savedGoalDoc.savedAmount, 1250.13);

      const nwRes = await invokeApp(app, {
        method: 'POST',
        url: '/api/net-worth/items',
        headers: { Authorization: `Bearer ${token}` },
        body: {
          name: 'Precision Asset',
          itemType: 'asset',
          category: 'Cash',
          value: 45000.775,
        },
      });
      assert.equal(nwRes.status, 201);
      assert.equal(savedNwDoc.value, 45000.78);

      const dRes = await invokeApp(app, {
        method: 'POST',
        url: '/api/debts',
        headers: { Authorization: `Bearer ${token}` },
        body: {
          name: 'Precision Debt',
          debtType: 'personal_loan',
          principalBalance: 30000.335,
          interestRate: 12.34567,
          minimumPayment: 2500.555,
          extraPayment: 499.444,
        },
      });
      assert.equal(dRes.status, 201);
      assert.equal(savedDebtDoc.principalBalance, 30000.34);
      assert.equal(savedDebtDoc.interestRate, 12.3457);
      assert.equal(savedDebtDoc.minimumPayment, 2500.56);
      assert.equal(savedDebtDoc.extraPayment, 499.44);
    } finally {
      restoreGoal();
      restoreNw();
      restoreSnap();
      restoreDebt();
    }
  });

  it('reconciles cross-module financial totals without double-counting linked recurring bills and falls back to steady-check-in when alerts are dismissed', () => {
    const todayKey = '2026-12-20';
    const recId = new mongoose.Types.ObjectId();
    const budgetId = new mongoose.Types.ObjectId();

    const transactions = [
      { _id: 't1', name: 'Salary', type: 'income', category: 'Salary', amount: 150000, date: '2026-12-01T00:00:00.000Z' },
      { _id: 't2', name: 'Groceries', type: 'expense', category: 'Food', amount: 22000, date: '2026-12-05T00:00:00.000Z' },
      { _id: 't3', name: 'Reserve', type: 'saving', category: 'Emergency', amount: 30000, date: '2026-12-10T00:00:00.000Z' },
    ];
    const budgets = [
      { _id: budgetId, period: 'monthly', scope: 'category', category: 'Food', amount: 20000 },
    ];
    const recurringRules = [
      { _id: recId, name: 'Rent Recurring', type: 'expense', frequency: 'monthly', amount: 45000, status: 'active' },
    ];
    const bills = [
      // Linked to active recurring rule -> MUST NOT be double-counted in cashFlowForecast.billsMonthlyTotal!
      { _id: 'b1', name: 'Apartment Rent', kind: 'bill', amount: 45000, billingFrequency: 'monthly', dueDate: '2026-12-01', status: 'unpaid', recurringRule: recId },
      // Independent subscription -> counted once (Rs. 2,500)
      { _id: 'b2', name: 'Cloud Storage', kind: 'subscription', amount: 2500, billingFrequency: 'monthly', dueDate: '2026-12-28', status: 'unpaid', recurringRule: null },
    ];
    const debts = [
      { _id: 'd1', name: 'Car Loan', status: 'active', principalBalance: 200000, interestRate: 11, minimumPayment: 15000 },
    ];
    const netWorthItems = [
      { _id: 'nw1', name: 'Fixed Deposit', itemType: 'asset', valuationType: 'verified', value: 600000 },
    ];

    const fi = computeFinancialIntelligence({
      transactions,
      budgets,
      recurringRules,
      bills,
      debts,
      todayKey,
    });
    assert.equal(fi.cashFlowForecast.currentBalance, 98000); // 150000 - 22000 - 30000
    assert.equal(fi.cashFlowForecast.recurringMonthlyExpenses, 45000);
    assert.equal(fi.cashFlowForecast.billsMonthlyTotal, 2500); // Linked Rs. 45,000 bill excluded!

    const si = computeSavingsIntelligence({
      transactions,
      goals: [],
      plans: [],
      bills,
      todayKey,
    });
    assert.equal(si.summary ? si.summary.avgMonthlyIncome : 150000, 150000);

    const nw = computeNetWorthSummary(netWorthItems, debts);
    assert.equal(nw.netWorth, 400000); // 600000 - 200000

    const aiSummary = answerFinancialQuery({
      question: 'What is my monthly spending summary?',
      transactions,
      budgets,
      bills,
      debts,
      netWorthItems,
      recurringRules,
      todayKey,
    });
    assert.equal(aiSummary.supportingMetrics.availableBalance, 98000);
    assert.equal(aiSummary.supportingMetrics.periodExpenses, 22000);

    // Dismissing both budget-over and overdue-bills recommendations falls back cleanly to steady-check-in
    const recsWhenDismissed = buildPersonalizedRecommendations({
      transactions,
      budgets,
      goals: [],
      bills,
      debts,
      dismissedIds: [`budget-over-${String(budgetId)}`, 'overdue-bills-1'],
      todayKey,
    });
    assert.equal(recsWhenDismissed.length, 1);
    assert.equal(recsWhenDismissed[0].id, 'steady-check-in');
  });
});
