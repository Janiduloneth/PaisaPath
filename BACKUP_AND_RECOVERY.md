# PaisaPath Database Reliability, Backup & Recovery Runbook

This runbook documents MongoDB Atlas data integrity controls, backup policies, restore drill procedures, and zero-downtime migration practices for PaisaPath.

> **Safety Rule:** Never run destructive database commands (`dropDatabase`, `drop`, unverified `deleteMany`) against production, and never store database credentials in Git or scripts.

---

## 1. Schema Integrity & Indexing Architecture

All PaisaPath collections enforce per-user ownership (`user: ObjectId`, required and covered as the leading key on every query index) and MongoDB-compatible unique/compound indexes (**48 total indexes across 15 collections**: `15` `_id_` + `33` secondary indexes). See [INDEX_MIGRATION_GUIDE.md](INDEX_MIGRATION_GUIDE.md) for the complete index catalog, zero-downtime Atlas rollout order, and rollback commands.

| Collection | Secondary Indexes | Integrity & Query Purpose |
| --- | --- | --- |
| `users` | `{ email: 1 }` (unique) | Prevents duplicate user accounts; supports `tokenVersion` revocation |
| `transactions` | `{ user: 1, date: -1, createdAt: -1 }`, `{ user: 1, type: 1, date: -1 }`, `{ user: 1, account: 1 }`, plus 4 unique partial idempotency indexes (`recurringRule+occurrenceKey`, `billSubscription+billPaymentKey`, `debtAccount+debtPaymentKey`, `savingsPlan+savingsContributionKey`) | Sort-free paginated dashboards/budgets/reports (`O(limit)`) + DB-level idempotency for recurring transactions, bill payments, debt payments, and savings plan contributions |
| `budgets` | Unique `{ user: 1, period: 1, categoryKey: 1 }` | Prevents duplicate budgets for the same user, period, and category (case-insensitive) |
| `notifications` | `{ user: 1, isDismissed: 1, createdAt: -1 }`, `{ user: 1, createdAt: -1 }`, `{ user: 1, type: 1 }`, plus 3 unique partial deduplication indexes (`budget+periodKey+thresholdKey`, `goal+thresholdKey`, `reminderKey`) | Sort-free notification sync & active reads, type-selective refreshes, and DB-level alert/milestone/reminder deduplication |
| `savingsgoals` | `{ user: 1, createdAt: -1 }` | Sort-free user goal loading; linked plans cancelled on goal deletion |
| `savingsplans` | `{ user: 1, createdAt: -1 }`, `{ user: 1, goal: 1 }` | Sort-free plan listing & goal-delete cascade |
| `recurringtransactions` | `{ user: 1, status: 1, nextRunDate: 1 }`, `{ user: 1, createdAt: -1 }` | Due-rule `$or` execution & sort-free rule listing |
| `billsubscriptions` | `{ user: 1, dueDate: 1, createdAt: -1 }`, `{ user: 1, kind: 1, dueDate: 1, createdAt: -1 }`, `{ user: 1, recurringRule: 1 }` | Sort-free bills/subscriptions listing & recurring-rule unlink updates |
| `accounts` | `{ user: 1, createdAt: -1 }` | Sort-free multi-account listing |
| `accounttransfers` | `{ user: 1, transferDate: -1, createdAt: -1 }`, `{ user: 1, fromAccount: 1 }`, `{ user: 1, toAccount: 1 }`, unique partial `{ user: 1, idempotencyKey: 1 }` (`idempotencyKey: { $type: 'string', $gt: '' }`) | Sort-free bounded top-20 transfer history, `deleteAccount` safeguard, and DB-level duplicate transfer prevention |
| `debtaccounts` | `{ user: 1, status: 1, interestRate: -1 }` | Sort-free debt payoff listing & active debt prefix for net worth |
| `investmentholdings` | `{ user: 1, createdAt: -1 }` | Sort-free portfolio listing |
| `networthitems` | `{ user: 1, createdAt: -1 }` | Sort-free net worth asset/liability listing |
| `networthsnapshots` | Unique `{ user: 1, snapshotDate: 1 }` | One daily snapshot per user (`Asia/Colombo` date key) + backward B-tree scan for bounded history |
| `userpreferences` | Unique `{ user: 1 }` | Per-user notification, dashboard, and currency preferences |

---

## 2. Connection Reliability & Graceful Shutdown

