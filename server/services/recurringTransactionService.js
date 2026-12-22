import mongoose from 'mongoose';
import RecurringTransaction from '../models/RecurringTransaction.js';
import Transaction from '../models/Transaction.js';
import { syncBudgetAlertsForUser } from './budgetAlertService.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import { execLean, isModelMethodAvailable } from '../utils/queryHelpers.js';
import { createPerUserSyncCoordinator } from '../utils/syncCoordinator.js';
import {
  dateKeyToTransactionDate,
  getColomboTodayKey,
  getNextOccurrenceAfter,
} from '../utils/recurringDateUtils.js';

// Safety cap per rule per sync to prevent accidental infinite/huge catch-up loops
export const MAX_OCCURRENCES_PER_SYNC = 366;

const recurringSyncCoordinator = createPerUserSyncCoordinator();

const toPlain = (doc) => (typeof doc?.toObject === 'function' ? doc.toObject() : doc);

const areModelsReadyForRecurringSync = () => {
  const isDbConnected = mongoose.connection.readyState === 1;
  const recurringAvailable =
    isDbConnected || RecurringTransaction.find !== mongoose.Model.find;
  const txAvailable = isDbConnected || Transaction.find !== mongoose.Model.find;

  return recurringAvailable && txAvailable;
};

// Core generator (exported for cross-process concurrency unit tests; normal callers use
// processDueRecurringTransactions which adds per-user in-process coalescing).
export const runProcessDueRecurringTransactions = async (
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

  // Query only active rules due on or before today (or with null nextRunDate to mark completed),
  // leveraging the { user: 1, status: 1, nextRunDate: 1 } compound index.
  const rawActiveRules = await execLean(
    RecurringTransaction.find({
      user: userId,
      status: 'active',
      $or: [{ nextRunDate: null }, { nextRunDate: { $lte: todayKey } }],
    })
  );

  const activeRules = Array.isArray(rawActiveRules)
    ? rawActiveRules.map(toPlain)
    : [];

  let generatedCount = 0;
  let processedRules = 0;

  const canBatchInsert = isModelMethodAvailable(Transaction, 'insertMany');

  for (const rule of activeRules) {
    if (!rule.nextRunDate) {
      await RecurringTransaction.findOneAndUpdate(
        { _id: rule._id, user: userId, status: 'active', nextRunDate: null },
        { $set: { status: 'completed', nextRunDate: null } },
        { returnDocument: 'after' }
      );
      continue;
    }

    // If the rule's nextRunDate is already past its endDate, mark completed
    if (rule.endDate && rule.nextRunDate > rule.endDate) {
      await RecurringTransaction.findOneAndUpdate(
        {
          _id: rule._id,
          user: userId,
          status: 'active',
          nextRunDate: rule.nextRunDate,
        },
        { $set: { status: 'completed', nextRunDate: null } },
        { returnDocument: 'after' }
      );
      continue;
    }

    if (rule.nextRunDate > todayKey) {
      continue;
    }

    processedRules += 1;
    let cursorKey = rule.nextRunDate;
    let lastGenerated = rule.lastGeneratedDate || null;
    let generatedForRule = 0;
    let iterations = 0;
    let status = rule.status;

    const upperBoundKey =
      rule.endDate && rule.endDate < todayKey ? rule.endDate : todayKey;

    // 1. Pre-compute all due occurrence keys in memory (bounded by MAX_OCCURRENCES_PER_SYNC)
    const candidateKeys = [];
    while (
      cursorKey &&
      cursorKey <= upperBoundKey &&
      iterations < MAX_OCCURRENCES_PER_SYNC
    ) {
      iterations += 1;
      candidateKeys.push(cursorKey);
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

    // 2. Batch-check existing occurrences in 1 query (eliminates per-occurrence findOne N+1)
    let existingKeySet = new Set();
    if (candidateKeys.length > 0) {
      const existingTxs = await execLean(
        Transaction.find({
          user: userId,
          recurringRule: rule._id,
          occurrenceKey: { $in: candidateKeys },
        }),
        'occurrenceKey'
      );
      existingKeySet = new Set(
        (Array.isArray(existingTxs) ? existingTxs : [])
          .map((t) => t?.occurrenceKey)
          .filter(Boolean)
      );
    }

    const missingDocs = candidateKeys
      .filter((key) => !existingKeySet.has(key))
      .map((key) => ({
        user: userId,
        name: rule.name,
        amount: rule.amount,
        category: rule.category,
        type: rule.type,
        date: dateKeyToTransactionDate(key),
        description: rule.description || `Recurring (${rule.frequency})`,
        recurringRule: rule._id,
        occurrenceKey: key,
      }));

    // 3. Batch-insert missing occurrences via insertMany({ ordered: false }) with safe E11000 handling
    if (missingDocs.length > 0) {
      if (canBatchInsert) {
        try {
          const inserted = await Transaction.insertMany(missingDocs, {
            ordered: false,
          });
          generatedForRule = Array.isArray(inserted)
            ? inserted.length
            : missingDocs.length;
        } catch (bulkError) {
          const writeErrors = Array.isArray(bulkError?.writeErrors)
            ? bulkError.writeErrors
            : null;
          if (writeErrors) {
            const nonDupError = writeErrors.find((we) => we?.code !== 11000);
            if (nonDupError) {
              throw bulkError;
            }
            generatedForRule = Array.isArray(bulkError?.insertedDocs)
              ? bulkError.insertedDocs.length
              : Math.max(0, missingDocs.length - writeErrors.length);
          } else if (bulkError?.code === 11000) {
            generatedForRule = Array.isArray(bulkError?.insertedDocs)
              ? bulkError.insertedDocs.length
              : 0;
          } else {
            throw bulkError;
          }
        }
      } else {
        for (const doc of missingDocs) {
          try {
            await Transaction.create(doc);
            generatedForRule += 1;
          } catch (error) {
            if (error?.code !== 11000) {
              throw error;
            }
          }
        }
      }
      generatedCount += generatedForRule;
    }

    if (
      generatedForRule > 0 ||
      cursorKey !== rule.nextRunDate ||
      status !== rule.status
    ) {
      // Guard by status:'active' and original nextRunDate so a concurrent sync cannot
      // clobber occurrenceCount or resurrect a rule that was paused/cancelled mid-sync.
      const updatePayload = {
        $set: {
          nextRunDate: cursorKey,
          lastGeneratedDate: lastGenerated,
          status,
        },
      };
      if (generatedForRule > 0) {
        updatePayload.$inc = { occurrenceCount: generatedForRule };
      }

      const advanced = await RecurringTransaction.findOneAndUpdate(
        {
          _id: rule._id,
          user: userId,
          status: 'active',
          nextRunDate: rule.nextRunDate,
        },
        updatePayload,
        { returnDocument: 'after' }
      );

      // If another concurrent sync already advanced nextRunDate (or the rule was paused/cancelled
      // mid-sync) after THIS sync actually inserted new unique transactions, record ONLY our
      // generatedForRule delta without modifying status or nextRunDate.
      if (!advanced && generatedForRule > 0) {
        await RecurringTransaction.findOneAndUpdate(
          { _id: rule._id, user: userId },
          { $inc: { occurrenceCount: generatedForRule } },
          { returnDocument: 'after' }
        );
      }
    }
  }

  if (generatedCount > 0) {
    try {
      await syncBudgetAlertsForUser(userId, referenceDate);
    } catch (syncError) {
      console.error('RECURRING BUDGET ALERT SYNC ERROR:', sanitizeLogMessage(syncError));
    }
  }

  return { generatedCount, processedRules };
};

// Generate all due occurrences up to today (Asia/Colombo) for the user's active recurring rules.
// Serialized/coalesced per user in-process and idempotent across processes via unique index.
export const processDueRecurringTransactions = (
  userId,
  referenceDate = new Date()
) => {
  if (!userId || !areModelsReadyForRecurringSync()) {
    return Promise.resolve({ generatedCount: 0, processedRules: 0 });
  }
  return recurringSyncCoordinator.run(
    userId,
    [userId, referenceDate],
    runProcessDueRecurringTransactions
  );
};
