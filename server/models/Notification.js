import mongoose from 'mongoose';

export const BUDGET_ALERT_THRESHOLDS = Object.freeze([
  '50',
  '75',
  '90',
  '100',
  'exceeded',
]);

export const GOAL_MILESTONE_THRESHOLDS = Object.freeze([
  '25',
  '50',
  '75',
  '100',
]);

const notificationSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },

    type: {
      type: String,
      enum: ['budget_alert', 'goal_milestone', 'bill_reminder', 'goal_reminder'],
      default: 'budget_alert',
      required: true,
    },

    budget: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Budget',
      default: null,
    },

    goal: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SavingsGoal',
      default: null,
    },

    bill: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'BillSubscription',
      default: null,
    },

    reminderKey: {
      type: String,
      trim: true,
      default: null,
    },

    budgetPeriod: {
      type: String,
      enum: ['monthly', 'weekly', null],
      default: null,
    },

    budgetScope: {
      type: String,
      enum: ['overall', 'category', null],
      default: null,
    },

    budgetCategory: {
      type: String,
      trim: true,
      default: '',
    },

    // Period identifier in Asia/Colombo or 'goal' for goal milestones
    periodKey: {
      type: String,
      required: true,
      trim: true,
    },

    periodLabel: {
      type: String,
      trim: true,
      default: '',
    },

    thresholdKey: {
      type: String,
      enum: ['25', '50', '75', '90', '100', 'exceeded'],
      required: true,
    },

    thresholdPercent: {
      type: Number,
      enum: [25, 50, 75, 90, 100],
      required: true,
    },

    isOverBudget: {
      type: Boolean,
      default: false,
    },

    severity: {
      type: String,
      enum: ['info', 'reminder', 'attention', 'over', 'positive'],
      required: true,
    },

    title: {
      type: String,
      required: true,
      trim: true,
    },

    message: {
      type: String,
      required: true,
      trim: true,
    },

    budgetAmount: {
      type: Number,
      required: true,
      min: 0,
    },

    spentAmount: {
      type: Number,
      required: true,
      min: 0,
    },

    remainingAmount: {
      type: Number,
      required: true,
    },

    percentageUsed: {
      type: Number,
      required: true,
      min: 0,
    },

    isRead: {
      type: Boolean,
      default: false,
    },

    readAt: {
      type: Date,
      default: null,
    },

    isDismissed: {
      type: Boolean,
      default: false,
    },

    dismissedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Prevent duplicate budget alerts for the same user, budget, period, and threshold
// Note: MongoDB partialFilterExpression requires $type: 'objectId' (never $ne: null)
notificationSchema.index(
  { user: 1, budget: 1, periodKey: 1, thresholdKey: 1 },
  {
    unique: true,
    partialFilterExpression: { budget: { $type: 'objectId' } },
  }
);

// Prevent duplicate goal milestone notifications for the same user, goal, and milestone
notificationSchema.index(
  { user: 1, goal: 1, thresholdKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      type: 'goal_milestone',
      goal: { $type: 'objectId' },
    },
  }
);

// Prevent duplicate bill/subscription/goal financial reminders
notificationSchema.index(
  { user: 1, reminderKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      reminderKey: { $type: 'string', $gt: '' },
    },
  }
);

notificationSchema.index({ user: 1, isDismissed: 1, createdAt: -1 });
notificationSchema.index({ user: 1, createdAt: -1 });
notificationSchema.index({ user: 1, type: 1 });

const Notification = mongoose.model('Notification', notificationSchema);

export default Notification;
