import mongoose from 'mongoose';
import SavingsPlan from '../models/SavingsPlan.js';
import SavingsGoal from '../models/SavingsGoal.js';
import Transaction from '../models/Transaction.js';
import { syncGoalMilestonesForUser } from '../services/goalMilestoneService.js';
import {
  dateKeyToTransactionDate,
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
  parseIdempotencyKey,
  runInMongoTransaction,
} from '../utils/mongoTransaction.js';
import {
  isPlainObject,
  isValidObjectId,
  parseDateKeyString,
  parseOptionalString,
  parsePositiveAmount,
  parseRecurringFrequency,
  parseRequiredString,
} from '../utils/validation.js';

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const toPlain = (doc) => (typeof doc?.toObject === 'function' ? doc.toObject() : doc);

const enrichPlans = (plans, goalMap, todayKey) =>
  plans.map((raw) => {
    const plan = toPlain(raw);
    const linkedGoal = goalMap.get(String(plan.goal)) || null;
    const monthlyEquivalent = estimateMonthlyAmount(
      plan.contributionAmount,
      plan.frequency
    );
    const isDue =
      plan.status === 'active' &&
      Boolean(plan.nextContributionDate) &&
      plan.nextContributionDate <= todayKey;

    return {
      ...plan,
      goalName: linkedGoal?.name || 'Savings Goal',
      goalTargetAmount: linkedGoal ? Number(linkedGoal.targetAmount) : null,
      goalSavedAmount: linkedGoal ? Number(linkedGoal.savedAmount) : null,
      monthlyEquivalent,
      isDue,
      autoTransferDisclaimer:
        'Schedule tracking only — contributions are recorded when you confirm and never move bank funds automatically.',
    };
  });

// Create a savings plan linked to a user-owned SavingsGoal
export const createSavingsPlan = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const {
      goalId,
      name,
      contributionAmount,
      frequency,
      startDate,
      endDate,
      notes,
    } = req.body;

    if (!isValidObjectId(goalId)) {
      return res.status(400).json({
        success: false,
        message: 'Please select a valid savings goal.',
      });
    }

    const goal = await SavingsGoal.findOne({
      _id: goalId,
      user: req.user._id,
    });

    if (!goal) {
      return res.status(404).json({
        success: false,
        message: 'Savings goal not found.',
      });
    }

    const parsedName = parseRequiredString(
      name || `${goal.name} Savings Plan`,
      'Plan name',
      { minLength: 1, maxLength: 120 }
    );
    if (parsedName.error) {
      return res.status(400).json({ success: false, message: parsedName.error });
    }

    const parsedAmount = parsePositiveAmount(
      contributionAmount,
      'Contribution amount',
      { min: 0.01 }
    );
    if (parsedAmount.error) {
      return res.status(400).json({ success: false, message: parsedAmount.error });
    }
    parsedAmount.value = roundCurrency(parsedAmount.value);

    const parsedFrequency = parseRecurringFrequency(frequency || 'monthly');
    if (parsedFrequency.error) {
      return res.status(400).json({
        success: false,
        message: parsedFrequency.error,
      });
    }

    const parsedStart = parseDateKeyString(
      startDate || getColomboTodayKey(),
      'Start date',
      { allowNull: false }
    );
    if (parsedStart.error) {
      return res.status(400).json({ success: false, message: parsedStart.error });
    }

    const parsedEnd = parseDateKeyString(endDate, 'End date', {
      allowNull: true,
    });
    if (parsedEnd.error) {
      return res.status(400).json({ success: false, message: parsedEnd.error });
    }

    if (parsedEnd.value && parsedEnd.value < parsedStart.value) {
      return res.status(400).json({
        success: false,
        message: 'End date cannot be earlier than start date.',
      });
    }

    const parsedNotes = parseOptionalString(notes, 'Notes', {
      maxLength: 500,
      defaultValue: '',
    });
    if (parsedNotes.error) {
      return res.status(400).json({ success: false, message: parsedNotes.error });
    }

    const created = await SavingsPlan.create({
      user: req.user._id,
      goal: goal._id,
      name: parsedName.value,
      contributionAmount: parsedAmount.value,
      frequency: parsedFrequency.value,
      startDate: parsedStart.value,
      endDate: parsedEnd.value,
      nextContributionDate: parsedStart.value,
      lastContributedDate: null,
      contributionsCount: 0,
      status: 'active',
      notes: parsedNotes.value,
    });

    const goalMap = new Map([[String(goal._id), goal]]);
    const [enriched] = enrichPlans([created], goalMap, getColomboTodayKey());

    return res.status(201).json({
      success: true,
      message: 'Savings plan created successfully',
      data: enriched,
    });
  } catch (error) {
    console.error('CREATE SAVINGS PLAN ERROR:', sanitizeLogMessage(error));

    if (error?.name === 'ValidationError' || error?.name === 'CastError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid savings plan data.',
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Failed to create savings plan.',
    });
  }
};

