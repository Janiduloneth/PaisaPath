import express from 'express';
import {
  registerUser,
  loginUser,
  changePassword,
  logoutAllSessions,
} from '../controllers/authController.js';
import protect from '../middleware/authMiddleware.js';
import {
  loginEmailRateLimiter,
  loginRateLimiter,
  logoutAllRateLimiter,
  passwordChangeRateLimiter,
  registerRateLimiter,
} from '../middleware/rateLimitMiddleware.js';

const router = express.Router();

// Register
router.post('/register', registerRateLimiter, registerUser);

// Login (IP limiter + secondary per-email limiter against distributed credential stuffing)
router.post('/login', loginRateLimiter, loginEmailRateLimiter, loginUser);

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
