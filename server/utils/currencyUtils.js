export const CURRENCY_METADATA = Object.freeze({
  LKR: { code: 'LKR', symbol: 'Rs.', decimals: 2, name: 'Sri Lankan Rupee' },
  USD: { code: 'USD', symbol: '$', decimals: 2, name: 'US Dollar' },
  EUR: { code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' },
  GBP: { code: 'GBP', symbol: '£', decimals: 2, name: 'British Pound' },
  INR: { code: 'INR', symbol: '₹', decimals: 2, name: 'Indian Rupee' },
  AUD: { code: 'AUD', symbol: 'A$', decimals: 2, name: 'Australian Dollar' },
  SGD: { code: 'SGD', symbol: 'S$', decimals: 2, name: 'Singapore Dollar' },
  JPY: { code: 'JPY', symbol: '¥', decimals: 0, name: 'Japanese Yen' },
});

export const SUPPORTED_CURRENCY_CODES = Object.freeze(
  Object.keys(CURRENCY_METADATA)
);

export const parseCurrencyCode = (value, { defaultCode = 'LKR' } = {}) => {
  if (value === undefined || value === null || value === '') {
    return { value: defaultCode };
  }

  if (typeof value !== 'string') {
    return { error: `Currency must be one of: ${SUPPORTED_CURRENCY_CODES.join(', ')}.` };
  }

  const normalized = value.trim().toUpperCase();
  if (!SUPPORTED_CURRENCY_CODES.includes(normalized)) {
    return { error: `Currency must be one of: ${SUPPORTED_CURRENCY_CODES.join(', ')}.` };
  }

  return { value: normalized };
};

export const getCurrencyDecimals = (code = 'LKR') =>
  CURRENCY_METADATA[code]?.decimals ?? 2;

export const MAX_EXCHANGE_RATE = 1_000_000;
export const MIN_EXCHANGE_RATE = 0.000001;

export const roundDecimal = (value, decimals = 2) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const factor = Math.pow(10, decimals);
  const abs = Math.abs(num);
  const scaled = abs * factor;
  // Scale epsilon proportionally so large numbers (e.g. 1e9 + 0.005) round half-up accurately
  const rounded =
    Math.sign(num) *
    (Math.round(scaled + Number.EPSILON * Math.max(1, scaled)) / factor);
  return Object.is(rounded, -0) ? 0 : rounded;
};

export const roundForCurrency = (amount, code = 'LKR') =>
  roundDecimal(amount, getCurrencyDecimals(code));

export const roundCurrency = (amount) => roundDecimal(amount, 2);

export const roundPercentage = (value, decimals = 1) =>
  roundDecimal(value, decimals);

export const convertWithExplicitRate = (
  amount,
  fromCurrency,
  toCurrency,
  exchangeRate
) => {
  if (fromCurrency === toCurrency) {
    return {
      convertedAmount: roundForCurrency(amount, toCurrency),
      exchangeRate: 1,
      isConvertedEstimate: false,
    };
  }

  const rate = Number(exchangeRate);
  if (
    !Number.isFinite(rate) ||
    rate < MIN_EXCHANGE_RATE ||
    rate > MAX_EXCHANGE_RATE
  ) {
    return {
      error: `Provide a valid exchange rate between ${MIN_EXCHANGE_RATE} and ${MAX_EXCHANGE_RATE.toLocaleString('en-US')} to convert ${fromCurrency} to ${toCurrency}.`,
    };
  }

  return {
    convertedAmount: roundForCurrency(Number(amount) * rate, toCurrency),
    exchangeRate: rate,
    isConvertedEstimate: true,
  };
};
