
import Transaction from '../models/Transaction.js';
import { syncBudgetAlertsForUser } from '../services/budgetAlertService.js';
import { processDueRecurringTransactions } from '../services/recurringTransactionService.js';
import { roundCurrency } from '../utils/currencyUtils.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import { execLean } from '../utils/queryHelpers.js';
import {
  isPlainObject,
  isValidObjectId,
  parseDateValue,
  parseOptionalString,
  parsePositiveAmount,
  parseRequiredString,
  parseTransactionType,
} from '../utils/validation.js';

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// Create Transaction
export const createTransaction = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const { name, amount, category, type, date, description } = req.body;

    const parsedName = parseRequiredString(name, 'Transaction name', {
      minLength: 1,
      maxLength: 120,
    });
    if (parsedName.error) {
      return res.status(400).json({
        success: false,
        message: parsedName.error,
      });
    }

    const parsedAmount = parsePositiveAmount(amount, 'Amount', { min: 0.01 });
    if (parsedAmount.error) {
      return res.status(400).json({
        success: false,
        message: parsedAmount.error,
      });
    }
    const normalizedAmount = roundCurrency(parsedAmount.value);
    if (normalizedAmount < 0.01) {
      return res.status(400).json({
        success: false,
        message: 'Amount must be at least 0.01.',
      });
    }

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

    const parsedType = parseTransactionType(type);
    if (parsedType.error) {
      return res.status(400).json({
        success: false,
        message: parsedType.error,
      });
    }

    const parsedDate = parseDateValue(date, 'Date', {
      allowNull: false,
      defaultNow: true,
    });
    if (parsedDate.error) {
      return res.status(400).json({
        success: false,
        message: parsedDate.error,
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

    const transaction = await Transaction.create({
      user: req.user._id,
      name: parsedName.value,
      amount: normalizedAmount,
      category: parsedCategory.value,
      type: parsedType.value,
      date: parsedDate.value,
      description: parsedDescription.value,
    });

    if (transaction.type === 'expense') {
      try {
        await syncBudgetAlertsForUser(req.user._id);
      } catch (syncError) {
        console.error('BUDGET ALERT SYNC ERROR:', sanitizeLogMessage(syncError));
      }
    }

    return res.status(201).json({
      success: true,
      message: 'Transaction created successfully',
      data: transaction,
    });
  } catch (error) {
    console.error('CREATE TRANSACTION ERROR:', sanitizeLogMessage(error));

    if (error?.name === 'ValidationError' || error?.name === 'CastError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid transaction data.',
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Failed to create transaction.',
    });
  }
};

// Get All Transactions (supports optional ?page=1&limit=50 pagination)
export const getTransactions = async (req, res) => {
  try {
    const hasPagination =
      req.query?.page !== undefined || req.query?.limit !== undefined;
    let page = 1;
    let limit = 50;

    if (hasPagination) {
      if (req.query?.page !== undefined) {
        page = Number(req.query.page);
        if (!Number.isInteger(page) || page < 1) {
          return res.status(400).json({
            success: false,
            message: 'Page must be a positive integer.',
          });
        }
      }
      if (req.query?.limit !== undefined) {
        limit = Number(req.query.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
          return res.status(400).json({
            success: false,
            message: 'Limit must be an integer between 1 and 200.',
          });
        }
      }
    }

    try {
      await processDueRecurringTransactions(req.user._id);
    } catch (recurringError) {
      console.error('RECURRING SYNC ERROR:', sanitizeLogMessage(recurringError));
    }

    const filter = { user: req.user._id };
    const sortSpec = { date: -1, createdAt: -1 };

    if (hasPagination) {
      const startIndex = (page - 1) * limit;
      const queryObj = Transaction.find(filter).sort(sortSpec);

      // Use DB-level skip/limit + countDocuments on live Mongoose queries; fallback for unit-test stubs
      if (
        typeof queryObj?.skip === 'function' &&
        typeof queryObj?.limit === 'function' &&
        typeof Transaction.countDocuments === 'function'
      ) {
        const [total, paginated] = await Promise.all([
          Transaction.countDocuments(filter),
          execLean(queryObj.skip(startIndex).limit(limit)),
        ]);
        const safeItems = Array.isArray(paginated) ? paginated : [];

        return res.status(200).json({
          success: true,
          count: safeItems.length,
          pagination: {
            page,
            limit,
            total,
            totalPages: Math.max(1, Math.ceil(total / limit)),
          },
          data: safeItems,
        });
      }

      const transactions = await execLean(queryObj);
      const list = Array.isArray(transactions) ? transactions : [];
      const total = list.length;
      const paginated = list.slice(startIndex, startIndex + limit);

      return res.status(200).json({
        success: true,
        count: paginated.length,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
        data: paginated,
      });
    }

    const transactions = await execLean(Transaction.find(filter).sort(sortSpec));
    const list = Array.isArray(transactions) ? transactions : [];

    return res.status(200).json({
      success: true,
      count: list.length,
      data: list,
    });
  } catch (error) {
    console.error('GET TRANSACTIONS ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve transactions.',
    });
  }
};

