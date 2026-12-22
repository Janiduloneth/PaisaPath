import express from 'express';
import {
  queryAiAssistant,
  getAiInsights,
  dismissAiRecommendation,
} from '../controllers/aiAssistantController.js';
import protect from '../middleware/authMiddleware.js';
import { aiQueryRateLimiter } from '../middleware/rateLimitMiddleware.js';

const router = express.Router();

router.use(protect);

router.post('/query', aiQueryRateLimiter, queryAiAssistant);
router.get('/insights', aiQueryRateLimiter, getAiInsights);
router.post('/recommendations/:recId/dismiss', aiQueryRateLimiter, dismissAiRecommendation);

export default router;
