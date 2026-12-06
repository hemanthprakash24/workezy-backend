import dns from 'dns';
import dotenv from 'dotenv';
import path from 'path';
import mongoose from 'mongoose';

dns.setServers(['8.8.8.8', '1.1.1.1']);
dotenv.config({ path: path.resolve(process.cwd(), 'backend/.env') });

const TARGET_INDEX_SPEC = { requirementId: 1, overallScore: -1 } as const;
const TARGET_INDEX_NAME = 'requirementId_1_overallScore_-1';

export interface CandidateMatchPreflightReport {
  dbName: string;
  collection: string;
  alreadyMigrated: boolean;
  existingIndexes: Array<{ name?: string; key: Record<string, unknown>; unique?: boolean }>;
  blockers: string[];
}

export async function runCandidateMatchIndexPreflight(
  db: mongoose.mongo.Db,
  dbName: string
): Promise<CandidateMatchPreflightReport> {
  const cols = await db.listCollections({ name: 'candidatematches' }).toArray();
  const blockers: string[] = [];

  if (cols.length === 0) {
    return {
      dbName,
      collection: 'candidatematches',
      alreadyMigrated: false,
      existingIndexes: [],
      blockers: ['Collection candidatematches does not exist in target database.'],
    };
  }

  const col = db.collection('candidatematches');
  const indexes = await col.indexes();

  const exactMatch = indexes.find(
    (idx) =>
      idx.key &&
      idx.key.requirementId === 1 &&
      idx.key.overallScore === -1
  );

  const nameConflict = indexes.find(
    (idx) =>
      idx.name === TARGET_INDEX_NAME &&
      !(idx.key?.requirementId === 1 && idx.key?.overallScore === -1)
  );

  if (nameConflict) {
    blockers.push(
      `Index name conflict: '${TARGET_INDEX_NAME}' already exists with unexpected key ${JSON.stringify(
        nameConflict.key
      )}.`
    );
  }

  return {
    dbName,
    collection: 'candidatematches',
    alreadyMigrated: Boolean(exactMatch),
    existingIndexes: indexes.map((i) => ({
      name: i.name,
      key: i.key,
      unique: i.unique,
    })),
    blockers,
  };
}

export async function applyCandidateMatchIndexMigration(
  db: mongoose.mongo.Db,
  dbName: string
): Promise<{
  applied: boolean;
  indexName: string;
  preflight: CandidateMatchPreflightReport;
}> {
  const preflight = await runCandidateMatchIndexPreflight(db, dbName);
  if (preflight.blockers.length > 0) {
    throw new Error(`Migration blocked: ${preflight.blockers.join('; ')}`);
  }

  if (preflight.alreadyMigrated) {
    return { applied: false, indexName: TARGET_INDEX_NAME, preflight };
  }

  const col = db.collection('candidatematches');
  const createdName = await col.createIndex(TARGET_INDEX_SPEC, {
    name: TARGET_INDEX_NAME,
    background: true,
  });

  return {
    applied: true,
    indexName: createdName,
    preflight: await runCandidateMatchIndexPreflight(db, dbName),
  };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const apply = args.has('--apply');
  const uri = process.env.MONGODB_URI?.trim();
  const dbName = process.env.MONGODB_DB_NAME?.trim();

  if (!uri || !dbName) {
    console.error('MONGODB_URI and MONGODB_DB_NAME must be set.');
    process.exit(1);
  }

  const conn = await mongoose.createConnection(uri, {
    dbName,
    serverSelectionTimeoutMS: 10000,
  }).asPromise();

  try {
    const db = conn.db!;
    const preflight = await runCandidateMatchIndexPreflight(db, dbName);

    if (!apply) {
      console.log(
        JSON.stringify(
          {
            mode: 'dry-run',
            targetHost: new URL(uri.replace('mongodb+srv://', 'https://')).host,
            ...preflight,
          },
          null,
          2
        )
      );
      process.exit(preflight.blockers.length > 0 ? 1 : 0);
    }

    const result = await applyCandidateMatchIndexMigration(db, dbName);
    console.log(
      JSON.stringify(
        {
          mode: 'apply',
          targetHost: new URL(uri.replace('mongodb+srv://', 'https://')).host,
          ...result,
        },
        null,
        2
      )
    );
  } finally {
    await conn.close();
  }
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase().endsWith('migratecandidatematchindex.ts');

if (isDirectExecution) {
  main().catch((err) => {
    console.error('[CandidateMatchIndexMigration] Failed:', err);
    process.exit(1);
  });
}
