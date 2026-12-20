import express from 'express';
import {
  registerUser,
  loginUser,
  changePassword,
  logoutAllSessions,
} from '../controllers/authController.js';
import protect from '../middleware/authMiddleware.js';
import {
  loginRateLimiter,
  passwordChangeRateLimiter,
  registerRateLimiter,
} from '../middleware/rateLimitMiddleware.js';

const router = express.Router();

// Register
router.post('/register', registerRateLimiter, registerUser);

// Login
router.post('/login', loginRateLimiter, loginUser);

// Change password (authenticated)
router.post(
  '/change-password',
  protect,
  passwordChangeRateLimiter,
  changePassword
);

// Revoke all sessions across devices (authenticated)
router.post('/logout-all', protect, logoutAllSessions);

export default router;
