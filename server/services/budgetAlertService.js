import mongoose from 'mongoose';
import Budget from '../models/Budget.js';
import Transaction from '../models/Transaction.js';
import Notification from '../models/Notification.js';
import {
  getBudgetPeriodRange,
  isDateInBudgetRange,
} from '../utils/budgetDateUtils.js';
import { roundCurrency, roundPercentage } from '../utils/currencyUtils.js';
import {
  execLean,
  executeBulkWriteIgnoreDuplicates,
  isModelMethodAvailable,
} from '../utils/queryHelpers.js';
import { createPerUserSyncCoordinator } from '../utils/syncCoordinator.js';

const budgetAlertCoordinator = createPerUserSyncCoordinator();

const normalizeCategoryValue = (value) =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

const formatAmount = (amount) =>
  Number(amount || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });

const toPlain = (doc) => (typeof doc?.toObject === 'function' ? doc.toObject() : doc);

export const buildBudgetPeriodKey = (period, range) =>
  period === 'monthly'
    ? range.startKey.slice(0, 7)
    : `${range.startKey}_${range.endKey}`;

// Evaluate the highest reached milestone based on exact spending vs budget limit
export const evaluateBudgetThreshold = (budgetAmount, spentAmount) => {
  if (!Number.isFinite(budgetAmount) || budgetAmount <= 0) return null;
  if (!Number.isFinite(spentAmount) || spentAmount <= 0) return null;

  if (spentAmount > budgetAmount) {
    return 'exceeded';
  }

  const exactPercent = (spentAmount / budgetAmount) * 100;

  if (exactPercent >= 100) return '100';
  if (exactPercent >= 90) return '90';
  if (exactPercent >= 75) return '75';
  if (exactPercent >= 50) return '50';

  return null;
};

// Check whether a previously recorded threshold is still met by current spending
export const isBudgetThresholdStillMet = (
  thresholdKey,
  budgetAmount,
  spentAmount
) => {
  if (!Number.isFinite(budgetAmount) || budgetAmount <= 0) return false;
  if (!Number.isFinite(spentAmount) || spentAmount <= 0) return false;

  if (thresholdKey === 'exceeded') {
    return spentAmount > budgetAmount;
  }

  const exactPercent = (spentAmount / budgetAmount) * 100;

  if (thresholdKey === '100') return exactPercent >= 100;
  if (thresholdKey === '90') return exactPercent >= 90;
  if (thresholdKey === '75') return exactPercent >= 75;
  if (thresholdKey === '50') return exactPercent >= 50;

  return false;
};

export const buildSupportiveBudgetAlertCopy = ({
  thresholdKey,
  period,
  scope,
  category,
  periodLabel,
  budgetAmount,
  spentAmount,
  remainingAmount,
  percentageUsed,
}) => {
  const periodWord = period === 'weekly' ? 'weekly' : 'monthly';
  const periodUnit = period === 'weekly' ? 'week' : 'month';
  const budgetName =
    scope === 'overall'
      ? `overall ${periodWord} budget`
      : `${periodWord} ${category} budget`;

  const formattedLimit = `Rs. ${formatAmount(budgetAmount)}`;
  const formattedSpent = `Rs. ${formatAmount(spentAmount)}`;
  const formattedRemaining = `Rs. ${formatAmount(Math.max(0, remainingAmount))}`;
  const formattedOver = `Rs. ${formatAmount(Math.max(0, spentAmount - budgetAmount))}`;
  const formattedPct = `${percentageUsed.toFixed(1)}%`;
  const rangeText = periodLabel ? ` for ${periodLabel}` : '';

  switch (thresholdKey) {
    case '50':
      return {
        thresholdPercent: 50,
        isOverBudget: false,
        severity: 'info',
        title: `Halfway through your ${budgetName}`,
        message: `You have used ${formattedPct} (${formattedSpent} of ${formattedLimit})${rangeText}. You are right on pace—great job staying mindful of your spending!`,
      };
    case '75':
      return {
        thresholdPercent: 75,
        isOverBudget: false,
        severity: 'reminder',
        title: `75% of your ${budgetName} used`,
        message: `You have spent ${formattedSpent} of ${formattedLimit} (${formattedPct}) with ${formattedRemaining} remaining${rangeText}. A gentle check-in to help you finish the ${periodUnit} comfortably.`,
      };
    case '90':
      return {
        thresholdPercent: 90,
        isOverBudget: false,
        severity: 'attention',
        title: `Approaching your ${budgetName} target`,
        message: `You are at ${formattedPct} (${formattedSpent} of ${formattedLimit}) with ${formattedRemaining} left${rangeText}. Keeping an eye on upcoming plans can help you stay right on target.`,
      };
    case '100':
      return {
        thresholdPercent: 100,
        isOverBudget: false,
        severity: 'attention',
        title: `You reached 100% of your ${budgetName}`,
        message: `You have reached your ${formattedLimit} plan${rangeText}. Consider pausing extra expenses here or updating your budget if your plans changed.`,
      };
    case 'exceeded':
      return {
        thresholdPercent: 100,
        isOverBudget: true,
        severity: 'over',
        title: `Your ${budgetName} is above 100%`,
        message: `Spending is at ${formattedSpent} against your ${formattedLimit} plan (${formattedPct}, ${formattedOver} above target)${rangeText}. No worries—checking in now makes it easy to rebalance for the rest of the ${periodUnit}.`,
      };
    default:
      return null;
  }
};

