import mongoose from 'mongoose';
import BillSubscription from '../models/BillSubscription.js';
import RecurringTransaction from '../models/RecurringTransaction.js';
import Transaction from '../models/Transaction.js';
import { syncBudgetAlertsForUser } from '../services/budgetAlertService.js';
import {
  addDaysToDateKey,
  dateKeyToTransactionDate,
  formatDateKey,
  getColomboTodayKey,
  getNextOccurrenceAfter,
  parseDateKey,
} from '../utils/recurringDateUtils.js';
import { roundCurrency } from '../utils/currencyUtils.js';
import { sanitizeMongoMessage } from '../config/db.js';
import { execLean } from '../utils/queryHelpers.js';
import {
  HttpAbortError,
  TransactionNotSupportedError,
  parseIdempotencyKey,
  runInMongoTransaction,
} from '../utils/mongoTransaction.js';
import {
  BILL_KINDS,
  isPlainObject,
  isValidObjectId,
  parseBillKind,
  parseBillingFrequency,
  parseDateKeyString,
  parseOptionalString,
  parsePositiveAmount,
  parseReminderDays,
  parseRequiredString,
} from '../utils/validation.js';

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const toPlain = (doc) => (typeof doc?.toObject === 'function' ? doc.toObject() : doc);

const BILL_STATUS_FILTERS = Object.freeze(['all', 'unpaid', 'paid', 'overdue', 'due_soon']);

export const computeDaysBetweenKeys = (fromKey, toKey) => {
  const from = parseDateKey(fromKey);
  const to = parseDateKey(toKey);
  if (!from || !to) return 0;

  const fromMs = Date.UTC(from.year, from.month - 1, from.day);
  const toMs = Date.UTC(to.year, to.month - 1, to.day);
  return Math.round((toMs - fromMs) / (24 * 60 * 60 * 1000));
};

// Advance a recurring bill/subscription due date cleanly in Asia/Colombo preserving month-end / leap-day anchors
export const computeNextBillingDueDate = (
  anchorStartDate,
  currentDueDate,
  billingFrequency
) => {
  if (billingFrequency === 'one_time') return null;

  if (billingFrequency === 'quarterly') {
    const anchor = parseDateKey(anchorStartDate || currentDueDate);
    const current = parseDateKey(currentDueDate);
    if (!anchor || !current) return null;

    let totalMonths = current.year * 12 + (current.month - 1) + 3;
    const targetYear = Math.floor(totalMonths / 12);
    const targetMonth = (totalMonths % 12) + 1;
    const maxDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
    const clampedDay = Math.min(anchor.day, maxDay);
    return formatDateKey(targetYear, targetMonth, clampedDay);
  }

  return (
    getNextOccurrenceAfter(
      anchorStartDate || currentDueDate,
      billingFrequency,
      currentDueDate
    ) || addDaysToDateKey(currentDueDate, 30)
  );
};

export const estimateMonthlyBillingCost = (amount, billingFrequency) => {
  const value = Number(amount) || 0;
  if (value <= 0) return 0;

  switch (billingFrequency) {
    case 'weekly':
      return roundCurrency(value * (52 / 12));
    case 'monthly':
      return roundCurrency(value);
    case 'quarterly':
      return roundCurrency(value / 3);
    case 'yearly':
      return roundCurrency(value / 12);
    default:
      return 0;
  }
};

export const estimateYearlyBillingCost = (amount, billingFrequency) => {
  const value = Number(amount) || 0;
  if (value <= 0) return 0;

  switch (billingFrequency) {
    case 'weekly':
      return roundCurrency(value * 52);
    case 'monthly':
      return roundCurrency(value * 12);
    case 'quarterly':
      return roundCurrency(value * 4);
    case 'yearly':
      return roundCurrency(value);
    default:
      return 0;
  }
};

