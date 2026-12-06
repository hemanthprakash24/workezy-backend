import dns from 'dns';
import dotenv from 'dotenv';
import path from 'path';
import mongoose from 'mongoose';

dns.setServers(['8.8.8.8', '1.1.1.1']);
dotenv.config({ path: path.resolve(process.cwd(), 'backend/.env') });

async function inspect() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI is not configured in backend/.env');
  }

  const client = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 10000 }).asPromise();
  try {
    const report: Record<string, any> = {};
    for (const dbName of ['workessy', 'workezzy_staging']) {
      const db = client.useDb(dbName).db!;
      const cols = await db.listCollections().toArray();
      report[dbName] = {
        collectionsCount: cols.length,
        collectionNames: cols.map((c) => c.name).sort(),
        indexes: {},
      };
      for (const colName of ['candidatematches', 'payments', 'profilereveals', 'users']) {
        if (cols.some((c) => c.name === colName)) {
          report[dbName].indexes[colName] = await db.collection(colName).indexes();
        }
      }
    }
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await client.close();
  }
}

inspect().catch((err) => {
  console.error(err);
  process.exit(1);
});
