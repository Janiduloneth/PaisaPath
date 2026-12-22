import InvestmentHolding from '../models/InvestmentHolding.js';
import {
  SUPPORTED_CURRENCY_CODES,
  parseCurrencyCode,
  roundDecimal,
  roundForCurrency,
} from '../utils/currencyUtils.js';
import { getColomboTodayKey } from '../utils/recurringDateUtils.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import { execLean } from '../utils/queryHelpers.js';
import {
  isPlainObject,
  isValidObjectId,
  parseNonNegativeAmount,
  parseOptionalString,
  parsePositiveAmount,
  parseRequiredString,
} from '../utils/validation.js';

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const toPlain = (doc) => (typeof doc?.toObject === 'function' ? doc.toObject() : doc);

const ASSET_CLASSES = Object.freeze([
  'stock',
  'etf',
  'mutual_fund',
  'bond',
  'fixed_deposit',
  'crypto',
  'gold',
  'real_estate',
  'other',
]);

// Compute holding valuation & gain/loss strictly from user-recorded prices (never invents market prices)
export const enrichHolding = (rawDoc) => {
  const holding = toPlain(rawDoc);
  const currency = holding.currency || 'LKR';
  const qty = Number(holding.quantity) || 0;
  const avgCost = Number(holding.averageCost) || 0;
  const costBasis = roundForCurrency(qty * avgCost, currency);

  const hasCurrentPrice =
    holding.currentPrice !== null &&
    holding.currentPrice !== undefined &&
    Number.isFinite(Number(holding.currentPrice));

  const currentValue = hasCurrentPrice
    ? roundForCurrency(qty * Number(holding.currentPrice), currency)
    : null;
  const unrealizedGainLoss =
    currentValue !== null
      ? roundForCurrency(currentValue - costBasis, currency)
      : null;
  const returnPercent =
    unrealizedGainLoss !== null && costBasis > 0
      ? roundDecimal((unrealizedGainLoss / costBasis) * 100, 2)
      : null;

  return {
    ...holding,
    costBasis,
    currentValue,
    unrealizedGainLoss,
    returnPercent,
    priceStatus: hasCurrentPrice ? 'manual_valuation' : 'price_not_provided',
  };
};

// POST /api/investments
export const createHolding = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ success: false, message: 'Invalid request body.' });
    }

    const {
      name,
      symbol,
      assetClass,
      quantity,
      averageCost,
      currentPrice,
      currency,
      notes,
    } = req.body;

    const parsedName = parseRequiredString(name, 'Holding name', {
      minLength: 1,
      maxLength: 120,
    });
    if (parsedName.error) {
      return res.status(400).json({ success: false, message: parsedName.error });
    }

    const parsedSymbol = parseOptionalString(symbol, 'Symbol', {
      maxLength: 24,
      defaultValue: '',
    });
    if (parsedSymbol.error) {
      return res.status(400).json({ success: false, message: parsedSymbol.error });
    }

    const normalizedClass =
      typeof assetClass === 'string' && assetClass.trim()
        ? assetClass.trim().toLowerCase()
        : 'other';
    if (!ASSET_CLASSES.includes(normalizedClass)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid asset class.',
      });
    }

    const parsedQty = parsePositiveAmount(quantity, 'Quantity', {
      min: 0.000001,
    });
    if (parsedQty.error) {
      return res.status(400).json({ success: false, message: parsedQty.error });
    }

    const parsedAvgCost = parseNonNegativeAmount(averageCost, 'Average cost');
    if (parsedAvgCost.error) {
      return res.status(400).json({ success: false, message: parsedAvgCost.error });
    }

    let parsedCurrentPrice = null;
    if (
      currentPrice !== undefined &&
      currentPrice !== null &&
      currentPrice !== ''
    ) {
      const check = parseNonNegativeAmount(currentPrice, 'Current price');
      if (check.error) {
        return res.status(400).json({ success: false, message: check.error });
      }
      parsedCurrentPrice = check.value;
    }

    const parsedCurrency = parseCurrencyCode(currency, { defaultCode: 'LKR' });
    if (parsedCurrency.error) {
      return res.status(400).json({ success: false, message: parsedCurrency.error });
    }

    const parsedNotes = parseOptionalString(notes, 'Notes', {
      maxLength: 500,
      defaultValue: '',
    });
    if (parsedNotes.error) {
      return res.status(400).json({ success: false, message: parsedNotes.error });
    }

    const created = await InvestmentHolding.create({
      user: req.user._id,
      name: parsedName.value,
      symbol: parsedSymbol.value.toUpperCase(),
      assetClass: normalizedClass,
      quantity: parsedQty.value,
      averageCost: parsedAvgCost.value,
      currentPrice: parsedCurrentPrice,
      currency: parsedCurrency.value,
      lastPriceUpdatedDate:
        parsedCurrentPrice !== null ? getColomboTodayKey() : null,
      notes: parsedNotes.value,
    });

    return res.status(201).json({
      success: true,
      message: 'Investment holding added (manual tracking only).',
      data: enrichHolding(created),
    });
  } catch (error) {
    console.error('CREATE HOLDING ERROR:', sanitizeLogMessage(error));
    if (error?.name === 'ValidationError' || error?.name === 'CastError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid investment holding data.',
      });
    }
    return res.status(500).json({
      success: false,
      message: 'Failed to create investment holding.',
    });
  }
};

