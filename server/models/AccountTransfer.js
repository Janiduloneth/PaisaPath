import mongoose from 'mongoose';

// Transfers move balances strictly between user-owned accounts without double-counting as income/expense
const accountTransferSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },

    fromAccount: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Account',
      required: true,
    },

    toAccount: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Account',
      required: true,
    },

    amount: {
      type: Number,
      required: true,
      min: 0.01,
    },

    fromCurrency: {
      type: String,
      enum: ['LKR', 'USD', 'EUR', 'GBP', 'INR', 'AUD', 'SGD', 'JPY'],
      required: true,
      uppercase: true,
    },

    convertedAmount: {
      type: Number,
      required: true,
      min: 0.01,
    },

    toCurrency: {
      type: String,
      enum: ['LKR', 'USD', 'EUR', 'GBP', 'INR', 'AUD', 'SGD', 'JPY'],
      required: true,
      uppercase: true,
    },

    exchangeRate: {
      type: Number,
      required: true,
      default: 1,
      min: 0.000001,
    },

    isConvertedEstimate: {
      type: Boolean,
      default: false,
    },

    transferDate: {
      type: String,
      required: true,
      trim: true,
    },

    notes: {
      type: String,
      trim: true,
      default: '',
    },

    // Optional client/API idempotency key to prevent duplicate transfers on retries or double-clicks
    idempotencyKey: {
      type: String,
      trim: true,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

accountTransferSchema.index({ user: 1, transferDate: -1 });
accountTransferSchema.index({ user: 1, fromAccount: 1 });
accountTransferSchema.index({ user: 1, toAccount: 1 });
accountTransferSchema.index(
  { user: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      idempotencyKey: { $type: 'string', $gt: '' },
    },
  }
);

const AccountTransfer = mongoose.model(
  'AccountTransfer',
  accountTransferSchema
);

export default AccountTransfer;
