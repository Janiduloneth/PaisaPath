import mongoose from 'mongoose';
import SavingsGoal from '../models/SavingsGoal.js';
import Notification from '../models/Notification.js';
import { roundCurrency, roundPercentage } from '../utils/currencyUtils.js';
import {
  execLean,
  executeBulkWriteIgnoreDuplicates,
  isModelMethodAvailable,
} from '../utils/queryHelpers.js';
import { createPerUserSyncCoordinator } from '../utils/syncCoordinator.js';

const goalMilestoneCoordinator = createPerUserSyncCoordinator();

const toPlain = (doc) => (typeof doc?.toObject === 'function' ? doc.toObject() : doc);

const formatAmount = (amount) =>
  Number(amount || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });

export const MILESTONE_LEVELS = Object.freeze([25, 50, 75, 100]);

export const evaluateGoalMilestone = (targetAmount, savedAmount) => {
  if (!Number.isFinite(targetAmount) || targetAmount <= 0) return null;
  if (!Number.isFinite(savedAmount) || savedAmount <= 0) return null;

  const exactPct = (savedAmount / targetAmount) * 100;
  if (exactPct >= 100) return '100';
  if (exactPct >= 75) return '75';
  if (exactPct >= 50) return '50';
  if (exactPct >= 25) return '25';
  return null;
};

export const isGoalMilestoneStillMet = (thresholdKey, targetAmount, savedAmount) => {
  if (!Number.isFinite(targetAmount) || targetAmount <= 0) return false;
  if (!Number.isFinite(savedAmount) || savedAmount <= 0) return false;

  const exactPct = (savedAmount / targetAmount) * 100;
  const threshold = Number(thresholdKey);
  return Number.isFinite(threshold) && exactPct >= threshold;
};

export const buildGoalMilestoneCopy = ({
  thresholdKey,
  goalName,
  targetAmount,
  savedAmount,
  remainingAmount,
  percentageUsed,
}) => {
  const formattedSaved = `Rs. ${formatAmount(savedAmount)}`;
  const formattedTarget = `Rs. ${formatAmount(targetAmount)}`;
  const formattedRemaining = `Rs. ${formatAmount(Math.max(0, remainingAmount))}`;
  const formattedPct = `${Math.min(100, percentageUsed).toFixed(1)}%`;

  switch (thresholdKey) {
    case '25':
      return {
        thresholdPercent: 25,
        severity: 'positive',
        title: `Great start on "${goalName}" (25%)`,
        message: `You have saved ${formattedSaved} of ${formattedTarget} (${formattedPct}). Every consistent step builds real momentum!`,
      };
    case '50':
      return {
        thresholdPercent: 50,
        severity: 'positive',
        title: `Halfway to "${goalName}" (50%)`,
        message: `You are halfway there with ${formattedSaved} saved and ${formattedRemaining} to go. Wonderful progress!`,
      };
    case '75':
      return {
        thresholdPercent: 75,
        severity: 'positive',
        title: `75% reached for "${goalName}"`,
        message: `You have built up ${formattedSaved} toward ${formattedTarget}. Only ${formattedRemaining} remains—you are getting close!`,
      };
    case '100':
      return {
        thresholdPercent: 100,
        severity: 'positive',
        title: `Goal achieved: "${goalName}" (100%)`,
        message: `Congratulations! You reached your ${formattedTarget} target for "${goalName}". Celebrate this milestone!`,
      };
    default:
      return null;
  }
};

const areModelsReadyForMilestoneSync = () => {
  const isDbConnected = mongoose.connection.readyState === 1;
  const goalAvailable = isDbConnected || SavingsGoal.find !== mongoose.Model.find;
  const notifAvailable = isDbConnected || Notification.find !== mongoose.Model.find;
  return goalAvailable && notifAvailable;
};

