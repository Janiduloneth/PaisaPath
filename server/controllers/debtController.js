import mongoose from 'mongoose';
import DebtAccount from '../models/DebtAccount.js';
import Transaction from '../models/Transaction.js';
import { syncBudgetAlertsForUser } from '../services/budgetAlertService.js';
import { safeRefreshTodaySnapshot } from './netWorthController.js';
import {
  dateKeyToTransactionDate,
  getColomboTodayKey,
  getOccurrenceDateKey,
} from '../utils/recurringDateUtils.js';
import { roundCurrency, roundDecimal } from '../utils/currencyUtils.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import { execLean } from '../utils/queryHelpers.js';
import {
  HttpAbortError,
  TransactionNotSupportedError,
  parseIdempotencyKey,
  runInMongoTransaction,
} from '../utils/mongoTransaction.js';
import {
  isPlainObject,
  isValidObjectId,
  parseDueDayOfMonth,
  parseNonNegativeAmount,
  parseOptionalString,
  parsePositiveAmount,
  parseRequiredString,
} from '../utils/validation.js';

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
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
    estimatedPayoffDate: getOccurrenceDateKey(todayKey, 'monthly', months),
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
      ? roundDecimal(
          active.reduce(
            (sum, d) =>
              sum +
              (Number(d.principalBalance) || 0) * (Number(d.interestRate) || 0),
            0
          ) / totalOutstanding,
          2
        )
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
      'Principal balance',
      { min: 0.01 }
    );
    if (parsedBalance.error) {
      return res.status(400).json({ success: false, message: parsedBalance.error });
    }
    parsedBalance.value = roundCurrency(parsedBalance.value);

    const parsedApr = parseNonNegativeAmount(interestRate ?? 0, 'Interest rate', {
      max: 100,
    });
    if (parsedApr.error) {
      return res.status(400).json({ success: false, message: parsedApr.error });
    }
    parsedApr.value = roundDecimal(parsedApr.value, 4);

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
    parsedMinPayment.value = roundCurrency(parsedMinPayment.value);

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
    parsedExtraPayment.value = roundCurrency(parsedExtraPayment.value);

    const parsedDueDay = parseDueDayOfMonth(dueDayOfMonth, {
      defaultValue: 1,
      allowNull: false,
    });
    if (parsedDueDay.error) {
      return res.status(400).json({
        success: false,
        message: parsedDueDay.error,
      });
    }
    const dueDay = parsedDueDay.value;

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

    await safeRefreshTodaySnapshot(req.user._id);

    return res.status(201).json({
      success: true,
      message: 'Debt account added successfully',
      data: enrichDebt(created, getColomboTodayKey()),
    });
  } catch (error) {
    if (error?.name === 'ValidationError' || error?.name === 'CastError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid debt account data.',
      });
    }
    console.error('CREATE DEBT ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to create debt account.',
    });
  }
};

