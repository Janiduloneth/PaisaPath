import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import {
  MAX_AMOUNT,
  isPlainObject,
  isValidObjectId,
  parseDateValue,
  parseEmail,
  parseNonNegativeAmount,
  parseOptionalString,
  parsePassword,
  parsePositiveAmount,
  parseRequiredString,
  parseTransactionType,
} from '../utils/validation.js';

describe('Input Validation Utilities', () => {
  it('isPlainObject accepts plain objects and rejects null, arrays, and primitives', () => {
    assert.equal(isPlainObject({ a: 1 }), true);
    assert.equal(isPlainObject({}), true);
    assert.equal(isPlainObject(null), false);
    assert.equal(isPlainObject(undefined), false);
    assert.equal(isPlainObject([]), false);
    assert.equal(isPlainObject('text'), false);
    assert.equal(isPlainObject(42), false);
  });

  it('isValidObjectId validates MongoDB ObjectId strings strictly', () => {
    const validId = String(new mongoose.Types.ObjectId());
    assert.equal(isValidObjectId(validId), true);
    assert.equal(isValidObjectId('not-an-object-id'), false);
    assert.equal(isValidObjectId(''), false);
    assert.equal(isValidObjectId(null), false);
    assert.equal(isValidObjectId(123456), false);
  });

  it('parseRequiredString trims valid strings and enforces bounds and type', () => {
    assert.deepEqual(parseRequiredString('  Salary  ', 'Name'), { value: 'Salary' });
    assert.ok(parseRequiredString('   ', 'Name').error);
    assert.ok(parseRequiredString(123, 'Name').error);
    assert.ok(parseRequiredString({ $ne: '' }, 'Name').error);
    assert.ok(parseRequiredString('a'.repeat(11), 'Name', { maxLength: 10 }).error);
  });

  it('parseOptionalString defaults empty/null values and rejects non-strings', () => {
    assert.deepEqual(parseOptionalString(undefined, 'Category', { defaultValue: 'Other' }), {
      value: 'Other',
    });
    assert.deepEqual(parseOptionalString(null, 'Category', { defaultValue: 'Other' }), {
      value: 'Other',
    });
    assert.deepEqual(parseOptionalString('   ', 'Category', { defaultValue: 'Other' }), {
      value: 'Other',
    });
    assert.deepEqual(parseOptionalString('  Travel  ', 'Category', { defaultValue: 'Other' }), {
      value: 'Travel',
    });
    assert.ok(parseOptionalString(42, 'Description').error);
    assert.ok(parseOptionalString('a'.repeat(21), 'Description', { maxLength: 20 }).error);
  });

  it('parseEmail normalizes valid addresses and rejects malformed or operator inputs', () => {
    assert.deepEqual(parseEmail('  Alice.Dev@Example.COM  '), {
      value: 'alice.dev@example.com',
    });
    assert.ok(parseEmail('').error);
    assert.ok(parseEmail('not-an-email').error);
    assert.ok(parseEmail('missing@tld').error);
    assert.ok(parseEmail({ $ne: '' }).error);
    assert.ok(parseEmail(`${'a'.repeat(250)}@example.com`).error);
  });

  it('parsePassword enforces registration rules and login DoS bounds', () => {
    assert.deepEqual(parsePassword('StrongPass123!', { isRegistration: true }), {
      value: 'StrongPass123!',
    });
    assert.ok(parsePassword('short7', { isRegistration: true }).error);
    assert.ok(parsePassword('        ', { isRegistration: true }).error);
    assert.ok(parsePassword('12345678', { isRegistration: true }).error);
    assert.ok(parsePassword('onlyletters', { isRegistration: true }).error);
    assert.ok(parsePassword('a'.repeat(73), { isRegistration: true }).error);
    assert.ok(parsePassword(['12345678'], { isRegistration: true }).error);

    assert.deepEqual(parsePassword('any-non-empty', { isRegistration: false }), {
      value: 'any-non-empty',
    });
    assert.ok(parsePassword('a'.repeat(129), { isRegistration: false }).error);
  });

  it('parsePositiveAmount and parseNonNegativeAmount reject invalid types and snap float drift', () => {
    assert.deepEqual(parsePositiveAmount(250, 'Amount'), { value: 250 });
    assert.deepEqual(parsePositiveAmount(' 150.50 ', 'Amount'), { value: 150.5 });
    assert.deepEqual(parsePositiveAmount(100, 'Target', { min: 1 }), { value: 100 });
    assert.ok(parsePositiveAmount(0.5, 'Target', { min: 1 }).error);

    for (const invalid of [0, -1, NaN, Infinity, -Infinity, true, false, null, undefined, '', '  ', {}, [], MAX_AMOUNT + 1]) {
      assert.ok(parsePositiveAmount(invalid, 'Amount').error, `Expected ${String(invalid)} to fail`);
    }

    assert.deepEqual(parseNonNegativeAmount(0, 'Saved amount'), { value: 0 });
    assert.deepEqual(parseNonNegativeAmount(100.1 + 0.2, 'Saved amount'), { value: 100.3 });
    assert.ok(parseNonNegativeAmount(-0.01, 'Saved amount').error);
  });

  it('parseTransactionType accepts income/expense/saving only', () => {
    assert.deepEqual(parseTransactionType('income'), { value: 'income' });
    assert.deepEqual(parseTransactionType(' EXPENSE '), { value: 'expense' });
    assert.deepEqual(parseTransactionType('saving'), { value: 'saving' });
    assert.ok(parseTransactionType('transfer').error);
    assert.ok(parseTransactionType(null).error);
  });

  it('parseDateValue validates real calendar dates, leap years, nulls, and year bounds', () => {
    const valid = parseDateValue('2026-03-01', 'Date');
    assert.equal(valid.error, undefined);
    assert.equal(valid.value.toISOString(), '2026-03-01T00:00:00.000Z');

    const leapValid = parseDateValue('2024-02-29', 'Date');
    assert.equal(leapValid.error, undefined);

    assert.ok(parseDateValue('2026-02-29', 'Date').error);
    assert.ok(parseDateValue('2026-02-31', 'Date').error);
    assert.ok(parseDateValue('2026-13-01', 'Date').error);
    assert.ok(parseDateValue('not-a-date', 'Date').error);
    assert.ok(parseDateValue('1899-01-01', 'Date').error);
    assert.ok(parseDateValue('2101-01-01', 'Date').error);
    assert.ok(parseDateValue('', 'Date', { allowNull: false }).error);

    assert.deepEqual(parseDateValue(null, 'Target date', { allowNull: true }), { value: null });
    assert.deepEqual(parseDateValue('', 'Target date', { allowNull: true }), { value: null });

    const defaulted = parseDateValue(undefined, 'Date', { defaultNow: true });
    assert.ok(defaulted.value instanceof Date);
  });
});
