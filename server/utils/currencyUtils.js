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

export const roundForCurrency = (amount, code = 'LKR') => {
  const num = Number(amount);
  if (!Number.isFinite(num)) return 0;
  const decimals = getCurrencyDecimals(code);
  const factor = Math.pow(10, decimals);
  return Math.round(num * factor) / factor;
};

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
  if (!Number.isFinite(rate) || rate <= 0) {
    return {
      error: `Provide a valid positive exchange rate to convert ${fromCurrency} to ${toCurrency}.`,
    };
  }

  return {
    convertedAmount: roundForCurrency(Number(amount) * rate, toCurrency),
    exchangeRate: rate,
    isConvertedEstimate: true,
  };
};