// List all savings plans for the logged-in user
export const getSavingsPlans = async (req, res) => {
  try {
    const [rawPlans, rawGoals] = await Promise.all([
      execLean(SavingsPlan.find({ user: req.user._id }).sort({ createdAt: -1 })),
      execLean(
        SavingsGoal.find({ user: req.user._id }),
        '_id name targetAmount savedAmount category'
      ),
    ]);

    const plans = Array.isArray(rawPlans) ? rawPlans : [];
    const goals = Array.isArray(rawGoals) ? rawGoals : [];
    const goalMap = new Map(goals.map((g) => [String(g._id), g]));
    const todayKey = getColomboTodayKey();

    const enriched = enrichPlans(plans, goalMap, todayKey);
    const activePlans = enriched.filter((p) => p.status === 'active');
    const monthlyPlannedTotal = roundCurrency(
      activePlans.reduce((sum, p) => sum + (Number(p.monthlyEquivalent) || 0), 0)
    );

    return res.status(200).json({
      success: true,
      count: enriched.length,
      summary: {
        activeCount: activePlans.length,
        pausedCount: enriched.filter((p) => p.status === 'paused').length,
        dueCount: activePlans.filter((p) => p.isDue).length,
        monthlyPlannedTotal,
      },
      data: enriched,
    });
  } catch (error) {
    console.error('GET SAVINGS PLANS ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve savings plans.',
    });
  }
};

// Modify a savings plan (amount, frequency, dates, notes, name)
export const updateSavingsPlan = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid savings plan ID.',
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
      const parsed = parseRequiredString(req.body.name, 'Plan name', {
        minLength: 1,
        maxLength: 120,
      });
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.name = parsed.value;
    }

    if (hasOwn(req.body, 'contributionAmount')) {
      const parsed = parsePositiveAmount(
        req.body.contributionAmount,
        'Contribution amount',
        { min: 0.01 }
      );
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.contributionAmount = roundCurrency(parsed.value);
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

    const existing = await SavingsPlan.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!existing) {
      return res.status(404).json({
        success: false,
        message: 'Savings plan not found.',
      });
    }

    if (existing.status === 'cancelled') {
      return res.status(400).json({
        success: false,
        message: 'Cancelled savings plans cannot be modified.',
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

    if (
      hasOwn(updateFields, 'startDate') ||
      hasOwn(updateFields, 'endDate') ||
      hasOwn(updateFields, 'frequency')
    ) {
      const nextDate = existing.lastContributedDate
        ? getNextOccurrenceAfter(
            effectiveStart,
            effectiveFrequency,
            existing.lastContributedDate
          )
        : effectiveStart;

      if (!nextDate || (effectiveEnd && nextDate > effectiveEnd)) {
        updateFields.nextContributionDate = null;
        updateFields.status = 'completed';
      } else {
        updateFields.nextContributionDate = nextDate;
        if (existing.status === 'completed') {
          updateFields.status = 'active';
        }
      }
    }

    const updated = await SavingsPlan.findOneAndUpdate(
      { _id: req.params.id, user: req.user._id, status: { $ne: 'cancelled' } },
      { $set: updateFields },
      { returnDocument: 'after', runValidators: true }
    );

    if (!updated) {
      return res.status(409).json({
        success: false,
        message: 'Savings plan status changed concurrently or was cancelled.',
      });
    }

    const goal = await execLean(
      SavingsGoal.findOne({
        _id: updated.goal,
        user: req.user._id,
      }),
      '_id name targetAmount savedAmount category'
    );
    const goalMap = goal ? new Map([[String(goal._id), goal]]) : new Map();
    const [enriched] = enrichPlans([updated], goalMap, getColomboTodayKey());

    return res.status(200).json({
      success: true,
      message: 'Savings plan updated successfully',
      data: enriched,
    });
  } catch (error) {
    console.error('UPDATE SAVINGS PLAN ERROR:', sanitizeLogMessage(error));

    if (error?.name === 'ValidationError' || error?.name === 'CastError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid savings plan data.',
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Failed to update savings plan.',
    });
  }
};

