import express from 'express';
import { getSavingsIntelligence } from '../controllers/savingsIntelligenceController.js';
import protect from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);
router.get('/', getSavingsIntelligence);

export default router;
