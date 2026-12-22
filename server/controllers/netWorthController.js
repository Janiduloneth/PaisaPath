import NetWorthItem from '../models/NetWorthItem.js';
import NetWorthSnapshot from '../models/NetWorthSnapshot.js';
import DebtAccount from '../models/DebtAccount.js';
import { getColomboTodayKey } from '../utils/recurringDateUtils.js';
import { roundCurrency } from '../utils/currencyUtils.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import { execLean, isModelMethodAvailable } from '../utils/queryHelpers.js';
import { createPerUserSyncCoordinator } from '../utils/syncCoordinator.js';
import {
  isPlainObject,
  isValidObjectId,
  parseDateKeyString,
  parseNonNegativeAmount,
  parseOptionalString,
  parseRequiredString,
} from '../utils/validation.js';

const netWorthSnapshotCoordinator = createPerUserSyncCoordinator();

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const toPlain = (doc) => (typeof doc?.toObject === 'function' ? doc.toObject() : doc);

const ITEM_TYPES = Object.freeze(['asset', 'liability']);
const VALUATION_TYPES = Object.freeze(['verified', 'estimate']);

export const computeNetWorthSummary = (items = [], debts = []) => {
  let totalAssets = 0;
  let verifiedAssets = 0;
  let estimatedAssets = 0;
  let manualLiabilities = 0;
  let verifiedLiabilities = 0;
  let estimatedLiabilities = 0;

  for (const raw of items) {
    const item = toPlain(raw);
    const val = Number(item.value) || 0;
    if (item.itemType === 'asset') {
      totalAssets += val;
      if (item.valuationType === 'verified') verifiedAssets += val;
      else estimatedAssets += val;
    } else if (item.itemType === 'liability') {
      manualLiabilities += val;
      if (item.valuationType === 'verified') verifiedLiabilities += val;
      else estimatedLiabilities += val;
    }
  }

  const activeDebtsTotal = debts
    .map(toPlain)
    .filter((d) => d.status === 'active')
    .reduce((sum, d) => sum + (Number(d.principalBalance) || 0), 0);

  const totalVerifiedLiabilities = roundCurrency(
    verifiedLiabilities + activeDebtsTotal
  );
  const totalEstimatedLiabilities = roundCurrency(estimatedLiabilities);
  const totalLiabilities = roundCurrency(
    totalVerifiedLiabilities + totalEstimatedLiabilities
  );
  totalAssets = roundCurrency(totalAssets);
  const netWorth = roundCurrency(totalAssets - totalLiabilities);

  return {
    totalAssets,
    verifiedAssets: roundCurrency(verifiedAssets),
    estimatedAssets: roundCurrency(estimatedAssets),
    manualLiabilities: roundCurrency(manualLiabilities),
    debtAccountsLiabilities: roundCurrency(activeDebtsTotal),
    verifiedLiabilities: totalVerifiedLiabilities,
    estimatedLiabilities: totalEstimatedLiabilities,
    totalLiabilities,
    netWorth,
    hasEstimatedValues: estimatedAssets > 0 || estimatedLiabilities > 0,
  };
};

const SNAPSHOT_UPSERT_MAX_ATTEMPTS = 3;
export const MAX_NET_WORTH_SNAPSHOT_HISTORY = 365;