// GET /api/investments
export const getPortfolio = async (req, res) => {
  try {
    const rawHoldings = await execLean(
      InvestmentHolding.find({
        user: req.user._id,
      }).sort({ createdAt: -1 })
    );

    const holdings = (Array.isArray(rawHoldings) ? rawHoldings : []).map(
      enrichHolding
    );

    // Aggregate per currency using a null-prototype map to preserve decimal accuracy and block prototype collisions
    const summaryByCurrency = Object.create(null);
    for (const h of holdings) {
      const rawCode =
        typeof h.currency === 'string' ? h.currency.trim().toUpperCase() : 'LKR';
      const code = SUPPORTED_CURRENCY_CODES.includes(rawCode) ? rawCode : 'LKR';
      if (!Object.prototype.hasOwnProperty.call(summaryByCurrency, code)) {
        summaryByCurrency[code] = {
          costBasis: 0,
          valuedCostBasis: 0,
          currentValue: 0,
          unrealizedGainLoss: 0,
          valuedHoldingsCount: 0,
          unpricedHoldingsCount: 0,
        };
      }
      const bucket = summaryByCurrency[code];
      bucket.costBasis = roundForCurrency(bucket.costBasis + h.costBasis, code);

      if (h.currentValue !== null) {
        bucket.valuedCostBasis = roundForCurrency(
          bucket.valuedCostBasis + h.costBasis,
          code
        );
        bucket.currentValue = roundForCurrency(
          bucket.currentValue + h.currentValue,
          code
        );
        bucket.unrealizedGainLoss = roundForCurrency(
          bucket.unrealizedGainLoss + h.unrealizedGainLoss,
          code
        );
        bucket.valuedHoldingsCount += 1;
      } else {
        bucket.unpricedHoldingsCount += 1;
      }
    }

    return res.status(200).json({
      success: true,
      count: holdings.length,
      disclaimer:
        'Manual portfolio tracking only — PaisaPath does not execute brokerage trades or fabricate live market prices.',
      summaryByCurrency,
      data: holdings,
    });
  } catch (error) {
    console.error('GET PORTFOLIO ERROR:', sanitizeLogMessage(error));
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve investment portfolio.',
    });
  }
};

