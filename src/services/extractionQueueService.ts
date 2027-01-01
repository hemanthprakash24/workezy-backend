import { randomUUID,randomInt } from 'node:crypto';
import {CandidateExtraction,settleExtraction} from './candidateAllowance.js';
import mongoose from 'mongoose';
import { runWithOptionalTransaction } from '../utils/mongoTransaction.js';
import {
  ExtractionJob,
  type ExtractionJobStatus,
  type ExtractionJobType,
  type IExtractionJob,
} from '../models/ExtractionJob.js';

const LEASE_MS = 90_000;
function limit(name:string,standard:number){
  const n=Number(process.env[name]??standard);
  if(!Number.isInteger(n)||n<1||n>100000) throw new Error('Invalid queue setting '+name);
  return n;
}
const active=['uploaded','queued','processing','waiting_for_ai_capacity','verifying','correcting'];
const busy=()=>Object.assign(new Error('Extraction queue capacity reached. Retry later.'),{statusCode:429});

export class ExtractionQueueService {
  /**
   * Enqueues a durable extraction job. Supersedes older pending resume jobs for
   * the same owner so stale workers cannot overwrite newer resume uploads.
   */
  static async enqueueJob(params: {
    ownerId: string;
    tenantScope: string;
    documentId: string;
    documentVersion?: number;
    contentHash: string;
    jobType: ExtractionJobType;
    priority?: number;
    idempotencyKey?: string;
    storagePath?: string;
    originalFileName?: string;
    mimeType?: string;
    payload?: Record<string, any>;
  }): Promise<IExtractionJob> {
    if (params.idempotencyKey) {
      const existing = await ExtractionJob.findOne({
        idempotencyKey: params.idempotencyKey,
        ownerId: params.ownerId,
        status: { $nin: ['failed', 'cancelled', 'superseded'] },
      });
      if (existing) return existing;
    }

    const jobId = `job_${randomUUID()}`;
    const jobData={
      jobId,
      ownerId: params.ownerId,
      tenantScope: params.tenantScope,
      documentId: params.documentId,
      documentVersion: params.documentVersion ?? 1,
      contentHash: params.contentHash,
      jobType: params.jobType,
      priority: params.priority ?? (params.jobType === 'jd_extract' ? 1 : 2),
      status: 'queued',
      attempts: 0,
      maxAttempts: limit('EXTRACTION_MAX_ATTEMPTS',4),
      nextRunAt: new Date(),
      fencingToken: 0,
      idempotencyKey: params.idempotencyKey,
      storagePath: params.storagePath,
      originalFileName: params.originalFileName,
      mimeType: params.mimeType,
      payload: params.payload || {},
    };
    // Unique sparse slot indexes reserve global and per-tenant capacity in the same insert.
    // The final quarter of queue slots is reserved for candidate uploads.
    const size=limit('EXTRACTION_QUEUE_SIZE',2000);
    const bound=params.jobType==='jd_extract'?Math.max(1,Math.floor(size*.75)):size;
    const perTenant=limit('EXTRACTION_QUEUE_PER_TENANT',20);
    let queueSlot=randomInt(bound);
    let tenantSlot=params.tenantScope+':'+randomInt(perTenant);
    for(let attempt=0;attempt<10;attempt++){
      let job;
      try{
        job=await ExtractionJob.create({...jobData,queueSlot,tenantSlot});
      }catch(e:any){
        if(e.code!==11000) throw e;
        if(e.keyPattern?.tenantSlot){
          const used=new Set(await ExtractionJob.distinct('tenantSlot',{tenantScope:params.tenantScope}));
          const free=Array.from({length:perTenant},(_,i)=>params.tenantScope+':'+i).filter(k=>!used.has(k));
          if(!free.length) throw busy();
          tenantSlot=free[randomInt(free.length)];
        }else if(e.keyPattern?.queueSlot){
          if(attempt<4) queueSlot=randomInt(bound);
          else {
            const used=new Set(await ExtractionJob.distinct('queueSlot',{queueSlot:{$exists:true}}));
            const free=Array.from({length:bound},(_,i)=>i).filter(k=>!used.has(k));
            if(!free.length) throw busy();
            queueSlot=free[randomInt(free.length)];
          }
        }else throw e;
        continue;
      }
      if(params.jobType==='resume_extract'){
        const previous={ownerId:params.ownerId,jobType:params.jobType,status:{$in:active},_id:{$lt:job._id}};
        const reservations=await ExtractionJob.distinct('payload.reservation',previous);
        await ExtractionJob.updateMany(previous,{$set:{status:'superseded'},$unset:{queueSlot:1,tenantSlot:1}});
        if(reservations.length) await CandidateExtraction.deleteMany({_id:{$in:reservations},state:'reserved'});
      }
      return job;
    }
    throw busy();
  }

  /**
   * Atomically claims the highest-priority eligible job or recovers an expired worker lease.
   */
  static async claimNextJob(workerLeaseId: string): Promise<IExtractionJob | null> {
    if (mongoose.connection.readyState !== 1) return null;
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + LEASE_MS);