const runUpsertTodaySnapshot = async (userId) => {
  for (let attempt = 1; attempt <= SNAPSHOT_UPSERT_MAX_ATTEMPTS; attempt += 1) {
    const [items, debts] = await Promise.all([
      execLean(
        NetWorthItem.find({ user: userId }),
        'itemType value valuationType'
      ),
      execLean(
        DebtAccount.find({ user: userId, status: 'active' }),
        'status principalBalance'
      ),
    ]);

    const summary = computeNetWorthSummary(
      Array.isArray(items) ? items : [],
      Array.isArray(debts) ? debts : []
    );
    const todayKey = getColomboTodayKey();

    try {
      await NetWorthSnapshot.findOneAndUpdate(
        { user: userId, snapshotDate: todayKey },
        {
          $set: {
            user: userId,
            snapshotDate: todayKey,
            totalAssets: summary.totalAssets,
            totalLiabilities: summary.totalLiabilities,
            netWorth: summary.netWorth,
            verifiedAssets: summary.verifiedAssets,
            estimatedAssets: summary.estimatedAssets,
          },
        },
        { upsert: true, returnDocument: 'after' }
      );

      return summary;
    } catch (error) {
      // MongoDB findOneAndUpdate({ upsert: true }) can raise E11000 when two concurrent
      // mutations race to insert the first snapshot for a new Asia/Colombo calendar day.
      // Re-read the latest NetWorthItem + DebtAccount totals and retry cleanly.
      if (error?.code === 11000 && attempt < SNAPSHOT_UPSERT_MAX_ATTEMPTS) {
        continue;
      }
      throw error;
    }
  }
};

export const upsertTodaySnapshot = (userId) =>
  netWorthSnapshotCoordinator.run(userId, [userId], runUpsertTodaySnapshot);

export const safeRefreshTodaySnapshot = async (userId) => {
  if (
    !userId ||
    !isModelMethodAvailable(NetWorthSnapshot, 'findOneAndUpdate') ||
    !isModelMethodAvailable(NetWorthItem, 'find') ||
    !isModelMethodAvailable(DebtAccount, 'find')
  ) {
    return null;
  }

  try {
    return await upsertTodaySnapshot(userId);
  } catch (snapshotError) {
    console.error(
      'NET WORTH SNAPSHOT REFRESH ERROR:',
      sanitizeLogMessage(snapshotError)
    );
    return null;
  }
};

// GET /api/net-worth
export const getNetWorthOverview = async (req, res) => {
  try {
    const descSnapQuery = NetWorthSnapshot.find({ user: req.user._id }).sort({
      snapshotDate: -1,
    });
    const useBoundedHistory = typeof descSnapQuery?.limit === 'function';

    const [rawItems, rawDebts, rawSnapshots] = await Promise.all([
      execLean(NetWorthItem.find({ user: req.user._id }).sort({ createdAt: -1 })),
      execLean(
        DebtAccount.find({ user: req.user._id }),
        '_id status principalBalance'
      ),
      execLean(
        useBoundedHistory
          ? descSnapQuery.limit(MAX_NET_WORTH_SNAPSHOT_HISTORY)
          : NetWorthSnapshot.find({ user: req.user._id }).sort({
              snapshotDate: 1,
            })
      ),
    ]);

    const items = Array.isArray(rawItems) ? rawItems : [];
    const debts = Array.isArray(rawDebts) ? rawDebts : [];
    const snapshots = Array.isArray(rawSnapshots)
      ? useBoundedHistory
        ? [...rawSnapshots].reverse()
        : rawSnapshots
      : [];
    const summary = computeNetWorthSummary(items, debts);

    return res.status(200).json({
      success: true,
      summary,
      items,
      history: snapshots,
    });
  } catch (error) {
    console.error('GET NET WORTH ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve net worth overview.',
    });
  }
};

