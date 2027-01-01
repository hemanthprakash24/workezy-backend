import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { JobExecutionLock } from '../models/JobExecutionLock.js';
import { WorkOrganizationConfig, WorkSchedulerState } from '../models/WorkPortal.js';
import { addDaysToDateString, getTenantDateString, getTenantEntitlements } from './workOrgService.js';
import { generateCoveragePlan } from './workLeaveService.js';
import { generateDailyLeadershipReports, runProactiveSalesLeadershipPulse } from './workLeadershipService.js';

const GLOBAL_CURSOR_KEY = '__global__:org_cursor';
const DEFAULT_LEASE_MS = 5 * 60 * 1000; // 5 minutes bounded lease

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

function parseHHMM(val: string, fallbackMins: number): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec((val || '').trim());
  if (!m) return fallbackMins;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallbackMins;
  return h * 60 + min;
}

function isWorkingDate(cfg: any, dateStr: string): boolean {
  if ((cfg.holidays || []).some((h: any) => h.date === dateStr)) return false;
  const dow = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
  const workingDays: number[] = Array.isArray(cfg.workingDays) ? cfg.workingDays : [1, 2, 3, 4, 5, 6];
  return workingDays.includes(dow);
}

function findNextWorkingDay(cfg: any, afterDate: string): string {
  for (let i = 1; i <= 7; i++) {
    const d = addDaysToDateString(afterDate, i);
    if (isWorkingDate(cfg, d)) return d;
  }
  return addDaysToDateString(afterDate, 1);
}

function findPreviousWorkingDay(cfg: any, beforeDate: string): string | null {
  for (let i = 1; i <= 7; i++) {
    const d = addDaysToDateString(beforeDate, -i);
    if (isWorkingDate(cfg, d)) return d;
  }
  return null;
}

export async function acquireJobLease(
  jobName: string,
  executionKey: string,
  ownerId: string,
  leaseDurationMs = DEFAULT_LEASE_MS,
  now = new Date()
): Promise<boolean> {
  const expiresAt = new Date(now.getTime() + leaseDurationMs);

  // 1. Atomically reclaim failed or expired running leases
  const reclaimed = await JobExecutionLock.findOneAndUpdate(
    {
      executionKey,
      $or: [
        { status: 'failed' },
        { status: 'running', expiresAt: { $lte: now } },
      ],
    },
    {
      $set: {
        status: 'running',
        ownerId,
        startedAt: now,
        expiresAt,
      },
      $inc: { attempt: 1 },
    },
    { returnDocument: 'after' }
  );
  if (reclaimed) return true;

  // 2. Otherwise insert new lease (unique index prevents double-acquire of completed/active-running)
  try {
    await JobExecutionLock.create({
      jobName,
      executionKey,
      status: 'running',
      ownerId,
      attempt: 1,
      startedAt: now,
      expiresAt,
    });
    return true;
  } catch (err: any) {
    if (err?.code === 11000) return false;
    throw err;
  }
}

export async function completeJobLease(
  executionKey: string,
  ownerId: string,
  status: 'completed' | 'failed',
  result?: any,
  errorMessage?: string
) {
  await JobExecutionLock.updateOne(
    { executionKey, ownerId, status: 'running' },
    { $set: { status, completedAt: new Date(), result, errorMessage } }
  ).catch(() => undefined);
}

