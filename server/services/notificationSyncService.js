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

  const [prefs, budgets, goals, bills, allNotifications] = await Promise.all([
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

  const [budgetSummary, goalSummary, reminderSummary] = await Promise.all([
    syncBudgetAlertsCore(userId, referenceDate, {
      budgets: Array.isArray(budgets) ? budgets : null,
      notifications: budgetNotifs,
    }),
    syncGoalMilestonesCore(userId, {
      goals: Array.isArray(goals) ? goals : null,
      notifications: goalMilestoneNotifs,
    }),
    syncFinancialRemindersCore(userId, referenceDate, {
      hasPrefs: true,
      prefs: prefs || null,
      bills: Array.isArray(bills) ? bills : null,
      goals: Array.isArray(goals) ? goals : [],
      goalsAvailable,
      notifications: reminderNotifs,
    }),
  ]);

  const didMutate =
    (budgetSummary?.createdCount || 0) > 0 ||
    (budgetSummary?.updatedCount || 0) > 0 ||
    (budgetSummary?.removedCount || 0) > 0 ||
    (goalSummary?.createdCount || 0) > 0 ||
    (goalSummary?.removedCount || 0) > 0 ||
    (reminderSummary?.createdCount || 0) > 0 ||
    (reminderSummary?.removedCount || 0) > 0;

  return {
    budgetSummary,
    goalSummary,
    reminderSummary,
    preferences: prefs || null,
    hasPreferences: prefsAvailable,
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