const enrichBillItem = (rawDoc, todayKey) => {
  const bill = toPlain(rawDoc);
  const daysUntilDue = computeDaysBetweenKeys(todayKey, bill.dueDate);
  const isPaid = bill.status === 'paid';
  const isOverdue = !isPaid && bill.dueDate < todayKey;
  const reminderWindow = Number(bill.reminderDaysBefore ?? 3);
  const isDueSoon = !isPaid && !isOverdue && daysUntilDue <= reminderWindow;

  const effectiveStatus = isPaid
    ? 'paid'
    : isOverdue
      ? 'overdue'
      : 'unpaid';

  return {
    ...bill,
    effectiveStatus,
    isOverdue,
    isDueSoon,
    daysUntilDue,
    monthlyEquivalent: estimateMonthlyBillingCost(
      bill.amount,
      bill.billingFrequency
    ),
    yearlyEquivalent: estimateYearlyBillingCost(
      bill.amount,
      bill.billingFrequency
    ),
  };
};

const buildBillsSummary = (enrichedBills) => {
  let billsCount = 0;
  let subscriptionsCount = 0;
  let overdueCount = 0;
  let dueSoonCount = 0;
  let unpaidCount = 0;
  let paidCount = 0;
  let monthlySubscriptionCost = 0;
  let yearlySubscriptionCost = 0;
  let monthlyBillsCost = 0;
  let upcomingDueTotal = 0;
  const upcomingReminders = [];

  for (const item of enrichedBills) {
    if (item.kind === 'subscription') {
      subscriptionsCount += 1;
      if (item.effectiveStatus !== 'paid' || item.billingFrequency !== 'one_time') {
        monthlySubscriptionCost += item.monthlyEquivalent;
        yearlySubscriptionCost += item.yearlyEquivalent;
      }
    } else {
      billsCount += 1;
      if (item.effectiveStatus !== 'paid' || item.billingFrequency !== 'one_time') {
        monthlyBillsCost += item.monthlyEquivalent;
      }
    }

    if (item.effectiveStatus === 'paid') {
      paidCount += 1;
    } else {
      unpaidCount += 1;
      if (item.isOverdue) {
        overdueCount += 1;
        upcomingDueTotal += Number(item.amount) || 0;
        upcomingReminders.push({
          _id: item._id,
          name: item.name,
          kind: item.kind,
          amount: item.amount,
          dueDate: item.dueDate,
          daysUntilDue: item.daysUntilDue,
          urgency: 'overdue',
          message: `${item.name} was due on ${item.dueDate} (${Math.abs(item.daysUntilDue)} day${Math.abs(item.daysUntilDue) === 1 ? '' : 's'} ago).`,
        });
      } else if (item.isDueSoon) {
        dueSoonCount += 1;
        upcomingDueTotal += Number(item.amount) || 0;
        upcomingReminders.push({
          _id: item._id,
          name: item.name,
          kind: item.kind,
          amount: item.amount,
          dueDate: item.dueDate,
          daysUntilDue: item.daysUntilDue,
          urgency: 'due_soon',
          message:
            item.daysUntilDue === 0
              ? `${item.name} is due today.`
              : `${item.name} is due in ${item.daysUntilDue} day${item.daysUntilDue === 1 ? '' : 's'} (${item.dueDate}).`,
        });
      }
    }
  }

  upcomingReminders.sort((a, b) => a.daysUntilDue - b.daysUntilDue);

  return {
    totalCount: enrichedBills.length,
    billsCount,
    subscriptionsCount,
    overdueCount,
    dueSoonCount,
    unpaidCount,
    paidCount,
    monthlySubscriptionCost: roundCurrency(monthlySubscriptionCost),
    yearlySubscriptionCost: roundCurrency(yearlySubscriptionCost),
    monthlyBillsCost: roundCurrency(monthlyBillsCost),
    upcomingDueTotal: roundCurrency(upcomingDueTotal),
    upcomingReminders,
  };
};

