
import mongoose from 'mongoose';
import SavingsGoal from '../models/SavingsGoal.js';

// Create a savings goal
export const createSavingsGoal = async (req, res) => {
  try {
    const {
      name,
      targetAmount,
      savedAmount,
      targetDate,
      category,
      description,
    } = req.body;

    const goal = await SavingsGoal.create({
      user: req.user._id,
      name,
      targetAmount,
      savedAmount,
      targetDate,
      category,
      description,
    });

    return res.status(201).json({
      success: true,
      message: 'Savings goal created successfully',
      goal,
    });
  } catch (error) {
    console.error('CREATE SAVINGS GOAL ERROR:', error);

    return res.status(400).json({
      success: false,
      message: error.message,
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
    console.error('GET SAVINGS GOALS ERROR:', error);

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve savings goals.',
    });
  }
};

// Get one savings goal
export const getSavingsGoalById = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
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
        message: 'Savings goal not found',
      });
    }

    return res.status(200).json(goal);
  } catch (error) {
    console.error('GET SAVINGS GOAL ERROR:', error);

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve savings goal.',
    });
  }
};

// Update a savings goal
export const updateSavingsGoal = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid savings goal ID.',
      });
    }

    const {
      name,
      targetAmount,
      savedAmount,
      targetDate,
      category,
      description,
    } = req.body;

    const goal = await SavingsGoal.findOneAndUpdate(
      {
        _id: req.params.id,
        user: req.user._id,
      },
      {
        name,
        targetAmount,
        savedAmount,
        targetDate,
        category,
        description,
      },
      {
        new: true,
        runValidators: true,
      }
    );

    if (!goal) {
      return res.status(404).json({
        success: false,
        message: 'Savings goal not found',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Savings goal updated successfully',
      goal,
    });
  } catch (error) {
    console.error('UPDATE SAVINGS GOAL ERROR:', error);

    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};

// Delete a savings goal
export const deleteSavingsGoal = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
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
        message: 'Savings goal not found',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Savings goal deleted successfully',
    });
  } catch (error) {
    console.error('DELETE SAVINGS GOAL ERROR:', error);

    return res.status(500).json({
      success: false,
      message: 'Failed to delete savings goal.',
    });
  }
};
