import mongoose from 'mongoose';

let listenersRegistered = false;

export const sanitizeMongoMessage = (message) =>
  String(message || 'Unknown error').replace(
    /(mongodb(?:\+srv)?:\/\/)[^\s@]+@/gi,
    '$1[REDACTED]@'
  );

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

const connectDB = async () => {
  if (!process.env.MONGO_URI) {
    console.error('MongoDB Connection Failed: MONGO_URI is not configured.');
    process.exit(1);
  }

  registerConnectionListeners();

  const maxAttempts = Math.min(
    5,
    Math.max(1, Number.parseInt(process.env.MONGO_CONNECT_RETRIES || '3', 10) || 3)
  );

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await mongoose.connect(process.env.MONGO_URI, {
        serverSelectionTimeoutMS: 10_000,
        socketTimeoutMS: 45_000,
        maxPoolSize: 10,
      });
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