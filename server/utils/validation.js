import mongoose from 'mongoose';
import { roundCurrency } from './currencyUtils.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export const TRANSACTION_TYPES = Object.freeze(['income', 'expense', 'saving']);
export const BUDGET_PERIODS = Object.freeze(['monthly', 'weekly']);
export const BUDGET_SCOPES = Object.freeze(['overall', 'category']);
export const RECURRING_FREQUENCIES = Object.freeze([
  'daily',
  'weekly',
  'monthly',
  'yearly',
]);
export const RECURRING_TRANSACTION_TYPES = Object.freeze(['income', 'expense']);
export const RECURRING_STATUSES = Object.freeze([
  'active',
  'paused',
  'cancelled',
  'completed',
]);
export const BILL_KINDS = Object.freeze(['bill', 'subscription']);
export const BILLING_FREQUENCIES = Object.freeze([
  'one_time',
  'weekly',
  'monthly',
  'quarterly',
  'yearly',
]);

export const MAX_AMOUNT = 1_000_000_000_000; // 1 trillion upper safety bound
const MIN_YEAR = 1900;
const MAX_YEAR = 2100;

export const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const isValidObjectId = (id) =>
  typeof id === 'string' && mongoose.isValidObjectId(id);

export const parseRequiredString = (
  value,
  fieldLabel,
  { minLength = 1, maxLength = 200 } = {}
) => {
  if (typeof value !== 'string') {
    return { error: `${fieldLabel} must be a valid text value.` };
  }

  const trimmed = value.trim();

  if (trimmed.length < minLength) {
    return { error: `${fieldLabel} is required.` };
  }

  if (trimmed.length > maxLength) {
    return {
      error: `${fieldLabel} must be at most ${maxLength} characters.`,
    };
  }

  return { value: trimmed };
};

export const parseOptionalString = (
  value,
  fieldLabel,
  { maxLength = 500, defaultValue = '' } = {}
) => {
  if (value === undefined || value === null) {
    return { value: defaultValue };
  }

  if (typeof value !== 'string') {
    return { error: `${fieldLabel} must be a valid text value.` };
  }

  const trimmed = value.trim();

  if (trimmed.length > maxLength) {
    return {
      error: `${fieldLabel} must be at most ${maxLength} characters.`,
    };
  }

  return { value: trimmed || defaultValue };
};

export const parseEmail = (value) => {
  if (typeof value !== 'string') {
    return { error: 'Please provide a valid email address.' };
  }

  const normalized = value.trim().toLowerCase();

  if (!normalized || normalized.length > 254 || !EMAIL_PATTERN.test(normalized)) {
    return { error: 'Please provide a valid email address.' };
  }

  return { value: normalized };
};

export const parsePassword = (value, { isRegistration = false } = {}) => {
  if (typeof value !== 'string' || value.length === 0) {
    return { error: 'Password is required.' };
  }

  if (isRegistration) {
    if (value.trim().length === 0) {
      return { error: 'Password cannot be blank.' };
    }

    if (value.length < 8) {
      return { error: 'Password must be at least 8 characters.' };
    }

    if (Buffer.byteLength(value, 'utf8') > 72) {
      return { error: 'Password must be at most 72 bytes.' };
    }

    if (!/[A-Za-z]/.test(value) || !/\d/.test(value)) {
      return {
        error: 'Password must contain at least one letter and one number.',
      };
    }
  } else if (value.length > 128) {
    return { error: 'Invalid email or password.' };
  }

  return { value };
};

const normalizeCurrencyPrecision = (num) => {
  const rounded = roundCurrency(num);
  return Math.abs(num - rounded) < 1e-9 ? rounded : num;
};

const parseFiniteNumber = (value, fieldLabel) => {
  if (
    value === undefined ||
    value === null ||
    value === '' ||
    typeof value === 'boolean' ||
    typeof value === 'object'
  ) {
    return { error: `${fieldLabel} must be a valid number.` };
  }

  if (typeof value === 'string' && value.trim() === '') {
    return { error: `${fieldLabel} must be a valid number.` };
  }

  const parsed = Number(value);

  if (!Number.isFinite(parsed)) {
    return { error: `${fieldLabel} must be a valid finite number.` };
  }

  return { value: normalizeCurrencyPrecision(parsed) };
};

