import DebtAccount from '../models/DebtAccount.js';
import Transaction from '../models/Transaction.js';
import { syncBudgetAlertsForUser } from '../services/budgetAlertService.js';
import {
  addDaysToDateKey,
  dateKeyToTransactionDate,
  getColomboTodayKey,
} from '../utils/recurringDateUtils.js';
import {
  isPlainObject,
  isValidObjectId,
  parseNonNegativeAmount,
  parseOptionalString,
  parsePositiveAmount,
  parseRequiredString,
} from '../utils/validation.js';

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const roundCurrency = (value) => Math.round(value * 100) / 100;
const toPlain = (doc) => (typeof doc?.toObject === 'function' ? doc.toObject() : doc);

const DEBT_TYPES = Object.freeze([
  'credit_card',
  'personal_loan',
  'student_loan',
  'mortgage',
  'auto_loan',
  'other',
]);

// Standard monthly-compounding amortization projection with transparent assumptions
export const calculateDebtPayoffProjection = (
  principalBalance,
  annualInterestRate,
  monthlyPayment,
  todayKey = getColomboTodayKey()
) => {
  let balance = roundCurrency(Number(principalBalance) || 0);
  const apr = Number(annualInterestRate) || 0;
  const payment = roundCurrency(Number(monthlyPayment) || 0);
  const monthlyRate = apr / 100 / 12;

  if (balance <= 0) {
    return {
      isPayable: true,
      monthsToPayoff: 0,
      estimatedPayoffDate: todayKey,
      totalInterest: 0,
      totalPaid: 0,
      warning: null,
      assumption:
        'Debt balance is already Rs. 0.',
    };
  }

  if (payment <= 0) {
    return {
      isPayable: false,
      monthsToPayoff: null,
      estimatedPayoffDate: null,
      totalInterest: null,
      totalPaid: null,
      warning:
        'Set a monthly payment above Rs. 0 to calculate a payoff timeline.',
      assumption: 'Assumes fixed monthly compounding at APR / 12.',
    };
  }

  const firstMonthInterest = roundCurrency(balance * monthlyRate);
  if (monthlyRate > 0 && payment <= firstMonthInterest) {
    return {
      isPayable: false,
      monthsToPayoff: null,
      estimatedPayoffDate: null,
      totalInterest: null,
      totalPaid: null,
      warning: `Monthly payment (Rs. ${payment.toLocaleString('en-US')}) does not exceed estimated monthly interest (Rs. ${firstMonthInterest.toLocaleString('en-US')}). Increase payment to reduce principal.`,
      assumption: 'Assumes fixed monthly compounding at APR / 12.',
    };
  }

  let months = 0;
  let totalInterest = 0;
  let totalPaid = 0;
  const MAX_MONTHS = 600; // 50-year cap

  while (balance > 0 && months < MAX_MONTHS) {
    months += 1;
    const interest = roundCurrency(balance * monthlyRate);
    const totalDue = roundCurrency(balance + interest);
    const actualPayment = Math.min(payment, totalDue);
    balance = roundCurrency(totalDue - actualPayment);
    totalInterest = roundCurrency(totalInterest + interest);
    totalPaid = roundCurrency(totalPaid + actualPayment);
  }

  if (balance > 0) {
    return {
      isPayable: false,
      monthsToPayoff: null,
      estimatedPayoffDate: null,
      totalInterest: null,
      totalPaid: null,
      warning: 'Estimated payoff exceeds 50 years at the current payment level.',
      assumption: 'Assumes fixed monthly compounding at APR / 12.',
    };
  }

  return {
    isPayable: true,
    monthsToPayoff: months,
    estimatedPayoffDate: addDaysToDateKey(todayKey, Math.ceil(months * 30.4375)),
    totalInterest,
    totalPaid,
    warning: null,
    assumption:
      'Projection assumes fixed monthly compounding (APR / 12), consistent monthly payments, and no new charges or fees.',
  };
};

