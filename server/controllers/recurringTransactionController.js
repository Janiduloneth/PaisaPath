import mongoose from 'mongoose';
import RecurringTransaction from '../models/RecurringTransaction.js';
import BillSubscription from '../models/BillSubscription.js';
import { processDueRecurringTransactions } from '../services/recurringTransactionService.js';
import {
  estimateMonthlyAmount,
  findFirstOccurrenceOnOrAfter,
  getColomboTodayKey,
  getNextOccurrenceAfter,
} from '../utils/recurringDateUtils.js';
import { roundCurrency } from '../utils/currencyUtils.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import { execLean } from '../utils/queryHelpers.js';
import {
  HttpAbortError,
  TransactionNotSupportedError,
  runInMongoTransaction,
} from '../utils/mongoTransaction.js';
import {
  isPlainObject,
  isValidObjectId,
  parseDateKeyString,
  parseOptionalString,
  parsePositiveAmount,
  parseRecurringFrequency,
  parseRecurringTransactionType,
  parseRequiredString,
  RECURRING_STATUSES,
  RECURRING_TRANSACTION_TYPES,
} from '../utils/validation.js';

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const buildRecurringSummary = (rules) => {
  let activeCount = 0;
  let pausedCount = 0;
  let monthlyRecurringIncome = 0;
  let monthlyRecurringExpenses = 0;
  let totalGeneratedCount = 0;

  for (const rule of rules) {
    totalGeneratedCount += Number(rule.occurrenceCount) || 0;

    if (rule.status === 'active') {
      activeCount += 1;
      const monthlyEst = estimateMonthlyAmount(rule.amount, rule.frequency);
      if (rule.type === 'income') {
        monthlyRecurringIncome += monthlyEst;
      } else if (rule.type === 'expense') {
        monthlyRecurringExpenses += monthlyEst;
      }
    } else if (rule.status === 'paused') {
      pausedCount += 1;
    }
  }

  return {
    activeCount,
    pausedCount,
    monthlyRecurringIncome: roundCurrency(monthlyRecurringIncome),
    monthlyRecurringExpenses: roundCurrency(monthlyRecurringExpenses),
    totalGeneratedCount,
  };
};

// Create a recurring transaction schedule
export const createRecurringTransaction = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const {
      name,
      amount,
      category,
      type,
      frequency,
      startDate,
      endDate,
      description,
    } = req.body;

    const parsedName = parseRequiredString(name, 'Name', {
      minLength: 1,
      maxLength: 120,
    });
    if (parsedName.error) {
      return res.status(400).json({ success: false, message: parsedName.error });
    }

    const parsedAmount = parsePositiveAmount(amount, 'Amount', { min: 0.01 });
    if (parsedAmount.error) {
      return res.status(400).json({ success: false, message: parsedAmount.error });
    }
    parsedAmount.value = roundCurrency(parsedAmount.value);

    const parsedCategory = parseRequiredString(category, 'Category', {
      minLength: 1,
      maxLength: 80,
    });
    if (parsedCategory.error) {
      return res.status(400).json({ success: false, message: parsedCategory.error });
    }

    const parsedType = parseRecurringTransactionType(type);
    if (parsedType.error) {
      return res.status(400).json({ success: false, message: parsedType.error });
    }

    const parsedFrequency = parseRecurringFrequency(frequency);
    if (parsedFrequency.error) {
      return res.status(400).json({ success: false, message: parsedFrequency.error });
    }

    const parsedStartDate = parseDateKeyString(startDate, 'Start date', {
      allowNull: false,
    });
    if (parsedStartDate.error) {
      return res.status(400).json({ success: false, message: parsedStartDate.error });
    }

    const parsedEndDate = parseDateKeyString(endDate, 'End date', {
      allowNull: true,
    });
    if (parsedEndDate.error) {
      return res.status(400).json({ success: false, message: parsedEndDate.error });
    }

    if (parsedEndDate.value && parsedEndDate.value < parsedStartDate.value) {
      return res.status(400).json({
        success: false,
        message: 'End date cannot be earlier than start date.',
      });
    }

    const parsedDescription = parseOptionalString(description, 'Description', {
      maxLength: 500,
      defaultValue: '',
    });
    if (parsedDescription.error) {
      return res.status(400).json({
        success: false,
        message: parsedDescription.error,
      });
    }

    const created = await RecurringTransaction.create({
      user: req.user._id,
      name: parsedName.value,
      amount: parsedAmount.value,
      category: parsedCategory.value,
      type: parsedType.value,
      frequency: parsedFrequency.value,
      startDate: parsedStartDate.value,
      endDate: parsedEndDate.value,
      nextRunDate: parsedStartDate.value,
      lastGeneratedDate: null,
      occurrenceCount: 0,
      status: 'active',
      description: parsedDescription.value,
    });

    let generatedCount = 0;
    try {
      const syncResult = await processDueRecurringTransactions(req.user._id);
      generatedCount = syncResult.generatedCount;
    } catch (syncError) {
      console.error('RECURRING SYNC ERROR:', sanitizeLogMessage(syncError));
    }

    const refreshed =
      (await RecurringTransaction.findOne({
        _id: created._id,
        user: req.user._id,
      })) || created;

    return res.status(201).json({
      success: true,
      message: 'Recurring transaction created successfully',
      generatedCount,
      data: refreshed,
    });
  } catch (error) {
    console.error('CREATE RECURRING TRANSACTION ERROR:', sanitizeLogMessage(error));

    if (error?.name === 'ValidationError' || error?.name === 'CastError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid recurring transaction data.',
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Failed to create recurring transaction.',
    });
  }
};

