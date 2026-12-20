import mongoose from 'mongoose';

const accountSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },

    name: {
      type: String,
      required: true,
      trim: true,
    },

    accountType: {
      type: String,
      enum: ['cash', 'bank', 'wallet', 'credit', 'investment', 'other'],
      required: true,
      default: 'bank',
    },

    currency: {
      type: String,
      enum: ['LKR', 'USD', 'EUR', 'GBP', 'INR', 'AUD', 'SGD', 'JPY'],
      default: 'LKR',
      required: true,
      uppercase: true,
    },

    balance: {
      type: Number,
      required: true,
      default: 0,
    },

    institution: {
      type: String,
      trim: true,
      default: '',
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

accountSchema.index({ user: 1, accountType: 1 });

const Account = mongoose.model('Account', accountSchema);

export default Account;
