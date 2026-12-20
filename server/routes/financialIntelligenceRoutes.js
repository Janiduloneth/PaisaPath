import express from 'express';
import { getFinancialIntelligence } from '../controllers/financialIntelligenceController.js';
import protect from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);
router.get('/', getFinancialIntelligence);

export default router;
