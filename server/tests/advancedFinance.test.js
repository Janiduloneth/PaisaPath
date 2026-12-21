import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import Account from '../models/Account.js';
import AccountTransfer from '../models/AccountTransfer.js';
import InvestmentHolding from '../models/InvestmentHolding.js';
import Transaction from '../models/Transaction.js';
import {
  convertWithExplicitRate,
  roundForCurrency,
} from '../utils/currencyUtils.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Multi-Currency Precision & Conversion Transparency', () => {
  it('handles zero-decimal currencies (JPY) and two-decimal currencies (LKR/USD) with explicit exchange rates', () => {
    assert.equal(roundForCurrency(1050.7, 'JPY'), 1051);
    assert.equal(roundForCurrency(10.126, 'USD'), 10.13);

    const same = convertWithExplicitRate(5000, 'LKR', 'LKR');
    assert.equal(same.convertedAmount, 5000);
    assert.equal(same.isConvertedEstimate, false);

    const missingRate = convertWithExplicitRate(100, 'USD', 'LKR', null);
    assert.ok(missingRate.error);

    const converted = convertWithExplicitRate(100, 'USD', 'LKR', 300.5);
    assert.equal(converted.convertedAmount, 30050);
    assert.equal(converted.isConvertedEstimate, true);
  });
});

