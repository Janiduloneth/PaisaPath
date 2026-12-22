import mongoose from 'mongoose';
import Budget from '../models/Budget.js';
import SavingsGoal from '../models/SavingsGoal.js';
import BillSubscription from '../models/BillSubscription.js';
import Notification from '../models/Notification.js';
import UserPreference from '../models/UserPreference.js';
import { syncBudgetAlertsCore } from './budgetAlertService.js';
import { syncGoalMilestonesCore } from './goalMilestoneService.js';
import { syncFinancialRemindersCore } from './financialReminderService.js';
import { execLean } from '../utils/queryHelpers.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import { createPerUserSyncCoordinator } from '../utils/syncCoordinator.js';

const unifiedNotificationCoordinator = createPerUserSyncCoordinator();

const isAvailable = (Model, method = 'find') =>
  mongoose.connection.readyState === 1 ||
  Model[method] !== mongoose.Model[method];

/**
 * Consolidated per-user notification synchronization entry point.
 *
 * Eliminates the 11-query fan-out by fetching UserPreference, Budget, SavingsGoal,
 * BillSubscription, and Notification ONCE per pass (with .lean() and minimal projections),
 * slicing notifications by type in memory, and delegating to the 3 hardened service cores.
 * Uses Promise.allSettled so transient failure of an optional collection degrades gracefully.
 *
 * Wrapped in createPerUserSyncCoordinator so concurrent requests coalesce cleanly and
 * any queued follow-up pass always performs fresh database reads.
 */