const enrichDebt = (rawDoc, todayKey) => {
  const debt = toPlain(rawDoc);
  const monthlyPayment = roundCurrency(
    (Number(debt.minimumPayment) || 0) + (Number(debt.extraPayment) || 0)
  );
  const projection = calculateDebtPayoffProjection(
    debt.principalBalance,
    debt.interestRate,
    monthlyPayment,
    todayKey
  );

  return {
    ...debt,
    plannedMonthlyPayment: monthlyPayment,
    projection,
  };
};

const buildDebtSummary = (enrichedDebts) => {
  const active = enrichedDebts.filter((d) => d.status === 'active');
  const totalOutstanding = roundCurrency(
    active.reduce((sum, d) => sum + (Number(d.principalBalance) || 0), 0)
  );
  const totalMonthlyPayments = roundCurrency(
    active.reduce((sum, d) => sum + (Number(d.plannedMonthlyPayment) || 0), 0)
  );
  const weightedApr =
    totalOutstanding > 0
      ? Math.round(
          (active.reduce(
            (sum, d) =>
              sum +
              (Number(d.principalBalance) || 0) * (Number(d.interestRate) || 0),
            0
          ) /
            totalOutstanding) *
            100
        ) / 100
      : 0;

  const avalancheOrder = [...active]
    .sort((a, b) => Number(b.interestRate) - Number(a.interestRate))
    .map((d) => ({
      _id: d._id,
      name: d.name,
      interestRate: d.interestRate,
      principalBalance: d.principalBalance,
    }));

  const snowballOrder = [...active]
    .sort((a, b) => Number(a.principalBalance) - Number(b.principalBalance))
    .map((d) => ({
      _id: d._id,
      name: d.name,
      interestRate: d.interestRate,
      principalBalance: d.principalBalance,
    }));

  return {
    activeCount: active.length,
    paidOffCount: enrichedDebts.filter((d) => d.status === 'paid_off').length,
    totalOutstanding,
    totalMonthlyPayments,
    weightedAverageApr: weightedApr,
    avalancheOrder,
    snowballOrder,
  };
};

// POST /api/debts
export const createDebtAccount = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const {
      name,
      lender,
      debtType,
      principalBalance,
      interestRate,
      minimumPayment,
      extraPayment,
      dueDayOfMonth,
      notes,
    } = req.body;

    const parsedName = parseRequiredString(name, 'Debt name', {
      minLength: 1,
      maxLength: 120,
    });
    if (parsedName.error) {
      return res.status(400).json({ success: false, message: parsedName.error });
    }

    const parsedLender = parseOptionalString(lender, 'Lender', {
      maxLength: 120,
      defaultValue: '',
    });
    if (parsedLender.error) {
      return res.status(400).json({ success: false, message: parsedLender.error });
    }

    const normalizedType =
      typeof debtType === 'string' && debtType.trim()
        ? debtType.trim().toLowerCase()
        : 'other';
    if (!DEBT_TYPES.includes(normalizedType)) {
      return res.status(400).json({
        success: false,
        message:
          'Debt type must be credit_card, personal_loan, student_loan, mortgage, auto_loan, or other.',
      });
    }

    const parsedBalance = parsePositiveAmount(
      principalBalance,
      'Principal balance'
    );
    if (parsedBalance.error) {
      return res.status(400).json({ success: false, message: parsedBalance.error });
    }

    const parsedApr = parseNonNegativeAmount(interestRate ?? 0, 'Interest rate', {
      max: 100,
    });
    if (parsedApr.error) {
      return res.status(400).json({ success: false, message: parsedApr.error });
    }

    const parsedMinPayment = parseNonNegativeAmount(
      minimumPayment ?? 0,
      'Minimum payment'
    );
    if (parsedMinPayment.error) {
      return res.status(400).json({
        success: false,
        message: parsedMinPayment.error,
      });
    }

    const parsedExtraPayment = parseNonNegativeAmount(
      extraPayment ?? 0,
      'Extra payment'
    );
    if (parsedExtraPayment.error) {
      return res.status(400).json({
        success: false,
        message: parsedExtraPayment.error,
      });
    }

    const dueDay =
      dueDayOfMonth === undefined || dueDayOfMonth === '' || dueDayOfMonth === null
        ? 1
        : Number(dueDayOfMonth);
    if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) {
      return res.status(400).json({
        success: false,
        message: 'Due day of month must be an integer between 1 and 31.',
      });
    }

    const parsedNotes = parseOptionalString(notes, 'Notes', {
      maxLength: 500,
      defaultValue: '',
    });
    if (parsedNotes.error) {
      return res.status(400).json({ success: false, message: parsedNotes.error });
    }

    const created = await DebtAccount.create({
      user: req.user._id,
      name: parsedName.value,
      lender: parsedLender.value,
      debtType: normalizedType,
      principalBalance: parsedBalance.value,
      interestRate: parsedApr.value,
      minimumPayment: parsedMinPayment.value,
      extraPayment: parsedExtraPayment.value,
      dueDayOfMonth: dueDay,
      status: 'active',
      notes: parsedNotes.value,
    });

    return res.status(201).json({
      success: true,
      message: 'Debt account added successfully',
      data: enrichDebt(created, getColomboTodayKey()),
    });
  } catch (error) {
    console.error('CREATE DEBT ERROR:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Failed to create debt account.',
    });
  }
};

