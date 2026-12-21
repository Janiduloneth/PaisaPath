import Account from '../models/Account.js';
import AccountTransfer from '../models/AccountTransfer.js';
import Transaction from '../models/Transaction.js';
import {
  convertWithExplicitRate,
  parseCurrencyCode,
  roundForCurrency,
} from '../utils/currencyUtils.js';
import { getColomboTodayKey } from '../utils/recurringDateUtils.js';
import {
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
    console.error('CREATE ACCOUNT ERROR:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to create account.' });
  }
};

// GET /api/accounts
export const getAccounts = async (req, res) => {
  try {
    const [rawAccounts, rawTransfers] = await Promise.all([
      Account.find({ user: req.user._id }).sort({ createdAt: -1 }),
      AccountTransfer.find({ user: req.user._id }).sort({ transferDate: -1, createdAt: -1 }),
    ]);

    const accounts = Array.isArray(rawAccounts) ? rawAccounts : [];
    const transfers = Array.isArray(rawTransfers) ? rawTransfers : [];

    // Group balances by currency so multi-currency totals never mix units silently
    const balancesByCurrency = {};
    for (const acc of accounts) {
      const code = acc.currency || 'LKR';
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
        transfersCount: transfers.length,
        balancesByCurrency,
      },
      data: accounts,
      transfers: transfers.slice(0, 20),
    });
  } catch (error) {
    console.error('GET ACCOUNTS ERROR:', error.message);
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
      { new: true, runValidators: true }
    );

    return res.status(200).json({
      success: true,
      message: 'Account updated successfully',
      data: updated,
    });
  } catch (error) {
    console.error('UPDATE ACCOUNT ERROR:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to update account.' });
  }
};

// POST /api/accounts/transfer — transfers between user accounts WITHOUT double-counting as income/expense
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

    const parsedAmount = parsePositiveAmount(amount, 'Transfer amount');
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

    const [fromAcc, toAcc] = await Promise.all([
      Account.findOne({ _id: fromAccountId, user: req.user._id }),
      Account.findOne({ _id: toAccountId, user: req.user._id }),
    ]);

    if (!fromAcc || !toAcc) {
      return res.status(404).json({
        success: false,
        message: 'One or both accounts were not found.',
      });
    }

    const debitAmount = roundForCurrency(parsedAmount.value, fromAcc.currency);
    if (debitAmount < 0.01) {
      return res.status(400).json({
        success: false,
        message: 'Transfer amount is too small after currency rounding.',
      });
    }

    const conversion = convertWithExplicitRate(
      debitAmount,
      fromAcc.currency,
      toAcc.currency,
      exchangeRate
    );
    if (conversion.error) {
      return res.status(400).json({ success: false, message: conversion.error });
    }
    if (conversion.convertedAmount < 0.01) {
      return res.status(400).json({
        success: false,
        message:
          'Converted transfer amount rounds below the minimum transferable unit for the destination currency.',
      });
    }

    const updatedFrom = await Account.findOneAndUpdate(
      { _id: fromAcc._id, user: req.user._id },
      {
        $set: {
          balance: roundForCurrency(
            Number(fromAcc.balance) - debitAmount,
            fromAcc.currency
          ),
        },
      },
      { new: true }
    );
    if (!updatedFrom) {
      return res.status(404).json({
        success: false,
        message: 'Source account no longer exists.',
      });
    }

    let updatedTo = null;
    try {
      updatedTo = await Account.findOneAndUpdate(
        { _id: toAcc._id, user: req.user._id },
        {
          $set: {
            balance: roundForCurrency(
              Number(toAcc.balance) + conversion.convertedAmount,
              toAcc.currency
            ),
          },
        },
        { new: true }
      );
      if (!updatedTo) {
        throw new Error('Destination account no longer exists.');
      }

      const transfer = await AccountTransfer.create({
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
      });

      return res.status(201).json({
        success: true,
        message:
          'Transfer recorded cleanly between accounts (excluded from income/expense totals to prevent double-counting).',
        data: transfer,
        accounts: { from: updatedFrom, to: updatedTo },
      });
    } catch (transferError) {
      // Compensating rollback if destination update or transfer ledger write failed
      try {
        await Account.findOneAndUpdate(
          { _id: fromAcc._id, user: req.user._id },
          { $set: { balance: Number(fromAcc.balance) } }
        );
        if (updatedTo) {
          await Account.findOneAndUpdate(
            { _id: toAcc._id, user: req.user._id },
            { $set: { balance: Number(toAcc.balance) } }
          );
        }
      } catch (rollbackError) {
        console.error('ACCOUNT TRANSFER ROLLBACK ERROR:', rollbackError.message);
      }
      throw transferError;
    }
  } catch (error) {
    console.error('ACCOUNT TRANSFER ERROR:', error.message);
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

    const existing = await Account.findOne({
      _id: req.params.id,
      user: req.user._id,
    });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }

    if (typeof AccountTransfer.countDocuments === 'function') {
      const linkedTransfers = await AccountTransfer.countDocuments({
        user: req.user._id,
        $or: [{ fromAccount: existing._id }, { toAccount: existing._id }],
      });
      if (linkedTransfers > 0) {
        return res.status(409).json({
          success: false,
          message:
            'This account has recorded transfer history and cannot be deleted without losing transfer traceability. You can edit its balance or rename it instead.',
        });
      }
    }

    const deleted = await Account.findOneAndDelete({
      _id: req.params.id,
      user: req.user._id,
    });
    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }

    if (typeof Transaction.updateMany === 'function') {
      try {
        await Transaction.updateMany(
          { user: req.user._id, account: deleted._id },
          { $set: { account: null } }
        );
      } catch (unlinkErr) {
        console.error('ACCOUNT UNLINK TRANSACTIONS ERROR:', unlinkErr.message);
      }
    }

    return res.status(200).json({
      success: true,
      message: 'Account deleted successfully',
    });
  } catch (error) {
    console.error('DELETE ACCOUNT ERROR:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to delete account.' });
  }
};