// Create a bill or subscription
export const createBill = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const {
      name,
      kind,
      provider,
      amount,
      category,
      billingFrequency,
      dueDate,
      reminderDaysBefore,
      notes,
      linkRecurring,
    } = req.body;

    const parsedName = parseRequiredString(name, 'Name', {
      minLength: 1,
      maxLength: 120,
    });
    if (parsedName.error) {
      return res.status(400).json({ success: false, message: parsedName.error });
    }

    const parsedKind = parseBillKind(kind || 'bill');
    if (parsedKind.error) {
      return res.status(400).json({ success: false, message: parsedKind.error });
    }

    const parsedProvider = parseOptionalString(provider, 'Provider', {
      maxLength: 120,
      defaultValue: '',
    });
    if (parsedProvider.error) {
      return res.status(400).json({
        success: false,
        message: parsedProvider.error,
      });
    }

    const parsedAmount = parsePositiveAmount(amount, 'Amount', { min: 0.01 });
    if (parsedAmount.error) {
      return res.status(400).json({ success: false, message: parsedAmount.error });
    }
    parsedAmount.value = roundCurrency(parsedAmount.value);

    const parsedCategory = parseRequiredString(
      category || (parsedKind.value === 'subscription' ? 'Subscriptions' : 'Bills'),
      'Category',
      { minLength: 1, maxLength: 80 }
    );
    if (parsedCategory.error) {
      return res.status(400).json({
        success: false,
        message: parsedCategory.error,
      });
    }

    const parsedFrequency = parseBillingFrequency(
      billingFrequency || 'monthly'
    );
    if (parsedFrequency.error) {
      return res.status(400).json({
        success: false,
        message: parsedFrequency.error,
      });
    }

    const parsedDueDate = parseDateKeyString(dueDate, 'Due date', {
      allowNull: false,
    });
    if (parsedDueDate.error) {
      return res.status(400).json({
        success: false,
        message: parsedDueDate.error,
      });
    }

    const parsedReminderDays = parseReminderDays(reminderDaysBefore, {
      defaultValue: 3,
    });
    if (parsedReminderDays.error) {
      return res.status(400).json({
        success: false,
        message: parsedReminderDays.error,
      });
    }

    const parsedNotes = parseOptionalString(notes, 'Notes', {
      maxLength: 500,
      defaultValue: '',
    });
    if (parsedNotes.error) {
      return res.status(400).json({
        success: false,
        message: parsedNotes.error,
      });
    }

    // Optional recurring payment integration for weekly/monthly/yearly bills & subscriptions
    const shouldLinkRecurring =
      linkRecurring === true &&
      ['weekly', 'monthly', 'yearly'].includes(parsedFrequency.value);

    let created;
    if (shouldLinkRecurring) {
      const { result } = await runInMongoTransaction(async (session) => {
        const recurringPayload = {
          user: req.user._id,
          name: parsedName.value,
          amount: parsedAmount.value,
          category: parsedCategory.value,
          type: 'expense',
          frequency: parsedFrequency.value,
          startDate: parsedDueDate.value,
          endDate: null,
          nextRunDate: parsedDueDate.value,
          lastGeneratedDate: null,
          occurrenceCount: 0,
          status: 'active',
          description:
            parsedNotes.value ||
            `Linked ${parsedKind.value}${parsedProvider.value ? ` (${parsedProvider.value})` : ''}`,
        };

        const recurringDoc = session
          ? (await RecurringTransaction.create([recurringPayload], { session }))[0]
          : await RecurringTransaction.create(recurringPayload);

        const billPayload = {
          user: req.user._id,
          name: parsedName.value,
          kind: parsedKind.value,
          provider: parsedProvider.value,
          amount: parsedAmount.value,
          category: parsedCategory.value,
          billingFrequency: parsedFrequency.value,
          dueDate: parsedDueDate.value,
          anchorStartDate: parsedDueDate.value,
          reminderDaysBefore: parsedReminderDays.value,
          status: 'unpaid',
          lastPaidDate: null,
          paidCount: 0,
          recurringRule: recurringDoc._id,
          notes: parsedNotes.value,
        };

        try {
          return session
            ? (await BillSubscription.create([billPayload], { session }))[0]
            : await BillSubscription.create(billPayload);
        } catch (billCreateError) {
          if (!session) {
            try {
              await RecurringTransaction.findOneAndDelete({
                _id: recurringDoc._id,
                user: req.user._id,
              });
            } catch (cleanupErr) {
              console.error(
                'ORPHAN RECURRING CLEANUP ERROR:',
                sanitizeMongoMessage(cleanupErr?.message)
              );
            }
          }
          throw billCreateError;
        }
      });
      created = result;
    } else {
      created = await BillSubscription.create({
        user: req.user._id,
        name: parsedName.value,
        kind: parsedKind.value,
        provider: parsedProvider.value,
        amount: parsedAmount.value,
        category: parsedCategory.value,
        billingFrequency: parsedFrequency.value,
        dueDate: parsedDueDate.value,
        anchorStartDate: parsedDueDate.value,
        reminderDaysBefore: parsedReminderDays.value,
        status: 'unpaid',
        lastPaidDate: null,
        paidCount: 0,
        recurringRule: null,
        notes: parsedNotes.value,
      });
    }

    const todayKey = getColomboTodayKey();

    return res.status(201).json({
      success: true,
      message: `${parsedKind.value === 'subscription' ? 'Subscription' : 'Bill'} created successfully`,
      data: enrichBillItem(created, todayKey),
    });
  } catch (error) {
    if (error instanceof TransactionNotSupportedError) {
      console.error(
        'CREATE BILL TRANSACTION POLICY ERROR:',
        sanitizeMongoMessage(error.message)
      );
      return res.status(503).json({
        success: false,
        message:
          'Transactional storage is currently unavailable. Linked recurring bill was not created.',
      });
    }
    if (error?.name === 'ValidationError' || error?.name === 'CastError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid bill or subscription data.',
      });
    }
    console.error('CREATE BILL ERROR:', sanitizeMongoMessage(error?.message));

    return res.status(500).json({
      success: false,
      message: 'Failed to create bill or subscription.',
    });
  }
};

