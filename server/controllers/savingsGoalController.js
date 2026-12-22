
import mongoose from 'mongoose';
import SavingsGoal from '../models/SavingsGoal.js';
import SavingsPlan from '../models/SavingsPlan.js';
import { syncGoalMilestonesForUser } from '../services/goalMilestoneService.js';
import { roundCurrency } from '../utils/currencyUtils.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import { execLean } from '../utils/queryHelpers.js';
import {
  HttpAbortError,
  TransactionNotSupportedError,
  runInMongoTransaction,
} from '../utils/mongoTransaction.js';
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
    parsedTarget.value = roundCurrency(parsedTarget.value);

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
    parsedSaved.value = roundCurrency(parsedSaved.value);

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
      console.error('GOAL MILESTONE SYNC ERROR:', sanitizeLogMessage(syncError));
    }

    return res.status(201).json({
      success: true,
      message: 'Savings goal created successfully',
      goal,
    });
  } catch (error) {
    console.error('CREATE SAVINGS GOAL ERROR:', sanitizeLogMessage(error));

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
    const goals = await execLean(
      SavingsGoal.find({
        user: req.user._id,
      }).sort({ createdAt: -1 })
    );

    return res.status(200).json({
      success: true,
      count: goals.length,
      goals,
    });
  } catch (error) {
    console.error('GET SAVINGS GOALS ERROR:', sanitizeLogMessage(error));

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

    const goal = await execLean(
      SavingsGoal.findOne({
        _id: req.params.id,
        user: req.user._id,
      })
    );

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
    console.error('GET SAVINGS GOAL ERROR:', sanitizeLogMessage(error));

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
      updateFields.targetAmount = roundCurrency(parsedTarget.value);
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
      updateFields.savedAmount = roundCurrency(parsedSaved.value);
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
        savedAmount: existingGoal.savedAmount,
        targetAmount: existingGoal.targetAmount,
      },
      { $set: updateFields },
      {
        returnDocument: 'after',
        runValidators: true,
      }
    );

    if (!goal) {
      return res.status(409).json({
        success: false,
        message: 'Savings goal was modified concurrently. Please refresh and try again.',
      });
    }

    try {
      await syncGoalMilestonesForUser(req.user._id);
    } catch (syncError) {
      console.error('GOAL MILESTONE SYNC ERROR:', sanitizeLogMessage(syncError));
    }

    return res.status(200).json({
      success: true,
      message: 'Savings goal updated successfully',
      goal,
    });
  } catch (error) {
    console.error('UPDATE SAVINGS GOAL ERROR:', sanitizeLogMessage(error));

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

// POST /api/savings-goals/:id/add-money — atomic race-safe deposit preventing lost updates & target overflow
export const addMoneyToSavingsGoal = async (req, res) => {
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

    const parsedAmount = parsePositiveAmount(req.body.amount, 'Deposit amount', {
      min: 0.01,
    });
    if (parsedAmount.error) {
      return res.status(400).json({
        success: false,
        message: parsedAmount.error,
      });
    }
    const depositAmount = roundCurrency(parsedAmount.value);
    if (depositAmount < 0.01) {
      return res.status(400).json({
        success: false,
        message: 'Deposit amount must be at least 0.01.',
      });
    }

    const applyDeposit = async (session) => {
      const findOpts = session ? { session } : undefined;
      const updateOpts = session
        ? { returnDocument: 'after', runValidators: true, session }
        : { returnDocument: 'after', runValidators: true };

      const existing = await SavingsGoal.findOne(
        { _id: req.params.id, user: req.user._id },
        null,
        findOpts
      );
      if (!existing) {
        throw new HttpAbortError(404, 'Savings goal not found.');
      }

      const currentSaved = roundCurrency(Number(existing.savedAmount) || 0);
      const targetAmount = roundCurrency(Number(existing.targetAmount) || 0);
      const remaining = roundCurrency(Math.max(0, targetAmount - currentSaved));

      if (remaining <= 0) {
        throw new HttpAbortError(
          400,
          'This savings goal has already reached 100% of its target.'
        );
      }

      if (depositAmount > remaining) {
        throw new HttpAbortError(
          400,
          `Deposit exceeds the remaining target amount (Rs. ${remaining.toLocaleString('en-US')}).`
        );
      }

      const nextSavedAmount = roundCurrency(currentSaved + depositAmount);

      const updated = await SavingsGoal.findOneAndUpdate(
        {
          _id: existing._id,
          user: req.user._id,
          savedAmount: existing.savedAmount,
          targetAmount: existing.targetAmount,
        },
        { $set: { savedAmount: nextSavedAmount } },
        updateOpts
      );

      if (!updated) {
        const conflictErr = new Error('Savings goal balance changed concurrently.');
        conflictErr.isConcurrencyConflict = true;
        throw conflictErr;
      }

      return updated;
    };

    const { result: goal, atomic, executionMode } = await runInMongoTransaction(
      async (session) => {
        if (session) {
          return applyDeposit(session);
        }

        const maxAttempts = 3;
        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          try {
            return await applyDeposit(null);
          } catch (err) {
            if (err?.isConcurrencyConflict && attempt < maxAttempts) {
              continue;
            }
            if (err?.isConcurrencyConflict) {
              throw new HttpAbortError(
                409,
                'Savings goal balance changed concurrently. Please retry.'
              );
            }
            throw err;
          }
        }
      }
    );

    try {
      await syncGoalMilestonesForUser(req.user._id);
    } catch (syncError) {
      console.error('GOAL MILESTONE SYNC ERROR:', sanitizeLogMessage(syncError));
    }

    return res.status(200).json({
      success: true,
      message: 'Deposit added to savings goal successfully.',
      addedAmount: depositAmount,
      goal,
      meta: { atomic, executionMode },
    });
  } catch (error) {
    if (error instanceof HttpAbortError) {
      return res.status(error.status).json({
        success: false,
        message: error.message,
      });
    }
    if (error?.isConcurrencyConflict) {
      return res.status(409).json({
        success: false,
        message: 'Savings goal balance changed concurrently. Please retry.',
      });
    }
    if (error instanceof TransactionNotSupportedError) {
      console.error(
        'ADD MONEY TRANSACTION POLICY ERROR:',
        sanitizeLogMessage(error)
      );
      return res.status(503).json({
        success: false,
        message:
          'Transactional storage is currently unavailable. Deposit was not applied.',
      });
    }
    console.error('ADD MONEY SAVINGS GOAL ERROR:', sanitizeLogMessage(error));
    return res.status(500).json({
      success: false,
      message: 'Failed to add money to savings goal.',
    });
  }
};