describe('Phase 7 Accounts, Transfers & Manual Investment Portfolio API', () => {
  let prevJwtSecret;
  let restoreUser;
  let restoreAccount;
  let restoreTransfer;
  let restoreHolding;
  let restoreTransaction;
  let unlinkedAccountQueries;
  let userAId;
  let userBId;
  let tokenA;
  let tokenB;
  let accountStore;
  let transferStore;
  let holdingStore;

  const matchesQuery = (doc, query) => {
    for (const [key, expected] of Object.entries(query)) {
      if (String(doc[key]) !== String(expected)) return false;
    }
    return true;
  };

  const makeThenableList = (items) => {
    const promise = Promise.resolve(items);
    promise.sort = async () => [...items];
    return promise;
  };

  beforeEach(() => {
    prevJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;

    userAId = new mongoose.Types.ObjectId();
    userBId = new mongoose.Types.ObjectId();
    tokenA = jwt.sign({ id: String(userAId) }, TEST_JWT_SECRET, { algorithm: 'HS256' });
    tokenB = jwt.sign({ id: String(userBId) }, TEST_JWT_SECRET, { algorithm: 'HS256' });

    const userMap = new Map([
      [String(userAId), { _id: userAId, name: 'User A', email: 'a@example.com' }],
      [String(userBId), { _id: userBId, name: 'User B', email: 'b@example.com' }],
    ]);

    accountStore = [];
    transferStore = [];
    holdingStore = [];

    restoreUser = stubProperties(User, {
      findById(id) {
        return { select: async () => userMap.get(String(id)) || null };
      },
    });

    restoreAccount = stubProperties(Account, {
      async create(doc) {
        const created = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...doc };
        accountStore.push(created);
        return created;
      },
      find(query) {
        return makeThenableList(accountStore.filter((a) => matchesQuery(a, query)));
      },
      async findOne(query) {
        return accountStore.find((a) => matchesQuery(a, query)) || null;
      },
      async findOneAndUpdate(query, update) {
        const item = accountStore.find((a) => matchesQuery(a, query));
        if (!item) return null;
        Object.assign(item, update.$set);
        return item;
      },
      async findOneAndDelete(query) {
        const idx = accountStore.findIndex((a) => matchesQuery(a, query));
        if (idx === -1) return null;
        return accountStore.splice(idx, 1)[0];
      },
    });

    restoreTransfer = stubProperties(AccountTransfer, {
      async create(doc) {
        const created = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...doc };
        transferStore.push(created);
        return created;
      },
      find(query) {
        return makeThenableList(transferStore.filter((t) => matchesQuery(t, query)));
      },
      async countDocuments(query) {
        return transferStore.filter((t) => {
          if (String(t.user) !== String(query.user)) return false;
          if (Array.isArray(query.$or)) {
            return query.$or.some(
              (cond) =>
                (cond.fromAccount && String(t.fromAccount) === String(cond.fromAccount)) ||
                (cond.toAccount && String(t.toAccount) === String(cond.toAccount))
            );
          }
          return true;
        }).length;
      },
    });

    unlinkedAccountQueries = [];
    restoreTransaction = stubProperties(Transaction, {
      async updateMany(filter, update) {
        unlinkedAccountQueries.push({ filter, update });
        return { modifiedCount: 0 };
      },
    });

    restoreHolding = stubProperties(InvestmentHolding, {
      async create(doc) {
        const created = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...doc };
        holdingStore.push(created);
        return created;
      },
      find(query) {
        return makeThenableList(holdingStore.filter((h) => matchesQuery(h, query)));
      },
      async findOneAndUpdate(query, update) {
        const item = holdingStore.find((h) => matchesQuery(h, query));
        if (!item) return null;
        Object.assign(item, update.$set);
        return item;
      },
      async findOneAndDelete(query) {
        const idx = holdingStore.findIndex((h) => matchesQuery(h, query));
        if (idx === -1) return null;
        return holdingStore.splice(idx, 1)[0];
      },
    });
  });

  afterEach(() => {
    restoreUser();
    restoreAccount();
    restoreTransfer();
    restoreHolding();
    restoreTransaction();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('requires authentication on accounts and investments endpoints', async () => {
    assert.equal((await invokeApp(app, { url: '/api/accounts' })).status, 401);
    assert.equal((await invokeApp(app, { url: '/api/investments' })).status, 401);
  });

  it('supports multi-account CRUD, cross-currency transfers without double-counting, and user isolation', async () => {
    const bankAcc = await invokeApp(app, {
      method: 'POST',
      url: '/api/accounts',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { name: 'Main Bank', accountType: 'bank', currency: 'LKR', balance: 200000 },
    });
    const usdAcc = await invokeApp(app, {
      method: 'POST',
      url: '/api/accounts',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { name: 'USD Wallet', accountType: 'wallet', currency: 'USD', balance: 100 },
    });
    assert.equal(bankAcc.status, 201);
    assert.equal(usdAcc.status, 201);

    // Same-account transfer rejected -> 400
    assert.equal(
      (
        await invokeApp(app, {
          method: 'POST',
          url: '/api/accounts/transfer',
          headers: { Authorization: `Bearer ${tokenA}` },
          body: {
            fromAccountId: bankAcc.body.data._id,
            toAccountId: bankAcc.body.data._id,
            amount: 1000,
          },
        })
      ).status,
      400
    );

    // Cross-currency transfer without exchangeRate rejected -> 400
    assert.equal(
      (
        await invokeApp(app, {
          method: 'POST',
          url: '/api/accounts/transfer',
          headers: { Authorization: `Bearer ${tokenA}` },
          body: {
            fromAccountId: usdAcc.body.data._id,
            toAccountId: bankAcc.body.data._id,
            amount: 50,
          },
        })
      ).status,
      400
    );

    // Valid cross-currency transfer with explicit exchange rate -> updates balances cleanly
    const transfer = await invokeApp(app, {
      method: 'POST',
      url: '/api/accounts/transfer',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        fromAccountId: usdAcc.body.data._id,
        toAccountId: bankAcc.body.data._id,
        amount: 50,
        exchangeRate: 300,
      },
    });
    assert.equal(transfer.status, 201);
    assert.equal(transfer.body.data.isConvertedEstimate, true);
    assert.equal(transfer.body.accounts.from.balance, 50);
    assert.equal(transfer.body.accounts.to.balance, 215000);

    // Cross-user isolation
    assert.equal(
      (
        await invokeApp(app, {
          method: 'DELETE',
          url: `/api/accounts/${bankAcc.body.data._id}`,
          headers: { Authorization: `Bearer ${tokenB}` },
        })
      ).status,
      404
    );

    // Deletion safeguard: account with transfer history returns 409 Conflict
    const protectedDelete = await invokeApp(app, {
      method: 'DELETE',
      url: `/api/accounts/${bankAcc.body.data._id}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(protectedDelete.status, 409);
    assert.match(protectedDelete.body.message, /transfer history/i);

    // Account without transfer history deletes cleanly and unlinks Transaction.account
    const standalone = await invokeApp(app, {
      method: 'POST',
      url: '/api/accounts',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { name: 'Temp Cash', accountType: 'cash', currency: 'LKR', balance: 500 },
    });
    assert.equal(standalone.status, 201);
    const cleanDelete = await invokeApp(app, {
      method: 'DELETE',
      url: `/api/accounts/${standalone.body.data._id}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(cleanDelete.status, 200);
    assert.equal(unlinkedAccountQueries.length, 1);
    assert.equal(unlinkedAccountQueries[0].update.$set.account, null);
  });

  it('tracks manual investment holdings honestly without inventing market prices', async () => {
    // Holding without currentPrice -> currentValue & gainLoss remain null (never fabricated!)
    const unpriced = await invokeApp(app, {
      method: 'POST',
      url: '/api/investments',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        name: 'Treasury Bond',
        assetClass: 'bond',
        quantity: 10,
        averageCost: 5000,
        currency: 'LKR',
      },
    });
    assert.equal(unpriced.status, 201);
    assert.equal(unpriced.body.data.costBasis, 50000);
    assert.equal(unpriced.body.data.currentValue, null);
    assert.equal(unpriced.body.data.unrealizedGainLoss, null);
    assert.equal(unpriced.body.data.priceStatus, 'price_not_provided');

    // Holding with user-supplied currentPrice -> computes exact gain/loss
    const priced = await invokeApp(app, {
      method: 'POST',
      url: '/api/investments',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        name: 'Global Equity ETF',
        symbol: 'VT',
        assetClass: 'etf',
        quantity: 5,
        averageCost: 100,
        currentPrice: 120,
        currency: 'USD',
      },
    });
    assert.equal(priced.status, 201);
    assert.equal(priced.body.data.costBasis, 500);
    assert.equal(priced.body.data.currentValue, 600);
    assert.equal(priced.body.data.unrealizedGainLoss, 100);
    assert.equal(priced.body.data.returnPercent, 20);

    const portfolio = await invokeApp(app, {
      url: '/api/investments',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(portfolio.status, 200);
    assert.ok(portfolio.body.disclaimer.includes('Manual portfolio tracking only'));
    assert.equal(portfolio.body.summaryByCurrency.USD.unrealizedGainLoss, 100);
    assert.equal(portfolio.body.summaryByCurrency.LKR.unpricedHoldingsCount, 1);
  });
});
