
import SavingsGoal from '../models/SavingsGoal.js';

// Create a savings goal
export const createSavingsGoal = async (req, res) => {
  try {
    const goal = await SavingsGoal.create(req.body);

    res.status(201).json({
      message: 'Savings goal created successfully',
      goal,
    });
  } catch (error) {
    res.status(400).json({
      message: error.message,
    });
  }
};

// Get all savings goals
export const getSavingsGoals = async (req, res) => {
  try {
    const goals = await SavingsGoal.find().sort({ createdAt: -1 });

    res.status(200).json(goals);
  } catch (error) {
    res.status(500).json({
      message: error.message,
    });
  }
};

// Get one savings goal
export const getSavingsGoalById = async (req, res) => {
  try {
    const goal = await SavingsGoal.findById(req.params.id);

    if (!goal) {
      return res.status(404).json({
        message: 'Savings goal not found',
      });
    }

    res.status(200).json(goal);
  } catch (error) {
    res.status(400).json({
      message: error.message,
    });
  }
};

// Update a savings goal
export const updateSavingsGoal = async (req, res) => {
  try {
    const goal = await SavingsGoal.findByIdAndUpdate(
      req.params.id,
      req.body,
      { new: true, runValidators: true }
    );

    if (!goal) {
      return res.status(404).json({
        message: 'Savings goal not found',
      });
    }

    res.status(200).json({
      message: 'Savings goal updated successfully',
      goal,
    });
  } catch (error) {
    res.status(400).json({
      message: error.message,
    });
  }
};

// Delete a savings goal
export const deleteSavingsGoal = async (req, res) => {
  try {
    const goal = await SavingsGoal.findByIdAndDelete(req.params.id);

    if (!goal) {
      return res.status(404).json({
        message: 'Savings goal not found',
      });
    }

    res.status(200).json({
      message: 'Savings goal deleted successfully',
    });
  } catch (error) {
    res.status(400).json({
      message: error.message,
    });
  }
};
