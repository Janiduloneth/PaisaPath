
import express from 'express';

import {
  createSavingsGoal,
  getSavingsGoals,
  getSavingsGoalById,
  updateSavingsGoal,
  addMoneyToSavingsGoal,
  deleteSavingsGoal,
} from '../controllers/savingsGoalController.js';

import protect from '../middleware/authMiddleware.js';
import { financialMutationRateLimiter } from '../middleware/rateLimitMiddleware.js';

const router = express.Router();

// Protect all savings goal routes
router.use(protect);

// Create a savings goal
router.post('/', createSavingsGoal);

// Get all savings goals
router.get('/', getSavingsGoals);

// Get one savings goal
router.get('/:id', getSavingsGoalById);

// Atomic deposit into a savings goal
router.post('/:id/add-money', financialMutationRateLimiter, addMoneyToSavingsGoal);

// Update a savings goal
router.put('/:id', updateSavingsGoal);

// Delete a savings goal
router.delete('/:id', deleteSavingsGoal);

export default router;
