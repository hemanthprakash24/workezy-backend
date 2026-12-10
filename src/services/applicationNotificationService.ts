import { JobApplication } from '../models/JobApplication.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { Candidate } from '../models/Candidate.js';
import { User } from '../models/User.js';
import { Notification } from '../models/Notification.js';
import { NotificationDeliveryService } from './notificationDeliveryService.js';
import { BackgroundProcessingEngine } from './queueService.js';
import { MonitoringService } from './monitoringService.js';

export interface ApplicationEmailContent {
  subject: string;
  text: string;
  html: string;
  ctaUrl: string;
}

function escapeHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getFrontendBaseUrl(): string {
  const configured = process.env.FRONTEND_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  return 'https://www.workezzy.co.in';
}

export function buildNewApplicationEmail(params: {
  recruiterName: string;
  jobTitle: string;
  candidateName: string;
  appliedAt: Date;
  totalApplications: number;
  requirementId: string;
}): ApplicationEmailContent {
  const { recruiterName, jobTitle, candidateName, appliedAt, totalApplications, requirementId } = params;
  const formattedDate = new Date(appliedAt).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  });
  const ctaUrl = `${getFrontendBaseUrl()}/agency/requirements/${requirementId}?tab=applications`;
  const subject = `New Candidate Application Received – ${jobTitle}`;

  const text = [
    `Hello ${recruiterName},`,
    '',
    'A new candidate has applied for your job posting on Workezzy.',
    '',
    `Job Title: ${jobTitle}`,
    `Candidate Name: ${candidateName}`,
    `Application Date: ${formattedDate}`,
    `Total Applications: ${totalApplications}`,
    '',
    "Log in to your Workezzy dashboard to review the candidate's application and profile.",
    '',
    `View Applications: ${ctaUrl}`,
  ].join('\n');

  const html = `
<!doctype html>
<html>
  <body style="margin:0;padding:0;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border-radius:16px;border:1px solid #e2e8f0;overflow:hidden;box-shadow:0 4px 20px rgba(15,23,42,0.06);">
            <tr>
              <td style="background:linear-gradient(135deg,#0f172a 0%,#312e81 60%,#059669 100%);padding:24px 32px;">
                <span style="display:inline-block;font-size:20px;font-weight:800;letter-spacing:-0.4px;color:#ffffff;">Workezzy</span>
                <span style="display:block;font-size:12px;color:#cbd5e1;margin-top:4px;">Verified Project-Evidence Hiring Platform</span>
              </td>
            </tr>
            <tr>
              <td style="padding:32px;">
                <p style="margin:0 0 16px;font-size:15px;font-weight:600;color:#0f172a;">Hello ${escapeHtml(recruiterName)},</p>
                <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#334155;">
                  A new candidate has applied for your job posting on Workezzy.
                </p>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin-bottom:24px;">
                  <tr>
                    <td style="padding:6px 0;font-size:13px;color:#64748b;width:160px;">Job Title:</td>
                    <td style="padding:6px 0;font-size:13px;font-weight:700;color:#0f172a;">${escapeHtml(jobTitle)}</td>
                  </tr>
                  <tr>
                    <td style="padding:6px 0;font-size:13px;color:#64748b;">Candidate Name:</td>
                    <td style="padding:6px 0;font-size:13px;font-weight:700;color:#0f172a;">${escapeHtml(candidateName)}</td>
                  </tr>
                  <tr>
                    <td style="padding:6px 0;font-size:13px;color:#64748b;">Application Date:</td>
                    <td style="padding:6px 0;font-size:13px;font-weight:600;color:#0f172a;">${escapeHtml(formattedDate)}</td>
                  </tr>
                  <tr>
                    <td style="padding:6px 0;font-size:13px;color:#64748b;">Total Applications:</td>
                    <td style="padding:6px 0;font-size:13px;font-weight:700;color:#059669;">${totalApplications}</td>
                  </tr>
                </table>
                <p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#334155;">
                  Log in to your Workezzy dashboard to review the candidate's application and profile.
                </p>
                <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background:#059669;color:#ffffff;text-decoration:none;font-size:14px;font-weight:700;padding:12px 24px;border-radius:10px;">
                  View Applications
                </a>
              </td>
            </tr>
            <tr>
              <td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:16px 32px;font-size:11px;color:#64748b;">
                © 2026 Workezzy. Verified Project-Evidence Hiring Platform. To update notification settings, visit your Agency Portal.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`.trim();

  return { subject, text, html, ctaUrl };
}

