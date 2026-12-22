import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import {
  MAX_AMOUNT,
  parseDateKeyString,
  parseDateValue,
  parsePositiveAmount,
} from '../utils/validation.js';
import {
  getColomboDateKey,
  getBudgetPeriodRange,
} from '../utils/budgetDateUtils.js';
import {
  getOccurrenceDateKey,
  findFirstOccurrenceOnOrAfter,
} from '../utils/recurringDateUtils.js';
import {
  CURRENCY_METADATA,
  SUPPORTED_CURRENCY_CODES,
  MIN_EXCHANGE_RATE,
  MAX_EXCHANGE_RATE,
  parseCurrencyCode,
  roundDecimal,
  roundForCurrency,
  convertWithExplicitRate,
} from '../utils/currencyUtils.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'phase3d-boundary-edge-cases-test-secret-32chars';

describe('Phase 3D — Boundary, Precision, Timezone & Payload Edge Cases', () => {
  let prevJwtSecret;
  let userId;
  let token;
  let restoreUser;

  beforeEach(() => {
    prevJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    userId = new mongoose.Types.ObjectId();
    token = jwt.sign({ id: String(userId), tv: 0 }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
      issuer: 'paisapath-api',
      audience: 'paisapath-client',
    });

    restoreUser = stubProperties(User, {
      findById(id) {
        const u =
          String(id) === String(userId)
            ? {
                _id: userId,
                name: 'Boundary User',
                email: 'boundary@example.com',
                tokenVersion: 0,
              }
            : null;
        return {
          select: async () => u,
          lean: async () => u,
        };
      },
    });
  });

  afterEach(() => {
    restoreUser();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('handles leap-day anchors, month-end clamping, invalid calendar dates, and Asia/Colombo UTC+05:30 boundaries', () => {
    // Leap-day yearly anchor: 2024-02-29 -> non-leap years clamp to Feb 28, leap year 2028 restores Feb 29
    assert.equal(getOccurrenceDateKey('2024-02-29', 'yearly', 0), '2024-02-29');
    assert.equal(getOccurrenceDateKey('2024-02-29', 'yearly', 1), '2025-02-28');
    assert.equal(getOccurrenceDateKey('2024-02-29', 'yearly', 4), '2028-02-29');

    // Month-end monthly anchor: Jan 31 -> Feb 28 -> Mar 31 -> Apr 30
    assert.equal(getOccurrenceDateKey('2026-01-31', 'monthly', 1), '2026-02-28');
    assert.equal(getOccurrenceDateKey('2026-01-31', 'monthly', 2), '2026-03-31');
    assert.equal(getOccurrenceDateKey('2026-01-31', 'monthly', 3), '2026-04-30');

    // Fast-forward occurrence lookup across multi-year gap
    const jumped = findFirstOccurrenceOnOrAfter('2024-01-31', 'monthly', '2026-02-15');
    assert.deepEqual(jumped, { stepIndex: 25, dateKey: '2026-02-28' });

    // Invalid calendar dates & out-of-range years rejected cleanly
    assert.ok(parseDateKeyString('2026-02-29', 'Date').error);
    assert.ok(parseDateKeyString('2026-04-31', 'Date').error);
    assert.ok(parseDateKeyString('1899-12-31', 'Date').error);
    assert.ok(parseDateKeyString('2101-01-01', 'Date').error);
    assert.ok(parseDateValue('2026-02-29', 'Date').error);
    assert.equal(parseDateKeyString('2024-02-29', 'Date').value, '2024-02-29');

    // Asia/Colombo year-end midnight boundary (UTC+05:30)
    assert.equal(getColomboDateKey('2026-12-31T18:29:59.999Z'), '2026-12-31');
    assert.equal(getColomboDateKey('2026-12-31T18:30:00.000Z'), '2027-01-01');

    // Cross-year weekly budget period range (2026-12-31 is Thursday -> Mon Dec 28, 2026 to Sun Jan 03, 2027)
    const crossYearWeek = getBudgetPeriodRange(
      'weekly',
      new Date('2026-12-31T12:00:00.000Z')
    );
    assert.equal(crossYearWeek.startKey, '2026-12-28');
    assert.equal(crossYearWeek.endKey, '2027-01-03');
  });

  it('enforces multi-currency precision, zero-decimal JPY rounding, exchange-rate bounds, and large-value half-up rounding', () => {
    assert.equal(SUPPORTED_CURRENCY_CODES.length, 8);
    assert.equal(CURRENCY_METADATA.JPY.decimals, 0);
    assert.equal(roundForCurrency(1549.49, 'JPY'), 1549);
    assert.equal(roundForCurrency(1549.5, 'JPY'), 1550);
    assert.equal(roundDecimal(1.005, 2), 1.01);
    assert.equal(roundDecimal(-0, 2), 0);
    assert.equal(roundDecimal(999_999_999.005, 2), 999_999_999.01);

    assert.equal(parseCurrencyCode(' usd ').value, 'USD');
    assert.ok(parseCurrencyCode('BTC').error);

    // Same-currency conversion ignores external rate and marks isConvertedEstimate=false
    assert.deepEqual(convertWithExplicitRate(100.456, 'LKR', 'LKR', 999), {
      convertedAmount: 100.46,
      exchangeRate: 1,
      isConvertedEstimate: false,
    });

    // Cross-currency conversion into zero-decimal JPY rounds to whole Yen
    const usdToJpy = convertWithExplicitRate(125.5, 'USD', 'JPY', 153.45);
    assert.equal(usdToJpy.convertedAmount, 19258);
    assert.equal(usdToJpy.isConvertedEstimate, true);

    // Out-of-bounds exchange rates rejected
    assert.ok(convertWithExplicitRate(100, 'USD', 'LKR', 0).error);
    assert.ok(convertWithExplicitRate(100, 'USD', 'LKR', MIN_EXCHANGE_RATE / 10).error);
    assert.ok(convertWithExplicitRate(100, 'USD', 'LKR', MAX_EXCHANGE_RATE + 1).error);
  });

  it('rejects amounts exceeding MAX_AMOUNT (1 trillion) across financial mutation endpoints', async () => {
    const overMax = MAX_AMOUNT + 100;
    assert.equal(parsePositiveAmount(MAX_AMOUNT, 'Amount').value, MAX_AMOUNT);
    assert.ok(parsePositiveAmount(overMax, 'Amount').error);

    const endpoints = [
      {
        url: '/api/transactions',
        body: { name: 'Huge Tx', amount: overMax, category: 'Salary', type: 'income', date: '2026-12-20' },
      },
      {
        url: '/api/budgets',
        body: { period: 'monthly', scope: 'overall', amount: overMax },
      },
      {
        url: '/api/savings-goals',
        body: { name: 'Huge Goal', targetAmount: overMax, savedAmount: 0 },
      },
      {
        url: '/api/recurring-transactions',
        body: { name: 'Huge Rec', amount: overMax, category: 'Rent', type: 'expense', frequency: 'monthly', startDate: '2026-12-20' },
      },
      {
        url: '/api/bills',
        body: { name: 'Huge Bill', kind: 'bill', amount: overMax, category: 'Bills', billingFrequency: 'monthly', dueDate: '2026-12-20' },
      },
      {
        url: '/api/debts',
        body: { name: 'Huge Debt', debtType: 'personal_loan', principalBalance: overMax, interestRate: 10, minimumPayment: 1000 },
      },
      {
        url: '/api/net-worth/items',
        body: { name: 'Huge Asset', itemType: 'asset', category: 'Cash', value: overMax },
      },
      {
        url: '/api/accounts',
        body: { name: 'Huge Account', accountType: 'bank', currency: 'LKR', balance: overMax },
      },
    ];

    for (const ep of endpoints) {
      const res = await invokeApp(app, {
        method: 'POST',
        url: ep.url,
        headers: { Authorization: `Bearer ${token}` },
        body: ep.body,
      });
      assert.equal(res.status, 400, `Expected 400 for over-MAX_AMOUNT on ${ep.url}, got ${res.status}`);
    }
  });

  it('rejects malformed JSON (400), oversized JSON payloads >100kb (413), and invalid ObjectIds (400)', async () => {
    const malformed = await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      rawBody: '{"name":"Broken JSON", "amount": 100',
    });
    assert.equal(malformed.status, 400);
    assert.match(malformed.body.message, /invalid json/i);

    const oversized = await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      rawBody: JSON.stringify({
        name: 'Oversized Payload',
        amount: 100,
        category: 'Food',
        type: 'expense',
        description: 'x'.repeat(110_000),
      }),
    });
    assert.equal(oversized.status, 413);

    const invalidIdRoutes = [
      { method: 'PUT', url: '/api/transactions/not-an-object-id', body: { name: 'X' } },
      { method: 'DELETE', url: '/api/budgets/not-an-object-id' },
      { method: 'POST', url: '/api/savings-goals/not-an-object-id/add-money', body: { amount: 100 } },
      { method: 'PATCH', url: '/api/bills/not-an-object-id/pay' },
      { method: 'PATCH', url: '/api/debts/not-an-object-id/payment', body: { amount: 100 } },
      { method: 'DELETE', url: '/api/accounts/not-an-object-id' },
      { method: 'DELETE', url: '/api/investments/not-an-object-id' },
    ];

    for (const route of invalidIdRoutes) {
      const res = await invokeApp(app, {
        method: route.method,
        url: route.url,
        headers: { Authorization: `Bearer ${token}` },
        body: route.body,
      });
      assert.equal(res.status, 400, `Expected 400 for invalid ObjectId on ${route.method} ${route.url}`);
    }
  });
});
