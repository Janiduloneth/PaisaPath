import mongoose from 'mongoose';

export const DEFAULT_DASHBOARD_SECTIONS = Object.freeze([
  { id: 'balance_summary', label: 'Balance & Monthly Summary', enabled: true },
  { id: 'quick_actions', label: 'Quick Actions', enabled: true },
  { id: 'upcoming_reminders', label: 'Upcoming Bill & Goal Reminders', enabled: true },
  { id: 'savings_goals', label: 'My Savings Goals', enabled: true },
  { id: 'spending_insights', label: 'Spending Insights', enabled: true },
  { id: 'recent_transactions', label: 'Recent Transactions', enabled: true },
]);

const userPreferenceSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
      index: true,
    },

    dismissedRecommendationIds: {
      type: [String],
      default: [],
    },

    notificationPreferences: {
      budgetAlerts: { type: Boolean, default: true },
      goalMilestones: { type: Boolean, default: true },
      billReminders: { type: Boolean, default: true },
      defaultReminderDaysBefore: { type: Number, default: 3, min: 0, max: 30 },
    },

    dashboardSections: {
      type: [
        {
          id: { type: String, required: true },
          label: { type: String, required: true },
          enabled: { type: Boolean, default: true },
        },
      ],
      default: () => DEFAULT_DASHBOARD_SECTIONS.map((s) => ({ ...s })),
    },

    preferredCurrency: {
      type: String,
      enum: ['LKR', 'USD', 'EUR', 'GBP', 'INR', 'AUD', 'SGD', 'JPY'],
      default: 'LKR',
      uppercase: true,
      trim: true,
    },
  },
  {
    timestamps: true,
  }
);

const UserPreference = mongoose.model('UserPreference', userPreferenceSchema);

export default UserPreference;
