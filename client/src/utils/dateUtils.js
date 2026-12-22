
export const DEFAULT_TIME_ZONE = 'Asia/Colombo';

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_KEY_PATTERN = /^\d{4}-\d{2}$/;
const MAX_FORMATTER_CACHE_SIZE = 64;
const dateFormatterCache = new Map();

const getCachedDateFormatter = (locale, options) => {
  const sortedEntries = Object.keys(options)
    .sort()
    .map((key) => `${key}:${String(options[key])}`)
    .join('|');
  const cacheKey = `${locale}::${sortedEntries}`;
  let formatter = dateFormatterCache.get(cacheKey);
  if (!formatter) {
    if (dateFormatterCache.size >= MAX_FORMATTER_CACHE_SIZE) {
      const oldestKey = dateFormatterCache.keys().next().value;
      dateFormatterCache.delete(oldestKey);
    }
    formatter = new Intl.DateTimeFormat(locale, options);
    dateFormatterCache.set(cacheKey, formatter);
  }
  return formatter;
};

// Convert a date into a YYYY-MM-DD key safely
export const getDateKey = (value, timeZone = DEFAULT_TIME_ZONE) => {
  if (!value) return '';

  if (typeof value === 'string' && DATE_KEY_PATTERN.test(value.trim())) {
    return value.trim();
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return '';

  const parts = getCachedDateFormatter('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const year = parts.find((part) => part.type === 'year').value;
  const month = parts.find((part) => part.type === 'month').value;
  const day = parts.find((part) => part.type === 'day').value;

  return `${year}-${month}-${day}`;
};

// Get the month key (YYYY-MM)
export const getMonthKey = (value, timeZone = DEFAULT_TIME_ZONE) => {
  if (typeof value === 'string' && MONTH_KEY_PATTERN.test(value.trim())) {
    return value.trim();
  }

  const dateKey = getDateKey(value, timeZone);

  return dateKey ? dateKey.slice(0, 7) : '';
};

// Get the year key (YYYY)
export const getYearKey = (value, timeZone = DEFAULT_TIME_ZONE) => {
  const dateKey = getDateKey(value, timeZone);

  return dateKey ? dateKey.slice(0, 4) : '';
};

// Check whether a transaction falls within a date range
export const isWithinDateRange = (
  value,
  startDate,
  endDate,
  timeZone = DEFAULT_TIME_ZONE
) => {
  const dateKey = getDateKey(value, timeZone);

  if (!dateKey) return false;

  if (startDate && dateKey < startDate) return false;
  if (endDate && dateKey > endDate) return false;

  return true;
};

// Format a date value consistently in the configured timezone
export const formatDisplayDate = (
  value,
  locale = 'en-US',
  options = { month: 'short', day: '2-digit', year: 'numeric' },
  timeZone = DEFAULT_TIME_ZONE
) => {
  if (!value) return '';

  let date;
  if (typeof value === 'string' && DATE_KEY_PATTERN.test(value.trim())) {
    date = new Date(`${value.trim()}T12:00:00Z`);
  } else {
    date = new Date(value);
  }

  if (Number.isNaN(date.getTime())) return '';

  return getCachedDateFormatter(locale, {
    ...options,
    timeZone,
  }).format(date);
};

// Format a YYYY-MM month key into a human-readable label
export const formatMonthLabel = (
  monthKey,
  locale = 'en-US',
  options = { month: 'long', year: 'numeric' },
  timeZone = DEFAULT_TIME_ZONE
) => {
  if (!monthKey || !MONTH_KEY_PATTERN.test(monthKey)) return '';

  const [year, month] = monthKey.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, 1, 12, 0, 0));

  return getCachedDateFormatter(locale, {
    ...options,
    timeZone,
  }).format(date);
};

// Build the last N month keys and labels in the configured timezone
export const getRecentMonthKeys = (
  count = 6,
  referenceDate = new Date(),
  locale = 'en-US',
  timeZone = DEFAULT_TIME_ZONE
) => {
  const currentMonthKey = getMonthKey(referenceDate, timeZone);
  if (!currentMonthKey) return [];

  const [year, month] = currentMonthKey.split('-').map(Number);

  return Array.from({ length: count }, (_, index) => {
    const date = new Date(
      Date.UTC(year, month - 1 - (count - 1 - index), 1, 12, 0, 0)
    );
    const key = getMonthKey(date, timeZone);

    return {
      key,
      label: formatMonthLabel(
        key,
        locale,
        { month: 'short', year: '2-digit' },
        timeZone
      ),
    };
  });
};

// Sort date values newest-first safely
export const compareDatesDesc = (a, b) => {
  const timeA = a ? new Date(a).getTime() : 0;
  const timeB = b ? new Date(b).getTime() : 0;

  return (Number.isFinite(timeB) ? timeB : 0) - (Number.isFinite(timeA) ? timeA : 0);
};

// Get the Monday–Sunday week date keys (YYYY-MM-DD) in the configured timezone
export const getWeekRange = (
  referenceDate = new Date(),
  timeZone = DEFAULT_TIME_ZONE
) => {
  const todayKey = getDateKey(referenceDate, timeZone);
  if (!todayKey) return { startDate: '', endDate: '' };

  const [year, month, day] = todayKey.split('-').map(Number);
  const anchorUtc = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  const dayOfWeek = anchorUtc.getUTCDay();
  const daysSinceMonday = (dayOfWeek + 6) % 7;

  const mondayUtc = new Date(
    Date.UTC(year, month - 1, day - daysSinceMonday, 12, 0, 0)
  );
  const sundayUtc = new Date(
    Date.UTC(year, month - 1, day - daysSinceMonday + 6, 12, 0, 0)
  );

  return {
    startDate: getDateKey(mondayUtc, timeZone),
    endDate: getDateKey(sundayUtc, timeZone),
  };
};
