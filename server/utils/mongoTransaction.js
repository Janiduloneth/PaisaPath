import mongoose from 'mongoose';

const REPLICA_OR_SHARDED_TOPOLOGIES = new Set([
  'ReplicaSetWithPrimary',
  'Sharded',
  'LoadBalanced',
]);

const TX_UNSUPPORTED_CODES = new Set([20, 263]);

export class HttpAbortError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.name = 'HttpAbortError';
    this.status = status;
    this.extra = extra;
  }
}

export class TransactionNotSupportedError extends Error {
  constructor(
    message = 'Database topology does not support multi-document ACID transactions.'
  ) {
    super(message);
    this.name = 'TransactionNotSupportedError';
    this.status = 503;
  }
}

export const isTransactionUnsupportedError = (error) => {
  if (!error) return false;
  if (TX_UNSUPPORTED_CODES.has(error.code)) return true;
  const msg = String(error.message || '');
  return (
    /Transaction numbers are only allowed on a replica set member or mongos/i.test(msg) ||
    /Cannot run .* in a multi-document transaction/i.test(msg) ||
    /sessions are not supported by the MongoDB cluster/i.test(msg)
  );
};

export const parseIdempotencyKey = (req) => {
  const headerVal =
    typeof req?.headers?.['idempotency-key'] === 'string'
      ? req.headers['idempotency-key']
      : undefined;
  const bodyVal =
    req?.body && typeof req.body === 'object' ? req.body.idempotencyKey : undefined;

  const raw = headerVal !== undefined ? headerVal : bodyVal;
  if (raw === undefined || raw === null || raw === '') {
    return { value: null };
  }

  if (typeof raw !== 'string') {
    return { error: 'Idempotency key must be a non-empty string.' };
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 128) {
    return { error: 'Idempotency key must be between 1 and 128 characters.' };
  }

  // Allow safe printable ASCII tokens (UUIDs, ULIDs, prefixed keys) without control chars
  if (!/^[A-Za-z0-9._:-]+$/.test(trimmed)) {
    return {
      error:
        'Idempotency key may only contain letters, numbers, dots, underscores, colons, and hyphens.',
    };
  }

  return { value: trimmed };
};

/**
 * Inspects the active Mongoose connection topology without making network writes or exposing URIs.
 * Handles both standard replica set URIs and single-node replica sets connected with directConnection=true.
 */
export const getMongoTopologyInfo = () => {
  const readyState = mongoose.connection?.readyState ?? 0;
  if (readyState !== 1) {
    return {
      connected: false,
      topologyType: 'Disconnected',
      supportsTransactions: false,
    };
  }

  try {
    const client =
      typeof mongoose.connection.getClient === 'function'
        ? mongoose.connection.getClient()
        : null;
    const description = client?.topology?.description;
    const topologyType = description?.type || 'Unknown';

    if (REPLICA_OR_SHARDED_TOPOLOGIES.has(topologyType)) {
      return {
        connected: true,
        topologyType,
        supportsTransactions: true,
      };
    }

    // Single-node replica set with directConnection=true reports topologyType='Single'
    // while its server description has type='RSPrimary' and a non-empty setName.
    if (description?.servers && typeof description.servers.values === 'function') {
      for (const server of description.servers.values()) {
        if (
          server?.type === 'RSPrimary' ||
          server?.type === 'Mongos' ||
          server?.type === 'LoadBalancer' ||
          Boolean(server?.setName)
        ) {
          return {
            connected: true,
            topologyType: server.type || topologyType,
            supportsTransactions: true,
          };
        }
      }
    }

    return {
      connected: true,
      topologyType,
      supportsTransactions: false,
    };
  } catch {
    return {
      connected: true,
      topologyType: 'Unknown',
      supportsTransactions: false,
    };
  }
};

export const isStandaloneFallbackAllowed = ({ allowStandaloneFallback } = {}) => {
  if (typeof allowStandaloneFallback === 'boolean') {
    return allowStandaloneFallback;
  }
  if (process.env.ALLOW_STANDALONE_TRANSACTIONS_FALLBACK === 'true') {
    return true;
  }
  if (process.env.ALLOW_STANDALONE_TRANSACTIONS_FALLBACK === 'false') {
    return false;
  }
  // Never silently pretend standalone MongoDB is atomic in production
  return process.env.NODE_ENV !== 'production';
};

/**
 * Executes a multi-document financial operation inside a MongoDB ACID transaction
 * via Mongoose session.withTransaction() when connected to a replica set / sharded cluster.
 *
 * Explicit standalone / offline test policy:
 * - Replica set / sharded: runs session.withTransaction() with majority read/write concern
 *   and automatic retry on TransientTransactionError / UnknownTransactionCommitResult.
 * - Standalone MongoDB in production: refuses non-atomic execution unless
 *   ALLOW_STANDALONE_TRANSACTIONS_FALLBACK=true is explicitly set.
 * - Standalone MongoDB in dev/test (or disconnected unit-test stub mode): runs operation(null)
 *   explicitly flagging { atomic: false, executionMode: 'standalone_fallback' } so callers
 *   run compensating rollback logic without pretending writes are ACID-atomic.
 */
export const runInMongoTransaction = async (
  operation,
  { allowStandaloneFallback, transactionOptions } = {}
) => {
  const topology = getMongoTopologyInfo();

  if (topology.connected && topology.supportsTransactions) {
    const session = await mongoose.startSession();
    try {
      let result;
      await session.withTransaction(
        async () => {
          result = await operation(session, { atomic: true });
        },
        {
          readConcern: { level: 'majority' },
          writeConcern: { w: 'majority' },
          readPreference: 'primary',
          maxCommitTimeMS: 10_000,
          ...transactionOptions,
        }
      );

      return {
        result,
        atomic: true,
        executionMode: 'transaction',
        topologyType: topology.topologyType,
      };
    } catch (error) {
      if (isTransactionUnsupportedError(error)) {
        if (!isStandaloneFallbackAllowed({ allowStandaloneFallback })) {
          throw new TransactionNotSupportedError(
            'MongoDB replica-set transactions are required in production but unavailable on the connected topology.'
          );
        }
        console.warn(
          'MongoDB transaction unsupported on current topology; executing explicit non-atomic standalone fallback.'
        );
        const result = await operation(null, { atomic: false });
        return {
          result,
          atomic: false,
          executionMode: 'standalone_fallback',
          topologyType: topology.topologyType,
        };
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }

  // Connected to standalone MongoDB (or unknown topology): enforce explicit production policy
  if (topology.connected && !isStandaloneFallbackAllowed({ allowStandaloneFallback })) {
    throw new TransactionNotSupportedError(
      `Multi-document transactions require a MongoDB replica set or sharded cluster (current topology: ${topology.topologyType}).`
    );
  }

  const result = await operation(null, { atomic: false });
  return {
    result,
    atomic: false,
    executionMode: topology.connected ? 'standalone_fallback' : 'offline_stub',
    topologyType: topology.topologyType,
  };
};
