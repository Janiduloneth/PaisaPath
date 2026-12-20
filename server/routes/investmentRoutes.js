import express from 'express';
import {
  createHolding,
  getPortfolio,
  updateHolding,
  deleteHolding,
} from '../controllers/investmentController.js';
import protect from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);

router.post('/', createHolding);
router.get('/', getPortfolio);
router.put('/:id', updateHolding);
router.delete('/:id', deleteHolding);

export default router;
