import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import {
  convertWithExplicitRate,
  roundCurrency,
  roundDecimal,
  roundForCurrency,
  roundPercentage,
  SUPPORTED_CURRENCY_CODES,
} from '../utils/currencyUtils.js';
import {
  getBudgetPeriodRange,
  getColomboDateKey,
} from '../utils/budgetDateUtils.js';
import {
  estimateMonthlyAmount,
  getOccurrenceDateKey,
  getNextOccurrenceAfter,
} from '../utils/recurringDateUtils.js';
import { computeFinancialIntelligence } from '../controllers/financialIntelligenceController.js';
import { computeNetWorthSummary } from '../controllers/netWorthController.js';
import { computeSavingsIntelligence } from '../controllers/savingsIntelligenceController.js';
import { calculateDebtPayoffProjection } from '../controllers/debtController.js';
import {
  analyzeSpendingPatterns,
  answerFinancialQuery,
} from '../services/aiAssistantService.js';

describe('Financial Accuracy & Edge-Case Verification (Stage 5 & Stage 6)', () => {
  it('rounds tricky IEEE-754 decimals accurately across positive, negative, and zero-decimal currencies', () => {
    assert.equal(roundForCurrency(1.005, 'LKR'), 1.01);
    assert.equal(roundForCurrency(-1.005, 'LKR'), -1.01);
    assert.equal(roundForCurrency(0.1 + 0.2, 'USD'), 0.3);
    assert.equal(roundForCurrency(-0.001, 'LKR'), 0);
    assert.equal(roundForCurrency(1549.6, 'JPY'), 1550);
    assert.ok(SUPPORTED_CURRENCY_CODES.includes('JPY'));

    const tooLargeRate = convertWithExplicitRate(100, 'USD', 'LKR', 1e9);
    assert.ok(tooLargeRate.error);
    const tooSmallRate = convertWithExplicitRate(100, 'USD', 'LKR', 0);
    assert.ok(tooSmallRate.error);
  });

  it('validates Asia/Colombo calendar dates, leap years, and month-end recurring boundaries strictly', () => {
    assert.equal(getColomboDateKey('2026-02-31'), '');
    assert.equal(getColomboDateKey('2026-02-29'), '');
    assert.equal(getColomboDateKey('2024-02-29'), '2024-02-29');

    // UTC 2026-03-31T19:00:00Z is 2026-04-01 00:30 Asia/Colombo -> April budget!
    const aprilRange = getBudgetPeriodRange('monthly', new Date('2026-03-31T19:00:00.000Z'));
    assert.equal(aprilRange.startKey, '2026-04-01');
    assert.equal(aprilRange.endKey, '2026-04-30');

    // Month-end clamping & anchor restoration (Jan 31 -> Feb 28 -> Mar 31)
    assert.equal(getOccurrenceDateKey('2026-01-31', 'monthly', 1), '2026-02-28');
    assert.equal(getOccurrenceDateKey('2026-01-31', 'monthly', 2), '2026-03-31');

    // Leap-day yearly anchor (2024-02-29 -> 2025-02-28 -> 2028-02-29)
    assert.equal(getNextOccurrenceAfter('2024-02-29', 'yearly', '2024-02-29'), '2025-02-28');
    assert.equal(getOccurrenceDateKey('2024-02-29', 'yearly', 4), '2028-02-29');
  });

  it('prevents double-counting linked recurring bills in cash flow forecast and penalizes unbacked debt on zero income', () => {
    const ruleId = new mongoose.Types.ObjectId();

    const report = computeFinancialIntelligence({
      todayKey: '2026-06-15',
      transactions: [
        {
          _id: new mongoose.Types.ObjectId(),
          name: 'Coffee 1',
          amount: 0.1,
          category: 'Food',
          type: 'expense',
          date: new Date('2026-06-10T05:00:00.000Z'),
        },
        {
          _id: new mongoose.Types.ObjectId(),
          name: 'Coffee 2',
          amount: 0.2,
          category: 'Food',
          type: 'expense',
          date: new Date('2026-06-11T05:00:00.000Z'),
        },
      ],
      budgets: [
        {
          _id: new mongoose.Types.ObjectId(),
          scope: 'category',
          category: 'Food',
          period: 'monthly',
          amount: 0.3,
        },
      ],
      recurringRules: [
        {
          _id: ruleId,
          status: 'active',
          type: 'expense',
          amount: 10000,
          frequency: 'monthly',
        },
      ],
      bills: [
        // Linked to active recurring rule -> MUST NOT be double-counted!
        {
          _id: new mongoose.Types.ObjectId(),
          status: 'unpaid',
          dueDate: '2026-06-25',
          billingFrequency: 'monthly',
          amount: 10000,
          recurringRule: ruleId,
        },
        // Unlinked bill -> SHOULD be counted once!
        {
          _id: new mongoose.Types.ObjectId(),
          status: 'unpaid',
          dueDate: '2026-06-28',
          billingFrequency: 'monthly',
          amount: 2500,
          recurringRule: null,
        },
      ],
      debts: [
        {
          _id: new mongoose.Types.ObjectId(),
          status: 'active',
          principalBalance: 50000,
          interestRate: 18,
          minimumPayment: 5000,
        },
      ],
    });

    // 0.1 + 0.2 === 0.3 rounded -> budget adherence must be full 25/25 (not falsely over-budget!)
    const budgetPillar = report.healthScore.components.find(
      (c) => c.key === 'budget_adherence'
    );
    assert.equal(budgetPillar.score, 25);

    // Zero income + active debt -> MUST NOT earn full 25/25 on Bills & Debt Readiness!
    const readinessPillar = report.healthScore.components.find(
      (c) => c.key === 'bills_debt_readiness'
    );
    assert.ok(readinessPillar.score <= 12);
    assert.match(readinessPillar.explanation, /no recorded recent income/i);

    // Cash flow expectedMonthlyExpenses must be 10000 + 2500 = 12500 (NOT 22500!)
    assert.equal(report.cashFlowForecast.expectedMonthlyExpenses, 12500);
    // Negative balance handled accurately without NaN
    assert.equal(report.cashFlowForecast.currentBalance, -0.3);
  });

  it('detects 3-item category anomalies, groups categories case-insensitively, and enforces word-boundary matching in AI queries', () => {
    const txs = [
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Lunch A',
        amount: 1000,
        category: 'Food',
        type: 'expense',
        date: new Date('2026-06-05T06:00:00.000Z'),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Lunch B',
        amount: 1100,
        category: 'food',
        type: 'expense',
        date: new Date('2026-06-08T06:00:00.000Z'),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Catering Feast',
        amount: 8500,
        category: 'FOOD',
        type: 'expense',
        date: new Date('2026-06-12T06:00:00.000Z'),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Sketchbook',
        amount: 500,
        category: 'Art',
        type: 'expense',
        date: new Date('2026-06-10T06:00:00.000Z'),
      },
    ];

    const patterns = analyzeSpendingPatterns(txs, '2026-06-15');
    assert.equal(patterns.hasSufficientData, true);
    assert.equal(patterns.unusualTransactions.length, 1);
    assert.equal(patterns.unusualTransactions[0].name, 'Catering Feast');

    // Case-insensitive Food aggregation = 1000 + 1100 + 8500 = 10600
    const foodQuery = answerFinancialQuery({
      question: 'How much did I spend on food this month?',
      transactions: txs,
      todayKey: '2026-06-15',
    });
    assert.equal(foodQuery.intent, 'category_spending');
    assert.equal(foodQuery.supportingMetrics.amount, 10600);

    // Word-boundary: asking about "party" must NOT falsely match "Art"
    const partyQuery = answerFinancialQuery({
      question: 'How much did I spend on party this month?',
      transactions: txs,
      todayKey: '2026-06-15',
    });
    assert.notEqual(partyQuery.intent, 'category_spending');
  });

  it('handles debt amortization edge cases including zero-APR loans, calendar payoff dates, and underpayment warnings', () => {
    const zeroApr = calculateDebtPayoffProjection(12000, 0, 1000, '2026-02-01');
    assert.equal(zeroApr.isPayable, true);
    assert.equal(zeroApr.monthsToPayoff, 12);
    assert.equal(zeroApr.totalInterest, 0);
    assert.equal(zeroApr.estimatedPayoffDate, '2027-02-01');

    const underpaid = calculateDebtPayoffProjection(100000, 24, 1500, '2026-06-15');
    assert.equal(underpaid.monthsToPayoff, null);
    assert.equal(underpaid.isPayable, false);
    assert.match(underpaid.warning, /interest/i);
  });

  it('reconciles period net balance vs all-time available balance and formats negative Rs. cleanly in AI summaries', () => {
    const txs = [
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Prior Month Expense',
        amount: 500,
        category: 'Food',
        type: 'expense',
        date: new Date('2026-11-15T06:00:00.000Z'),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Current Month Expense',
        amount: 100,
        category: 'Utilities',
        type: 'expense',
        date: new Date('2026-12-10T06:00:00.000Z'),
      },
    ];

    const summary = answerFinancialQuery({
      question: 'What is my monthly spending summary?',
      transactions: txs,
      todayKey: '2026-12-20',
    });

    assert.equal(summary.intent, 'spending_and_balance_summary');
    assert.equal(summary.supportingMetrics.periodExpenses, 100);
    assert.equal(summary.supportingMetrics.periodNetBalance, -100);
    assert.equal(summary.supportingMetrics.availableBalance, -600);
    assert.equal(summary.supportingMetrics.priorPeriodsNet, -500);
    assert.match(summary.answer, /-Rs\. 100/);
    assert.match(summary.answer, /-Rs\. 600/);
    assert.match(summary.answer, /-Rs\. 500 from prior periods/);
    assert.doesNotMatch(summary.answer, /Rs\. -/);
  });

  it('maintains scaled-epsilon half-up rounding symmetry for small, negative, and large monetary values', () => {
    assert.equal(roundCurrency(1.005), 1.01);
    assert.equal(roundCurrency(-1.005), -1.01);
    assert.equal(roundCurrency(35.855), 35.86);
    assert.equal(roundCurrency(-35.855), -35.86);
    assert.equal(roundCurrency(-1.015), -1.02);
    assert.equal(Object.is(roundCurrency(-0.001), 0), true);

    // Large values where unscaled Number.EPSILON was previously absorbed by IEEE-754 mantissa
    assert.equal(roundCurrency(10_000_000.005), 10_000_000.01);
    assert.equal(roundCurrency(1_000_000_000.005), 1_000_000_000.01);
    assert.equal(roundCurrency(-1_000_000_000.005), -1_000_000_000.01);
    assert.equal(roundDecimal(12345.6785, 3), 12345.679);
    assert.equal(roundForCurrency(1549.5, 'JPY'), 1550);

    // Symmetric percentage rounding and no -0
    assert.equal(roundPercentage(33.35, 1), 33.4);
    assert.equal(roundPercentage(-33.35, 1), -33.4);
    assert.equal(Object.is(roundPercentage(-0.01, 1), 0), true);

    // Recurring monthly estimates use canonical rounding
    assert.equal(estimateMonthlyAmount(1200, 'yearly'), 100);
    assert.equal(estimateMonthlyAmount(1000, 'monthly'), 1000);
    assert.equal(estimateMonthlyAmount(0.01, 'weekly'), 0.04);
  });

  it('keeps Net Worth verifiedLiabilities + estimatedLiabilities equal to totalLiabilities when active debts exist', () => {
    const summary = computeNetWorthSummary(
      [
        { itemType: 'asset', valuationType: 'verified', value: 500000.1 },
        { itemType: 'asset', valuationType: 'estimate', value: 250000.2 },
        { itemType: 'liability', valuationType: 'verified', value: 25000.05 },
        { itemType: 'liability', valuationType: 'estimate', value: 15000.15 },
      ],
      [
        { status: 'active', principalBalance: 110000.3 },
        { status: 'paid_off', principalBalance: 99999 },
      ]
    );

    assert.equal(summary.totalAssets, 750000.3);
    assert.equal(summary.manualLiabilities, 40000.2);
    assert.equal(summary.debtAccountsLiabilities, 110000.3);
    assert.equal(summary.verifiedLiabilities, 135000.35);
    assert.equal(summary.estimatedLiabilities, 15000.15);
    assert.equal(
      roundCurrency(summary.verifiedLiabilities + summary.estimatedLiabilities),
      summary.totalLiabilities
    );
    assert.equal(summary.totalLiabilities, 150000.5);
    assert.equal(summary.netWorth, 599999.8);
  });

  it('aggregates categories case-insensitively across Financial Intelligence and Savings Intelligence', () => {
    const transactions = [
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Groceries',
        amount: 4000,
        category: 'Food',
        type: 'expense',
        date: new Date('2026-06-05T06:00:00.000Z'),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Dinner',
        amount: 3500,
        category: 'food',
        type: 'expense',
        date: new Date('2026-06-10T06:00:00.000Z'),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Rent',
        amount: 6000,
        category: 'Rent',
        type: 'expense',
        date: new Date('2026-06-02T06:00:00.000Z'),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        name: 'Salary',
        amount: 25000,
        category: 'Salary',
        type: 'income',
        date: new Date('2026-06-01T06:00:00.000Z'),
      },
    ];

    const fi = computeFinancialIntelligence({
      transactions,
      todayKey: '2026-06-15',
    });

    const foodTrends = fi.categoryTrends.filter(
      (c) => c.category.toLowerCase() === 'food'
    );
    assert.equal(foodTrends.length, 1);
    assert.equal(foodTrends[0].currentAmount, 7500);

    const savings = computeSavingsIntelligence({
      transactions,
      goals: [],
      plans: [],
      bills: [],
      todayKey: '2026-06-15',
    });

    const trimRec = savings.recommendations.find((r) => r.id === 'top-category-trim');
    assert.ok(trimRec);
    assert.equal(trimRec.category.toLowerCase(), 'food');
    assert.equal(trimRec.suggestedMonthlyAmount, 750);
  });
});
