// Execute from backend. Never connects to a configured application database.
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { build } from 'esbuild';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const root = mkdtempSync(join(process.cwd(), '.quality-verification-'));
const db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
const env = {
  ...process.env,
  NODE_ENV: 'test',
  APP_ENV: 'test',
  QUALITY_TEST_URI: db.getUri(),
  JWT_SECRET: randomUUID(),
  RESUME_METRICS_SECRET: randomUUID(),
  UPSTASH_REDIS_REST_URL: '',
  UPSTASH_REDIS_REST_TOKEN: '',
};
const child = `
import mongoose from 'mongoose';
import app from './src/index.js';
import request from 'supertest';
import {generateToken} from './src/utils/jwt.js';
import {ResumeReceipt,ResumeDaily} from './src/models/ResumeQuality.js';
import {beginAttempt,settleAttempt,readQuality,recordAccuracyAudit,compactQuality,recordCorrection} from './src/services/resumeQuality.js';
import assert from 'node:assert/strict';
async function main(){
 const mode=process.argv[2];
 console.log('starting',mode);
 await mongoose.connect(process.env.QUALITY_TEST_URI,{serverSelectionTimeoutMS:8000});
 console.log('connected');
 await Promise.all(Object.values(mongoose.models).map(m=>m.init()));
 const account='synthetic-owner';
 console.log('models ready');
 if(mode==='write'){
   const a=await beginAttempt(account,'upload-one',new Date('2025-01-31'));
   Object.assign(a.counts,{parsed:1,audited:1,auditFlagged:1,checked:4,unsupported:1,field_role:1,reviewNeeded:1,critical:1,skillsRecovered:1,
       ai_openai_6d6f64656c_parse_calls:1,ai_openai_6d6f64656c_parse_success:1,ai_openai_6d6f64656c_parse_ms:80,
       ai_openai_6d6f64656c_parse_microUsd:123,ai_openai_6d6f64656c_parse_priced:1});
   await settleAttempt(a,'accepted');
   await recordAccuracyAudit({id:'benchmark-batch-01',parser:'2.2.0',audit:'1.0.0',day:'2025-01-31',fields:{role:{checked:20,correct:18}},confusion:{fp:2,fn:1,tp:4,tn:13}});
   await mongoose.connection.transaction(s=>recordCorrection(s,'2.2.0','confirmation'));
   await compactQuality();
   await settleAttempt(await beginAttempt(account,'upload-two',new Date('2025-02-05')),'unreadable');
   await mongoose.connection.transaction(s=>recordCorrection(s,'2.2.0'));
   assert.equal(await ResumeReceipt.countDocuments({state:'ready'}),2);
 }else{
   assert.equal(await beginAttempt(account,'upload-one'),null);
   if(mode==='redeploy')await compactQuality();
 }
 console.log('before overview');
 const token=generateToken({userId:new mongoose.Types.ObjectId().toString(),email:'admin@example.invalid',role:'super_admin'});
 const res=await request(app).get('/api/admin/overview-metrics').set('Authorization','Bearer '+token);
 assert.equal(res.status,200);
 const q=res.body.metrics.resumeMetrics;
 assert.equal(q.attempts,2);
 assert.equal(q.accuracy,90);
 assert.equal(q.providers[0].costUsd,0.000123);
 assert.equal(q.employmentCorrections,1);
 assert.equal(q.candidateConfirmations,1);
 assert.equal(q.falsePositives,2);
 assert.equal(q.falseNegatives,1);
 assert.equal(q.unresolvedCritical,1);
 assert.equal(q.autoCorrected,1);
 assert.equal(q.patterns.unreadable,1);
 assert.equal(q.extracted,1);
 assert.equal(q.extractionFailed,1);
 assert.equal(q.autoCorrected,1);
 assert.equal(q.critical,2);
 assert.equal(q.discrepancies.role,1);
 assert.ok(q.monthly.length>=2 && q.weekly.length>=2 && q.daily.length>=2);
 console.log('after overview');
 await mongoose.disconnect();
 process.stdout.write('QUALITY_RESULT '+JSON.stringify({pid:process.pid,release:RELEASE,q})+'\\n',()=>process.exit(0));
}
main().catch(e=>{console.error(e);process.exit(1)});
`;
async function deploy(release) {
  const file = join(root, release + '.cjs');
  await build({
    stdin: { contents: child, resolveDir: process.cwd() },
    platform: 'node',
    bundle: true,
    packages: 'external',
    outfile: file,
    define: { RELEASE: JSON.stringify(release) },
  });
  return file;
}
async function run(file, mode) {
  const { stdout } = await promisify(execFile)(process.execPath, [file, mode], {
    env,
    cwd: root,
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  const line = stdout.split(/\r?\n/).find((l) => l.startsWith('QUALITY_RESULT '));
  const result = JSON.parse(line.slice(15));
  console.log(
    mode,
    result.release,
    'PID',
    result.pid,
    'payload SHA256',
    createHash('sha256').update(JSON.stringify(result.q)).digest('hex'),
  );
  return result.q;
}
try {
  const first = await deploy('release-A');
  const expected = await run(first, 'write');
  assert.deepEqual(await run(first, 'restart'), expected);
  const second = await deploy('release-B');
  assert.deepEqual(await run(second, 'redeploy'), expected);
  assert.deepEqual(await run(second, 'restart'), expected);
  console.log(
    'PASS: complete Super Admin payload identical across four processes, two builds and compaction.',
  );
} finally {
  await db.stop();
  for (const name of ['release-A.cjs', 'release-B.cjs']) rmSync(join(root, name), { force: true });
  rmdirSync(root);
}
