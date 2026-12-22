import Transaction from '../models/Transaction.js';
import Budget from '../models/Budget.js';
import RecurringTransaction from '../models/RecurringTransaction.js';
import BillSubscription from '../models/BillSubscription.js';
import DebtAccount from '../models/DebtAccount.js';
import {
  getBudgetPeriodRange,
  getColomboDateKey,
  isDateInBudgetRange,
} from '../utils/budgetDateUtils.js';
import {
  estimateMonthlyAmount,
  getColomboTodayKey,
  parseDateKey,
} from '../utils/recurringDateUtils.js';
import { estimateMonthlyBillingCost } from './billController.js';
import { roundCurrency, roundPercentage } from '../utils/currencyUtils.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import { execLean, isModelMethodAvailable } from '../utils/queryHelpers.js';

const roundPercent = roundPercentage;
const toPlain = (doc) => (typeof doc?.toObject === 'function' ? doc.toObject() : doc);

const getRecentMonthsOrdered = (todayKey, count = 6) => {
  const parts = parseDateKey(todayKey);
  if (!parts) return [];

  return Array.from({ length: count }, (_, idx) => {
    const d = new Date(
      Date.UTC(parts.year, parts.month - 1 - (count - 1 - idx), 1, 12, 0, 0)
    );
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const label = new Intl.DateTimeFormat('en-US', {
      month: 'short',
      year: '2-digit',
      timeZone: 'Asia/Colombo',
    }).format(d);
    return { key: `${y}-${m}`, label };
  });
};

