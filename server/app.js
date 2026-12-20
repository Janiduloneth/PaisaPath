import express from 'express';
import cors from 'cors';

import transactionRoutes from './routes/transactionRoutes.js';
import savingsGoalRoutes from './routes/savingsGoalRoutes.js';
import budgetRoutes from './routes/budgetRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import recurringTransactionRoutes from './routes/recurringTransactionRoutes.js';
import billRoutes from './routes/billRoutes.js';
import savingsPlanRoutes from './routes/savingsPlanRoutes.js';
import savingsIntelligenceRoutes from './routes/savingsIntelligenceRoutes.js';
import netWorthRoutes from './routes/netWorthRoutes.js';
import debtRoutes from './routes/debtRoutes.js';
import financialIntelligenceRoutes from './routes/financialIntelligenceRoutes.js';
import aiAssistantRoutes from './routes/aiAssistantRoutes.js';
import preferenceRoutes from './routes/preferenceRoutes.js';
import accountRoutes from './routes/accountRoutes.js';
import investmentRoutes from './routes/investmentRoutes.js';
import authRoutes from './routes/authRoutes.js';
import { errorHandler, notFoundHandler } from './middleware/errorMiddleware.js';

const DEFAULT_DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

const normalizeOrigin = (origin) =>
  typeof origin === 'string' ? origin.trim().replace(/\/+$/, '') : '';

export const getAllowedOrigins = () => {
  const configured = process.env.CLIENT_URL;

  if (typeof configured === 'string' && configured.trim()) {
    return configured
      .split(',')
      .map(normalizeOrigin)
      .filter(Boolean);
  }

  if (process.env.NODE_ENV === 'production') {
    return [];
  }

  return DEFAULT_DEV_ORIGINS;
};

const corsOptions = {
  origin(origin, callback) {
    // Allow non-browser requests with no Origin header (e.g. health checks, curl)
    if (!origin) {
      return callback(null, true);
    }

    const normalizedOrigin = normalizeOrigin(origin);
    const allowedOrigins = getAllowedOrigins();

    if (allowedOrigins.includes(normalizedOrigin)) {
      return callback(null, true);
    }

    const corsError = new Error('Origin not allowed by CORS policy.');
    corsError.status = 403;
    corsError.code = 'CORS_NOT_ALLOWED';
    return callback(corsError);
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  optionsSuccessStatus: 204,
};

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
app.use(cors(corsOptions));
app.use(express.json({ limit: '100kb' }));

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/savings-goals', savingsGoalRoutes);
app.use('/api/budgets', budgetRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/recurring-transactions', recurringTransactionRoutes);
app.use('/api/bills', billRoutes);
app.use('/api/savings-plans', savingsPlanRoutes);
app.use('/api/savings-intelligence', savingsIntelligenceRoutes);
app.use('/api/net-worth', netWorthRoutes);
app.use('/api/debts', debtRoutes);
app.use('/api/financial-intelligence', financialIntelligenceRoutes);
app.use('/api/ai', aiAssistantRoutes);
app.use('/api/preferences', preferenceRoutes);
app.use('/api/accounts', accountRoutes);
app.use('/api/investments', investmentRoutes);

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
