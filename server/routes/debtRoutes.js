import express from 'express';
import {
  createDebtAccount,
  getDebtAccounts,
  updateDebtAccount,
  recordDebtPayment,
  deleteDebtAccount,
} from '../controllers/debtController.js';
import protect from '../middleware/authMiddleware.js';
import { financialMutationRateLimiter } from '../middleware/rateLimitMiddleware.js';

const router = express.Router();

router.use(protect);

router.post('/', createDebtAccount);
router.get('/', getDebtAccounts);
router.put('/:id', updateDebtAccount);
router.patch('/:id/payment', financialMutationRateLimiter, recordDebtPayment);
router.delete('/:id', deleteDebtAccount);

export default router;