// PUT /api/investments/:id
export const updateHolding = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid holding ID.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ success: false, message: 'Invalid request body.' });
    }

    const updateFields = {};

    if (hasOwn(req.body, 'name')) {
      const parsed = parseRequiredString(req.body.name, 'Holding name', {
        minLength: 1,
        maxLength: 120,
      });
      if (parsed.error) return res.status(400).json({ success: false, message: parsed.error });
      updateFields.name = parsed.value;
    }

    if (hasOwn(req.body, 'symbol')) {
      const parsed = parseOptionalString(req.body.symbol, 'Ticker/Symbol', {
        maxLength: 24,
        defaultValue: '',
      });
      if (parsed.error) return res.status(400).json({ success: false, message: parsed.error });
      updateFields.symbol = parsed.value.toUpperCase();
    }

    if (hasOwn(req.body, 'assetClass')) {
      const normalized =
        typeof req.body.assetClass === 'string'
          ? req.body.assetClass.trim().toLowerCase()
          : '';
      if (!ASSET_CLASSES.includes(normalized)) {
        return res.status(400).json({
          success: false,
          message: `Asset class must be one of: ${ASSET_CLASSES.join(', ')}.`,
        });
      }
      updateFields.assetClass = normalized;
    }

    if (hasOwn(req.body, 'currency')) {
      const parsedCurrency = parseCurrencyCode(req.body.currency);
      if (parsedCurrency.error) {
        return res.status(400).json({ success: false, message: parsedCurrency.error });
      }
      updateFields.currency = parsedCurrency.value;
    }

    if (hasOwn(req.body, 'quantity')) {
      const parsed = parsePositiveAmount(req.body.quantity, 'Quantity', {
        min: 0.000001,
      });
      if (parsed.error) return res.status(400).json({ success: false, message: parsed.error });
      updateFields.quantity = parsed.value;
    }

    if (hasOwn(req.body, 'averageCost')) {
      const parsed = parseNonNegativeAmount(req.body.averageCost, 'Average cost');
      if (parsed.error) return res.status(400).json({ success: false, message: parsed.error });
      updateFields.averageCost = parsed.value;
    }

    if (hasOwn(req.body, 'currentPrice')) {
      if (req.body.currentPrice === null || req.body.currentPrice === '') {
        updateFields.currentPrice = null;
        updateFields.lastPriceUpdatedDate = null;
      } else {
        const parsed = parseNonNegativeAmount(
          req.body.currentPrice,
          'Current price'
        );
        if (parsed.error) {
          return res.status(400).json({ success: false, message: parsed.error });
        }
        updateFields.currentPrice = parsed.value;
        updateFields.lastPriceUpdatedDate = getColomboTodayKey();
      }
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

    const updated = await InvestmentHolding.findOneAndUpdate(
      { _id: req.params.id, user: req.user._id },
      { $set: updateFields },
      { returnDocument: 'after', runValidators: true }
    );

    if (!updated) {
      return res.status(404).json({ success: false, message: 'Holding not found.' });
    }

    return res.status(200).json({
      success: true,
      message: 'Investment holding updated successfully',
      data: enrichHolding(updated),
    });
  } catch (error) {
    console.error('UPDATE HOLDING ERROR:', sanitizeLogMessage(error));
    if (error?.name === 'ValidationError' || error?.name === 'CastError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid investment holding data.',
      });
    }
    return res.status(500).json({
      success: false,
      message: 'Failed to update investment holding.',
    });
  }
};

// DELETE /api/investments/:id
export const deleteHolding = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid holding ID.' });
    }

    const deleted = await InvestmentHolding.findOneAndDelete({
      _id: req.params.id,
      user: req.user._id,
    });
    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Holding not found.' });
    }

    return res.status(200).json({
      success: true,
      message: 'Investment holding deleted successfully',
    });
  } catch (error) {
    console.error('DELETE HOLDING ERROR:', sanitizeLogMessage(error));
    return res.status(500).json({
      success: false,
      message: 'Failed to delete investment holding.',
    });
  }
};
