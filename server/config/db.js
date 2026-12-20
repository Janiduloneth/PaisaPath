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
};

const connectDB = async () => {
  if (!process.env.MONGO_URI) {
    console.error('MongoDB Connection Failed: MONGO_URI is not configured.');
    process.exit(1);
  }

  registerConnectionListeners();

  try {
    await mongoose.connect(process.env.MONGO_URI, {
      serverSelectionTimeoutMS: 10_000,
      socketTimeoutMS: 45_000,
      maxPoolSize: 10,
    });
    console.log('MongoDB Connected Successfully');
  } catch (error) {
    console.error('MongoDB Connection Failed:', sanitizeMongoMessage(error?.message));
    if (error?.name === 'MongooseServerSelectionError') {
      console.error(
        'Operational Hint: Verify MongoDB Atlas Network Access allowlist for this host egress IP and confirm the cluster is reachable.'
      );
    }
    process.exit(1);
  }
};

export default connectDB;