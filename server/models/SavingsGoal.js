
import mongoose from 'mongoose';

const savingsGoalSchema = new mongoose.Schema(
  {
    // Savings Goal Owner
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },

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
      trim: true,
    },

    description: {
      type: String,
      default: '',
      trim: true,
    },

    // Optional Phase 7 long-term planning metadata (backward-compatible)
    priority: {
      type: String,
      enum: ['low', 'medium', 'high'],
      default: 'medium',
    },

    horizon: {
      type: String,
      enum: ['short_term', 'medium_term', 'long_term'],
      default: 'medium_term',
    },
  },
  { timestamps: true }
);

savingsGoalSchema.index({ user: 1, createdAt: -1 });

const SavingsGoal = mongoose.model(
  'SavingsGoal',
  savingsGoalSchema
);

export default SavingsGoal;
