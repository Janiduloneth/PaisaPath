import mongoose from 'mongoose';

const netWorthSnapshotSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },

    // Asia/Colombo date key (YYYY-MM-DD)
    snapshotDate: {
      type: String,
      required: true,
      trim: true,
    },

    totalAssets: {
      type: Number,
      required: true,
      min: 0,
    },

    totalLiabilities: {
      type: Number,
      required: true,
      min: 0,
    },

    netWorth: {
      type: Number,
      required: true,
    },

    verifiedAssets: {
      type: Number,
      default: 0,
      min: 0,
    },

    estimatedAssets: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
  }
);

netWorthSnapshotSchema.index({ user: 1, snapshotDate: 1 }, { unique: true });

const NetWorthSnapshot = mongoose.model(
  'NetWorthSnapshot',
  netWorthSnapshotSchema
);

export default NetWorthSnapshot;
