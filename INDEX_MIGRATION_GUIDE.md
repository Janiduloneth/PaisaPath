# PaisaPath MongoDB Index Migration & Rollback Guide

This runbook documents the verified 15-collection MongoDB index catalog for PaisaPath, the **zero-downtime MongoDB Atlas rollout procedure**, post-migration `explain("executionStats")` verification steps, and the **complete rollback procedure**.

> **Operational Requirement (`server/config/db.js`):** In production (`NODE_ENV=production`), PaisaPath explicitly sets `autoIndex: false` so application restarts never trigger surprise index builds or startup contention on MongoDB Atlas. Production index changes **must** be executed intentionally using this runbook.
>
> **Safety Rules:**
> - Never run destructive database commands (`dropDatabase`, `drop`, unverified `deleteMany`) on production.
> - **Create all new indexes before dropping any superseded index.**
> - Never hardcode or commit `MONGO_URI` credentials; connect via `mongosh "$MONGO_URI"` using a privileged migration role only during the migration window, while keeping the runtime app user least-privileged (`readWrite` on `paisapath`).

---

## 1. Migration Summary (Stage 3B-3 — Option A)

- **Scope:** Compound sort/query index optimization and redundant/unused index cleanup across 13 Mongoose schemas (`Transaction`, `AccountTransfer`, `Notification`, `BillSubscription`, `DebtAccount`, `Account`, `InvestmentHolding`, `NetWorthItem`, `RecurringTransaction`, `SavingsPlan`, `Budget`, `NetWorthSnapshot`, `UserPreference`).
- **Index Count Change:** **59 → 48 total indexes** (`15` `_id_` + `33` secondary indexes — **11 fewer indexes** maintained on writes: `13` new/extended compound indexes added, `24` redundant or unused indexes removed).
- **Existing Unique Partial Idempotency Indexes:** **All 5 existing unique partial indexes on `transactions` (4) and `accounttransfers` (1) remain 100% untouched** (zero drop/recreate risk to live unique constraints). See [Section 6](#6-partial-unique-idempotency-indexes--planner-note) for the verified MongoDB query-planner note.
- **Measured `explain("executionStats")` Impact (Isolated Local MongoDB `8.2.7`, 38 hot queries):**
  - `COLLSCAN` queries: **0 → 0**
  - Queries with blocking in-memory `SORT`: **13 → 2** (only `Budget.getBudgets` remains, intentionally unindexed for its 4-key display sort over typically 2–20 budgets per user)
  - `getTransactions?page=1&limit=20`: `SORT -> FETCH -> IXSCAN` (`keys=80 docs=80`) → **`LIMIT -> FETCH -> IXSCAN`** (`user_1_date_-1_createdAt_-1`, **`keys=20 docs=20`**)
  - `getAccounts` top-20 transfers: `SORT -> FETCH -> IXSCAN` (`keys=30 docs=30`) → **`LIMIT -> FETCH -> IXSCAN`** (`user_1_transferDate_-1_createdAt_-1`, **`keys=20 docs=20`**)
  - `notificationSyncService` (`GET /api/notifications`): `SORT -> FETCH -> IXSCAN` → **`FETCH -> IXSCAN`** (`user_1_createdAt_-1`)
  - Standalone `budgetAlertService` / `financialReminderService`: full per-user notification scan → **`FETCH -> IXSCAN`** (`user_1_type_1`)
  - `getBills` (default & `?kind=`): `SORT -> FETCH -> IXSCAN` → **`FETCH -> IXSCAN`** (`user_1_dueDate_1_createdAt_-1`, `user_1_kind_1_dueDate_1_createdAt_-1`)
  - `deleteRecurringTransaction` bill unlink: full per-user bill scan → **`FETCH -> IXSCAN`** (`user_1_recurringRule_1`, `keys=1 docs=1`)
  - `getDebtAccounts`, `getAccounts`, `getInvestments`, `getNetWorthOverview`, `getRecurringTransactions`, `getSavingsPlans`: all blocking `SORT` stages eliminated.

---

## 2. Target 15-Collection Index Catalog (48 Total Indexes)

Every collection also maintains MongoDB's mandatory `_id_` (`{ _id: 1 }`) index (15 total). Secondary indexes (`33` total):

| Collection | Secondary Index Name | Key Pattern | Options | Primary Query / Integrity Purpose |
| --- | --- | --- | --- | --- |
| `users` | `email_1` | `{ email: 1 }` | `unique: true` | Login/registration email lookup & account uniqueness |
| `transactions` | `user_1_date_-1_createdAt_-1` | `{ user: 1, date: -1, createdAt: -1 }` | — | Paginated `getTransactions` (`O(limit)`, zero `SORT`), 6-month FI & `$group` prefix |
| `transactions` | `user_1_type_1_date_-1` | `{ user: 1, type: 1, date: -1 }` | — | `budgetAlertService` & `budgetController` expense date-range queries |
| `transactions` | `user_1_account_1` | `{ user: 1, account: 1 }` | — | `deleteAccount` transaction unlinking |
| `transactions` | `user_1_recurringRule_1_occurrenceKey_1` | `{ user: 1, recurringRule: 1, occurrenceKey: 1 }` | `unique: true`, partial `{ recurringRule: { $type: 'objectId' }, occurrenceKey: { $type: 'string', $gt: '' } }` | DB-level recurring transaction duplicate prevention (untouched) |
| `transactions` | `user_1_billSubscription_1_billPaymentKey_1` | `{ user: 1, billSubscription: 1, billPaymentKey: 1 }` | `unique: true`, partial `{ billSubscription: { $type: 'objectId' }, billPaymentKey: { $type: 'string', $gt: '' } }` | DB-level bill payment idempotency (untouched) |
| `transactions` | `user_1_debtAccount_1_debtPaymentKey_1` | `{ user: 1, debtAccount: 1, debtPaymentKey: 1 }` | `unique: true`, partial `{ debtAccount: { $type: 'objectId' }, debtPaymentKey: { $type: 'string', $gt: '' } }` | DB-level debt payment idempotency (untouched) |
| `transactions` | `user_1_savingsPlan_1_savingsContributionKey_1` | `{ user: 1, savingsPlan: 1, savingsContributionKey: 1 }` | `unique: true`, partial `{ savingsPlan: { $type: 'objectId' }, savingsContributionKey: { $type: 'string', $gt: '' } }` | DB-level savings plan contribution idempotency (untouched) |
| `savingsgoals` | `user_1_createdAt_-1` | `{ user: 1, createdAt: -1 }` | — | `getSavingsGoals` sort-free listing |
| `budgets` | `user_1_period_1_categoryKey_1` | `{ user: 1, period: 1, categoryKey: 1 }` | `unique: true` | Duplicate budget prevention + `{ user }` / `{ user, period }` lookups |
| `notifications` | `user_1_budget_1_periodKey_1_thresholdKey_1` | `{ user: 1, budget: 1, periodKey: 1, thresholdKey: 1 }` | `unique: true`, partial `{ budget: { $type: 'objectId' } }` | Budget alert deduplication (untouched) |
| `notifications` | `user_1_goal_1_thresholdKey_1` | `{ user: 1, goal: 1, thresholdKey: 1 }` | `unique: true`, partial `{ type: 'goal_milestone', goal: { $type: 'objectId' } }` | Goal milestone deduplication (untouched) |
| `notifications` | `user_1_reminderKey_1` | `{ user: 1, reminderKey: 1 }` | `unique: true`, partial `{ reminderKey: { $type: 'string', $gt: '' } }` | Bill/goal reminder deduplication (untouched) |
| `notifications` | `user_1_isDismissed_1_createdAt_-1` | `{ user: 1, isDismissed: 1, createdAt: -1 }` | — | Active notifications fetch & `markAllNotificationsRead` |
| `notifications` | `user_1_createdAt_-1` | `{ user: 1, createdAt: -1 }` | — | `notificationSyncService` sort-free full user fetch |
| `notifications` | `user_1_type_1` | `{ user: 1, type: 1 }` | — | Standalone `budgetAlertService`, `goalMilestoneService`, `financialReminderService` |
| `recurringtransactions` | `user_1_status_1_nextRunDate_1` | `{ user: 1, status: 1, nextRunDate: 1 }` | — | `processDueRecurringTransactions` due-rule `$or` query |
| `recurringtransactions` | `user_1_createdAt_-1` | `{ user: 1, createdAt: -1 }` | — | `getRecurringTransactions` sort-free listing |
| `billsubscriptions` | `user_1_dueDate_1_createdAt_-1` | `{ user: 1, dueDate: 1, createdAt: -1 }` | — | Default `getBills` sort-free listing & `{ user }` reminder/AI lookups |
| `billsubscriptions` | `user_1_kind_1_dueDate_1_createdAt_-1` | `{ user: 1, kind: 1, dueDate: 1, createdAt: -1 }` | — | `getBills?kind=bill\|subscription` sort-free listing |
| `billsubscriptions` | `user_1_recurringRule_1` | `{ user: 1, recurringRule: 1 }` | — | `deleteRecurringTransaction` bill unlink `updateMany` |
| `savingsplans` | `user_1_createdAt_-1` | `{ user: 1, createdAt: -1 }` | — | `getSavingsPlans` sort-free listing |
| `savingsplans` | `user_1_goal_1` | `{ user: 1, goal: 1 }` | — | `deleteSavingsGoal` plan cancellation cascade |
| `networthitems` | `user_1_createdAt_-1` | `{ user: 1, createdAt: -1 }` | — | `getNetWorthOverview` sort-free listing |
| `networthsnapshots` | `user_1_snapshotDate_1` | `{ user: 1, snapshotDate: 1 }` | `unique: true` | Daily snapshot uniqueness + backward B-tree scan for `sort({ snapshotDate: -1 }).limit(365)` |
| `debtaccounts` | `user_1_status_1_interestRate_-1` | `{ user: 1, status: 1, interestRate: -1 }` | — | `getDebtAccounts` sort-free listing + `netWorthController` active debt prefix |
| `userpreferences` | `user_1` | `{ user: 1 }` | `unique: true` | One preferences document per user |
| `accounts` | `user_1_createdAt_-1` | `{ user: 1, createdAt: -1 }` | — | `getAccounts` sort-free listing |
| `accounttransfers` | `user_1_transferDate_-1_createdAt_-1` | `{ user: 1, transferDate: -1, createdAt: -1 }` | — | `getAccounts` top-20 transfers (`O(limit)`, zero `SORT`) + `countDocuments({ user })` |
| `accounttransfers` | `user_1_fromAccount_1` | `{ user: 1, fromAccount: 1 }` | — | `deleteAccount` `$or` transfer safeguard (index union) |
| `accounttransfers` | `user_1_toAccount_1` | `{ user: 1, toAccount: 1 }` | — | `deleteAccount` `$or` transfer safeguard (index union) |
| `accounttransfers` | `user_1_idempotencyKey_1` | `{ user: 1, idempotencyKey: 1 }` | `unique: true`, partial `{ idempotencyKey: { $type: 'string', $gt: '' } }` | DB-level transfer idempotency (untouched) |
| `investmentholdings` | `user_1_createdAt_-1` | `{ user: 1, createdAt: -1 }` | — | `getInvestments` sort-free listing |

---

## 3. Zero-Downtime Atlas Rollout Procedure

Execute these steps **strictly in order** during a low-traffic window. Never drop an old index before its replacement is built and verified.

### Phase 0 — Pre-Flight Snapshot & Baseline Audit

1. Confirm a recent MongoDB Atlas Cloud Backup snapshot (or fresh encrypted `mongodump` archive per `BACKUP_AND_RECOVERY.md`) exists.
2. Connect with `mongosh` to the target `paisapath` database and record existing indexes:
   ```javascript
   [
     'users', 'transactions', 'savingsgoals', 'budgets', 'notifications',
     'recurringtransactions', 'billsubscriptions', 'savingsplans',
     'networthitems', 'networthsnapshots', 'debtaccounts', 'userpreferences',
     'accounts', 'accounttransfers', 'investmentholdings'
   ].forEach((c) => {
     print(`=== ${c} ===`);
     printjson(db.getCollection(c).getIndexes().map((i) => ({ name: i.name, key: i.key, unique: !!i.unique })));
   });
   ```

### Phase 1 — Create All 13 New Compound Indexes First (Non-Blocking on MongoDB 4.2+/8.x)

MongoDB 4.2+ builds indexes using hybrid/non-blocking builds that hold only brief intent locks at start and finish (on Atlas M10+, Atlas Rolling Index Builds can also be used for very large collections):

```javascript
// 1. transactions
db.transactions.createIndex({ user: 1, date: -1, createdAt: -1 });

// 2. accounttransfers
db.accounttransfers.createIndex({ user: 1, transferDate: -1, createdAt: -1 });

// 3. notifications
db.notifications.createIndex({ user: 1, createdAt: -1 });
db.notifications.createIndex({ user: 1, type: 1 });

// 4. billsubscriptions
db.billsubscriptions.createIndex({ user: 1, dueDate: 1, createdAt: -1 });
db.billsubscriptions.createIndex({ user: 1, kind: 1, dueDate: 1, createdAt: -1 });
db.billsubscriptions.createIndex({ user: 1, recurringRule: 1 });

// 5. debtaccounts
db.debtaccounts.createIndex({ user: 1, status: 1, interestRate: -1 });

// 6. accounts, investmentholdings, networthitems, recurringtransactions, savingsplans
db.accounts.createIndex({ user: 1, createdAt: -1 });
db.investmentholdings.createIndex({ user: 1, createdAt: -1 });
db.networthitems.createIndex({ user: 1, createdAt: -1 });
db.recurringtransactions.createIndex({ user: 1, createdAt: -1 });
db.savingsplans.createIndex({ user: 1, createdAt: -1 });
```

Verify no index builds are still in progress before continuing:
```javascript
db.adminCommand({ currentOp: true, $or: [{ 'command.createIndexes': { $exists: true } }] });
```

### Phase 2 — Verify Query Plans Before Dropping Anything

Run `explain("executionStats")` with an existing `userId` (read-only) and confirm the new indexes are chosen with `IXSCAN` and **zero `SORT` stage**:

```javascript
const sampleUserId = db.users.findOne({}, { _id: 1 })._id;

// Must show LIMIT -> FETCH -> IXSCAN using user_1_date_-1_createdAt_-1 (no SORT)
db.transactions.find({ user: sampleUserId }).sort({ date: -1, createdAt: -1 }).limit(20).explain('executionStats').queryPlanner.winningPlan;

// Must show LIMIT -> FETCH -> IXSCAN using user_1_transferDate_-1_createdAt_-1 (no SORT)
db.accounttransfers.find({ user: sampleUserId }).sort({ transferDate: -1, createdAt: -1 }).limit(20).explain('executionStats').queryPlanner.winningPlan;

// Must show FETCH -> IXSCAN using user_1_createdAt_-1 (no SORT)
db.notifications.find({ user: sampleUserId }).sort({ createdAt: -1 }).explain('executionStats').queryPlanner.winningPlan;

// Must show FETCH -> IXSCAN using user_1_dueDate_1_createdAt_-1 (no SORT)
db.billsubscriptions.find({ user: sampleUserId }).sort({ dueDate: 1, createdAt: -1 }).explain('executionStats').queryPlanner.winningPlan;

// Must show FETCH -> IXSCAN using user_1_status_1_interestRate_-1 (no SORT)
db.debtaccounts.find({ user: sampleUserId }).sort({ status: 1, interestRate: -1 }).explain('executionStats').queryPlanner.winningPlan;
```

### Phase 3 — Deploy Application Release

Deploy the PaisaPath backend commit containing the updated Mongoose schemas (`NODE_ENV=production` keeps `autoIndex: false`). Verify `GET /api/health/ready` returns HTTP `200` and smoke-test dashboard, transactions, budgets, notifications, accounts, bills, and wealth endpoints.

### Phase 4 — Drop Superseded & Redundant Indexes (Only After Phase 2 & 3 Succeed)

Optionally observe `db.<collection>.aggregate([{ $indexStats: {} }])` for 24 hours after deployment to confirm the superseded indexes have `accesses.ops === 0`, then drop them cleanly:

```javascript
// Safe helper: ignores IndexNotFound so script is idempotent
const safeDrop = (col, name) => {
  const exists = db.getCollection(col).getIndexes().some((i) => i.name === name);
  if (!exists) {
    print(`SKIP (already absent): ${col}.${name}`);
    return;
  }
  db.getCollection(col).dropIndex(name);
  print(`DROPPED: ${col}.${name}`);
};

// Superseded & unused compound indexes (9)
safeDrop('transactions', 'user_1_date_-1');
safeDrop('accounttransfers', 'user_1_transferDate_-1');
safeDrop('billsubscriptions', 'user_1_kind_1_dueDate_1');
safeDrop('billsubscriptions', 'user_1_status_1_dueDate_1');
safeDrop('debtaccounts', 'user_1_status_1');
safeDrop('accounts', 'user_1_accountType_1');
safeDrop('investmentholdings', 'user_1_assetClass_1');
safeDrop('networthitems', 'user_1_itemType_1');
safeDrop('savingsplans', 'user_1_status_1_nextContributionDate_1');

// Redundant user_1 leftmost-prefix indexes (11)
safeDrop('accounttransfers', 'user_1');
safeDrop('notifications', 'user_1');
safeDrop('billsubscriptions', 'user_1');
safeDrop('debtaccounts', 'user_1');
safeDrop('accounts', 'user_1');
safeDrop('investmentholdings', 'user_1');
safeDrop('networthitems', 'user_1');
safeDrop('recurringtransactions', 'user_1');
safeDrop('savingsplans', 'user_1');
safeDrop('budgets', 'user_1');
safeDrop('networthsnapshots', 'user_1');

// Unused standalone foreign-key indexes (4)
safeDrop('notifications', 'budget_1');
safeDrop('notifications', 'goal_1');
safeDrop('notifications', 'bill_1');
safeDrop('savingsplans', 'goal_1');
```

> **Double-check:** `userpreferences.user_1` is **UNIQUE** and must **NEVER** be dropped. None of the 5 partial unique idempotency indexes are dropped.

---

## 4. Rollback Procedure

If an unexpected query regression occurs after migration, execute rollback in reverse safety order: **recreate the previous indexes FIRST, verify plans, and only then drop the new indexes.**

### Step 1 — Restore Previous Indexes

```javascript
// Restore previous compound indexes
db.transactions.createIndex({ user: 1, date: -1 });
db.accounttransfers.createIndex({ user: 1, transferDate: -1 });
db.billsubscriptions.createIndex({ user: 1, kind: 1, dueDate: 1 });
db.billsubscriptions.createIndex({ user: 1, status: 1, dueDate: 1 });
db.debtaccounts.createIndex({ user: 1, status: 1 });
db.accounts.createIndex({ user: 1, accountType: 1 });
db.investmentholdings.createIndex({ user: 1, assetClass: 1 });
db.networthitems.createIndex({ user: 1, itemType: 1 });
db.savingsplans.createIndex({ user: 1, status: 1, nextContributionDate: 1 });

// Restore previous single-field indexes (only if rolling back completely to pre-3B-3)
[
  'accounttransfers', 'notifications', 'billsubscriptions', 'debtaccounts',
  'accounts', 'investmentholdings', 'networthitems', 'recurringtransactions',
  'savingsplans', 'budgets', 'networthsnapshots'
].forEach((c) => db.getCollection(c).createIndex({ user: 1 }));

db.notifications.createIndex({ budget: 1 });
db.notifications.createIndex({ goal: 1 });
db.notifications.createIndex({ bill: 1 });
db.savingsplans.createIndex({ goal: 1 });
```

### Step 2 — Drop Stage 3B-3 New Indexes (Only After Step 1 Completes)

```javascript
const safeDrop = (col, name) => {
  if (db.getCollection(col).getIndexes().some((i) => i.name === name)) {
    db.getCollection(col).dropIndex(name);
    print(`ROLLED BACK: ${col}.${name}`);
  }
};

safeDrop('transactions', 'user_1_date_-1_createdAt_-1');
safeDrop('accounttransfers', 'user_1_transferDate_-1_createdAt_-1');
safeDrop('notifications', 'user_1_createdAt_-1');
safeDrop('notifications', 'user_1_type_1');
safeDrop('billsubscriptions', 'user_1_dueDate_1_createdAt_-1');
safeDrop('billsubscriptions', 'user_1_kind_1_dueDate_1_createdAt_-1');
safeDrop('billsubscriptions', 'user_1_recurringRule_1');
safeDrop('debtaccounts', 'user_1_status_1_interestRate_-1');
safeDrop('accounts', 'user_1_createdAt_-1');
safeDrop('investmentholdings', 'user_1_createdAt_-1');
safeDrop('networthitems', 'user_1_createdAt_-1');
safeDrop('recurringtransactions', 'user_1_createdAt_-1');
safeDrop('savingsplans', 'user_1_createdAt_-1');
```

---

## 5. Non-Production / Local Environment Synchronization

- In development and test environments (`NODE_ENV !== 'production'`), Mongoose `autoIndex` creates new indexes automatically on startup, **but does not drop old indexes** from an existing local database.
- To synchronize an existing local development database cleanly (never run against production without following Section 3), Mongoose's `Model.syncIndexes()` is already verified in `npm --prefix server run test:integration` across all 15 models on isolated local MongoDB `8.2.7`.

---

## 6. Partial Unique Idempotency Indexes — Planner Note

During the Stage 3B-3 `explain("executionStats")` audit on MongoDB `8.2.7`, we verified an important MongoDB query-planner behavior regarding the 5 existing partial unique idempotency indexes:

- `transactions.user_1_recurringRule_1_occurrenceKey_1`
- `transactions.user_1_billSubscription_1_billPaymentKey_1`
- `transactions.user_1_debtAccount_1_debtPaymentKey_1`
- `transactions.user_1_savingsPlan_1_savingsContributionKey_1`
- `accounttransfers.user_1_idempotencyKey_1`

Because their `partialFilterExpression` includes `$type` predicates (`{ $type: 'string', $gt: '' }` / `{ $type: 'objectId' }`), MongoDB's planner enforces **write uniqueness** via these indexes, but does **not** select them for plain read equality (`{ idempotencyKey: 'key' }`) or `$in` queries (which fall back to another `user`-prefixed index).

**Stage 3B-3 Decision (Option A — Conservative):** All 5 existing unique partial indexes were intentionally left **100% untouched** to guarantee zero gap in production uniqueness enforcement.

**Future Zero-Gap Optimization Recipe (if per-user transaction volume grows to thousands of rows per user):**
1. Build a **new** unique partial index with a distinct explicit `name` (e.g., `uniq_user_idempotency_key_v2`) using `{ idempotencyKey: { $gt: '' } }` (without `$type`; MongoDB BSON type-bracketing guarantees `$gt: ''` matches only non-empty strings while still allowing unlimited `null` and `''` documents).
2. Verify via `explain("executionStats")` that plain equality lookups select the `v2` index (`keys=1 docs=1`).
3. Only after the `v2` unique index is `READY` and verified, drop the legacy index name — ensuring unique enforcement is continuously active with zero gap.