// Pause an active savings plan
export const pauseSavingsPlan = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid savings plan ID.',
      });
    }

    const existing = await SavingsPlan.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!existing) {
      return res.status(404).json({
        success: false,
        message: 'Savings plan not found.',
      });
    }

    if (existing.status !== 'active') {
      return res.status(400).json({
        success: false,
        message: 'Only active savings plans can be paused.',
      });
    }

    const updated = await SavingsPlan.findOneAndUpdate(
      { _id: req.params.id, user: req.user._id, status: 'active' },
      { $set: { status: 'paused' } },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return res.status(409).json({
        success: false,
        message: 'Savings plan status changed concurrently. Please refresh and try again.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Savings plan paused.',
      data: updated,
    });
  } catch (error) {
    console.error('PAUSE SAVINGS PLAN ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to pause savings plan.',
    });
  }
};

// Resume a paused savings plan
export const resumeSavingsPlan = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid savings plan ID.',
      });
    }

    const existing = await SavingsPlan.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!existing) {
      return res.status(404).json({
        success: false,
        message: 'Savings plan not found.',
      });
    }

    if (existing.status !== 'paused') {
      return res.status(400).json({
        success: false,
        message: 'Only paused savings plans can be resumed.',
      });
    }

    const todayKey = getColomboTodayKey();
    let candidateDateKey = null;
    if (existing.lastContributedDate && existing.lastContributedDate >= todayKey) {
      candidateDateKey = getNextOccurrenceAfter(
        existing.startDate,
        existing.frequency,
        existing.lastContributedDate
      );
    } else {
      const candidate = findFirstOccurrenceOnOrAfter(
        existing.startDate,
        existing.frequency,
        todayKey
      );
      candidateDateKey = candidate?.dateKey || null;
    }

    const nextDate =
      candidateDateKey && (!existing.endDate || candidateDateKey <= existing.endDate)
        ? candidateDateKey
        : null;

    const updated = await SavingsPlan.findOneAndUpdate(
      { _id: req.params.id, user: req.user._id, status: 'paused' },
      {
        $set: {
          status: nextDate ? 'active' : 'completed',
          nextContributionDate: nextDate,
        },
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return res.status(409).json({
        success: false,
        message: 'Savings plan status changed concurrently. Please refresh and try again.',
      });
    }

    return res.status(200).json({
      success: true,
      message: nextDate
        ? 'Savings plan resumed.'
        : 'Savings plan end date has passed and is now completed.',
      data: updated,
    });
  } catch (error) {
    console.error('RESUME SAVINGS PLAN ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to resume savings plan.',
    });
  }
};

