import {beforeAll,afterAll,describe,it,expect,vi} from 'vitest';
import mongoose from 'mongoose';
import {isolatedDatabase} from './isolatedDatabase.js';
import {CandidateExtraction,reserveExtraction,settleExtraction} from '../services/candidateAllowance.js';
import {ExtractionJob} from '../models/ExtractionJob.js';
import {ExtractionQueueService as queue} from '../services/extractionQueueService.js';

beforeAll(async()=>{
  await mongoose.connect(isolatedDatabase('extraction'));
  await Promise.all([CandidateExtraction.init(),ExtractionJob.init()]);
  vi.stubEnv('CANDIDATE_MONTHLY_EXTRACTIONS','3');
  vi.stubEnv('EXTRACTION_QUEUE_SIZE','4');
  vi.stubEnv('EXTRACTION_QUEUE_PER_TENANT','2');
});
afterAll(async()=>{vi.unstubAllEnvs();await mongoose.disconnect()});
describe('extraction admission',()=>{
  it('admits three unique hashes under concurrent load and restores failures',async()=>{
    const attempts=await Promise.allSettled([1,2,3,4].map(i=>reserveExtraction('owner',String(i))));
    expect(attempts.filter(a=>a.status==='fulfilled')).toHaveLength(3);
    const record=await CandidateExtraction.findOne().orFail();
    await expect(reserveExtraction('owner',record.hash)).rejects.toMatchObject({statusCode:409});
    await settleExtraction(String(record._id),false);
    await settleExtraction(await reserveExtraction('owner',record.hash),true);
    await expect(reserveExtraction('owner',record.hash)).rejects.toMatchObject({statusCode:409});
    await expect(reserveExtraction('owner','other',new Date(Date.now()+35*86400000))).resolves.toBeDefined();
  });
  it('bounds tenants and queue size, reserves a candidate seat, and rotates class',async()=>{
    const enqueue=(ownerId:string,documentId:string)=>queue.enqueueJob({ownerId,documentId,contentHash:documentId,tenantScope:ownerId,jobType:'jd_extract'});
    await enqueue('a','one');await enqueue('a','two');
    await expect(enqueue('a','three')).rejects.toMatchObject({statusCode:429});
    await enqueue('b','four');
    await expect(enqueue('c','five')).rejects.toMatchObject({statusCode:429});
    const reservation=await reserveExtraction('candidate','file');
    await queue.enqueueJob({ownerId:'candidate',tenantScope:'candidate',documentId:'cv',contentHash:'file',jobType:'resume_extract',payload:{reservation}});
    const first=await queue.claimNextJob('first');
    expect(first?.jobType).toBe('jd_extract');
    const second=await queue.claimNextJob('second');
    expect(second?.jobType).toBe('resume_extract');
    await queue.deferOrFailJob(second!.jobId,second!.fencingToken,'failure','failure',{permanent:true});
    expect(await CandidateExtraction.exists({_id:reservation})).toBeNull();
    await queue.completeJob(first!.jobId,first!.fencingToken);
    await expect(enqueue('c','five')).resolves.toBeDefined();
  });
});
