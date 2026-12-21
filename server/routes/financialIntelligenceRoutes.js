import express from 'express';
import { getFinancialIntelligence } from '../controllers/financialIntelligenceController.js';
import protect from '../middleware/authMiddleware.js';
import { heavyAnalyticsRateLimiter } from '../middleware/rateLimitMiddleware.js';

const router = express.Router();

router.use(protect);
router.get('/', heavyAnalyticsRateLimiter, getFinancialIntelligence);

export default router;
