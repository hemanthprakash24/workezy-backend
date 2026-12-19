import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { SystemSettings } from '../models/SystemSettings.js';
import { ExtractionQueueService } from './extractionQueueService.js';
import { ResumeParserService } from './resumeParser.js';
import { JDIntelligenceService } from './jdIntelligence.js';
import { premiumAccess } from './premiumAccess.js';
import { StorageServiceFactory } from './storageService.js';
import { Candidate } from '../models/Candidate.js';

export class ExtractionWorker {
  private static workerId = `worker_${randomUUID().slice(0, 8)}`;
  private static running = false;
  private static timer: NodeJS.Timeout | null = null;

  static start(intervalMs = 3000) {
    if (this.timer || process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.timer.unref();
  }

  static stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  static async tick(): Promise<boolean> {
    if (this.running || mongoose.connection.readyState !== 1) return false;
    this.running = true;
    try {
      const settings = await SystemSettings.findOne().select('launchControls').lean<any>();
      const controls = settings?.launchControls;
      if (controls?.maintenanceMode) return false;

      const job = await ExtractionQueueService.claimNextJob(this.workerId);
      if (!job) return false;

      if (job.jobType === 'resume_extract' && controls?.pauseResumeProcessing) {
        await ExtractionQueueService.deferOrFailJob(
          job.jobId,
          job.fencingToken,
          'AI_QUOTA_WAIT',
          'Resume processing paused by Super Admin launch controls.',
          { retryAfterMs: 30_000 }
        );
        return false;
      }

      if (job.jobType === 'jd_extract' && controls?.pauseJdProcessing) {
        await ExtractionQueueService.deferOrFailJob(
          job.jobId,
          job.fencingToken,
          'AI_QUOTA_WAIT',
          'JD processing paused by Super Admin launch controls.',
          { retryAfterMs: 30_000 }
        );
        return false;
      }

      if (job.jobType === 'resume_extract') {
        await this.processResumeJob(job);
      } else if (job.jobType === 'jd_extract') {
        await this.processJdJob(job);
      }
      return true;
    } catch {
      return false;
    } finally {
      this.running = false;
    }
  }

  private static async processResumeJob(job: any) {
    try {
      const cand = await Candidate.findById(job.ownerId).select('_id internalStoragePath').lean<any>();
      if (!cand) {
        await ExtractionQueueService.deferOrFailJob(job.jobId, job.fencingToken, 'OWNER_NOT_FOUND', 'Candidate deleted.', {
          permanent: true,
        });
        return;
      }

      let rawText = typeof job.payload?.rawText === 'string' ? job.payload.rawText : '';
      if (!rawText && job.storagePath) {
        const storage = StorageServiceFactory.getStorageService();
        const fileRef = await storage.getFileStreamOrPath(job.storagePath);
        let buf: Buffer;
        if (fileRef.isLocal && fileRef.localPath) {
          buf = fs.readFileSync(fileRef.localPath);
        } else if (fileRef.stream) {
          const chunks: Buffer[] = [];
          for await (const chunk of fileRef.stream) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          buf = Buffer.concat(chunks);
        } else {
          buf = Buffer.alloc(0);
        }
        rawText = await ResumeParserService.extractRawText(buf, job.mimeType, job.originalFileName);
      }

      if (!rawText || rawText.trim().length < 20) {
        await ExtractionQueueService.deferOrFailJob(job.jobId, job.fencingToken, 'UNREADABLE_DOCUMENT', 'Insufficient text.', {
          permanent: true,
        });
        return;
      }

      await ExtractionQueueService.updateStage(job.jobId, job.fencingToken, 'verifying');
      const extracted = await ResumeParserService.parseResumeIntelligence(rawText, {
        tenantScope: job.tenantScope,
        fileHash: job.contentHash,
      });

      if ((extracted.intelligence?.diagnostics as Record<string, number> | undefined)?.degraded === 1) {
        await ExtractionQueueService.deferOrFailJob(
          job.jobId,
          job.fencingToken,
          'AI_QUOTA_WAIT',
          'AI providers temporarily unavailable; waiting for capacity.',
          { retryAfterMs: 25_000 }
        );
        return;
      }

      await ResumeParserService.persistCandidateProfile(
        job.ownerId,
        extracted,
        rawText,
        job.storagePath,
        job.originalFileName,
        {
          mimeType: job.mimeType,
          expectedPath: cand.internalStoragePath,
        }
      );

      await ExtractionQueueService.completeJob(job.jobId, job.fencingToken, {
        skillsCount: extracted.skills.length,
        projectsCount: extracted.projects.length,
      });
    } catch (err: any) {
      const isRateLimit = err?.statusCode === 429 || String(err?.message || '').includes('429');
      await ExtractionQueueService.deferOrFailJob(
        job.jobId,
        job.fencingToken,
        isRateLimit ? 'AI_QUOTA_WAIT' : 'WORKER_ERROR',
        err?.message || 'Worker failed',
        { retryAfterMs: isRateLimit ? (err?.retryAfterSeconds || 25) * 1000 : undefined }
      );
    }
  }

  private static async processJdJob(job: any) {
    try {
      const title = String(job.payload?.title || '');
      const description = String(job.payload?.description || '');
      const access = await premiumAccess(job.payload?.agencyId, job.ownerId, String(job.documentId), 'jd', job.documentVersion);
      if (!access || title.trim() !== access.requirement.title.trim() || description.trim() !== access.requirement.description.trim()) {
        await ExtractionQueueService.deferOrFailJob(job.jobId, job.fencingToken, 'ACCESS_EXPIRED',
          'The paid requirement or recruiter authorization has changed.', { permanent:true });
        return;
      }
      if (!description.trim()) {
        await ExtractionQueueService.deferOrFailJob(job.jobId, job.fencingToken, 'MISSING_JD_TEXT', 'Empty JD text.', {
          permanent: true,
        });
        return;
      }
      const analyzed = await JDIntelligenceService.analyzeJobDescription(title, description, {
        preserveManualTitle: Boolean(job.payload?.preserveManualTitle),
        tenantScope: job.tenantScope,
      });
      await ExtractionQueueService.completeJob(job.jobId, job.fencingToken, { analysis: analyzed });
    } catch (err: any) {
      const isRateLimit = err?.statusCode === 429 || String(err?.message || '').includes('429');
      await ExtractionQueueService.deferOrFailJob(
        job.jobId,
        job.fencingToken,
        isRateLimit ? 'AI_QUOTA_WAIT' : 'JD_WORKER_ERROR',
        err?.message || 'JD worker failed',
        { retryAfterMs: isRateLimit ? (err?.retryAfterSeconds || 25) * 1000 : undefined }
      );
    }
  }
}
