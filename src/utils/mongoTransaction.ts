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
  work: (session: ClientSession) => Promise<T>,
  options?: Record<string, any>
): Promise<T> {
  if (mongoose.connection.readyState !== 1) {
    if (process.env.NODE_ENV === 'test') {
      return work(undefined as unknown as ClientSession);
    }
    throw new Error('Database connection unavailable for transaction.');
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await mongoose.connection.transaction(async (session) => work(session), options as any);
    } catch (err: any) {
      if (process.env.NODE_ENV === 'test' && isUnsupportedTransactionError(err)) {
        return work(undefined as unknown as ClientSession);
      }
      const isTransient =
        err?.hasErrorLabel?.('TransientTransactionError') ||
        err?.code === 112 || // WriteConflict
        err?.code === 24 || // LockTimeout
        String(err?.message || '').includes('catalog changes');
      if (isTransient && attempt < 2) {
        await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
  throw new Error('Transaction failed after retries.');
}