// Get all bills and subscriptions with live overdue/due-soon calculation & cost summaries
export const getBills = async (req, res) => {
  try {
    const query = { user: req.user._id };

    if (req.query?.kind !== undefined && req.query.kind !== '') {
      const normalizedKind =
        typeof req.query.kind === 'string'
          ? req.query.kind.trim().toLowerCase()
          : '';
      if (!BILL_KINDS.includes(normalizedKind)) {
        return res.status(400).json({
          success: false,
          message: 'Kind must be bill or subscription.',
        });
      }
      query.kind = normalizedKind;
    }

    let statusFilter = 'all';
    if (req.query?.status !== undefined && req.query.status !== '') {
      const normalizedStatus =
        typeof req.query.status === 'string'
          ? req.query.status.trim().toLowerCase()
          : '';
      if (!BILL_STATUS_FILTERS.includes(normalizedStatus)) {
        return res.status(400).json({
          success: false,
          message: 'Status filter must be all, unpaid, paid, overdue, or due_soon.',
        });
      }
      statusFilter = normalizedStatus;
    }

    const docs = await execLean(
      BillSubscription.find(query).sort({
        dueDate: 1,
        createdAt: -1,
      })
    );

    const todayKey = getColomboTodayKey();
    const allEnriched = (Array.isArray(docs) ? docs : []).map((doc) =>
      enrichBillItem(doc, todayKey)
    );

    const summary = buildBillsSummary(allEnriched);

    const filtered =
      statusFilter === 'all'
        ? allEnriched
        : statusFilter === 'overdue'
          ? allEnriched.filter((item) => item.isOverdue)
          : statusFilter === 'due_soon'
            ? allEnriched.filter((item) => item.isDueSoon)
            : allEnriched.filter((item) => item.effectiveStatus === statusFilter);

    return res.status(200).json({
      success: true,
      count: filtered.length,
      summary,
      data: filtered,
    });
  } catch (error) {
    console.error('GET BILLS ERROR:', sanitizeMongoMessage(error?.message));

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve bills and subscriptions.',
    });
  }
};

// Get one bill or subscription
export const getBillById = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid bill ID.',
      });
    }

    const bill = await execLean(
      BillSubscription.findOne({
        _id: req.params.id,
        user: req.user._id,
      })
    );

    if (!bill) {
      return res.status(404).json({
        success: false,
        message: 'Bill or subscription not found.',
      });
    }

    return res.status(200).json({
      success: true,
      data: enrichBillItem(bill, getColomboTodayKey()),
    });
  } catch (error) {
    console.error('GET BILL ERROR:', sanitizeMongoMessage(error?.message));

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve bill or subscription.',
    });
  }
};

