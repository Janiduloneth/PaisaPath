import express from 'express';
import { getSavingsIntelligence } from '../controllers/savingsIntelligenceController.js';
import protect from '../middleware/authMiddleware.js';
import { heavyAnalyticsRateLimiter } from '../middleware/rateLimitMiddleware.js';

const router = express.Router();

router.use(protect);
router.get('/', heavyAnalyticsRateLimiter, getSavingsIntelligence);

export default router;