- **Startup retries & pool hardening (`server/config/db.js`):** Retries transient MongoDB Atlas connection failures up to `MONGO_CONNECT_RETRIES` times (default `3`, exponential backoff `2s → 4s`) with bounded environment-configurable pool/timeout settings (`maxPoolSize: 25` [5–100], `minPoolSize: 2` in production, `maxIdleTimeMS: 60000`, `connectTimeoutMS: 10000`, `serverSelectionTimeoutMS: 10000`, `socketTimeoutMS: 45000`, `retryWrites: true`, `retryReads: true`, and `autoIndex: false` in production).
- **Runtime monitoring:** Logs sanitized `error`, `disconnected`, and `reconnected` connection events; `GET /api/health/ready` automatically switches to HTTP `503` whenever `mongoose.connection.readyState !== 1`.
- **Graceful shutdown (`server/server.js`):** Handles `SIGINT`/`SIGTERM` by stopping new HTTP connections (`httpServer.close`), closing the Mongoose pool cleanly, and enforcing a 10-second failsafe exit timeout.
- **Health readiness (`GET /api/health`, `GET /api/health/ready`):** Reports non-sensitive `database` connection state and `transactionsSupported` boolean derived from live MongoDB topology inspection (never exposing URIs, hostnames, or credentials).

### Multi-Document ACID Transactions & Standalone Compatibility (`server/utils/mongoTransaction.js`)
- **Verified Atlas Topology:** Read-only inspection confirmed the configured MongoDB Atlas cluster is a 3-node `ReplicaSetWithPrimary` (`supportsTransactions: true`).
- **ACID Execution (`session.withTransaction()`):** Multi-document financial mutations — **Account Transfers** (`POST /api/accounts/transfer`), **Bill Payments** (`PATCH /api/bills/:id/pay`), and **Linked Recurring Bill Creation** (`POST /api/bills` with `linkRecurring: true`) — execute inside Mongoose transactions with `readConcern: 'majority'`, `writeConcern: 'majority'`, `readPreference: 'primary'`, and `maxCommitTimeMS: 10000`.
  - All operations sharing a `ClientSession` execute **sequentially** (never in `Promise.all`) to respect MongoDB's per-session `txnNumber` contract.
  - Automatic transient/write-conflict retries are handled by MongoDB's `withTransaction()` driver loop; any error or duplicate `E11000` aborts and rolls back all balance/status changes atomically.
- **Duplicate & Concurrency Protection:**
  - Account Transfers accept an optional `Idempotency-Key` header (allowed via CORS) or `idempotencyKey` body field backed by a partial unique index `{ user, idempotencyKey }`, plus optimistic balance preconditions to prevent lost updates.
  - Bill Payments snapshot the target cycle before entering `withTransaction()`, enforce optimistic `{ status, dueDate, paidCount }` filters (plus optional `expectedDueDate` and `Idempotency-Key`), and prevent concurrent double-clicks from double-advancing recurring bills or creating duplicate expenses.
- **Explicit Standalone MongoDB Policy:**
  - In **production** (`NODE_ENV=production`), connecting to a standalone MongoDB instance that lacks replica-set transactions causes `runInMongoTransaction` to **refuse** non-atomic multi-document writes with HTTP `503` (`TransactionNotSupportedError`) unless `ALLOW_STANDALONE_TRANSACTIONS_FALLBACK=true` is explicitly configured. PaisaPath never silently pretends standalone writes are ACID-atomic.
  - In **non-production** local development/testing on standalone MongoDB, `runInMongoTransaction` executes explicit compensating rollback logic and honestly reports `meta: { atomic: false, executionMode: 'standalone_fallback' }`.
- **Isolated Verification Suite:** Run `npm --prefix server run test:integration` to test real multi-document transactions, rollbacks, 5-way concurrent races, 9-domain financial consistency, and standalone policy against ephemeral local `mongod` instances (uses `--logpath` to prevent pipe deadlocks, bounded timeouts, and idempotent temp-directory cleanup; zero touch to Atlas).

---

## 3. Backup Strategy

### Option A — Production Recommended: MongoDB Atlas Dedicated (`M10+`) Cloud Backups
- **Daily Snapshots:** Automated daily snapshots retained for at least **14–30 days**.
- **Weekly & Monthly Retention:** Retain weekly snapshots for 4 weeks and monthly snapshots for 12 months.
- **Continuous Cloud Backup (Point-in-Time Recovery / PITR):** Enable with a minimum **7-day restore window** so accidental writes or bad deployments can be rolled back to the exact second.
- **Target RPO / RTO:** RPO ≤ 5 minutes (with PITR) / RTO ≤ 30 minutes.

