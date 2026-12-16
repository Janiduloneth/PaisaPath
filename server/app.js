import express from 'express';
import cors from 'cors';

import transactionRoutes from './routes/transactionRoutes.js';
import savingsGoalRoutes from './routes/savingsGoalRoutes.js';
import authRoutes from './routes/authRoutes.js';
import { errorHandler, notFoundHandler } from './middleware/errorMiddleware.js';

const app = express();

app.disable('x-powered-by');

// Basic security headers (zero extra dependencies)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// Middleware
app.use(cors());
app.use(express.json({ limit: '100kb' }));

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/savings-goals', savingsGoalRoutes);

// Health / Test Route
app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Welcome to PaisaPath API!',
    status: 'Server is running',
  });
});

// 404 & Centralized JSON Error Handling
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
