import mongoose from 'mongoose';

/**
 * Stub-safe Mongoose query helpers.
 *
 * Apply `.select()`, `.lean()`, `.limit()`, and `.sort()` when invoked on live
 * Mongoose `Query` instances while remaining transparent when unit tests stub
 * model methods with plain Promises or lightweight thenables.
 */
export const applySelect = (query, projection) => {
  if (query && projection && typeof query.select === 'function') {
    return query.select(projection);
  }
  return query;
};

export const applyLean = (query) => {
  if (query && typeof query.lean === 'function') {
    return query.lean();
  }
  return query;
};

export const applyLimit = (query, maxDocs) => {
  if (
    query &&
    Number.isInteger(maxDocs) &&
    maxDocs > 0 &&
    typeof query.limit === 'function'
  ) {
    return query.limit(maxDocs);
  }
  return query;
};

export const execLean = (query, projection = null) => {
  const projected = projection ? applySelect(query, projection) : query;
  return applyLean(projected);
};

/**
 * Checks whether a Mongoose model method is backed by a live MongoDB connection
 * or explicitly stubbed on the model in an offline unit test.
 */
export const isModelMethodAvailable = (Model, methodName) => {
  if (!Model || typeof Model[methodName] !== 'function') return false;
  if (mongoose.connection.readyState === 1) return true;
  return Model[methodName] !== mongoose.Model[methodName];
};

/**
 * Executes an unordered MongoDB bulkWrite ignoring only E11000 duplicate-key writeErrors.
 * Rethrows any non-11000 write error so real database failures are never hidden.
 */
export const executeBulkWriteIgnoreDuplicates = async (Model, ops) => {
  if (!Array.isArray(ops) || ops.length === 0) {
    return { insertedCount: 0, modifiedCount: 0, deletedCount: 0 };
  }

  try {
    const res = await Model.bulkWrite(ops, { ordered: false });
    return {
      insertedCount: Number(res?.insertedCount) || 0,
      modifiedCount: Number(res?.modifiedCount) || 0,
      deletedCount: Number(res?.deletedCount) || 0,
    };
  } catch (bulkError) {
    const writeErrors = Array.isArray(bulkError?.writeErrors)
      ? bulkError.writeErrors
      : null;
    if (writeErrors) {
      const nonDup = writeErrors.find((we) => we?.code !== 11000);
      if (nonDup) throw bulkError;
      const result = bulkError?.result || bulkError;
      return {
        insertedCount: Number(result?.insertedCount ?? result?.nInserted) || 0,
        modifiedCount: Number(result?.modifiedCount ?? result?.nModified) || 0,
        deletedCount: Number(result?.deletedCount ?? result?.nRemoved) || 0,
      };
    }
    if (bulkError?.code === 11000) {
      const result = bulkError?.result || bulkError;
      return {
        insertedCount: Number(result?.insertedCount ?? result?.nInserted) || 0,
        modifiedCount: Number(result?.modifiedCount ?? result?.nModified) || 0,
        deletedCount: Number(result?.deletedCount ?? result?.nRemoved) || 0,
      };
    }
    throw bulkError;
  }
};