async function sendWithRetry(
  fn: () => Promise<any>,
  maxAttempts: number = 3
): Promise<any> {
  let lastError: any;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastError = err;
      if (attempt < maxAttempts) {
        const delayMs = process.env.NODE_ENV === 'test' ? 10 : attempt * 750;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

export class ApplicationNotificationService {
  /**
   * Dispatches an idempotent, asynchronous application notification email to the authenticated job owner.
   * Never throws or rolls back the candidate's saved application if email delivery fails.
   */
  static async notifyRecruiterOnApplication(applicationId: string): Promise<{
    sent: boolean;
    reason?: string;
    recipientEmail?: string;
  }> {
    try {
      const application = await JobApplication.findById(applicationId).lean();
      if (!application) {
        return { sent: false, reason: 'application_not_found' };
      }

      const [requirement, candidate] = await Promise.all([
        JobRequirement.findById(application.requirementId).lean(),
        Candidate.findById(application.candidateId).select('fullName').lean(),
      ]);
      if (!requirement) {
        return { sent: false, reason: 'requirement_not_found' };
      }

      // Strictly resolve recipient from the authenticated job owner's User account (never from candidate payload)
      const jobOwner = await User.findById(requirement.createdById)
        .select('email fullName role agencyId status notificationPreferences')
        .lean();

      if (!jobOwner || !jobOwner.email || jobOwner.status === 'suspended') {
        console.warn('[AppNotification] Job owner account unavailable or missing email.', {
          applicationId,
          requirementId: requirement._id.toString(),
        });
        return { sent: false, reason: 'job_owner_unavailable' };
      }

      // Verify job owner belongs to the same agency as the requirement
      if (
        jobOwner.agencyId &&
        requirement.agencyId &&
        jobOwner.agencyId.toString() !== requirement.agencyId.toString()
      ) {
        console.error('[AppNotification] Tenant mismatch between requirement and job owner; aborted.', {
          applicationId,
          requirementId: requirement._id.toString(),
        });
        return { sent: false, reason: 'tenant_mismatch' };
      }

      const pref = jobOwner.notificationPreferences?.applicationEmails || 'immediate';
      if (pref === 'disabled') {
        return { sent: false, reason: 'notifications_disabled', recipientEmail: jobOwner.email };
      }
      if (pref === 'daily_summary') {
        return { sent: false, reason: 'deferred_to_daily_summary', recipientEmail: jobOwner.email };
      }

      const totalApplications = await JobApplication.countDocuments({ requirementId: requirement._id });
      const emailPayload = buildNewApplicationEmail({
        recruiterName: jobOwner.fullName || 'Recruiter',
        jobTitle: requirement.title,
        candidateName: candidate?.fullName || 'Candidate',
        appliedAt: application.appliedAt || new Date(),
        totalApplications,
        requirementId: requirement._id.toString(),
      });

      const executionKey = `app-notify:${application._id.toString()}`;
      const lockResult = await BackgroundProcessingEngine.executeWithLock(
        'application-email-notify',
        executionKey,
        async () => {
          const delivery = await sendWithRetry(() =>
            NotificationDeliveryService.sendEmail({
              to: jobOwner.email,
              subject: emailPayload.subject,
              text: emailPayload.text,
              html: emailPayload.html,
              purpose: 'new_application_alert',
            })
          );

          await Notification.create({
            userId: jobOwner._id,
            userRole: jobOwner.role,
            title: emailPayload.subject,
            message: `${candidate?.fullName || 'A candidate'} applied for ${requirement.title}.`,
            type: 'info',
            metadata: {
              applicationId: application._id.toString(),
              requirementId: requirement._id.toString(),
              provider: delivery.provider,
            },
          });

          console.log('[AppNotification] Delivered new application alert', {
            applicationId: application._id.toString(),
            requirementId: requirement._id.toString(),
            recipientUserId: jobOwner._id.toString(),
            provider: delivery.provider,
          });

          return delivery;
        }
      );

      if (!lockResult.executed) {
        if (lockResult.skippedReason) {
          return { sent: false, reason: lockResult.skippedReason, recipientEmail: jobOwner.email };
        }
        MonitoringService.recordHttp5xx({
          method: 'QUEUE',
          path: 'application-email-notify',
          name: 'EmailDeliveryFailed',
        });
        console.error('[AppNotification] Failed to send application email after retries', {
          applicationId,
          error: lockResult.error,
        });
        return { sent: false, reason: lockResult.error || 'delivery_failed', recipientEmail: jobOwner.email };
      }

      return { sent: true, recipientEmail: jobOwner.email };
    } catch (err: any) {
      MonitoringService.recordHttp5xx({
        method: 'QUEUE',
        path: 'application-email-notify',
        name: err?.name || 'ApplicationNotificationError',
      });
      console.error('[AppNotification] Unexpected error during notification:', err?.message);
      return { sent: false, reason: err?.message || 'unexpected_error' };
    }
  }

  /**
   * Queues asynchronous application notification without blocking the HTTP response.
   */
  static enqueueApplicationNotification(applicationId: string): void {
    setImmediate(() => {
      void this.notifyRecruiterOnApplication(applicationId);
    });
  }

  /**
   * Sends daily application summary emails to recruiters with 'daily_summary' preference enabled.
   */
  static async sendDailyApplicationSummaries(referenceDate: Date = new Date()): Promise<{
    processedRecruiters: number;
    emailsSent: number;
  }> {
    const recruiters = await User.find({
      'notificationPreferences.applicationEmails': 'daily_summary',
      status: 'active',
    })
      .select('email fullName role agencyId')
      .lean();

    const since = new Date(referenceDate.getTime() - 24 * 60 * 60 * 1000);
    const dayKey = referenceDate.toISOString().slice(0, 10);
    let emailsSent = 0;

    for (const recruiter of recruiters) {
      const ownedReqs = await JobRequirement.find({
        createdById: recruiter._id,
        ...(recruiter.agencyId ? { agencyId: recruiter.agencyId } : {}),
      })
        .select('_id title')
        .lean();

      if (ownedReqs.length === 0) continue;

      const reqIds = ownedReqs.map((r) => r._id);
      const recentApps = await JobApplication.find({
        requirementId: { $in: reqIds },
        appliedAt: { $gte: since, $lte: referenceDate },
      })
        .select('requirementId')
        .lean();

      if (recentApps.length === 0) continue;

      const countsByReq = new Map<string, number>();
      for (const app of recentApps) {
        const rid = app.requirementId.toString();
        countsByReq.set(rid, (countsByReq.get(rid) || 0) + 1);
      }

      const lines = ownedReqs
        .filter((r) => (countsByReq.get(r._id.toString()) || 0) > 0)
        .map((r) => `- ${r.title}: ${countsByReq.get(r._id.toString())} new application(s)`);

      const executionKey = `daily-app-summary:${recruiter._id.toString()}:${dayKey}`;
      const lockRes = await BackgroundProcessingEngine.executeWithLock(
        'daily-application-summary',
        executionKey,
        async () => {
          const dashboardUrl = `${getFrontendBaseUrl()}/agency`;
          const text = [
            `Hello ${recruiter.fullName || 'Recruiter'},`,
            '',
            `Here is your daily Workezzy application summary (${recentApps.length} total new applications in the last 24 hours):`,
            '',
            ...lines,
            '',
            `Log in to your Workezzy dashboard to review applicants: ${dashboardUrl}`,
          ].join('\n');

          await sendWithRetry(() =>
            NotificationDeliveryService.sendEmail({
              to: recruiter.email,
              subject: `Workezzy Daily Application Summary – ${recentApps.length} New Application(s)`,
              text,
              purpose: 'daily_application_summary',
            })
          );
          return true;
        }
      );

      if (lockRes.executed) {
        emailsSent++;
      }
    }

    return { processedRecruiters: recruiters.length, emailsSent };
  }

  /**
   * Every 7 days, sends each recruiter a status digest for candidates they marked as 'offered',
   * reporting when each offered candidate was last active and whether they are still active.
   */
  static async sendWeeklyOfferedCandidatesDigests(referenceDate: Date = new Date()): Promise<{
    recruitersNotified: number;
    offeredCandidatesIncluded: number;
  }> {
    const sevenDaysAgo = new Date(referenceDate.getTime() - 7 * 24 * 60 * 60 * 1000);
    const digestFilter = {
      $or: [
        { lastOfferedDigestSentAt: { $exists: false } },
        { lastOfferedDigestSentAt: null },
        { lastOfferedDigestSentAt: { $lte: sevenDaysAgo } },
      ],
    };

    const [offeredMatches, offeredApps] = await Promise.all([
      CandidateMatch.find({ recruiterStatus: 'offered', ...digestFilter })
        .select('_id requirementId candidateId offeredAt')
        .lean(),
      JobApplication.find({ status: 'offered', ...digestFilter })
        .select('_id requirementId candidateId offeredAt')
        .lean(),
    ]);

    if (offeredMatches.length === 0 && offeredApps.length === 0) {
      return { recruitersNotified: 0, offeredCandidatesIncluded: 0 };
    }

    const reqIds = Array.from(
      new Set([
        ...offeredMatches.map((m) => m.requirementId.toString()),
        ...offeredApps.map((a) => a.requirementId.toString()),
      ])
    );
    const candIds = Array.from(
      new Set([
        ...offeredMatches.map((m) => m.candidateId.toString()),
        ...offeredApps.map((a) => a.candidateId.toString()),
      ])
    );

    const [reqs, cands] = await Promise.all([
      JobRequirement.find({ _id: { $in: reqIds } })
        .select('_id title createdById')
        .lean(),
      Candidate.find({ _id: { $in: candIds } })
        .select('_id fullName lastActiveAt updatedAt')
        .lean(),
    ]);

    const reqMap = new Map(reqs.map((r) => [r._id.toString(), r]));
    const candMap = new Map(cands.map((c) => [c._id.toString(), c]));

    const ownerIds = Array.from(
      new Set(reqs.map((r) => r.createdById?.toString()).filter(Boolean) as string[])
    );
    const owners = await User.find({ _id: { $in: ownerIds }, status: 'active' })
      .select('_id email fullName')
      .lean();
    const ownerMap = new Map(owners.map((u) => [u._id.toString(), u]));

    type OfferedRow = {
      sourceType: 'match' | 'app';
      recordId: any;
      candidateName: string;
      jobTitle: string;
      offeredAt?: Date;
      lastActiveAt?: Date;
      isStillActive: boolean;
    };

    const byRecruiter = new Map<string, OfferedRow[]>();
    const pushItem = (sourceType: 'match' | 'app', record: any) => {
      const reqDoc = reqMap.get(record.requirementId.toString());
      if (!reqDoc?.createdById) return;
      const ownerId = reqDoc.createdById.toString();
      if (!ownerMap.has(ownerId)) return;
      const cand = candMap.get(record.candidateId.toString());
      const lastActive = cand?.lastActiveAt || cand?.updatedAt;
      const isStillActive = Boolean(
        lastActive && new Date(lastActive).getTime() >= sevenDaysAgo.getTime()
      );
      const list = byRecruiter.get(ownerId) || [];
      list.push({
        sourceType,
        recordId: record._id,
        candidateName: cand?.fullName || 'Candidate',
        jobTitle: reqDoc.title,
        offeredAt: record.offeredAt,
        lastActiveAt: lastActive,
        isStillActive,
      });
      byRecruiter.set(ownerId, list);
    };

    offeredMatches.forEach((m) => pushItem('match', m));
    offeredApps.forEach((a) => pushItem('app', a));

    let recruitersNotified = 0;
    let offeredCandidatesIncluded = 0;
    const weekKey = referenceDate.toISOString().slice(0, 10);

    for (const [ownerId, rows] of byRecruiter.entries()) {
      const owner = ownerMap.get(ownerId);
      if (!owner?.email) continue;

      const executionKey = `offered-digest:${ownerId}:${weekKey}`;
      const lockRes = await BackgroundProcessingEngine.executeWithLock(
        'weekly-offered-candidates-digest',
        executionKey,
        async () => {
          const lines = rows.map((r) => {
            const lastActiveStr = r.lastActiveAt
              ? new Date(r.lastActiveAt).toLocaleString('en-IN', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                  timeZone: 'Asia/Kolkata',
                })
              : 'No recent activity recorded';
            const statusLabel = r.isStillActive
              ? 'Still Active (opened profile in last 7 days)'
              : 'Inactive (not active in last 7 days)';
            return `- ${r.candidateName} | Role: ${r.jobTitle} | Last Active: ${lastActiveStr} | Status: ${statusLabel}`;
          });

          const text = [
            `Hello ${owner.fullName || 'Recruiter'},`,
            '',
            'Here is your 7-day Workezzy Offered Candidates Activity Report:',
            '',
            ...lines,
            '',
            `Log in to your Workezzy dashboard to review offered candidates: ${getFrontendBaseUrl()}/agency`,
          ].join('\n');

          await sendWithRetry(() =>
            NotificationDeliveryService.sendEmail({
              to: owner.email,
              subject: `Workezzy 7-Day Offered Candidates Activity Update (${rows.length})`,
              text,
              purpose: 'weekly_offered_candidates_digest',
            })
          );

          const matchIds = rows.filter((r) => r.sourceType === 'match').map((r) => r.recordId);
          const appIds = rows.filter((r) => r.sourceType === 'app').map((r) => r.recordId);
          await Promise.all([
            matchIds.length > 0
              ? CandidateMatch.updateMany(
                  { _id: { $in: matchIds } },
                  { $set: { lastOfferedDigestSentAt: referenceDate } }
                )
              : Promise.resolve(),
            appIds.length > 0
              ? JobApplication.updateMany(
                  { _id: { $in: appIds } },
                  { $set: { lastOfferedDigestSentAt: referenceDate } }
                )
              : Promise.resolve(),
          ]);

          return true;
        }
      );

      if (lockRes.executed) {
        recruitersNotified++;
        offeredCandidatesIncluded += rows.length;
      }
    }

    return { recruitersNotified, offeredCandidatesIncluded };
  }
}
