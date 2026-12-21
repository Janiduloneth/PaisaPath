import mongoose from 'mongoose';
import Notification from '../models/Notification.js';
import UserPreference from '../models/UserPreference.js';
import { syncAllNotificationsForUser } from '../services/notificationSyncService.js';
import { isPlainObject, isValidObjectId } from '../utils/validation.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import { execLean } from '../utils/queryHelpers.js';

const NOTIFICATION_FILTERS = Object.freeze(['all', 'unread']);

const buildAllowedTypesFromPrefs = (prefs) => {
  const np = prefs?.notificationPreferences;
  if (!np) return null;

  const allowed = new Set();
  if (np.budgetAlerts !== false) allowed.add('budget_alert');
  if (np.goalMilestones !== false) allowed.add('goal_milestone');
  if (np.billReminders !== false) {
    allowed.add('bill_reminder');
    allowed.add('goal_reminder');
  }
  return allowed;
};

const getAllowedNotificationTypes = async (userId, prefetchedPrefs = undefined) => {
  if (prefetchedPrefs !== undefined) {
    return buildAllowedTypesFromPrefs(prefetchedPrefs);
  }

  const isDbConnected = mongoose.connection.readyState === 1;
  if (!isDbConnected && UserPreference.findOne === mongoose.Model.findOne) {
    return null;
  }

  const prefs = await execLean(
    UserPreference.findOne({ user: userId }),
    'notificationPreferences'
  );
  return buildAllowedTypesFromPrefs(prefs);
};

const fetchActiveNotificationsResponse = async (
  userId,
  filter = 'all',
  syncContext = null
) => {
  let allActive;
  if (
    syncContext &&
    !syncContext.didMutate &&
    Array.isArray(syncContext.allNotifications)
  ) {
    allActive = syncContext.allNotifications.filter((item) => !item?.isDismissed);
  } else {
    allActive = await execLean(
      Notification.find({
        user: userId,
        isDismissed: false,
      }).sort({ createdAt: -1 })
    );
  }

  const allowedTypes = await getAllowedNotificationTypes(
    userId,
    syncContext?.hasPreferences ? syncContext.preferences : undefined
  );
  const list = (Array.isArray(allActive) ? allActive : []).filter(
    (item) => !allowedTypes || allowedTypes.has(item.type)
  );
  const unreadCount = list.filter((item) => !item.isRead).length;
  const filtered =
    filter === 'unread' ? list.filter((item) => !item.isRead) : list;

  return {
    count: filtered.length,
    unreadCount,
    data: filtered,
  };
};

// Get all active (non-dismissed) notifications for the logged-in user
export const getNotifications = async (req, res) => {
  try {
    let filter = 'all';

    if (req.query?.filter !== undefined && req.query.filter !== '') {
      const normalized =
        typeof req.query.filter === 'string'
          ? req.query.filter.trim().toLowerCase()
          : '';
      if (!NOTIFICATION_FILTERS.includes(normalized)) {
        return res.status(400).json({
          success: false,
          message: 'Notification filter must be all or unread.',
        });
      }
      filter = normalized;
    }

    const syncContext = await syncAllNotificationsForUser(req.user._id);
    const result = await fetchActiveNotificationsResponse(
      req.user._id,
      filter,
      syncContext
    );

    return res.status(200).json({
      success: true,
      ...result,
    });
  } catch (error) {
    console.error('GET NOTIFICATIONS ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve notifications.',
    });
  }
};

// Explicitly refresh budget alerts and return updated active notifications
export const refreshNotifications = async (req, res) => {
  try {
    const syncContext = await syncAllNotificationsForUser(req.user._id);
    const syncSummary = syncContext.budgetSummary;
    const result = await fetchActiveNotificationsResponse(
      req.user._id,
      'all',
      syncContext
    );

    return res.status(200).json({
      success: true,
      message: 'Notifications refreshed successfully',
      syncSummary,
      ...result,
    });
  } catch (error) {
    console.error('REFRESH NOTIFICATIONS ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to refresh notifications.',
    });
  }
};

// Mark a single notification as read (or unread when { isRead: false })
export const markNotificationRead = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID.',
      });
    }

    let isRead = true;

    if (req.body !== undefined && Object.keys(req.body || {}).length > 0) {
      if (!isPlainObject(req.body)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid request body.',
        });
      }

      if (
        Object.prototype.hasOwnProperty.call(req.body, 'isRead') &&
        typeof req.body.isRead !== 'boolean'
      ) {
        return res.status(400).json({
          success: false,
          message: 'isRead must be a boolean value.',
        });
      }

      if (typeof req.body.isRead === 'boolean') {
        isRead = req.body.isRead;
      }
    }

    const updated = await Notification.findOneAndUpdate(
      {
        _id: req.params.id,
        user: req.user._id,
        isDismissed: false,
      },
      {
        $set: {
          isRead,
          readAt: isRead ? new Date() : null,
        },
      },
      { new: true }
    );

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found.',
      });
    }

    return res.status(200).json({
      success: true,
      message: isRead
        ? 'Notification marked as read.'
        : 'Notification marked as unread.',
      data: updated,
    });
  } catch (error) {
    console.error('MARK NOTIFICATION READ ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to update notification.',
    });
  }
};

// Mark all active notifications for the logged-in user as read
export const markAllNotificationsRead = async (req, res) => {
  try {
    await Notification.updateMany(
      {
        user: req.user._id,
        isDismissed: false,
        isRead: false,
      },
      {
        $set: {
          isRead: true,
          readAt: new Date(),
        },
      }
    );

    return res.status(200).json({
      success: true,
      message: 'All notifications marked as read.',
      unreadCount: 0,
    });
  } catch (error) {
    console.error('MARK ALL NOTIFICATIONS READ ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to mark notifications as read.',
    });
  }
};

// Dismiss a single notification (soft-dismiss to prevent duplicate re-alerting for the same threshold)
export const dismissNotification = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID.',
      });
    }

    const now = new Date();
    const dismissed = await Notification.findOneAndUpdate(
      {
        _id: req.params.id,
        user: req.user._id,
        isDismissed: false,
      },
      {
        $set: {
          isDismissed: true,
          dismissedAt: now,
          isRead: true,
          readAt: now,
        },
      },
      { new: true }
    );

    if (!dismissed) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Notification dismissed successfully',
    });
  } catch (error) {
    console.error('DISMISS NOTIFICATION ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to dismiss notification.',
    });
  }
};

// Dismiss all active notifications for the logged-in user
export const dismissAllNotifications = async (req, res) => {
  try {
    const now = new Date();
    await Notification.updateMany(
      {
        user: req.user._id,
        isDismissed: false,
      },
      {
        $set: {
          isDismissed: true,
          dismissedAt: now,
          isRead: true,
          readAt: now,
        },
      }
    );

    return res.status(200).json({
      success: true,
      message: 'All notifications dismissed.',
    });
  } catch (error) {
    console.error('DISMISS ALL NOTIFICATIONS ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to dismiss notifications.',
    });
  }
};
