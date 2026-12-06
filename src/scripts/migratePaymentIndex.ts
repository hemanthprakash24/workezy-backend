import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';
import dns from 'dns';

export interface SafeConflictRecord {
  _id: string;
  orderId?: string;
  status?: string;
  createdAt?: unknown;
}

export interface PaymentIndexPreflightReport {
  databaseName: string;
  totalDocuments: number;
  missingPaymentIdCount: number;
  explicitNullPaymentIdCount: number;
  emptyStringPaymentIdCount: number;
  duplicateNonNullPaymentIds: Array<{ paymentId: string; count: number; orderIds: string[] }>;
  explicitNullConflicts: SafeConflictRecord[];
  emptyStringConflicts: SafeConflictRecord[];
  duplicateProfileReveals: Array<{ requirementId: string; candidateId: string; count: number }>;
  existingIndexes: Array<Record<string, any>>;
  profileRevealIndexes: Array<Record<string, any>>;
  alreadyMigrated: boolean;
  profileRevealIndexReady: boolean;
  readyToMigrate: boolean;
  blockers: string[];
}

export async function runPaymentIndexPreflight(db: mongoose.mongo.Db): Promise<PaymentIndexPreflightReport> {
  const col = db.collection('payments');
  const revCol = db.collection('profilereveals');
  const existingIndexes = await col.indexes().catch(() => []);
  const profileRevealIndexes = await revCol.indexes().catch(() => []);

  const totalDocuments = await col.countDocuments();
  const missingPaymentIdCount = await col.countDocuments({ paymentId: { $exists: false } });
  const explicitNullPaymentIdCount = await col.countDocuments({ paymentId: { $type: 'null' } });
  const emptyStringPaymentIdCount = await col.countDocuments({ paymentId: '' });

  const dupRows = await col
    .aggregate([
      { $match: { paymentId: { $type: 'string', $ne: '' } } },
      { $group: { _id: '$paymentId', count: { $sum: 1 }, orderIds: { $push: '$orderId' } } },
      { $match: { count: { $gt: 1 } } },
    ])
    .toArray();

  const duplicateNonNullPaymentIds = dupRows.map((d) => ({
    paymentId: String(d._id),
    count: Number(d.count),
    orderIds: Array.isArray(d.orderIds) ? d.orderIds.map(String) : [],
  }));

  const explicitNullConflicts =
    explicitNullPaymentIdCount > 1
      ? (
          await col
            .find({ paymentId: { $type: 'null' } }, { projection: { _id: 1, orderId: 1, status: 1, createdAt: 1 } })
            .limit(50)
            .toArray()
        ).map((d) => ({ _id: String(d._id), orderId: d.orderId, status: d.status, createdAt: d.createdAt }))
      : [];

  const emptyStringConflicts =
    emptyStringPaymentIdCount > 1
      ? (
          await col
            .find({ paymentId: '' }, { projection: { _id: 1, orderId: 1, status: 1, createdAt: 1 } })
            .limit(50)
            .toArray()
        ).map((d) => ({ _id: String(d._id), orderId: d.orderId, status: d.status, createdAt: d.createdAt }))
      : [];

  const revDupRows = await revCol
    .aggregate([
      { $group: { _id: { requirementId: '$requirementId', candidateId: '$candidateId' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ])
    .toArray();

  const duplicateProfileReveals = revDupRows.map((d) => ({
    requirementId: String(d._id?.requirementId),
    candidateId: String(d._id?.candidateId),
    count: Number(d.count),
  }));

  const currentIdx = existingIndexes.find((idx) => idx.name === 'paymentId_1');
  const alreadyMigrated = Boolean(
    currentIdx &&
      currentIdx.unique === true &&
      currentIdx.sparse === true &&
      currentIdx.key &&
      currentIdx.key.paymentId === 1
  );

  const profileRevealIndexReady = profileRevealIndexes.some(
    (idx) =>
      idx.unique === true &&
      idx.key &&
      idx.key.requirementId === 1 &&
      idx.key.candidateId === 1
  );

  const blockers: string[] = [];
  if (duplicateNonNullPaymentIds.length > 0) {
    blockers.push(`Found ${duplicateNonNullPaymentIds.length} duplicate non-null paymentId value(s). Resolve manually before creating unique index.`);
  }
  if (explicitNullPaymentIdCount > 1) {
    blockers.push(`Found ${explicitNullPaymentIdCount} documents with explicit paymentId: null (sparse index only skips missing fields, not explicit null).`);
  }
  if (emptyStringPaymentIdCount > 1) {
    blockers.push(`Found ${emptyStringPaymentIdCount} documents with empty string paymentId: "" (sparse index does not skip empty strings).`);
  }
  if (duplicateProfileReveals.length > 0) {
    blockers.push(`Found ${duplicateProfileReveals.length} duplicate (requirementId, candidateId) pair(s) in profilereveals.`);
  }

  return {
    databaseName: db.databaseName,
    totalDocuments,
    missingPaymentIdCount,
    explicitNullPaymentIdCount,
    emptyStringPaymentIdCount,
    duplicateNonNullPaymentIds,
    explicitNullConflicts,
    emptyStringConflicts,
    duplicateProfileReveals,
    existingIndexes,
    profileRevealIndexes,
    alreadyMigrated,
    profileRevealIndexReady,
    readyToMigrate: blockers.length === 0,
    blockers,
  };
}

export class UnresolvedMigrationConflictError extends Error {
  public readonly preflight: PaymentIndexPreflightReport;
  constructor(preflight: PaymentIndexPreflightReport) {
    super(`Payment index migration preflight failed:\n - ${preflight.blockers.join('\n - ')}`);
    this.name = 'UnresolvedMigrationConflictError';
    this.preflight = preflight;
  }
}

export async function applyPaymentIndexMigration(db: mongoose.mongo.Db): Promise<{
  action: 'already_migrated' | 'migrated';
  preflight: PaymentIndexPreflightReport;
  verifiedIndexes: Array<Record<string, any>>;
  verifiedProfileRevealIndexes: Array<Record<string, any>>;
}> {
  const preflight = await runPaymentIndexPreflight(db);
  if (!preflight.readyToMigrate) {
    throw new UnresolvedMigrationConflictError(preflight);
  }

  const col = db.collection('payments');
  const revCol = db.collection('profilereveals');
  let action: 'already_migrated' | 'migrated' = 'already_migrated';

  if (!preflight.alreadyMigrated) {
    const conflictingIdx = preflight.existingIndexes.find(
      (idx) => idx.name === 'paymentId_1' || (idx.key && idx.key.paymentId === 1)
    );
    if (conflictingIdx) {
      await col.dropIndex(conflictingIdx.name);
    }

    await col.createIndex(
      { paymentId: 1 },
      { name: 'paymentId_1', unique: true, sparse: true, background: true }
    );
    action = 'migrated';
  }

  if (!preflight.profileRevealIndexReady) {
    await revCol.createIndex(
      { requirementId: 1, candidateId: 1 },
      { name: 'requirementId_1_candidateId_1', unique: true, background: true }
    );
  }

  const verifiedIndexes = await col.indexes();
  const created = verifiedIndexes.find((idx) => idx.name === 'paymentId_1');
  if (!created || created.unique !== true || created.sparse !== true) {
    throw new Error('Verification failed: payments.paymentId_1 was not created with unique: true, sparse: true.');
  }

  const verifiedProfileRevealIndexes = await revCol.indexes();
  const revCreated = verifiedProfileRevealIndexes.find(
    (idx) => idx.unique === true && idx.key && idx.key.requirementId === 1 && idx.key.candidateId === 1
  );
  if (!revCreated) {
    throw new Error('Verification failed: profilereveals unique index (requirementId, candidateId) is missing.');
  }

  return { action, preflight, verifiedIndexes, verifiedProfileRevealIndexes };
}

async function cli() {
  dotenv.config({ path: path.resolve(process.cwd(), 'backend/.env') });
  dotenv.config();
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/workessy_test';
  const dbName = process.env.MONGODB_DB_NAME || undefined;

  try {
    await mongoose.connect(uri, { dbName, serverSelectionTimeoutMS: 8000 });
  } catch (err: any) {
    if (String(err?.message || '').includes('querySrv')) {
      dns.setServers(['8.8.8.8', '1.1.1.1']);
      await mongoose.connect(uri, { dbName, serverSelectionTimeoutMS: 8000 });
    } else {
      throw err;
    }
  }
  const db = mongoose.connection.db!;

  try {
    if (!apply) {
      const report = await runPaymentIndexPreflight(db);
      console.log('[PaymentIndexMigration] DRY-RUN PREFLIGHT REPORT:');
      console.log(JSON.stringify(report, null, 2));
      if (!report.readyToMigrate) {
        process.exitCode = 2;
      }
    } else {
      const result = await applyPaymentIndexMigration(db);
      console.log(`[PaymentIndexMigration] APPLY RESULT: ${result.action}`);
      console.log(JSON.stringify(result, null, 2));
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (process.argv[1] && process.argv[1].endsWith('migratePaymentIndex.ts')) {
  cli().catch((err) => {
    console.error('[PaymentIndexMigration] Error:', err.message || err);
    process.exit(err instanceof UnresolvedMigrationConflictError ? 2 : 1);
  });
}
