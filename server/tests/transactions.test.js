import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import Transaction from '../models/Transaction.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Transactions CRUD Validation & User Ownership Isolation', () => {
  let prevJwtSecret;
  let restoreUser;
  let restoreTx;
  let userAId;
  let userBId;
  let tokenA;
  let tokenB;
  let store;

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

    store = [];

    restoreUser = stubProperties(User, {
      findById(id) {
        return { select: async () => userMap.get(String(id)) || null };
      },
    });

    restoreTx = stubProperties(Transaction, {
      async create(doc) {
        const created = { _id: new mongoose.Types.ObjectId(), ...doc };
        store.push(created);
        return created;
      },
      find(query) {
        return {
          sort: async () => store.filter((t) => String(t.user) === String(query.user)),
        };
      },
      async findOne(query) {
        return (
          store.find(
            (t) =>
              String(t._id) === String(query._id) &&
              String(t.user) === String(query.user)
          ) || null
        );
      },
      async findOneAndUpdate(query, update) {
        const item = store.find(
          (t) =>
            String(t._id) === String(query._id) &&
            String(t.user) === String(query.user)
        );
        if (!item) return null;
        Object.assign(item, update.$set);
        return item;
      },
      async findOneAndDelete(query) {
        const idx = store.findIndex(
          (t) =>
            String(t._id) === String(query._id) &&
            String(t.user) === String(query.user)
        );
        if (idx === -1) return null;
        return store.splice(idx, 1)[0];
      },
    });
  });

  afterEach(() => {
    restoreUser();
    restoreTx();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('rejects invalid transaction payloads (amount, type, date, blank fields, malformed body)', async () => {
    for (const badBody of [
      {},
      { name: '   ', amount: 100, category: 'Food', type: 'expense' },
      { name: 'Lunch', amount: 0, category: 'Food', type: 'expense' },
      { name: 'Lunch', amount: -25, category: 'Food', type: 'expense' },
      { name: 'Lunch', amount: true, category: 'Food', type: 'expense' },
      { name: 'Lunch', amount: 100, category: '   ', type: 'expense' },
      { name: 'Lunch', amount: 100, category: 'Food', type: 'crypto' },
      { name: 'Lunch', amount: 100, category: 'Food', type: 'expense', date: '2026-02-31' },
      { name: 'Lunch', amount: 100, category: 'Food', type: 'expense', date: '' },
    ]) {
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/transactions',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: badBody,
      });
      assert.equal(res.status, 400);
      assert.equal(res.body.success, false);
    }
  });

  it('supports full CRUD, blocks user mass assignment, and rejects invalid ObjectIds / empty updates', async () => {
    // Create while attempting to spoof user: userBId
    const created = await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        user: String(userBId),
        name: '  Salary  ',
        amount: 120000,
        category: '  Work  ',
        type: 'income',
        date: '2026-12-05',
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.user, String(userAId));
    assert.equal(created.body.data.name, 'Salary');
    assert.equal(created.body.data.category, 'Work');
    const txId = created.body.data._id;

    // Invalid ObjectId -> 400
    assert.equal(
      (
        await invokeApp(app, {
          url: '/api/transactions/not-valid-id',
          headers: { Authorization: `Bearer ${tokenA}` },
        })
      ).status,
      400
    );

    // Empty or disallowed-only update -> 400
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PUT',
          url: `/api/transactions/${txId}`,
          headers: { Authorization: `Bearer ${tokenA}` },
          body: { user: String(userBId) },
        })
      ).status,
      400
    );

    // Partial update -> 200
    const updated = await invokeApp(app, {
      method: 'PUT',
      url: `/api/transactions/${txId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { amount: 135000 },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.amount, 135000);

    // Delete -> 200, then second delete -> 404
    const del = await invokeApp(app, {
      method: 'DELETE',
      url: `/api/transactions/${txId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(del.status, 200);

    const delAgain = await invokeApp(app, {
      method: 'DELETE',
      url: `/api/transactions/${txId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(delAgain.status, 404);
  });

  it('enforces strict cross-user isolation across list, get, update, and delete', async () => {
    const created = await invokeApp(app, {
      method: 'POST',
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        name: 'Private Expense',
        amount: 5000,
        category: 'Personal',
        type: 'expense',
        date: '2026-12-10',
      },
    });
    const txId = created.body.data._id;

    // User B list does not contain User A's transaction
    const listB = await invokeApp(app, {
      url: '/api/transactions',
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(listB.status, 200);
    assert.equal(listB.body.count, 0);

    // User B gets 404 for GET, PUT, DELETE on User A's transaction
    assert.equal(
      (
        await invokeApp(app, {
          url: `/api/transactions/${txId}`,
          headers: { Authorization: `Bearer ${tokenB}` },
        })
      ).status,
      404
    );
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PUT',
          url: `/api/transactions/${txId}`,
          headers: { Authorization: `Bearer ${tokenB}` },
          body: { amount: 1 },
        })
      ).status,
      404
    );
    assert.equal(
      (
        await invokeApp(app, {
          method: 'DELETE',
          url: `/api/transactions/${txId}`,
          headers: { Authorization: `Bearer ${tokenB}` },
        })
      ).status,
      404
    );
  });
});
