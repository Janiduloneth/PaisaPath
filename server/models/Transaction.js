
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
      min: 0.01,
    },

    category: {
      type: String,
      required: true,
      trim: true,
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

    // Optional links for idempotent bill/subscription payment expense generation (backward-compatible)
    billSubscription: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'BillSubscription',
      default: null,
    },

    billPaymentKey: {
      type: String,
      default: null,
    },

    // Optional links for idempotent debt payment & savings plan contribution recording
    debtAccount: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'DebtAccount',
      default: null,
    },

    debtPaymentKey: {
      type: String,
      default: null,
    },

    savingsPlan: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SavingsPlan',
      default: null,
    },

    savingsContributionKey: {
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
      enum: ['LKR', 'USD', 'EUR', 'GBP', 'INR', 'AUD', 'SGD', 'JPY'],
      default: 'LKR',
      uppercase: true,
      trim: true,
    },

    originalAmount: {
      type: Number,
      default: null,
      min: 0.01,
    },

    exchangeRateToBase: {
      type: Number,
      default: 1,
      min: 0.000001,
    },
  },
  {
    timestamps: true,
  }
);

// Query optimization indexes for per-user dashboards, paginated lists, budgets, and reports
transactionSchema.index({ user: 1, date: -1, createdAt: -1 });
transactionSchema.index({ user: 1, type: 1, date: -1 });
transactionSchema.index({ user: 1, account: 1 });

// Prevent duplicate auto-generated transactions for the same user, recurring rule, and Asia/Colombo date
// Note: MongoDB partialFilterExpression does not allow $ne: null; use $type: 'objectId'
transactionSchema.index(
  { user: 1, recurringRule: 1, occurrenceKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      recurringRule: { $type: 'objectId' },
      occurrenceKey: { $type: 'string', $gt: '' },
    },
  }
);

// Prevent duplicate expense transactions for the same bill payment idempotency key
transactionSchema.index(
  { user: 1, billSubscription: 1, billPaymentKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      billSubscription: { $type: 'objectId' },
      billPaymentKey: { $type: 'string', $gt: '' },
    },
  }
);

// Prevent duplicate expense transactions for the same debt payment idempotency key
transactionSchema.index(
  { user: 1, debtAccount: 1, debtPaymentKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      debtAccount: { $type: 'objectId' },
      debtPaymentKey: { $type: 'string', $gt: '' },
    },
  }
);

// Prevent duplicate saving transactions for the same savings plan contribution idempotency key
transactionSchema.index(
  { user: 1, savingsPlan: 1, savingsContributionKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      savingsPlan: { $type: 'objectId' },
      savingsContributionKey: { $type: 'string', $gt: '' },
    },
  }
);

const Transaction = mongoose.model(
  'Transaction',
  transactionSchema
);

export default Transaction;
