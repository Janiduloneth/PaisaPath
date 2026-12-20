import express from 'express';
import {
  queryAiAssistant,
  getAiInsights,
  dismissAiRecommendation,
} from '../controllers/aiAssistantController.js';
import protect from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);

router.post('/query', queryAiAssistant);
router.get('/insights', getAiInsights);
router.post('/recommendations/:recId/dismiss', dismissAiRecommendation);

export default router;
