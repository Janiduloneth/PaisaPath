import express from 'express';
import {
  getNetWorthOverview,
  createNetWorthItem,
  updateNetWorthItem,
  deleteNetWorthItem,
} from '../controllers/netWorthController.js';
import protect from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);

router.get('/', getNetWorthOverview);
router.post('/items', createNetWorthItem);
router.put('/items/:id', updateNetWorthItem);
router.delete('/items/:id', deleteNetWorthItem);

export default router;
