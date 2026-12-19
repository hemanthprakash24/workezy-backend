// Run after npm run build. Only the disposable replica set receives data.
import {MongoMemoryReplSet} from 'mongodb-memory-server';
import mongoose from 'mongoose';
import {randomUUID} from 'node:crypto';
import {writeFileSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
import {readQuality} from './dist/services/resumeQuality.js';

const repl=await MongoMemoryReplSet.create({replSet:{count:1}});
const path=join(tmpdir(),randomUUID()+'.json');
const env={...process.env,MONGODB_URI:repl.getUri(),MONGODB_DB_NAME:'quality_check',RESUME_METRICS_SECRET:randomUUID()};
const run=()=>promisify(execFile)(process.execPath,['dist/scripts/importResumeAudit.js',path],{env,windowsHide:true,timeout:30000});
const batch={id:randomUUID(),parser:'3.0.0-preview',audit:'1.0.0',day:'2025-04-22',fields:{role:{checked:20,correct:18},dates:{checked:80,correct:79}}};
try{
  writeFileSync(path,JSON.stringify(batch));
  assert.match((await run()).stdout,/imported/);
  assert.match((await run()).stdout,/already exists/);
  writeFileSync(path,JSON.stringify({...batch,id:randomUUID(),fields:{role:{checked:1,correct:2}}}));
  await assert.rejects(run());
  await mongoose.connect(env.MONGODB_URI,{dbName:env.MONGODB_DB_NAME});
  const result=await readQuality();
  assert.equal(result.accuracy,97);
  assert.equal(result.independentAudits,1);
  assert.equal(result.verifiedChecks,100);
  assert.equal(result.attempts,0);
  assert.equal(result.monthly[0].accuracy,97);
  console.log('PASS: 1 independently labelled synthetic audit, 97/100 correct fields, duplicate ignored, invalid input rejected, 0 upload attempts.');
} finally{
  await mongoose.disconnect();
  await repl.stop();
  unlinkSync(path);
}