// GET /api/debts
export const getDebtAccounts = async (req, res) => {
  try {
    const rawDebts = await DebtAccount.find({ user: req.user._id }).sort({
      status: 1,
      interestRate: -1,
    });

    const todayKey = getColomboTodayKey();
    const enriched = (Array.isArray(rawDebts) ? rawDebts : []).map((d) =>
      enrichDebt(d, todayKey)
    );

    return res.status(200).json({
      success: true,
      count: enriched.length,
      summary: buildDebtSummary(enriched),
      data: enriched,
    });
  } catch (error) {
    console.error('GET DEBTS ERROR:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve debt accounts.',
    });
  }
};

// PUT /api/debts/:id
export const updateDebtAccount = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid debt account ID.',
      });
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const updateFields = {};

    if (hasOwn(req.body, 'name')) {
      const parsed = parseRequiredString(req.body.name, 'Debt name', {
        minLength: 1,
        maxLength: 120,
      });
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.name = parsed.value;
    }

    if (hasOwn(req.body, 'lender')) {
      const parsed = parseOptionalString(req.body.lender, 'Lender', {
        maxLength: 120,
        defaultValue: '',
      });
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.lender = parsed.value;
    }

    if (hasOwn(req.body, 'debtType')) {
      const normalized =
        typeof req.body.debtType === 'string'
          ? req.body.debtType.trim().toLowerCase()
          : '';
      if (!DEBT_TYPES.includes(normalized)) {
        return res.status(400).json({
          success: false,
          message:
            'Debt type must be credit_card, personal_loan, student_loan, mortgage, auto_loan, or other.',
        });
      }
      updateFields.debtType = normalized;
    }

    if (hasOwn(req.body, 'principalBalance')) {
      const parsed = parseNonNegativeAmount(
        req.body.principalBalance,
        'Principal balance'
      );
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.principalBalance = parsed.value;
      updateFields.status = parsed.value === 0 ? 'paid_off' : 'active';
    }

    if (hasOwn(req.body, 'interestRate')) {
      const parsed = parseNonNegativeAmount(
        req.body.interestRate,
        'Interest rate',
        { max: 100 }
      );
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.interestRate = parsed.value;
    }

    if (hasOwn(req.body, 'minimumPayment')) {
      const parsed = parseNonNegativeAmount(
        req.body.minimumPayment,
        'Minimum payment'
      );
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.minimumPayment = parsed.value;
    }

    if (hasOwn(req.body, 'extraPayment')) {
      const parsed = parseNonNegativeAmount(
        req.body.extraPayment,
        'Extra payment'
      );
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.extraPayment = parsed.value;
    }

    if (hasOwn(req.body, 'dueDayOfMonth')) {
      if (req.body.dueDayOfMonth === null || req.body.dueDayOfMonth === '') {
        updateFields.dueDayOfMonth = null;
      } else {
        const day = Number(req.body.dueDayOfMonth);
        if (!Number.isInteger(day) || day < 1 || day > 31) {
          return res.status(400).json({
            success: false,
            message: 'Due day of month must be an integer between 1 and 31.',
          });
        }
        updateFields.dueDayOfMonth = day;
      }
    }

    if (hasOwn(req.body, 'notes')) {
      const parsed = parseOptionalString(req.body.notes, 'Notes', {
        maxLength: 500,
        defaultValue: '',
      });
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.notes = parsed.value;
    }

    if (Object.keys(updateFields).length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No valid fields provided to update.',
      });
    }

    const updated = await DebtAccount.findOneAndUpdate(
      { _id: req.params.id, user: req.user._id },
      { $set: updateFields },
      { new: true, runValidators: true }
    );

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: 'Debt account not found.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Debt account updated successfully',
      data: enrichDebt(updated, getColomboTodayKey()),
    });
  } catch (error) {
    console.error('UPDATE DEBT ERROR:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Failed to update debt account.',
    });
  }
};

