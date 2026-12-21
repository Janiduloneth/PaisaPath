import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import User from '../models/User.js';
import Transaction from '../models/Transaction.js';
import SavingsGoal from '../models/SavingsGoal.js';
import Budget from '../models/Budget.js';
import Notification from '../models/Notification.js';
import RecurringTransaction from '../models/RecurringTransaction.js';
import BillSubscription from '../models/BillSubscription.js';
import SavingsPlan from '../models/SavingsPlan.js';
import NetWorthItem from '../models/NetWorthItem.js';
import NetWorthSnapshot from '../models/NetWorthSnapshot.js';
import DebtAccount from '../models/DebtAccount.js';
import UserPreference from '../models/UserPreference.js';
import Account from '../models/Account.js';
import AccountTransfer from '../models/AccountTransfer.js';
import InvestmentHolding from '../models/InvestmentHolding.js';
import { buildMongoConnectionOptions } from '../config/db.js';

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

const serializeKey = (keyObj) => JSON.stringify(keyObj);

const getSchemaIndexKeys = (model) =>
  model.schema.indexes().map(([keys, opts]) => ({
    key: serializeKey(keys),
    unique: Boolean(opts?.unique),
    partialFilterExpression: opts?.partialFilterExpression || null,
  }));

describe('Stage 3B-3: MongoDB Schema Index Catalog & Hygiene', () => {
  it('defines exactly 33 secondary indexes (48 total including _id_) across all 15 models', () => {
    let secondaryCount = 0;
    for (const model of ALL_MODELS) {
      secondaryCount += model.schema.indexes().length;
    }
    assert.equal(secondaryCount, 33);
    assert.equal(secondaryCount + ALL_MODELS.length, 48);
  });

  it('has zero redundant non-unique single-field user_1 indexes and zero unused standalone FK/filter indexes', () => {
    const forbiddenNonUniqueKeys = new Set([
      serializeKey({ user: 1 }),
      serializeKey({ budget: 1 }),
      serializeKey({ goal: 1 }),
      serializeKey({ bill: 1 }),
      serializeKey({ user: 1, accountType: 1 }),
      serializeKey({ user: 1, assetClass: 1 }),
      serializeKey({ user: 1, itemType: 1 }),
      serializeKey({ user: 1, status: 1, dueDate: 1 }),
      serializeKey({ user: 1, status: 1, nextContributionDate: 1 }),
      serializeKey({ user: 1, date: -1 }),
      serializeKey({ user: 1, transferDate: -1 }),
      serializeKey({ user: 1, status: 1 }),
    ]);

    for (const model of ALL_MODELS) {
      for (const idx of getSchemaIndexKeys(model)) {
        if (idx.key === serializeKey({ user: 1 }) && model === UserPreference) {
          assert.equal(idx.unique, true, 'UserPreference user_1 index must be unique');
          continue;
        }
        assert.ok(
          !forbiddenNonUniqueKeys.has(idx.key),
          `Unexpected redundant/superseded index ${idx.key} on ${model.modelName}`
        );
      }
    }

    // UserPreference should not duplicate index: true alongside unique: true
    const prefUserOpts = UserPreference.schema.path('user').options;
    assert.equal(prefUserOpts.unique, true);
    assert.notEqual(prefUserOpts.index, true);
  });

  it('declares all optimized compound sort and query indexes across updated models', () => {
    const expectedByModel = [
      [Transaction, [{ user: 1, date: -1, createdAt: -1 }, { user: 1, type: 1, date: -1 }, { user: 1, account: 1 }]],
      [AccountTransfer, [{ user: 1, transferDate: -1, createdAt: -1 }, { user: 1, fromAccount: 1 }, { user: 1, toAccount: 1 }]],
      [Notification, [{ user: 1, isDismissed: 1, createdAt: -1 }, { user: 1, createdAt: -1 }, { user: 1, type: 1 }]],
      [BillSubscription, [{ user: 1, dueDate: 1, createdAt: -1 }, { user: 1, kind: 1, dueDate: 1, createdAt: -1 }, { user: 1, recurringRule: 1 }]],
      [DebtAccount, [{ user: 1, status: 1, interestRate: -1 }]],
      [Account, [{ user: 1, createdAt: -1 }]],
      [InvestmentHolding, [{ user: 1, createdAt: -1 }]],
      [NetWorthItem, [{ user: 1, createdAt: -1 }]],
      [RecurringTransaction, [{ user: 1, status: 1, nextRunDate: 1 }, { user: 1, createdAt: -1 }]],
      [SavingsPlan, [{ user: 1, createdAt: -1 }, { user: 1, goal: 1 }]],
      [SavingsGoal, [{ user: 1, createdAt: -1 }]],
      [Budget, [{ user: 1, period: 1, categoryKey: 1 }]],
      [NetWorthSnapshot, [{ user: 1, snapshotDate: 1 }]],
      [User, [{ email: 1 }]],
      [UserPreference, [{ user: 1 }]],
    ];

    for (const [model, expectedKeys] of expectedByModel) {
      const actualKeys = new Set(getSchemaIndexKeys(model).map((i) => i.key));
      for (const expectedKey of expectedKeys) {
        assert.ok(
          actualKeys.has(serializeKey(expectedKey)),
          `Missing expected index ${serializeKey(expectedKey)} on ${model.modelName}`
        );
      }
    }
  });

  it('preserves all 5 existing unique partial idempotency indexes and 3 notification deduplication indexes untouched', () => {
    const txIndexes = getSchemaIndexKeys(Transaction);
    const expectedTxPartials = [
      {
        key: serializeKey({ user: 1, recurringRule: 1, occurrenceKey: 1 }),
        partial: { recurringRule: { $type: 'objectId' }, occurrenceKey: { $type: 'string', $gt: '' } },
      },
      {
        key: serializeKey({ user: 1, billSubscription: 1, billPaymentKey: 1 }),
        partial: { billSubscription: { $type: 'objectId' }, billPaymentKey: { $type: 'string', $gt: '' } },
      },
      {
        key: serializeKey({ user: 1, debtAccount: 1, debtPaymentKey: 1 }),
        partial: { debtAccount: { $type: 'objectId' }, debtPaymentKey: { $type: 'string', $gt: '' } },
      },
      {
        key: serializeKey({ user: 1, savingsPlan: 1, savingsContributionKey: 1 }),
        partial: { savingsPlan: { $type: 'objectId' }, savingsContributionKey: { $type: 'string', $gt: '' } },
      },
    ];
    for (const exp of expectedTxPartials) {
      const found = txIndexes.find((i) => i.key === exp.key);
      assert.ok(found, `Missing Transaction unique partial index ${exp.key}`);
      assert.equal(found.unique, true);
      assert.deepEqual(found.partialFilterExpression, exp.partial);
    }

    const transferIdx = getSchemaIndexKeys(AccountTransfer).find(
      (i) => i.key === serializeKey({ user: 1, idempotencyKey: 1 })
    );
    assert.ok(transferIdx);
    assert.equal(transferIdx.unique, true);
    assert.deepEqual(transferIdx.partialFilterExpression, {
      idempotencyKey: { $type: 'string', $gt: '' },
    });

    const notifPartials = getSchemaIndexKeys(Notification).filter((i) => i.partialFilterExpression);
    assert.equal(notifPartials.length, 3);
    for (const p of notifPartials) {
      assert.equal(p.unique, true);
      assert.ok(!JSON.stringify(p.partialFilterExpression).includes('"$ne"'));
    }
  });

  it('keeps autoIndex disabled in production so index migrations are controlled explicitly', () => {
    assert.equal(buildMongoConnectionOptions({ NODE_ENV: 'production' }).autoIndex, false);
    assert.equal(buildMongoConnectionOptions({ NODE_ENV: 'development' }).autoIndex, true);
  });
});
