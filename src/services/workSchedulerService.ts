import { JobExecutionLock } from '../models/JobExecutionLock.js';
import { WorkOrganizationConfig } from '../models/WorkPortal.js';
import { addDaysToDateString, getTenantDateString, getTenantEntitlements } from './workOrgService.js';
import { generateCoveragePlan } from './workLeaveService.js';
import { generateDailyLeadershipReports, runProactiveSalesLeadershipPulse } from './workLeadershipService.js';

function getTenantLocalTimeHHMM(timezone = 'Asia/Kolkata', now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const hh = parts.find((p) => p.type === 'hour')?.value || '09';
    const mm = parts.find((p) => p.type === 'minute')?.value || '00';
    return `${hh}:${mm}`;
  } catch {
    return '12:00';
  }
}

async function acquireJobLease(jobName: string, executionKey: string, ttlMs = 24 * 60 * 60 * 1000): Promise<boolean> {
  try {
    await JobExecutionLock.create({
      jobName,
      executionKey,
      status: 'running',
      startedAt: new Date(),
      expiresAt: new Date(Date.now() + ttlMs),
    });
    return true;
  } catch (err: any) {
    if (err?.code === 11000) return false;
    throw err;
  }
}

async function completeJobLease(executionKey: string, status: 'completed' | 'failed', result?: any, errorMessage?: string) {
  await JobExecutionLock.updateOne(
    { executionKey },
    { $set: { status, completedAt: new Date(), result, errorMessage } }
  ).catch(() => undefined);
}

export async function runWorkPortalSchedulerTick(options?: {
  now?: Date;
  maxOrgsPerTick?: number;
  isRecovery?: boolean;
}) {
  const now = options?.now || new Date();
  const maxOrgs = Math.max(1, Math.min(100, options?.maxOrgsPerTick || 25));
  const isRecovery = Boolean(options?.isRecovery);

  const configs = await WorkOrganizationConfig.find({})
    .sort({ updatedAt: -1 })
    .limit(maxOrgs)
    .lean();

  const summary = {
    processedOrgs: 0,
    pulsesRun: 0,
    eveningReviewsRun: 0,
    eodReportsRun: 0,
    skippedUnentitled: 0,
    skippedDuplicateLease: 0,
  };

  for (const cfg of configs) {
    const agencyId = String(cfg.agencyId);
    try {
      const ent = await getTenantEntitlements(agencyId);
      if (!ent.workPortalActive) {
        summary.skippedUnentitled++;
        continue;
      }
      summary.processedOrgs++;

      const tz = cfg.timezone || 'Asia/Kolkata';
      const today = getTenantDateString(tz, now);
      const tomorrow = addDaysToDateString(today, 1);
      const localTime = getTenantLocalTimeHHMM(tz, now);
      const shiftStart = cfg.shiftStart || '09:30';
      const eodTime = cfg.eodReviewTime || '18:00';

      // 1. Morning / Shift-aware Proactive AI Pulse (runs once per tenant working day at or after shiftStart)
      if (localTime >= shiftStart) {
        const pulseKey = `work_pulse:${agencyId}:${today}`;
        if (await acquireJobLease('work_pulse', pulseKey)) {
          try {
            const res = await runProactiveSalesLeadershipPulse(agencyId, today, isRecovery);
            await completeJobLease(pulseKey, 'completed', { threadsCreatedCount: (res as any).threadsCreatedCount || 0 });
            summary.pulsesRun++;
          } catch (err: any) {
            await completeJobLease(pulseKey, 'failed', undefined, err?.message);
          }
        } else {
          summary.skippedDuplicateLease++;
        }
      }

      // 2. Previous-Evening Tomorrow Coverage + Daily EOD CSO->CEO Report (runs once per day at or after eodReviewTime)
      if (localTime >= eodTime) {
        const covKey = `work_evening_cov:${agencyId}:${tomorrow}`;
        if (await acquireJobLease('work_evening_cov', covKey)) {
          try {
            await generateCoveragePlan(agencyId, tomorrow, 'evening_preview', isRecovery);
            await completeJobLease(covKey, 'completed');
            summary.eveningReviewsRun++;
          } catch (err: any) {
            await completeJobLease(covKey, 'failed', undefined, err?.message);
          }
        } else {
          summary.skippedDuplicateLease++;
        }

        const eodKey = `work_eod_report:${agencyId}:${today}`;
        if (await acquireJobLease('work_eod_report', eodKey)) {
          try {
            await generateDailyLeadershipReports(agencyId, today);
            await completeJobLease(eodKey, 'completed');
            summary.eodReportsRun++;
          } catch (err: any) {
            await completeJobLease(eodKey, 'failed', undefined, err?.message);
          }
        } else {
          summary.skippedDuplicateLease++;
        }
      }
    } catch {
      // Isolate per-tenant failures so one org never blocks others
    }
  }

  return summary;
}

let workSchedulerHandle: ReturnType<typeof setInterval> | null = null;

export function startWorkPortalScheduler(intervalMs = 15 * 60 * 1000) {
  if (workSchedulerHandle) return workSchedulerHandle;
  // Recover missed windows on startup
  void runWorkPortalSchedulerTick({ isRecovery: true }).catch(() => undefined);
  workSchedulerHandle = setInterval(() => {
    void runWorkPortalSchedulerTick().catch(() => undefined);
  }, intervalMs);
  if (typeof workSchedulerHandle.unref === 'function') {
    workSchedulerHandle.unref();
  }
  return workSchedulerHandle;
}

export function stopWorkPortalScheduler() {
  if (workSchedulerHandle) {
    clearInterval(workSchedulerHandle);
    workSchedulerHandle = null;
  }
}