// PATCH /api/debts/:id/payment — record a user-confirmed debt repayment
export const recordDebtPayment = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid debt account ID.',
      });
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const parsedAmount = parsePositiveAmount(req.body.amount, 'Payment amount');
    if (parsedAmount.error) {
      return res.status(400).json({
        success: false,
        message: parsedAmount.error,
      });
    }

    const debt = await DebtAccount.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!debt) {
      return res.status(404).json({
        success: false,
        message: 'Debt account not found.',
      });
    }

    const currentBalance = roundCurrency(Number(debt.principalBalance) || 0);
    if (currentBalance <= 0) {
      return res.status(400).json({
        success: false,
        message: 'This debt account is already paid off.',
      });
    }

    const applied = roundCurrency(Math.min(parsedAmount.value, currentBalance));
    const newBalance = roundCurrency(Math.max(0, currentBalance - applied));
    const todayKey = getColomboTodayKey();

    const updated = await DebtAccount.findOneAndUpdate(
      { _id: debt._id, user: req.user._id },
      {
        $set: {
          principalBalance: newBalance,
          status: newBalance === 0 ? 'paid_off' : 'active',
        },
      },
      { new: true }
    );

    const recordTransaction = req.body.recordTransaction !== false;
    let createdTransaction = null;
    if (recordTransaction) {
      createdTransaction = await Transaction.create({
        user: req.user._id,
        name: `${debt.name} Payment`,
        amount: applied,
        category: 'Debt Repayment',
        type: 'expense',
        date: dateKeyToTransactionDate(todayKey),
        description: debt.lender ? `Paid to ${debt.lender}` : 'Debt repayment',
      });

      try {
        await syncBudgetAlertsForUser(req.user._id);
      } catch (syncError) {
        console.error('DEBT PAYMENT ALERT SYNC ERROR:', syncError.message);
      }
    }

    return res.status(200).json({
      success: true,
      message:
        newBalance === 0
          ? `Payment recorded—"${debt.name}" is now paid off!`
          : `Payment of Rs. ${applied.toLocaleString('en-US')} recorded.`,
      appliedAmount: applied,
      transaction: createdTransaction,
      data: enrichDebt(updated, todayKey),
    });
  } catch (error) {
    console.error('RECORD DEBT PAYMENT ERROR:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Failed to record debt payment.',
    });
  }
};

// DELETE /api/debts/:id
export const deleteDebtAccount = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid debt account ID.',
      });
    }

    const deleted = await DebtAccount.findOneAndDelete({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: 'Debt account not found.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Debt account deleted successfully',
    });
  } catch (error) {
    console.error('DELETE DEBT ERROR:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Failed to delete debt account.',
    });
  }
};
