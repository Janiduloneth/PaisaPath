import express from 'express';

import {
  createSavingsPlan,
  getSavingsPlans,
  updateSavingsPlan,
  pauseSavingsPlan,
  resumeSavingsPlan,
  recordPlanContribution,
  deleteSavingsPlan,
} from '../controllers/savingsPlanController.js';

import protect from '../middleware/authMiddleware.js';
import { financialMutationRateLimiter } from '../middleware/rateLimitMiddleware.js';

const router = express.Router();

// Protect all savings plan routes
router.use(protect);

router.post('/', createSavingsPlan);
router.get('/', getSavingsPlans);
router.put('/:id', updateSavingsPlan);
router.patch('/:id/pause', pauseSavingsPlan);
router.patch('/:id/resume', resumeSavingsPlan);
router.post(
  '/:id/record-contribution',
  financialMutationRateLimiter,
  recordPlanContribution
);
router.delete('/:id', deleteSavingsPlan);

export default router;