export const parsePositiveAmount = (
  value,
  fieldLabel,
  { min = null, max = MAX_AMOUNT } = {}
) => {
  const parsed = parseFiniteNumber(value, fieldLabel);
  if (parsed.error) return parsed;

  if (min !== null) {
    if (parsed.value < min) {
      return { error: `${fieldLabel} must be at least ${min}.` };
    }
  } else if (parsed.value <= 0) {
    return { error: `${fieldLabel} must be greater than zero.` };
  }

  if (parsed.value > max) {
    return { error: `${fieldLabel} exceeds the maximum allowed limit.` };
  }

  return parsed;
};

export const parseNonNegativeAmount = (
  value,
  fieldLabel,
  { max = MAX_AMOUNT } = {}
) => {
  const parsed = parseFiniteNumber(value, fieldLabel);
  if (parsed.error) return parsed;

  if (parsed.value < 0) {
    return { error: `${fieldLabel} cannot be negative.` };
  }

  if (parsed.value > max) {
    return { error: `${fieldLabel} exceeds the maximum allowed limit.` };
  }

  return parsed;
};

export const parseTransactionType = (value) => {
  if (typeof value !== 'string') {
    return {
      error: 'Transaction type must be income, expense, or saving.',
    };
  }

  const normalized = value.trim().toLowerCase();

  if (!TRANSACTION_TYPES.includes(normalized)) {
    return {
      error: 'Transaction type must be income, expense, or saving.',
    };
  }

  return { value: normalized };
};

export const parseBudgetPeriod = (value) => {
  if (typeof value !== 'string') {
    return {
      error: 'Budget period must be monthly or weekly.',
    };
  }

  const normalized = value.trim().toLowerCase();

  if (!BUDGET_PERIODS.includes(normalized)) {
    return {
      error: 'Budget period must be monthly or weekly.',
    };
  }

  return { value: normalized };
};

export const parseBudgetScope = (value) => {
  if (typeof value !== 'string') {
    return {
      error: 'Budget scope must be overall or category.',
    };
  }

  const normalized = value.trim().toLowerCase();

  if (!BUDGET_SCOPES.includes(normalized)) {
    return {
      error: 'Budget scope must be overall or category.',
    };
  }

  return { value: normalized };
};

export const parseRecurringFrequency = (value) => {
  if (typeof value !== 'string') {
    return {
      error: 'Frequency must be daily, weekly, monthly, or yearly.',
    };
  }

  const normalized = value.trim().toLowerCase();

  if (!RECURRING_FREQUENCIES.includes(normalized)) {
    return {
      error: 'Frequency must be daily, weekly, monthly, or yearly.',
    };
  }

  return { value: normalized };
};

export const parseRecurringTransactionType = (value) => {
  if (typeof value !== 'string') {
    return {
      error: 'Recurring transaction type must be income or expense.',
    };
  }

  const normalized = value.trim().toLowerCase();

  if (!RECURRING_TRANSACTION_TYPES.includes(normalized)) {
    return {
      error: 'Recurring transaction type must be income or expense.',
    };
  }

  return { value: normalized };
};

export const parseDateKeyString = (
  value,
  fieldLabel,
  { allowNull = false } = {}
) => {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    if (allowNull) {
      return { value: null };
    }
    return { error: `${fieldLabel} must be a valid YYYY-MM-DD date.` };
  }

  if (typeof value !== 'string') {
    return { error: `${fieldLabel} must be a valid YYYY-MM-DD date.` };
  }

  const trimmed = value.trim();
  const match = DATE_ONLY_PATTERN.exec(trimmed);

  if (!match) {
    return { error: `${fieldLabel} must be formatted as YYYY-MM-DD.` };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (year < MIN_YEAR || year > MAX_YEAR) {
    return {
      error: `${fieldLabel} must be between ${MIN_YEAR} and ${MAX_YEAR}.`,
    };
  }

  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return { error: `${fieldLabel} must be a valid calendar date.` };
  }

  return { value: trimmed };
};

