import mongoose from 'mongoose';

// Manual investment holdings tracker — never executes brokerage orders or invents market prices
const investmentHoldingSchema = new mongoose.Schema(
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

    symbol: {
      type: String,
      trim: true,
      uppercase: true,
      default: '',
    },

    assetClass: {
      type: String,
      enum: [
        'stock',
        'etf',
        'mutual_fund',
        'bond',
        'fixed_deposit',
        'crypto',
        'gold',
        'real_estate',
        'other',
      ],
      required: true,
      default: 'other',
    },

    quantity: {
      type: Number,
      required: true,
      min: 0.000001,
    },

    averageCost: {
      type: Number,
      required: true,
      min: 0,
    },

    // Optional manual user-supplied valuation price (null when unknown — never fabricated)
    currentPrice: {
      type: Number,
      default: null,
      min: 0,
    },

    currency: {
      type: String,
      enum: ['LKR', 'USD', 'EUR', 'GBP', 'INR', 'AUD', 'SGD', 'JPY'],
      default: 'LKR',
      required: true,
      uppercase: true,
    },

    lastPriceUpdatedDate: {
      type: String,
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

investmentHoldingSchema.index({ user: 1, assetClass: 1 });

const InvestmentHolding = mongoose.model(
  'InvestmentHolding',
  investmentHoldingSchema
);

export default InvestmentHolding;
