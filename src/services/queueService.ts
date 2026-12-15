import { Queue, Worker, Job } from 'bullmq';
import Redis from 'ioredis';
import { BillingService } from './billingService.js';
import { JobAssistService } from './jobAssistService.js';
import { ApplicationNotificationService } from './applicationNotificationService.js';
import { JobExecutionLock } from '../models/JobExecutionLock.js';
import { ExtractionWorker } from './extractionWorker.js';
import { AuditLog } from '../models/AuditLog.js';
import { getTargetEnvironment } from '../config/secrets.js';

export function getEnvironmentQueueName(baseName: string = 'workessy-scheduled-tasks'): string {
  return `${getTargetEnvironment()}-${baseName}`;
}

export function getRedisKeyPrefix(): string {
  return `${getTargetEnvironment()}:bull`;
}

export interface JobExecutionResult {
  executed: boolean;
  jobName: string;
  executionKey: string;
  result?: any;
  error?: string;
  skippedReason?: string;
}

export class BackgroundProcessingEngine {
  private static redisClient: Redis | null = null;
  private static isRedisAvailable: boolean = false;
  private static inProcessIntervals: NodeJS.Timeout[] = [];

  /**
   * Initializes Redis or gracefully falls back to resilient in-process scheduler.
   */
  static async initialize() {
    const redisHost = process.env.REDIS_HOST || '127.0.0.1';
    const redisPort = parseInt(process.env.REDIS_PORT || '6379', 10);
    const redisUrl = process.env.REDIS_URL;

    try {
      if (process.env.NODE_ENV === 'test') {
        // In test mode, use deterministic in-process execution without network socket
        this.isRedisAvailable = false;
        return;
      }

      this.redisClient = redisUrl ? new Redis(redisUrl, { maxRetriesPerRequest: null, lazyConnect: true, retryStrategy: () => null }) : new Redis({
        host: redisHost,
        port: redisPort,
        maxRetriesPerRequest: null,
        lazyConnect: true,
        connectTimeout: 2000,
        retryStrategy: () => null,
      });

      this.redisClient.on('error', (err) => {
        // Suppress unhandled error log if redis daemon is absent in local development
      });

      await this.redisClient.connect();
      this.isRedisAvailable = true;
      console.log('[Background Processing] Connected to Redis for BullMQ distributed queues.');
      this.setupBullMQWorkers();
      ExtractionWorker.start();
    } catch (err: any) {
      this.isRedisAvailable = false;
      if (this.redisClient) {
        try {
          this.redisClient.disconnect(false);
        } catch {}
        this.redisClient = null;
      }
      console.log(`[Background Processing] Redis not reachable (${err.message}). Activating In-Process Idempotent Scheduler with MongoDB Distributed Locks.`);
      this.startInProcessScheduler();
      ExtractionWorker.start();
    }
  }

  /**
   * Universal Distributed Idempotency Guard.
   * Guarantees that a scheduled job cannot run concurrently or process the same cycle twice.
   */
  static async executeWithLock(
    jobName: string,
    executionKey: string,
    handler: () => Promise<any>
  ): Promise<JobExecutionResult> {
    const ttlHours = 48;
    const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);

    let lockDoc: any;
    try {
      // Atomic insert enforcing uniqueness on executionKey
      lockDoc = await JobExecutionLock.create({
        jobName,
        executionKey,
        status: 'running',
        startedAt: new Date(),
        expiresAt,
      });
    } catch (err: any) {
      if (err.code === 11000) {
        // Lock already held or already executed
        return {
          executed: false,
          jobName,
          executionKey,
          skippedReason: 'Already processed or currently running in another worker instance.',
        };
      }
      throw err;
    }

    // Execute with automatic retry logic (max 3 attempts)
    let attempts = 0;
    const maxAttempts = 3;
    let lastError: any = null;

    while (attempts < maxAttempts) {
      attempts++;
      try {
        const result = await handler();

        lockDoc.status = 'completed';
        lockDoc.completedAt = new Date();
        lockDoc.result = result;
        await lockDoc.save();

        await AuditLog.create({
          userRole: 'system',
          action: `BACKGROUND_JOB_${jobName.toUpperCase()}`,
          entityType: 'JobExecutionLock',
          entityId: lockDoc._id.toString(),
          details: { executionKey, attempts, result },
        });

        return {
          executed: true,
          jobName,
          executionKey,
          result,
        };
      } catch (err: any) {
        lastError = err;
        console.error(`[Background Job Error] ${jobName} (Attempt ${attempts}/${maxAttempts}):`, err.message);
        if (attempts < maxAttempts) {
          // Exponential backoff
          await new Promise((r) => setTimeout(r, Math.pow(2, attempts) * 500));
        }
      }
    }

    lockDoc.status = 'failed';
    lockDoc.completedAt = new Date();
    lockDoc.errorMessage = lastError?.message || 'Unknown job failure';
    await lockDoc.save();

