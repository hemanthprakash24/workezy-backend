// Trusted operator CLI. Accepts aggregate JSON only. Never fall back to a local database.
import mongoose from 'mongoose';
import { readFile } from 'node:fs/promises';
import { recordAccuracyAudit } from '../services/resumeQuality.js';

async function main() {
  const uri = process.env.MONGODB_URI;
  const dbName = process.env.MONGODB_DB_NAME;
  const input = process.argv[2];
  if (!uri || !dbName || !input || !process.env.RESUME_METRICS_SECRET) {
    throw Error('Missing explicit database or audit configuration');
  }
  const batch = JSON.parse(await readFile(input, 'utf8'));
  await mongoose.connect(uri, { dbName, serverSelectionTimeoutMS: 8000 });
  const added = await recordAccuracyAudit(batch);
  console.info(added ? 'Aggregate audit imported.' : 'Audit batch already exists.');
}
main()
  .catch(() => {
    console.error(
      'Audit import failed. Check aggregate inputs, explicit environment variables and database access.',
    );
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
