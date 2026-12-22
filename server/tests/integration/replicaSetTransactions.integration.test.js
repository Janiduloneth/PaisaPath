import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';

import app from '../../app.js';
import User from '../../models/User.js';
import Transaction from '../../models/Transaction.js';
import SavingsGoal from '../../models/SavingsGoal.js';
import Budget from '../../models/Budget.js';
import Notification from '../../models/Notification.js';
import RecurringTransaction from '../../models/RecurringTransaction.js';
import BillSubscription from '../../models/BillSubscription.js';
import SavingsPlan from '../../models/SavingsPlan.js';
import NetWorthItem from '../../models/NetWorthItem.js';
import NetWorthSnapshot from '../../models/NetWorthSnapshot.js';
import DebtAccount from '../../models/DebtAccount.js';
import UserPreference from '../../models/UserPreference.js';
import Account from '../../models/Account.js';
import AccountTransfer from '../../models/AccountTransfer.js';
import InvestmentHolding from '../../models/InvestmentHolding.js';
import { getColomboTodayKey } from '../../utils/recurringDateUtils.js';
import { roundCurrency } from '../../utils/currencyUtils.js';
import {
  registerRateLimiter,
  loginRateLimiter,
  loginEmailRateLimiter,
} from '../../middleware/rateLimitMiddleware.js';
import { invokeApp, stubProperties } from '../helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'isolated-integration-test-jwt-secret-key-32-chars';
const MAX_STDERR_CHARS = 16_384;
const MONGO_CONNECT_OPTIONS = Object.freeze({
  serverSelectionTimeoutMS: 10_000,
  connectTimeoutMS: 5_000,
  socketTimeoutMS: 15_000,
  maxPoolSize: 10,
});

const activeMongodInstances = new Set();
let cleanupHandlersRegistered = false;

const cleanupAllSync = () => {
  for (const instance of activeMongodInstances) {
    instance.forceCleanupSync();
  }
  activeMongodInstances.clear();
};

const registerProcessCleanupHandlers = () => {
  if (cleanupHandlersRegistered) return;
  cleanupHandlersRegistered = true;

  process.once('exit', cleanupAllSync);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      cleanupAllSync();
      process.exit(1);
    });
  }
};

const ALL_MODELS = [
  User,
  Transaction,
  SavingsGoal,
  Budget,
  Notification,
  RecurringTransaction,
  BillSubscription,
  SavingsPlan,
  NetWorthItem,
  NetWorthSnapshot,
  DebtAccount,
  UserPreference,
  Account,
  AccountTransfer,
  InvestmentHolding,
];

const getFreePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const waitForPort = async (port, proc, timeoutMs = 15_000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Isolated mongod exited prematurely with code ${proc.exitCode}`);
    }
    const ok = await new Promise((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port });
      const timer = setTimeout(() => {
        socket.destroy();
        resolve(false);
      }, 1000);
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for isolated mongod on port ${port}`);
};

