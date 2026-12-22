import {
  getBudgetPeriodRange,
  getColomboDateKey,
  isDateInBudgetRange,
} from '../utils/budgetDateUtils.js';
import { getColomboTodayKey } from '../utils/recurringDateUtils.js';
import { computeFinancialIntelligence } from '../controllers/financialIntelligenceController.js';
import { computeNetWorthSummary } from '../controllers/netWorthController.js';
import { roundCurrency, roundPercentage } from '../utils/currencyUtils.js';

const roundPercent = roundPercentage;
const toPlain = (doc) => (typeof doc?.toObject === 'function' ? doc.toObject() : doc);

const formatRs = (amount) => {
  const rounded = roundCurrency(amount);
  const sign = rounded < 0 ? '-' : '';
  return `${sign}Rs. ${Math.abs(rounded).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
};

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Analyze spending patterns & unusual changes only when statistically supported
export const analyzeSpendingPatterns = (transactions = [], todayKey = getColomboTodayKey()) => {
  const expenses = transactions
    .map(toPlain)
    .filter((t) => t.type === 'expense' && Number(t.amount) > 0);

  if (expenses.length < 3) {
    return {
      hasSufficientData: false,
      sufficiencyNote:
        'At least 3 recorded expense transactions are needed before identifying spending patterns or unusual changes.',
      unusualTransactions: [],
      categorySpikes: [],
    };
  }

  // Group expenses case-insensitively by category to check for unusual individual outlays
  const byCategory = new Map();
  for (const tx of expenses) {
    const label = (tx.category || 'Other').trim() || 'Other';
    const key = label.toLowerCase();
    if (!byCategory.has(key)) byCategory.set(key, { label, list: [] });
    byCategory.get(key).list.push(tx);
  }

  const unusualTransactions = [];
  for (const { label: category, list } of byCategory.values()) {
    if (list.length < 3) continue; // Do not claim certainty from <3 data points
    const total = list.reduce((s, t) => s + Number(t.amount), 0);
    const mean = total / list.length;
    const sampleVariance =
      list.reduce((s, t) => s + Math.pow(Number(t.amount) - mean, 2), 0) /
      (list.length - 1);
    const sampleStdDev = Math.sqrt(sampleVariance);

    for (const tx of list) {
      const amount = Number(tx.amount);
      const otherMean = (total - amount) / (list.length - 1);
      const isOutlier =
        list.length === 3
          ? otherMean > 0 && amount >= otherMean * 2.0
          : amount >= mean * 1.75 &&
            (sampleStdDev === 0 || amount >= mean + 1.25 * sampleStdDev);

      if (isOutlier) {
        const baseline = list.length === 3 ? otherMean : mean;
        unusualTransactions.push({
          transactionId: tx._id,
          name: tx.name,
          category,
          amount: roundCurrency(amount),
          categoryAverage: roundCurrency(baseline),
          date: getColomboDateKey(tx.date),
          explanation: `${tx.name} (${formatRs(amount)}) is ${roundPercent(((amount - baseline) / baseline) * 100)}% above your typical ${category} expense (${formatRs(baseline)}) across ${list.length} recorded transactions.`,
        });
      }
    }
  }

  // Month-over-month category spikes using Asia/Colombo month keys (case-insensitive categories)
  const currentMonthKey = todayKey.slice(0, 7);
  const monthlyCategoryTotals = new Map();
  const monthlyCategoryLabels = new Map();

  for (const tx of expenses) {
    const dateKey = getColomboDateKey(tx.date);
    const monthKey = dateKey ? dateKey.slice(0, 7) : '';
    if (!monthKey) continue;
    const rawCat = (tx.category || 'Other').trim() || 'Other';
    const catKey = rawCat.toLowerCase();
    if (!monthlyCategoryLabels.has(catKey)) {
      monthlyCategoryLabels.set(catKey, rawCat);
    }
    if (!monthlyCategoryTotals.has(catKey)) {
      monthlyCategoryTotals.set(catKey, new Map());
    }
    const catMonths = monthlyCategoryTotals.get(catKey);
    catMonths.set(monthKey, (catMonths.get(monthKey) || 0) + Number(tx.amount));
  }

  const categorySpikes = [];
  for (const [catKey, monthMap] of monthlyCategoryTotals.entries()) {
    const category = monthlyCategoryLabels.get(catKey) || catKey;
    const currentTotal = monthMap.get(currentMonthKey) || 0;
    const priorTotals = Array.from(monthMap.entries())
      .filter(([m]) => m < currentMonthKey)
      .map(([, val]) => val);

    if (priorTotals.length === 0 || currentTotal <= 0) continue;

    const priorAvg = priorTotals.reduce((s, v) => s + v, 0) / priorTotals.length;
    if (priorAvg > 0 && currentTotal >= priorAvg * 1.35) {
      const pctIncrease = roundPercent(((currentTotal - priorAvg) / priorAvg) * 100);
      categorySpikes.push({
        category,
        currentMonthTotal: roundCurrency(currentTotal),
        priorMonthlyAverage: roundCurrency(priorAvg),
        percentChange: pctIncrease,
        monthsCompared: priorTotals.length,
        explanation: `${category} spending this month (${formatRs(currentTotal)}) is ${pctIncrease}% higher than your prior ${priorTotals.length}-month average (${formatRs(priorAvg)}).`,
      });
    }
  }

  return {
    hasSufficientData: true,
    sufficiencyNote: `Analyzed ${expenses.length} recorded expense transaction(s) in Asia/Colombo time. Pattern flags highlight statistical differences and are not guaranteed anomalies.`,
    unusualTransactions: unusualTransactions.slice(0, 5),
    categorySpikes: categorySpikes
      .sort((a, b) => b.percentChange - a.percentChange)
      .slice(0, 5),
  };
};

// Build personalized, dismissible recommendations strictly grounded in user data
export const buildPersonalizedRecommendations = ({
  transactions = [],
  budgets = [],
  goals = [],
  bills = [],
  debts = [],
  dismissedIds = [],
  todayKey = getColomboTodayKey(),
}) => {
  const dismissedSet = new Set(dismissedIds);
  const recommendations = [];

  const monthlyRange = getBudgetPeriodRange('monthly', todayKey);
  const weeklyRange = getBudgetPeriodRange('weekly', todayKey);
  const plainTx = transactions.map(toPlain);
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

  // 1. Over-budget check (precomputed dateKeys avoid O(B * T) formatter allocations)
  const plainBudgets = budgets.map(toPlain);
  for (const budget of plainBudgets) {
    const range = budget.period === 'weekly' ? weeklyRange : monthlyRange;
    const budgetCatKey = (budget.category || '').trim().toLowerCase();
    const spent = roundCurrency(
      expenseEntries.reduce((sum, entry) => {
        if (entry.dateKey < range.startKey || entry.dateKey > range.endKey) {
          return sum;
        }
        if (budget.scope === 'category' && entry.categoryKey !== budgetCatKey) {
          return sum;
        }
        return sum + entry.amount;
      }, 0)
    );

    const limit = roundCurrency(Number(budget.amount) || 0);
    if (limit > 0 && spent > limit) {
      const recId = `budget-over-${String(budget._id)}`;
      if (!dismissedSet.has(recId)) {
        const label =
          budget.scope === 'overall' ? 'overall' : budget.category;
        recommendations.push({
          id: recId,
          category: 'Budgets',
          title: `Rebalance your ${budget.period} ${label} budget`,
          message: `Recorded spending (${formatRs(spent)}) is ${formatRs(roundCurrency(spent - limit))} above your ${formatRs(limit)} target for ${range.label}.`,
          whyThisAppears: `Shown because your ${budget.period} ${label} budget is currently at ${roundPercent((spent / limit) * 100)}% usage.`,
        });
      }
    }
  }

  // 2. Overdue bills check
  const overdueBills = bills
    .map(toPlain)
    .filter((b) => b.status !== 'paid' && b.dueDate < todayKey);
  const overdueRecId = `overdue-bills-${overdueBills.length}`;
  if (overdueBills.length > 0 && !dismissedSet.has(overdueRecId)) {
    const totalOverdue = roundCurrency(
      overdueBills.reduce((s, b) => s + (Number(b.amount) || 0), 0)
    );
    recommendations.push({
      id: overdueRecId,
      category: 'Bills',
      title: `Review ${overdueBills.length} overdue bill${overdueBills.length === 1 ? '' : 's'} (${formatRs(totalOverdue)})`,
      message: `Checking off overdue bills keeps your monthly commitments accurate and avoids late fees.`,
      whyThisAppears: `Shown because ${overdueBills.length} unpaid bill(s) have a due date earlier than ${todayKey} (Asia/Colombo).`,
    });
  }

  // 3. High-APR debt priority (respect dismissedSet before picking top eligible debt)
  const activeDebts = debts
    .map(toPlain)
    .filter(
      (d) =>
        d.status === 'active' &&
        Number(d.principalBalance) > 0 &&
        Number(d.interestRate) >= 15 &&
        !dismissedSet.has(`high-apr-debt-${String(d._id)}`)
    )
    .sort((a, b) => Number(b.interestRate) - Number(a.interestRate));
  if (activeDebts.length > 0) {
    const topDebt = activeDebts[0];
    recommendations.push({
      id: `high-apr-debt-${String(topDebt._id)}`,
      category: 'Debt',
      title: `Prioritize extra payments on "${topDebt.name}" (${topDebt.interestRate}% APR)`,
      message: `Focusing extra repayment capacity on your highest-interest balance (${formatRs(topDebt.principalBalance)}) typically reduces total interest paid over time.`,
      whyThisAppears: `Shown because "${topDebt.name}" carries an APR of ${topDebt.interestRate}%, the highest among your active debts.`,
    });
  }

  // 4. Savings goal close to completion (>= 75%, respecting dismissedSet before selecting)
  const almostDoneGoal = goals
    .map(toPlain)
    .find((g) => {
      if (dismissedSet.has(`goal-near-complete-${String(g._id)}`)) return false;
      const target = Number(g.targetAmount) || 0;
      const saved = Number(g.savedAmount) || 0;
      return target > 0 && saved < target && (saved / target) * 100 >= 75;
    });
  if (almostDoneGoal) {
    const remaining = roundCurrency(
      Number(almostDoneGoal.targetAmount) - Number(almostDoneGoal.savedAmount)
    );
    recommendations.push({
      id: `goal-near-complete-${String(almostDoneGoal._id)}`,
      category: 'Savings Goals',
      title: `You are close to completing "${almostDoneGoal.name}"`,
      message: `Only ${formatRs(remaining)} remains to reach your ${formatRs(almostDoneGoal.targetAmount)} target!`,
      whyThisAppears: `Shown because "${almostDoneGoal.name}" has reached at least 75% progress.`,
    });
  }

  // 5. Fallback starter tip if no actionable alerts exist
  if (recommendations.length === 0) {
    recommendations.push({
      id: 'steady-check-in',
      category: 'Financial Wellness',
      title: 'Your recorded finances look steady',
      message:
        plainTx.length === 0
          ? 'Start by logging your income, expenses, budgets, or savings goals so PaisaPath AI can provide tailored, data-backed explanations.'
          : 'No overdue bills or over-limit budgets were detected in your current period. Keep tracking consistently to strengthen your forecasts.',
      whyThisAppears:
        'Shown when no urgent budget, bill, or high-APR debt recommendations apply to your current records.',
    });
  }

  return recommendations.filter((rec) => !dismissedSet.has(rec.id));
};

const SAFETY_REFUSAL_PATTERN =
  /\b(transfer money|send money|pay my bill automatically|execute trade|buy stock|withdraw|move funds)\b/i;

export const isSafetyRefusalQuestion = (question) =>
  SAFETY_REFUSAL_PATTERN.test(String(question || '').trim().toLowerCase());

export const SAFETY_REFUSAL_RESULT = Object.freeze({
  intent: 'safety_refusal',
  answer:
    'For your security, PaisaPath AI cannot transfer money, execute payments, or modify accounts automatically. You can review and confirm transactions directly inside Transactions, Bills & Subs, or Savings Goals.',
  supportingMetrics: Object.freeze({}),
  uncertaintyNote: 'No account action was performed.',
});

// Strictly grounded natural-language financial query handler (authenticated user's data ONLY)
export const answerFinancialQuery = ({
  question,
  transactions = [],
  budgets = [],
  goals = [],
  bills = [],
  debts = [],
  netWorthItems = [],
  recurringRules = [],
  todayKey = getColomboTodayKey(),
}) => {
  const q = String(question || '').trim();
  const lower = q.toLowerCase();

  // Safety guard: refuse automatic money movement / unauthorized transaction execution
  if (isSafetyRefusalQuestion(lower)) {
    return {
      ...SAFETY_REFUSAL_RESULT,
      supportingMetrics: {},
    };
  }

  const plainTx = transactions.map(toPlain);
  const monthlyRange = getBudgetPeriodRange('monthly', todayKey);
  const weeklyRange = getBudgetPeriodRange('weekly', todayKey);
  const useWeekly = /\b(this week|weekly|past week)\b/i.test(lower);
  const activeRange = useWeekly ? weeklyRange : monthlyRange;
  const periodDescriptor = useWeekly
    ? `this week (${weeklyRange.label})`
    : `this month (${monthlyRange.label})`;

  const periodTx = plainTx.filter((t) => isDateInBudgetRange(t.date, activeRange));
  const periodExpenses = periodTx.filter((t) => t.type === 'expense');
  const periodIncome = periodTx.filter((t) => t.type === 'income');
  const periodSavings = periodTx.filter((t) => t.type === 'saving');

  const totalPeriodExpenses = roundCurrency(
    periodExpenses.reduce((s, t) => s + (Number(t.amount) || 0), 0)
  );
  const totalPeriodIncome = roundCurrency(
    periodIncome.reduce((s, t) => s + (Number(t.amount) || 0), 0)
  );
  const totalPeriodSavings = roundCurrency(
    periodSavings.reduce((s, t) => s + (Number(t.amount) || 0), 0)
  );

  // Case-insensitive category breakdown for active period
  const categoryTotals = new Map();
  for (const tx of periodExpenses) {
    const label = (tx.category || 'Other').trim() || 'Other';
    const key = label.toLowerCase();
    const prev = categoryTotals.get(key);
    categoryTotals.set(key, {
      label: prev?.label || label,
      total: roundCurrency((prev?.total || 0) + Number(tx.amount)),
    });
  }
  const sortedCategories = Array.from(categoryTotals.values())
    .map((entry) => [entry.label, entry.total])
    .sort((a, b) => b[1] - a[1]);

  // Word-boundary match so short categories like "Art" don't falsely match "party"
  const matchedCategory = sortedCategories.find(([cat]) =>
    new RegExp(`\\b${escapeRegex(cat)}\\b`, 'i').test(lower)
  );

  // 1. Highest / top spending category
  if (
    /\b(highest|top|biggest|most|largest)\b/.test(lower) &&
    /\b(category|spend|spending|expense)\b/.test(lower)
  ) {
    if (sortedCategories.length === 0) {
      return {
        intent: 'highest_expense_category',
        answer: `You have no recorded expenses for ${periodDescriptor} yet, so there is no highest spending category to report.`,
        supportingMetrics: { period: activeRange.label, totalExpenses: 0 },
        uncertaintyNote: 'Grounded strictly in your recorded expense transactions.',
      };
    }

    const [topCat, topAmt] = sortedCategories[0];
    const share =
      totalPeriodExpenses > 0
        ? roundPercent((topAmt / totalPeriodExpenses) * 100)
        : 0;
    return {
      intent: 'highest_expense_category',
      answer: `Your highest expense category for ${periodDescriptor} is ${topCat} at ${formatRs(topAmt)} (${share}% of your ${formatRs(totalPeriodExpenses)} total expenses).`,
      supportingMetrics: {
        period: activeRange.label,
        highestCategory: topCat,
        highestCategoryAmount: topAmt,
        totalExpenses: totalPeriodExpenses,
      },
      uncertaintyNote: 'Calculated directly from your recorded transactions in Asia/Colombo time.',
    };
  }

  // 2. Specific category spending query
  if (matchedCategory && /\b(spend|spent|expense|cost|how much)\b/.test(lower)) {
    const [catName, catAmt] = matchedCategory;
    return {
      intent: 'category_spending',
      answer: `You have spent ${formatRs(catAmt)} on ${catName} for ${periodDescriptor}.`,
      supportingMetrics: {
        period: activeRange.label,
        category: catName,
        amount: catAmt,
      },
      uncertaintyNote: 'Calculated strictly from your recorded expense transactions.',
    };
  }

  // 3. Savings goals progress
  if (/\b(saving|savings|goal|goals)\b/.test(lower)) {
    const plainGoals = goals.map(toPlain);
    if (plainGoals.length === 0) {
      return {
        intent: 'savings_progress',
        answer: `You do not have any savings goals created yet. Recorded saving transactions for ${periodDescriptor} total ${formatRs(totalPeriodSavings)}.`,
        supportingMetrics: { goalsCount: 0, periodSavings: totalPeriodSavings },
        uncertaintyNote: 'Create a savings goal in Savings Goals to track target milestones.',
      };
    }

    const totalSaved = roundCurrency(
      plainGoals.reduce((s, g) => s + (Number(g.savedAmount) || 0), 0)
    );
    const totalTarget = roundCurrency(
      plainGoals.reduce((s, g) => s + (Number(g.targetAmount) || 0), 0)
    );
    const overallPct =
      totalTarget > 0 ? roundPercent((totalSaved / totalTarget) * 100) : 0;
    const details = plainGoals
      .slice(0, 3)
      .map((g) => {
        const pct =
          Number(g.targetAmount) > 0
            ? roundPercent((Number(g.savedAmount || 0) / Number(g.targetAmount)) * 100)
            : 0;
        return `${g.name}: ${formatRs(g.savedAmount)} / ${formatRs(g.targetAmount)} (${pct}%)`;
      })
      .join('; ');

    return {
      intent: 'savings_progress',
      answer: `Across ${plainGoals.length} savings goal(s), you have saved ${formatRs(totalSaved)} of ${formatRs(totalTarget)} (${overallPct}% overall). Highlights: ${details}.`,
      supportingMetrics: {
        goalsCount: plainGoals.length,
        totalSaved,
        totalTarget,
        overallPercentage: overallPct,
      },
      uncertaintyNote: 'Reflects your current saved amounts in MongoDB.',
    };
  }

  // 4. Budgets status
  if (/\b(budget|budgets|limit|over budget)\b/.test(lower)) {
    const plainBudgets = budgets.map(toPlain);
    if (plainBudgets.length === 0) {
      return {
        intent: 'budget_status',
        answer:
          'You have no active budgets set yet. You can create monthly or weekly budgets under the Budgets page.',
        supportingMetrics: { budgetsCount: 0 },
        uncertaintyNote: 'Based on your saved budgets.',
      };
    }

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

    const lines = plainBudgets.map((b) => {
      const r = b.period === 'weekly' ? weeklyRange : monthlyRange;
      const budgetCatKey = (b.category || '').trim().toLowerCase();
      const spent = roundCurrency(
        expenseEntries.reduce((s, entry) => {
          if (entry.dateKey < r.startKey || entry.dateKey > r.endKey) return s;
          if (b.scope === 'category' && entry.categoryKey !== budgetCatKey) {
            return s;
          }
          return s + entry.amount;
        }, 0)
      );
      const pct = Number(b.amount) > 0 ? roundPercent((spent / Number(b.amount)) * 100) : 0;
      const name = b.scope === 'overall' ? `Overall (${b.period})` : `${b.category} (${b.period})`;
      return `${name}: ${formatRs(spent)} / ${formatRs(b.amount)} (${pct}%)`;
    });

    return {
      intent: 'budget_status',
      answer: `Here is your current budget status: ${lines.join('; ')}.`,
      supportingMetrics: { budgetsCount: plainBudgets.length },
      uncertaintyNote: 'Calculated from actual recorded expenses in Asia/Colombo periods.',
    };
  }

  // 5. Bills & subscriptions
  if (/\b(bill|bills|subscription|subscriptions|due|overdue)\b/.test(lower)) {
    const plainBills = bills.map(toPlain);
    const unpaid = plainBills.filter((b) => b.status !== 'paid');
    const overdue = unpaid.filter((b) => b.dueDate < todayKey);
    const totalUnpaid = roundCurrency(
      unpaid.reduce((s, b) => s + (Number(b.amount) || 0), 0)
    );

    return {
      intent: 'bills_summary',
      answer:
        plainBills.length === 0
          ? 'You have no bills or subscriptions tracked yet.'
          : `You have ${plainBills.length} tracked bill/subscription item(s): ${unpaid.length} unpaid (${formatRs(totalUnpaid)} total), including ${overdue.length} overdue.`,
      supportingMetrics: {
        totalItems: plainBills.length,
        unpaidCount: unpaid.length,
        overdueCount: overdue.length,
        totalUnpaid,
      },
      uncertaintyNote: `Evaluated against ${todayKey} in Asia/Colombo time.`,
    };
  }

  // 6. Net worth & debt
  if (/\b(net worth|asset|assets|liabilit|debt|loan|loans|credit card)\b/.test(lower)) {
    const nw = computeNetWorthSummary(netWorthItems, debts);
    const activeDebts = debts.map(toPlain).filter((d) => d.status === 'active');

    return {
      intent: 'net_worth_and_debt',
      answer: `Your recorded net worth is ${formatRs(nw.netWorth)} (${formatRs(nw.totalAssets)} in assets minus ${formatRs(nw.totalLiabilities)} in liabilities, including ${activeDebts.length} active debt account(s) totaling ${formatRs(nw.debtAccountsLiabilities)}).`,
      supportingMetrics: {
        netWorth: nw.netWorth,
        totalAssets: nw.totalAssets,
        totalLiabilities: nw.totalLiabilities,
        activeDebtsCount: activeDebts.length,
      },
      uncertaintyNote: nw.hasEstimatedValues
        ? 'Includes manual asset/liability estimates in addition to verified balances.'
        : 'Based on your recorded net worth and debt entries.',
    };
  }

  // 7. Health score / forecast
  if (/\b(health score|score|forecast|cash flow|projection)\b/.test(lower)) {
    const fi = computeFinancialIntelligence({
      transactions: plainTx,
      budgets,
      recurringRules,
      bills,
      debts,
      todayKey,
    });
    const hs = fi.healthScore;
    const cf = fi.cashFlowForecast;
    const sixMonthBal = cf.projections[5]?.baselineBalance ?? cf.currentBalance;

    return {
      intent: 'health_and_forecast',
      answer:
        hs.score !== null
          ? `Your educational Financial Health Score is ${hs.score}/100 (${hs.band}). Based on current patterns, your 6-month baseline projected balance is ${formatRs(sixMonthBal)} (conservative: ${formatRs(cf.projections[5]?.conservativeBalance ?? cf.currentBalance)}, best-case: ${formatRs(cf.projections[5]?.bestCaseBalance ?? cf.currentBalance)}).`
          : 'There is not enough recorded transaction history yet to compute a Financial Health Score or cash flow projection.',
      supportingMetrics: {
        healthScore: hs.score,
        band: hs.band,
        baselineSixMonthBalance: sixMonthBal,
      },
      uncertaintyNote:
        'Scores are transparent educational summaries and cash flow projections are estimates, not guaranteed outcomes.',
    };
  }

  // 8. Monthly / weekly spending, income, or general financial overview
  if (/\b(spend|spent|spending|expense|expenses|income|balance|summary|overview)\b/.test(lower)) {
    const allIncome = roundCurrency(
      plainTx
        .filter((t) => t.type === 'income')
        .reduce((s, t) => s + (Number(t.amount) || 0), 0)
    );
    const allExpenses = roundCurrency(
      plainTx
        .filter((t) => t.type === 'expense')
        .reduce((s, t) => s + (Number(t.amount) || 0), 0)
    );
    const allSavings = roundCurrency(
      plainTx
        .filter((t) => t.type === 'saving')
        .reduce((s, t) => s + (Number(t.amount) || 0), 0)
    );
    const periodNetBalance = roundCurrency(
      totalPeriodIncome - totalPeriodExpenses - totalPeriodSavings
    );
    const availableBalance = roundCurrency(allIncome - allExpenses - allSavings);
    const priorPeriodsNet = roundCurrency(availableBalance - periodNetBalance);
    const reconciliationNote =
      priorPeriodsNet !== 0
        ? ` (${formatRs(priorPeriodsNet)} from prior periods plus ${formatRs(periodNetBalance)} in ${periodDescriptor})`
        : '';

    return {
      intent: 'spending_and_balance_summary',
      answer: `For ${periodDescriptor}, your recorded income is ${formatRs(totalPeriodIncome)}, expenses are ${formatRs(totalPeriodExpenses)}, and savings are ${formatRs(totalPeriodSavings)}, giving a period net balance of ${formatRs(periodNetBalance)}. Your all-time available balance across all recorded transactions is ${formatRs(availableBalance)}${reconciliationNote}.`,
      supportingMetrics: {
        period: activeRange.label,
        periodIncome: totalPeriodIncome,
        periodExpenses: totalPeriodExpenses,
        periodSavings: totalPeriodSavings,
        periodNetBalance,
        availableBalance,
        priorPeriodsNet,
      },
      uncertaintyNote: 'Calculated strictly from your authenticated PaisaPath records.',
    };
  }

  // Helpful fallback listing supported grounded queries
  return {
    intent: 'general_guidance',
    answer: `I can answer questions grounded directly in your PaisaPath records—try asking about your monthly spending, highest expense category, savings goal progress, budget status, upcoming bills, net worth, debt accounts, or financial health score. For ${periodDescriptor}, you have recorded ${formatRs(totalPeriodIncome)} in income and ${formatRs(totalPeriodExpenses)} in expenses.`,
    supportingMetrics: {
      period: activeRange.label,
      periodIncome: totalPeriodIncome,
      periodExpenses: totalPeriodExpenses,
    },
    uncertaintyNote: 'PaisaPath AI uses only your authenticated account data and never invents figures.',
  };
};