// POST /api/net-worth/items
export const createNetWorthItem = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const { name, itemType, category, value, valuationType, lastValuedDate, notes } =
      req.body;

    const parsedName = parseRequiredString(name, 'Name', {
      minLength: 1,
      maxLength: 120,
    });
    if (parsedName.error) {
      return res.status(400).json({ success: false, message: parsedName.error });
    }

    const normalizedType =
      typeof itemType === 'string' ? itemType.trim().toLowerCase() : '';
    if (!ITEM_TYPES.includes(normalizedType)) {
      return res.status(400).json({
        success: false,
        message: 'Item type must be asset or liability.',
      });
    }

    const parsedCategory = parseRequiredString(
      category || (normalizedType === 'asset' ? 'Cash & Bank' : 'Other Liability'),
      'Category',
      { minLength: 1, maxLength: 80 }
    );
    if (parsedCategory.error) {
      return res.status(400).json({
        success: false,
        message: parsedCategory.error,
      });
    }

    const parsedValue = parseNonNegativeAmount(value, 'Valuation');
    if (parsedValue.error) {
      return res.status(400).json({ success: false, message: parsedValue.error });
    }
    parsedValue.value = roundCurrency(parsedValue.value);

    const normalizedValuationType =
      typeof valuationType === 'string' && valuationType.trim()
        ? valuationType.trim().toLowerCase()
        : 'estimate';
    if (!VALUATION_TYPES.includes(normalizedValuationType)) {
      return res.status(400).json({
        success: false,
        message: 'Valuation type must be verified or estimate.',
      });
    }

    const parsedDate = parseDateKeyString(
      lastValuedDate || getColomboTodayKey(),
      'Valuation date',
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

    const created = await NetWorthItem.create({
      user: req.user._id,
      name: parsedName.value,
      itemType: normalizedType,
      category: parsedCategory.value,
      value: parsedValue.value,
      valuationType: normalizedValuationType,
      lastValuedDate: parsedDate.value,
      notes: parsedNotes.value,
    });

    const summary = await upsertTodaySnapshot(req.user._id);

    return res.status(201).json({
      success: true,
      message: `${normalizedType === 'asset' ? 'Asset' : 'Liability'} added successfully`,
      data: created,
      summary,
    });
  } catch (error) {
    console.error('CREATE NET WORTH ITEM ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to create net worth item.',
    });
  }
};

// PUT /api/net-worth/items/:id
export const updateNetWorthItem = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid net worth item ID.',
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

    if (hasOwn(req.body, 'itemType')) {
      const normalized =
        typeof req.body.itemType === 'string'
          ? req.body.itemType.trim().toLowerCase()
          : '';
      if (!ITEM_TYPES.includes(normalized)) {
        return res.status(400).json({
          success: false,
          message: 'Item type must be asset or liability.',
        });
      }
      updateFields.itemType = normalized;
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

    if (hasOwn(req.body, 'value')) {
      const parsed = parseNonNegativeAmount(req.body.value, 'Valuation');
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      updateFields.value = roundCurrency(parsed.value);
      updateFields.lastValuedDate = getColomboTodayKey();
    }

    if (hasOwn(req.body, 'valuationType')) {
      const normalized =
        typeof req.body.valuationType === 'string'
          ? req.body.valuationType.trim().toLowerCase()
          : '';
      if (!VALUATION_TYPES.includes(normalized)) {
        return res.status(400).json({
          success: false,
          message: 'Valuation type must be verified or estimate.',
        });
      }
      updateFields.valuationType = normalized;
    }

    if (hasOwn(req.body, 'lastValuedDate')) {
      const parsedDate = parseDateKeyString(
        req.body.lastValuedDate,
        'Last valued date',
        { allowNull: false }
      );
      if (parsedDate.error) {
        return res.status(400).json({ success: false, message: parsedDate.error });
      }
      updateFields.lastValuedDate = parsedDate.value;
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

    const updated = await NetWorthItem.findOneAndUpdate(
      { _id: req.params.id, user: req.user._id },
      { $set: updateFields },
      { returnDocument: 'after', runValidators: true }
    );

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: 'Net worth item not found.',
      });
    }

    const summary = await upsertTodaySnapshot(req.user._id);

    return res.status(200).json({
      success: true,
      message: 'Net worth item updated successfully',
      data: updated,
      summary,
    });
  } catch (error) {
    console.error('UPDATE NET WORTH ITEM ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to update net worth item.',
    });
  }
};

// DELETE /api/net-worth/items/:id
export const deleteNetWorthItem = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid net worth item ID.',
      });
    }

    const deleted = await NetWorthItem.findOneAndDelete({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: 'Net worth item not found.',
      });
    }

    const summary = await upsertTodaySnapshot(req.user._id);

    return res.status(200).json({
      success: true,
      message: 'Net worth item deleted successfully',
      summary,
    });
  } catch (error) {
    console.error('DELETE NET WORTH ITEM ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to delete net worth item.',
    });
  }
};
