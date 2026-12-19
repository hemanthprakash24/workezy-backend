import mongoose from 'mongoose';
import { AsyncLocalStorage } from 'node:async_hooks';
import { isUnsupportedTransactionError } from '../utils/mongoTransaction.js';

// A purchase, its debit, the associated journal and the grant share one transaction.
// Never silently fall back to non-transactional writes on a standalone Mongo server in production.
mongoose.set('transactionAsyncLocalStorage', true);
const active = new AsyncLocalStorage<mongoose.ClientSession | undefined>();
let standaloneTestFallbackActive = false;

export async function financialTransaction<T>(work: () => Promise<T>): Promise<T> {
  const noClientInTest = (mongoose.connection.readyState === 0 || !(mongoose.connection as any).client) && (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true');
  if (active.getStore()?.inTransaction()) return work();
  if (noClientInTest) return work();
  try {
    return await mongoose.connection.transaction((session) => active.run(session, work));
  } catch (err: any) {
    if ((process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') && isUnsupportedTransactionError(err)) {
      standaloneTestFallbackActive = true;
      try {
        return await active.run(undefined, work);
      } finally {
        standaloneTestFallbackActive = false;
      }
    }
    throw err;
  }
}

export function financialSession(): mongoose.ClientSession {
  const session = active.getStore();
  if (session?.inTransaction()) return session;
  if ((process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') && (mongoose.connection.readyState === 0 || standaloneTestFallbackActive)) {
    return undefined as unknown as mongoose.ClientSession;
  }
  throw new Error('Financial transaction required.');
}
