import mongoose from 'mongoose';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';

let listenersRegistered = false;

export const sanitizeMongoMessage = (message) => sanitizeLogMessage(message);

const registerConnectionListeners = () => {
  if (listenersRegistered) return;
  listenersRegistered = true;

  mongoose.connection.on('error', (error) => {
    console.error('MongoDB Runtime Error:', sanitizeMongoMessage(error?.message));
  });

  mongoose.connection.on('disconnected', () => {
    console.warn('MongoDB connection lost (disconnected).');
  });

  mongoose.connection.on('reconnected', () => {
    console.log('MongoDB reconnected successfully.');
  });
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const parseBoundedInt = (raw, { defaultValue, min, max }) => {
  if (raw === undefined || raw === null) return defaultValue;
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) return defaultValue;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min) return defaultValue;
  return Math.min(max, parsed);
};

/**
 * Builds hardened MongoDB/Mongoose connection options from environment variables
 * with strict safe bounds. Never logs or returns raw credentials/env values.
 */
export const buildMongoConnectionOptions = (env = process.env) => {
  const isProduction = env?.NODE_ENV === 'production';

  const maxPoolSize = parseBoundedInt(env?.MONGO_MAX_POOL_SIZE, {
    defaultValue: 25,
    min: 5,
    max: 100,
  });

  const requestedMinPool = parseBoundedInt(env?.MONGO_MIN_POOL_SIZE, {
    defaultValue: isProduction ? 2 : 0,
    min: 0,
    max: maxPoolSize,
  });
  const minPoolSize = Math.min(requestedMinPool, maxPoolSize);

  const maxIdleTimeMS = parseBoundedInt(env?.MONGO_MAX_IDLE_TIME_MS, {
    defaultValue: 60_000,
    min: 10_000,
    max: 300_000,
  });

  const connectTimeoutMS = parseBoundedInt(env?.MONGO_CONNECT_TIMEOUT_MS, {
    defaultValue: 10_000,
    min: 2_000,
    max: 60_000,
  });

  const serverSelectionTimeoutMS = parseBoundedInt(
    env?.MONGO_SERVER_SELECTION_TIMEOUT_MS,
    {
      defaultValue: 10_000,
      min: 2_000,
      max: 60_000,
    }
  );

  const socketTimeoutMS = parseBoundedInt(env?.MONGO_SOCKET_TIMEOUT_MS, {
    defaultValue: 45_000,
    min: 5_000,
    max: 120_000,
  });

  return {
    maxPoolSize,
    minPoolSize,
    maxIdleTimeMS,
    connectTimeoutMS,
    serverSelectionTimeoutMS,
    socketTimeoutMS,
    heartbeatFrequencyMS: 10_000,
    retryWrites: true,
    retryReads: true,
    // Disable automatic index builds at production boot to avoid startup locks on Atlas
    autoIndex: !isProduction,
  };
};

const connectDB = async () => {
  if (!process.env.MONGO_URI) {
    console.error('MongoDB Connection Failed: MONGO_URI is not configured.');
    process.exit(1);
  }

  registerConnectionListeners();

  const maxAttempts = parseBoundedInt(process.env.MONGO_CONNECT_RETRIES, {
    defaultValue: 3,
    min: 1,
    max: 5,
  });
  const connectionOptions = buildMongoConnectionOptions(process.env);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await mongoose.connect(process.env.MONGO_URI, connectionOptions);
      console.log('MongoDB Connected Successfully');
      return;
    } catch (error) {
      console.error(
        `MongoDB Connection Attempt ${attempt}/${maxAttempts} Failed:`,
        sanitizeMongoMessage(error?.message)
      );
      if (error?.name === 'MongooseServerSelectionError') {
        console.error(
          'Operational Hint: Verify MongoDB Atlas Network Access allowlist for this host egress IP and confirm the cluster is reachable.'
        );
      }

      if (attempt < maxAttempts) {
        await sleep(2000 * attempt);
      } else {
        process.exit(1);
      }
    }
  }
};

export default connectDB;