// Synchronize positive goal milestone notifications for a user without duplicates.
// Accepts optional prefetched { goals, notifications } from syncAllNotificationsForUser.
export const syncGoalMilestonesCore = async (userId, prefetched = null) => {
  if (!userId || !areModelsReadyForMilestoneSync()) {
    return { createdCount: 0, removedCount: 0 };
  }

  const rawGoals =
    prefetched && Array.isArray(prefetched.goals)
      ? prefetched.goals
      : await execLean(
          SavingsGoal.find({ user: userId }),
          '_id name targetAmount savedAmount category'
        );
  const goals = Array.isArray(rawGoals) ? rawGoals.map(toPlain) : [];

  const rawExisting =
    prefetched && Array.isArray(prefetched.notifications)
      ? prefetched.notifications
      : await execLean(
          Notification.find({
            user: userId,
            type: 'goal_milestone',
          })
        );
  const existing = Array.isArray(rawExisting) ? rawExisting.map(toPlain) : [];

  if (goals.length === 0) {
    if (existing.length > 0) {
      await Notification.deleteMany({ user: userId, type: 'goal_milestone' });
      return { createdCount: 0, removedCount: existing.length };
    }
    return { createdCount: 0, removedCount: 0 };
  }

  const goalMap = new Map(goals.map((g) => [String(g._id), g]));
  const orphanedIds = [];
  const staleThresholdNotifs = [];
  const existingByKey = new Map();

  for (const notif of existing) {
    const goalId = String(notif.goal);
    const goal = goalMap.get(goalId);
    if (!goal) {
      orphanedIds.push(notif._id);
      continue;
    }

    if (
      !isGoalMilestoneStillMet(
        notif.thresholdKey,
        Number(goal.targetAmount),
        Number(goal.savedAmount)
      )
    ) {
      // Preserve dismissed milestones so a stale or fluctuating sync never re-creates them
      if (!notif.isDismissed) {
        staleThresholdNotifs.push(notif);
        continue;
      }
    }

    existingByKey.set(`${goalId}|${notif.thresholdKey}`, notif);
  }

  let removedCount = 0;
  let createdCount = 0;
  const docsToCreate = [];

  for (const goal of goals) {
    const targetAmount = roundCurrency(Number(goal.targetAmount) || 0);
    const savedAmount = roundCurrency(Number(goal.savedAmount) || 0);
    const remainingAmount = roundCurrency(Math.max(0, targetAmount - savedAmount));
    const percentageUsed =
      targetAmount > 0 ? roundPercentage((savedAmount / targetAmount) * 100) : 0;

    const highest = evaluateGoalMilestone(targetAmount, savedAmount);
    if (!highest) continue;

    const key = `${String(goal._id)}|${highest}`;
    if (existingByKey.has(key)) continue;

    const copy = buildGoalMilestoneCopy({
      thresholdKey: highest,
      goalName: goal.name,
      targetAmount,
      savedAmount,
      remainingAmount,
      percentageUsed,
    });
    if (!copy) continue;

    docsToCreate.push({
      user: userId,
      type: 'goal_milestone',
      budget: null,
      goal: goal._id,
      budgetPeriod: null,
      budgetScope: null,
      budgetCategory: goal.category || 'Savings',
      periodKey: `goal:${String(goal._id)}`,
      periodLabel: goal.name,
      thresholdKey: highest,
      thresholdPercent: copy.thresholdPercent,
      isOverBudget: false,
      severity: copy.severity,
      title: copy.title,
      message: copy.message,
      budgetAmount: targetAmount,
      spentAmount: savedAmount,
      remainingAmount,
      percentageUsed: Math.min(100, percentageUsed),
      isRead: false,
      readAt: null,
      isDismissed: false,
      dismissedAt: null,
    });
  }

  if (isModelMethodAvailable(Notification, 'bulkWrite')) {
    const bulkOps = [];
    if (orphanedIds.length > 0) {
      bulkOps.push({
        deleteMany: { filter: { user: userId, _id: { $in: orphanedIds } } },
      });
    }
    for (const staleNotif of staleThresholdNotifs) {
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
    if (bulkOps.length > 0) {
      const bulkRes = await executeBulkWriteIgnoreDuplicates(Notification, bulkOps);
      removedCount = bulkRes.deletedCount;
      createdCount = bulkRes.insertedCount;
    }
  } else {
    if (orphanedIds.length > 0) {
      const res = await Notification.deleteMany({
        user: userId,
        _id: { $in: orphanedIds },
      });
      removedCount += Number(res?.deletedCount ?? orphanedIds.length);
    }

    for (const staleNotif of staleThresholdNotifs) {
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
  }

  return { createdCount, removedCount };
};

export const syncGoalMilestonesForUser = (userId) => {
  if (!userId || !areModelsReadyForMilestoneSync()) {
    return Promise.resolve({ createdCount: 0, removedCount: 0 });
  }
  return goalMilestoneCoordinator.run(
    userId,
    [userId],
    syncGoalMilestonesCore
  );
};
