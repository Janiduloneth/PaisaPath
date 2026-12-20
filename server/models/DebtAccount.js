import mongoose from 'mongoose';

const debtAccountSchema = new mongoose.Schema(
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

    lender: {
      type: String,
      trim: true,
      default: '',
    },

    debtType: {
      type: String,
      enum: [
        'credit_card',
        'personal_loan',
        'student_loan',
        'mortgage',
        'auto_loan',
        'other',
      ],
      default: 'other',
      required: true,
    },

    principalBalance: {
      type: Number,
      required: true,
      min: 0,
    },

    // Annual Percentage Rate (APR %)
    interestRate: {
      type: Number,
      required: true,
      min: 0,
      max: 100,
    },

    minimumPayment: {
      type: Number,
      required: true,
      min: 0,
    },

    extraPayment: {
      type: Number,
      default: 0,
      min: 0,
    },

    dueDayOfMonth: {
      type: Number,
      default: 1,
      min: 1,
      max: 31,
    },

    status: {
      type: String,
      enum: ['active', 'paid_off'],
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

debtAccountSchema.index({ user: 1, status: 1 });

const DebtAccount = mongoose.model('DebtAccount', debtAccountSchema);

export default DebtAccount;