### Option B — Interim Shared Tier (`M0` / `Flex`) Encrypted Logical Backups
Atlas Free (`M0`) does not include automated Cloud Backups or PITR. Before upgrading to `M10+`, run scheduled encrypted `mongodump` backups from a trusted host **outside the Git repository** (using a dedicated read-only backup DB user, `umask 077` / `0600` file permissions, SHA-256 verification, and environment variables `$BACKUP_MONGO_URI` + `$BACKUP_PASSPHRASE`):

```bash
# Always write backups outside the repository with owner-only permissions
umask 077
mkdir -p "$HOME/paisapath-backups" && chmod 700 "$HOME/paisapath-backups"
TIMESTAMP=$(date -u +"%Y%m%dT%H%M%SZ")
ARCHIVE="$HOME/paisapath-backups/paisapath-${TIMESTAMP}.archive.gz"

# 1. Non-destructive read-only archive backup (never hardcode credentials)
mongodump --uri="$BACKUP_MONGO_URI" --archive="$ARCHIVE" --gzip
shasum -a 256 "$ARCHIVE" > "${ARCHIVE}.sha256"

# 2. Encrypt archive before uploading to private object storage (plain MongoDB dumps contain user emails, transaction records, and password hashes)
openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt \
  -in "$ARCHIVE" -out "${ARCHIVE}.enc" -pass env:BACKUP_PASSPHRASE
chmod 600 "${ARCHIVE}.enc" "${ARCHIVE}.sha256"
rm -f "$ARCHIVE"
```

> **Git Safety:** Never store `.archive`, `.archive.gz`, `.enc`, `.gpg`, `.bson`, `dump/`, or `backups/` inside the repository tree. Add those patterns to `.gitignore` before running any local dump commands.

---

## 4. Restore Procedure & Quarterly Drill

**Never restore directly over production without first validating into an isolated staging database.**

1. **Identify Target Recovery Point:** Confirm timestamp or snapshot ID before the incident.
2. **Restore into Isolated Staging Database First:**
   - *Atlas M10+:* Use **Atlas Console → Backup → Restore → Choose Staging Cluster**.
   - *Encrypted `mongodump` Archive:*
     ```bash
     umask 077
     openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 \
       -in "paisapath-<TIMESTAMP>.archive.gz.enc" -out restore.archive.gz -pass env:BACKUP_PASSPHRASE
     shasum -a 256 restore.archive.gz # Compare with recorded .sha256 checksum
     mongorestore --uri="$STAGING_MONGO_URI" --archive="restore.archive.gz" --gzip \
       --nsFrom="paisapath.*" --nsTo="paisapath_restore_verify.*"
     rm -f restore.archive.gz
     ```
3. **Verify Restored Integrity:**
   - Compare document and index counts across all 15 collections: `users`, `transactions`, `accounts`, `accounttransfers`, `budgets`, `savingsgoals`, `billsubscriptions`, `recurringtransactions`, `investmentholdings`, `debtaccounts`, `networthitems`, `networthsnapshots`, `notifications`, `savingsplans`, and `userpreferences`.
   - Start a staging API instance against the restored database and verify `GET /api/health/ready` (`200`) and read-only financial totals.
   - *Decimal Precision Note:* All 15 PaisaPath Mongoose schemas currently store monetary values as IEEE-754 `Number` guarded by cent-safe rounding (`roundForCurrency` / `roundMoney`), which is exact for currency values well within `±9 × 10^13` major units. BSON `Decimal128` round-trip fidelity through `mongodump`/`mongorestore` has also been independently verified should future high-precision ledger migrations adopt `Decimal128`.
4. **Promote / Cut Over Safely:** Only after staging verification passes, execute production cutover (Atlas point-in-time restore or controlled maintenance-window switch) and immediately verify `GET /api/health/ready` and core read/write smoke checks.

---

## 5. Safe Data Migration Rules

1. **Expand-then-contract only:** Always add new optional fields with backward-compatible defaults (`default: null` / `default: 0`) so older documents remain valid without downtime.
2. **Backup before any schema backfill:** Take a fresh snapshot before running any one-off migration script.
3. **Idempotent migrations:** Scripts must be safe to re-run without duplicating or overwriting user-edited values.
4. **Index builds & migrations:** Because `autoIndex` is disabled in production (`NODE_ENV=production`), follow [INDEX_MIGRATION_GUIDE.md](INDEX_MIGRATION_GUIDE.md) strictly: create new indexes first via `mongosh` or Atlas Rolling Index Builds during low-traffic windows, verify `explain("executionStats")`, deploy application code, and drop superseded indexes only after verification. Always inspect `partialFilterExpression` syntax (`$type` or BSON range operators like `$gt: ''`, never `$ne: null`).
