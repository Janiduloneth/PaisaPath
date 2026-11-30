
import mongoose from 'mongoose';

const savingsGoalSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    targetAmount: {
      type: Number,
      required: true,
      min: 1,
    },
    savedAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    targetDate: {
      type: Date,
      default: null,
    },
    category: {
      type: String,
      default: 'Other',
    },
    description: {
      type: String,
      default: '',
    },
  },
  { timestamps: true }
);

const SavingsGoal = mongoose.model(
  'SavingsGoal',
  savingsGoalSchema
);

export default SavingsGoal;
