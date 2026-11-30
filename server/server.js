import connectDB from './config/db.js';
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import transactionRoutes from './routes/transactionRoutes.js';
import savingsGoalRoutes from './routes/savingsGoalRoutes.js';

dotenv.config();

const app = express();

// Middleware
app.use(cors());
app.use(express.json());

// Transaction Routes
app.use('/api/transactions', transactionRoutes);
app.use('/api/savings-goals', savingsGoalRoutes);


// Test Route
app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Welcome to PaisaPath API!',
    status: 'Server is running'
  });
});

// Server
const PORT = process.env.PORT || 5001;


connectDB().then(() => {
  app.listen(PORT, () => {
    console.log(`PaisaPath Server running on port ${PORT}`);
  });
});