import Transaction from '../models/Transaction.js';
import SavingsGoal from '../models/SavingsGoal.js';
import SavingsPlan from '../models/SavingsPlan.js';
import BillSubscription from '../models/BillSubscription.js';
import { getColomboDateKey } from '../utils/budgetDateUtils.js';
import {
  addDaysToDateKey,
  estimateMonthlyAmount,
  getColomboTodayKey,
  parseDateKey,
} from '../utils/recurringDateUtils.js';
import { estimateMonthlyBillingCost } from './billController.js';
import { roundCurrency, roundPercentage } from '../utils/currencyUtils.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import { execLean } from '../utils/queryHelpers.js';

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

const getRecentMonthKeySet = (todayKey, monthCount = 3) => {
  const parts = parseDateKey(todayKey);
  if (!parts) return new Set();

  const keys = new Set();
  for (let i = 0; i < monthCount; i += 1) {
    const d = new Date(Date.UTC(parts.year, parts.month - 1 - i, 1, 12, 0, 0));
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    keys.add(`${y}-${m}`);
  }
  return keys;
};

const estimateCompletionDateKey = (todayKey, remainingAmount, monthlyRate) => {
  if (remainingAmount <= 0) return todayKey;
  if (!Number.isFinite(monthlyRate) || monthlyRate <= 0) return null;

  const monthsNeeded = remainingAmount / monthlyRate;
  if (monthsNeeded > 600) return null; // Cap at 50 years to avoid absurd dates
  const daysNeeded = Math.ceil(monthsNeeded * 30.4375);
  return addDaysToDateKey(todayKey, daysNeeded);
};

