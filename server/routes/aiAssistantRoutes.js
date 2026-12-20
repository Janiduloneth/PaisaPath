import express from 'express';
import {
  queryAiAssistant,
  getAiInsights,
  dismissAiRecommendation,
} from '../controllers/aiAssistantController.js';
import protect from '../middleware/authMiddleware.js';
import { createRateLimiter } from '../middleware/rateLimitMiddleware.js';

const router = express.Router();

const aiQueryRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 60,
  message: 'Too many AI queries from this IP. Please try again in a few minutes.',
});

router.use(protect);

router.post('/query', aiQueryRateLimiter, queryAiAssistant);
router.get('/insights', getAiInsights);
router.post('/recommendations/:recId/dismiss', dismissAiRecommendation);

export default router;
