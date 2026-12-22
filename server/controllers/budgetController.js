import Budget from '../models/Budget.js';
import Transaction from '../models/Transaction.js';
import { syncBudgetAlertsForUser } from '../services/budgetAlertService.js';
import {
  getBudgetPeriodRange,
  isDateInBudgetRange,
} from '../utils/budgetDateUtils.js';
import { roundCurrency, roundPercentage } from '../utils/currencyUtils.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import { execLean } from '../utils/queryHelpers.js';
import {
  isPlainObject,
  isValidObjectId,
  parseBudgetPeriod,
  parseBudgetScope,
  parsePositiveAmount,
  parseRequiredString,
} from '../utils/validation.js';

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const normalizeCategoryValue = (value) =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

export const buildBudgetCategoryKey = (scope, category = '') =>
  scope === 'overall' ? 'overall' : `category:${normalizeCategoryValue(category)}`;

const buildDuplicateMessage = (period, scope, category) =>
  scope === 'overall'
    ? `An overall ${period} budget already exists.`
    : `A ${period} budget for "${category}" already exists.`;

const toPlainBudget = (budgetDoc) =>
  typeof budgetDoc?.toObject === 'function' ? budgetDoc.toObject() : budgetDoc;

const enrichBudgetsWithSpending = async (
  budgets,
  userId,
  referenceDate = new Date()
) => {
  if (!Array.isArray(budgets) || budgets.length === 0) {
    return [];
  }

  const periodRanges = new Map();

  for (const rawBudget of budgets) {
    const period = rawBudget.period;
    if (!periodRanges.has(period)) {
      periodRanges.set(period, getBudgetPeriodRange(period, referenceDate));
    }
  }

  const ranges = Array.from(periodRanges.values());
  const minStartDate = new Date(
    Math.min(...ranges.map((range) => range.startDate.getTime()))
  );
  const maxEndDate = new Date(
    Math.max(...ranges.map((range) => range.endDate.getTime()))
  );

  const expenseTransactions = await execLean(
    Transaction.find({
      user: userId,
      type: 'expense',
      date: {
        $gte: minStartDate,
        $lte: maxEndDate,
      },
    }),
    'amount category date type'
  );

  const safeExpenses = Array.isArray(expenseTransactions)
    ? expenseTransactions.filter(
        (tx) =>
          tx &&
          tx.type === 'expense' &&
          Number.isFinite(Number(tx.amount)) &&
          Number(tx.amount) > 0
      )
    : [];

  return budgets.map((rawBudget) => {
    const budget = toPlainBudget(rawBudget);
    const range = periodRanges.get(budget.period);
    const budgetAmount = roundCurrency(Number(budget.amount) || 0);
    const normalizedBudgetCategory = normalizeCategoryValue(budget.category);

    const spentRaw = safeExpenses.reduce((total, tx) => {
      if (!isDateInBudgetRange(tx.date, range)) {
        return total;
      }

      if (
        budget.scope === 'category' &&
        normalizeCategoryValue(tx.category) !== normalizedBudgetCategory
      ) {
        return total;
      }

      return total + Number(tx.amount);
    }, 0);

    const spentAmount = roundCurrency(spentRaw);
    const remainingAmount = roundCurrency(budgetAmount - spentAmount);
    const percentageUsed =
      budgetAmount > 0 ? roundPercentage((spentAmount / budgetAmount) * 100) : 0;

    return {
      _id: budget._id,
      user: budget.user,
      period: budget.period,
      scope: budget.scope,
      category: budget.scope === 'overall' ? '' : budget.category,
      amount: budgetAmount,
      spentAmount,
      remainingAmount,
      percentageUsed,
      isOverBudget: spentAmount > budgetAmount,
      periodRange: {
        startDate: range.startKey,
        endDate: range.endKey,
        label: range.label,
        timeZone: range.timeZone,
      },
      createdAt: budget.createdAt,
      updatedAt: budget.updatedAt,
    };
  });
};