export const computeSavingsIntelligence = ({
  transactions = [],
  goals = [],
  plans = [],
  bills = [],
  todayKey = getColomboTodayKey(),
}) => {
  const recentMonthKeys = getRecentMonthKeySet(todayKey, 3);
  const activeMonthsSeen = new Set();

  let recentIncome = 0;
  let recentExpenses = 0;
  let recentSavings = 0;
  const expenseByCategory = new Map();

  for (const rawTx of transactions) {
    const tx = toPlain(rawTx);
    const amount = Number(tx?.amount) || 0;
    if (amount <= 0) continue;

    const dateKey = getColomboDateKey(tx.date);
    const monthKey = dateKey ? dateKey.slice(0, 7) : '';
    if (!monthKey || !recentMonthKeys.has(monthKey)) continue;

    activeMonthsSeen.add(monthKey);

    if (tx.type === 'income') {
      recentIncome += amount;
    } else if (tx.type === 'expense') {
      recentExpenses += amount;
      const rawCat = (tx.category || 'Other').trim() || 'Other';
      const catKey = rawCat.toLowerCase();
      const prev = expenseByCategory.get(catKey);
      expenseByCategory.set(catKey, {
        category: prev?.category || rawCat,
        total: (prev?.total || 0) + amount,
      });
    } else if (tx.type === 'saving') {
      recentSavings += amount;
    }
  }

  const monthsWithData = activeMonthsSeen.size;
  const divisor = Math.max(1, monthsWithData);

  const avgMonthlyIncome = roundCurrency(recentIncome / divisor);
  const avgMonthlyExpenses = roundCurrency(recentExpenses / divisor);
  const avgMonthlySavings = roundCurrency(recentSavings / divisor);
  const monthlySurplus = roundCurrency(
    Math.max(0, avgMonthlyIncome - avgMonthlyExpenses - avgMonthlySavings)
  );
  const savingsRate =
    avgMonthlyIncome > 0
      ? roundPercent((avgMonthlySavings / avgMonthlyIncome) * 100)
      : 0;

  // Active subscriptions monthly total
  const monthlySubscriptions = roundCurrency(
    bills
      .map(toPlain)
      .filter((b) => b.kind === 'subscription')
      .reduce(
        (sum, b) =>
          sum + estimateMonthlyBillingCost(b.amount, b.billingFrequency),
        0
      )
  );

  // Active savings plans monthly total per goal
  const activePlans = plans.map(toPlain).filter((p) => p.status === 'active');
  const plannedByGoal = new Map();
  let totalPlannedMonthly = 0;

  for (const plan of activePlans) {
    const monthly = estimateMonthlyAmount(
      plan.contributionAmount,
      plan.frequency
    );
    totalPlannedMonthly += monthly;
    const key = String(plan.goal);
    plannedByGoal.set(key, (plannedByGoal.get(key) || 0) + monthly);
  }
  totalPlannedMonthly = roundCurrency(totalPlannedMonthly);

  // Build grounded, transparent Smart Savings Recommendations
  const recommendations = [];

  if (monthsWithData === 0) {
    recommendations.push({
      id: 'starter-data',
      title: 'Record your income and expenses to unlock tailored recommendations',
      category: 'Getting Started',
      suggestedMonthlyAmount: 0,
      confidence: 'low',
      explanation:
        'PaisaPath calculates savings opportunities strictly from your recorded transactions over the last 3 months. Once you log income and expenses, realistic savings recommendations will appear here automatically.',
      rationale: 'No transactions recorded in the last 3 months.',
    });
  } else {
    if (monthlySurplus >= 500) {
      const suggested = roundCurrency(monthlySurplus * 0.4);
      recommendations.push({
        id: 'surplus-allocation',
        title: `Redirect ${formatRs(suggested)}/month from your available surplus`,
        category: 'Surplus Opportunity',
        suggestedMonthlyAmount: suggested,
        confidence: monthsWithData >= 2 ? 'high' : 'medium',
        explanation: `Over ${monthsWithData} active month(s), your average income (${formatRs(avgMonthlyIncome)}) exceeded expenses (${formatRs(avgMonthlyExpenses)}) and recorded savings (${formatRs(avgMonthlySavings)}) by ${formatRs(monthlySurplus)}/month. Directing 40% of that surplus into your goals keeps a comfortable buffer while accelerating progress.`,
        rationale: `Based on ${formatRs(monthlySurplus)}/month average unallocated surplus.`,
      });
    }

    const sortedCategories = Array.from(expenseByCategory.values())
      .map(({ category, total }) => ({
        category,
        monthlyAvg: roundCurrency(total / divisor),
      }))
      .sort((a, b) => b.monthlyAvg - a.monthlyAvg);

    if (sortedCategories.length > 0 && sortedCategories[0].monthlyAvg >= 1000) {
      const top = sortedCategories[0];
      const trimAmount = roundCurrency(top.monthlyAvg * 0.1);
      recommendations.push({
        id: 'top-category-trim',
        title: `Save ${formatRs(trimAmount)}/month with a gentle 10% trim in ${top.category}`,
        category: top.category,
        suggestedMonthlyAmount: trimAmount,
        confidence: monthsWithData >= 2 ? 'medium' : 'low',
        explanation: `${top.category} is your highest recent expense category at an average of ${formatRs(top.monthlyAvg)}/month. A modest 10% adjustment could free up ${formatRs(trimAmount)}/month (${formatRs(roundCurrency(trimAmount * 12))}/year) without drastic lifestyle changes.`,
        rationale: `Highest recent spending category across ${monthsWithData} month(s).`,
      });
    }

    if (monthlySubscriptions >= 1500) {
      const potentialTrim = roundCurrency(monthlySubscriptions * 0.2);
      recommendations.push({
        id: 'subscription-review',
        title: `Review ${formatRs(monthlySubscriptions)}/month in active subscriptions`,
        category: 'Subscriptions',
        suggestedMonthlyAmount: potentialTrim,
        confidence: 'medium',
        explanation: `Your tracked subscriptions total an estimated ${formatRs(monthlySubscriptions)}/month (${formatRs(roundCurrency(monthlySubscriptions * 12))}/year). Checking for unused or overlapping services could comfortably redirect around ${formatRs(potentialTrim)}/month into savings.`,
        rationale: 'Calculated from your active subscription items.',
      });
    }

    if (goals.length === 0 && avgMonthlyIncome > 0) {
      const starterTarget = roundCurrency(
        Math.max(1000, avgMonthlyIncome * 0.1)
      );
      recommendations.push({
        id: 'create-first-goal',
        title: `Start a dedicated savings goal at ${formatRs(starterTarget)}/month`,
        category: 'Goal Planning',
        suggestedMonthlyAmount: starterTarget,
        confidence: 'medium',
        explanation: `Setting aside roughly 10% of your average monthly income (${formatRs(avgMonthlyIncome)}) into a named goal—such as an Emergency Fund—makes progress visible and rewarding.`,
        rationale: 'No active savings goals created yet.',
      });
    }
  }

  // Per-goal Savings Forecasting + Milestones
  const plainGoals = goals.map(toPlain);
  const incompleteGoalsCount = Math.max(
    1,
    plainGoals.filter(
      (g) => Number(g.savedAmount || 0) < Number(g.targetAmount || 0)
    ).length
  );

  const forecasts = plainGoals.map((goal) => {
    const targetAmount = roundCurrency(Number(goal.targetAmount) || 0);
    const savedAmount = roundCurrency(Number(goal.savedAmount) || 0);
    const remainingAmount = roundCurrency(Math.max(0, targetAmount - savedAmount));
    const progressPercent =
      targetAmount > 0
        ? Math.min(100, roundPercent((savedAmount / targetAmount) * 100))
        : 0;

    const plannedMonthly = roundCurrency(
      plannedByGoal.get(String(goal._id)) || 0
    );
    const historicalShareMonthly = roundCurrency(
      avgMonthlySavings / incompleteGoalsCount
    );

    const usesPlanPace = plannedMonthly > 0;
    const baselineMonthlyRate = usesPlanPace
      ? plannedMonthly
      : historicalShareMonthly;
    const optimisticMonthlyRate = roundCurrency(baselineMonthlyRate * 1.2);
    const conservativeMonthlyRate = roundCurrency(baselineMonthlyRate * 0.75);

    const baselineDate = estimateCompletionDateKey(
      todayKey,
      remainingAmount,
      baselineMonthlyRate
    );
    const optimisticDate = estimateCompletionDateKey(
      todayKey,
      remainingAmount,
      optimisticMonthlyRate
    );
    const conservativeDate = estimateCompletionDateKey(
      todayKey,
      remainingAmount,
      conservativeMonthlyRate
    );

    let targetDateKey = null;
    let requiredMonthlyForTarget = null;
    let onTrackForTargetDate = null;

    if (goal.targetDate) {
      targetDateKey = getColomboDateKey(goal.targetDate);
      if (targetDateKey && remainingAmount > 0) {
        const todayParts = parseDateKey(todayKey);
        const targetParts = parseDateKey(targetDateKey);
        if (todayParts && targetParts) {
          const daysLeft = Math.round(
            (Date.UTC(targetParts.year, targetParts.month - 1, targetParts.day) -
              Date.UTC(todayParts.year, todayParts.month - 1, todayParts.day)) /
              (24 * 60 * 60 * 1000)
          );
          if (daysLeft > 0) {
            const monthsLeft = Math.max(1 / 30, daysLeft / 30.4375);
            requiredMonthlyForTarget = roundCurrency(
              remainingAmount / monthsLeft
            );
            onTrackForTargetDate =
              baselineMonthlyRate >= requiredMonthlyForTarget;
          } else {
            requiredMonthlyForTarget = remainingAmount;
            onTrackForTargetDate = false;
          }
        }
      } else if (remainingAmount === 0) {
        onTrackForTargetDate = true;
      }
    }

    const confidence =
      remainingAmount === 0
        ? 'high'
        : usesPlanPace && monthsWithData >= 2
          ? 'high'
          : usesPlanPace || monthsWithData >= 2
            ? 'medium'
            : 'low';

    const assumptions = [];
    if (remainingAmount === 0) {
      assumptions.push('Goal has already reached 100% of its target.');
    } else if (usesPlanPace) {
      assumptions.push(
        `Baseline assumes steady contributions of ${formatRs(plannedMonthly)}/month from your active savings plan(s).`
      );
    } else if (historicalShareMonthly > 0) {
      assumptions.push(
        `Baseline uses your ${monthsWithData}-month average recorded savings (${formatRs(avgMonthlySavings)}/month shared across ${incompleteGoalsCount} active goal(s)).`
      );
    } else {
      assumptions.push(
        'No active savings plan or recent saving transactions found yet—create a savings plan or record savings to estimate a completion date.'
      );
    }

    if (remainingAmount > 0 && baselineMonthlyRate > 0) {
      assumptions.push(
        'Optimistic (+20%) and conservative (-25%) scenarios illustrate how changes in monthly savings affect your timeline.'
      );
    }

    const milestones = [25, 50, 75, 100].map((level) => ({
      percent: level,
      reached: targetAmount > 0 && (savedAmount / targetAmount) * 100 >= level,
    }));

    return {
      goalId: goal._id,
      goalName: goal.name,
      category: goal.category || 'Other',
      targetAmount,
      savedAmount,
      remainingAmount,
      progressPercent,
      targetDate: targetDateKey,
      requiredMonthlyForTarget,
      onTrackForTargetDate,
      paceSource: usesPlanPace
        ? 'savings_plan'
        : historicalShareMonthly > 0
          ? 'historical_savings'
          : 'none',
      baselineMonthlyRate,
      estimatedCompletionDate: baselineDate,
      optimisticCompletionDate: optimisticDate,
      conservativeCompletionDate: conservativeDate,
      confidence,
      assumptions,
      uncertaintyNote:
        'Forecasts are estimates based on past patterns and planned schedules—actual completion dates depend on future income, expenses, and contributions.',
      milestones,
    };
  });

  return {
    summary: {
      monthsAnalyzed: monthsWithData,
      avgMonthlyIncome,
      avgMonthlyExpenses,
      avgMonthlySavings,
      monthlySurplus,
      savingsRate,
      totalPlannedMonthly,
      monthlySubscriptions,
      timeZone: 'Asia/Colombo',
    },
    recommendations,
    forecasts,
  };
};

