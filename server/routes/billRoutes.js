import express from 'express';

import {
  createBill,
  getBills,
  getBillById,
  updateBill,
  markBillPaid,
  markBillUnpaid,
  deleteBill,
} from '../controllers/billController.js';

import protect from '../middleware/authMiddleware.js';
import { financialMutationRateLimiter } from '../middleware/rateLimitMiddleware.js';

const router = express.Router();

// Protect all bill & subscription routes
router.use(protect);

router.post('/', createBill);
router.get('/', getBills);
router.get('/:id', getBillById);
router.put('/:id', updateBill);
router.patch('/:id/pay', financialMutationRateLimiter, markBillPaid);
router.patch('/:id/unpaid', markBillUnpaid);
router.delete('/:id', deleteBill);

export default router;