const runSyncAllNotificationsForUser = async (
  userId,
  referenceDate = new Date()
) => {
  const notifAvailable = isAvailable(Notification, 'find');
  const prefsAvailable = isAvailable(UserPreference, 'findOne');
  const budgetsAvailable = isAvailable(Budget, 'find');
  const goalsAvailable = isAvailable(SavingsGoal, 'find');
  const billsAvailable = isAvailable(BillSubscription, 'find');

  const settledReads = await Promise.allSettled([
    prefsAvailable
      ? execLean(
          UserPreference.findOne({ user: userId }),
          'notificationPreferences'
        )
      : Promise.resolve(null),
    budgetsAvailable
      ? execLean(
          Budget.find({ user: userId }),
          '_id period scope category amount'
        )
      : Promise.resolve(null),
    goalsAvailable
      ? execLean(
          SavingsGoal.find({ user: userId }),
          '_id name targetAmount savedAmount targetDate category'
        )
      : Promise.resolve(null),
    billsAvailable
      ? execLean(
          BillSubscription.find({ user: userId }),
          '_id name kind amount category dueDate reminderDaysBefore status'
        )
      : Promise.resolve(null),
    notifAvailable
      ? execLean(Notification.find({ user: userId }).sort({ createdAt: -1 }))
      : Promise.resolve(null),
  ]);

  const unpack = (idx, label) => {
    const entry = settledReads[idx];
    if (entry.status === 'fulfilled') {
      return { ok: true, value: entry.value };
    }
    console.error(
      `NOTIFICATION SYNC PREFETCH ERROR (${label}):`,
      sanitizeLogMessage(entry.reason)
    );
    return { ok: false, value: null };
  };

  const prefsRes = unpack(0, 'UserPreference');
  const budgetsRes = unpack(1, 'Budget');
  const goalsRes = unpack(2, 'SavingsGoal');
  const billsRes = unpack(3, 'BillSubscription');
  const notifsRes = unpack(4, 'Notification');

  const prefs = prefsRes.ok ? prefsRes.value : null;
  const budgets = budgetsRes.ok ? budgetsRes.value : null;
  const goals = goalsRes.ok ? goalsRes.value : null;
  const bills = billsRes.ok ? billsRes.value : null;
  const allNotifications = notifsRes.ok ? notifsRes.value : null;

  const effectivePrefsAvailable = prefsAvailable && prefsRes.ok;
  const effectiveBudgetsAvailable = budgetsAvailable && budgetsRes.ok;
  const effectiveGoalsAvailable = goalsAvailable && goalsRes.ok;
  const effectiveBillsAvailable = billsAvailable && billsRes.ok;

  const safeAllNotifs = Array.isArray(allNotifications) ? allNotifications : null;
  const budgetNotifs = safeAllNotifs
    ? safeAllNotifs.filter((n) => n?.type === 'budget_alert')
    : null;
  const goalMilestoneNotifs = safeAllNotifs
    ? safeAllNotifs.filter((n) => n?.type === 'goal_milestone')
    : null;
  const reminderNotifs = safeAllNotifs
    ? safeAllNotifs.filter(
        (n) => n?.type === 'bill_reminder' || n?.type === 'goal_reminder'
      )
    : null;

  const settledSyncs = await Promise.allSettled([
    effectiveBudgetsAvailable
      ? syncBudgetAlertsCore(userId, referenceDate, {
          budgets: Array.isArray(budgets) ? budgets : null,
          notifications: budgetNotifs,
        })
      : Promise.resolve({ createdCount: 0, updatedCount: 0, removedCount: 0 }),
    effectiveGoalsAvailable
      ? syncGoalMilestonesCore(userId, {
          goals: Array.isArray(goals) ? goals : null,
          notifications: goalMilestoneNotifs,
        })
      : Promise.resolve({ createdCount: 0, removedCount: 0 }),
    effectiveBillsAvailable
      ? syncFinancialRemindersCore(userId, referenceDate, {
          hasPrefs: true,
          prefs: prefs || null,
          bills: Array.isArray(bills) ? bills : null,
          goals: effectiveGoalsAvailable && Array.isArray(goals) ? goals : [],
          goalsAvailable: effectiveGoalsAvailable,
          notifications: reminderNotifs,
        })
      : Promise.resolve({ createdCount: 0, updatedCount: 0, removedCount: 0 }),
  ]);

  const unpackSync = (idx, label, fallback) => {
    const entry = settledSyncs[idx];
    if (entry.status === 'fulfilled') return entry.value || fallback;
    console.error(
      `NOTIFICATION SYNC ERROR (${label}):`,
      sanitizeLogMessage(entry.reason)
    );
    return fallback;
  };

  const budgetSummary = unpackSync(0, 'budgetAlerts', {
    createdCount: 0,
    updatedCount: 0,
    removedCount: 0,
  });
  const goalSummary = unpackSync(1, 'goalMilestones', {
    createdCount: 0,
    removedCount: 0,
  });
  const reminderSummary = unpackSync(2, 'financialReminders', {
    createdCount: 0,
    updatedCount: 0,
    removedCount: 0,
  });

  const didMutate =
    (budgetSummary?.createdCount || 0) > 0 ||
    (budgetSummary?.updatedCount || 0) > 0 ||
    (budgetSummary?.removedCount || 0) > 0 ||
    (goalSummary?.createdCount || 0) > 0 ||
    (goalSummary?.removedCount || 0) > 0 ||
    (reminderSummary?.createdCount || 0) > 0 ||
    (reminderSummary?.updatedCount || 0) > 0 ||
    (reminderSummary?.removedCount || 0) > 0;

  return {
    budgetSummary,
    goalSummary,
    reminderSummary,
    preferences: prefs || null,
    hasPreferences: effectivePrefsAvailable,
    allNotifications: safeAllNotifs,
    didMutate,
  };
};

export const syncAllNotificationsForUser = (
  userId,
  referenceDate = new Date()
) => {
  if (!userId) {
    return Promise.resolve({
      budgetSummary: { createdCount: 0, updatedCount: 0, removedCount: 0 },
      goalSummary: { createdCount: 0, removedCount: 0 },
      reminderSummary: { createdCount: 0, removedCount: 0 },
      preferences: null,
      hasPreferences: false,
      allNotifications: null,
      didMutate: false,
    });
  }
  return unifiedNotificationCoordinator.run(
    userId,
    [userId, referenceDate],
    runSyncAllNotificationsForUser
  );
};
