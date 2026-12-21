import express from 'express';
import {
  createAccount,
  getAccounts,
  updateAccount,
  transferBetweenAccounts,
  deleteAccount,
} from '../controllers/accountController.js';
import protect from '../middleware/authMiddleware.js';
import { financialMutationRateLimiter } from '../middleware/rateLimitMiddleware.js';

const router = express.Router();

router.use(protect);

router.post('/transfer', financialMutationRateLimiter, transferBetweenAccounts);
router.post('/', createAccount);
router.get('/', getAccounts);
router.put('/:id', updateAccount);
router.delete('/:id', deleteAccount);

export default router;
