
import express from 'express';
import {
  registerUser,
  loginUser,
} from '../controllers/authController.js';
import {
  loginRateLimiter,
  registerRateLimiter,
} from '../middleware/rateLimitMiddleware.js';

const router = express.Router();

// Register
router.post('/register', registerRateLimiter, registerUser);

// Login
router.post('/login', loginRateLimiter, loginUser);

export default router;
