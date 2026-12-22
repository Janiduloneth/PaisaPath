import mongoose from 'mongoose';
import Account from '../models/Account.js';
import AccountTransfer from '../models/AccountTransfer.js';
import Transaction from '../models/Transaction.js';
import { sanitizeMongoMessage } from '../config/db.js';
import { execLean, isModelMethodAvailable } from '../utils/queryHelpers.js';
import {
  HttpAbortError,
  TransactionNotSupportedError,
  parseIdempotencyKey,
  runInMongoTransaction,
} from '../utils/mongoTransaction.js';
import {
  SUPPORTED_CURRENCY_CODES,
  convertWithExplicitRate,
  parseCurrencyCode,
  roundForCurrency,
} from '../utils/currencyUtils.js';
import { getColomboTodayKey } from '../utils/recurringDateUtils.js';
import {
  MAX_AMOUNT,
  isPlainObject,
  isValidObjectId,
  parseDateKeyString,
  parseOptionalString,
  parsePositiveAmount,
  parseRequiredString,
} from '../utils/validation.js';

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const ACCOUNT_TYPES = Object.freeze([
  'cash',
  'bank',
  'wallet',
  'credit',
  'investment',
  'other',
]);

const parseAccountBalance = (value, currency) => {
  if (
    value === undefined ||
    value === null ||
    value === '' ||
    typeof value === 'boolean' ||
    typeof value === 'object'
  ) {
    return { error: 'Balance must be a valid finite number.' };
  }
  const num = Number(value);
  if (!Number.isFinite(num) || Math.abs(num) > 1_000_000_000_000) {
    return { error: 'Balance must be a valid finite number.' };
  }
  return { value: roundForCurrency(num, currency) };
};

// POST /api/accounts
export const createAccount = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ success: false, message: 'Invalid request body.' });
    }

    const { name, accountType, currency, balance, institution, notes } = req.body;

    const parsedName = parseRequiredString(name, 'Account name', {
      minLength: 1,
      maxLength: 120,
    });
    if (parsedName.error) {
      return res.status(400).json({ success: false, message: parsedName.error });
    }

    const normalizedType =
      typeof accountType === 'string' && accountType.trim()
        ? accountType.trim().toLowerCase()
        : 'bank';
    if (!ACCOUNT_TYPES.includes(normalizedType)) {
      return res.status(400).json({
        success: false,
        message: 'Account type must be cash, bank, wallet, credit, investment, or other.',
      });
    }

    const parsedCurrency = parseCurrencyCode(currency, { defaultCode: 'LKR' });
    if (parsedCurrency.error) {
      return res.status(400).json({ success: false, message: parsedCurrency.error });
    }

    const parsedBalance = parseAccountBalance(balance ?? 0, parsedCurrency.value);
    if (parsedBalance.error) {
      return res.status(400).json({ success: false, message: parsedBalance.error });
    }

    const parsedInstitution = parseOptionalString(institution, 'Institution', {
      maxLength: 120,
      defaultValue: '',
    });
    if (parsedInstitution.error) {
      return res.status(400).json({ success: false, message: parsedInstitution.error });
    }

    const parsedNotes = parseOptionalString(notes, 'Notes', {
      maxLength: 500,
      defaultValue: '',
    });
    if (parsedNotes.error) {
      return res.status(400).json({ success: false, message: parsedNotes.error });
    }

    const created = await Account.create({
      user: req.user._id,
      name: parsedName.value,
      accountType: normalizedType,
      currency: parsedCurrency.value,
      balance: parsedBalance.value,
      institution: parsedInstitution.value,
      notes: parsedNotes.value,
    });

    return res.status(201).json({
      success: true,
      message: 'Account created successfully',
      data: created,
    });
  } catch (error) {
    console.error('CREATE ACCOUNT ERROR:', sanitizeMongoMessage(error?.message));
    return res.status(500).json({ success: false, message: 'Failed to create account.' });
  }
};

const RECENT_TRANSFERS_LIMIT = 20;