export const parseBillKind = (value) => {
  if (typeof value !== 'string') {
    return { error: 'Type must be bill or subscription.' };
  }

  const normalized = value.trim().toLowerCase();
  if (!BILL_KINDS.includes(normalized)) {
    return { error: 'Type must be bill or subscription.' };
  }

  return { value: normalized };
};

export const parseBillingFrequency = (value) => {
  if (typeof value !== 'string') {
    return {
      error: 'Billing frequency must be one_time, weekly, monthly, quarterly, or yearly.',
    };
  }

  const normalized = value.trim().toLowerCase();
  if (!BILLING_FREQUENCIES.includes(normalized)) {
    return {
      error: 'Billing frequency must be one_time, weekly, monthly, quarterly, or yearly.',
    };
  }

  return { value: normalized };
};

export const parseReminderDays = (value, { defaultValue = 3 } = {}) => {
  if (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    return { value: defaultValue };
  }

  if (typeof value === 'boolean' || typeof value === 'object') {
    return { error: 'Reminder days must be a whole number between 0 and 30.' };
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 30) {
    return { error: 'Reminder days must be a whole number between 0 and 30.' };
  }

  return { value: parsed };
};

export const parseDueDayOfMonth = (
  value,
  { defaultValue = 1, allowNull = false } = {}
) => {
  if (value === undefined) {
    return { value: defaultValue };
  }

  if (value === null || (typeof value === 'string' && value.trim() === '')) {
    return { value: allowNull ? null : defaultValue };
  }

  if (typeof value === 'boolean' || typeof value === 'object') {
    return { error: 'Due day of month must be an integer between 1 and 31.' };
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 31) {
    return { error: 'Due day of month must be an integer between 1 and 31.' };
  }

  return { value: parsed };
};

export const parseDateValue = (
  value,
  fieldLabel,
  { allowNull = false, defaultNow = false } = {}
) => {
  if (value === undefined) {
    return { value: defaultNow ? new Date() : undefined };
  }

  if (value === null || (typeof value === 'string' && value.trim() === '')) {
    if (allowNull) {
      return { value: null };
    }
    return { error: `${fieldLabel} must be a valid date.` };
  }

  if (typeof value === 'boolean' || Array.isArray(value)) {
    return { error: `${fieldLabel} must be a valid date.` };
  }

  let parsedDate;

  if (typeof value === 'string') {
    const trimmed = value.trim();
    const dateOnlyMatch = DATE_ONLY_PATTERN.exec(trimmed);

    if (dateOnlyMatch) {
      const year = Number(dateOnlyMatch[1]);
      const month = Number(dateOnlyMatch[2]);
      const day = Number(dateOnlyMatch[3]);

      parsedDate = new Date(Date.UTC(year, month - 1, day));

      if (
        parsedDate.getUTCFullYear() !== year ||
        parsedDate.getUTCMonth() !== month - 1 ||
        parsedDate.getUTCDate() !== day
      ) {
        return { error: `${fieldLabel} must be a valid calendar date.` };
      }
    } else {
      parsedDate = new Date(trimmed);
    }
  } else if (value instanceof Date || typeof value === 'number') {
    parsedDate = new Date(value);
  } else {
    return { error: `${fieldLabel} must be a valid date.` };
  }

  if (Number.isNaN(parsedDate.getTime())) {
    return { error: `${fieldLabel} must be a valid date.` };
  }

  const year = parsedDate.getUTCFullYear();
  if (year < MIN_YEAR || year > MAX_YEAR) {
    return {
      error: `${fieldLabel} must be between ${MIN_YEAR} and ${MAX_YEAR}.`,
    };
  }

  return { value: parsedDate };
};
