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
const roundCurrency = (value) => Math.round(value * 100) / 100;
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
      'Contribution amount'
    );
    if (parsedAmount.error) {
      return res.status(400).json({ success: false, message: parsedAmount.error });
    }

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
    console.error('CREATE SAVINGS PLAN ERROR:', error.message);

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
      SavingsPlan.find({ user: req.user._id }).sort({ createdAt: -1 }),
      SavingsGoal.find({ user: req.user._id }),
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
    console.error('GET SAVINGS PLANS ERROR:', error.message);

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
        'Contribution amount'
      );
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.contributionAmount = parsed.value;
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
      { _id: req.params.id, user: req.user._id },
      { $set: updateFields },
      { new: true, runValidators: true }
    );

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: 'Savings plan not found.',
      });
    }

    const goal = await SavingsGoal.findOne({
      _id: updated.goal,
      user: req.user._id,
    });
    const goalMap = goal ? new Map([[String(goal._id), goal]]) : new Map();
    const [enriched] = enrichPlans([updated], goalMap, getColomboTodayKey());

    return res.status(200).json({
      success: true,
      message: 'Savings plan updated successfully',
      data: enriched,
    });
  } catch (error) {
    console.error('UPDATE SAVINGS PLAN ERROR:', error.message);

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
      { _id: req.params.id, user: req.user._id },
      { $set: { status: 'paused' } },
      { new: true }
    );

    return res.status(200).json({
      success: true,
      message: 'Savings plan paused.',
      data: updated,
    });
  } catch (error) {
    console.error('PAUSE SAVINGS PLAN ERROR:', error.message);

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
      { _id: req.params.id, user: req.user._id },
      {
        $set: {
          status: nextDate ? 'active' : 'completed',
          nextContributionDate: nextDate,
        },
      },
      { new: true }
    );

    return res.status(200).json({
      success: true,
      message: nextDate
        ? 'Savings plan resumed.'
        : 'Savings plan end date has passed and is now completed.',
      data: updated,
    });
  } catch (error) {
    console.error('RESUME SAVINGS PLAN ERROR:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Failed to resume savings plan.',
    });
  }
};

// Explicitly user-confirmed contribution recording (never runs automatically on real money!)
export const recordPlanContribution = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid savings plan ID.',
      });
    }

    const plan = await SavingsPlan.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!plan) {
      return res.status(404).json({
        success: false,
        message: 'Savings plan not found.',
      });
    }

    if (plan.status !== 'active') {
      return res.status(400).json({
        success: false,
        message: 'Resume this savings plan before recording a contribution.',
      });
    }

    const goal = await SavingsGoal.findOne({
      _id: plan.goal,
      user: req.user._id,
    });

    if (!goal) {
      return res.status(404).json({
        success: false,
        message: 'Linked savings goal not found.',
      });
    }

    const remainingNeeded = roundCurrency(
      Math.max(0, Number(goal.targetAmount) - Number(goal.savedAmount || 0))
    );

    if (remainingNeeded <= 0) {
      return res.status(400).json({
        success: false,
        message: 'This savings goal has already reached 100% of its target.',
      });
    }

    if (req.body !== undefined && !isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const requestedAmount =
      req.body?.amount !== undefined
        ? parsePositiveAmount(req.body.amount, 'Contribution amount')
        : { value: Number(plan.contributionAmount) };

    if (requestedAmount.error) {
      return res.status(400).json({
        success: false,
        message: requestedAmount.error,
      });
    }

    const appliedAmount = roundCurrency(
      Math.min(requestedAmount.value, remainingNeeded)
    );
    const newSavedAmount = roundCurrency(
      Number(goal.savedAmount || 0) + appliedAmount
    );
    const todayKey = getColomboTodayKey();

    const updatedGoal = await SavingsGoal.findOneAndUpdate(
      { _id: goal._id, user: req.user._id },
      { $set: { savedAmount: newSavedAmount } },
      { new: true, runValidators: true }
    );

    const recordTransaction = req.body?.recordTransaction !== false;
    let createdTransaction = null;
    if (recordTransaction) {
      createdTransaction = await Transaction.create({
        user: req.user._id,
        name: `${goal.name} Savings Contribution`,
        amount: appliedAmount,
        category: goal.category || 'Savings',
        type: 'saving',
        date: dateKeyToTransactionDate(todayKey),
        description: `Recorded from savings plan "${plan.name}"`,
      });
    }

    const goalCompleted = newSavedAmount >= Number(goal.targetAmount);
    const nextDate = goalCompleted
      ? null
      : getNextOccurrenceAfter(
          plan.startDate,
          plan.frequency,
          plan.nextContributionDate || todayKey
        );
    const nextValidDate =
      nextDate && (!plan.endDate || nextDate <= plan.endDate) ? nextDate : null;

    const updatedPlan = await SavingsPlan.findOneAndUpdate(
      { _id: plan._id, user: req.user._id },
      {
        $set: {
          lastContributedDate: todayKey,
          contributionsCount: (Number(plan.contributionsCount) || 0) + 1,
          nextContributionDate: nextValidDate,
          status: goalCompleted || !nextValidDate ? 'completed' : 'active',
        },
      },
      { new: true }
    );

    try {
      await syncGoalMilestonesForUser(req.user._id);
    } catch (syncError) {
      console.error('GOAL MILESTONE SYNC ERROR:', syncError.message);
    }

    return res.status(200).json({
      success: true,
      message: goalCompleted
        ? `Contribution of Rs. ${appliedAmount.toLocaleString('en-US')} recorded—congratulations on reaching your goal!`
        : `Contribution of Rs. ${appliedAmount.toLocaleString('en-US')} recorded.`,
      appliedAmount,
      goal: updatedGoal,
      transaction: createdTransaction,
      data: updatedPlan,
    });
  } catch (error) {
    console.error('RECORD SAVINGS PLAN CONTRIBUTION ERROR:', error.message);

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
    console.error('DELETE SAVINGS PLAN ERROR:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Failed to delete savings plan.',
    });
  }
};
