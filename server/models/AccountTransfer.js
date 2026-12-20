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
      required: true,
      uppercase: true,
    },

    exchangeRate: {
      type: Number,
      required: true,
      default: 1,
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
  },
  {
    timestamps: true,
  }
);

accountTransferSchema.index({ user: 1, transferDate: -1 });

const AccountTransfer = mongoose.model(
  'AccountTransfer',
  accountTransferSchema
);

export default AccountTransfer;