// Get all recurring transactions (processing due occurrences first)
export const getRecurringTransactions = async (req, res) => {
  try {
    const query = { user: req.user._id };

    if (req.query?.status !== undefined && req.query.status !== '') {
      const normalized =
        typeof req.query.status === 'string'
          ? req.query.status.trim().toLowerCase()
          : '';
      if (!RECURRING_STATUSES.includes(normalized)) {
        return res.status(400).json({
          success: false,
          message: 'Status must be active, paused, cancelled, or completed.',
        });
      }
      query.status = normalized;
    }

    if (req.query?.type !== undefined && req.query.type !== '') {
      const normalized =
        typeof req.query.type === 'string'
          ? req.query.type.trim().toLowerCase()
          : '';
      if (!RECURRING_TRANSACTION_TYPES.includes(normalized)) {
        return res.status(400).json({
          success: false,
          message: 'Type must be income or expense.',
        });
      }
      query.type = normalized;
    }

    let generatedCount = 0;
    try {
      const syncResult = await processDueRecurringTransactions(req.user._id);
      generatedCount = syncResult.generatedCount;
    } catch (syncError) {
      console.error('RECURRING SYNC ERROR:', sanitizeLogMessage(syncError));
    }

    const rules = await execLean(
      RecurringTransaction.find(query).sort({
        createdAt: -1,
      })
    );

    const list = Array.isArray(rules) ? rules : [];
    const summary = buildRecurringSummary(list);

    return res.status(200).json({
      success: true,
      count: list.length,
      generatedCount,
      summary,
      data: list,
    });
  } catch (error) {
    console.error('GET RECURRING TRANSACTIONS ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve recurring transactions.',
    });
  }
};

// Get one recurring transaction by ID
export const getRecurringTransactionById = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid recurring transaction ID.',
      });
    }

    const rule = await execLean(
      RecurringTransaction.findOne({
        _id: req.params.id,
        user: req.user._id,
      })
    );

    if (!rule) {
      return res.status(404).json({
        success: false,
        message: 'Recurring transaction not found.',
      });
    }

    return res.status(200).json({
      success: true,
      data: rule,
    });
  } catch (error) {
    console.error('GET RECURRING TRANSACTION ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve recurring transaction.',
    });
  }
};

