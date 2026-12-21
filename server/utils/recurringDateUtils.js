import {
  DEFAULT_TIME_ZONE,
  getColomboDateKey,
} from './budgetDateUtils.js';
import { roundCurrency } from './currencyUtils.js';

const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MIN_YEAR = 1900;
const MAX_YEAR = 2100;

const pad2 = (value) => String(value).padStart(2, '0');

export const parseDateKey = (dateKey) => {
  if (typeof dateKey !== 'string') return null;
  const match = DATE_KEY_PATTERN.exec(dateKey.trim());
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (year < MIN_YEAR || year > MAX_YEAR || month < 1 || month > 12) {
    return null;
  }

  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > maxDay) {
    return null;
  }

  return { year, month, day };
};

export const formatDateKey = (year, month, day) =>
  `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;

export const getColomboTodayKey = (referenceDate = new Date()) =>
  getColomboDateKey(referenceDate, DEFAULT_TIME_ZONE);

// Convert an Asia/Colombo calendar date key (YYYY-MM-DD) into the Date stored on Transaction.date
// Matches parseDateValue('YYYY-MM-DD') which stores YYYY-MM-DDT00:00:00.000Z (= 05:30+05:30 same day)
export const dateKeyToTransactionDate = (dateKey) => {
  const parts = parseDateKey(dateKey);
  if (!parts) {
    throw new Error('Invalid calendar date key.');
  }

  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
};

export const addDaysToDateKey = (dateKey, days) => {
  const parts = parseDateKey(dateKey);
  if (!parts) return '';

  const utc = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day + days, 12, 0, 0)
  );

  return formatDateKey(
    utc.getUTCFullYear(),
    utc.getUTCMonth() + 1,
    utc.getUTCDate()
  );
};

// Compute the Nth occurrence (0-indexed) from startDateKey preserving month-end / leap-day anchors.
// Example: monthly starting 2026-01-31 -> step 1: 2026-02-28, step 2: 2026-03-31, step 3: 2026-04-30
// Example: yearly starting 2024-02-29 -> step 1: 2025-02-28, step 4: 2028-02-29
export const getOccurrenceDateKey = (startDateKey, frequency, stepIndex) => {
  const parts = parseDateKey(startDateKey);
  if (!parts || !Number.isInteger(stepIndex) || stepIndex < 0) return '';

  if (stepIndex === 0) {
    return formatDateKey(parts.year, parts.month, parts.day);
  }

  if (frequency === 'daily') {
    return addDaysToDateKey(startDateKey, stepIndex);
  }

  if (frequency === 'weekly') {
    return addDaysToDateKey(startDateKey, stepIndex * 7);
  }

  if (frequency === 'monthly') {
    const totalMonths = parts.year * 12 + (parts.month - 1) + stepIndex;
    const targetYear = Math.floor(totalMonths / 12);
    const targetMonth = (totalMonths % 12) + 1;
    const maxDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
    const clampedDay = Math.min(parts.day, maxDay);
    return formatDateKey(targetYear, targetMonth, clampedDay);
  }

  if (frequency === 'yearly') {
    const targetYear = parts.year + stepIndex;
    const maxDay = new Date(Date.UTC(targetYear, parts.month, 0)).getUTCDate();
    const clampedDay = Math.min(parts.day, maxDay);
    return formatDateKey(targetYear, parts.month, clampedDay);
  }

  return '';
};

// Compute the earliest occurrence date key strictly >= minDateKey (or strictly > afterDateKey)
// Uses O(1) initial estimate + small step adjustment so even distant dates resolve instantly.
export const findFirstOccurrenceOnOrAfter = (
  startDateKey,
  frequency,
  minDateKey
) => {
  const start = parseDateKey(startDateKey);
  const min = parseDateKey(minDateKey);
  if (!start || !min) return null;

  const normalizedStart = formatDateKey(start.year, start.month, start.day);
  const normalizedMin = formatDateKey(min.year, min.month, min.day);

  if (normalizedStart >= normalizedMin) {
    return { stepIndex: 0, dateKey: normalizedStart };
  }

  const startMs = Date.UTC(start.year, start.month - 1, start.day);
  const minMs = Date.UTC(min.year, min.month - 1, min.day);
  const diffDays = Math.floor((minMs - startMs) / (24 * 60 * 60 * 1000));

  let step = 0;
  if (frequency === 'daily') {
    step = diffDays;
  } else if (frequency === 'weekly') {
    step = Math.floor(diffDays / 7);
  } else if (frequency === 'monthly') {
    step = Math.max(
      0,
      (min.year - start.year) * 12 + (min.month - start.month) - 1
    );
  } else if (frequency === 'yearly') {
    step = Math.max(0, min.year - start.year - 1);
  } else {
    return null;
  }

  // Advance until occurrence >= normalizedMin
  let candidate = getOccurrenceDateKey(normalizedStart, frequency, step);
  let guard = 0;
  while (candidate && candidate < normalizedMin && guard < 1000) {
    step += 1;
    candidate = getOccurrenceDateKey(normalizedStart, frequency, step);
    guard += 1;
  }

  if (!candidate || candidate < normalizedMin) return null;

  return { stepIndex: step, dateKey: candidate };
};

// Find the next occurrence strictly AFTER currentDateKey using the rule's startDateKey anchor
export const getNextOccurrenceAfter = (
  startDateKey,
  frequency,
  currentDateKey
) => {
  const nextDayKey = addDaysToDateKey(currentDateKey, 1);
  if (!nextDayKey) return '';

  const found = findFirstOccurrenceOnOrAfter(
    startDateKey,
    frequency,
    nextDayKey
  );
  return found ? found.dateKey : '';
};

// Monthly equivalent estimate for summary dashboards (transparent standard conversion)
export const estimateMonthlyAmount = (amount, frequency) => {
  const value = Number(amount) || 0;
  if (value <= 0) return 0;

  switch (frequency) {
    case 'daily':
      return roundCurrency(value * 30);
    case 'weekly':
      return roundCurrency(value * (52 / 12));
    case 'monthly':
      return roundCurrency(value);
    case 'yearly':
      return roundCurrency(value / 12);
    default:
      return 0;
  }
};