// Update a bill or subscription
export const updateBill = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid bill ID.',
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

    if (hasOwn(req.body, 'kind')) {
      const parsed = parseBillKind(req.body.kind);
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.kind = parsed.value;
    }

    if (hasOwn(req.body, 'provider')) {
      const parsed = parseOptionalString(req.body.provider, 'Provider', {
        maxLength: 120,
        defaultValue: '',
      });
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.provider = parsed.value;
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

    if (hasOwn(req.body, 'billingFrequency')) {
      const parsed = parseBillingFrequency(req.body.billingFrequency);
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.billingFrequency = parsed.value;
    }

    if (hasOwn(req.body, 'dueDate')) {
      const parsed = parseDateKeyString(req.body.dueDate, 'Due date', {
        allowNull: false,
      });
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.dueDate = parsed.value;
      updateFields.anchorStartDate = parsed.value;
    }

    if (hasOwn(req.body, 'reminderDaysBefore')) {
      const parsed = parseReminderDays(req.body.reminderDaysBefore);
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.reminderDaysBefore = parsed.value;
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

    const updated = await BillSubscription.findOneAndUpdate(
      { _id: req.params.id, user: req.user._id },
      { $set: updateFields },
      { returnDocument: 'after', runValidators: true }
    );

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: 'Bill or subscription not found.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Bill or subscription updated successfully',
      data: enrichBillItem(updated, getColomboTodayKey()),
    });
  } catch (error) {
    if (error?.name === 'ValidationError' || error?.name === 'CastError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid bill or subscription data.',
      });
    }
    console.error('UPDATE BILL ERROR:', sanitizeMongoMessage(error?.message));

    return res.status(500).json({
      success: false,
      message: 'Failed to update bill or subscription.',
    });
  }
};

