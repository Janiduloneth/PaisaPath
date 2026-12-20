import express from 'express';

import {
  createBudget,
  getBudgets,
  getBudgetById,
  updateBudget,
  deleteBudget,
} from '../controllers/budgetController.js';

import protect from '../middleware/authMiddleware.js';

const router = express.Router();

// Protect all budget routes
router.use(protect);

// Create a budget
router.post('/', createBudget);

// Get all budgets (optional ?period=monthly|weekly)
router.get('/', getBudgets);

// Get one budget
router.get('/:id', getBudgetById);

// Update a budget
router.put('/:id', updateBudget);

// Delete a budget
router.delete('/:id', deleteBudget);

export default router;