    const eligible={
        $or: [
          { status: { $in: ['queued', 'waiting_for_ai_capacity'] }, nextRunAt: { $lte: now } },
          {
            status: { $in: ['processing', 'verifying', 'correcting'] },
            leaseExpiresAt: { $lt: now },
          },
        ],
      };
    // Alternate job classes when both are ready and rotate the previously served tenant.
    const previous=await ExtractionJob.findOne({lastHeartbeatAt:{$exists:true}}).sort({lastHeartbeatAt:-1}).select('jobType tenantScope').lean<any>();
    let filter:Record<string,unknown>=eligible;
    if(previous){
      const opposite=previous.jobType==='jd_extract'?'resume_extract':'jd_extract';
      if(await ExtractionJob.exists({...eligible,jobType:opposite})) filter={...eligible,jobType:opposite};
      else if(await ExtractionJob.exists({...eligible,tenantScope:{$ne:previous.tenantScope}}))
        filter={...eligible,tenantScope:{$ne:previous.tenantScope}};
    }
    return ExtractionJob.findOneAndUpdate(
      filter,
      {
        $set: {
          status: 'processing',
          workerLeaseId,
          leaseExpiresAt,
          lastHeartbeatAt: now,
        },
        $inc: { attempts: 1, fencingToken: 1 },
      },
      {
        sort: { priority: 1, nextRunAt: 1, createdAt: 1 },
        returnDocument: 'after',
      }
    );
  }

  static async updateStage(
    jobId: string,
    fencingToken: number,
    status: ExtractionJobStatus
  ): Promise<boolean> {
    const res = await ExtractionJob.updateOne(
      { jobId, fencingToken, status: { $in: active } },
      { $set: { status, lastHeartbeatAt: new Date(), leaseExpiresAt: new Date(Date.now() + LEASE_MS) } }
    );
    return res.modifiedCount === 1;
  }

  static async completeJob(
    jobId: string,
    fencingToken: number,
    resultSummary?: Record<string, any>
  ): Promise<boolean> {
    return runWithOptionalTransaction(async session=>{
      const res = await ExtractionJob.findOneAndUpdate(
        { jobId, fencingToken, status: { $in: active } },
        {
          $set: { status: 'completed', lastHeartbeatAt: new Date(), resultSummary: resultSummary || {} },
          $unset: { leaseExpiresAt: 1, workerLeaseId: 1,queueSlot:1,tenantSlot:1 },
        },{session}
      );
      if(res?.payload?.reservation) await settleExtraction(res.payload.reservation,true,session);
      return Boolean(res);
    });
  }

  static async deferOrFailJob(
    jobId: string,
    fencingToken: number,
    errCode: string,
    errMessage: string,
    options?: { retryAfterMs?: number; permanent?: boolean }
  ): Promise<void> {
    const filter={jobId,fencingToken,status:{$in:active}};
    const job = await ExtractionJob.findOne(filter);
    if (!job) return;

    const exhausted = options?.permanent || job.attempts >= job.maxAttempts;
    if (exhausted) {
      await runWithOptionalTransaction(async session=>{
        const result=await ExtractionJob.updateOne(filter,{
          $set:{status:'failed',errorCode:errCode,errorMessage:errMessage.slice(0,400)},
          $unset:{queueSlot:1,tenantSlot:1,leaseExpiresAt:1,workerLeaseId:1}
        },{session});
        if(result.modifiedCount && job.payload?.reservation)
          await settleExtraction(job.payload.reservation,false,session);
      });
      return;
    }

    const backoffMs =
      options?.retryAfterMs ?? Math.min(120_000, 5_000 * Math.pow(2, job.attempts) + Math.floor(Math.random() * 1000));
    await ExtractionJob.updateOne(filter,{
      $set:{status:errCode==='AI_QUOTA_WAIT'?'waiting_for_ai_capacity':'queued',
        nextRunAt:new Date(Date.now()+backoffMs),errorCode:errCode,errorMessage:errMessage.slice(0,400)},
      $unset:{leaseExpiresAt:1,workerLeaseId:1}
    });
  }

  static async cancelOwnerJobs(ownerId: string): Promise<number> {
    if (mongoose.connection.readyState !== 1) return 0;
    const reservations=await ExtractionJob.distinct('payload.reservation',{ownerId,status:{$in:active}});
    const res = await ExtractionJob.updateMany(
      {
        ownerId,
        status: { $in: ['uploaded', 'queued', 'processing', 'waiting_for_ai_capacity', 'verifying', 'correcting'] },
      },
      { $set: { status: 'cancelled' },$unset:{queueSlot:1,tenantSlot:1} }
    );
    if(reservations.length) await CandidateExtraction.deleteMany({_id:{$in:reservations},state:'reserved'});
    return res.modifiedCount || 0;
  }

  static async getQueueStats() {
    if (mongoose.connection.readyState !== 1) {
      return { queued: 0, processing: 0, waitingForCapacity: 0, failed: 0, oldestPendingAgeMs: 0 };
    }
    const [queued, processing, waitingForCapacity, failed, oldest] = await Promise.all([
      ExtractionJob.countDocuments({ status: 'queued' }),
      ExtractionJob.countDocuments({ status: { $in: ['processing', 'verifying', 'correcting'] } }),
      ExtractionJob.countDocuments({ status: 'waiting_for_ai_capacity' }),
      ExtractionJob.countDocuments({ status: 'failed' }),
      ExtractionJob.findOne({ status: { $in: ['queued', 'waiting_for_ai_capacity'] } })
        .sort({ createdAt: 1 })
        .select('createdAt')
        .lean(),
    ]);
    return {
      queued,
      processing,
      waitingForCapacity,
      failed,
      oldestPendingAgeMs: oldest ? Date.now() - new Date((oldest as any).createdAt).getTime() : 0,
    };
  }
}
