import express from 'express';
import {
  getUserPreferences,
  updateUserPreferences,
} from '../controllers/preferenceController.js';
import protect from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);

router.get('/', getUserPreferences);
router.put('/', updateUserPreferences);

export default router;