    await AuditLog.create({
      userRole: 'system',
      action: `BACKGROUND_JOB_FAILURE_${jobName.toUpperCase()}`,
      entityType: 'JobExecutionLock',
      entityId: lockDoc._id.toString(),
      details: { executionKey, error: lastError?.message },
    });

    return {
      executed: false,
      jobName,
      executionKey,
      error: lastError?.message,
    };
  }

  // --- Scheduled Job Handlers ---

  static async runDailyWalletExpiry(dateStr?: string): Promise<JobExecutionResult> {
    const dateKey = dateStr || new Date().toISOString().slice(0, 10);
    const executionKey = `${getTargetEnvironment()}:wallet_expiry_${dateKey}`;

    return this.executeWithLock('wallet_expiry', executionKey, async () => {
      return await BillingService.expireOverdueCreditLots();
    });
  }

  static async runSlotLifecycleReminders(dateStr?: string): Promise<JobExecutionResult> {
    const dateKey = dateStr || new Date().toISOString().slice(0, 10);
    const executionKey = `${getTargetEnvironment()}:slot_reminders_${dateKey}`;

    return this.executeWithLock('slot_reminders', executionKey, async () => {
      return await BillingService.checkRequirementSlotReminders();
    });
  }

  static async runJobAssistCycle(cycleKey?: string): Promise<JobExecutionResult> {
    // 4-hour slot key: e.g. "2026-11-26T04" or "2026-11-26T08"
    const now = new Date();
    const hourBlock = Math.floor(now.getHours() / 4) * 4;
    const defaultKey = `${now.toISOString().slice(0, 10)}T${String(hourBlock).padStart(2, '0')}`;
    const executionKey = `${getTargetEnvironment()}:${cycleKey || `job_assist_${defaultKey}`}`;

    return this.executeWithLock('job_assist_cycle', executionKey, async () => {
      return await JobAssistService.processAutomatedApplications();
    });
  }

  static async runDailyApplicationSummary(dateStr?: string): Promise<JobExecutionResult> {
    const dateKey = dateStr || new Date().toISOString().slice(0, 10);
    const executionKey = `${getTargetEnvironment()}:daily_app_summary_${dateKey}`;

    return this.executeWithLock('daily_application_summary', executionKey, async () => {
      return await ApplicationNotificationService.sendDailyApplicationSummaries();
    });
  }

  static async runWeeklyOfferedCandidatesDigest(dateStr?: string): Promise<JobExecutionResult> {
    const dateKey = dateStr || new Date().toISOString().slice(0, 10);
    const executionKey = `${getTargetEnvironment()}:weekly_offered_digest_${dateKey}`;

    return this.executeWithLock('weekly_offered_candidates_digest', executionKey, async () => {
      return await ApplicationNotificationService.sendWeeklyOfferedCandidatesDigests();
    });
  }

  // --- In-Process Scheduler Fallback ---

  private static startInProcessScheduler() {
    // Check every hour for daily tasks and 4-hourly cycles
    const interval = setInterval(async () => {
      try {
        await Promise.all([
          this.runDailyWalletExpiry(),
          this.runSlotLifecycleReminders(),
          this.runJobAssistCycle(),
          this.runDailyApplicationSummary(),
          this.runWeeklyOfferedCandidatesDigest(),
        ]);
      } catch (e: any) {
        console.error('[InProcessScheduler Error]', e.message);
      }
    }, 60 * 60 * 1000); // 1 hour

    this.inProcessIntervals.push(interval);
  }

  // --- BullMQ Distributed Queues ---

  private static setupBullMQWorkers() {
    if (!this.redisClient) return;

    // Worker for background tasks (environment-isolated queue & Redis prefix)
    const worker = new Worker(
      getEnvironmentQueueName('workessy-scheduled-tasks'),
      async (job: Job) => {
        switch (job.name) {
          case 'wallet-expiry':
            return await this.runDailyWalletExpiry(job.data?.dateStr);
          case 'slot-reminders':
            return await this.runSlotLifecycleReminders(job.data?.dateStr);
          case 'job-assist':
            return await this.runJobAssistCycle(job.data?.cycleKey);
          case 'daily-application-summary':
            return await this.runDailyApplicationSummary(job.data?.dateStr);
          case 'weekly-offered-digest':
            return await this.runWeeklyOfferedCandidatesDigest(job.data?.dateStr);
          default:
            throw new Error(`Unknown job type: ${job.name}`);
        }
      },
      { connection: this.redisClient, prefix: getRedisKeyPrefix() }
    );

    worker.on('failed', (job, err) => {
      console.error(`[BullMQ Worker Error] Job ${job?.id} failed:`, err.message);
    });
  }

  static stop() {
    this.inProcessIntervals.forEach((int) => clearInterval(int));
    this.inProcessIntervals = [];
    if (this.redisClient) {
      this.redisClient.disconnect();
      this.redisClient = null;
    }
  }
}