// GET /api/accounts
export const getAccounts = async (req, res) => {
  try {
    const transferQuery = AccountTransfer.find({ user: req.user._id }).sort({
      transferDate: -1,
      createdAt: -1,
    });
    const useBoundedTransferFetch =
      isModelMethodAvailable(AccountTransfer, 'countDocuments') &&
      typeof transferQuery?.limit === 'function';

    const [rawAccounts, countedTransfers, rawTransfers] = await Promise.all([
      execLean(Account.find({ user: req.user._id }).sort({ createdAt: -1 })),
      useBoundedTransferFetch
        ? AccountTransfer.countDocuments({ user: req.user._id })
        : Promise.resolve(null),
      execLean(
        useBoundedTransferFetch
          ? transferQuery.limit(RECENT_TRANSFERS_LIMIT)
          : transferQuery
      ),
    ]);

    const accounts = Array.isArray(rawAccounts) ? rawAccounts : [];
    const transfers = Array.isArray(rawTransfers) ? rawTransfers : [];
    const transfersCount =
      typeof countedTransfers === 'number' ? countedTransfers : transfers.length;

    // Group balances by currency using a null-prototype map so prototype keys never collide
    const balancesByCurrency = Object.create(null);
    for (const acc of accounts) {
      const rawCode =
        typeof acc.currency === 'string' ? acc.currency.trim().toUpperCase() : 'LKR';
      const code = SUPPORTED_CURRENCY_CODES.includes(rawCode) ? rawCode : 'LKR';
      balancesByCurrency[code] = roundForCurrency(
        (balancesByCurrency[code] || 0) + (Number(acc.balance) || 0),
        code
      );
    }

    return res.status(200).json({
      success: true,
      count: accounts.length,
      summary: {
        accountsCount: accounts.length,
        transfersCount,
        balancesByCurrency,
      },
      data: accounts,
      transfers: transfers.slice(0, RECENT_TRANSFERS_LIMIT),
    });
  } catch (error) {
    console.error('GET ACCOUNTS ERROR:', sanitizeMongoMessage(error?.message));
    return res.status(500).json({ success: false, message: 'Failed to retrieve accounts.' });
  }
};

// PUT /api/accounts/:id
export const updateAccount = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid account ID.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ success: false, message: 'Invalid request body.' });
    }

    const existing = await Account.findOne({
      _id: req.params.id,
      user: req.user._id,
    });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }

    const updateFields = {};

    if (hasOwn(req.body, 'name')) {
      const parsed = parseRequiredString(req.body.name, 'Account name', {
        minLength: 1,
        maxLength: 120,
      });
      if (parsed.error) return res.status(400).json({ success: false, message: parsed.error });
      updateFields.name = parsed.value;
    }

    if (hasOwn(req.body, 'accountType')) {
      const normalized =
        typeof req.body.accountType === 'string'
          ? req.body.accountType.trim().toLowerCase()
          : '';
      if (!ACCOUNT_TYPES.includes(normalized)) {
        return res.status(400).json({
          success: false,
          message: 'Account type must be cash, bank, wallet, credit, investment, or other.',
        });
      }
      updateFields.accountType = normalized;
    }

    const effectiveCurrency = hasOwn(req.body, 'currency')
      ? parseCurrencyCode(req.body.currency)
      : { value: existing.currency || 'LKR' };
    if (effectiveCurrency.error) {
      return res.status(400).json({ success: false, message: effectiveCurrency.error });
    }
    if (hasOwn(req.body, 'currency')) {
      updateFields.currency = effectiveCurrency.value;
    }

    if (hasOwn(req.body, 'balance')) {
      const parsed = parseAccountBalance(req.body.balance, effectiveCurrency.value);
      if (parsed.error) return res.status(400).json({ success: false, message: parsed.error });
      updateFields.balance = parsed.value;
    } else if (hasOwn(req.body, 'currency')) {
      const reRounded = roundForCurrency(
        Number(existing.balance) || 0,
        effectiveCurrency.value
      );
      if (reRounded !== Number(existing.balance)) {
        updateFields.balance = reRounded;
      }
    }

    if (hasOwn(req.body, 'institution')) {
      const parsed = parseOptionalString(req.body.institution, 'Institution', {
        maxLength: 120,
        defaultValue: '',
      });
      if (parsed.error) return res.status(400).json({ success: false, message: parsed.error });
      updateFields.institution = parsed.value;
    }

    if (hasOwn(req.body, 'notes')) {
      const parsed = parseOptionalString(req.body.notes, 'Notes', {
        maxLength: 500,
        defaultValue: '',
      });
      if (parsed.error) return res.status(400).json({ success: false, message: parsed.error });
      updateFields.notes = parsed.value;
    }

    if (Object.keys(updateFields).length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No valid fields provided to update.',
      });
    }

    const updated = await Account.findOneAndUpdate(
      { _id: req.params.id, user: req.user._id },
      { $set: updateFields },
      { returnDocument: 'after', runValidators: true }
    );

    return res.status(200).json({
      success: true,
      message: 'Account updated successfully',
      data: updated,
    });
  } catch (error) {
    console.error('UPDATE ACCOUNT ERROR:', sanitizeMongoMessage(error?.message));
    return res.status(500).json({ success: false, message: 'Failed to update account.' });
  }
};