// Update a recurring transaction
export const updateRecurringTransaction = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid recurring transaction ID.',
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
      const parsed = parseRequiredString(req.body.name, 'Name', {
        minLength: 1,
        maxLength: 120,
      });
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.name = parsed.value;
    }

    if (hasOwn(req.body, 'amount')) {
      const parsed = parsePositiveAmount(req.body.amount, 'Amount', {
        min: 0.01,
      });
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.amount = roundCurrency(parsed.value);
    }

    if (hasOwn(req.body, 'category')) {
      const parsed = parseRequiredString(req.body.category, 'Category', {
        minLength: 1,
        maxLength: 80,
      });
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.category = parsed.value;
    }

    if (hasOwn(req.body, 'type')) {
      const parsed = parseRecurringTransactionType(req.body.type);
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.type = parsed.value;
    }

    if (hasOwn(req.body, 'frequency')) {
      const parsed = parseRecurringFrequency(req.body.frequency);
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.frequency = parsed.value;
    }

    if (hasOwn(req.body, 'startDate')) {
      const parsed = parseDateKeyString(req.body.startDate, 'Start date', {
        allowNull: false,
      });
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.startDate = parsed.value;
    }

    if (hasOwn(req.body, 'endDate')) {
      const parsed = parseDateKeyString(req.body.endDate, 'End date', {
        allowNull: true,
      });
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.endDate = parsed.value;
    }

    if (hasOwn(req.body, 'description')) {
      const parsed = parseOptionalString(req.body.description, 'Description', {
        maxLength: 500,
        defaultValue: '',
      });
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.description = parsed.value;
    }

    if (Object.keys(updateFields).length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No valid fields provided to update.',
      });
    }

    const existing = await RecurringTransaction.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!existing) {
      return res.status(404).json({
        success: false,
        message: 'Recurring transaction not found.',
      });
    }

    if (existing.status === 'cancelled') {
      return res.status(400).json({
        success: false,
        message: 'Cancelled recurring schedules cannot be edited.',
      });
    }

    const effectiveStart = updateFields.startDate ?? existing.startDate;
    const effectiveEnd = hasOwn(updateFields, 'endDate')
      ? updateFields.endDate
      : existing.endDate;
    const effectiveFrequency = updateFields.frequency ?? existing.frequency;

    if (effectiveEnd && effectiveEnd < effectiveStart) {
      return res.status(400).json({
        success: false,
        message: 'End date cannot be earlier than start date.',
      });
    }

    // Recompute nextRunDate if schedule dates or frequency changed
    if (
      hasOwn(updateFields, 'startDate') ||
      hasOwn(updateFields, 'endDate') ||
      hasOwn(updateFields, 'frequency')
    ) {
      let recomputedNext = existing.lastGeneratedDate
        ? getNextOccurrenceAfter(
            effectiveStart,
            effectiveFrequency,
            existing.lastGeneratedDate
          )
        : effectiveStart;

      if (!recomputedNext || (effectiveEnd && recomputedNext > effectiveEnd)) {
        updateFields.nextRunDate = null;
        updateFields.status = 'completed';
      } else {
        updateFields.nextRunDate = recomputedNext;
        if (existing.status === 'completed') {
          updateFields.status = 'active';
        }
      }
    }

    const updated = await RecurringTransaction.findOneAndUpdate(
      { _id: req.params.id, user: req.user._id, status: { $ne: 'cancelled' } },
      { $set: updateFields },
      { returnDocument: 'after', runValidators: true }
    );

    if (!updated) {
      return res.status(409).json({
        success: false,
        message: 'Recurring schedule status changed concurrently or was cancelled.',
      });
    }

    if (updated.status === 'active') {
      try {
        await processDueRecurringTransactions(req.user._id);
      } catch (syncError) {
        console.error('RECURRING SYNC ERROR:', sanitizeLogMessage(syncError));
      }
    }

    const refreshed =
      (await RecurringTransaction.findOne({
        _id: updated._id,
        user: req.user._id,
      })) || updated;

    return res.status(200).json({
      success: true,
      message: 'Recurring transaction updated successfully',
      data: refreshed,
    });
  } catch (error) {
    console.error('UPDATE RECURRING TRANSACTION ERROR:', sanitizeLogMessage(error));

    if (error?.name === 'ValidationError' || error?.name === 'CastError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid recurring transaction data.',
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Failed to update recurring transaction.',
    });
  }
};

// Pause an active recurring transaction
export const pauseRecurringTransaction = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid recurring transaction ID.',
      });
    }

    const existing = await RecurringTransaction.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!existing) {
      return res.status(404).json({
        success: false,
        message: 'Recurring transaction not found.',
      });
    }

    if (existing.status !== 'active') {
      return res.status(400).json({
        success: false,
        message: 'Only active recurring schedules can be paused.',
      });
    }

    const updated = await RecurringTransaction.findOneAndUpdate(
      { _id: req.params.id, user: req.user._id, status: 'active' },
      { $set: { status: 'paused' } },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return res.status(409).json({
        success: false,
        message: 'Recurring schedule status changed concurrently. Please refresh and try again.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Recurring transaction paused.',
      data: updated,
    });
  } catch (error) {
    console.error('PAUSE RECURRING TRANSACTION ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to pause recurring transaction.',
    });
  }
};

// Resume a paused recurring transaction (advancing nextRunDate safely to >= today in Asia/Colombo)
export const resumeRecurringTransaction = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid recurring transaction ID.',
      });
    }

    const existing = await RecurringTransaction.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!existing) {
      return res.status(404).json({
        success: false,
        message: 'Recurring transaction not found.',
      });
    }

    if (existing.status !== 'paused') {
      return res.status(400).json({
        success: false,
        message: 'Only paused recurring schedules can be resumed.',
      });
    }

    const todayKey = getColomboTodayKey(new Date());
    const minDateKey =
      existing.lastGeneratedDate && existing.lastGeneratedDate >= todayKey
        ? getNextOccurrenceAfter(
            existing.startDate,
            existing.frequency,
            existing.lastGeneratedDate
          )
        : todayKey;

    const nextCandidate = minDateKey
      ? findFirstOccurrenceOnOrAfter(
          existing.startDate,
          existing.frequency,
          minDateKey
        )
      : null;

    const nextRunDate =
      nextCandidate &&
      (!existing.endDate || nextCandidate.dateKey <= existing.endDate)
        ? nextCandidate.dateKey
        : null;

    const nextStatus = nextRunDate ? 'active' : 'completed';

    const updated = await RecurringTransaction.findOneAndUpdate(
      { _id: req.params.id, user: req.user._id, status: 'paused' },
      {
        $set: {
          status: nextStatus,
          nextRunDate,
        },
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return res.status(409).json({
        success: false,
        message: 'Recurring schedule status changed concurrently. Please refresh and try again.',
      });
    }

    let generatedCount = 0;
    if (nextStatus === 'active') {
      try {
        const syncResult = await processDueRecurringTransactions(req.user._id);
        generatedCount = syncResult.generatedCount;
      } catch (syncError) {
        console.error('RECURRING SYNC ERROR:', sanitizeLogMessage(syncError));
      }
    }

    const refreshed =
      (await RecurringTransaction.findOne({
        _id: updated._id,
        user: req.user._id,
      })) || updated;

    return res.status(200).json({
      success: true,
      message:
        nextStatus === 'completed'
          ? 'Recurring schedule end date has passed and is now completed.'
          : 'Recurring transaction resumed.',
      generatedCount,
      data: refreshed,
    });
  } catch (error) {
    console.error('RESUME RECURRING TRANSACTION ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to resume recurring transaction.',
    });
  }
};