export const computeFinancialIntelligence = ({
  transactions = [],
  budgets = [],
  recurringRules = [],
  bills = [],
  debts = [],
  todayKey = getColomboTodayKey(),
  allTimeTotals = null,
}) => {
  const plainTx = transactions.map(toPlain);
  const months = getRecentMonthsOrdered(todayKey, 6);
  const monthBuckets = new Map(
    months.map((m) => [
      m.key,
      {
        key: m.key,
        label: m.label,
        income: 0,
        expenses: 0,
        savings: 0,
        net: 0,
        categoriesMap: new Map(),
      },
    ])
  );

  const hasPrecomputedAllTime =
    allTimeTotals && typeof allTimeTotals === 'object';
  let allTimeIncome = hasPrecomputedAllTime
    ? Number(allTimeTotals.income) || 0
    : 0;
  let allTimeExpenses = hasPrecomputedAllTime
    ? Number(allTimeTotals.expenses) || 0
    : 0;
  let allTimeSavings = hasPrecomputedAllTime
    ? Number(allTimeTotals.savings) || 0
    : 0;
  let weekendSpend = 0;
  let weekdaySpend = 0;
  let expenseCountRecent = 0;

  const categoryDisplayNames = new Map();

  for (const tx of plainTx) {
    const amount = Number(tx.amount) || 0;
    if (amount <= 0) continue;

    if (!hasPrecomputedAllTime) {
      if (tx.type === 'income') allTimeIncome += amount;
      else if (tx.type === 'expense') allTimeExpenses += amount;
      else if (tx.type === 'saving') allTimeSavings += amount;
    }

    const dateKey = getColomboDateKey(tx.date);
    const monthKey = dateKey ? dateKey.slice(0, 7) : '';
    const bucket = monthBuckets.get(monthKey);
    if (!bucket) continue;

    if (tx.type === 'income') {
      bucket.income = roundCurrency(bucket.income + amount);
    } else if (tx.type === 'expense') {
      bucket.expenses = roundCurrency(bucket.expenses + amount);
      const rawCat = (tx.category || 'Other').trim() || 'Other';
      const catKey = rawCat.toLowerCase();
      if (!categoryDisplayNames.has(catKey)) {
        categoryDisplayNames.set(catKey, rawCat);
      }
      const canonicalCat = categoryDisplayNames.get(catKey);
      bucket.categoriesMap.set(
        canonicalCat,
        roundCurrency((bucket.categoriesMap.get(canonicalCat) || 0) + amount)
      );
      expenseCountRecent += 1;

      const parsed = parseDateKey(dateKey);
      if (parsed) {
        const dow = new Date(
          Date.UTC(parsed.year, parsed.month - 1, parsed.day, 12, 0, 0)
        ).getUTCDay();
        if (dow === 0 || dow === 6) weekendSpend += amount;
        else weekdaySpend += amount;
      }
    } else if (tx.type === 'saving') {
      bucket.savings = roundCurrency(bucket.savings + amount);
    }
  }

  const orderedBuckets = Array.from(monthBuckets.values());
  const monthlySeries = orderedBuckets.map(({ categoriesMap, ...rest }) => {
    const safeCategories = Object.create(null);
    for (const [cat, total] of categoriesMap.entries()) {
      safeCategories[cat] = total;
    }
    return {
      ...rest,
      categories: safeCategories,
      net: roundCurrency(rest.income - rest.expenses - rest.savings),
    };
  });

  const currentBucket = orderedBuckets[orderedBuckets.length - 1] || null;
  const previousBucket = orderedBuckets[orderedBuckets.length - 2] || null;
  const currentMonth = monthlySeries[monthlySeries.length - 1] || null;
  const previousMonth = monthlySeries[monthlySeries.length - 2] || null;

  // Month-over-month category trend comparison (Map-backed so prototype keys like
  // "toString", "constructor", or "__proto__" never collide with Object.prototype)
  const allCats = new Set([
    ...(currentBucket ? currentBucket.categoriesMap.keys() : []),
    ...(previousBucket ? previousBucket.categoriesMap.keys() : []),
  ]);

  const categoryTrends = Array.from(allCats)
    .map((category) => {
      const currentAmt = roundCurrency(
        currentBucket?.categoriesMap.get(category) || 0
      );
      const prevAmt = roundCurrency(
        previousBucket?.categoriesMap.get(category) || 0
      );
      const delta = roundCurrency(currentAmt - prevAmt);
      const changePercent =
        prevAmt > 0
          ? roundPercent(((currentAmt - prevAmt) / prevAmt) * 100)
          : currentAmt > 0
            ? 100
            : 0;

      return {
        category,
        currentAmount: currentAmt,
        previousAmount: prevAmt,
        delta,
        changePercent,
      };
    })
    .sort((a, b) => b.currentAmount - a.currentAmount);

  const spendingBehavior = {
    weekdaySpending: roundCurrency(weekdaySpend),
    weekendSpending: roundCurrency(weekendSpend),
    averageExpenseSize:
      expenseCountRecent > 0
        ? roundCurrency((weekdaySpend + weekendSpend) / expenseCountRecent)
        : 0,
    monthlyComparison: {
      currentMonthLabel: currentMonth?.label || '',
      previousMonthLabel: previousMonth?.label || '',
      incomeDelta: roundCurrency(
        (currentMonth?.income || 0) - (previousMonth?.income || 0)
      ),
      expenseDelta: roundCurrency(
        (currentMonth?.expenses || 0) - (previousMonth?.expenses || 0)
      ),
      savingsDelta: roundCurrency(
        (currentMonth?.savings || 0) - (previousMonth?.savings || 0)
      ),
    },
  };

  // ============================================
  // TRANSPARENT FINANCIAL HEALTH SCORE (0 - 100)
  // ============================================
  const activeMonths = monthlySeries.filter(
    (m) => m.income > 0 || m.expenses > 0 || m.savings > 0
  );
  const recent3 = monthlySeries.slice(-3);
  const recent3Active = Math.max(
    1,
    recent3.filter((m) => m.income > 0 || m.expenses > 0 || m.savings > 0).length
  );
  const avgIncome = roundCurrency(
    recent3.reduce((s, m) => s + m.income, 0) / recent3Active
  );
  const avgExpenses = roundCurrency(
    recent3.reduce((s, m) => s + m.expenses, 0) / recent3Active
  );
  const avgSavings = roundCurrency(
    recent3.reduce((s, m) => s + m.savings, 0) / recent3Active
  );

  const hasSufficientData = activeMonths.length > 0;

  // Component 1: Savings Rate (0-25 pts; 20%+ savings rate = 25 pts)
  const savingsRatePct =
    avgIncome > 0 ? roundPercent((avgSavings / avgIncome) * 100) : 0;
  const savingsScore = hasSufficientData
    ? Math.min(25, Math.round((Math.max(0, savingsRatePct) / 20) * 25))
    : 0;

  // Component 2: Expense Control / Income Coverage (0-25 pts; <=70% expense ratio = 25 pts)
  const expenseRatioPct =
    avgIncome > 0 ? roundPercent((avgExpenses / avgIncome) * 100) : 0;
  const expenseScore = !hasSufficientData
    ? 0
    : avgIncome <= 0
      ? 0
      : expenseRatioPct <= 70
        ? 25
        : expenseRatioPct >= 100
          ? 0
          : Math.round(((100 - expenseRatioPct) / 30) * 25);

  // Component 3: Budget Adherence (0-25 pts based on % of budgets within limit)
  const plainBudgets = budgets.map(toPlain);
  let withinLimitCount = 0;
  if (plainBudgets.length > 0) {
    const monthlyRange = getBudgetPeriodRange('monthly', todayKey);
    const weeklyRange = getBudgetPeriodRange('weekly', todayKey);
    const expenseEntries = [];
    for (const tx of plainTx) {
      if (tx.type !== 'expense') continue;
      const dateKey = getColomboDateKey(tx.date);
      if (!dateKey) continue;
      expenseEntries.push({
        dateKey,
        categoryKey: (tx.category || '').trim().toLowerCase(),
        amount: Number(tx.amount) || 0,
      });
    }

    for (const b of plainBudgets) {
      const range = b.period === 'weekly' ? weeklyRange : monthlyRange;
      const budgetCatKey = (b.category || '').trim().toLowerCase();
      const spent = roundCurrency(
        expenseEntries.reduce((sum, entry) => {
          if (entry.dateKey < range.startKey || entry.dateKey > range.endKey) {
            return sum;
          }
          if (b.scope === 'category' && entry.categoryKey !== budgetCatKey) {
            return sum;
          }
          return sum + entry.amount;
        }, 0)
      );
      if (spent <= roundCurrency(Number(b.amount || 0))) withinLimitCount += 1;
    }
  }
  const budgetScore =
    plainBudgets.length === 0
      ? hasSufficientData
        ? 15
        : 0
      : Math.round((withinLimitCount / plainBudgets.length) * 25);

  // Component 4: Bills & Debt Readiness (0-25 pts; penalizes overdue bills & high debt-payment-to-income)
  const plainBills = bills.map(toPlain);
  const overdueBillsCount = plainBills.filter(
    (b) => b.status !== 'paid' && b.dueDate < todayKey
  ).length;
  const activeDebts = debts.map(toPlain).filter((d) => d.status === 'active');
  const monthlyDebtObligation = roundCurrency(
    activeDebts.reduce((sum, d) => sum + (Number(d.minimumPayment) || 0), 0)
  );
  const hasUnbackedDebt = avgIncome <= 0 && monthlyDebtObligation > 0;
  const dtiRatio =
    avgIncome > 0
      ? (monthlyDebtObligation / avgIncome) * 100
      : hasUnbackedDebt
        ? 100
        : 0;
  let readinessScore = hasSufficientData ? 25 : 0;
  if (hasSufficientData) {
    readinessScore -= Math.min(12, overdueBillsCount * 6);
    if (hasUnbackedDebt || dtiRatio > 40) readinessScore -= 13;
    else if (dtiRatio > 25) readinessScore -= 7;
    else if (dtiRatio > 15) readinessScore -= 3;
    readinessScore = Math.max(0, readinessScore);
  }

  const totalScore = hasSufficientData
    ? Math.min(100, savingsScore + expenseScore + budgetScore + readinessScore)
    : null;

  const scoreBand =
    totalScore === null
      ? 'Insufficient Data'
      : totalScore >= 80
        ? 'Strong'
        : totalScore >= 60
          ? 'Steady'
          : totalScore >= 40
            ? 'Building'
            : 'Needs Attention';

  const healthScore = {
    score: totalScore,
    band: scoreBand,
    hasSufficientData,
    methodologyNote:
      'Transparent 100-point educational summary across four equal 25-point pillars using only your recorded PaisaPath data. This is not licensed financial advice.',
    components: [
      {
        key: 'savings_rate',
        label: 'Savings Rate',
        score: savingsScore,
        maxScore: 25,
        explanation:
          avgIncome > 0
            ? `Recent average savings rate is ${savingsRatePct}% (20%+ earns full 25/25).`
            : 'Record income and saving transactions to evaluate your savings rate.',
      },
      {
        key: 'expense_control',
        label: 'Expense-to-Income Ratio',
        score: expenseScore,
        maxScore: 25,
        explanation:
          avgIncome > 0
            ? `Recent expenses represent ${expenseRatioPct}% of income (70% or below earns full 25/25).`
            : 'Record income and expenses to evaluate expense coverage.',
      },
      {
        key: 'budget_adherence',
        label: 'Budget Adherence',
        score: budgetScore,
        maxScore: 25,
        explanation:
          plainBudgets.length > 0
            ? `${withinLimitCount} of ${plainBudgets.length} active budget(s) are currently within target.`
            : 'Baseline 15/25 assigned because no budgets are set yet—create budgets for precise tracking.',
      },
      {
        key: 'bills_debt_readiness',
        label: 'Bills & Debt Readiness',
        score: readinessScore,
        maxScore: 25,
        explanation: hasUnbackedDebt
          ? `${overdueBillsCount > 0 ? `${overdueBillsCount} overdue bill(s) detected; ` : ''}active monthly debt obligations exist with no recorded recent income.`
          : overdueBillsCount > 0
            ? `${overdueBillsCount} overdue bill(s) detected; monthly minimum debt obligations are ${roundPercent(dtiRatio)}% of recent income.`
            : `No overdue bills; monthly minimum debt obligations are ${roundPercent(dtiRatio)}% of recent income.`,
      },
    ],
  };

  // ============================================
  // CASH FLOW FORECASTING (Next 6 Months)
  // ============================================
  const currentBalance = roundCurrency(
    allTimeIncome - allTimeExpenses - allTimeSavings
  );
  const activeRecurring = recurringRules
    .map(toPlain)
    .filter((r) => r.status === 'active');

  const recurringMonthlyIncome = roundCurrency(
    activeRecurring
      .filter((r) => r.type === 'income')
      .reduce((sum, r) => sum + estimateMonthlyAmount(r.amount, r.frequency), 0)
  );
  const recurringMonthlyExpenses = roundCurrency(
    activeRecurring
      .filter((r) => r.type === 'expense')
      .reduce((sum, r) => sum + estimateMonthlyAmount(r.amount, r.frequency), 0)
  );
  // Exclude bills already linked to an active RecurringTransaction to prevent double-counting
  const activeRecurringIds = new Set(activeRecurring.map((r) => String(r._id)));
  const billsMonthlyTotal = roundCurrency(
    plainBills
      .filter(
        (b) =>
          b.billingFrequency !== 'one_time' &&
          (!b.recurringRule || !activeRecurringIds.has(String(b.recurringRule)))
      )
      .reduce(
        (sum, b) =>
          sum + estimateMonthlyBillingCost(b.amount, b.billingFrequency),
        0
      )
  );

  // Use the higher of active recurring commitments or recent historical average to stay realistic
  const expectedMonthlyIncome = roundCurrency(
    Math.max(recurringMonthlyIncome, avgIncome)
  );
  const expectedMonthlyExpenses = roundCurrency(
    Math.max(recurringMonthlyExpenses + billsMonthlyTotal, avgExpenses)
  );

  const todayParts = parseDateKey(todayKey);
  const forecastMonths = [];
  let baselineBal = currentBalance;
  let bestCaseBal = currentBalance;
  let conservativeBal = currentBalance;

  for (let i = 1; i <= 6; i += 1) {
    const d = todayParts
      ? new Date(Date.UTC(todayParts.year, todayParts.month - 1 + i, 1, 12, 0, 0))
      : new Date();
    const label = new Intl.DateTimeFormat('en-US', {
      month: 'short',
      year: 'numeric',
      timeZone: 'Asia/Colombo',
    }).format(d);

    const baselineNet = roundCurrency(
      expectedMonthlyIncome - expectedMonthlyExpenses
    );
    const bestNet = roundCurrency(
      expectedMonthlyIncome * 1.1 - expectedMonthlyExpenses * 0.9
    );
    const conservativeNet = roundCurrency(
      expectedMonthlyIncome * 0.9 - expectedMonthlyExpenses * 1.15
    );

    baselineBal = roundCurrency(baselineBal + baselineNet);
    bestCaseBal = roundCurrency(bestCaseBal + bestNet);
    conservativeBal = roundCurrency(conservativeBal + conservativeNet);

    forecastMonths.push({
      monthOffset: i,
      label,
      expectedIncome: expectedMonthlyIncome,
      expectedExpenses: expectedMonthlyExpenses,
      baselineNet,
      baselineBalance: baselineBal,
      bestCaseBalance: bestCaseBal,
      conservativeBalance: conservativeBal,
    });
  }

  const cashFlowForecast = {
    currentBalance,
    expectedMonthlyIncome,
    expectedMonthlyExpenses,
    recurringMonthlyIncome,
    recurringMonthlyExpenses,
    billsMonthlyTotal,
    projections: forecastMonths,
    assumptions: [
      'Baseline combines your active recurring schedules, recurring bills/subscriptions, and 3-month transaction averages.',
      'Best-case scenario models +10% income and -10% expenses; conservative models -10% income and +15% expenses.',
      'Projections are estimates and not guaranteed future account balances.',
    ],
  };

  return {
    monthlySeries,
    categoryTrends,
    spendingBehavior,
    healthScore,
    cashFlowForecast,
  };
};

