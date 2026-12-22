import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';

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
import { apiRateLimiter } from './middleware/rateLimitMiddleware.js';
import { errorHandler, notFoundHandler } from './middleware/errorMiddleware.js';
import { getMongoTopologyInfo } from './utils/mongoTransaction.js';

const DEFAULT_DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

const normalizeOrigin = (origin) =>
  typeof origin === 'string' ? origin.trim().replace(/\/+$/, '') : '';

export const parseTrustProxy = (raw) => {
  if (raw === undefined || raw === null) return false;
  const normalized = String(raw).trim().toLowerCase();
  if (!normalized || normalized === '0' || normalized === 'false') {
    return false;
  }
  if (normalized === 'true') {
    return 1;
  }
  if (/^\d+$/.test(normalized)) {
    const hops = Number.parseInt(normalized, 10);
    return hops > 0 && hops <= 10 ? hops : false;
  }
  return false;
};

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
  allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
  exposedHeaders: ['RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'Retry-After'],
  optionsSuccessStatus: 204,
};

const app = express();

app.disable('x-powered-by');

// Security headers (zero extra dependencies)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  if (process.env.NODE_ENV === 'production') {
    res.setHeader(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains'
    );
  }
  next();
});

// Middleware
app.use(cors(corsOptions));
app.use(express.json({ limit: '100kb' }));

// Prevent caching of sensitive financial API responses & apply global API rate limit
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  next();
});
app.use('/api', apiRateLimiter);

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

// Health / Readiness Routes (never expose secrets or connection URIs)
const getDatabaseState = () => {
  const readyStateMap = {
    0: 'disconnected',
    1: 'connected',
    2: 'connecting',
    3: 'disconnecting',
  };
  return readyStateMap[mongoose.connection.readyState] || 'unknown';
};

app.get('/api/health', (req, res) => {
  const dbState = getDatabaseState();
  const isReady = dbState === 'connected';
  const topology = getMongoTopologyInfo();

  res.status(200).json({
    success: true,
    status: 'ok',
    ready: isReady,
    service: 'PaisaPath API',
    uptimeSeconds: Math.round(process.uptime()),
    database: dbState,
    transactionsSupported: topology.supportsTransactions,
    timeZone: 'Asia/Colombo',
  });
});

app.get('/api/health/ready', (req, res) => {
  const dbState = getDatabaseState();
  const isReady = dbState === 'connected';
  const topology = getMongoTopologyInfo();

  res.status(isReady ? 200 : 503).json({
    success: isReady,
    status: isReady ? 'ready' : 'not_ready',
    ready: isReady,
    service: 'PaisaPath API',
    uptimeSeconds: Math.round(process.uptime()),
    database: dbState,
    transactionsSupported: topology.supportsTransactions,
    timeZone: 'Asia/Colombo',
  });
});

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