// POST /api/accounts/transfer — atomic transfers between user accounts WITHOUT double-counting as income/expense
export const transferBetweenAccounts = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ success: false, message: 'Invalid request body.' });
    }

    const { fromAccountId, toAccountId, amount, exchangeRate, transferDate, notes } =
      req.body;

    if (!isValidObjectId(fromAccountId) || !isValidObjectId(toAccountId)) {
      return res.status(400).json({
        success: false,
        message: 'Please select valid source and destination accounts.',
      });
    }

    if (String(fromAccountId) === String(toAccountId)) {
      return res.status(400).json({
        success: false,
        message: 'Source and destination accounts must be different.',
      });
    }

    const parsedAmount = parsePositiveAmount(amount, 'Transfer amount', {
      min: 0.01,
    });
    if (parsedAmount.error) {
      return res.status(400).json({ success: false, message: parsedAmount.error });
    }

    const parsedDate = parseDateKeyString(
      transferDate || getColomboTodayKey(),
      'Transfer date',
      { allowNull: false }
    );
    if (parsedDate.error) {
      return res.status(400).json({ success: false, message: parsedDate.error });
    }

    const parsedNotes = parseOptionalString(notes, 'Notes', {
      maxLength: 500,
      defaultValue: '',
    });
    if (parsedNotes.error) {
      return res.status(400).json({ success: false, message: parsedNotes.error });
    }

    const parsedIdempotency = parseIdempotencyKey(req);
    if (parsedIdempotency.error) {
      return res.status(400).json({
        success: false,
        message: parsedIdempotency.error,
      });
    }
    const idempotencyKey = parsedIdempotency.value;

    const canQueryTransfers =
      mongoose.connection.readyState === 1 ||
      AccountTransfer.findOne !== mongoose.Model.findOne;

    const executeTransferCore = async (session) => {
      const findOpts = session ? { session } : undefined;
      const updateOpts = session ? { returnDocument: 'after', session } : { returnDocument: 'after' };

      if (idempotencyKey && canQueryTransfers) {
        const existingTransfer = await AccountTransfer.findOne(
          { user: req.user._id, idempotencyKey },
          null,
          findOpts
        );
        if (existingTransfer) {
          throw new HttpAbortError(
            409,
            'This transfer has already been recorded.',
            { duplicate: true, data: existingTransfer }
          );
        }
      }

      // Operations sharing a MongoDB transaction session must execute sequentially
      // (concurrent Promise.all on one ClientSession violates MongoDB's txnNumber contract).
      const fromAcc = await Account.findOne(
        { _id: fromAccountId, user: req.user._id },
        null,
        findOpts
      );
      const toAcc = await Account.findOne(
        { _id: toAccountId, user: req.user._id },
        null,
        findOpts
      );

      if (!fromAcc || !toAcc) {
        throw new HttpAbortError(404, 'One or both accounts were not found.');
      }

      const debitAmount = roundForCurrency(parsedAmount.value, fromAcc.currency);
      if (debitAmount < 0.01) {
        throw new HttpAbortError(
          400,
          'Transfer amount is too small after currency rounding.'
        );
      }

      const conversion = convertWithExplicitRate(
        debitAmount,
        fromAcc.currency,
        toAcc.currency,
        exchangeRate
      );
      if (conversion.error) {
        throw new HttpAbortError(400, conversion.error);
      }
      if (conversion.convertedAmount < 0.01) {
        throw new HttpAbortError(
          400,
          'Converted transfer amount rounds below the minimum transferable unit for the destination currency.'
        );
      }
      if (conversion.convertedAmount > MAX_AMOUNT) {
        throw new HttpAbortError(
          400,
          'Converted transfer amount exceeds the maximum allowed limit.'
        );
      }

      const fromOriginalBalance = Number(fromAcc.balance);
      const toOriginalBalance = Number(toAcc.balance);
      const nextFromBalance = roundForCurrency(
        fromOriginalBalance - debitAmount,
        fromAcc.currency
      );
      const nextToBalance = roundForCurrency(
        toOriginalBalance + conversion.convertedAmount,
        toAcc.currency
      );

      if (
        !Number.isFinite(nextFromBalance) ||
        !Number.isFinite(nextToBalance) ||
        Math.abs(nextFromBalance) > MAX_AMOUNT ||
        Math.abs(nextToBalance) > MAX_AMOUNT
      ) {
        throw new HttpAbortError(
          400,
          'Resulting account balance exceeds the maximum allowed limit.'
        );
      }

      const updatedFrom = await Account.findOneAndUpdate(
        {
          _id: fromAcc._id,
          user: req.user._id,
          balance: fromOriginalBalance,
        },
        { $set: { balance: nextFromBalance } },
        updateOpts
      );
      if (!updatedFrom) {
        const conflictErr = new Error(
          'Source account balance changed concurrently or account no longer exists.'
        );
        conflictErr.isConcurrencyConflict = true;
        throw conflictErr;
      }

      let updatedTo = null;
      try {
        updatedTo = await Account.findOneAndUpdate(
          {
            _id: toAcc._id,
            user: req.user._id,
            balance: toOriginalBalance,
          },
          { $set: { balance: nextToBalance } },
          updateOpts
        );
        if (!updatedTo) {
          const conflictErr = new Error(
            'Destination account balance changed concurrently or account no longer exists.'
          );
          conflictErr.isConcurrencyConflict = true;
          throw conflictErr;
        }

        const transferDoc = {
          user: req.user._id,
          fromAccount: fromAcc._id,
          toAccount: toAcc._id,
          amount: debitAmount,
          fromCurrency: fromAcc.currency,
          convertedAmount: conversion.convertedAmount,
          toCurrency: toAcc.currency,
          exchangeRate: conversion.exchangeRate,
          isConvertedEstimate: conversion.isConvertedEstimate,
          transferDate: parsedDate.value,
          notes: parsedNotes.value,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        };

        const transfer = session
          ? (await AccountTransfer.create([transferDoc], { session }))[0]
          : await AccountTransfer.create(transferDoc);

        return { transfer, updatedFrom, updatedTo };
      } catch (transferError) {
        // Inside an ACID MongoDB transaction, aborting rolls back both account updates automatically.
        // In explicit standalone/stub fallback mode, run optimistic compensating rollbacks independently.
        if (!session) {
          try {
            const rolledFrom = await Account.findOneAndUpdate(
              { _id: fromAcc._id, user: req.user._id, balance: nextFromBalance },
              { $set: { balance: fromOriginalBalance } },
              { returnDocument: 'after' }
            );
            if (!rolledFrom) {
              console.warn(
                'ACCOUNT TRANSFER ROLLBACK RECONCILIATION WARNING:',
                sanitizeMongoMessage(
                  `Source account ${fromAcc._id} changed concurrently before rollback; original balance was not overwritten.`
                )
              );
            }
          } catch (rollbackError) {
            console.error(
              'ACCOUNT TRANSFER ROLLBACK ERROR:',
              sanitizeMongoMessage(rollbackError?.message)
            );
          }

          if (updatedTo) {
            try {
              const rolledTo = await Account.findOneAndUpdate(
                { _id: toAcc._id, user: req.user._id, balance: nextToBalance },
                { $set: { balance: toOriginalBalance } },
                { returnDocument: 'after' }
              );
              if (!rolledTo) {
                console.warn(
                  'ACCOUNT TRANSFER ROLLBACK RECONCILIATION WARNING:',
                  sanitizeMongoMessage(
                    `Destination account ${toAcc._id} changed concurrently before rollback; original balance was not overwritten.`
                  )
                );
              }
            } catch (rollbackError) {
              console.error(
                'ACCOUNT TRANSFER ROLLBACK ERROR:',
                sanitizeMongoMessage(rollbackError?.message)
              );
            }
          }
        }
        throw transferError;
      }
    };

    const { result, atomic, executionMode } = await runInMongoTransaction(
      async (session) => {
        if (session) {
          return executeTransferCore(session);
        }

        // In explicit standalone fallback mode, retry optimistic balance conflicts safely
        const maxAttempts = 3;
        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          try {
            return await executeTransferCore(null);
          } catch (err) {
            if (err?.isConcurrencyConflict && attempt < maxAttempts) {
              continue;
            }
            if (err?.isConcurrencyConflict) {
              throw new HttpAbortError(
                409,
                'Account balance changed concurrently. Please retry the transfer.'
              );
            }
            throw err;
          }
        }
      }
    );

    return res.status(201).json({
      success: true,
      message:
        'Transfer recorded cleanly between accounts (excluded from income/expense totals to prevent double-counting).',
      data: result.transfer,
      accounts: { from: result.updatedFrom, to: result.updatedTo },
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
        'ACCOUNT TRANSFER TRANSACTION POLICY ERROR:',
        sanitizeMongoMessage(error.message)
      );
      return res.status(503).json({
        success: false,
        message:
          'Transactional storage is currently unavailable. Transfer was not applied.',
      });
    }

    if (error?.isConcurrencyConflict) {
      return res.status(409).json({
        success: false,
        message: 'Account balance changed concurrently. Please retry the transfer.',
      });
    }

    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        duplicate: true,
        message: 'This transfer has already been recorded.',
      });
    }

    console.error('ACCOUNT TRANSFER ERROR:', sanitizeMongoMessage(error?.message));
    return res.status(500).json({
      success: false,
      message: 'Failed to record account transfer.',
    });
  }
};

