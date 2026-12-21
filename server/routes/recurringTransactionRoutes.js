import express from 'express';

import {
  createRecurringTransaction,
  getRecurringTransactions,
  getRecurringTransactionById,
  updateRecurringTransaction,
  pauseRecurringTransaction,
  resumeRecurringTransaction,
  cancelRecurringTransaction,
  deleteRecurringTransaction,
  triggerRecurringProcessing,
} from '../controllers/recurringTransactionController.js';

import protect from '../middleware/authMiddleware.js';
import { financialMutationRateLimiter } from '../middleware/rateLimitMiddleware.js';

const router = express.Router();

// Protect all recurring transaction routes
router.use(protect);

// Static collection routes first
router.post('/process', financialMutationRateLimiter, triggerRecurringProcessing);
router.post('/', createRecurringTransaction);
router.get('/', getRecurringTransactions);

// Item-level routes
router.get('/:id', getRecurringTransactionById);
router.put('/:id', updateRecurringTransaction);
router.patch('/:id/pause', pauseRecurringTransaction);
router.patch('/:id/resume', resumeRecurringTransaction);
router.patch('/:id/cancel', cancelRecurringTransaction);
router.delete('/:id', deleteRecurringTransaction);

export default router;
