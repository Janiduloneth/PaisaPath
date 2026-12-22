import mongoose from 'mongoose';
import BillSubscription from '../models/BillSubscription.js';
import SavingsGoal from '../models/SavingsGoal.js';
import Notification from '../models/Notification.js';
import UserPreference from '../models/UserPreference.js';
import { getColomboDateKey } from '../utils/budgetDateUtils.js';
import { getColomboTodayKey } from '../utils/recurringDateUtils.js';
import { computeDaysBetweenKeys } from '../controllers/billController.js';
import { roundCurrency, roundPercentage } from '../utils/currencyUtils.js';
import {
  execLean,
  executeBulkWriteIgnoreDuplicates,
  isModelMethodAvailable,
} from '../utils/queryHelpers.js';
import { createPerUserSyncCoordinator } from '../utils/syncCoordinator.js';

const reminderCoordinator = createPerUserSyncCoordinator();

const toPlain = (doc) => (typeof doc?.toObject === 'function' ? doc.toObject() : doc);

const formatAmount = (amount) =>
  Number(amount || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });

const areModelsReadyForReminderSync = () => {
  const isDbConnected = mongoose.connection.readyState === 1;
  const billAvailable = isDbConnected || BillSubscription.find !== mongoose.Model.find;
  const notifAvailable = isDbConnected || Notification.find !== mongoose.Model.find;
  return billAvailable && notifAvailable;
};

