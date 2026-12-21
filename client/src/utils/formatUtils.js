export const CURRENCY_MAP = Object.freeze({
  LKR: { code: 'LKR', symbol: 'Rs.', decimals: 2, name: 'Sri Lankan Rupee' },
  USD: { code: 'USD', symbol: '$', decimals: 2, name: 'US Dollar' },
  EUR: { code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' },
  GBP: { code: 'GBP', symbol: '£', decimals: 2, name: 'British Pound' },
  INR: { code: 'INR', symbol: '₹', decimals: 2, name: 'Indian Rupee' },
  AUD: { code: 'AUD', symbol: 'A$', decimals: 2, name: 'Australian Dollar' },
  SGD: { code: 'SGD', symbol: 'S$', decimals: 2, name: 'Singapore Dollar' },
  JPY: { code: 'JPY', symbol: '¥', decimals: 0, name: 'Japanese Yen' },
});

export const roundMoney = (value, decimals = 2) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const factor = Math.pow(10, decimals);
  const abs = Math.abs(num);
  const scaled = abs * factor;
  const rounded =
    Math.sign(num) *
    (Math.round(scaled + Number.EPSILON * Math.max(1, scaled)) / factor);
  return Object.is(rounded, -0) ? 0 : rounded;
};

export const formatMoney = (
  amount,
  currencyCode = 'LKR',
  { showFixedDecimals = false, showPlusSign = false } = {}
) => {
  const meta = CURRENCY_MAP[currencyCode] || CURRENCY_MAP.LKR;
  const rounded = roundMoney(amount, meta.decimals);
  const abs = Math.abs(rounded);
  const sign = rounded < 0 ? '-' : showPlusSign && rounded > 0 ? '+' : '';
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: showFixedDecimals ? meta.decimals : 0,
    maximumFractionDigits: meta.decimals,
  });
  const spacer = meta.symbol.endsWith('.') ? ' ' : '';
  return `${sign}${meta.symbol}${spacer}${formatted}`;
};

export const escapeCsvCell = (value) => {
  const str = String(value ?? '');
  const safe =
    typeof value === 'string' && /^[\s\r\n]*[=+\-@\t\r]/.test(str)
      ? `'${str}`
      : str;
  return `"${safe.replace(/"/g, '""')}"`;
};