// DELETE /api/accounts/:id
export const deleteAccount = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid account ID.' });
    }

    const canCountTransfers = typeof AccountTransfer.countDocuments === 'function';
    const canUnlinkTransactions = typeof Transaction.updateMany === 'function';

    await runInMongoTransaction(async (session) => {
      const findOpts = session ? { session } : undefined;

      const existing = await Account.findOne(
        { _id: req.params.id, user: req.user._id },
        null,
        findOpts
      );
      if (!existing) {
        throw new HttpAbortError(404, 'Account not found.');
      }

      if (canCountTransfers) {
        const linkedTransfers = await AccountTransfer.countDocuments(
          {
            user: req.user._id,
            $or: [{ fromAccount: existing._id }, { toAccount: existing._id }],
          },
          findOpts
        );
        if (linkedTransfers > 0) {
          throw new HttpAbortError(
            409,
            'This account has recorded transfer history and cannot be deleted without losing transfer traceability. You can edit its balance or rename it instead.'
          );
        }
      }

      const deleted = await Account.findOneAndDelete(
        { _id: req.params.id, user: req.user._id },
        findOpts
      );
      if (!deleted) {
        throw new HttpAbortError(404, 'Account not found.');
      }

      if (canUnlinkTransactions) {
        try {
          await Transaction.updateMany(
            { user: req.user._id, account: deleted._id },
            { $set: { account: null } },
            findOpts
          );
        } catch (unlinkErr) {
          if (session) throw unlinkErr;
          console.error(
            'ACCOUNT UNLINK TRANSACTIONS ERROR:',
            sanitizeMongoMessage(unlinkErr?.message)
          );
        }
      }
    });

    return res.status(200).json({
      success: true,
      message: 'Account deleted successfully',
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
        'DELETE ACCOUNT TRANSACTION POLICY ERROR:',
        sanitizeMongoMessage(error.message)
      );
      return res.status(503).json({
        success: false,
        message:
          'Transactional storage is currently unavailable. Account was not deleted.',
      });
    }
    console.error('DELETE ACCOUNT ERROR:', sanitizeMongoMessage(error?.message));
    return res.status(500).json({ success: false, message: 'Failed to delete account.' });
  }
};
