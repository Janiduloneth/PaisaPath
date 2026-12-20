import mongoose from 'mongoose';

const budgetSchema = new mongoose.Schema(
  {
    // Budget Owner
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },

    period: {
      type: String,
      enum: ['monthly', 'weekly'],
      required: true,
    },

    scope: {
      type: String,
      enum: ['overall', 'category'],
      required: true,
    },

    category: {
      type: String,
      trim: true,
      default: '',
    },

    // Normalized unique key: "overall" for overall budgets or "category:<lowercase>"
    categoryKey: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },

    amount: {
      type: Number,
      required: true,
      min: 0.01,
    },
  },
  {
    timestamps: true,
  }
);

// Prevent duplicate budgets for the same user, period, and category (or overall scope)
budgetSchema.index({ user: 1, period: 1, categoryKey: 1 }, { unique: true });

const Budget = mongoose.model('Budget', budgetSchema);

export default Budget;