const readLogTail = (logPath, maxBytes = 4096) => {
  try {
    if (!fs.existsSync(logPath)) return '';
    const stat = fs.statSync(logPath);
    const start = Math.max(0, stat.size - maxBytes);
    const fd = fs.openSync(logPath, 'r');
    try {
      const buf = Buffer.alloc(stat.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
};

const startIsolatedMongod = async ({ replSet = null } = {}) => {
  registerProcessCleanupHandlers();

  const port = await getFreePort();
  const dbPath = fs.mkdtempSync(path.join(os.tmpdir(), 'paisapath-mongo-int-'));
  const logPath = path.join(dbPath, 'mongod.log');

  // Write mongod structured logs directly to --logpath and ignore stdout so
  // kernel pipe buffer backpressure can never block mongod's logv2 mutex.
  const args = [
    '--dbpath',
    dbPath,
    '--logpath',
    logPath,
    '--port',
    String(port),
    '--bind_ip',
    '127.0.0.1',
    '--quiet',
  ];
  if (replSet) {
    args.push('--replSet', replSet);
  }

  const proc = spawn('mongod', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  if (proc.stderr) {
    proc.stderr.on('data', (chunk) => {
      stderr = (stderr + String(chunk)).slice(-MAX_STDERR_CHARS);
    });
  }

  let stopPromise = null;
  let cleanedDir = false;

  const removeTempDir = () => {
    if (cleanedDir) return;
    cleanedDir = true;
    try {
      fs.rmSync(dbPath, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  };

  const forceCleanupSync = () => {
    try {
      if (proc.exitCode === null && proc.pid) {
        proc.kill('SIGKILL');
      }
    } catch {
      // Process already exited
    }
    removeTempDir();
  };

  const stop = async () => {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      try {
        if (proc.exitCode === null) {
          await new Promise((resolve) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              clearTimeout(killTimer);
              clearTimeout(hardTimer);
              resolve();
            };

            const killTimer = setTimeout(() => {
              if (proc.exitCode === null) {
                try {
                  proc.kill('SIGKILL');
                } catch {
                  // Already exited
                }
              }
            }, 5000);
            if (typeof killTimer.unref === 'function') killTimer.unref();

            const hardTimer = setTimeout(finish, 7000);
            if (typeof hardTimer.unref === 'function') hardTimer.unref();

            proc.once('exit', finish);
            try {
              proc.kill('SIGTERM');
            } catch {
              finish();
            }
          });
        }
      } finally {
        activeMongodInstances.delete(instance);
        removeTempDir();
      }
    })();
    return stopPromise;
  };

  const instance = { port, dbPath, logPath, stop, forceCleanupSync };
  activeMongodInstances.add(instance);

  try {
    await waitForPort(port, proc, 15_000);
  } catch (err) {
    const logTail = readLogTail(logPath);
    await stop();
    throw new Error(
      `${err.message}${stderr ? `\nstderr:\n${stderr}` : ''}${logTail ? `\nmongod.log tail:\n${logTail}` : ''}`
    );
  }

  return instance;
};

const waitForPrimary = async (connection, timeoutMs = 15_000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const hello = await connection.db.admin().command({ hello: 1 });
      if (hello.isWritablePrimary) return;
    } catch {
      // Retry until primary is elected
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Timed out waiting for isolated single-node replica set primary election');
};

describe('Phase 2A/2C/2D Real MongoDB Replica-Set ACID Transactions & Financial Integration', () => {
  let rsInstance;
  let prevJwtSecret;
  let prevNodeEnv;

  before(async () => {
    registerRateLimiter.reset();
    loginRateLimiter.reset();
    loginEmailRateLimiter.reset();
    prevJwtSecret = process.env.JWT_SECRET;
    prevNodeEnv = process.env.NODE_ENV;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.NODE_ENV = 'test';

    rsInstance = await startIsolatedMongod({ replSet: 'rs0' });

    try {
      const uri = `mongodb://127.0.0.1:${rsInstance.port}/paisapath_phase2_rs?directConnection=true`;
      await mongoose.connect(uri, MONGO_CONNECT_OPTIONS);

      await mongoose.connection.db.admin().command({
        replSetInitiate: {
          _id: 'rs0',
          members: [{ _id: 0, host: `127.0.0.1:${rsInstance.port}` }],
        },
      });
      await waitForPrimary(mongoose.connection, 15_000);

      // Reconnect once primary is elected so driver topology reflects RSPrimary cleanly
      await mongoose.disconnect();
      await mongoose.connect(
        `mongodb://127.0.0.1:${rsInstance.port}/paisapath_phase2_rs?replicaSet=rs0&directConnection=true`,
        MONGO_CONNECT_OPTIONS
      );

      // Sync all 15 Mongoose models and indexes (required before transactions touch collections)
      for (const model of ALL_MODELS) {
        await model.createCollection().catch(() => {});
        await model.syncIndexes();
      }
    } catch (setupError) {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect().catch(() => {});
      }
      if (rsInstance) {
        await rsInstance.stop();
        rsInstance = null;
      }
      throw setupError;
    }
  }, { timeout: 30_000 });

  after(async () => {
    try {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
    } finally {
      if (rsInstance) {
        await rsInstance.stop();
        rsInstance = null;
      }
      if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevJwtSecret;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  }, { timeout: 20_000 });

  it('reports transactionsSupported=true on replica set and executes atomic transfers with real rollback & concurrency safety', { timeout: 25_000 }, async () => {
    const health = await invokeApp(app, { url: '/api/health/ready' });
    assert.equal(health.status, 200);
    assert.equal(health.body.ready, true);
    assert.equal(health.body.transactionsSupported, true);

    // Register User A & User B
    const regA = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: { name: 'Tx Alice', email: 'tx.alice@example.com', password: 'Password123' },
    });
    assert.equal(regA.status, 201);
    const tokenA = regA.body.token;

    const regB = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: { name: 'Tx Bob', email: 'tx.bob@example.com', password: 'Password123' },
    });
    assert.equal(regB.status, 201);
    const tokenB = regB.body.token;

    // Create two accounts for User A (LKR + USD)
    const lkrAcc = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { name: 'Primary LKR', accountType: 'bank', currency: 'LKR', balance: 50000 },
      })
    ).body.data;

    const lkrPocket = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { name: 'Pocket LKR', accountType: 'cash', currency: 'LKR', balance: 10000 },
      })
    ).body.data;

    const usdAcc = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { name: 'USD Account', accountType: 'wallet', currency: 'USD', balance: 200 },
      })
    ).body.data;

    // 1. Atomic cross-currency transfer executes inside real MongoDB transaction
    const crossTransfer = await invokeApp(app, {
      method: 'POST',
      url: '/api/accounts/transfer',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Idempotency-Key': 'rs-cross-001',
      },
      body: {
        fromAccountId: usdAcc._id,
        toAccountId: lkrAcc._id,
        amount: 50,
        exchangeRate: 300.5,
      },
    });
    assert.equal(crossTransfer.status, 201);
    assert.equal(crossTransfer.body.meta.atomic, true);
    assert.equal(crossTransfer.body.meta.executionMode, 'transaction');
    assert.equal(crossTransfer.body.accounts.from.balance, 150);
    assert.equal(crossTransfer.body.accounts.to.balance, 65025);

    // 2. Real ACID rollback: force AccountTransfer.create to fail AFTER both accounts were updated in the session
    const restoreFailTransfer = stubProperties(AccountTransfer, {
      async create() {
        throw new Error('Simulated ledger write failure inside replica-set transaction');
      },
    });
    try {
      const failed = await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts/transfer',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: {
          fromAccountId: lkrAcc._id,
          toAccountId: lkrPocket._id,
          amount: 5000,
        },
      });
      assert.equal(failed.status, 500);
    } finally {
      restoreFailTransfer();
    }

    // Both DB balances MUST remain rolled back to exact pre-failure values!
    const [afterRollbackFrom, afterRollbackTo] = await Promise.all([
      Account.findById(lkrAcc._id),
      Account.findById(lkrPocket._id),
    ]);
    assert.equal(afterRollbackFrom.balance, 65025);
    assert.equal(afterRollbackTo.balance, 10000);

    // 3. Concurrency test: 5 simultaneous distinct transfers of Rs. 1,000 each -> ZERO lost updates!
    const distinctResults = await Promise.all(
      [1, 2, 3, 4, 5].map((idx) =>
        invokeApp(app, {
          method: 'POST',
          url: '/api/accounts/transfer',
          headers: {
            Authorization: `Bearer ${tokenA}`,
            'Idempotency-Key': `rs-distinct-${idx}`,
          },
          body: {
            fromAccountId: lkrAcc._id,
            toAccountId: lkrPocket._id,
            amount: 1000,
          },
        })
      )
    );
    for (const r of distinctResults) {
      assert.equal(r.status, 201);
      assert.equal(r.body.meta.atomic, true);
    }
    const [afterConcurrentFrom, afterConcurrentTo] = await Promise.all([
      Account.findById(lkrAcc._id),
      Account.findById(lkrPocket._id),
    ]);
    assert.equal(afterConcurrentFrom.balance, 60025);
    assert.equal(afterConcurrentTo.balance, 15000);

    // 4. Concurrency duplicate race: 5 simultaneous requests with the SAME Idempotency-Key -> EXACTLY 1 succeeds!
    const duplicateRace = await Promise.all(
      [1, 2, 3, 4, 5].map(() =>
        invokeApp(app, {
          method: 'POST',
          url: '/api/accounts/transfer',
          headers: {
            Authorization: `Bearer ${tokenA}`,
            'Idempotency-Key': 'rs-dup-race-999',
          },
          body: {
            fromAccountId: lkrAcc._id,
            toAccountId: lkrPocket._id,
            amount: 2000,
          },
        })
      )
    );
    const createdCount = duplicateRace.filter((r) => r.status === 201).length;
    const conflictCount = duplicateRace.filter((r) => r.status === 409).length;
    assert.equal(createdCount, 1);
    assert.equal(conflictCount, 4);

    const [afterRaceFrom, afterRaceTo] = await Promise.all([
      Account.findById(lkrAcc._id),
      Account.findById(lkrPocket._id),
    ]);
    assert.equal(afterRaceFrom.balance, 58025);
    assert.equal(afterRaceTo.balance, 17000);

    // 5. Cross-user IDOR isolation on live DB
    const idorTransfer = await invokeApp(app, {
      method: 'POST',
      url: '/api/accounts/transfer',
      headers: { Authorization: `Bearer ${tokenB}` },
      body: {
        fromAccountId: lkrAcc._id,
        toAccountId: lkrPocket._id,
        amount: 1000,
      },
    });
    assert.equal(idorTransfer.status, 404);
  });

  it('executes atomic bill payments with real rollback, concurrent double-pay prevention, and 9-domain financial reconciliation', { timeout: 25_000 }, async () => {
    const loginA = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'tx.alice@example.com', password: 'Password123' },
    });
    assert.equal(loginA.status, 200);
    const tokenA = loginA.body.token;

    const loginB = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'tx.bob@example.com', password: 'Password123' },
    });
    const tokenB = loginB.body.token;

    const todayKey = getColomboTodayKey();

    // Create a recurring monthly bill
    const billRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/bills',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        name: 'Broadband Plan',
        kind: 'subscription',
        provider: 'FiberNet',
        amount: 5500.25,
        category: 'Utilities',
        billingFrequency: 'monthly',
        dueDate: todayKey,
        reminderDaysBefore: 3,
      },
    });
    assert.equal(billRes.status, 201);
    const billId = billRes.body.data._id;

    // 1. Real ACID rollback on bill payment when expense creation fails inside MongoDB transaction
    const restoreTxFail = stubProperties(Transaction, {
      async create() {
        throw new Error('Simulated transaction failure during bill payment');
      },
    });
    try {
      const failedPay = await invokeApp(app, {
        method: 'PATCH',
        url: `/api/bills/${billId}/pay`,
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { recordTransaction: true, expectedDueDate: todayKey },
      });
      assert.equal(failedPay.status, 500);
    } finally {
      restoreTxFail();
    }

    const billAfterRollback = await BillSubscription.findById(billId);
    assert.equal(billAfterRollback.dueDate, todayKey);
    assert.equal(billAfterRollback.paidCount, 0);
    assert.equal(billAfterRollback.lastPaidDate, null);

    // 2. Concurrent Mark Paid race on recurring bill: 5 simultaneous clicks -> EXACTLY 1 succeeds!
    const billPayRace = await Promise.all(
      [1, 2, 3, 4, 5].map(() =>
        invokeApp(app, {
          method: 'PATCH',
          url: `/api/bills/${billId}/pay`,
          headers: { Authorization: `Bearer ${tokenA}` },
          body: { recordTransaction: true, expectedDueDate: todayKey },
        })
      )
    );
    assert.equal(billPayRace.filter((r) => r.status === 200).length, 1);
    assert.equal(billPayRace.filter((r) => r.status === 409).length, 4);

    const billAfterRace = await BillSubscription.findById(billId);
    assert.equal(billAfterRace.paidCount, 1);
    assert.notEqual(billAfterRace.dueDate, todayKey);

    const billExpenses = await Transaction.find({ billSubscription: billId });
    assert.equal(billExpenses.length, 1);
    assert.equal(billExpenses[0].amount, 5500.25);

    // IDOR: User B cannot pay or view User A's bill
    const idorPay = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/bills/${billId}/pay`,
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(idorPay.status, 404);

    // 3. Full 9-domain financial consistency check (Income + Mixed-Case Expenses + Bill Expense + Saving + Budget + Net Worth + Debt + FI + AI)
    for (const txBody of [
      { name: 'Monthly Salary', amount: 120000.5, category: 'Salary', type: 'income', date: todayKey },
      { name: 'Supermarket', amount: 8450.25, category: 'Food', type: 'expense', date: todayKey },
      { name: 'Cafe', amount: 1549.5, category: 'food', type: 'expense', date: todayKey },
      { name: 'Rainy Day', amount: 20000, category: 'Emergency', type: 'saving', date: todayKey },
    ]) {
      const r = await invokeApp(app, {
        method: 'POST',
        url: '/api/transactions',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: txBody,
      });
      assert.equal(r.status, 201);
    }

    // Create Food budget, Net Worth asset + estimated liability, and Active Debt
    assert.equal(
      (
        await invokeApp(app, {
          method: 'POST',
          url: '/api/budgets',
          headers: { Authorization: `Bearer ${tokenA}` },
          body: { period: 'monthly', scope: 'category', category: 'Food', amount: 15000 },
        })
      ).status,
      201
    );
    assert.equal(
      (
        await invokeApp(app, {
          method: 'POST',
          url: '/api/net-worth/items',
          headers: { Authorization: `Bearer ${tokenA}` },
          body: { name: 'Bank Balance', itemType: 'asset', category: 'Cash', value: 250000, valuationType: 'verified' },
        })
      ).status,
      201
    );
    assert.equal(
      (
        await invokeApp(app, {
          method: 'POST',
          url: '/api/net-worth/items',
          headers: { Authorization: `Bearer ${tokenA}` },
          body: { name: 'Pending Tax Estimate', itemType: 'liability', category: 'Tax', value: 12000.5, valuationType: 'estimate' },
        })
      ).status,
      201
    );
    assert.equal(
      (
        await invokeApp(app, {
          method: 'POST',
          url: '/api/debts',
          headers: { Authorization: `Bearer ${tokenA}` },
          body: { name: 'Personal Loan', debtType: 'personal_loan', principalBalance: 40000, interestRate: 12, minimumPayment: 4000 },
        })
      ).status,
      201
    );

    const expectedIncome = 120000.5;
    // Expenses = 5500.25 (bill) + 8450.25 (Food) + 1549.50 (food) = 15500.00 (Transfers MUST NOT be counted!)
    const expectedExpenses = roundCurrency(5500.25 + 8450.25 + 1549.5);
    const expectedSavings = 20000;
    const expectedAvailable = roundCurrency(expectedIncome - expectedExpenses - expectedSavings); // 84500.5
    assert.equal(expectedExpenses, 15500);
    assert.equal(expectedAvailable, 84500.5);

    const [txListRes, budgetsRes, fiRes, nwRes, aiRes, bobTxRes] = await Promise.all([
      invokeApp(app, { url: '/api/transactions', headers: { Authorization: `Bearer ${tokenA}` } }),
      invokeApp(app, { url: '/api/budgets', headers: { Authorization: `Bearer ${tokenA}` } }),
      invokeApp(app, { url: '/api/financial-intelligence', headers: { Authorization: `Bearer ${tokenA}` } }),
      invokeApp(app, { url: '/api/net-worth', headers: { Authorization: `Bearer ${tokenA}` } }),
      invokeApp(app, {
        method: 'POST',
        url: '/api/ai/query',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { question: 'What is my monthly spending summary?' },
      }),
      invokeApp(app, { url: '/api/transactions', headers: { Authorization: `Bearer ${tokenB}` } }),
    ]);

    // User B sees 0 of User A's transactions
    assert.equal(bobTxRes.body.data.length, 0);

    // Transactions count = 5 (4 manual + 1 bill expense; 0 account transfers!)
    assert.equal(txListRes.body.data.length, 5);

    // Budget Food spending = 8450.25 + 1549.50 = 9999.75 (case-insensitive)
    const foodBudget = budgetsRes.body.data.find((b) => b.category.toLowerCase() === 'food');
    assert.equal(foodBudget.spentAmount, 9999.75);

    // Financial Intelligence matches exact income, expenses, savings, and merged Food category
    const latestMonth = fiRes.body.data.monthlySeries[fiRes.body.data.monthlySeries.length - 1];
    assert.equal(latestMonth.income, expectedIncome);
    assert.equal(latestMonth.expenses, expectedExpenses);
    assert.equal(latestMonth.savings, expectedSavings);
    const fiFood = fiRes.body.data.categoryTrends.find((c) => c.category.toLowerCase() === 'food');
    assert.equal(fiFood.currentAmount, 9999.75);

    // Net Worth verified + estimated === total (40000 debt + 12000.5 estimate = 52000.5)
    assert.equal(nwRes.body.summary.verifiedLiabilities, 40000);
    assert.equal(nwRes.body.summary.estimatedLiabilities, 12000.5);
    assert.equal(nwRes.body.summary.totalLiabilities, 52000.5);
    assert.equal(nwRes.body.summary.netWorth, 197999.5);

    // PaisaPath AI matches exact period & all-time numbers
    assert.equal(aiRes.status, 200);
    assert.equal(aiRes.body.data.supportingMetrics.periodIncome, expectedIncome);
    assert.equal(aiRes.body.data.supportingMetrics.periodExpenses, expectedExpenses);
    assert.equal(aiRes.body.data.supportingMetrics.availableBalance, expectedAvailable);
  });

  it('enforces ACID transactions, rollbacks, and concurrency safety on debt payments, savings plan contributions, and atomic goal add-money', { timeout: 25_000 }, async () => {
    const loginA = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'tx.alice@example.com', password: 'Password123' },
    });
    assert.equal(loginA.status, 200);
    const tokenA = loginA.body.token;
    const todayKey = getColomboTodayKey();

    // 1. Debt payment: ACID rollback + 4-way concurrent duplicate Idempotency-Key race
    const debt = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/debts',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: {
          name: 'ACID Test Loan',
          debtType: 'personal_loan',
          principalBalance: 20000,
          interestRate: 10,
          minimumPayment: 2000,
          dueDayOfMonth: 15,
        },
      })
    ).body.data;

    const restoreFailDebtTx = stubProperties(Transaction, {
      async create() {
        throw new Error('Simulated debt tx failure inside replica-set session');
      },
    });
    try {
      const failPay = await invokeApp(app, {
        method: 'PATCH',
        url: `/api/debts/${debt._id}/payment`,
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { amount: 5000 },
      });
      assert.equal(failPay.status, 500);
    } finally {
      restoreFailDebtTx();
    }
    assert.equal((await DebtAccount.findById(debt._id)).principalBalance, 20000);

    const debtRace = await Promise.all(
      [1, 2, 3, 4].map(() =>
        invokeApp(app, {
          method: 'PATCH',
          url: `/api/debts/${debt._id}/payment`,
          headers: {
            Authorization: `Bearer ${tokenA}`,
            'Idempotency-Key': 'rs-debt-race-001',
          },
          body: { amount: 5000 },
        })
      )
    );
    assert.equal(debtRace.filter((r) => r.status === 200).length, 1);
    assert.equal(debtRace.filter((r) => r.status === 409).length, 3);
    assert.equal((await DebtAccount.findById(debt._id)).principalBalance, 15000);
    assert.equal((await Transaction.find({ debtAccount: debt._id })).length, 1);

    // 2. Savings Goal atomic add-money: 4 concurrent deposits of Rs. 1,000 -> zero lost deposits!
    const goal = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/savings-goals',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { name: 'ACID Goal', targetAmount: 10000, savedAmount: 0 },
      })
    ).body.goal;

    const depositResults = await Promise.all(
      [1, 2, 3, 4].map(() =>
        invokeApp(app, {
          method: 'POST',
          url: `/api/savings-goals/${goal._id}/add-money`,
          headers: { Authorization: `Bearer ${tokenA}` },
          body: { amount: 1000 },
        })
      )
    );
    for (const r of depositResults) {
      assert.equal(r.status, 200);
      assert.equal(r.body.meta.atomic, true);
    }
    assert.equal((await SavingsGoal.findById(goal._id)).savedAmount, 4000);

    // Overflow deposit rejected cleanly
    const overflowRes = await invokeApp(app, {
      method: 'POST',
      url: `/api/savings-goals/${goal._id}/add-money`,
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { amount: 6500 },
    });
    assert.equal(overflowRes.status, 400);
    assert.equal((await SavingsGoal.findById(goal._id)).savedAmount, 4000);

    // 3. Savings Plan 3-collection ACID contribution: real rollback + 4-way concurrent Idempotency-Key race
    const plan = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/savings-plans',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: {
          goalId: goal._id,
          name: 'ACID Plan',
          contributionAmount: 1500,
          frequency: 'monthly',
          startDate: todayKey,
        },
      })
    ).body.data;

    // 3a. Real ACID rollback: force step-3 SavingsPlan.findOneAndUpdate failure AFTER goal update + tx insert
    const restoreFailPlanStep3 = stubProperties(SavingsPlan, {
      async findOneAndUpdate() {
        throw new Error('Simulated step-3 plan progression failure inside replica-set session');
      },
    });
    try {
      const failPlanRes = await invokeApp(app, {
        method: 'POST',
        url: `/api/savings-plans/${plan._id}/record-contribution`,
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Idempotency-Key': 'rs-plan-rollback-001',
        },
        body: { amount: 1500 },
      });
      assert.equal(failPlanRes.status, 500);
    } finally {
      restoreFailPlanStep3();
    }
    assert.equal((await SavingsGoal.findById(goal._id)).savedAmount, 4000);
    assert.equal((await SavingsPlan.findById(plan._id)).contributionsCount, 0);
    assert.equal((await Transaction.find({ savingsPlan: plan._id })).length, 0);

    // 3b. 4-way concurrent Idempotency-Key race -> exactly 1 succeeds!
    const planRace = await Promise.all(
      [1, 2, 3, 4].map(() =>
        invokeApp(app, {
          method: 'POST',
          url: `/api/savings-plans/${plan._id}/record-contribution`,
          headers: {
            Authorization: `Bearer ${tokenA}`,
            'Idempotency-Key': 'rs-plan-race-001',
          },
          body: { amount: 1500 },
        })
      )
    );
    assert.equal(planRace.filter((r) => r.status === 200).length, 1);
    assert.equal(planRace.filter((r) => r.status === 409).length, 3);
    assert.equal((await SavingsGoal.findById(goal._id)).savedAmount, 5500);
    assert.equal((await SavingsPlan.findById(plan._id)).contributionsCount, 1);
    assert.equal((await Transaction.find({ savingsPlan: plan._id })).length, 1);

    // 4. Transactional deleteAccount: blocks deletion when transfer history exists (409) and
    // atomically deletes + unlinks transactions when no transfer history exists (200)
    const accWithTransfers = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { name: 'Transfer Protected Bank', accountType: 'bank', currency: 'LKR', balance: 8000 },
      })
    ).body.data;
    const accTarget = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { name: 'Transfer Target Wallet', accountType: 'wallet', currency: 'LKR', balance: 2000 },
      })
    ).body.data;
    const accDisposable = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: { name: 'Disposable Cash', accountType: 'cash', currency: 'LKR', balance: 1500 },
      })
    ).body.data;

    const txfrForDelete = await invokeApp(app, {
      method: 'POST',
      url: '/api/accounts/transfer',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { fromAccountId: accWithTransfers._id, toAccountId: accTarget._id, amount: 500 },
    });
    assert.equal(txfrForDelete.status, 201);

    const blockedDelete = await invokeApp(app, {
      method: 'DELETE',
      url: `/api/accounts/${accWithTransfers._id}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(blockedDelete.status, 409);
    assert.ok(await Account.findById(accWithTransfers._id));

    const linkedTx = await Transaction.create({
      user: loginA.body.user.id,
      name: 'Cash Snack',
      amount: 250,
      category: 'Food',
      type: 'expense',
      date: new Date(`${todayKey}T06:00:00.000Z`),
      account: accDisposable._id,
    });
    assert.equal(String(linkedTx.account), String(accDisposable._id));

    // Verify transactional rollback if Transaction.updateMany fails inside deleteAccount session
    const restoreFailUnlink = stubProperties(Transaction, {
      async updateMany() {
        throw new Error('Simulated unlink failure inside deleteAccount replica-set session');
      },
    });
    try {
      const failDelete = await invokeApp(app, {
        method: 'DELETE',
        url: `/api/accounts/${accDisposable._id}`,
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      assert.equal(failDelete.status, 500);
    } finally {
      restoreFailUnlink();
    }
    assert.ok(await Account.findById(accDisposable._id));
    assert.equal(
      String((await Transaction.findById(linkedTx._id)).account),
      String(accDisposable._id)
    );

    const okDelete = await invokeApp(app, {
      method: 'DELETE',
      url: `/api/accounts/${accDisposable._id}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(okDelete.status, 200);
    assert.equal(await Account.findById(accDisposable._id), null);
    assert.equal((await Transaction.findById(linkedTx._id)).account, null);

    // 5. Stage 3B-1: 6-way concurrent NetWorthItem creation on a fresh day -> 0 E11000 500s,
    // exactly 1 NetWorthSnapshot for today, and accurate combined asset totals
    const nwUser = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/auth/register',
        body: { name: 'NW Race', email: 'nw.race@example.com', password: 'Password123' },
      })
    ).body;
    const nwToken = nwUser.token;
    const nwUserId = nwUser.user.id;

    const nwResults = await Promise.all(
      [10000, 20000, 30000, 40000, 50000, 60000].map((val, idx) =>
        invokeApp(app, {
          method: 'POST',
          url: '/api/net-worth/items',
          headers: { Authorization: `Bearer ${nwToken}` },
          body: {
            name: `Asset ${idx + 1}`,
            itemType: 'asset',
            category: 'Cash & Bank',
            value: val,
            valuationType: 'verified',
          },
        })
      )
    );
    for (const r of nwResults) {
      assert.equal(r.status, 201);
    }

    const snapshots = await NetWorthSnapshot.find({
      user: nwUserId,
      snapshotDate: todayKey,
    });
    assert.equal(snapshots.length, 1);
    assert.equal(snapshots[0].totalAssets, 210000);
    assert.equal(snapshots[0].netWorth, 210000);

    // 6. Stage 3B-1: Concurrent notification dismissal + refresh preserves dismissed state
    const notifBudget = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/budgets',
        headers: { Authorization: `Bearer ${nwToken}` },
        body: { period: 'monthly', scope: 'overall', amount: 10000 },
      })
    ).body.data;
    assert.ok(notifBudget._id);

    await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${nwToken}` },
      body: {
        name: 'Large Expense',
        amount: 6000,
        category: 'Food',
        type: 'expense',
        date: todayKey,
      },
    });
    const activeNotifs = (
      await invokeApp(app, {
        url: '/api/notifications',
        headers: { Authorization: `Bearer ${nwToken}` },
      })
    ).body.data;
    assert.equal(activeNotifs.length, 1);
    const alertId = activeNotifs[0]._id;

    // Race dismiss with concurrent refresh calls
    await Promise.all([
      invokeApp(app, {
        method: 'PATCH',
        url: `/api/notifications/${alertId}/dismiss`,
        headers: { Authorization: `Bearer ${nwToken}` },
      }),
      invokeApp(app, {
        method: 'POST',
        url: '/api/notifications/refresh',
        headers: { Authorization: `Bearer ${nwToken}` },
      }),
      invokeApp(app, {
        method: 'POST',
        url: '/api/notifications/refresh',
        headers: { Authorization: `Bearer ${nwToken}` },
      }),
    ]);

    const afterDismiss = await invokeApp(app, {
      url: '/api/notifications',
      headers: { Authorization: `Bearer ${nwToken}` },
    });
    assert.equal(afterDismiss.status, 200);
    assert.equal(afterDismiss.body.count, 0);
    const storedAlert = await Notification.findById(alertId);
    assert.equal(storedAlert.isDismissed, true);

    // 7. Stage 3B-2: Real MongoDB aggregation + bounded 6-month financial intelligence,
    // 12-occurrence recurring batch insertMany concurrency, and explain('executionStats') IXSCAN checks
    const scaleUser = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/auth/register',
        body: { name: 'Scale User', email: 'scale.user@example.com', password: 'Password123' },
      })
    ).body;
    const scaleToken = scaleUser.token;
    const scaleUserId = scaleUser.user.id;

    // 7a. Older 18-month-ago income (outside 6-month window) + current expense -> exact all-time currentBalance via $group
    const oldDate = new Date(Date.now() - 540 * 24 * 60 * 60 * 1000);
    await Transaction.create([
      {
        user: scaleUserId,
        name: 'Historical Bonus',
        amount: 100000,
        category: 'Salary',
        type: 'income',
        date: oldDate,
      },
      {
        user: scaleUserId,
        name: 'Recent Groceries',
        amount: 12000,
        category: 'Food',
        type: 'expense',
        date: new Date(),
      },
    ]);

    const fiScaleRes = await invokeApp(app, {
      url: '/api/financial-intelligence',
      headers: { Authorization: `Bearer ${scaleToken}` },
    });
    assert.equal(fiScaleRes.status, 200);
    // Exact all-time balance (100,000 - 12,000 = 88,000) via real MongoDB $group aggregation
    assert.equal(fiScaleRes.body.data.cashFlowForecast.currentBalance, 88000);
    // Recent 6-month series only includes the 12,000 expense, NOT the 18-month-old 100,000 income
    const sixMonthIncomeTotal = fiScaleRes.body.data.monthlySeries.reduce(
      (s, m) => s + m.income,
      0
    );
    assert.equal(sixMonthIncomeTotal, 0);

    // 7b. Real MongoDB 12-occurrence recurring batch insertMany under concurrent triggers
    const twelveDaysAgo = new Date(Date.now() - 11 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const createdRule = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/recurring-transactions',
        headers: { Authorization: `Bearer ${scaleToken}` },
        body: {
          name: 'Daily Commute',
          amount: 200,
          category: 'Transport',
          type: 'expense',
          frequency: 'daily',
          startDate: twelveDaysAgo,
        },
      })
    ).body.data;
    assert.ok(createdRule._id);

    // Concurrent process calls must remain strictly idempotent with zero duplicates
    const [pA, pB] = await Promise.all([
      invokeApp(app, {
        method: 'POST',
        url: '/api/recurring-transactions/process',
        headers: { Authorization: `Bearer ${scaleToken}` },
      }),
      invokeApp(app, {
        method: 'POST',
        url: '/api/recurring-transactions/process',
        headers: { Authorization: `Bearer ${scaleToken}` },
      }),
    ]);
    assert.equal(pA.status, 200);
    assert.equal(pB.status, 200);
    const generatedTxs = await Transaction.find({
      user: scaleUserId,
      recurringRule: createdRule._id,
    }).lean();
    const updatedRule = await RecurringTransaction.findById(createdRule._id).lean();
    assert.ok(generatedTxs.length >= 11 && generatedTxs.length <= 13);
    assert.equal(updatedRule.occurrenceCount, generatedTxs.length);

    // 7c. Real MongoDB explain('executionStats') verification for bounded transfer top-20 & recurring due-rule IXSCAN
    const accA = await Account.create({
      user: scaleUserId,
      name: 'Main Bank',
      accountType: 'bank',
      currency: 'LKR',
      balance: 100000,
    });
    const accB = await Account.create({
      user: scaleUserId,
      name: 'Cash Wallet',
      accountType: 'cash',
      currency: 'LKR',
      balance: 10000,
    });
    await AccountTransfer.insertMany(
      Array.from({ length: 25 }, (_, i) => ({
        user: scaleUserId,
        fromAccount: accA._id,
        toAccount: accB._id,
        amount: 100 + i,
        fromCurrency: 'LKR',
        convertedAmount: 100 + i,
        toCurrency: 'LKR',
        exchangeRate: 1,
        transferDate: `2026-12-${String((i % 25) + 1).padStart(2, '0')}`,
      }))
    );

    const accListRes = await invokeApp(app, {
      url: '/api/accounts',
      headers: { Authorization: `Bearer ${scaleToken}` },
    });
    assert.equal(accListRes.status, 200);
    assert.equal(accListRes.body.summary.transfersCount, 25);
    assert.equal(accListRes.body.transfers.length, 20);

    const transferExplain = await AccountTransfer.find({ user: scaleUserId })
      .sort({ transferDate: -1, createdAt: -1 })
      .limit(20)
      .explain('executionStats');
    const transferPlanStr = JSON.stringify(transferExplain.queryPlanner?.winningPlan || {});
    assert.match(transferPlanStr, /IXSCAN/);
    assert.equal(transferExplain.executionStats?.nReturned, 20);

    const recurringExplain = await RecurringTransaction.find({
      user: scaleUserId,
      status: 'active',
      $or: [{ nextRunDate: null }, { nextRunDate: { $lte: todayKey } }],
    }).explain('executionStats');
    const recurringPlanStr = JSON.stringify(recurringExplain.queryPlanner?.winningPlan || {});
    assert.match(recurringPlanStr, /IXSCAN/);
  });

  it('8. Stage 3B-3: verifies 48-index catalog sync and sort-free IXSCAN explain("executionStats") plans', async () => {
    // Verify exact total index count across all 15 collections (15 _id_ + 33 secondary = 48)
    let totalIndexes = 0;
    for (const model of ALL_MODELS) {
      const idxs = await model.collection.indexes();
      totalIndexes += idxs.length;
    }
    assert.equal(totalIndexes, 48, `Expected 48 total indexes across 15 models, got ${totalIndexes}`);

    // Seed isolated Stage 3B-3 user + noise tenant for realistic query selectivity
    const idxUser = await User.create({
      name: 'Index Audit User',
      email: `stage3b3.idx.${Date.now()}@example.com`,
      password: 'HashedPassword123!',
    });
    const noiseUser = await User.create({
      name: 'Index Noise User',
      email: `stage3b3.noise.${Date.now()}@example.com`,
      password: 'HashedPassword123!',
    });

    const uId = idxUser._id;
    const nId = noiseUser._id;

    // Seed enough documents across both tenants to verify bounded keysExamined and sort elimination
    const now = Date.now();
    await Transaction.insertMany([
      ...Array.from({ length: 40 }, (_, i) => ({
        user: uId,
        name: `Tx ${i}`,
        amount: 500 + i,
        category: 'Food',
        type: i % 2 === 0 ? 'expense' : 'income',
        date: new Date(now - i * 86_400_000),
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        user: nId,
        name: `Noise Tx ${i}`,
        amount: 300,
        category: 'Food',
        type: 'expense',
        date: new Date(now - i * 86_400_000),
      })),
    ]);

    const [acc1, acc2] = await Account.insertMany([
      { user: uId, name: 'Checking', accountType: 'bank', currency: 'LKR', balance: 50000 },
      { user: uId, name: 'Wallet', accountType: 'cash', currency: 'LKR', balance: 10000 },
      { user: nId, name: 'Noise Bank', accountType: 'bank', currency: 'LKR', balance: 20000 },
    ]);

    await AccountTransfer.insertMany(
      Array.from({ length: 30 }, (_, i) => ({
        user: uId,
        fromAccount: acc1._id,
        toAccount: acc2._id,
        amount: 250 + i,
        fromCurrency: 'LKR',
        convertedAmount: 250 + i,
        toCurrency: 'LKR',
        exchangeRate: 1,
        transferDate: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`,
      }))
    );

    const recRule = await RecurringTransaction.create({
      user: uId,
      name: 'Internet Rule',
      amount: 3000,
      category: 'Utilities',
      type: 'expense',
      frequency: 'monthly',
      startDate: '2026-01-01',
      nextRunDate: '2026-12-01',
      status: 'active',
    });

    await BillSubscription.insertMany([
      {
        user: uId,
        name: 'Fiber Bill',
        kind: 'bill',
        amount: 3000,
        category: 'Utilities',
        billingFrequency: 'monthly',
        dueDate: '2026-12-10',
        anchorStartDate: '2026-01-10',
        recurringRule: recRule._id,
      },
      {
        user: uId,
        name: 'Music Sub',
        kind: 'subscription',
        amount: 1200,
        category: 'Entertainment',
        billingFrequency: 'monthly',
        dueDate: '2026-12-15',
        anchorStartDate: '2026-01-15',
      },
    ]);

    await DebtAccount.insertMany([
      {
        user: uId,
        name: 'Card A',
        debtType: 'credit_card',
        principalBalance: 25000,
        interestRate: 24,
        minimumPayment: 2000,
        status: 'active',
      },
      {
        user: uId,
        name: 'Loan B',
        debtType: 'personal_loan',
        principalBalance: 0,
        interestRate: 12,
        minimumPayment: 0,
        status: 'paid_off',
      },
    ]);

    const goal = await SavingsGoal.create({
      user: uId,
      name: 'Emergency',
      targetAmount: 100000,
      savedAmount: 25000,
    });

    await SavingsPlan.create({
      user: uId,
      goal: goal._id,
      name: 'Monthly Emergency Plan',
      contributionAmount: 5000,
      frequency: 'monthly',
      startDate: '2026-01-01',
      nextContributionDate: '2026-12-01',
      status: 'active',
    });

    await InvestmentHolding.create({
      user: uId,
      name: 'Index ETF',
      assetClass: 'etf',
      quantity: 10,
      averageCost: 1000,
      currentPrice: 1150,
      currency: 'LKR',
    });

    await NetWorthItem.create({
      user: uId,
      name: 'Home Equity',
      itemType: 'asset',
      category: 'Property',
      value: 500000,
      valuationType: 'estimate',
      lastValuedDate: '2026-12-01',
    });

    await NetWorthSnapshot.insertMany(
      Array.from({ length: 10 }, (_, i) => ({
        user: uId,
        snapshotDate: `2026-12-${String(i + 1).padStart(2, '0')}`,
        totalAssets: 500000 + i * 1000,
        totalLiabilities: 25000,
        netWorth: 475000 + i * 1000,
      }))
    );

    const budget = await Budget.create({
      user: uId,
      period: 'monthly',
      scope: 'overall',
      category: '',
      categoryKey: 'overall',
      amount: 50000,
    });

    await Notification.insertMany([
      {
        user: uId,
        type: 'budget_alert',
        budget: budget._id,
        periodKey: '2026-12',
        thresholdKey: '50',
        thresholdPercent: 50,
        severity: 'info',
        title: '50% reached',
        message: 'Halfway through monthly budget',
        budgetAmount: 50000,
        spentAmount: 25000,
        remainingAmount: 25000,
        percentageUsed: 50,
      },
      {
        user: uId,
        type: 'bill_reminder',
        reminderKey: 'bill:fiber:2026-12-10',
        periodKey: '2026-12',
        thresholdKey: '50',
        thresholdPercent: 50,
        severity: 'reminder',
        title: 'Fiber bill due soon',
        message: 'Due on 2026-12-10',
        budgetAmount: 3000,
        spentAmount: 0,
        remainingAmount: 3000,
        percentageUsed: 0,
      },
    ]);

    const collectStagesAndIndexes = (planNode) => {
      const stages = [];
      const indexes = [];
      const walk = (n) => {
        if (!n || typeof n !== 'object') return;
        if (n.stage) stages.push(n.stage);
        if (n.indexName) indexes.push(n.indexName);
        if (n.inputStage) walk(n.inputStage);
        if (Array.isArray(n.inputStages)) n.inputStages.forEach(walk);
      };
      walk(planNode);
      return { stages, indexes };
    };

    const assertSortFreeIxscan = async (label, queryPromise, expectedIndex, maxKeys = null) => {
      const exp = await queryPromise.explain('executionStats');
      const { stages, indexes } = collectStagesAndIndexes(exp.queryPlanner?.winningPlan);
      assert.ok(!stages.includes('COLLSCAN'), `${label} unexpectedly used COLLSCAN`);
      assert.ok(!stages.includes('SORT'), `${label} unexpectedly required in-memory SORT: ${stages.join(' -> ')}`);
      assert.ok(stages.includes('IXSCAN'), `${label} did not use IXSCAN: ${stages.join(' -> ')}`);
      assert.ok(
        indexes.includes(expectedIndex),
        `${label} expected index ${expectedIndex}, got [${indexes.join(', ')}]`
      );
      if (maxKeys !== null) {
        assert.ok(
          exp.executionStats.totalKeysExamined <= maxKeys,
          `${label} examined ${exp.executionStats.totalKeysExamined} keys (expected <= ${maxKeys})`
        );
      }
    };

    // Bounded paginated transactions must stop at limit (10) with zero SORT
    await assertSortFreeIxscan(
      'Transaction paginated',
      Transaction.find({ user: uId }).sort({ date: -1, createdAt: -1 }).skip(0).limit(10),
      'user_1_date_-1_createdAt_-1',
      10
    );

    // Bounded top-10 transfers must stop at limit (10) with zero SORT
    await assertSortFreeIxscan(
      'AccountTransfer top-10',
      AccountTransfer.find({ user: uId }).sort({ transferDate: -1, createdAt: -1 }).limit(10),
      'user_1_transferDate_-1_createdAt_-1',
      10
    );

    // Notification sync & standalone type-filtered sync
    await assertSortFreeIxscan(
      'Notification sync all',
      Notification.find({ user: uId }).sort({ createdAt: -1 }),
      'user_1_createdAt_-1'
    );
    await assertSortFreeIxscan(
      'Notification standalone type filter',
      Notification.find({ user: uId, type: 'budget_alert' }),
      'user_1_type_1',
      1
    );

    // Bills default, kind-filtered, and recurringRule unlink
    await assertSortFreeIxscan(
      'BillSubscription default sort',
      BillSubscription.find({ user: uId }).sort({ dueDate: 1, createdAt: -1 }),
      'user_1_dueDate_1_createdAt_-1'
    );
    await assertSortFreeIxscan(
      'BillSubscription kind sort',
      BillSubscription.find({ user: uId, kind: 'bill' }).sort({ dueDate: 1, createdAt: -1 }),
      'user_1_kind_1_dueDate_1_createdAt_-1'
    );
    await assertSortFreeIxscan(
      'BillSubscription recurringRule unlink',
      BillSubscription.find({ user: uId, recurringRule: recRule._id }),
      'user_1_recurringRule_1',
      1
    );

    // Debt accounts, Accounts, Investments, NetWorthItems, Recurring, SavingsPlans, NetWorthSnapshots
    await assertSortFreeIxscan(
      'DebtAccount list sort',
      DebtAccount.find({ user: uId }).sort({ status: 1, interestRate: -1 }),
      'user_1_status_1_interestRate_-1'
    );
    await assertSortFreeIxscan(
      'Account list sort',
      Account.find({ user: uId }).sort({ createdAt: -1 }),
      'user_1_createdAt_-1'
    );
    await assertSortFreeIxscan(
      'InvestmentHolding list sort',
      InvestmentHolding.find({ user: uId }).sort({ createdAt: -1 }),
      'user_1_createdAt_-1'
    );
    await assertSortFreeIxscan(
      'NetWorthItem list sort',
      NetWorthItem.find({ user: uId }).sort({ createdAt: -1 }),
      'user_1_createdAt_-1'
    );
    await assertSortFreeIxscan(
      'RecurringTransaction list sort',
      RecurringTransaction.find({ user: uId }).sort({ createdAt: -1 }),
      'user_1_createdAt_-1'
    );
    await assertSortFreeIxscan(
      'SavingsPlan list sort',
      SavingsPlan.find({ user: uId }).sort({ createdAt: -1 }),
      'user_1_createdAt_-1'
    );
    await assertSortFreeIxscan(
      'NetWorthSnapshot bounded backward scan',
      NetWorthSnapshot.find({ user: uId }).sort({ snapshotDate: -1 }).limit(365),
      'user_1_snapshotDate_1'
    );
  });

  it('reconciles debt lifecycle snapshots, cross-currency JPY transfers, investment portfolio valuation, and multi-tenant isolation', { timeout: 25_000 }, async () => {
    const regC = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: { name: 'Chathura Silva', email: 'tx.chathura@example.com', password: 'Password123' },
    });
    assert.equal(regC.status, 201);
    const tokenC = regC.body.token;

    const loginB = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'tx.bob@example.com', password: 'Password123' },
    });
    assert.equal(loginB.status, 200);
    const tokenB = loginB.body.token;

    // 1. Create asset + debt -> NetWorthSnapshot reflects both asset and active debt liability
    const nwAsset = await invokeApp(app, {
      method: 'POST',
      url: '/api/net-worth/items',
      headers: { Authorization: `Bearer ${tokenC}` },
      body: { name: 'Treasury Deposit', itemType: 'asset', category: 'Cash', value: 500000, valuationType: 'verified' },
    });
    assert.equal(nwAsset.status, 201);

    const createdDebtRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/debts',
      headers: { Authorization: `Bearer ${tokenC}` },
      body: {
        name: 'Auto Loan',
        debtType: 'auto_loan',
        principalBalance: 120000,
        interestRate: 11.5,
        minimumPayment: 10000,
      },
    });
    assert.equal(createdDebtRes.status, 201);
    const debtId = createdDebtRes.body.data._id;

    let nwCheck = await invokeApp(app, {
      url: '/api/net-worth',
      headers: { Authorization: `Bearer ${tokenC}` },
    });
    assert.equal(nwCheck.body.summary.totalAssets, 500000);
    assert.equal(nwCheck.body.summary.totalLiabilities, 120000);
    assert.equal(nwCheck.body.summary.netWorth, 380000);

    // 2. Pay down Rs. 20,000 on debt -> snapshot & net worth update to Rs. 400,000
    const payRes = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/debts/${debtId}/payment`,
      headers: { Authorization: `Bearer ${tokenC}` },
      body: { amount: 20000 },
    });
    assert.equal(payRes.status, 200);

    nwCheck = await invokeApp(app, {
      url: '/api/net-worth',
      headers: { Authorization: `Bearer ${tokenC}` },
    });
    assert.equal(nwCheck.body.summary.totalLiabilities, 100000);
    assert.equal(nwCheck.body.summary.netWorth, 400000);

    // 3. Cross-currency USD -> zero-decimal JPY transfer rounds converted JPY cleanly
    const usdAcc = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts',
        headers: { Authorization: `Bearer ${tokenC}` },
        body: { name: 'USD Travel Account', accountType: 'bank', currency: 'USD', balance: 1000 },
      })
    ).body.data;
    const jpyAcc = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts',
        headers: { Authorization: `Bearer ${tokenC}` },
        body: { name: 'JPY Wallet', accountType: 'wallet', currency: 'JPY', balance: 10000 },
      })
    ).body.data;

    const fxTransfer = await invokeApp(app, {
      method: 'POST',
      url: '/api/accounts/transfer',
      headers: { Authorization: `Bearer ${tokenC}` },
      body: {
        fromAccountId: usdAcc._id,
        toAccountId: jpyAcc._id,
        amount: 100.25,
        exchangeRate: 152.33,
      },
    });
    assert.equal(fxTransfer.status, 201);
    assert.equal((await Account.findById(usdAcc._id)).balance, 899.75);
    // 100.25 * 152.33 = 15271.0825 -> JPY rounds to 15271 -> 10000 + 15271 = 25271
    assert.equal((await Account.findById(jpyAcc._id)).balance, 25271);

    // 4. Investment holding creation & portfolio summary + strict tenant isolation against Bob
    const holdingRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/investments',
      headers: { Authorization: `Bearer ${tokenC}` },
      body: {
        name: 'Global Index ETF',
        symbol: 'GLB',
        assetClass: 'etf',
        currency: 'LKR',
        quantity: 12.5,
        averageCost: 4000,
        currentPrice: 4400,
      },
    });
    assert.equal(holdingRes.status, 201);

    const portfolioC = await invokeApp(app, {
      url: '/api/investments',
      headers: { Authorization: `Bearer ${tokenC}` },
    });
    assert.equal(portfolioC.status, 200);
    assert.equal(portfolioC.body.summaryByCurrency.LKR.costBasis, 50000);
    assert.equal(portfolioC.body.summaryByCurrency.LKR.valuedCostBasis, 50000);
    assert.equal(portfolioC.body.summaryByCurrency.LKR.currentValue, 55000);
    assert.equal(portfolioC.body.summaryByCurrency.LKR.unrealizedGainLoss, 5000);

    // Bob cannot read or mutate Chathura's holdings or debts
    const bobDeleteHolding = await invokeApp(app, {
      method: 'DELETE',
      url: `/api/investments/${holdingRes.body.data._id}`,
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(bobDeleteHolding.status, 404);
  });
});

