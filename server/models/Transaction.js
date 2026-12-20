
import mongoose from 'mongoose';

const transactionSchema = new mongoose.Schema(
  {
    // Transaction Owner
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
      min: 0,
    },

    category: {
      type: String,
      required: true,
    },

    type: {
      type: String,
      enum: ['income', 'expense', 'saving'],
      required: true,
    },

    date: {
      type: Date,
      default: Date.now,
    },

    description: {
      type: String,
      default: '',
    },

    // Optional links for idempotent recurring transaction generation (backward-compatible)
    recurringRule: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'RecurringTransaction',
      default: null,
    },

    occurrenceKey: {
      type: String,
      default: null,
    },

    // Optional Phase 7 multi-account & multi-currency metadata (backward-compatible)
    account: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Account',
      default: null,
    },

    currency: {
      type: String,
      default: 'LKR',
      uppercase: true,
      trim: true,
    },

    originalAmount: {
      type: Number,
      default: null,
    },

    exchangeRateToBase: {
      type: Number,
      default: 1,
    },
  },
  {
    timestamps: true,
  }
);

// Query optimization indexes for per-user dashboards, budgets, and reports
transactionSchema.index({ user: 1, date: -1 });
transactionSchema.index({ user: 1, type: 1, date: -1 });

// Prevent duplicate auto-generated transactions for the same user, recurring rule, and Asia/Colombo date
transactionSchema.index(
  { user: 1, recurringRule: 1, occurrenceKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      recurringRule: { $exists: true, $ne: null },
      occurrenceKey: { $type: 'string', $gt: '' },
    },
  }
);

const Transaction = mongoose.model(
  'Transaction',
  transactionSchema
);

export default Transaction;
