const DEFAULT_DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

export const normalizeOrigin = (origin) =>
  typeof origin === 'string' ? origin.trim().replace(/\/+$/, '') : '';

export const getAllowedOrigins = () => {
  const configured = process.env.CLIENT_URL;

  if (typeof configured === 'string' && configured.trim()) {
    return configured
      .split(',')
      .map(normalizeOrigin)
      .filter((origin) => Boolean(origin) && origin !== '*');
  }

  if (process.env.NODE_ENV === 'production') {
    return [];
  }

  return DEFAULT_DEV_ORIGINS;
};