// Create a new budget
export const createBudget = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const { period, scope, category, amount } = req.body;

    const parsedPeriod = parseBudgetPeriod(period);
    if (parsedPeriod.error) {
      return res.status(400).json({
        success: false,
        message: parsedPeriod.error,
      });
    }

    const parsedScope = parseBudgetScope(scope);
    if (parsedScope.error) {
      return res.status(400).json({
        success: false,
        message: parsedScope.error,
      });
    }

    let normalizedCategory = '';
    if (parsedScope.value === 'category') {
      const parsedCategory = parseRequiredString(category, 'Category', {
        minLength: 1,
        maxLength: 80,
      });
      if (parsedCategory.error) {
        return res.status(400).json({
          success: false,
          message: parsedCategory.error,
        });
      }
      normalizedCategory = parsedCategory.value;
    } else if (
      category !== undefined &&
      category !== null &&
      (typeof category !== 'string' || category.trim() !== '')
    ) {
      return res.status(400).json({
        success: false,
        message: 'Overall budgets cannot have a category.',
      });
    }

    const parsedAmount = parsePositiveAmount(amount, 'Budget amount', {
      min: 0.01,
    });
    if (parsedAmount.error) {
      return res.status(400).json({
        success: false,
        message: parsedAmount.error,
      });
    }
    parsedAmount.value = roundCurrency(parsedAmount.value);

    const categoryKey = buildBudgetCategoryKey(
      parsedScope.value,
      normalizedCategory
    );

    const existingBudget = await Budget.findOne({
      user: req.user._id,
      period: parsedPeriod.value,
      categoryKey,
    });

    if (existingBudget) {
      return res.status(409).json({
        success: false,
        message: buildDuplicateMessage(
          parsedPeriod.value,
          parsedScope.value,
          normalizedCategory
        ),
      });
    }

    const budget = await Budget.create({
      user: req.user._id,
      period: parsedPeriod.value,
      scope: parsedScope.value,
      category: normalizedCategory,
      categoryKey,
      amount: parsedAmount.value,
    });

    const [enrichedBudget] = await enrichBudgetsWithSpending(
      [budget],
      req.user._id
    );

    try {
      await syncBudgetAlertsForUser(req.user._id);
    } catch (syncError) {
      console.error('BUDGET ALERT SYNC ERROR:', sanitizeLogMessage(syncError));
    }

    return res.status(201).json({
      success: true,
      message: 'Budget created successfully',
      data: enrichedBudget,
    });
  } catch (error) {
    console.error('CREATE BUDGET ERROR:', sanitizeLogMessage(error));

    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'A budget for this period and category already exists.',
      });
    }

    if (error?.name === 'ValidationError' || error?.name === 'CastError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid budget data.',
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Failed to create budget.',
    });
  }
};

// Get all budgets for the logged-in user with actual spending progress
export const getBudgets = async (req, res) => {
  try {
    const query = { user: req.user._id };

    if (req.query?.period !== undefined && req.query.period !== '') {
      const parsedPeriod = parseBudgetPeriod(req.query.period);
      if (parsedPeriod.error) {
        return res.status(400).json({
          success: false,
          message: parsedPeriod.error,
        });
      }
      query.period = parsedPeriod.value;
    }

    const budgets = await execLean(
      Budget.find(query).sort({
        period: 1,
        scope: -1,
        category: 1,
        createdAt: -1,
      })
    );

    const enrichedBudgets = await enrichBudgetsWithSpending(
      budgets,
      req.user._id
    );

    return res.status(200).json({
      success: true,
      count: enrichedBudgets.length,
      data: enrichedBudgets,
    });
  } catch (error) {
    console.error('GET BUDGETS ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve budgets.',
    });
  }
};

// Get one budget by ID for the logged-in user
export const getBudgetById = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid budget ID.',
      });
    }

    const budget = await execLean(
      Budget.findOne({
        _id: req.params.id,
        user: req.user._id,
      })
    );

    if (!budget) {
      return res.status(404).json({
        success: false,
        message: 'Budget not found.',
      });
    }

    const [enrichedBudget] = await enrichBudgetsWithSpending(
      [budget],
      req.user._id
    );

    return res.status(200).json({
      success: true,
      data: enrichedBudget,
    });
  } catch (error) {
    console.error('GET BUDGET ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve budget.',
    });
  }
};