export const getColomboWindowStartUtc = (todayKey, monthCount = 3) => {
  const parts = parseDateKey(todayKey);
  if (!parts) return null;
  // Earliest calendar month in the N-month window, minus 24h UTC safety margin
  // so UTC+05:30 midnight boundary transactions are never excluded at the DB layer.
  const firstDayUtcMs = Date.UTC(parts.year, parts.month - monthCount, 1, 0, 0, 0);
  return new Date(firstDayUtcMs - 24 * 60 * 60 * 1000);
};

// GET /api/savings-intelligence
export const getSavingsIntelligence = async (req, res) => {
  try {
    const todayKey = getColomboTodayKey();
    const threeMonthStartUtc = getColomboWindowStartUtc(todayKey, 3);
    const txFilter = threeMonthStartUtc
      ? { user: req.user._id, date: { $gte: threeMonthStartUtc } }
      : { user: req.user._id };

    const [transactions, goals, plans, bills] = await Promise.all([
      execLean(Transaction.find(txFilter), 'amount type category date'),
      execLean(
        SavingsGoal.find({ user: req.user._id }),
        '_id name targetAmount savedAmount targetDate category'
      ),
      execLean(
        SavingsPlan.find({ user: req.user._id }),
        '_id goal name contributionAmount frequency status'
      ),
      execLean(
        BillSubscription.find({ user: req.user._id }),
        '_id kind amount billingFrequency status'
      ),
    ]);

    const analysis = computeSavingsIntelligence({
      transactions: Array.isArray(transactions) ? transactions : [],
      goals: Array.isArray(goals) ? goals : [],
      plans: Array.isArray(plans) ? plans : [],
      bills: Array.isArray(bills) ? bills : [],
      todayKey,
    });

    return res.status(200).json({
      success: true,
      data: analysis,
    });
  } catch (error) {
    console.error('SAVINGS INTELLIGENCE ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to calculate savings intelligence.',
    });
  }
};