// Cancel an active or paused recurring transaction permanently
export const cancelRecurringTransaction = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid recurring transaction ID.',
      });
    }

    const existing = await RecurringTransaction.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!existing) {
      return res.status(404).json({
        success: false,
        message: 'Recurring transaction not found.',
      });
    }

    if (existing.status === 'cancelled' || existing.status === 'completed') {
      return res.status(400).json({
        success: false,
        message: `Cannot cancel a ${existing.status} recurring schedule.`,
      });
    }

    const updated = await RecurringTransaction.findOneAndUpdate(
      { _id: req.params.id, user: req.user._id, status: existing.status },
      {
        $set: {
          status: 'cancelled',
          nextRunDate: null,
        },
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return res.status(409).json({
        success: false,
        message: 'Recurring schedule status changed concurrently. Please refresh and try again.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Recurring transaction cancelled.',
      data: updated,
    });
  } catch (error) {
    console.error('CANCEL RECURRING TRANSACTION ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to cancel recurring transaction.',
    });
  }
};

// Delete a recurring transaction schedule (transactional bill unlink; preserves already generated transactions)
export const deleteRecurringTransaction = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid recurring transaction ID.',
      });
    }

    const canUnlinkBills =
      mongoose.connection.readyState === 1 ||
      Object.prototype.hasOwnProperty.call(BillSubscription, 'updateMany');

    await runInMongoTransaction(async (session) => {
      const findOpts = session ? { session } : undefined;

      const deleted = await RecurringTransaction.findOneAndDelete(
        { _id: req.params.id, user: req.user._id },
        findOpts
      );

      if (!deleted) {
        throw new HttpAbortError(404, 'Recurring transaction not found.');
      }

      if (canUnlinkBills) {
        try {
          await BillSubscription.updateMany(
            { user: req.user._id, recurringRule: deleted._id },
            { $set: { recurringRule: null } },
            findOpts
          );
        } catch (unlinkError) {
          if (session) throw unlinkError;
          console.error(
            'RECURRING BILL UNLINK ERROR:',
            sanitizeLogMessage(unlinkError)
          );
        }
      }
    });

    return res.status(200).json({
      success: true,
      message: 'Recurring transaction deleted successfully',
    });
  } catch (error) {
    if (error instanceof HttpAbortError) {
      return res.status(error.status).json({
        success: false,
        message: error.message,
      });
    }
    if (error instanceof TransactionNotSupportedError) {
      console.error(
        'DELETE RECURRING TRANSACTION POLICY ERROR:',
        sanitizeLogMessage(error)
      );
      return res.status(503).json({
        success: false,
        message:
          'Transactional storage is currently unavailable. Recurring schedule was not deleted.',
      });
    }
    console.error('DELETE RECURRING TRANSACTION ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to delete recurring transaction.',
    });
  }
};

// Explicitly trigger due recurring transaction generation
export const triggerRecurringProcessing = async (req, res) => {
  try {
    const syncResult = await processDueRecurringTransactions(req.user._id);
    const rules = await execLean(
      RecurringTransaction.find({
        user: req.user._id,
      }).sort({ createdAt: -1 })
    );

    const list = Array.isArray(rules) ? rules : [];

    return res.status(200).json({
      success: true,
      message:
        syncResult.generatedCount > 0
          ? `Generated ${syncResult.generatedCount} due transaction(s).`
          : 'All recurring schedules are up to date.',
      generatedCount: syncResult.generatedCount,
      count: list.length,
      summary: buildRecurringSummary(list),
      data: list,
    });
  } catch (error) {
    console.error('PROCESS RECURRING TRANSACTIONS ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to process recurring transactions.',
    });
  }
};
