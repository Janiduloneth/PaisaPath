# PaisaPath Database Reliability, Backup & Recovery Runbook

This runbook documents MongoDB Atlas data integrity controls, backup policies, restore drill procedures, and zero-downtime migration practices for PaisaPath.

> **Safety Rule:** Never run destructive database commands (`dropDatabase`, `drop`, unverified `deleteMany`) against production, and never store database credentials in Git or scripts.

---

## 1. Schema Integrity & Indexing Architecture

All PaisaPath collections enforce per-user ownership (`user: ObjectId`, required & indexed) and MongoDB-compatible unique/compound indexes:

| Collection | Key Indexes | Integrity Purpose |
| --- | --- | --- |
| `users` | `{ email: 1 }` (unique) | Prevents duplicate user accounts; supports `tokenVersion` revocation |
| `transactions` | `{ user: 1, date: -1 }`, `{ user: 1, type: 1, date: -1 }`, `{ user: 1, account: 1 }`, unique partial `{ user, recurringRule, occurrenceKey }` (`recurringRule: { $type: 'objectId' }`) | Fast user dashboards/budgets/reports + DB-level idempotency for recurring transactions |
| `budgets` | Unique `{ user, period, scope, categoryNormalized }` | Prevents duplicate budgets for the same user, period, and category |
| `notifications` | Unique partial `{ user, budget, periodKey, thresholdKey }` (`budget: { $type: 'objectId' }`), unique partial `{ user, goal, thresholdKey }` (`goal: { $type: 'objectId' }`), unique partial `{ user, reminderKey }` | Prevents duplicate budget alerts, goal milestones, and bill/goal reminders |
| `savingsgoals` | `{ user: 1, createdAt: -1 }` | Fast user goal loading; linked plans cancelled on goal deletion |
| `savingsplans` | `{ user: 1, status: 1, nextContributionDate: 1 }`, `{ user: 1, goal: 1 }` | Fast due-plan queries & goal-delete cascade |
| `accounttransfers` | `{ user: 1, transferDate: -1 }`, `{ user: 1, fromAccount: 1 }`, `{ user: 1, toAccount: 1 }` | Transfer ledger isolated from income/expense totals to prevent double-counting |
| `networthsnapshots` | Unique `{ user: 1, snapshotDate: 1 }` | One daily snapshot per user (`Asia/Colombo` date key) |
| `userpreferences` | Unique `{ user: 1 }` | Per-user notification, dashboard, and currency preferences |

---

## 2. Connection Reliability & Graceful Shutdown

- **Startup retries (`server/config/db.js`):** Retries transient MongoDB Atlas connection failures up to `MONGO_CONNECT_RETRIES` times (default `3`, exponential backoff `2s → 4s`) with `serverSelectionTimeoutMS: 10000`, `socketTimeoutMS: 45000`, and `maxPoolSize: 10`.
- **Runtime monitoring:** Logs sanitized `error`, `disconnected`, and `reconnected` connection events; `GET /api/health/ready` automatically switches to HTTP `503` whenever `mongoose.connection.readyState !== 1`.
- **Graceful shutdown (`server/server.js`):** Handles `SIGINT`/`SIGTERM` by stopping new HTTP connections (`httpServer.close`), closing the Mongoose pool cleanly, and enforcing a 10-second failsafe exit timeout.

---

## 3. Backup Strategy

### Option A — Production Recommended: MongoDB Atlas Dedicated (`M10+`) Cloud Backups
- **Daily Snapshots:** Automated daily snapshots retained for at least **14–30 days**.
- **Weekly & Monthly Retention:** Retain weekly snapshots for 4 weeks and monthly snapshots for 12 months.
- **Continuous Cloud Backup (Point-in-Time Recovery / PITR):** Enable with a minimum **7-day restore window** so accidental writes or bad deployments can be rolled back to the exact second.
- **Target RPO / RTO:** RPO ≤ 5 minutes (with PITR) / RTO ≤ 30 minutes.

### Option B — Interim Shared Tier (`M0` / `Flex`) Encrypted Logical Backups
Atlas Free (`M0`) does not include automated Cloud Backups or PITR. Before upgrading to `M10+`, run scheduled encrypted `mongodump` backups from a trusted host (using a dedicated read-only backup DB user and environment variable `$BACKUP_MONGO_URI`):

```bash
# Non-destructive read-only archive backup (never hardcode credentials)
TIMESTAMP=$(date -u +"%Y%m%dT%H%M%SZ")
mongodump --uri="$BACKUP_MONGO_URI" --archive="paisapath-${TIMESTAMP}.archive.gz" --gzip

# Encrypt archive before uploading to private object storage (e.g., S3 / R2 / GCS with versioning)
gpg --symmetric --cipher-algo AES256 "paisapath-${TIMESTAMP}.archive.gz"
rm -f "paisapath-${TIMESTAMP}.archive.gz"
```

---

## 4. Restore Procedure & Quarterly Drill

**Never restore directly over production without first validating into an isolated staging database.**

1. **Identify Target Recovery Point:** Confirm timestamp or snapshot ID before the incident.
2. **Restore into Isolated Staging Database First:**
   - *Atlas M10+:* Use **Atlas Console → Backup → Restore → Choose Staging Cluster**.
   - *Encrypted `mongodump` Archive:*
     ```bash
     gpg --decrypt paisapath-<TIMESTAMP>.archive.gz.gpg > restore.archive.gz
     mongorestore --uri="$STAGING_MONGO_URI" --archive="restore.archive.gz" --gzip --nsFrom="paisapath.*" --nsTo="paisapath_restore_verify.*"
     rm -f restore.archive.gz
     ```
3. **Verify Restored Integrity:**
   - Compare document counts across `users`, `transactions`, `budgets`, `savingsgoals`, `accounts`, `accounttransfers`, `bills`, `debts`, `networthitems`, and `investmentholdings`.
   - Start a staging API instance against the restored database and verify `GET /api/health/ready` (`200`) and read-only financial totals.
4. **Promote / Cut Over Safely:** Only after staging verification passes, execute production cutover (Atlas point-in-time restore or controlled maintenance-window switch) and immediately verify `GET /api/health/ready` and core read/write smoke checks.

---

## 5. Safe Data Migration Rules

1. **Expand-then-contract only:** Always add new optional fields with backward-compatible defaults (`default: null` / `default: 0`) so older documents remain valid without downtime.
2. **Backup before any schema backfill:** Take a fresh snapshot before running any one-off migration script.
3. **Idempotent migrations:** Scripts must be safe to re-run without duplicating or overwriting user-edited values.
4. **Index builds:** Create new indexes via `syncIndexes()` or Atlas Rolling Index Builds during low-traffic windows; inspect `partialFilterExpression` syntax (`$type`, never `$ne: null`).
