import dns from 'dns';
import dotenv from 'dotenv';
import path from 'path';
import mongoose from 'mongoose';
import { CandidateMatch } from '../models/CandidateMatch.js';

dns.setServers(['8.8.8.8', '1.1.1.1']);
dotenv.config({ path: path.resolve(process.cwd(), 'backend/.env') });

async function run() {
  const uri = process.env.MONGODB_URI;
  const dbName = process.env.MONGODB_DB_NAME;

  if (!uri) {
    throw new Error('MONGODB_URI is not configured in backend/.env');
  }
  if (dbName !== 'workezzy_staging') {
    throw new Error(`Safety abort: expected staging db 'workezzy_staging', got '${dbName}'`);
  }

  await mongoose.connect(uri, { dbName, serverSelectionTimeoutMS: 10000 });
  try {
    const idxName = await CandidateMatch.collection.createIndex({
      requirementId: 1,
      overallScore: -1,
    });
    const indexes = await CandidateMatch.collection.indexes();
    const sample = await CandidateMatch.findOne().select('requirementId').lean();
    const reqId = sample ? sample.requirementId : new mongoose.Types.ObjectId();

    const exp: any = await CandidateMatch.collection
      .find({ requirementId: reqId })
      .sort({ overallScore: -1 })
      .limit(20)
      .explain('executionStats');

    console.log(
      JSON.stringify(
        {
          dbName,
          idxName,
          indexes,
          sampleFound: Boolean(sample),
          winningPlan: exp.queryPlanner?.winningPlan,
          executionStats: {
            executionSuccess: exp.executionStats?.executionSuccess,
            nReturned: exp.executionStats?.nReturned,
            executionTimeMillis: exp.executionStats?.executionTimeMillis,
            totalKeysExamined: exp.executionStats?.totalKeysExamined,
            totalDocsExamined: exp.executionStats?.totalDocsExamined,
          },
        },
        null,
        2
      )
    );
  } finally {
    await mongoose.disconnect();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