// Mark a bill or subscription as paid:
// - Atomically updates bill status/dueDate and creates the expense transaction (when recordTransaction !== false)
//   inside a MongoDB multi-document transaction where supported, with explicit compensating rollback in standalone fallback.
// - Prevents double-clicks, concurrent cycle double-advances, and duplicate expense transactions.
export const markBillPaid = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid bill ID.',
      });
    }

    if (req.body !== undefined && !isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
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

    let expectedDueDate = null;
    if (req.body?.expectedDueDate !== undefined && req.body.expectedDueDate !== null) {
      const parsedExpected = parseDateKeyString(
        req.body.expectedDueDate,
        'Expected due date',
        { allowNull: false }
      );
      if (parsedExpected.error) {
        return res.status(400).json({
          success: false,
          message: parsedExpected.error,
        });
      }
      expectedDueDate = parsedExpected.value;
    }

    const recordTransaction = req.body?.recordTransaction !== false;
    if (idempotencyKey && !recordTransaction) {
      return res.status(400).json({
        success: false,
        message:
          'Idempotency-Key requires recordTransaction to be enabled so duplicate bill payments can be persisted and verified.',
      });
    }
    const todayKey = getColomboTodayKey();

    // Snapshot the target cycle BEFORE entering withTransaction so concurrent double-clicks
    // on recurring bills cannot retry onto the next billing cycle and double-pay.
    const initialBill = await BillSubscription.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!initialBill) {
      return res.status(404).json({
        success: false,
        message: 'Bill or subscription not found.',
      });
    }

    const billPaymentKey = idempotencyKey ? `idem:${idempotencyKey}` : null;
    const canQueryTx =
      mongoose.connection.readyState === 1 ||
      Transaction.findOne !== mongoose.Model.findOne;

    if (initialBill.billingFrequency === 'one_time' && initialBill.status === 'paid') {
      if (billPaymentKey && recordTransaction && canQueryTx) {
        const existingPaymentTx = await Transaction.findOne({
          user: req.user._id,
          billSubscription: initialBill._id,
          billPaymentKey,
        });
        if (existingPaymentTx) {
          return res.status(409).json({
            success: false,
            duplicate: true,
            transaction: existingPaymentTx,
            message: 'This bill payment has already been recorded.',
          });
        }
      }
      return res.status(400).json({
        success: false,
        message: 'This bill is already marked as paid.',
      });
    }

    if (expectedDueDate && initialBill.dueDate !== expectedDueDate) {
      return res.status(409).json({
        success: false,
        duplicate: true,
        message: 'This billing cycle has already been updated.',
      });
    }

    const targetDueDate = initialBill.dueDate;
    const targetPaidCount = Number(initialBill.paidCount) || 0;
    const isRecurring = initialBill.billingFrequency !== 'one_time';
    const nextDueDate = isRecurring
      ? computeNextBillingDueDate(
          initialBill.anchorStartDate,
          targetDueDate,
          initialBill.billingFrequency
        )
      : targetDueDate;

    const { result, atomic, executionMode } = await runInMongoTransaction(
      async (session) => {
        const findOpts = session ? { session } : undefined;
        const updateOpts = session ? { returnDocument: 'after', session } : { returnDocument: 'after' };

        if (billPaymentKey && recordTransaction && canQueryTx) {
          const existingPaymentTx = await Transaction.findOne(
            {
              user: req.user._id,
              billSubscription: initialBill._id,
              billPaymentKey,
            },
            null,
            findOpts
          );
          if (existingPaymentTx) {
            throw new HttpAbortError(
              409,
              'This bill payment has already been recorded.',
              { duplicate: true, transaction: existingPaymentTx }
            );
          }
        }

        // Optimistic concurrency guard for BOTH one-time and recurring bills
        const updateFilter = isRecurring
          ? {
              _id: req.params.id,
              user: req.user._id,
              dueDate: targetDueDate,
              paidCount: targetPaidCount,
            }
          : {
              _id: req.params.id,
              user: req.user._id,
              status: 'unpaid',
              paidCount: targetPaidCount,
            };

        const updated = await BillSubscription.findOneAndUpdate(
          updateFilter,
          {
            $set: {
              status: isRecurring ? 'unpaid' : 'paid',
              dueDate: nextDueDate || targetDueDate,
              lastPaidDate: todayKey,
              paidCount: targetPaidCount + 1,
            },
          },
          updateOpts
        );

        if (!updated) {
          throw new HttpAbortError(
            409,
            'This bill has already been marked as paid.',
            { duplicate: true }
          );
        }

        let createdTransaction = null;
        if (recordTransaction) {
          const billForTx = updated || initialBill;
          const txPayload = {
            user: req.user._id,
            name: billForTx.name,
            amount: roundCurrency(Number(billForTx.amount)),
            category: billForTx.category,
            type: 'expense',
            date: dateKeyToTransactionDate(todayKey),
            description:
              billForTx.notes ||
              `${billForTx.kind === 'subscription' ? 'Subscription' : 'Bill'} payment (due ${targetDueDate})`,
            billSubscription: billForTx._id,
            ...(billPaymentKey ? { billPaymentKey } : {}),
          };

          try {
            createdTransaction = session
              ? (await Transaction.create([txPayload], { session }))[0]
              : await Transaction.create(txPayload);
          } catch (txCreateError) {
            // Inside an ACID MongoDB transaction, aborting rolls back BillSubscription automatically.
            // In explicit standalone/stub fallback mode, revert the bill state with an optimistic guard.
            if (!session) {
              try {
                const rolledBack = await BillSubscription.findOneAndUpdate(
                  {
                    _id: req.params.id,
                    user: req.user._id,
                    paidCount: targetPaidCount + 1,
                  },
                  {
                    $set: {
                      status: initialBill.status,
                      dueDate: targetDueDate,
                      lastPaidDate: initialBill.lastPaidDate ?? null,
                      paidCount: targetPaidCount,
                    },
                  },
                  { returnDocument: 'after' }
                );
                if (!rolledBack) {
                  console.warn(
                    'BILL PAYMENT ROLLBACK RECONCILIATION WARNING:',
                    sanitizeMongoMessage(
                      `Bill ${req.params.id} changed concurrently before rollback; original state was not overwritten.`
                    )
                  );
                }
              } catch (rollbackError) {
                console.error(
                  'BILL PAYMENT ROLLBACK ERROR:',
                  sanitizeMongoMessage(rollbackError?.message)
                );
              }
            }
            throw txCreateError;
          }
        }

        return { updated, createdTransaction };
      }
    );

    if (recordTransaction) {
      try {
        await syncBudgetAlertsForUser(req.user._id);
      } catch (syncError) {
        console.error(
          'BILL PAYMENT ALERT SYNC ERROR:',
          sanitizeMongoMessage(syncError?.message)
        );
      }
    }

    return res.status(200).json({
      success: true,
      message: isRecurring
        ? `Payment recorded and next due date advanced to ${result.updated.dueDate}.`
        : 'Bill marked as paid.',
      transaction: result.createdTransaction,
      data: enrichBillItem(result.updated, todayKey),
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
        'PAY BILL TRANSACTION POLICY ERROR:',
        sanitizeMongoMessage(error.message)
      );
      return res.status(503).json({
        success: false,
        message:
          'Transactional storage is currently unavailable. Bill payment was not applied.',
      });
    }

    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        duplicate: true,
        message: 'This bill payment has already been recorded.',
      });
    }

    console.error('PAY BILL ERROR:', sanitizeMongoMessage(error?.message));

    return res.status(500).json({
      success: false,
      message: 'Failed to mark bill as paid.',
    });
  }
};