// Update an existing budget
export const updateBudget = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid budget ID.',
      });
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const hasPeriod = hasOwn(req.body, 'period');
    const hasScope = hasOwn(req.body, 'scope');
    const hasCategory = hasOwn(req.body, 'category');
    const hasAmount = hasOwn(req.body, 'amount');

    if (!hasPeriod && !hasScope && !hasCategory && !hasAmount) {
      return res.status(400).json({
        success: false,
        message: 'No valid fields provided to update.',
      });
    }

    const parsedFields = {};

    if (hasPeriod) {
      const parsedPeriod = parseBudgetPeriod(req.body.period);
      if (parsedPeriod.error) {
        return res.status(400).json({
          success: false,
          message: parsedPeriod.error,
        });
      }
      parsedFields.period = parsedPeriod.value;
    }

    if (hasScope) {
      const parsedScope = parseBudgetScope(req.body.scope);
      if (parsedScope.error) {
        return res.status(400).json({
          success: false,
          message: parsedScope.error,
        });
      }
      parsedFields.scope = parsedScope.value;
    }

    if (hasAmount) {
      const parsedAmount = parsePositiveAmount(
        req.body.amount,
        'Budget amount',
        { min: 0.01 }
      );
      if (parsedAmount.error) {
        return res.status(400).json({
          success: false,
          message: parsedAmount.error,
        });
      }
      parsedFields.amount = roundCurrency(parsedAmount.value);
    }

    const existingBudget = await Budget.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!existingBudget) {
      return res.status(404).json({
        success: false,
        message: 'Budget not found.',
      });
    }

    const effectivePeriod = parsedFields.period ?? existingBudget.period;
    const effectiveScope = parsedFields.scope ?? existingBudget.scope;

    let effectiveCategory = existingBudget.category || '';

    if (effectiveScope === 'overall') {
      if (
        hasCategory &&
        req.body.category !== undefined &&
        req.body.category !== null &&
        (typeof req.body.category !== 'string' ||
          req.body.category.trim() !== '')
      ) {
        return res.status(400).json({
          success: false,
          message: 'Overall budgets cannot have a category.',
        });
      }
      effectiveCategory = '';
    } else {
      const candidateCategory = hasCategory
        ? req.body.category
        : existingBudget.category;
      const parsedCategory = parseRequiredString(candidateCategory, 'Category', {
        minLength: 1,
        maxLength: 80,
      });
      if (parsedCategory.error) {
        return res.status(400).json({
          success: false,
          message: parsedCategory.error,
        });
      }
      effectiveCategory = parsedCategory.value;
    }

    const effectiveCategoryKey = buildBudgetCategoryKey(
      effectiveScope,
      effectiveCategory
    );

    const duplicateBudget = await Budget.findOne({
      user: req.user._id,
      period: effectivePeriod,
      categoryKey: effectiveCategoryKey,
      _id: { $ne: existingBudget._id },
    });

    if (duplicateBudget) {
      return res.status(409).json({
        success: false,
        message: buildDuplicateMessage(
          effectivePeriod,
          effectiveScope,
          effectiveCategory
        ),
      });
    }

    const updateFields = {
      period: effectivePeriod,
      scope: effectiveScope,
      category: effectiveCategory,
      categoryKey: effectiveCategoryKey,
      ...(parsedFields.amount !== undefined
        ? { amount: parsedFields.amount }
        : {}),
    };

    const updatedBudget = await Budget.findOneAndUpdate(
      {
        _id: req.params.id,
        user: req.user._id,
      },
      { $set: updateFields },
      {
        returnDocument: 'after',
        runValidators: true,
      }
    );

    if (!updatedBudget) {
      return res.status(404).json({
        success: false,
        message: 'Budget not found.',
      });
    }

    const [enrichedBudget] = await enrichBudgetsWithSpending(
      [updatedBudget],
      req.user._id
    );

    try {
      await syncBudgetAlertsForUser(req.user._id);
    } catch (syncError) {
      console.error('BUDGET ALERT SYNC ERROR:', sanitizeLogMessage(syncError));
    }

    return res.status(200).json({
      success: true,
      message: 'Budget updated successfully',
      data: enrichedBudget,
    });
  } catch (error) {
    console.error('UPDATE BUDGET ERROR:', sanitizeLogMessage(error));

    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'A budget for this period and category already exists.',
      });
    }

    if (error?.name === 'ValidationError' || error?.name === 'CastError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid budget data.',
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Failed to update budget.',
    });
  }
};

// Delete a budget
export const deleteBudget = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid budget ID.',
      });
    }

    const deletedBudget = await Budget.findOneAndDelete({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!deletedBudget) {
      return res.status(404).json({
        success: false,
        message: 'Budget not found.',
      });
    }

    try {
      await syncBudgetAlertsForUser(req.user._id);
    } catch (syncError) {
      console.error('BUDGET ALERT SYNC ERROR:', sanitizeLogMessage(syncError));
    }

    return res.status(200).json({
      success: true,
      message: 'Budget deleted successfully',
    });
  } catch (error) {
    console.error('DELETE BUDGET ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to delete budget.',
    });
  }
};