export async function runWorkPortalSchedulerTick(options?: {
  now?: Date;
  maxOrgsPerTick?: number;
  isRecovery?: boolean;
  ownerId?: string;
  leaseDurationMs?: number;
}) {
  const now = options?.now || new Date();
  const maxOrgs = Math.max(1, Math.min(100, options?.maxOrgsPerTick || 25));
  const isRecovery = Boolean(options?.isRecovery);
  const ownerId = options?.ownerId || `worker-${randomUUID().slice(0, 8)}`;
  const leaseDurationMs = options?.leaseDurationMs || DEFAULT_LEASE_MS;

  // Fair rotating cursor pagination across ALL organizations (no starvation for >25 orgs)
  const cursorDoc = await WorkSchedulerState.findOne({ key: GLOBAL_CURSOR_KEY }).lean();
  const cursorOid =
    cursorDoc?.cursorId && mongoose.Types.ObjectId.isValid(cursorDoc.cursorId)
      ? new mongoose.Types.ObjectId(cursorDoc.cursorId)
      : null;

  let configs = await WorkOrganizationConfig.find(cursorOid ? { _id: { $gt: cursorOid } } : {})
    .sort({ _id: 1 })
    .limit(maxOrgs)
    .lean();

  let nextCursorId: string | null = configs.length > 0 ? String(configs[configs.length - 1]._id) : null;
  if (configs.length < maxOrgs && cursorOid) {
    // Wrapped around end of collection; reset cursor and fill remaining tick capacity from start
    const remaining = maxOrgs - configs.length;
    const wrapped = await WorkOrganizationConfig.find({ _id: { $lte: cursorOid } })
      .sort({ _id: 1 })
      .limit(remaining)
      .lean();
    configs = [...configs, ...wrapped];
    nextCursorId = wrapped.length > 0 ? String(wrapped[wrapped.length - 1]._id) : null;
  }

  await WorkSchedulerState.findOneAndUpdate(
    { key: GLOBAL_CURSOR_KEY },
    {
      $setOnInsert: { jobType: 'org_cursor', targetDate: getTenantDateString('UTC', now), status: 'completed' },
      $set: { cursorId: nextCursorId, lastRunAt: now },
      $inc: { runsCount: 1 },
    },
    { upsert: true }
  );

  const summary = {
    processedOrgs: 0,
    pulsesRun: 0,
    eveningReviewsRun: 0,
    eodReportsRun: 0,
    recoveredEodReports: 0,
    skippedUnentitled: 0,
    skippedDuplicateLease: 0,
    nextCursorId,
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
      const localMins = parseHHMM(getTenantLocalTimeHHMM(tz, now), 720);
      const shiftStartMins = parseHHMM(cfg.shiftStart || '09:30', 570);
      const shiftEndMins = parseHHMM(cfg.shiftEnd || '18:30', 1110);
      const eodReviewMins = parseHHMM(cfg.eodReviewTime || cfg.shiftEnd || '18:30', 1110);
      const effectiveCutoffMins = Math.max(shiftEndMins, eodReviewMins);
      const pulseInterval = Math.max(15, Number(cfg.pulseIntervalMinutes || 120));

      // Fail-safe: overnight shifts (shiftEnd <= shiftStart) are restricted until full shift-date semantics are supported
      if (shiftEndMins <= shiftStartMins) {
        continue;
      }

      const totalShiftMinutes = Math.max(60, shiftEndMins - shiftStartMins);
      const inShift = localMins >= shiftStartMins && localMins <= shiftEndMins;
      const minutesIntoShift = inShift ? localMins - shiftStartMins : 0;

      // 1. Periodic Intraday Proactive AI Pulses (stable interval bucket IDs, morning grace & time-proportional targets)
      if (inShift && isWorkingDate(cfg, today)) {
        const bucket = Math.floor(minutesIntoShift / pulseInterval);
        const elapsedRatio = Math.min(1, Math.max(0.1, minutesIntoShift / totalShiftMinutes));
        const isMorningGrace = minutesIntoShift < 60;
        const pulseKey = `work_pulse:${agencyId}:${today}:b${bucket}`;

        if (await acquireJobLease('work_pulse', pulseKey, ownerId, leaseDurationMs, now)) {
          try {
            const res = await runProactiveSalesLeadershipPulse(agencyId, today, isRecovery, {
              elapsedRatio,
              isMorningGrace,
              bucket,
            });
            await completeJobLease(pulseKey, ownerId, 'completed', {
              threadsCreatedCount: (res as any).threadsCreatedCount || 0,
            });
            summary.pulsesRun++;
          } catch (err: any) {
            await completeJobLease(pulseKey, ownerId, 'failed', undefined, err?.message);
          }
        } else {
          summary.skippedDuplicateLease++;
        }
      }

      // 2. Recover missed previous working day's EOD report & today's missed coverage if worker slept/restarted
      const prevWorkingDay = findPreviousWorkingDay(cfg, today);
      if (prevWorkingDay) {
        const prevEodKey = `work_eod_report:${agencyId}:${prevWorkingDay}`;
        if (await acquireJobLease('work_eod_report', prevEodKey, ownerId, leaseDurationMs, now)) {
          try {
            await generateDailyLeadershipReports(agencyId, prevWorkingDay);
            await completeJobLease(prevEodKey, ownerId, 'completed', { recovered: true });
            summary.recoveredEodReports++;
          } catch (err: any) {
            await completeJobLease(prevEodKey, ownerId, 'failed', undefined, err?.message);
          }
        }
      }
      if (isWorkingDate(cfg, today) && localMins >= shiftStartMins && localMins < effectiveCutoffMins) {
        const todayCovKey = `work_evening_cov:${agencyId}:${today}`;
        if (await acquireJobLease('work_evening_cov', todayCovKey, ownerId, leaseDurationMs, now)) {
          try {
            await generateCoveragePlan(agencyId, today, 'morning_brief', true);
            await completeJobLease(todayCovKey, ownerId, 'completed', { recovered: true });
            summary.eveningReviewsRun++;
          } catch (err: any) {
            await completeJobLease(todayCovKey, ownerId, 'failed', undefined, err?.message);
          }
        }
      }

      // 3. Evening Next-Working-Day Coverage & EOD CSO->CEO Report (only after shiftEnd AND eodReviewTime cutoff)
      if (isWorkingDate(cfg, today) && localMins >= effectiveCutoffMins) {
        const nextWorkingDay = findNextWorkingDay(cfg, today);
        const covKey = `work_evening_cov:${agencyId}:${nextWorkingDay}`;
        if (await acquireJobLease('work_evening_cov', covKey, ownerId, leaseDurationMs, now)) {
          try {
            await generateCoveragePlan(agencyId, nextWorkingDay, 'evening_preview', isRecovery);
            await completeJobLease(covKey, ownerId, 'completed');
            summary.eveningReviewsRun++;
          } catch (err: any) {
            await completeJobLease(covKey, ownerId, 'failed', undefined, err?.message);
          }
        } else {
          summary.skippedDuplicateLease++;
        }

        const eodKey = `work_eod_report:${agencyId}:${today}`;
        if (await acquireJobLease('work_eod_report', eodKey, ownerId, leaseDurationMs, now)) {
          try {
            await generateDailyLeadershipReports(agencyId, today);
            await completeJobLease(eodKey, ownerId, 'completed');
            summary.eodReportsRun++;
          } catch (err: any) {
            await completeJobLease(eodKey, ownerId, 'failed', undefined, err?.message);
          }
        } else {
          summary.skippedDuplicateLease++;
        }
      }
    } catch {
      // Isolate per-tenant errors so one org never blocks others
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