// Get Single Transaction
export const getTransactionById = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid transaction ID.',
      });
    }

    const transaction = await execLean(
      Transaction.findOne({
        _id: req.params.id,
        user: req.user._id,
      })
    );

    if (!transaction) {
      return res.status(404).json({
        success: false,
        message: 'Transaction not found.',
      });
    }

    return res.status(200).json({
      success: true,
      data: transaction,
    });
  } catch (error) {
    console.error('GET SINGLE TRANSACTION ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve transaction.',
    });
  }
};

// Update Transaction
export const updateTransaction = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid transaction ID.',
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
      const parsedName = parseRequiredString(req.body.name, 'Transaction name', {
        minLength: 1,
        maxLength: 120,
      });
      if (parsedName.error) {
        return res.status(400).json({
          success: false,
          message: parsedName.error,
        });
      }
      updateFields.name = parsedName.value;
    }

    if (hasOwn(req.body, 'amount')) {
      const parsedAmount = parsePositiveAmount(req.body.amount, 'Amount', {
        min: 0.01,
      });
      if (parsedAmount.error) {
        return res.status(400).json({
          success: false,
          message: parsedAmount.error,
        });
      }
      const normalizedAmount = roundCurrency(parsedAmount.value);
      if (normalizedAmount < 0.01) {
        return res.status(400).json({
          success: false,
          message: 'Amount must be at least 0.01.',
        });
      }
      updateFields.amount = normalizedAmount;
    }

    if (hasOwn(req.body, 'category')) {
      const parsedCategory = parseRequiredString(req.body.category, 'Category', {
        minLength: 1,
        maxLength: 80,
      });
      if (parsedCategory.error) {
        return res.status(400).json({
          success: false,
          message: parsedCategory.error,
        });
      }
      updateFields.category = parsedCategory.value;
    }

    if (hasOwn(req.body, 'type')) {
      const parsedType = parseTransactionType(req.body.type);
      if (parsedType.error) {
        return res.status(400).json({
          success: false,
          message: parsedType.error,
        });
      }
      updateFields.type = parsedType.value;
    }

    if (hasOwn(req.body, 'date')) {
      const parsedDate = parseDateValue(req.body.date, 'Date', {
        allowNull: false,
        defaultNow: false,
      });
      if (parsedDate.error || !parsedDate.value) {
        return res.status(400).json({
          success: false,
          message: parsedDate.error || 'Date must be a valid date.',
        });
      }
      updateFields.date = parsedDate.value;
    }

    if (hasOwn(req.body, 'description')) {
      const parsedDescription = parseOptionalString(
        req.body.description,
        'Description',
        { maxLength: 500, defaultValue: '' }
      );
      if (parsedDescription.error) {
        return res.status(400).json({
          success: false,
          message: parsedDescription.error,
        });
      }
      updateFields.description = parsedDescription.value;
    }

    if (Object.keys(updateFields).length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No valid fields provided to update.',
      });
    }

    const transaction = await Transaction.findOneAndUpdate(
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

    if (!transaction) {
      return res.status(404).json({
        success: false,
        message: 'Transaction not found.',
      });
    }

    try {
      await syncBudgetAlertsForUser(req.user._id);
    } catch (syncError) {
      console.error('BUDGET ALERT SYNC ERROR:', sanitizeLogMessage(syncError));
    }

    return res.status(200).json({
      success: true,
      message: 'Transaction updated successfully',
      data: transaction,
    });
  } catch (error) {
    console.error('UPDATE TRANSACTION ERROR:', sanitizeLogMessage(error));

    if (error?.name === 'ValidationError' || error?.name === 'CastError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid transaction data.',
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Failed to update transaction.',
    });
  }
};

// Delete Transaction
export const deleteTransaction = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid transaction ID.',
      });
    }

    const transaction = await Transaction.findOneAndDelete({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!transaction) {
      return res.status(404).json({
        success: false,
        message: 'Transaction not found.',
      });
    }

    if (transaction.type === 'expense') {
      try {
        await syncBudgetAlertsForUser(req.user._id);
      } catch (syncError) {
        console.error('BUDGET ALERT SYNC ERROR:', sanitizeLogMessage(syncError));
      }
    }

    return res.status(200).json({
      success: true,
      message: 'Transaction deleted successfully',
    });
  } catch (error) {
    console.error('DELETE TRANSACTION ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to delete transaction.',
    });
  }
};
