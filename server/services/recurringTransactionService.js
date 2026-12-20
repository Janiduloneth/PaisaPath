import mongoose from 'mongoose';
import RecurringTransaction from '../models/RecurringTransaction.js';
import Transaction from '../models/Transaction.js';
import { syncBudgetAlertsForUser } from './budgetAlertService.js';
import {
  dateKeyToTransactionDate,
  getColomboTodayKey,
  getNextOccurrenceAfter,
} from '../utils/recurringDateUtils.js';

// Safety cap per rule per sync to prevent accidental infinite/huge catch-up loops
export const MAX_OCCURRENCES_PER_SYNC = 366;

const toPlain = (doc) => (typeof doc?.toObject === 'function' ? doc.toObject() : doc);

const areModelsReadyForRecurringSync = () => {
  const isDbConnected = mongoose.connection.readyState === 1;
  const recurringAvailable =
    isDbConnected || RecurringTransaction.find !== mongoose.Model.find;
  const txAvailable = isDbConnected || Transaction.find !== mongoose.Model.find;

  return recurringAvailable && txAvailable;
};

// Generate all due occurrences up to today (Asia/Colombo) for the user's active recurring rules.
// Idempotent: checks existing (user, recurringRule, occurrenceKey) and handles E11000 safely.
export const processDueRecurringTransactions = async (
  userId,
  referenceDate = new Date()
) => {
  if (!userId || !areModelsReadyForRecurringSync()) {
    return { generatedCount: 0, processedRules: 0 };
  }

  const todayKey = getColomboTodayKey(referenceDate);
  if (!todayKey) {
    return { generatedCount: 0, processedRules: 0 };
  }

  const rawActiveRules = await RecurringTransaction.find({
    user: userId,
    status: 'active',
  });

  const activeRules = Array.isArray(rawActiveRules)
    ? rawActiveRules.map(toPlain)
    : [];

  let generatedCount = 0;
  let processedRules = 0;

  for (const rule of activeRules) {
    if (!rule.nextRunDate) {
      await RecurringTransaction.findOneAndUpdate(
        { _id: rule._id, user: userId },
        { $set: { status: 'completed', nextRunDate: null } },
        { new: true }
      );
      continue;
    }

    // If the rule's nextRunDate is already past its endDate, mark completed
    if (rule.endDate && rule.nextRunDate > rule.endDate) {
      await RecurringTransaction.findOneAndUpdate(
        { _id: rule._id, user: userId },
        { $set: { status: 'completed', nextRunDate: null } },
        { new: true }
      );
      continue;
    }

    if (rule.nextRunDate > todayKey) {
      continue;
    }

    processedRules += 1;
    let cursorKey = rule.nextRunDate;
    let lastGenerated = rule.lastGeneratedDate || null;
    let occurrenceCount = Number(rule.occurrenceCount) || 0;
    let generatedForRule = 0;
    let iterations = 0;
    let status = rule.status;

    const upperBoundKey =
      rule.endDate && rule.endDate < todayKey ? rule.endDate : todayKey;

    while (
      cursorKey &&
      cursorKey <= upperBoundKey &&
      iterations < MAX_OCCURRENCES_PER_SYNC
    ) {
      iterations += 1;

      const existingTx = await Transaction.findOne({
        user: userId,
        recurringRule: rule._id,
        occurrenceKey: cursorKey,
      });

      if (!existingTx) {
        try {
          await Transaction.create({
            user: userId,
            name: rule.name,
            amount: rule.amount,
            category: rule.category,
            type: rule.type,
            date: dateKeyToTransactionDate(cursorKey),
            description: rule.description || `Recurring (${rule.frequency})`,
            recurringRule: rule._id,
            occurrenceKey: cursorKey,
          });
          generatedCount += 1;
          generatedForRule += 1;
          occurrenceCount += 1;
        } catch (error) {
          // Concurrent duplicate insert is safely ignored (idempotent)
          if (error?.code !== 11000) {
            throw error;
          }
        }
      }

      lastGenerated = cursorKey;
      const nextKey = getNextOccurrenceAfter(
        rule.startDate,
        rule.frequency,
        cursorKey
      );

      if (!nextKey || (rule.endDate && nextKey > rule.endDate)) {
        cursorKey = null;
        status = 'completed';
        break;
      }

      cursorKey = nextKey;
    }

    if (
      generatedForRule > 0 ||
      cursorKey !== rule.nextRunDate ||
      status !== rule.status
    ) {
      await RecurringTransaction.findOneAndUpdate(
        { _id: rule._id, user: userId },
        {
          $set: {
            nextRunDate: cursorKey,
            lastGeneratedDate: lastGenerated,
            occurrenceCount,
            status,
          },
        },
        { new: true }
      );
    }
  }

  if (generatedCount > 0) {
    try {
      await syncBudgetAlertsForUser(userId, referenceDate);
    } catch (syncError) {
      console.error('RECURRING BUDGET ALERT SYNC ERROR:', syncError.message);
    }
  }

  return { generatedCount, processedRules };
};