// Synchronize deduplicated financial reminders for upcoming/overdue bills, subscriptions, and goal target dates.
// Accepts optional prefetched { prefs, hasPrefs, bills, goals, goalsAvailable, notifications }
// from syncAllNotificationsForUser to avoid duplicate collection reads.
export const syncFinancialRemindersCore = async (
  userId,
  referenceDate = new Date(),
  prefetched = null
) => {
  if (!userId || !areModelsReadyForReminderSync()) {
    return { createdCount: 0, removedCount: 0 };
  }

  const todayKey = getColomboTodayKey(referenceDate);
  let defaultReminderDays = 3;

  const isDbConnected = mongoose.connection.readyState === 1;
  let prefs = null;
  if (prefetched && prefetched.hasPrefs) {
    prefs = prefetched.prefs;
  } else if (isDbConnected || UserPreference.findOne !== mongoose.Model.findOne) {
    prefs = await execLean(
      UserPreference.findOne({ user: userId }),
      'notificationPreferences'
    );
  }

  if (prefs?.notificationPreferences?.billReminders === false) {
    return { createdCount: 0, removedCount: 0 };
  }
  if (Number.isInteger(prefs?.notificationPreferences?.defaultReminderDaysBefore)) {
    defaultReminderDays = prefs.notificationPreferences.defaultReminderDaysBefore;
  }

  const goalsAvailable =
    prefetched && typeof prefetched.goalsAvailable === 'boolean'
      ? prefetched.goalsAvailable
      : isDbConnected || SavingsGoal.find !== mongoose.Model.find;

  const [rawBills, rawGoals, rawExisting] = await Promise.all([
    prefetched && Array.isArray(prefetched.bills)
      ? Promise.resolve(prefetched.bills)
      : execLean(
          BillSubscription.find({ user: userId }),
          '_id name kind amount category dueDate reminderDaysBefore status'
        ),
    prefetched && Array.isArray(prefetched.goals)
      ? Promise.resolve(prefetched.goals)
      : goalsAvailable
        ? execLean(
            SavingsGoal.find({ user: userId }),
            '_id name targetAmount savedAmount targetDate category'
          )
        : Promise.resolve([]),
    prefetched && Array.isArray(prefetched.notifications)
      ? Promise.resolve(prefetched.notifications)
      : execLean(
          Notification.find({
            user: userId,
            type: { $in: ['bill_reminder', 'goal_reminder'] },
          })
        ),
  ]);

  const bills = Array.isArray(rawBills) ? rawBills.map(toPlain) : [];
  const goals = Array.isArray(rawGoals) ? rawGoals.map(toPlain) : [];
  const existingReminders = (Array.isArray(rawExisting) ? rawExisting.map(toPlain) : []).filter(
    (n) => n.type === 'bill_reminder' || n.type === 'goal_reminder'
  );

  const activeExpectedKeys = new Set();
  const desiredReminders = [];

  // 1. Bills & Subscriptions reminders
  for (const bill of bills) {
    if (bill.status === 'paid') continue;

    const daysUntil = computeDaysBetweenKeys(todayKey, bill.dueDate);
    const windowDays =
      Number.isInteger(bill.reminderDaysBefore)
        ? bill.reminderDaysBefore
        : defaultReminderDays;

    if (daysUntil > windowDays) continue;

    const isOverdue = daysUntil < 0;
    const reminderKey = `bill:${String(bill._id)}:${bill.dueDate}:${isOverdue ? 'overdue' : 'upcoming'}`;
    activeExpectedKeys.add(reminderKey);

    desiredReminders.push({
      user: userId,
      type: 'bill_reminder',
      budget: null,
      goal: null,
      bill: bill._id,
      reminderKey,
      budgetPeriod: null,
      budgetScope: null,
      budgetCategory: bill.category || 'Bills',
      periodKey: `bill:${bill.dueDate}`,
      periodLabel: bill.dueDate,
      thresholdKey: isOverdue ? 'exceeded' : '90',
      thresholdPercent: isOverdue ? 100 : 90,
      isOverBudget: isOverdue,
      severity: isOverdue ? 'over' : 'reminder',
      title: isOverdue
        ? `Overdue ${bill.kind}: ${bill.name}`
        : daysUntil === 0
          ? `Due today: ${bill.name}`
          : `Upcoming ${bill.kind}: ${bill.name}`,
      message: isOverdue
        ? `${bill.name} (Rs. ${formatAmount(bill.amount)}) was due on ${bill.dueDate}. Recording it when paid keeps your tracking accurate.`
        : daysUntil === 0
          ? `${bill.name} (Rs. ${formatAmount(bill.amount)}) is due today (${bill.dueDate}).`
          : `${bill.name} (Rs. ${formatAmount(bill.amount)}) is due in ${daysUntil} day${daysUntil === 1 ? '' : 's'} (${bill.dueDate}).`,
      budgetAmount: Number(bill.amount) || 0,
      spentAmount: 0,
      remainingAmount: Number(bill.amount) || 0,
      percentageUsed: isOverdue ? 100 : 0,
      isRead: false,
      readAt: null,
      isDismissed: false,
      dismissedAt: null,
    });
  }

  // 2. Savings Goal target-date reminders
  for (const goal of goals) {
    const target = Number(goal.targetAmount) || 0;
    const saved = Number(goal.savedAmount) || 0;
    if (!goal.targetDate || saved >= target) continue;

    const targetKey = getColomboDateKey(goal.targetDate);
    if (!targetKey) continue;

    const daysUntil = computeDaysBetweenKeys(todayKey, targetKey);
    if (daysUntil < 0 || daysUntil > Math.max(7, defaultReminderDays)) continue;

    const remaining = Math.max(0, roundCurrency(target - saved));
    const pct = target > 0 ? roundPercentage((saved / target) * 100) : 0;
    const reminderKey = `goal_due:${String(goal._id)}:${targetKey}`;
    activeExpectedKeys.add(reminderKey);

    desiredReminders.push({
      user: userId,
      type: 'goal_reminder',
      budget: null,
      goal: goal._id,
      bill: null,
      reminderKey,
      budgetPeriod: null,
      budgetScope: null,
      budgetCategory: goal.category || 'Savings',
      periodKey: `goal_due:${targetKey}`,
      periodLabel: targetKey,
      thresholdKey: '75',
      thresholdPercent: 75,
      isOverBudget: false,
      severity: 'info',
      title: `Goal target date approaching: ${goal.name}`,
      message:
        daysUntil === 0
          ? `Your target date for "${goal.name}" is today! You are at ${pct}% with Rs. ${formatAmount(remaining)} left.`
          : `Your target date for "${goal.name}" is in ${daysUntil} day${daysUntil === 1 ? '' : 's'} (${targetKey}). You have saved ${pct}% so far—keep going!`,
      budgetAmount: target,
      spentAmount: saved,
      remainingAmount: remaining,
      percentageUsed: pct,
      isRead: false,
      readAt: null,
      isDismissed: false,
      dismissedAt: null,
    });
  }

  // Clean up reminders whose parent bill/goal was deleted, or active (non-dismissed)
  // reminders that are no longer due/overdue. Dismissed reminders for existing bills/goals
  // are preserved so reverting/re-syncing never recreates a notification the user dismissed.
  const billIds = new Set(bills.map((b) => String(b._id)));
  const goalIds = new Set(goals.map((g) => String(g._id)));
  const orphanedIds = [];
  const staleActiveIds = [];

  for (const notif of existingReminders) {
    if (activeExpectedKeys.has(notif.reminderKey)) continue;

    // Never treat an unavailable SavingsGoal query as an empty collection
    if (notif.type === 'goal_reminder' && !goalsAvailable) {
      continue;
    }

    const parentMissing =
      (notif.type === 'bill_reminder' && (!notif.bill || !billIds.has(String(notif.bill)))) ||
      (notif.type === 'goal_reminder' && (!notif.goal || !goalIds.has(String(notif.goal))));

    if (parentMissing) {
      orphanedIds.push(notif._id);
    } else if (!notif.isDismissed) {
      staleActiveIds.push(notif._id);
    }
  }

  const existingByKey = new Map(
    existingReminders.map((n) => [n.reminderKey, n])
  );
  const remindersToCreate = [];
  const updatesToApply = [];

  for (const reminder of desiredReminders) {
    const existing = existingByKey.get(reminder.reminderKey);
    if (!existing) {
      remindersToCreate.push(reminder);
    } else if (!existing.isDismissed) {
      const hasChanged =
        existing.title !== reminder.title ||
        existing.message !== reminder.message ||
        existing.budgetAmount !== reminder.budgetAmount ||
        existing.spentAmount !== reminder.spentAmount ||
        existing.remainingAmount !== reminder.remainingAmount ||
        existing.percentageUsed !== reminder.percentageUsed ||
        existing.severity !== reminder.severity ||
        existing.isOverBudget !== reminder.isOverBudget ||
        existing.budgetCategory !== reminder.budgetCategory;

      if (hasChanged) {
        updatesToApply.push({
          filter: {
            _id: existing._id,
            user: userId,
            isDismissed: false,
          },
          set: {
            title: reminder.title,
            message: reminder.message,
            budgetAmount: reminder.budgetAmount,
            spentAmount: reminder.spentAmount,
            remainingAmount: reminder.remainingAmount,
            percentageUsed: reminder.percentageUsed,
            severity: reminder.severity,
            isOverBudget: reminder.isOverBudget,
            budgetCategory: reminder.budgetCategory,
          },
        });
      }
    }
  }

  let removedCount = 0;
  let createdCount = 0;
  let updatedCount = 0;

  if (isModelMethodAvailable(Notification, 'bulkWrite')) {
    const bulkOps = [];
    if (orphanedIds.length > 0) {
      bulkOps.push({
        deleteMany: { filter: { user: userId, _id: { $in: orphanedIds } } },
      });
    }
    if (staleActiveIds.length > 0) {
      bulkOps.push({
        deleteMany: {
          filter: {
            user: userId,
            _id: { $in: staleActiveIds },
            isDismissed: false,
          },
        },
      });
    }
    for (const reminder of remindersToCreate) {
      bulkOps.push({ insertOne: { document: reminder } });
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
    if (orphanedIds.length > 0) {
      const res = await Notification.deleteMany({
        user: userId,
        _id: { $in: orphanedIds },
      });
      removedCount += Number(res?.deletedCount ?? orphanedIds.length);
    }

    if (staleActiveIds.length > 0) {
      const res = await Notification.deleteMany({
        user: userId,
        _id: { $in: staleActiveIds },
        isDismissed: false,
      });
      removedCount += Number(res?.deletedCount ?? 0);
    }

    for (const reminder of remindersToCreate) {
      try {
        await Notification.create(reminder);
        createdCount += 1;
      } catch (error) {
        if (error?.code !== 11000) {
          throw error;
        }
      }
    }

    if (isModelMethodAvailable(Notification, 'findOneAndUpdate')) {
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
  }

  return { createdCount, updatedCount, removedCount };
};

export const syncFinancialRemindersForUser = (
  userId,
  referenceDate = new Date()
) => {
  if (!userId || !areModelsReadyForReminderSync()) {
    return Promise.resolve({ createdCount: 0, removedCount: 0 });
  }
  return reminderCoordinator.run(
    userId,
    [userId, referenceDate],
    syncFinancialRemindersCore
  );
};
