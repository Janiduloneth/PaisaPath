
import express from 'express';

import {
  createTransaction,
  getTransactions,
  getTransactionById,
  updateTransaction,
  deleteTransaction,
} from '../controllers/transactionController.js';

import protect from '../middleware/authMiddleware.js';

const router = express.Router();

// Protect all transaction routes
router.use(protect);

// Create Transaction
router.post('/', createTransaction);

// Get All Transactions
router.get('/', getTransactions);

// Get Single Transaction
router.get('/:id', getTransactionById);

// Update Transaction
router.put('/:id', updateTransaction);

// Delete Transaction
router.delete('/:id', deleteTransaction);

export default router;
