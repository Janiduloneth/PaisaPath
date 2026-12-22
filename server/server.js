import dotenv from 'dotenv';
import mongoose from 'mongoose';
import connectDB, { sanitizeMongoMessage } from './config/db.js';
import app, { getAllowedOrigins, parseTrustProxy } from './app.js';

dotenv.config({ path: new URL('./.env', import.meta.url) });

const isProduction = process.env.NODE_ENV === 'production';
const PLACEHOLDER_SECRET_PATTERN = /(replace-with|changeme|your-secret|example)/i;

const trimmedJwtSecret =
  typeof process.env.JWT_SECRET === 'string' ? process.env.JWT_SECRET.trim() : '';

if (
  !trimmedJwtSecret ||
  trimmedJwtSecret.length < 32 ||
  (isProduction && PLACEHOLDER_SECRET_PATTERN.test(trimmedJwtSecret))
) {
  if (isProduction) {
    console.error(
      'Startup Configuration Error: JWT_SECRET must be set to a strong non-placeholder secret (32+ characters) in production.'
    );
    process.exit(1);
  } else if (!trimmedJwtSecret) {
    console.warn('Warning: JWT_SECRET is not set. Protected endpoints will reject requests.');
  }
}

if (isProduction && getAllowedOrigins().length === 0) {
  console.warn(
    'Warning: CLIENT_URL is not configured in production; browser CORS requests will be rejected.'
  );
}

const rawTrustProxy = process.env.TRUST_PROXY;
const trustProxySetting = parseTrustProxy(rawTrustProxy);
if (trustProxySetting) {
  app.set('trust proxy', trustProxySetting);
} else if (
  rawTrustProxy !== undefined &&
  String(rawTrustProxy).trim() !== '' &&
  !['0', 'false'].includes(String(rawTrustProxy).trim().toLowerCase())
) {
  console.warn(
    'Warning: TRUST_PROXY is invalid and was ignored (expected "true" or integer 1–10).'
  );
} else if (isProduction) {
  console.warn(
    'Warning: TRUST_PROXY is not enabled in production; behind a reverse proxy, per-IP rate limits may share one proxy IP.'
  );
}

// Server
const PORT = process.env.PORT || 5001;
let httpServer = null;
let isShuttingDown = false;

const gracefulShutdown = (signal) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`Received ${signal}. Starting graceful shutdown...`);

  const forceExitTimer = setTimeout(() => {
    console.error('Graceful shutdown timed out. Forcing exit.');
    process.exit(1);
  }, 10_000);
  if (typeof forceExitTimer.unref === 'function') {
    forceExitTimer.unref();
  }

  const closeDatabase = async () => {
    try {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.connection.close();
      }
      process.exit(0);
    } catch (err) {
      console.error(
        'Error closing MongoDB connection:',
        sanitizeMongoMessage(err?.message)
      );
      process.exit(1);
    }
  };

  if (httpServer) {
    httpServer.close(() => {
      void closeDatabase();
    });
  } else {
    void closeDatabase();
  }
};

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Promise Rejection:', sanitizeMongoMessage(reason));
  process.exit(1);
});
process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception:', sanitizeMongoMessage(error));
  process.exit(1);
});

connectDB()
  .then(() => {
    httpServer = app.listen(PORT, () => {
      console.log(`PaisaPath Server running on port ${PORT}`);
    });
  })
  .catch((error) => {
    console.error('Fatal startup error:', sanitizeMongoMessage(error?.message));
    process.exit(1);
  });
