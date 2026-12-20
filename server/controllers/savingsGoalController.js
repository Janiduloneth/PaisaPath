
import mongoose from 'mongoose';
import SavingsGoal from '../models/SavingsGoal.js';
import SavingsPlan from '../models/SavingsPlan.js';
import { syncGoalMilestonesForUser } from '../services/goalMilestoneService.js';
import {
  isPlainObject,
  isValidObjectId,
  parseDateValue,
  parseNonNegativeAmount,
  parseOptionalString,
  parsePositiveAmount,
  parseRequiredString,
} from '../utils/validation.js';

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const GOAL_PRIORITIES = Object.freeze(['low', 'medium', 'high']);
const GOAL_HORIZONS = Object.freeze(['short_term', 'medium_term', 'long_term']);

// Create a savings goal
export const createSavingsGoal = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const {
      name,
      targetAmount,
      savedAmount,
      targetDate,
      category,
      description,
      priority,
      horizon,
    } = req.body;

    const parsedName = parseRequiredString(name, 'Goal name', {
      minLength: 1,
      maxLength: 120,
    });
    if (parsedName.error) {
      return res.status(400).json({
        success: false,
        message: parsedName.error,
      });
    }

    const parsedTarget = parsePositiveAmount(targetAmount, 'Target amount', {
      min: 1,
    });
    if (parsedTarget.error) {
      return res.status(400).json({
        success: false,
        message: parsedTarget.error,
      });
    }

    const parsedSaved =
      savedAmount === undefined
        ? { value: 0 }
        : parseNonNegativeAmount(savedAmount, 'Saved amount');
    if (parsedSaved.error) {
      return res.status(400).json({
        success: false,
        message: parsedSaved.error,
      });
    }

    if (parsedSaved.value > parsedTarget.value) {
      return res.status(400).json({
        success: false,
        message: 'Saved amount cannot exceed the target amount.',
      });
    }

    const parsedTargetDate =
      targetDate === undefined
        ? { value: null }
        : parseDateValue(targetDate, 'Target date', { allowNull: true });
    if (parsedTargetDate.error) {
      return res.status(400).json({
        success: false,
        message: parsedTargetDate.error,
      });
    }

    const parsedCategory = parseOptionalString(category, 'Category', {
      maxLength: 80,
      defaultValue: 'Other',
    });
    if (parsedCategory.error) {
      return res.status(400).json({
        success: false,
        message: parsedCategory.error,
      });
    }

    const parsedDescription = parseOptionalString(description, 'Description', {
      maxLength: 500,
      defaultValue: '',
    });
    if (parsedDescription.error) {
      return res.status(400).json({
        success: false,
        message: parsedDescription.error,
      });
    }

    const normalizedPriority =
      typeof priority === 'string' && priority.trim()
        ? priority.trim().toLowerCase()
        : 'medium';
    if (!GOAL_PRIORITIES.includes(normalizedPriority)) {
      return res.status(400).json({
        success: false,
        message: 'Goal priority must be low, medium, or high.',
      });
    }

    const normalizedHorizon =
      typeof horizon === 'string' && horizon.trim()
        ? horizon.trim().toLowerCase()
        : 'medium_term';
    if (!GOAL_HORIZONS.includes(normalizedHorizon)) {
      return res.status(400).json({
        success: false,
        message: 'Goal horizon must be short_term, medium_term, or long_term.',
      });
    }

    const goal = await SavingsGoal.create({
      user: req.user._id,
      name: parsedName.value,
      targetAmount: parsedTarget.value,
      savedAmount: parsedSaved.value,
      targetDate: parsedTargetDate.value,
      category: parsedCategory.value,
      description: parsedDescription.value,
      priority: normalizedPriority,
      horizon: normalizedHorizon,
    });

    try {
      await syncGoalMilestonesForUser(req.user._id);
    } catch (syncError) {
      console.error('GOAL MILESTONE SYNC ERROR:', syncError.message);
    }

    return res.status(201).json({
      success: true,
      message: 'Savings goal created successfully',
      goal,
    });
  } catch (error) {
    console.error('CREATE SAVINGS GOAL ERROR:', error.message);

    if (error?.name === 'ValidationError' || error?.name === 'CastError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid savings goal data.',
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Failed to create savings goal.',
    });
  }
};

// Get all savings goals
export const getSavingsGoals = async (req, res) => {
  try {
    const goals = await SavingsGoal.find({
      user: req.user._id,
    }).sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: goals.length,
      goals,
    });
  } catch (error) {
    console.error('GET SAVINGS GOALS ERROR:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve savings goals.',
    });
  }
};

// Get one savings goal
export const getSavingsGoalById = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid savings goal ID.',
      });
    }

    const goal = await SavingsGoal.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!goal) {
      return res.status(404).json({
        success: false,
        message: 'Savings goal not found.',
      });
    }

    return res.status(200).json({
      success: true,
      goal,
    });
  } catch (error) {
    console.error('GET SAVINGS GOAL ERROR:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve savings goal.',
    });
  }
};

