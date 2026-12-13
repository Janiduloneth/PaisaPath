
const TIME_ZONE = 'Asia/Colombo';

// Convert a date into a YYYY-MM-DD key safely
export const getDateKey = (value) => {
  if (!value) return '';

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return '';

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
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
export const getMonthKey = (value) => {
  const dateKey = getDateKey(value);

  return dateKey ? dateKey.slice(0, 7) : '';
};

// Get the year key (YYYY)
export const getYearKey = (value) => {
  const dateKey = getDateKey(value);

  return dateKey ? dateKey.slice(0, 4) : '';
};

// Check whether a transaction falls within a date range
export const isWithinDateRange = (value, startDate, endDate) => {
  const dateKey = getDateKey(value);

  if (!dateKey) return false;

  if (startDate && dateKey < startDate) return false;
  if (endDate && dateKey > endDate) return false;

  return true;
};