// GET /api/financial-intelligence
export const getFinancialIntelligence = async (req, res) => {
  try {
    const todayKey = getColomboTodayKey();
    const todayParts = parseDateKey(todayKey);
    const sixMonthStartUtc = todayParts
      ? new Date(
          Date.UTC(todayParts.year, todayParts.month - 6, 1, 0, 0, 0) -
            24 * 60 * 60 * 1000
        )
      : null;
    const useAggregate =
      Boolean(sixMonthStartUtc) &&
      isModelMethodAvailable(Transaction, 'aggregate');

    const [
      aggregateTotalsRows,
      transactions,
      budgets,
      recurringRules,
      bills,
      debts,
    ] = await Promise.all([
      useAggregate
        ? Transaction.aggregate([
            {
              $match: {
                user: req.user._id,
                amount: { $gt: 0 },
              },
            },
            {
              $group: {
                _id: '$type',
                total: { $sum: '$amount' },
              },
            },
          ])
        : Promise.resolve(null),
      execLean(
        Transaction.find(
          useAggregate
            ? { user: req.user._id, date: { $gte: sixMonthStartUtc } }
            : { user: req.user._id }
        ),
        'amount type category date'
      ),
      execLean(
        Budget.find({ user: req.user._id }),
        'period scope category amount'
      ),
      execLean(
        RecurringTransaction.find({ user: req.user._id }),
        '_id status type amount frequency'
      ),
      execLean(
        BillSubscription.find({ user: req.user._id }),
        'status dueDate amount billingFrequency recurringRule'
      ),
      execLean(DebtAccount.find({ user: req.user._id }), 'status minimumPayment'),
    ]);

    let allTimeTotals = null;
    if (Array.isArray(aggregateTotalsRows)) {
      allTimeTotals = { income: 0, expenses: 0, savings: 0 };
      for (const row of aggregateTotalsRows) {
        if (row?._id === 'income') allTimeTotals.income = Number(row.total) || 0;
        else if (row?._id === 'expense')
          allTimeTotals.expenses = Number(row.total) || 0;
        else if (row?._id === 'saving')
          allTimeTotals.savings = Number(row.total) || 0;
      }
    }

    const data = computeFinancialIntelligence({
      transactions: Array.isArray(transactions) ? transactions : [],
      budgets: Array.isArray(budgets) ? budgets : [],
      recurringRules: Array.isArray(recurringRules) ? recurringRules : [],
      bills: Array.isArray(bills) ? bills : [],
      debts: Array.isArray(debts) ? debts : [],
      todayKey,
      allTimeTotals,
    });

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    console.error('FINANCIAL INTELLIGENCE ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to compute financial intelligence.',
    });
  }
};