// Delete a savings goal (transactional cascade cancellation of linked savings plans)
export const deleteSavingsGoal = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid savings goal ID.',
      });
    }

    const canCleanupPlans =
      mongoose.connection.readyState === 1 ||
      Object.prototype.hasOwnProperty.call(SavingsPlan, 'updateMany');

    await runInMongoTransaction(async (session) => {
      const findOpts = session ? { session } : undefined;

      const goal = await SavingsGoal.findOneAndDelete(
        { _id: req.params.id, user: req.user._id },
        findOpts
      );

      if (!goal) {
        throw new HttpAbortError(404, 'Savings goal not found.');
      }

      if (canCleanupPlans) {
        try {
          await SavingsPlan.updateMany(
            {
              user: req.user._id,
              goal: goal._id,
              status: { $in: ['active', 'paused'] },
            },
            { $set: { status: 'cancelled', nextContributionDate: null } },
            findOpts
          );
        } catch (planCleanupError) {
          if (session) throw planCleanupError;
          console.error(
            'GOAL PLAN CLEANUP ERROR:',
            sanitizeLogMessage(planCleanupError)
          );
        }
      }
    });

    try {
      await syncGoalMilestonesForUser(req.user._id);
    } catch (syncError) {
      console.error('GOAL MILESTONE SYNC ERROR:', sanitizeLogMessage(syncError));
    }

    return res.status(200).json({
      success: true,
      message: 'Savings goal deleted successfully',
    });
  } catch (error) {
    if (error instanceof HttpAbortError) {
      return res.status(error.status).json({
        success: false,
        message: error.message,
      });
    }
    if (error instanceof TransactionNotSupportedError) {
      console.error(
        'DELETE SAVINGS GOAL TRANSACTION POLICY ERROR:',
        sanitizeLogMessage(error)
      );
      return res.status(503).json({
        success: false,
        message:
          'Transactional storage is currently unavailable. Savings goal was not deleted.',
      });
    }
    console.error('DELETE SAVINGS GOAL ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to delete savings goal.',
    });
  }
};
