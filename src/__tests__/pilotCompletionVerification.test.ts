import { isolatedDatabase } from './isolatedDatabase.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { JobApplication } from '../models/JobApplication.js';
import { Subscription } from '../models/Subscription.js';
import { User } from '../models/User.js';
import { Agency } from '../models/Agency.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { Payment } from '../models/Payment.js';
import { AuditLog } from '../models/AuditLog.js';
import { StorageServiceFactory, IStorageService } from '../services/storageService.js';
import { ROLES, REQUIREMENT_STATUS } from '../config/constants.js';

describe('Workessy Pilot Completion — Forensic Verification Suite', () => {
  const agencyAId = new mongoose.Types.ObjectId();
  const agencyBId = new mongoose.Types.ObjectId();

  const recruiterAUserId = new mongoose.Types.ObjectId();
  const recruiterBUserId = new mongoose.Types.ObjectId();
  const superAdminUserId = new mongoose.Types.ObjectId();
  let candidateUserId = new mongoose.Types.ObjectId();

  const tokenRecruiterA = generateToken({
    userId: recruiterAUserId.toString(),
    email: 'recruiterA@agencya.com',
    role: ROLES.RECRUITER,
    agencyId: agencyAId.toString(),
  });

  const tokenRecruiterB = generateToken({
    userId: recruiterBUserId.toString(),
    email: 'recruiterB@agencyb.com',
    role: ROLES.RECRUITER,
    agencyId: agencyBId.toString(),
  });

  const tokenSuperAdmin = generateToken({
    userId: superAdminUserId.toString(),
    email: 'admin@workessy.internal',
    role: ROLES.SUPER_ADMIN,
  });

  let tokenCandidate = '';

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      const uri = isolatedDatabase('workessy_test');
      await mongoose.connect(uri);
    }
    await Promise.all([
      Candidate.createCollection().catch(() => {}),
      CandidateSkill.createCollection().catch(() => {}),
      CandidateProject.createCollection().catch(() => {}),
      CandidateMatch.createCollection().catch(() => {}),
      JobApplication.createCollection().catch(() => {}),
      Subscription.createCollection().catch(() => {}),
      Payment.createCollection().catch(() => {}),
      AuditLog.createCollection().catch(() => {}),
      User.createCollection().catch(() => {}),
    ]);
  });

  // ==========================================================
  // VECTOR 1: CANDIDATE ACCOUNT DELETION RELIABILITY & STATUTORY PRESERVATION
  // ==========================================================
  describe('Vector 1: Candidate Account Deletion Reliability & Statutory Record Preservation', () => {
    let testCandidate: any;
    let mockStorage: IStorageService;

    beforeEach(async () => {
      candidateUserId = new mongoose.Types.ObjectId();
      tokenCandidate = generateToken({
        userId: candidateUserId.toString(),
        email: `candidate_${Date.now()}@pilot.com`,
        role: ROLES.CANDIDATE,
      });

      // Create user & candidate
      await User.create({
        _id: candidateUserId,
        email: `candidate_${Date.now()}@pilot.com`,
        fullName: 'Pilot Test Candidate',
        role: ROLES.CANDIDATE,
        phone: '+919876543210',
        status: 'active',
        isVerified: true,
      });

      testCandidate = await Candidate.create({
        userId: candidateUserId,
        fullName: 'Pilot Test Candidate',
        email: `candidate_${Date.now()}@pilot.com`,
        phone: '+919876543210',
        totalExperienceYears: 4,
        currentCity: 'Bangalore',
        currentTitle: 'Software Engineer',
        internalStoragePath: 'resumes/pilot-test-cv.pdf',
        storageType: 's3',
        isProfileConfirmed: true,
      });

      // Create associated child entities with valid normalizedSkillName
      await CandidateSkill.create({
        candidateId: testCandidate._id,
        skillName: 'TypeScript',
        normalizedSkillName: 'typescript',
        category: 'current_project',
        yearsExperience: 3,
        evidence: 'Built distributed APIs',
      });

      await CandidateProject.create({
        candidateId: testCandidate._id,
        projectName: 'Enterprise Platform',
        role: 'Full Stack Engineer',
        durationMonths: 24,
        isCurrent: true,
      });

      // Create financial Payment record for statutory audit
      await Payment.create({
        orderId: `order_pilot_${Date.now()}_${Math.random()}`,
        paymentId: `pay_pilot_${Date.now()}_${Math.random()}`,
        userId: candidateUserId,
        candidateId: testCandidate._id,
        itemType: 'job_assist',
        amountRupees: 200,
        gstAmountRupees: 36,
        totalAmountRupees: 236,
        status: 'paid',
        invoiceNumber: `INV-PILOT-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        metadata: {
          candidateName: 'Pilot Test Candidate',
          candidateEmail: 'candidate@pilot.com',
          candidatePhone: '+919876543210',
        },
      });

      // Mock storage
      mockStorage = {
        saveFile: vi.fn(),
        getFileUrl: vi.fn(),
        deleteFile: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(StorageServiceFactory, 'getStorageService').mockReturnValue(mockStorage);
    });

    it('safely cascades candidate deletion while anonymizing statutory tax/payment records', async () => {
      const res = await request(app)
        .delete('/api/candidates/profile')
        .set('Authorization', `Bearer ${tokenCandidate}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.storagePurged).toBe(true);

      // Verify Candidate is deleted
      const foundCandidate = await Candidate.findById(testCandidate._id);
      expect(foundCandidate).toBeNull();

      // Verify child intelligence records are cascade deleted
      const skillsCount = await CandidateSkill.countDocuments({ candidateId: testCandidate._id });
      const projectsCount = await CandidateProject.countDocuments({ candidateId: testCandidate._id });
      expect(skillsCount).toBe(0);
      expect(projectsCount).toBe(0);

      // Verify User record is anonymized and deactivated, not orphaned
      const updatedUser = await User.findById(candidateUserId);
      expect(updatedUser?.status).toBe('suspended');
      expect(updatedUser?.fullName).toBe('Anonymized Candidate');
      expect(updatedUser?.phone).toBeUndefined();
      expect(updatedUser?.passwordHash).toBeUndefined();

      // Verify Payment record is PRESERVED for statutory tax audit, but PII is anonymized
      const payments = await Payment.find({ userId: candidateUserId });
      expect(payments.length).toBe(1);
      expect(payments[0].amountRupees).toBe(200);
      expect(payments[0].gstAmountRupees).toBe(36);
      expect(payments[0].totalAmountRupees).toBe(236);
      expect(payments[0].status).toBe('paid');
      expect(payments[0].metadata?.candidateName).toBe('[ANONYMIZED_UPON_DELETION]');
      expect(payments[0].metadata?.candidateEmail).toBe('[ANONYMIZED_UPON_DELETION]');

      // Verify storage deletion was called
      expect(mockStorage.deleteFile).toHaveBeenCalledWith('resumes/pilot-test-cv.pdf');

      // Verify audit log
      const audit = await AuditLog.findOne({
        entityId: testCandidate._id.toString(),
        action: 'CANDIDATE_ACCOUNT_DELETED',
      });
      expect(audit).toBeTruthy();
    });

    it('retries storage deletion 3 times and logs STORAGE_CLEANUP_FAILED audit without failing user purge', async () => {
      // Simulate persistent storage failure
      mockStorage.deleteFile = vi.fn().mockRejectedValue(new Error('S3 Transient Network Timeout'));

      const res = await request(app)
        .delete('/api/candidates/profile')
        .set('Authorization', `Bearer ${tokenCandidate}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.storagePurged).toBe(false);

      // Verify retried 3 times
      expect(mockStorage.deleteFile).toHaveBeenCalledTimes(3);

      // Verify STORAGE_CLEANUP_FAILED audit log recorded
      const failureAudit = await AuditLog.findOne({
        entityId: testCandidate._id.toString(),
        action: 'STORAGE_CLEANUP_FAILED',
      });
      expect(failureAudit).toBeTruthy();
      expect(failureAudit?.details?.attempts).toBe(3);
      expect(failureAudit?.details?.error).toContain('S3 Transient Network Timeout');

      // DB purge should still be completely clean
      const foundCandidate = await Candidate.findById(testCandidate._id);
      expect(foundCandidate).toBeNull();
    });

    it('hides confidential recruiter notes from candidate application view', async () => {
      // Create requirement and application
      const reqDoc = await JobRequirement.create({
        agencyId: agencyAId,
        clientId: new mongoose.Types.ObjectId(),
        createdById: recruiterAUserId,
        title: 'Backend Engineer',
        description: 'Comprehensive backend engineering opening',
        minExperienceYears: 2,
        maxExperienceYears: 5,
        targetSalaryLPA: 18,
        location: 'Bangalore',
        remotePolicy: 'hybrid',
        openingsCount: 2,
        status: REQUIREMENT_STATUS.ACTIVE,
      });

      await JobApplication.create({
        requirementId: reqDoc._id,
        candidateId: testCandidate._id,
        source: 'candidate_manual',
        status: 'under_review',
        matchScore: 88,
        matchExplanation: 'Strong TypeScript skills',
        notes: 'CONFIDENTIAL: Internal recruiter note: salary negotiation required',
      });

      const res = await request(app)
        .get('/api/candidates/applications')
        .set('Authorization', `Bearer ${tokenCandidate}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.applications.length).toBe(1);
      // Confidential notes must be excluded
      expect(res.body.applications[0].notes).toBeUndefined();
      expect(res.body.applications[0].status).toBe('under_review');
    });
  });

  // ==========================================================
  // VECTOR 2: AGENCY APPLICATION STATUS MANAGEMENT & TENANT ISOLATION
  // ==========================================================
  describe('Vector 2: Agency Application Status Management & Multi-Tenant Isolation', () => {
    let reqA: any;
    let reqB: any;
    let candidateForStatus: any;
    let applicationA: any;

    beforeEach(async () => {
      candidateForStatus = await Candidate.create({
        userId: new mongoose.Types.ObjectId(),
        fullName: 'Applicant Candidate',
        email: `applicant_${Date.now()}@test.com`,
        phone: '+919999888877',
        totalExperienceYears: 5,
        currentCity: 'Hyderabad',
        currentTitle: 'Lead Developer',
      });

      reqA = await JobRequirement.create({
        agencyId: agencyAId,
        clientId: new mongoose.Types.ObjectId(),
        createdById: recruiterAUserId,
        title: 'Senior Node Developer (Agency A)',
        description: 'Lead Node.js systems',
        minExperienceYears: 4,
        maxExperienceYears: 8,
        targetSalaryLPA: 25,
        location: 'Hyderabad',
        remotePolicy: 'remote',
        openingsCount: 1,
        status: REQUIREMENT_STATUS.ACTIVE,
      });

      reqB = await JobRequirement.create({
        agencyId: agencyBId,
        clientId: new mongoose.Types.ObjectId(),
        createdById: recruiterBUserId,
        title: 'Python Architect (Agency B)',
        description: 'Design distributed Python microservices',
        minExperienceYears: 6,
        maxExperienceYears: 10,
        targetSalaryLPA: 35,
        location: 'Pune',
        remotePolicy: 'onsite',
        openingsCount: 1,
        status: REQUIREMENT_STATUS.ACTIVE,
      });

      applicationA = await JobApplication.create({
        requirementId: reqA._id,
        candidateId: candidateForStatus._id,
        source: 'job_assist_auto',
        status: 'submitted',
        matchScore: 92,
        matchExplanation: 'Excellent alignment with architecture requirements',
      });
    });

    it('allows agency recruiter to transition status and records statusHistory audit trail', async () => {
      const res = await request(app)
        .patch(`/api/requirements/${reqA._id}/applications/${applicationA._id}/status`)
        .set('Authorization', `Bearer ${tokenRecruiterA}`)
        .send({
          status: 'shortlisted',
          notes: 'Candidate cleared technical vetting round',
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.application.status).toBe('shortlisted');
      expect(res.body.application.notes).toBe('Candidate cleared technical vetting round');

      // Verify statusHistory array persisted
      expect(res.body.application.statusHistory).toBeDefined();
      expect(res.body.application.statusHistory.length).toBe(1);
      expect(res.body.application.statusHistory[0].status).toBe('shortlisted');
      expect(res.body.application.statusHistory[0].changedByRole).toBe(ROLES.RECRUITER);
      expect(res.body.application.statusHistory[0].notes).toBe('Candidate cleared technical vetting round');

      // Advance to interview
      const res2 = await request(app)
        .patch(`/api/requirements/${reqA._id}/applications/${applicationA._id}/status`)
        .set('Authorization', `Bearer ${tokenRecruiterA}`)
        .send({
          status: 'interview',
          notes: 'Round 1 technical scheduled for tomorrow',
        });

      expect(res2.status).toBe(200);
      expect(res2.body.application.status).toBe('interview');
      expect(res2.body.application.statusHistory.length).toBe(2);
    });

    it('rejects cross-agency application status update (Agency B cannot modify Agency A application)', async () => {
      const res = await request(app)
        .patch(`/api/requirements/${reqA._id}/applications/${applicationA._id}/status`)
        .set('Authorization', `Bearer ${tokenRecruiterB}`) // Agency B recruiter
        .send({
          status: 'shortlisted',
        });

      // Must be 404/403: Requirement does not belong to Agency B
      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);

      // Verify status was not modified
      const appCheck = await JobApplication.findById(applicationA._id);
      expect(appCheck?.status).toBe('submitted');
    });

    it('rejects update if application ID does not belong to specified requirement', async () => {
      const res = await request(app)
        .patch(`/api/requirements/${reqB._id}/applications/${applicationA._id}/status`)
        .set('Authorization', `Bearer ${tokenRecruiterB}`)
        .send({
          status: 'interview',
        });

      expect(res.status).toBe(404);
      expect(res.body.message).toContain('not found under this requirement');
    });

    it('rejects duplicate update to the current status', async () => {
      // First advance to under_review
      await request(app)
        .patch(`/api/requirements/${reqA._id}/applications/${applicationA._id}/status`)
        .set('Authorization', `Bearer ${tokenRecruiterA}`)
        .send({ status: 'under_review' });

      // Send under_review again
      const res = await request(app)
        .patch(`/api/requirements/${reqA._id}/applications/${applicationA._id}/status`)
        .set('Authorization', `Bearer ${tokenRecruiterA}`)
        .send({
          status: 'under_review',
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain("already in 'under_review' status");
    });

    it('enforces terminal status: cannot modify application once hired', async () => {
      // First advance to hired
      await request(app)
        .patch(`/api/requirements/${reqA._id}/applications/${applicationA._id}/status`)
        .set('Authorization', `Bearer ${tokenRecruiterA}`)
        .send({ status: 'hired' });

      // Attempt to transition out of hired
      const res = await request(app)
        .patch(`/api/requirements/${reqA._id}/applications/${applicationA._id}/status`)
        .set('Authorization', `Bearer ${tokenRecruiterA}`)
        .send({ status: 'under_review' });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('reached terminal status "hired"');
    });
  });

  // ==========================================================
  // VECTOR 3: SUPER ADMIN OVERSIGHT & SECURITY VERIFICATION
  // ==========================================================
  describe('Vector 3: Super Admin Oversight & Security Verification', () => {
    it('rejects unauthenticated and non-admin requests to all 4 admin oversight routes', async () => {
      const routes = [
        '/api/admin/candidates',
        '/api/admin/requirements',
        '/api/admin/applications',
        '/api/admin/payments',
      ];

      for (const route of routes) {
        // Unauthenticated
        const unauthRes = await request(app).get(route);
        expect(unauthRes.status).toBe(401);

        // Candidate role forbidden
        const candidateRes = await request(app)
          .get(route)
          .set('Authorization', `Bearer ${tokenCandidate}`);
        expect(candidateRes.status).toBe(403);

        // Recruiter role forbidden
        const recruiterRes = await request(app)
          .get(route)
          .set('Authorization', `Bearer ${tokenRecruiterA}`);
        expect(recruiterRes.status).toBe(403);
      }
    });

    it('verifies pagination and search filtering in Super Admin candidates oversight', async () => {
      const res = await request(app)
        .get('/api/admin/candidates?page=1&limit=5&isConfirmed=true')
        .set('Authorization', `Bearer ${tokenSuperAdmin}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.page).toBe(1);
      expect(Array.isArray(res.body.candidates)).toBe(true);
      expect(res.body.candidates.length).toBeLessThanOrEqual(5);
    });

    it('verifies paid revenue summary aggregates ONLY verified paid transactions', async () => {
      // Create a paid payment and a failed payment
      const pPaid = await Payment.create({
        orderId: `order_paid_${Date.now()}_${Math.random()}`,
        paymentId: `pay_paid_${Date.now()}_${Math.random()}`,
        userId: superAdminUserId,
        itemType: 'profile_package',
        amountRupees: 999,
        gstAmountRupees: 179.82,
        totalAmountRupees: 1178.82,
        status: 'paid',
        invoiceNumber: `INV-VERIFIED-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      });

      const pFailed = await Payment.create({
        orderId: `order_failed_${Date.now()}_${Math.random()}`,
        userId: superAdminUserId,
        itemType: 'profile_package',
        amountRupees: 5000,
        gstAmountRupees: 900,
        totalAmountRupees: 5900,
        status: 'failed',
        invoiceNumber: `INV-FAILED-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      });

      const res = await request(app)
        .get('/api/admin/payments?status=paid')
        .set('Authorization', `Bearer ${tokenSuperAdmin}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.revenueSummary).toBeDefined();

      // Only paid transactions should be in the summary
      expect(res.body.revenueSummary.paidCount).toBeGreaterThanOrEqual(1);
      // All items in the list should have status paid
      res.body.payments.forEach((p: any) => {
        expect(p.status).toBe('paid');
      });
    });
  });
});
