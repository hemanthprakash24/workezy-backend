import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import {
  ExtractionJob,
  type ExtractionJobStatus,
  type ExtractionJobType,
  type IExtractionJob,
} from '../models/ExtractionJob.js';

const LEASE_MS = 90_000;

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

    if (params.jobType === 'resume_extract') {
      await ExtractionJob.updateMany(
        {
          ownerId: params.ownerId,
          jobType: 'resume_extract',
          status: { $in: ['uploaded', 'queued', 'processing', 'waiting_for_ai_capacity', 'verifying', 'correcting'] },
        },
        { $set: { status: 'superseded' } }
      );
    }

    const jobId = `job_${randomUUID()}`;
    return ExtractionJob.create({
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
      maxAttempts: 4,
      nextRunAt: new Date(),
      fencingToken: 0,
      idempotencyKey: params.idempotencyKey,
      storagePath: params.storagePath,
      originalFileName: params.originalFileName,
      mimeType: params.mimeType,
      payload: params.payload || {},
    });
  }

  /**
   * Atomically claims the highest-priority eligible job or recovers an expired worker lease.
   */
  static async claimNextJob(workerLeaseId: string): Promise<IExtractionJob | null> {
    if (mongoose.connection.readyState !== 1) return null;
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + LEASE_MS);

    return ExtractionJob.findOneAndUpdate(
      {
        $or: [
          { status: { $in: ['queued', 'waiting_for_ai_capacity'] }, nextRunAt: { $lte: now } },
          {
            status: { $in: ['processing', 'verifying', 'correcting'] },
            leaseExpiresAt: { $lt: now },
          },
        ],
      },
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
        new: true,
      }
    );
  }

  static async updateStage(
    jobId: string,
    fencingToken: number,
    status: ExtractionJobStatus
  ): Promise<boolean> {
    const res = await ExtractionJob.updateOne(
      { jobId, fencingToken, status: { $nin: ['cancelled', 'superseded'] } },
      { $set: { status, lastHeartbeatAt: new Date(), leaseExpiresAt: new Date(Date.now() + LEASE_MS) } }
    );
    return res.modifiedCount === 1;
  }

  static async completeJob(
    jobId: string,
    fencingToken: number,
    resultSummary?: Record<string, any>
  ): Promise<boolean> {
    const res = await ExtractionJob.updateOne(
      { jobId, fencingToken, status: { $nin: ['cancelled', 'superseded'] } },
      {
        $set: {
          status: 'completed',
          lastHeartbeatAt: new Date(),
          resultSummary: resultSummary || {},
        },
        $unset: { leaseExpiresAt: 1, workerLeaseId: 1 },
      }
    );
    return res.modifiedCount === 1;
  }

  static async deferOrFailJob(
    jobId: string,
    fencingToken: number,
    errCode: string,
    errMessage: string,
    options?: { retryAfterMs?: number; permanent?: boolean }
  ): Promise<void> {
    const job = await ExtractionJob.findOne({ jobId, fencingToken });
    if (!job || ['cancelled', 'superseded'].includes(job.status)) return;

    const exhausted = options?.permanent || job.attempts >= job.maxAttempts;
    if (exhausted) {
      job.status = 'failed';
      job.errorCode = errCode;
      job.errorMessage = errMessage.slice(0, 400);
      job.leaseExpiresAt = undefined;
      job.workerLeaseId = undefined;
      await job.save();
      return;
    }

    const backoffMs =
      options?.retryAfterMs ?? Math.min(120_000, 5_000 * Math.pow(2, job.attempts) + Math.floor(Math.random() * 1000));
    job.status = errCode === 'AI_QUOTA_WAIT' ? 'waiting_for_ai_capacity' : 'queued';
    job.nextRunAt = new Date(Date.now() + backoffMs);
    job.errorCode = errCode;
    job.errorMessage = errMessage.slice(0, 400);
    job.leaseExpiresAt = undefined;
    job.workerLeaseId = undefined;
    await job.save();
  }

  static async cancelOwnerJobs(ownerId: string): Promise<number> {
    if (mongoose.connection.readyState !== 1) return 0;
    const res = await ExtractionJob.updateMany(
      {
        ownerId,
        status: { $in: ['uploaded', 'queued', 'processing', 'waiting_for_ai_capacity', 'verifying', 'correcting'] },
      },
      { $set: { status: 'cancelled' } }
    );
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
