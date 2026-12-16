import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

import app from '../app.js';
import User from '../models/User.js';
import SavingsGoal from '../models/SavingsGoal.js';
import { invokeApp, stubProperties } from './helpers/httpTestHelper.js';

const TEST_JWT_SECRET = 'test-only-ephemeral-jwt-secret-key';

describe('Savings Goals Validation, Add Money & Ownership Isolation', () => {
  let prevJwtSecret;
  let restoreUser;
  let restoreGoal;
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

    restoreGoal = stubProperties(SavingsGoal, {
      async create(doc) {
        const created = { _id: new mongoose.Types.ObjectId(), ...doc };
        store.push(created);
        return created;
      },
      find(query) {
        return {
          sort: async () => store.filter((g) => String(g.user) === String(query.user)),
        };
      },
      async findOne(query) {
        return (
          store.find(
            (g) =>
              String(g._id) === String(query._id) &&
              String(g.user) === String(query.user)
          ) || null
        );
      },
      async findOneAndUpdate(query, update) {
        const item = store.find(
          (g) =>
            String(g._id) === String(query._id) &&
            String(g.user) === String(query.user)
        );
        if (!item) return null;
        Object.assign(item, update.$set);
        return item;
      },
      async findOneAndDelete(query) {
        const idx = store.findIndex(
          (g) =>
            String(g._id) === String(query._id) &&
            String(g.user) === String(query.user)
        );
        if (idx === -1) return null;
        return store.splice(idx, 1)[0];
      },
    });
  });

  afterEach(() => {
    restoreUser();
    restoreGoal();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  });

  it('rejects invalid savings goal creation payloads', async () => {
    for (const badBody of [
      {},
      { name: '   ', targetAmount: 1000 },
      { name: 'Laptop', targetAmount: 0 },
      { name: 'Laptop', targetAmount: 0.5 },
      { name: 'Laptop', targetAmount: -100 },
      { name: 'Laptop', targetAmount: 1000, savedAmount: -10 },
      { name: 'Laptop', targetAmount: 1000, savedAmount: 1500 },
      { name: 'Laptop', targetAmount: 1000, targetDate: '2026-02-30' },
    ]) {
      const res = await invokeApp(app, {
        method: 'POST',
        url: '/api/savings-goals',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: badBody,
      });
      assert.equal(res.status, 400);
      assert.equal(res.body.success, false);
    }
  });

  it('validates Add Money, IEEE-754 float precision, single-goal envelope, and goal balance bounds', async () => {
    const created = await invokeApp(app, {
      method: 'POST',
      url: '/api/savings-goals',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        user: String(userBId),
        name: 'Emergency Fund',
        targetAmount: 100.3,
        savedAmount: 100.1,
        targetDate: null,
        category: '',
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.goal.user, String(userAId));
    assert.equal(created.body.goal.category, 'Other');
    const goalId = created.body.goal._id;

    // Single GET returns { success: true, goal }
    const single = await invokeApp(app, {
      url: `/api/savings-goals/${goalId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(single.status, 200);
    assert.equal(single.body.success, true);
    assert.equal(single.body.goal._id, goalId);

    // Add Money exceeding target -> 400
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PUT',
          url: `/api/savings-goals/${goalId}`,
          headers: { Authorization: `Bearer ${tokenA}` },
          body: { savedAmount: 101 },
        })
      ).status,
      400
    );

    // Negative savedAmount -> 400
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PUT',
          url: `/api/savings-goals/${goalId}`,
          headers: { Authorization: `Bearer ${tokenA}` },
          body: { savedAmount: -5 },
        })
      ).status,
      400
    );

    // Lowering targetAmount below savedAmount -> 400
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PUT',
          url: `/api/savings-goals/${goalId}`,
          headers: { Authorization: `Bearer ${tokenA}` },
          body: { targetAmount: 50 },
        })
      ).status,
      400
    );

    // IEEE-754 float drift (100.1 + 0.2) -> accepted & normalized to 100.3
    const addMoney = await invokeApp(app, {
      method: 'PUT',
      url: `/api/savings-goals/${goalId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
      body: { savedAmount: 100.1 + 0.2 },
    });
    assert.equal(addMoney.status, 200);
    assert.equal(addMoney.body.goal.savedAmount, 100.3);
  });

  it('enforces cross-user ownership isolation on savings goals', async () => {
    const created = await invokeApp(app, {
      method: 'POST',
      url: '/api/savings-goals',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: {
        name: 'Travel Fund',
        targetAmount: 50000,
        savedAmount: 10000,
      },
    });
    const goalId = created.body.goal._id;

    const listB = await invokeApp(app, {
      url: '/api/savings-goals',
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(listB.status, 200);
    assert.equal(listB.body.count, 0);

    assert.equal(
      (
        await invokeApp(app, {
          url: `/api/savings-goals/${goalId}`,
          headers: { Authorization: `Bearer ${tokenB}` },
        })
      ).status,
      404
    );
    assert.equal(
      (
        await invokeApp(app, {
          method: 'PUT',
          url: `/api/savings-goals/${goalId}`,
          headers: { Authorization: `Bearer ${tokenB}` },
          body: { savedAmount: 0 },
        })
      ).status,
      404
    );
    assert.equal(
      (
        await invokeApp(app, {
          method: 'DELETE',
          url: `/api/savings-goals/${goalId}`,
          headers: { Authorization: `Bearer ${tokenB}` },
        })
      ).status,
      404
    );

    // Owner delete succeeds
    const delA = await invokeApp(app, {
      method: 'DELETE',
      url: `/api/savings-goals/${goalId}`,
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(delA.status, 200);
  });
});
