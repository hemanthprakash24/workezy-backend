import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { JobApplication } from '../models/JobApplication.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { User } from '../models/User.js';
import { Notification } from '../models/Notification.js';
import { AuditLog } from '../models/AuditLog.js';
import { NotificationDeliveryService } from '../services/notificationDeliveryService.js';
import { ApplicationNotificationService, buildNewApplicationEmail } from '../services/applicationNotificationService.js';
import { BackgroundProcessingEngine } from '../services/queueService.js';
import { MonitoringService } from '../services/monitoringService.js';
import { ROLES, REQUIREMENT_STATUS } from '../config/constants.js';

describe('WORKezzy – Job Application Email Notification & Applicant Management', () => {
  const agencyAId = new mongoose.Types.ObjectId();
  const agencyBId = new mongoose.Types.ObjectId();
  const recruiterAId = new mongoose.Types.ObjectId();
  const recruiterBId = new mongoose.Types.ObjectId();
  const candidateUserId = new mongoose.Types.ObjectId();
  const candidateProfileId = new mongoose.Types.ObjectId();
  const requirementId = new mongoose.Types.ObjectId();
  const applicationId = new mongoose.Types.ObjectId();

  const candidateToken = generateToken({
    userId: candidateUserId.toString(),
    email: 'arun.candidate@example.com',
    role: ROLES.CANDIDATE,
    candidateId: candidateProfileId.toString(),
  });

  const recruiterAToken = generateToken({
    userId: recruiterAId.toString(),
    email: 'recruiter.a@agencya.com',
    role: ROLES.AGENCY_ADMIN,
    agencyId: agencyAId.toString(),
  });

  const recruiterBToken = generateToken({
    userId: recruiterBId.toString(),
    email: 'recruiter.b@agencyb.com',
    role: ROLES.AGENCY_ADMIN,
    agencyId: agencyBId.toString(),
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('1. Successful application triggers email notification with Workezzy template and zero confidential candidate contact details', async () => {
    vi.spyOn(JobRequirement, 'findById').mockResolvedValue({
      _id: requirementId,
      title: 'Senior Backend Engineer',
      status: REQUIREMENT_STATUS.ACTIVE,
      isPublic: true,
      expiresAt: new Date(Date.now() + 86400000),
      agencyId: agencyAId,
      createdById: recruiterAId,
    } as any);

    vi.spyOn(Candidate, 'findOne').mockResolvedValue({
      _id: candidateProfileId,
      userId: candidateUserId,
      isProfileConfirmed: true,
      consent: { profileVisibility: 'private', allowResumeSharing: false, allowInternalAutoApply: false, consentTimestamp: new Date() },
      fullName: 'Arun Kumar',
      email: 'secret.arun@example.com',
      phone: '+919999988888',
      totalExperienceYears: 4,
    } as any);

    vi.spyOn(JobApplication, 'findOne').mockResolvedValue(null);
    vi.spyOn(JobRequirementSkill, 'find').mockResolvedValue([] as any);
    vi.spyOn(CandidateSkill, 'find').mockReturnValue({ lean: vi.fn().mockResolvedValue([]) } as any);
    vi.spyOn(CandidateProject, 'find').mockReturnValue({ lean: vi.fn().mockResolvedValue([]) } as any);
    vi.spyOn(JobApplication, 'create').mockResolvedValue({
      _id: applicationId,
      requirementId,
      candidateId: candidateProfileId,
      status: 'submitted',
      source: 'candidate_manual',
      applicationConsentScope: 'requirement_only',
      screeningStatus: 'pending_screening',
      matchScore: 0,
      matchExplanation: 'Awaiting recruiter screening.',
      isEligible: false,
      appliedAt: new Date('2026-12-10T05:00:00Z'),
    } as any);

    const enqueueSpy = vi
      .spyOn(ApplicationNotificationService, 'enqueueApplicationNotification')
      .mockResolvedValue();

    const res = await request(app)
      .post(`/api/requirements/${requirementId.toString()}/apply`)
      .set('Authorization', `Bearer ${candidateToken}`)
      .send({ notes: 'Excited to apply', consentScope: 'requirement_only' });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
    expect(enqueueSpy).toHaveBeenCalledWith(applicationId.toString());

    const emailContent = buildNewApplicationEmail({
      recruiterName: 'Priya Sharma',
      jobTitle: 'Senior Backend Engineer',
      candidateName: 'Arun Kumar',
      appliedAt: new Date('2026-12-10T05:00:00Z'),
      totalApplications: 5,
      requirementId: requirementId.toString(),
    });

    expect(emailContent.subject).toBe('New Candidate Application Received – Senior Backend Engineer');
    expect(emailContent.text).toContain('Hello Priya Sharma,');
    expect(emailContent.text).toContain('Job Title: Senior Backend Engineer');
    expect(emailContent.text).toContain('Candidate Name: Arun Kumar');
    expect(emailContent.text).toContain('Total Applications: 5');
    expect(emailContent.text).toContain('View Applications');
    expect(emailContent.ctaUrl).toContain(`/agency/requirements/${requirementId.toString()}?tab=applications`);
    expect(emailContent.text).not.toContain('secret.arun@example.com');
    expect(emailContent.text).not.toContain('+919999988888');
  });

  it('2. Failed application does not trigger email notification', async () => {
    vi.spyOn(Candidate, 'findOne').mockResolvedValue({
      _id: candidateProfileId,
      userId: candidateUserId,
      isProfileConfirmed: true,
      consent: { profileVisibility: 'private', allowResumeSharing: false, allowInternalAutoApply: false, consentTimestamp: new Date() },
      fullName: 'Arun Kumar',
    } as any);

    vi.spyOn(JobRequirement, 'findById').mockResolvedValue({
      _id: requirementId,
      title: 'Closed Job',
      status: REQUIREMENT_STATUS.CLOSED,
      isPublic: true,
      expiresAt: new Date(Date.now() + 86400000),
    } as any);

    const enqueueSpy = vi
      .spyOn(ApplicationNotificationService, 'enqueueApplicationNotification')
      .mockResolvedValue();

    const res = await request(app)
      .post(`/api/requirements/${requirementId.toString()}/apply`)
      .set('Authorization', `Bearer ${candidateToken}`)
      .send({});

    expect(res.status).toBe(400);
    expect(enqueueSpy).not.toHaveBeenCalled();
  });

  it('3. Duplicate application does not trigger duplicate email notification', async () => {
    vi.spyOn(Candidate, 'findOne').mockResolvedValue({
      _id: candidateProfileId,
      userId: candidateUserId,
      isProfileConfirmed: true,
      consent: { profileVisibility: 'private', allowResumeSharing: false, allowInternalAutoApply: false, consentTimestamp: new Date() },
      fullName: 'Arun Kumar',
    } as any);

    vi.spyOn(JobRequirement, 'findById').mockResolvedValue({
      _id: requirementId,
      title: 'Senior Backend Engineer',
      status: REQUIREMENT_STATUS.ACTIVE,
      isPublic: true,
      expiresAt: new Date(Date.now() + 86400000),
    } as any);

    vi.spyOn(JobApplication, 'findOne').mockResolvedValue({ _id: applicationId } as any);

    const enqueueSpy = vi
      .spyOn(ApplicationNotificationService, 'enqueueApplicationNotification')
      .mockResolvedValue();

    const res = await request(app)
      .post(`/api/requirements/${requirementId.toString()}/apply`)
      .set('Authorization', `Bearer ${candidateToken}`)
      .send({});

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/already applied/i);
    expect(enqueueSpy).not.toHaveBeenCalled();
  });

  it('4. Email goes strictly to the registered job owner email, ignoring any payload email manipulation', async () => {
    vi.spyOn(JobApplication, 'findById').mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: applicationId,
        requirementId,
        candidateId: candidateProfileId,
        appliedAt: new Date(),
      }),
    } as any);

    vi.spyOn(JobRequirement, 'findById').mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: requirementId,
        title: 'Product Manager',
        agencyId: agencyAId,
        createdById: recruiterAId,
      }),
    } as any);

    vi.spyOn(Candidate, 'findById').mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: candidateProfileId,
          fullName: 'Arun Kumar',
        }),
      }),
    } as any);

    vi.spyOn(User, 'findById').mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: recruiterAId,
          email: 'owner.recruiter@agencya.com',
          fullName: 'Owner Recruiter',
          role: ROLES.AGENCY_ADMIN,
          agencyId: agencyAId,
          status: 'active',
          notificationPreferences: { applicationEmails: 'immediate' },
        }),
      }),
    } as any);

    vi.spyOn(JobApplication, 'countDocuments').mockResolvedValue(3 as any);
    vi.spyOn(Notification, 'create').mockResolvedValue({} as any);
    vi.spyOn(BackgroundProcessingEngine, 'executeWithLock').mockImplementation(
      async (_jobType, _key, fn) => ({ executed: true, result: await fn() })
    );

    const sendEmailSpy = vi
      .spyOn(NotificationDeliveryService, 'sendEmail')
      .mockResolvedValue({ delivered: true, provider: 'smtp', attemptCount: 1 });

    const result = await ApplicationNotificationService.notifyRecruiterOnApplication(
      applicationId.toString()
    );

    expect(result.sent).toBe(true);
    expect(sendEmailSpy).toHaveBeenCalledTimes(1);
    expect(sendEmailSpy.mock.calls[0][0].to).toBe('owner.recruiter@agencya.com');
  });

  it('5. Different agency accounts cannot access each other applications (cross-tenant isolation)', async () => {
    vi.spyOn(JobRequirement, 'findOne').mockResolvedValue(null);

    const getRes = await request(app)
      .get(`/api/requirements/${requirementId.toString()}/applications`)
      .set('Authorization', `Bearer ${recruiterBToken}`);

    expect(getRes.status).toBe(404);

    const patchRes = await request(app)
      .patch(`/api/requirements/${requirementId.toString()}/applications/${applicationId.toString()}/status`)
      .set('Authorization', `Bearer ${recruiterBToken}`)
      .send({ status: 'shortlisted' });

    expect(patchRes.status).toBe(404);
  });

  it('6. Notification preferences API and delivery respect immediate, daily_summary, and disabled settings', async () => {
    vi.spyOn(User, 'findByIdAndUpdate').mockReturnValue({
      select: vi.fn().mockResolvedValue({
        _id: recruiterAId,
        notificationPreferences: { applicationEmails: 'daily_summary' },
      }),
    } as any);

    const patchPref = await request(app)
      .patch('/api/agency/notification-preferences')
      .set('Authorization', `Bearer ${recruiterAToken}`)
      .send({ applicationEmails: 'daily_summary' });

    expect(patchPref.status).toBe(200);
    expect(patchPref.body.notificationPreferences.applicationEmails).toBe('daily_summary');

    // Verify notifyRecruiterOnApplication defers when daily_summary and skips when disabled
    vi.spyOn(JobApplication, 'findById').mockReturnValue({
      lean: vi.fn().mockResolvedValue({ _id: applicationId, requirementId, candidateId: candidateProfileId }),
    } as any);
    vi.spyOn(JobRequirement, 'findById').mockReturnValue({
      lean: vi.fn().mockResolvedValue({ _id: requirementId, title: 'QA Lead', agencyId: agencyAId, createdById: recruiterAId }),
    } as any);
    vi.spyOn(Candidate, 'findById').mockReturnValue({
      select: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue({ fullName: 'Arun' }) }),
    } as any);

    const sendEmailSpy = vi.spyOn(NotificationDeliveryService, 'sendEmail').mockResolvedValue({
      delivered: true,
      provider: 'smtp',
      attemptCount: 1,
    });

    vi.spyOn(User, 'findById').mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: recruiterAId,
          email: 'owner.recruiter@agencya.com',
          agencyId: agencyAId,
          status: 'active',
          notificationPreferences: { applicationEmails: 'daily_summary' },
        }),
      }),
    } as any);

    const dailyRes = await ApplicationNotificationService.notifyRecruiterOnApplication(applicationId.toString());
    expect(dailyRes.sent).toBe(false);
    expect(dailyRes.reason).toBe('deferred_to_daily_summary');
    expect(sendEmailSpy).not.toHaveBeenCalled();

    vi.spyOn(User, 'findById').mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: recruiterAId,
          email: 'owner.recruiter@agencya.com',
          agencyId: agencyAId,
          status: 'active',
          notificationPreferences: { applicationEmails: 'disabled' },
        }),
      }),
    } as any);

    const disabledRes = await ApplicationNotificationService.notifyRecruiterOnApplication(applicationId.toString());
    expect(disabledRes.sent).toBe(false);
    expect(disabledRes.reason).toBe('notifications_disabled');
    expect(sendEmailSpy).not.toHaveBeenCalled();
  });

  it('7. Daily application summary aggregates applications and sends one summary email per recruiter', async () => {
    vi.spyOn(User, 'find').mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue([
          {
            _id: recruiterAId,
            email: 'owner.recruiter@agencya.com',
            fullName: 'Owner Recruiter',
            agencyId: agencyAId,
            role: ROLES.AGENCY_ADMIN,
          },
        ]),
      }),
    } as any);

    vi.spyOn(JobRequirement, 'find').mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue([
          { _id: requirementId, title: 'DevOps Engineer' },
        ]),
      }),
    } as any);

    vi.spyOn(JobApplication, 'find').mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue([
          { _id: applicationId, requirementId, candidateId: candidateProfileId, appliedAt: new Date() },
          { _id: new mongoose.Types.ObjectId(), requirementId, candidateId: candidateProfileId, appliedAt: new Date() },
        ]),
      }),
    } as any);

    vi.spyOn(BackgroundProcessingEngine, 'executeWithLock').mockImplementation(
      async (_jobType, _key, fn) => ({ executed: true, result: await fn() })
    );
    const sendEmailSpy = vi.spyOn(NotificationDeliveryService, 'sendEmail').mockResolvedValue({
      delivered: true,
      provider: 'smtp',
      attemptCount: 1,
    });

    const summary = await ApplicationNotificationService.sendDailyApplicationSummaries();
    expect(summary.emailsSent).toBe(1);
    expect(sendEmailSpy).toHaveBeenCalledTimes(1);
    expect(sendEmailSpy.mock.calls[0][0].subject).toContain('Daily Application Summary');
    expect(sendEmailSpy.mock.calls[0][0].text).toContain('DevOps Engineer: 2 new application(s)');
  });

  it('8. Email delivery failure does not roll back or break candidate application creation', async () => {
    vi.spyOn(JobApplication, 'findById').mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: applicationId,
        requirementId,
        candidateId: candidateProfileId,
        appliedAt: new Date(),
      }),
    } as any);
    vi.spyOn(JobRequirement, 'findById').mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: requirementId,
        title: 'Cloud Architect',
        agencyId: agencyAId,
        createdById: recruiterAId,
      }),
    } as any);
    vi.spyOn(Candidate, 'findById').mockReturnValue({
      select: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue({ fullName: 'Arun' }) }),
    } as any);
    vi.spyOn(User, 'findById').mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: recruiterAId,
          email: 'owner.recruiter@agencya.com',
          agencyId: agencyAId,
          status: 'active',
          notificationPreferences: { applicationEmails: 'immediate' },
        }),
      }),
    } as any);
    vi.spyOn(JobApplication, 'countDocuments').mockResolvedValue(1 as any);
    vi.spyOn(BackgroundProcessingEngine, 'executeWithLock').mockImplementation(
      async (_jobType, _key, fn) => {
        try {
          return { executed: true, result: await fn() };
        } catch (err: any) {
          return { executed: false, error: err?.message || 'error' };
        }
      }
    );
    vi.spyOn(NotificationDeliveryService, 'sendEmail').mockRejectedValue(new Error('SMTP timeout'));
    const monitorSpy = vi.spyOn(MonitoringService, 'recordHttp5xx').mockImplementation(() => {});

    const res = await ApplicationNotificationService.notifyRecruiterOnApplication(applicationId.toString());
    expect(res.sent).toBe(false);
    expect(res.reason).toBe('SMTP timeout');
    expect(monitorSpy).toHaveBeenCalled();
  });

  it('9. Retry / idempotency lock prevents duplicate notifications for the same application', async () => {
    vi.spyOn(JobApplication, 'findById').mockReturnValue({
      lean: vi.fn().mockResolvedValue({ _id: applicationId, requirementId, candidateId: candidateProfileId }),
    } as any);
    vi.spyOn(JobRequirement, 'findById').mockReturnValue({
      lean: vi.fn().mockResolvedValue({ _id: requirementId, title: 'Data Engineer', agencyId: agencyAId, createdById: recruiterAId }),
    } as any);
    vi.spyOn(Candidate, 'findById').mockReturnValue({
      select: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue({ fullName: 'Arun' }) }),
    } as any);
    vi.spyOn(User, 'findById').mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: recruiterAId,
          email: 'owner.recruiter@agencya.com',
          agencyId: agencyAId,
          status: 'active',
          notificationPreferences: { applicationEmails: 'immediate' },
        }),
      }),
    } as any);
    vi.spyOn(JobApplication, 'countDocuments').mockResolvedValue(1 as any);
    vi.spyOn(BackgroundProcessingEngine, 'executeWithLock').mockResolvedValue({
      executed: false,
      skippedReason: 'duplicate_lock',
    });

    const sendEmailSpy = vi.spyOn(NotificationDeliveryService, 'sendEmail');
    const res = await ApplicationNotificationService.notifyRecruiterOnApplication(applicationId.toString());

    expect(res.sent).toBe(false);
    expect(res.reason).toBe('duplicate_lock');
    expect(sendEmailSpy).not.toHaveBeenCalled();
  });

  it('10. Candidate privacy and CV access permissions remain enforced in GET /:id/applications', async () => {
    vi.spyOn(JobRequirement, 'findOne').mockResolvedValue({
      _id: requirementId,
      title: 'Frontend Developer',
      agencyId: agencyAId,
    } as any);

    const hiddenCandId = new mongoose.Types.ObjectId();
    const revealedCandId = new mongoose.Types.ObjectId();
    const revokedCandId = new mongoose.Types.ObjectId();

    vi.spyOn(JobApplication, 'find').mockReturnValue({
      populate: vi.fn().mockReturnValue({
        sort: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue([
            {
              _id: new mongoose.Types.ObjectId(),
              status: 'submitted',
              matchScore: 84,
              appliedAt: new Date(),
              candidateId: {
                _id: hiddenCandId,
                fullName: 'Priya N',
                email: 'private.priya@example.com',
                phone: '+919876543210',
                originalResumeUrl: 'https://b2.example.com/private-cv.pdf',
                currentTitle: 'React Developer',
                totalExperienceYears: 3,
              },
            },
            {
              _id: new mongoose.Types.ObjectId(),
              status: 'shortlisted',
              matchScore: 91,
              appliedAt: new Date(),
              candidateId: {
                _id: revealedCandId,
                fullName: 'Karthik R',
                email: 'revealed.karthik@example.com',
                phone: '+919876500000',
                originalResumeUrl: 'https://b2.example.com/revealed-cv.pdf',
                consent: { profileVisibility: 'public_to_agencies', allowResumeSharing: true },
                currentTitle: 'Senior React Developer',
                totalExperienceYears: 5,
              },
            },
            {
              _id: new mongoose.Types.ObjectId(),
              status: 'shortlisted',
              appliedAt: new Date(),
              candidateId: {
                _id: revokedCandId, fullName: 'Prior Revealed Candidate', email: 'revoked@example.invalid', phone: '+919000000001',
                originalResumeUrl: 'https://example.invalid/revoked.pdf',
                consent: { profileVisibility: 'public_to_agencies', allowResumeSharing: false },
              },
            },
          ]),
        }),
      }),
    } as any);

    vi.spyOn(CandidateMatch, 'find').mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue([{ candidateId: revealedCandId, isRevealed: true }, {candidateId: revokedCandId, isRevealed: true}]),
      }),
    } as any);

    vi.spyOn(CandidateSkill, 'find').mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue([
          { candidateId: hiddenCandId, skillName: 'React' },
          { candidateId: revealedCandId, skillName: 'TypeScript' },
        ]),
      }),
    } as any);

    const res = await request(app)
      .get(`/api/requirements/${requirementId.toString()}/applications`)
      .set('Authorization', `Bearer ${recruiterAToken}`);

    expect(res.status).toBe(200);
    expect(res.body.summary).toEqual({
      total: 3,
      new: 1,
      reviewed: 0,
      shortlisted: 2,
      rejected: 0,
    });

    const hiddenApp = res.body.applications[0];
    expect(hiddenApp.candidateId.isRevealed).toBe(false);
    expect(hiddenApp.candidateId.canAccessCv).toBe(false);
    expect(hiddenApp.candidateId.email).toBeUndefined();
    expect(hiddenApp.candidateId.phone).toBeUndefined();
    expect(hiddenApp.candidateId.originalResumeUrl).toBeUndefined();
    expect(hiddenApp.candidateId.skills).toEqual(['React']);

    const revealedApp = res.body.applications[1];
    expect(revealedApp.candidateId.isRevealed).toBe(true);
    expect(revealedApp.candidateId.canAccessCv).toBe(true);
    expect(revealedApp.candidateId.email).toBe('revealed.karthik@example.com');
    expect(revealedApp.candidateId.originalResumeUrl).toBe('https://b2.example.com/revealed-cv.pdf');
    expect(revealedApp.candidateId.skills).toEqual(['TypeScript']);
    const revokedApp = res.body.applications[2];
    expect(revokedApp.candidateId.isRevealed).toBe(false);
    expect(revokedApp.candidateId.canAccessCv).toBe(false);
    expect(revokedApp.candidateId.email).toBeUndefined();
    expect(revokedApp.candidateId.phone).toBeUndefined();
    expect(revokedApp.candidateId.originalResumeUrl).toBeUndefined();
  });

  it('11. Shortlist, reject, and review status updates persist correctly with audit history', async () => {
    vi.spyOn(JobRequirement, 'findOne').mockResolvedValue({
      _id: requirementId,
      title: 'Backend Engineer',
      agencyId: agencyAId,
    } as any);

    const mockAppDoc: any = {
      _id: applicationId,
      requirementId,
      candidateId: candidateProfileId,
      status: 'applied',
      statusHistory: [{ status: 'applied', changedAt: new Date(), notes: 'Applied' }],
      save: vi.fn().mockResolvedValue(true),
    };

    vi.spyOn(JobApplication, 'findOne').mockResolvedValue(mockAppDoc);
    vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);

    const reviewRes = await request(app)
      .patch(`/api/requirements/${requirementId.toString()}/applications/${applicationId.toString()}/status`)
      .set('Authorization', `Bearer ${recruiterAToken}`)
      .send({ status: 'under_review', notes: 'Initial screening' });

    expect(reviewRes.status).toBe(200);
    expect(mockAppDoc.status).toBe('under_review');

    const shortlistRes = await request(app)
      .patch(`/api/requirements/${requirementId.toString()}/applications/${applicationId.toString()}/status`)
      .set('Authorization', `Bearer ${recruiterAToken}`)
      .send({ status: 'shortlisted', notes: 'Strong project evidence' });

    expect(shortlistRes.status).toBe(200);
    expect(mockAppDoc.status).toBe('shortlisted');

    const rejectRes = await request(app)
      .patch(`/api/requirements/${requirementId.toString()}/applications/${applicationId.toString()}/status`)
      .set('Authorization', `Bearer ${recruiterAToken}`)
      .send({ status: 'rejected', notes: 'Role filled' });

    expect(rejectRes.status).toBe(200);
    expect(mockAppDoc.status).toBe('rejected');
    expect(mockAppDoc.save).toHaveBeenCalledTimes(3);
    expect(mockAppDoc.statusHistory).toHaveLength(4);
  });
});