// GET /api/debts
export const getDebtAccounts = async (req, res) => {
  try {
    const rawDebts = await execLean(
      DebtAccount.find({ user: req.user._id }).sort({
        status: 1,
        interestRate: -1,
      })
    );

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
    console.error('GET DEBTS ERROR:', sanitizeLogMessage(error));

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
      const roundedBalance = roundCurrency(parsed.value);
      updateFields.principalBalance = roundedBalance;
      updateFields.status = roundedBalance === 0 ? 'paid_off' : 'active';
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
      updateFields.interestRate = roundDecimal(parsed.value, 4);
    }

    if (hasOwn(req.body, 'minimumPayment')) {
      const parsed = parseNonNegativeAmount(
        req.body.minimumPayment,
        'Minimum payment'
      );
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.minimumPayment = roundCurrency(parsed.value);
    }

    if (hasOwn(req.body, 'extraPayment')) {
      const parsed = parseNonNegativeAmount(
        req.body.extraPayment,
        'Extra payment'
      );
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.extraPayment = roundCurrency(parsed.value);
    }

    if (hasOwn(req.body, 'dueDayOfMonth')) {
      const parsedDueDay = parseDueDayOfMonth(req.body.dueDayOfMonth, {
        defaultValue: null,
        allowNull: true,
      });
      if (parsedDueDay.error) {
        return res.status(400).json({
          success: false,
          message: parsedDueDay.error,
        });
      }
      updateFields.dueDayOfMonth = parsedDueDay.value;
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
      { returnDocument: 'after', runValidators: true }
    );

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: 'Debt account not found.',
      });
    }

    await safeRefreshTodaySnapshot(req.user._id);

    return res.status(200).json({
      success: true,
      message: 'Debt account updated successfully',
      data: enrichDebt(updated, getColomboTodayKey()),
    });
  } catch (error) {
    if (error?.name === 'ValidationError' || error?.name === 'CastError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid debt account data.',
      });
    }
    console.error('UPDATE DEBT ERROR:', sanitizeLogMessage(error));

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

    const parsedAmount = parsePositiveAmount(req.body.amount, 'Payment amount', {
      min: 0.01,
    });
    if (parsedAmount.error) {
      return res.status(400).json({
        success: false,
        message: parsedAmount.error,
      });
    }
    const normalizedPaymentAmount = roundCurrency(parsedAmount.value);
    if (normalizedPaymentAmount < 0.01) {
      return res.status(400).json({
        success: false,
        message: 'Payment amount must be at least 0.01.',
      });
    }

    const parsedIdempotency = parseIdempotencyKey(req);
    if (parsedIdempotency.error) {
      return res.status(400).json({
        success: false,
        message: parsedIdempotency.error,
      });
    }
    const idempotencyKey = parsedIdempotency.value;
    const debtPaymentKey = idempotencyKey ? `idem:${idempotencyKey}` : null;
    const recordTransaction = req.body.recordTransaction !== false;
    if (idempotencyKey && !recordTransaction) {
      return res.status(400).json({
        success: false,
        message:
          'Idempotency-Key requires recordTransaction to be enabled so duplicate payments can be persisted and verified.',
      });
    }
    const todayKey = getColomboTodayKey();

    const canQueryTx =
      mongoose.connection.readyState === 1 ||
      Transaction.findOne !== mongoose.Model.findOne;

    const { result, atomic, executionMode } = await runInMongoTransaction(
      async (session) => {
        const findOpts = session ? { session } : undefined;
        const updateOpts = session ? { returnDocument: 'after', session } : { returnDocument: 'after' };

        if (debtPaymentKey && recordTransaction && canQueryTx) {
          const existingTx = await Transaction.findOne(
            {
              user: req.user._id,
              debtAccount: req.params.id,
              debtPaymentKey,
            },
            null,
            findOpts
          );
          if (existingTx) {
            throw new HttpAbortError(
              409,
              'This debt payment has already been recorded.',
              { duplicate: true, transaction: existingTx }
            );
          }
        }

        const debt = await DebtAccount.findOne(
          { _id: req.params.id, user: req.user._id },
          null,
          findOpts
        );

        if (!debt) {
          throw new HttpAbortError(404, 'Debt account not found.');
        }

        const currentBalance = roundCurrency(Number(debt.principalBalance) || 0);
        if (currentBalance <= 0) {
          throw new HttpAbortError(400, 'This debt account is already paid off.');
        }

        const applied = roundCurrency(
          Math.min(normalizedPaymentAmount, currentBalance)
        );
        if (applied < 0.01) {
          throw new HttpAbortError(
            400,
            'Payment amount must be at least 0.01 after rounding.'
          );
        }
        const newBalance = roundCurrency(Math.max(0, currentBalance - applied));

        const updated = await DebtAccount.findOneAndUpdate(
          {
            _id: debt._id,
            user: req.user._id,
            principalBalance: debt.principalBalance,
          },
          {
            $set: {
              principalBalance: newBalance,
              status: newBalance === 0 ? 'paid_off' : 'active',
            },
          },
          updateOpts
        );

        if (!updated) {
          throw new HttpAbortError(
            409,
            'Debt balance changed concurrently. Please retry the payment.'
          );
        }

        let createdTransaction = null;
        if (recordTransaction) {
          const txPayload = {
            user: req.user._id,
            name: `${debt.name} Payment`,
            amount: applied,
            category: 'Debt Repayment',
            type: 'expense',
            date: dateKeyToTransactionDate(todayKey),
            description: debt.lender ? `Paid to ${debt.lender}` : 'Debt repayment',
            debtAccount: debt._id,
            ...(debtPaymentKey ? { debtPaymentKey } : {}),
          };

          try {
            createdTransaction = session
              ? (await Transaction.create([txPayload], { session }))[0]
              : await Transaction.create(txPayload);
          } catch (txCreateError) {
            if (!session) {
              try {
                const rolledBack = await DebtAccount.findOneAndUpdate(
                  {
                    _id: debt._id,
                    user: req.user._id,
                    principalBalance: newBalance,
                  },
                  {
                    $set: {
                      principalBalance: debt.principalBalance,
                      status: debt.status,
                    },
                  },
                  { returnDocument: 'after' }
                );
                if (!rolledBack) {
                  console.warn(
                    'DEBT PAYMENT ROLLBACK RECONCILIATION WARNING:',
                    sanitizeLogMessage(
                      `Debt ${debt._id} balance changed concurrently before rollback; original balance was not overwritten.`
                    )
                  );
                }
              } catch (rollbackError) {
                console.error(
                  'DEBT PAYMENT ROLLBACK ERROR:',
                  sanitizeLogMessage(rollbackError)
                );
              }
            }
            throw txCreateError;
          }
        }

        return { debt, updated, applied, newBalance, createdTransaction };
      }
    );

    if (recordTransaction) {
      try {
        await syncBudgetAlertsForUser(req.user._id);
      } catch (syncError) {
        console.error(
          'DEBT PAYMENT ALERT SYNC ERROR:',
          sanitizeLogMessage(syncError)
        );
      }
    }

    await safeRefreshTodaySnapshot(req.user._id);

    return res.status(200).json({
      success: true,
      message:
        result.newBalance === 0
          ? `Payment recorded—"${result.debt.name}" is now paid off!`
          : `Payment of Rs. ${result.applied.toLocaleString('en-US')} recorded.`,
      appliedAmount: result.applied,
      transaction: result.createdTransaction,
      data: enrichDebt(result.updated, todayKey),
      meta: { atomic, executionMode },
    });
  } catch (error) {
    if (error instanceof HttpAbortError) {
      return res.status(error.status).json({
        success: false,
        message: error.message,
        ...error.extra,
      });
    }
    if (error instanceof TransactionNotSupportedError) {
      console.error(
        'DEBT PAYMENT TRANSACTION POLICY ERROR:',
        sanitizeLogMessage(error)
      );
      return res.status(503).json({
        success: false,
        message:
          'Transactional storage is currently unavailable. Debt payment was not applied.',
      });
    }
    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        duplicate: true,
        message: 'This debt payment has already been recorded.',
      });
    }
    console.error('RECORD DEBT PAYMENT ERROR:', sanitizeLogMessage(error));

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

    await safeRefreshTodaySnapshot(req.user._id);

    return res.status(200).json({
      success: true,
      message: 'Debt account deleted successfully',
    });
  } catch (error) {
    console.error('DELETE DEBT ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to delete debt account.',
    });
  }
};