describe('Phase 2A Standalone MongoDB Compatibility Policy (Isolated Standalone mongod)', () => {
  let standaloneInstance;
  let prevJwtSecret;
  let prevNodeEnv;

  before(async () => {
    registerRateLimiter.reset();
    loginRateLimiter.reset();
    loginEmailRateLimiter.reset();
    prevJwtSecret = process.env.JWT_SECRET;
    prevNodeEnv = process.env.NODE_ENV;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.NODE_ENV = 'test';

    standaloneInstance = await startIsolatedMongod({ replSet: null });
    try {
      await mongoose.connect(
        `mongodb://127.0.0.1:${standaloneInstance.port}/paisapath_phase2_standalone`,
        MONGO_CONNECT_OPTIONS
      );
    } catch (setupError) {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect().catch(() => {});
      }
      if (standaloneInstance) {
        await standaloneInstance.stop();
        standaloneInstance = null;
      }
      throw setupError;
    }
  }, { timeout: 30_000 });

  after(async () => {
    try {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
    } finally {
      if (standaloneInstance) {
        await standaloneInstance.stop();
        standaloneInstance = null;
      }
      if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevJwtSecret;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  }, { timeout: 20_000 });

  it('reports transactionsSupported=false, refuses non-atomic writes in production, and runs compensating rollback in non-production', { timeout: 25_000 }, async () => {
    const health = await invokeApp(app, { url: '/api/health/ready' });
    assert.equal(health.status, 200);
    assert.equal(health.body.transactionsSupported, false);

    const reg = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: { name: 'Standalone User', email: 'standalone@example.com', password: 'Password123' },
    });
    const token = reg.body.token;

    const acc1 = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts',
        headers: { Authorization: `Bearer ${token}` },
        body: { name: 'Bank', accountType: 'bank', currency: 'LKR', balance: 20000 },
      })
    ).body.data;
    const acc2 = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts',
        headers: { Authorization: `Bearer ${token}` },
        body: { name: 'Cash', accountType: 'cash', currency: 'LKR', balance: 5000 },
      })
    ).body.data;

    // 1. In production mode without explicit opt-in -> MUST refuse non-atomic standalone writes (503)
    const standaloneDebt = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/debts',
        headers: { Authorization: `Bearer ${token}` },
        body: {
          name: 'Standalone Loan',
          debtType: 'personal_loan',
          principalBalance: 10000,
          interestRate: 10,
          minimumPayment: 1000,
        },
      })
    ).body.data;
    const standaloneGoal = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/savings-goals',
        headers: { Authorization: `Bearer ${token}` },
        body: { name: 'Standalone Goal', targetAmount: 10000, savedAmount: 1000 },
      })
    ).body.goal;
    const standalonePlan = (
      await invokeApp(app, {
        method: 'POST',
        url: '/api/savings-plans',
        headers: { Authorization: `Bearer ${token}` },
        body: {
          goalId: standaloneGoal._id,
          name: 'Standalone Plan',
          contributionAmount: 1000,
          frequency: 'monthly',
          startDate: getColomboTodayKey(),
        },
      })
    ).body.data;

    process.env.NODE_ENV = 'production';
    const prodRefused = await invokeApp(app, {
      method: 'POST',
      url: '/api/accounts/transfer',
      headers: { Authorization: `Bearer ${token}` },
      body: { fromAccountId: acc1._id, toAccountId: acc2._id, amount: 1000 },
    });
    assert.equal(prodRefused.status, 503);
    assert.equal((await Account.findById(acc1._id)).balance, 20000);
    assert.equal((await Account.findById(acc2._id)).balance, 5000);

    const prodDebtRefused = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/debts/${standaloneDebt._id}/payment`,
      headers: { Authorization: `Bearer ${token}` },
      body: { amount: 1000 },
    });
    assert.equal(prodDebtRefused.status, 503);
    assert.equal((await DebtAccount.findById(standaloneDebt._id)).principalBalance, 10000);

    const prodGoalAddRefused = await invokeApp(app, {
      method: 'POST',
      url: `/api/savings-goals/${standaloneGoal._id}/add-money`,
      headers: { Authorization: `Bearer ${token}` },
      body: { amount: 500 },
    });
    assert.equal(prodGoalAddRefused.status, 503);
    assert.equal((await SavingsGoal.findById(standaloneGoal._id)).savedAmount, 1000);

    const prodPlanRefused = await invokeApp(app, {
      method: 'POST',
      url: `/api/savings-plans/${standalonePlan._id}/record-contribution`,
      headers: { Authorization: `Bearer ${token}` },
      body: { amount: 1000 },
    });
    assert.equal(prodPlanRefused.status, 503);
    assert.equal((await SavingsGoal.findById(standaloneGoal._id)).savedAmount, 1000);
    assert.equal((await SavingsPlan.findById(standalonePlan._id)).contributionsCount, 0);

    const prodDeleteAccRefused = await invokeApp(app, {
      method: 'DELETE',
      url: `/api/accounts/${acc2._id}`,
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(prodDeleteAccRefused.status, 503);
    assert.ok(await Account.findById(acc2._id));

    // 2. In non-production mode -> runs explicit standalone_fallback (atomic: false)
    process.env.NODE_ENV = 'test';
    const devFallback = await invokeApp(app, {
      method: 'POST',
      url: '/api/accounts/transfer',
      headers: { Authorization: `Bearer ${token}` },
      body: { fromAccountId: acc1._id, toAccountId: acc2._id, amount: 1000 },
    });
    assert.equal(devFallback.status, 201);
    assert.equal(devFallback.body.meta.atomic, false);
    assert.equal(devFallback.body.meta.executionMode, 'standalone_fallback');
    assert.equal((await Account.findById(acc1._id)).balance, 19000);
    assert.equal((await Account.findById(acc2._id)).balance, 6000);

    // 3. Simulated failure during standalone fallback triggers compensating rollback cleanly
    const restoreFail = stubProperties(AccountTransfer, {
      async create() {
        throw new Error('Simulated standalone ledger error');
      },
    });
    try {
      const failed = await invokeApp(app, {
        method: 'POST',
        url: '/api/accounts/transfer',
        headers: { Authorization: `Bearer ${token}` },
        body: { fromAccountId: acc1._id, toAccountId: acc2._id, amount: 2500 },
      });
      assert.equal(failed.status, 500);
    } finally {
      restoreFail();
    }
    assert.equal((await Account.findById(acc1._id)).balance, 19000);
    assert.equal((await Account.findById(acc2._id)).balance, 6000);
  });
});
