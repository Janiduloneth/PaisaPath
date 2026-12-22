export const DEFAULT_TIME_ZONE = 'Asia/Colombo';

const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const COLOMBO_UTC_OFFSET = '+05:30';

const dateKeyFormatters = new Map();
const displayFormatters = new Map();

const getDateKeyFormatter = (timeZone) => {
  let formatter = dateKeyFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    if (dateKeyFormatters.size < 32) {
      dateKeyFormatters.set(timeZone, formatter);
    }
  }
  return formatter;
};

const getDisplayFormatter = (options, timeZone) => {
  const cacheKey = `${timeZone}|${JSON.stringify(options)}`;
  let formatter = displayFormatters.get(cacheKey);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      ...options,
      timeZone,
    });
    if (displayFormatters.size < 64) {
      displayFormatters.set(cacheKey, formatter);
    }
  }
  return formatter;
};

const pad2 = (value) => String(value).padStart(2, '0');

const formatUtcDateKey = (utcDate) =>
  `${utcDate.getUTCFullYear()}-${pad2(utcDate.getUTCMonth() + 1)}-${pad2(
    utcDate.getUTCDate()
  )}`;

const parseDateKeyParts = (dateKey) => {
  const match = DATE_KEY_PATTERN.exec(dateKey);
  if (!match) return null;

  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
};

const isValidCalendarParts = ({ year, month, day }) => {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
};

// Convert a Date or ISO/date-only value into a YYYY-MM-DD key in Asia/Colombo
export const getColomboDateKey = (value, timeZone = DEFAULT_TIME_ZONE) => {
  if (!value) return '';

  if (typeof value === 'string' && DATE_KEY_PATTERN.test(value.trim())) {
    const trimmed = value.trim();
    const parts = parseDateKeyParts(trimmed);
    return parts && isValidCalendarParts(parts) ? trimmed : '';
  }

  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';

  const parts = getDateKeyFormatter(timeZone).formatToParts(date);

  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;

  if (!year || !month || !day) return '';

  return `${year}-${month}-${day}`;
};

const formatDateKeyDisplay = (
  dateKey,
  options,
  timeZone = DEFAULT_TIME_ZONE
) => {
  const parts = parseDateKeyParts(dateKey);
  if (!parts) return '';

  const anchor = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day, 12, 0, 0)
  );

  return getDisplayFormatter(options, timeZone).format(anchor);
};

// Build exact Asia/Colombo start/end boundaries for a monthly or weekly budget period.
// Weeks run Monday 00:00:00.000+05:30 through Sunday 23:59:59.999+05:30.
export const getBudgetPeriodRange = (
  period,
  referenceDate = new Date(),
  timeZone = DEFAULT_TIME_ZONE
) => {
  const todayKey = getColomboDateKey(referenceDate, timeZone);
  const parts = parseDateKeyParts(todayKey);

  if (!parts) {
    throw new Error('Invalid reference date for budget period calculation.');
  }

  const { year, month, day } = parts;

  if (period === 'monthly') {
    const lastDayOfMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const startKey = `${year}-${pad2(month)}-01`;
    const endKey = `${year}-${pad2(month)}-${pad2(lastDayOfMonth)}`;

    return {
      period: 'monthly',
      timeZone,
      startKey,
      endKey,
      startDate: new Date(`${startKey}T00:00:00.000${COLOMBO_UTC_OFFSET}`),
      endDate: new Date(`${endKey}T23:59:59.999${COLOMBO_UTC_OFFSET}`),
      label: formatDateKeyDisplay(
        startKey,
        { month: 'long', year: 'numeric' },
        timeZone
      ),
    };
  }

  if (period === 'weekly') {
    const anchorUtc = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    const dayOfWeek = anchorUtc.getUTCDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
    const daysSinceMonday = (dayOfWeek + 6) % 7;

    const mondayUtc = new Date(
      Date.UTC(year, month - 1, day - daysSinceMonday, 12, 0, 0)
    );
    const sundayUtc = new Date(
      Date.UTC(year, month - 1, day - daysSinceMonday + 6, 12, 0, 0)
    );

    const startKey = formatUtcDateKey(mondayUtc);
    const endKey = formatUtcDateKey(sundayUtc);

    const sameYear = mondayUtc.getUTCFullYear() === sundayUtc.getUTCFullYear();
    const startLabel = formatDateKeyDisplay(
      startKey,
      sameYear
        ? { month: 'short', day: '2-digit' }
        : { month: 'short', day: '2-digit', year: 'numeric' },
      timeZone
    );
    const endLabel = formatDateKeyDisplay(
      endKey,
      { month: 'short', day: '2-digit', year: 'numeric' },
      timeZone
    );

    return {
      period: 'weekly',
      timeZone,
      startKey,
      endKey,
      startDate: new Date(`${startKey}T00:00:00.000${COLOMBO_UTC_OFFSET}`),
      endDate: new Date(`${endKey}T23:59:59.999${COLOMBO_UTC_OFFSET}`),
      label: `${startLabel} – ${endLabel}`,
    };
  }

  throw new Error('Budget period must be monthly or weekly.');
};

export const isDateInBudgetRange = (
  value,
  range,
  timeZone = DEFAULT_TIME_ZONE
) => {
  const dateKey = getColomboDateKey(value, timeZone);
  if (!dateKey || !range?.startKey || !range?.endKey) return false;

  return dateKey >= range.startKey && dateKey <= range.endKey;
};
