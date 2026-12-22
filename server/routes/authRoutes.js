import express from 'express';
import {
  registerUser,
  loginUser,
  changePassword,
  logoutSession,
  getCurrentSession,
  refreshSessionToken,
  logoutAllSessions,
} from '../controllers/authController.js';
import protect from '../middleware/authMiddleware.js';
import {
  loginEmailRateLimiter,
  loginRateLimiter,
  logoutAllRateLimiter,
  logoutRateLimiter,
  passwordChangeRateLimiter,
  registerRateLimiter,
  sessionRefreshRateLimiter,
} from '../middleware/rateLimitMiddleware.js';

const router = express.Router();

// Register
router.post('/register', registerRateLimiter, registerUser);

// Login (IP limiter + secondary per-email limiter against distributed credential stuffing)
router.post('/login', loginRateLimiter, loginEmailRateLimiter, loginUser);

// Logout current device / clear HttpOnly session & CSRF cookies
router.post('/logout', logoutRateLimiter, logoutSession);

// Inspect current session & obtain session-bound CSRF token (authenticated)
router.get('/session', protect, getCurrentSession);

// Rotate / refresh active session token & cookies (authenticated)
router.post('/refresh', protect, sessionRefreshRateLimiter, refreshSessionToken);

// Change password (authenticated)
router.post(
  '/change-password',
  protect,
  passwordChangeRateLimiter,
  changePassword
);

// Revoke all sessions across devices (authenticated)
router.post('/logout-all', protect, logoutAllRateLimiter, logoutAllSessions);

export default router;
