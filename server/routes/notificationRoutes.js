import express from 'express';

import {
  getNotifications,
  refreshNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  dismissNotification,
  dismissAllNotifications,
} from '../controllers/notificationController.js';

import protect from '../middleware/authMiddleware.js';
import { heavyAnalyticsRateLimiter } from '../middleware/rateLimitMiddleware.js';

const router = express.Router();

// Protect all notification routes
router.use(protect);

// Static collection routes first
router.get('/', heavyAnalyticsRateLimiter, getNotifications);
router.post('/refresh', heavyAnalyticsRateLimiter, refreshNotifications);
router.patch('/read-all', markAllNotificationsRead);
router.patch('/dismiss-all', dismissAllNotifications);

// Item-level routes
router.patch('/:id/read', markNotificationRead);
router.patch('/:id/dismiss', dismissNotification);

export default router;
