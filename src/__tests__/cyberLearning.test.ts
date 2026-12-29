import {it,expect,beforeAll,afterAll} from 'vitest';
import mongoose from 'mongoose';
import {MongoMemoryServer} from 'mongodb-memory-server';
import {generateKeyPairSync} from 'node:crypto';
import {candidates,signReview,DomainCanary} from '../services/cyberLearning.js';

let mongoServer: MongoMemoryServer | undefined;
beforeAll(async () => {
  const uri = process.env.MONGODB_URI || (mongoServer = await MongoMemoryServer.create()).getUri();
  await mongoose.connect(uri);
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongoServer) await mongoServer.stop();
});

it('CS-LE-013 rejects repeated single-source and disputed indicators',()=>{
 const row={source:'a',domain:'EXAMPLE.test',falsePositive:false}, other={...row,source:'b'};
 const allowed=new Set(['a','b']);
 expect(candidates([row,row,{...row,source:'c'}],allowed)).toEqual([]);
 expect(candidates([row,other],allowed)).toEqual(['example.test']);
 expect(candidates([row,other,{...row,falsePositive:true}],allowed)).toEqual([]);
});
it('CS-LE-014 rejects tampering and replay and rolls back on false positives',()=>{
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const policy=new DomainCanary(publicKey);
 const bundle={domains:['example.test'],reviewer:'reviewer',version:1};
 expect(()=>signReview(bundle,bundle.domains,privateKey)).toThrow();
 const first=signReview(bundle,['benign.test'],privateKey);
 expect(()=>policy.stage({...first,bundle:{...bundle,version:2}})).toThrow();
 policy.stage(first);
 expect(policy.flagged('example.test',true)).toBe(true);
 expect(policy.flagged('example.test')).toBe(false);
 expect(policy.monitor(100,0)).toBe('PROMOTED');
 const second=signReview({...bundle,version:2,domains:['other.test']},['benign.test'],privateKey);
 policy.stage(second);
 expect(policy.monitor(10,1)).toBe('ROLLED_BACK');
 expect(policy.flagged('example.test')).toBe(true);
 expect(policy.flagged('other.test',true)).toBe(false);
 expect(()=>policy.stage(first)).toThrow();
});

it('CS-LE-PERSIST persists promoted rules and version monotonicity across MongoDB reload',async()=>{
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const p1=new DomainCanary(publicKey);
 const bundle=signReview({domains:['phish-bank.example'],reviewer:'secops',version:1},['safe.example'],privateKey);
 p1.stage(bundle);
 expect(p1.monitor(120,0)).toBe('PROMOTED');
 await p1.persistState('canary-test-1');

 const p2=new DomainCanary(publicKey);
 await p2.loadState('canary-test-1');
 expect(p2.flagged('phish-bank.example')).toBe(true);
 expect(()=>p2.stage(bundle)).toThrow();
});
