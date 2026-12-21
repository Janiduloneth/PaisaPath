import dotenv from 'dotenv';
import mongoose from 'mongoose';
import connectDB, { sanitizeMongoMessage } from './config/db.js';
import app, { getAllowedOrigins, parseTrustProxy } from './app.js';

dotenv.config({ path: new URL('./.env', import.meta.url) });

const isProduction = process.env.NODE_ENV === 'production';

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.trim().length < 32) {
  if (isProduction) {
    console.error(
      'Startup Configuration Error: JWT_SECRET must be set to a strong secret (32+ characters) in production.'
    );
    process.exit(1);
  } else if (!process.env.JWT_SECRET) {
    console.warn('Warning: JWT_SECRET is not set. Protected endpoints will reject requests.');
  }
}

if (isProduction && getAllowedOrigins().length === 0) {
  console.warn(
    'Warning: CLIENT_URL is not configured in production; browser CORS requests will be rejected.'
  );
}

const trustProxySetting = parseTrustProxy(process.env.TRUST_PROXY);
if (trustProxySetting) {
  app.set('trust proxy', trustProxySetting);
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
