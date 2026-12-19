import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { afterAll } from 'vitest';
const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
const connect = mongoose.connect.bind(mongoose);
mongoose.connect = async (_uri, options) => {
  const db = await connect(repl.getUri(), options);
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  return db;
};
afterAll(async () => {
  await mongoose.disconnect();
  await repl.stop();
}, 30000);