const areModelsReadyForSync = () => {
  const isDbConnected = mongoose.connection.readyState === 1;
  const budgetAvailable = isDbConnected || Budget.find !== mongoose.Model.find;
  const txAvailable = isDbConnected || Transaction.find !== mongoose.Model.find;
  const notifAvailable =
    isDbConnected || Notification.find !== mongoose.Model.find;

  return budgetAvailable && txAvailable && notifAvailable;
};

// Synchronize persisted budget alerts with current actual transaction spending.
// Accepts optional prefetched { budgets, notifications } from syncAllNotificationsForUser
// to eliminate duplicate collection reads while preserving all Stage 3B-1 guards.
export const syncBudgetAlertsCore = async (
  userId,
  referenceDate = new Date(),
  prefetched = null
) => {
  if (!userId || !areModelsReadyForSync()) {
    return { createdCount: 0, updatedCount: 0, removedCount: 0 };
  }

  const rawBudgets =
    prefetched && Array.isArray(prefetched.budgets)
      ? prefetched.budgets
      : await execLean(
          Budget.find({ user: userId }),
          '_id period scope category amount'
        );
  const budgets = Array.isArray(rawBudgets) ? rawBudgets.map(toPlain) : [];

  const rawExistingNotifications =
    prefetched && Array.isArray(prefetched.notifications)
      ? prefetched.notifications
      : await execLean(
          Notification.find({
            user: userId,
            type: 'budget_alert',
          })
        );
  const existingNotifications = Array.isArray(rawExistingNotifications)
    ? rawExistingNotifications.map(toPlain)
    : [];

  if (budgets.length === 0) {
    if (existingNotifications.length > 0) {
      await Notification.deleteMany({
        user: userId,
        type: 'budget_alert',
      });
      return {
        createdCount: 0,
        updatedCount: 0,
        removedCount: existingNotifications.length,
      };
    }

    return { createdCount: 0, updatedCount: 0, removedCount: 0 };
  }

  const periodRanges = new Map();
  for (const budget of budgets) {
    if (!periodRanges.has(budget.period)) {
      periodRanges.set(budget.period, getBudgetPeriodRange(budget.period, referenceDate));
    }
  }

  const ranges = Array.from(periodRanges.values());
  const minStartDate = new Date(
    Math.min(...ranges.map((range) => range.startDate.getTime()))
  );
  const maxEndDate = new Date(
    Math.max(...ranges.map((range) => range.endDate.getTime()))
  );

  const rawExpenses = await execLean(
    Transaction.find({
      user: userId,
      type: 'expense',
      date: {
        $gte: minStartDate,
        $lte: maxEndDate,
      },
    }),
    'amount category date type'
  );

  const safeExpenses = Array.isArray(rawExpenses)
    ? rawExpenses.filter(
        (tx) =>
          tx &&
          tx.type === 'expense' &&
          Number.isFinite(Number(tx.amount)) &&
          Number(tx.amount) > 0
      )
    : [];

  const budgetById = new Map(budgets.map((budget) => [String(budget._id), budget]));
  const orphanedNotificationIds = [];
  const staleThresholdNotifications = [];

  // Map active period keys & metrics per budget
  const budgetStateMap = new Map();

  for (const budget of budgets) {
    const range = periodRanges.get(budget.period);
    const periodKey = buildBudgetPeriodKey(budget.period, range);
    const budgetAmount = roundCurrency(Number(budget.amount) || 0);
    const normalizedBudgetCategory = normalizeCategoryValue(budget.category);

    const spentRaw = safeExpenses.reduce((total, tx) => {
      if (!isDateInBudgetRange(tx.date, range)) return total;

      if (
        budget.scope === 'category' &&
        normalizeCategoryValue(tx.category) !== normalizedBudgetCategory
      ) {
        return total;
      }

      return total + Number(tx.amount);
    }, 0);

    const spentAmount = roundCurrency(spentRaw);
    const remainingAmount = roundCurrency(budgetAmount - spentAmount);
    const percentageUsed =
      budgetAmount > 0 ? roundPercentage((spentAmount / budgetAmount) * 100) : 0;

    budgetStateMap.set(String(budget._id), {
      budget,
      range,
      periodKey,
      budgetAmount,
      spentAmount,
      remainingAmount,
      percentageUsed,
    });
  }

  // Index valid existing notifications and mark orphaned or no-longer-met alerts for cleanup
  const existingByKey = new Map();

  for (const notif of existingNotifications) {
    const budgetId = String(notif.budget);
    const state = budgetStateMap.get(budgetId);

    if (!state || !budgetById.has(budgetId)) {
      orphanedNotificationIds.push(notif._id);
      continue;
    }

    // If the budget's period type changed (e.g. monthly -> weekly), clean up mismatched period alerts
    if (notif.budgetPeriod !== state.budget.period) {
      orphanedNotificationIds.push(notif._id);
      continue;
    }

    // If this notification belongs to the current active period, verify the threshold is still met.
    // Preserve dismissed alerts so a stale or fluctuating sync can never recreate a dismissed alert.
    if (
      notif.periodKey === state.periodKey &&
      !isBudgetThresholdStillMet(
        notif.thresholdKey,
        state.budgetAmount,
        state.spentAmount
      )
    ) {
      if (!notif.isDismissed) {
        staleThresholdNotifications.push(notif);
        continue;
      }
    }

    const dedupeKey = `${budgetId}|${notif.periodKey}|${notif.thresholdKey}`;
    existingByKey.set(dedupeKey, notif);
  }

  let removedCount = 0;
  let createdCount = 0;
  let updatedCount = 0;

  const docsToCreate = [];
  const updatesToApply = [];

  for (const [budgetId, state] of budgetStateMap.entries()) {
    const {
      budget,
      range,
      periodKey,
      budgetAmount,
      spentAmount,
      remainingAmount,
      percentageUsed,
    } = state;

    const highestThreshold = evaluateBudgetThreshold(budgetAmount, spentAmount);
    if (!highestThreshold) continue;

    const copy = buildSupportiveBudgetAlertCopy({
      thresholdKey: highestThreshold,
      period: budget.period,
      scope: budget.scope,
      category: budget.category,
      periodLabel: range.label,
      budgetAmount,
      spentAmount,
      remainingAmount,
      percentageUsed,
    });

    if (!copy) continue;

    const dedupeKey = `${budgetId}|${periodKey}|${highestThreshold}`;
    const existing = existingByKey.get(dedupeKey);

    if (!existing) {
      docsToCreate.push({
        user: userId,
        type: 'budget_alert',
        budget: budget._id,
        budgetPeriod: budget.period,
        budgetScope: budget.scope,
        budgetCategory: budget.scope === 'overall' ? '' : budget.category,
        periodKey,
        periodLabel: range.label,
        thresholdKey: highestThreshold,
        thresholdPercent: copy.thresholdPercent,
        isOverBudget: copy.isOverBudget,
        severity: copy.severity,
        title: copy.title,
        message: copy.message,
        budgetAmount,
        spentAmount,
        remainingAmount,
        percentageUsed,
        isRead: false,
        readAt: null,
        isDismissed: false,
        dismissedAt: null,
      });
    } else if (!existing.isDismissed) {
      const hasSnapshotChanged =
        existing.spentAmount !== spentAmount ||
        existing.budgetAmount !== budgetAmount ||
        existing.remainingAmount !== remainingAmount ||
        existing.percentageUsed !== percentageUsed ||
        existing.budgetScope !== budget.scope ||
        existing.budgetCategory !==
          (budget.scope === 'overall' ? '' : budget.category);

      if (hasSnapshotChanged) {
        updatesToApply.push({
          filter: {
            _id: existing._id,
            user: userId,
            isDismissed: false,
            spentAmount: existing.spentAmount,
          },
          set: {
            budgetPeriod: budget.period,
            budgetScope: budget.scope,
            budgetCategory: budget.scope === 'overall' ? '' : budget.category,
            periodLabel: range.label,
            title: copy.title,
            message: copy.message,
            budgetAmount,
            spentAmount,
            remainingAmount,
            percentageUsed,
            isOverBudget: copy.isOverBudget,
            severity: copy.severity,
          },
        });
      }
    }
  }

  const canBulkWrite = isModelMethodAvailable(Notification, 'bulkWrite');

  if (canBulkWrite) {
    const bulkOps = [];

    if (orphanedNotificationIds.length > 0) {
      bulkOps.push({
        deleteMany: {
          filter: {
            user: userId,
            _id: { $in: orphanedNotificationIds },
          },
        },
      });
    }

    for (const staleNotif of staleThresholdNotifications) {
      bulkOps.push({
        deleteOne: {
          filter: {
            user: userId,
            _id: staleNotif._id,
            isDismissed: false,
            spentAmount: staleNotif.spentAmount,
            budgetAmount: staleNotif.budgetAmount,
          },
        },
      });
    }

    for (const doc of docsToCreate) {
      bulkOps.push({ insertOne: { document: doc } });
    }

    for (const upd of updatesToApply) {
      bulkOps.push({
        updateOne: {
          filter: upd.filter,
          update: { $set: upd.set },
        },
      });
    }

    if (bulkOps.length > 0) {
      const bulkRes = await executeBulkWriteIgnoreDuplicates(Notification, bulkOps);
      removedCount = bulkRes.deletedCount;
      createdCount = bulkRes.insertedCount;
      updatedCount = bulkRes.modifiedCount;
    }
  } else {
    if (orphanedNotificationIds.length > 0) {
      const res = await Notification.deleteMany({
        user: userId,
        _id: { $in: orphanedNotificationIds },
      });
      removedCount += Number(res?.deletedCount ?? orphanedNotificationIds.length);
    }

    for (const staleNotif of staleThresholdNotifications) {
      const res = await Notification.deleteMany({
        user: userId,
        _id: staleNotif._id,
        isDismissed: false,
        spentAmount: staleNotif.spentAmount,
        budgetAmount: staleNotif.budgetAmount,
      });
      removedCount += Number(res?.deletedCount ?? 0);
    }

    for (const doc of docsToCreate) {
      try {
        await Notification.create(doc);
        createdCount += 1;
      } catch (error) {
        if (error?.code !== 11000) {
          throw error;
        }
      }
    }

    for (const upd of updatesToApply) {
      const updatedNotif = await Notification.findOneAndUpdate(
        upd.filter,
        { $set: upd.set },
        { returnDocument: 'after' }
      );
      if (updatedNotif) {
        updatedCount += 1;
      }
    }
  }

  return {
    createdCount,
    updatedCount,
    removedCount,
  };
};

export const syncBudgetAlertsForUser = (userId, referenceDate = new Date()) => {
  if (!userId || !areModelsReadyForSync()) {
    return Promise.resolve({ createdCount: 0, updatedCount: 0, removedCount: 0 });
  }
  return budgetAlertCoordinator.run(
    userId,
    [userId, referenceDate],
    syncBudgetAlertsCore
  );
};
