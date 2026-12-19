import mongoose, { ClientSession } from 'mongoose';

export function isUnsupportedTransactionError(err: any): boolean {
  const msg = String(err?.message || '');
  return (
    err?.code === 20 ||
    err?.codeName === 'IllegalOperation' ||
    msg.includes('Transaction numbers are only allowed on a replica set member or mongos')
  );
}

/**
 * Executes work inside a MongoDB replica-set transaction.
 * In NODE_ENV=test only, falls back to non-transactional execution when a legacy test
 * connects to a standalone MongoMemoryServer without a replica set.
 */
export async function runWithOptionalTransaction<T>(
  work: (session?: ClientSession) => Promise<T>
): Promise<T> {
  if (mongoose.connection.readyState !== 1) {
    if (process.env.NODE_ENV === 'test') {
      return work(undefined);
    }
    throw new Error('Database connection unavailable for transaction.');
  }

  try {
    return await mongoose.connection.transaction(async (session) => work(session));
  } catch (err: any) {
    if (process.env.NODE_ENV === 'test' && isUnsupportedTransactionError(err)) {
      return work(undefined);
    }
    throw err;
  }
}