// Update a savings goal (handles both full goal edits and Add Money updates)
export const updateSavingsGoal = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid savings goal ID.',
      });
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const updateFields = {};

    if (hasOwn(req.body, 'name')) {
      const parsedName = parseRequiredString(req.body.name, 'Goal name', {
        minLength: 1,
        maxLength: 120,
      });
      if (parsedName.error) {
        return res.status(400).json({
          success: false,
          message: parsedName.error,
        });
      }
      updateFields.name = parsedName.value;
    }

    if (hasOwn(req.body, 'targetAmount')) {
      const parsedTarget = parsePositiveAmount(
        req.body.targetAmount,
        'Target amount',
        { min: 1 }
      );
      if (parsedTarget.error) {
        return res.status(400).json({
          success: false,
          message: parsedTarget.error,
        });
      }
      updateFields.targetAmount = parsedTarget.value;
    }

    if (hasOwn(req.body, 'savedAmount')) {
      const parsedSaved = parseNonNegativeAmount(
        req.body.savedAmount,
        'Saved amount'
      );
      if (parsedSaved.error) {
        return res.status(400).json({
          success: false,
          message: parsedSaved.error,
        });
      }
      updateFields.savedAmount = parsedSaved.value;
    }

    if (hasOwn(req.body, 'targetDate')) {
      const parsedTargetDate = parseDateValue(
        req.body.targetDate,
        'Target date',
        { allowNull: true }
      );
      if (parsedTargetDate.error) {
        return res.status(400).json({
          success: false,
          message: parsedTargetDate.error,
        });
      }
      updateFields.targetDate = parsedTargetDate.value ?? null;
    }

    if (hasOwn(req.body, 'category')) {
      const parsedCategory = parseOptionalString(
        req.body.category,
        'Category',
        { maxLength: 80, defaultValue: 'Other' }
      );
      if (parsedCategory.error) {
        return res.status(400).json({
          success: false,
          message: parsedCategory.error,
        });
      }
      updateFields.category = parsedCategory.value;
    }

    if (hasOwn(req.body, 'description')) {
      const parsedDescription = parseOptionalString(
        req.body.description,
        'Description',
        { maxLength: 500, defaultValue: '' }
      );
      if (parsedDescription.error) {
        return res.status(400).json({
          success: false,
          message: parsedDescription.error,
        });
      }
      updateFields.description = parsedDescription.value;
    }

    if (hasOwn(req.body, 'priority')) {
      const normalized =
        typeof req.body.priority === 'string'
          ? req.body.priority.trim().toLowerCase()
          : '';
      if (!GOAL_PRIORITIES.includes(normalized)) {
        return res.status(400).json({
          success: false,
          message: 'Goal priority must be low, medium, or high.',
        });
      }
      updateFields.priority = normalized;
    }

    if (hasOwn(req.body, 'horizon')) {
      const normalized =
        typeof req.body.horizon === 'string'
          ? req.body.horizon.trim().toLowerCase()
          : '';
      if (!GOAL_HORIZONS.includes(normalized)) {
        return res.status(400).json({
          success: false,
          message: 'Goal horizon must be short_term, medium_term, or long_term.',
        });
      }
      updateFields.horizon = normalized;
    }

    if (Object.keys(updateFields).length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No valid fields provided to update.',
      });
    }

    const existingGoal = await SavingsGoal.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!existingGoal) {
      return res.status(404).json({
        success: false,
        message: 'Savings goal not found.',
      });
    }

    const effectiveTargetAmount =
      updateFields.targetAmount !== undefined
        ? updateFields.targetAmount
        : existingGoal.targetAmount;

    const effectiveSavedAmount =
      updateFields.savedAmount !== undefined
        ? updateFields.savedAmount
        : existingGoal.savedAmount;

    if (effectiveSavedAmount > effectiveTargetAmount) {
      return res.status(400).json({
        success: false,
        message: 'Saved amount cannot exceed the target amount.',
      });
    }

    const goal = await SavingsGoal.findOneAndUpdate(
      {
        _id: req.params.id,
        user: req.user._id,
      },
      { $set: updateFields },
      {
        new: true,
        runValidators: true,
      }
    );

    if (!goal) {
      return res.status(404).json({
        success: false,
        message: 'Savings goal not found.',
      });
    }

    try {
      await syncGoalMilestonesForUser(req.user._id);
    } catch (syncError) {
      console.error('GOAL MILESTONE SYNC ERROR:', syncError.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Savings goal updated successfully',
      goal,
    });
  } catch (error) {
    console.error('UPDATE SAVINGS GOAL ERROR:', error.message);

    if (error?.name === 'ValidationError' || error?.name === 'CastError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid savings goal data.',
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Failed to update savings goal.',
    });
  }
};

// Delete a savings goal
export const deleteSavingsGoal = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid savings goal ID.',
      });
    }

    const goal = await SavingsGoal.findOneAndDelete({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!goal) {
      return res.status(404).json({
        success: false,
        message: 'Savings goal not found.',
      });
    }

    const canCleanupPlans =
      mongoose.connection.readyState === 1 ||
      Object.prototype.hasOwnProperty.call(SavingsPlan, 'updateMany');
    if (canCleanupPlans) {
      try {
        await SavingsPlan.updateMany(
          { user: req.user._id, goal: goal._id, status: { $in: ['active', 'paused'] } },
          { $set: { status: 'cancelled', nextContributionDate: null } }
        );
      } catch (planCleanupError) {
        console.error('GOAL PLAN CLEANUP ERROR:', planCleanupError.message);
      }
    }

    try {
      await syncGoalMilestonesForUser(req.user._id);
    } catch (syncError) {
      console.error('GOAL MILESTONE SYNC ERROR:', syncError.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Savings goal deleted successfully',
    });
  } catch (error) {
    console.error('DELETE SAVINGS GOAL ERROR:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Failed to delete savings goal.',
    });
  }
};
