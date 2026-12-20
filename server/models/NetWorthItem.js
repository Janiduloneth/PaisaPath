import mongoose from 'mongoose';

const netWorthItemSchema = new mongoose.Schema(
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

    itemType: {
      type: String,
      enum: ['asset', 'liability'],
      required: true,
    },

    category: {
      type: String,
      required: true,
      trim: true,
    },

    value: {
      type: Number,
      required: true,
      min: 0,
    },

    // Explicit distinction between verified account balances and manual estimates
    valuationType: {
      type: String,
      enum: ['verified', 'estimate'],
      default: 'estimate',
      required: true,
    },

    lastValuedDate: {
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

netWorthItemSchema.index({ user: 1, itemType: 1 });

const NetWorthItem = mongoose.model('NetWorthItem', netWorthItemSchema);

export default NetWorthItem;
