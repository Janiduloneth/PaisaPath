import mongoose from 'mongoose';

const sanitizeMongoMessage = (message) =>
  String(message || 'Unknown error').replace(
    /(mongodb(?:\+srv)?:\/\/)[^\s@]+@/gi,
    '$1[REDACTED]@'
  );

const connectDB = async () => {
  if (!process.env.MONGO_URI) {
    console.error('MongoDB Connection Failed: MONGO_URI is not configured.');
    process.exit(1);
  }

  try {
    await mongoose.connect(process.env.MONGO_URI);
    console.log('MongoDB Connected Successfully');
  } catch (error) {
    console.error('MongoDB Connection Failed:', sanitizeMongoMessage(error.message));
    process.exit(1);
  }
};

export default connectDB;