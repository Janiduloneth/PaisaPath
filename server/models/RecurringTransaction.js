import mongoose from 'mongoose';

const recurringTransactionSchema = new mongoose.Schema(
  {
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

    amount: {
      type: Number,
      required: true,
      min: 0.01,
    },

    category: {
      type: String,
      required: true,
      trim: true,
    },

    type: {
      type: String,
      enum: ['income', 'expense'],
      required: true,
    },

    frequency: {
      type: String,
      enum: ['daily', 'weekly', 'monthly', 'yearly'],
      required: true,
    },

    // Calendar date keys in Asia/Colombo (YYYY-MM-DD)
    startDate: {
      type: String,
      required: true,
      trim: true,
    },

    endDate: {
      type: String,
      default: null,
    },

    nextRunDate: {
      type: String,
      default: null,
    },

    lastGeneratedDate: {
      type: String,
      default: null,
    },

    occurrenceCount: {
      type: Number,
      default: 0,
      min: 0,
    },

    status: {
      type: String,
      enum: ['active', 'paused', 'cancelled', 'completed'],
      default: 'active',
      required: true,
    },

    description: {
      type: String,
      trim: true,
      default: '',
    },
  },
  {
    timestamps: true,
  }
);

recurringTransactionSchema.index({ user: 1, status: 1, nextRunDate: 1 });
recurringTransactionSchema.index({ user: 1, createdAt: -1 });

const RecurringTransaction = mongoose.model(
  'RecurringTransaction',
  recurringTransactionSchema
);

export default RecurringTransaction;