// Revert a one-time paid bill back to unpaid
export const markBillUnpaid = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid bill ID.',
      });
    }

    const bill = await execLean(
      BillSubscription.findOne({
        _id: req.params.id,
        user: req.user._id,
      })
    );

    if (!bill) {
      return res.status(404).json({
        success: false,
        message: 'Bill or subscription not found.',
      });
    }

    if (bill.status !== 'paid') {
      return res.status(400).json({
        success: false,
        message: 'This bill is already unpaid.',
      });
    }

    const decrementedCount = Math.max(0, (Number(bill.paidCount) || 0) - 1);
    const updated = await BillSubscription.findOneAndUpdate(
      { _id: req.params.id, user: req.user._id, status: 'paid' },
      {
        $set: {
          status: 'unpaid',
          paidCount: decrementedCount,
          lastPaidDate: decrementedCount === 0 ? null : bill.lastPaidDate,
        },
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return res.status(409).json({
        success: false,
        message: 'This bill has already been reverted to unpaid.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Bill marked as unpaid.',
      data: enrichBillItem(updated, getColomboTodayKey()),
    });
  } catch (error) {
    console.error('MARK BILL UNPAID ERROR:', sanitizeMongoMessage(error?.message));

    return res.status(500).json({
      success: false,
      message: 'Failed to mark bill as unpaid.',
    });
  }
};

// Delete a bill or subscription (transactional cascade cancellation of linked recurring rule)
export const deleteBill = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid bill ID.',
      });
    }

    const canCascadeRecurring =
      mongoose.connection.readyState === 1 ||
      Object.prototype.hasOwnProperty.call(
        RecurringTransaction,
        'findOneAndUpdate'
      );

    await runInMongoTransaction(async (session) => {
      const findOpts = session ? { session } : undefined;

      const deleted = await BillSubscription.findOneAndDelete(
        { _id: req.params.id, user: req.user._id },
        findOpts
      );

      if (!deleted) {
        throw new HttpAbortError(404, 'Bill or subscription not found.');
      }

      if (deleted.recurringRule && canCascadeRecurring) {
        try {
          await RecurringTransaction.findOneAndUpdate(
            {
              _id: deleted.recurringRule,
              user: req.user._id,
              status: { $in: ['active', 'paused'] },
            },
            { $set: { status: 'cancelled', nextRunDate: null } },
            findOpts
          );
        } catch (cascadeError) {
          if (session) throw cascadeError;
          console.error(
            'DELETE BILL RECURRING CASCADE ERROR:',
            sanitizeMongoMessage(cascadeError?.message)
          );
        }
      }
    });

    return res.status(200).json({
      success: true,
      message: 'Bill or subscription deleted successfully',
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
        'DELETE BILL TRANSACTION POLICY ERROR:',
        sanitizeMongoMessage(error.message)
      );
      return res.status(503).json({
        success: false,
        message:
          'Transactional storage is currently unavailable. Bill was not deleted.',
      });
    }
    console.error('DELETE BILL ERROR:', sanitizeMongoMessage(error?.message));

    return res.status(500).json({
      success: false,
      message: 'Failed to delete bill or subscription.',
    });
  }
};
