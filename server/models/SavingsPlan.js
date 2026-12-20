import mongoose from 'mongoose';

// Automated Savings Plans are user-defined tracking schedules.
// They NEVER move real bank funds automatically; contributions are explicitly recorded by the user.
const savingsPlanSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },

    goal: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SavingsGoal',
      required: true,
      index: true,
    },

    name: {
      type: String,
      required: true,
      trim: true,
    },

    contributionAmount: {
      type: Number,
      required: true,
      min: 0.01,
    },

    frequency: {
      type: String,
      enum: ['daily', 'weekly', 'monthly', 'yearly'],
      required: true,
      default: 'monthly',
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

    nextContributionDate: {
      type: String,
      default: null,
    },

    lastContributedDate: {
      type: String,
      default: null,
    },

    contributionsCount: {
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

savingsPlanSchema.index({ user: 1, status: 1, nextContributionDate: 1 });
savingsPlanSchema.index({ user: 1, goal: 1 });

const SavingsPlan = mongoose.model('SavingsPlan', savingsPlanSchema);

export default SavingsPlan;