// Explicitly user-confirmed contribution recording (never runs automatically on real money!)
// Executes Goal update + Saving Transaction + Plan progression atomically inside a MongoDB transaction
// with idempotency protection, optimistic concurrency guards, and standalone compensating rollback.
export const recordPlanContribution = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid savings plan ID.',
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
    const contributionKey = idempotencyKey ? `idem:${idempotencyKey}` : null;

    if (req.body?.amount !== undefined) {
      const preCheck = parsePositiveAmount(req.body.amount, 'Contribution amount', {
        min: 0.01,
      });
      if (preCheck.error) {
        return res.status(400).json({
          success: false,
          message: preCheck.error,
        });
      }
    }

    const recordTransaction = req.body?.recordTransaction !== false;
    if (idempotencyKey && !recordTransaction) {
      return res.status(400).json({
        success: false,
        message:
          'Idempotency-Key requires recordTransaction to be enabled so duplicate contributions can be persisted and verified.',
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
        const goalUpdateOpts = session
          ? { returnDocument: 'after', runValidators: true, session }
          : { returnDocument: 'after', runValidators: true };

        if (contributionKey && recordTransaction && canQueryTx) {
          const existingTx = await Transaction.findOne(
            {
              user: req.user._id,
              savingsPlan: req.params.id,
              savingsContributionKey: contributionKey,
            },
            null,
            findOpts
          );
          if (existingTx) {
            throw new HttpAbortError(
              409,
              'This savings plan contribution has already been recorded.',
              { duplicate: true, transaction: existingTx }
            );
          }
        }

        const plan = await SavingsPlan.findOne(
          { _id: req.params.id, user: req.user._id },
          null,
          findOpts
        );
        if (!plan) {
          throw new HttpAbortError(404, 'Savings plan not found.');
        }
        if (plan.status !== 'active') {
          throw new HttpAbortError(
            400,
            'Resume this savings plan before recording a contribution.'
          );
        }

        const goal = await SavingsGoal.findOne(
          { _id: plan.goal, user: req.user._id },
          null,
          findOpts
        );
        if (!goal) {
          throw new HttpAbortError(404, 'Linked savings goal not found.');
        }

        const remainingNeeded = roundCurrency(
          Math.max(0, Number(goal.targetAmount) - Number(goal.savedAmount || 0))
        );
        if (remainingNeeded <= 0) {
          throw new HttpAbortError(
            400,
            'This savings goal has already reached 100% of its target.'
          );
        }

        const requestedValue =
          req.body?.amount !== undefined
            ? roundCurrency(
                parsePositiveAmount(req.body.amount, 'Contribution amount', {
                  min: 0.01,
                }).value
              )
            : roundCurrency(Number(plan.contributionAmount));

        const appliedAmount = roundCurrency(
          Math.min(requestedValue, remainingNeeded)
        );
        if (appliedAmount < 0.01) {
          throw new HttpAbortError(
            400,
            'Contribution amount must be at least 0.01 after rounding.'
          );
        }
        const newSavedAmount = roundCurrency(
          Number(goal.savedAmount || 0) + appliedAmount
        );
        const goalCompleted = newSavedAmount >= Number(goal.targetAmount);
        const nextDate = goalCompleted
          ? null
          : getNextOccurrenceAfter(
              plan.startDate,
              plan.frequency,
              plan.nextContributionDate || todayKey
            );
        const nextValidDate =
          nextDate && (!plan.endDate || nextDate <= plan.endDate)
            ? nextDate
            : null;
        const originalContributionsCount = Number(plan.contributionsCount) || 0;

        // 1. Update SavingsGoal with optimistic savedAmount + targetAmount guard
        const updatedGoal = await SavingsGoal.findOneAndUpdate(
          {
            _id: goal._id,
            user: req.user._id,
            savedAmount: goal.savedAmount,
            targetAmount: goal.targetAmount,
          },
          { $set: { savedAmount: newSavedAmount } },
          goalUpdateOpts
        );
        if (!updatedGoal) {
          throw new HttpAbortError(
            409,
            'Savings goal balance changed concurrently. Please retry the contribution.'
          );
        }

        let createdTransaction = null;
        try {
          // 2. Create saving Transaction inside the same session
          if (recordTransaction) {
            const txPayload = {
              user: req.user._id,
              name: `${goal.name} Savings Contribution`,
              amount: appliedAmount,
              category: goal.category || 'Savings',
              type: 'saving',
              date: dateKeyToTransactionDate(todayKey),
              description: `Recorded from savings plan "${plan.name}"`,
              savingsPlan: plan._id,
              ...(contributionKey ? { savingsContributionKey: contributionKey } : {}),
            };
            createdTransaction = session
              ? (await Transaction.create([txPayload], { session }))[0]
              : await Transaction.create(txPayload);
          }

          // 3. Advance SavingsPlan with optimistic status + contributionsCount guard
          const updatedPlan = await SavingsPlan.findOneAndUpdate(
            {
              _id: plan._id,
              user: req.user._id,
              status: 'active',
              contributionsCount: originalContributionsCount,
            },
            {
              $set: {
                lastContributedDate: todayKey,
                contributionsCount: originalContributionsCount + 1,
                nextContributionDate: nextValidDate,
                status: goalCompleted || !nextValidDate ? 'completed' : 'active',
              },
            },
            updateOpts
          );

          if (!updatedPlan) {
            throw new HttpAbortError(
              409,
              'Savings plan state changed concurrently. Please retry the contribution.'
            );
          }

          return {
            appliedAmount,
            goalCompleted,
            updatedGoal,
            createdTransaction,
            updatedPlan,
          };
        } catch (stepError) {
          // Inside replica-set session, abort rolls back all 3 writes automatically.
          // In explicit standalone fallback mode, run compensating rollback.
          if (!session) {
            try {
              const rolledBackGoal = await SavingsGoal.findOneAndUpdate(
                {
                  _id: goal._id,
                  user: req.user._id,
                  savedAmount: newSavedAmount,
                },
                { $set: { savedAmount: goal.savedAmount } },
                { returnDocument: 'after' }
              );
              if (!rolledBackGoal) {
                console.warn(
                  'SAVINGS PLAN ROLLBACK RECONCILIATION WARNING:',
                  sanitizeLogMessage(
                    `Savings goal ${goal._id} balance changed concurrently before rollback; original balance was not overwritten.`
                  )
                );
              }
              if (
                createdTransaction?._id &&
                typeof Transaction.findOneAndDelete === 'function'
              ) {
                await Transaction.findOneAndDelete({
                  _id: createdTransaction._id,
                  user: req.user._id,
                });
              }
            } catch (rollbackError) {
              console.error(
                'SAVINGS PLAN CONTRIBUTION ROLLBACK ERROR:',
                sanitizeLogMessage(rollbackError)
              );
            }
          }
          throw stepError;
        }
      }
    );

    try {
      await syncGoalMilestonesForUser(req.user._id);
    } catch (syncError) {
      console.error('GOAL MILESTONE SYNC ERROR:', sanitizeLogMessage(syncError));
    }

    return res.status(200).json({
      success: true,
      message: result.goalCompleted
        ? `Contribution of Rs. ${result.appliedAmount.toLocaleString('en-US')} recorded—congratulations on reaching your goal!`
        : `Contribution of Rs. ${result.appliedAmount.toLocaleString('en-US')} recorded.`,
      appliedAmount: result.appliedAmount,
      goal: result.updatedGoal,
      transaction: result.createdTransaction,
      data: result.updatedPlan,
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
        'SAVINGS PLAN CONTRIBUTION TRANSACTION POLICY ERROR:',
        sanitizeLogMessage(error)
      );
      return res.status(503).json({
        success: false,
        message:
          'Transactional storage is currently unavailable. Contribution was not applied.',
      });
    }
    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        duplicate: true,
        message: 'This savings plan contribution has already been recorded.',
      });
    }
    console.error('RECORD SAVINGS PLAN CONTRIBUTION ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to record savings plan contribution.',
    });
  }
};

// Delete a savings plan
export const deleteSavingsPlan = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid savings plan ID.',
      });
    }

    const deleted = await SavingsPlan.findOneAndDelete({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: 'Savings plan not found.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Savings plan deleted successfully',
    });
  } catch (error) {
    console.error('DELETE SAVINGS PLAN ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to delete savings plan.',
    });
  }
};
