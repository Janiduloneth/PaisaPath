
import express from 'express';

import {
  createSavingsGoal,
  getSavingsGoals,
  getSavingsGoalById,
  updateSavingsGoal,
  deleteSavingsGoal,
} from '../controllers/savingsGoalController.js';

const router = express.Router();

// Create a savings goal
router.post('/', createSavingsGoal);

// Get all savings goals
router.get('/', getSavingsGoals);

// Get one savings goal
router.get('/:id', getSavingsGoalById);

// Update a savings goal
router.put('/:id', updateSavingsGoal);

// Delete a savings goal
router.delete('/:id', deleteSavingsGoal);

export default router;
