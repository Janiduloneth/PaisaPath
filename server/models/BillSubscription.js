import mongoose from 'mongoose';

const billSubscriptionSchema = new mongoose.Schema(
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

    kind: {
      type: String,
      enum: ['bill', 'subscription'],
      required: true,
      default: 'bill',
    },

    provider: {
      type: String,
      trim: true,
      default: '',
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

    billingFrequency: {
      type: String,
      enum: ['one_time', 'weekly', 'monthly', 'quarterly', 'yearly'],
      required: true,
      default: 'monthly',
    },

    // Calendar date keys in Asia/Colombo (YYYY-MM-DD)
    dueDate: {
      type: String,
      required: true,
      trim: true,
    },

    anchorStartDate: {
      type: String,
      required: true,
      trim: true,
    },

    reminderDaysBefore: {
      type: Number,
      default: 3,
      min: 0,
      max: 30,
    },

    status: {
      type: String,
      enum: ['unpaid', 'paid'],
      default: 'unpaid',
      required: true,
    },

    lastPaidDate: {
      type: String,
      default: null,
    },

    paidCount: {
      type: Number,
      default: 0,
      min: 0,
    },

    recurringRule: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'RecurringTransaction',
      default: null,
    },

    notes: {
      type: String,
      trim: true,
      default: '',
    },
  },
  {
    timestamps: true,
  }
);

billSubscriptionSchema.index({ user: 1, dueDate: 1, createdAt: -1 });
billSubscriptionSchema.index({ user: 1, kind: 1, dueDate: 1, createdAt: -1 });
billSubscriptionSchema.index({ user: 1, recurringRule: 1 });

const BillSubscription = mongoose.model(
  'BillSubscription',
  billSubscriptionSchema
);

export default BillSubscription;
