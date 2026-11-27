import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { User } from '../models/User.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { ProfileReveal } from '../models/ProfileReveal.js';
import { JobApplication } from '../models/JobApplication.js';
import { WalletTransaction } from '../models/WalletTransaction.js';
import { Notification } from '../models/Notification.js';
import { Agency } from '../models/Agency.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { BillingService } from '../services/billingService.js';
import { MATCH_RULES, ROLES, EVIDENCE_STRENGTH } from '../config/constants.js';

describe('Forensic Audit & Production Security Validation Suite', () => {
  const agencyAId = new mongoose.Types.ObjectId().toString();
  const agencyBId = new mongoose.Types.ObjectId().toString();
  const candidateUserId = new mongoose.Types.ObjectId().toString();
  const candidateProfileId = new mongoose.Types.ObjectId().toString();

  const tokenRecruiterAgencyA = generateToken({
    userId: new mongoose.Types.ObjectId().toString(),
    email: 'recruiterA@agency.com',
    role: ROLES.AGENCY_ADMIN,
    agencyId: agencyAId,
  });

  const tokenRecruiterAgencyB = generateToken({
    userId: new mongoose.Types.ObjectId().toString(),
    email: 'recruiterB@competitor.com',
    role: ROLES.AGENCY_ADMIN,
    agencyId: agencyBId,
  });

  const tokenCandidate = generateToken({
    userId: candidateUserId,
    email: 'candidate@workessy.com',
    role: ROLES.CANDIDATE,
    candidateId: candidateProfileId,
  });

  // 1. Passwordless Dev Auth Bypass Elimination
  describe('Security Vulnerability Check: Authentication Barriers', () => {
    it('strictly rejects login attempts with empty password and empty OTP (CVE Remediation)', async () => {
      const mockUser = {
        _id: new mongoose.Types.ObjectId(),
        email: 'victim@company.com',
        passwordHash: '$2a$10$abcdefghijklmnopqrstuvwxyz1234567890',
        status: 'active',
      };
      vi.spyOn(User, 'findOne').mockResolvedValue(mockUser as any);

      const response = await request(app)
        .post('/api/auth/login')
        .send({ email: 'victim@company.com' });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.message).toContain('Valid password or OTP is required');
    });
  });

  // 2. Cross-Tenant IDOR Protection
  describe('Multi-Tenant Isolation & IDOR Defense', () => {
    it('prevents Agency B from matching or viewing requirements belonging to Agency A', async () => {
      const reqIdAgencyA = new mongoose.Types.ObjectId().toString();

      vi.spyOn(JobRequirement, 'findOne').mockImplementation((query: any) => {
        if (query._id?.toString() === reqIdAgencyA && query.agencyId?.toString() === agencyBId) {
          return Promise.resolve(null) as any;
        }
        return Promise.resolve(null) as any;
      });

      const response = await request(app)
        .post(`/api/requirements/${reqIdAgencyA}/match`)
        .set('Authorization', `Bearer ${tokenRecruiterAgencyB}`)
        .send();

      expect(response.status).toBe(404);
      expect(response.body.success).toBe(false);
      expect(response.body.message).toContain('Requirement not found or access denied');
    });

    it('prevents Agency B from purchasing packages on requirements owned by Agency A', async () => {
      const reqIdAgencyA = new mongoose.Types.ObjectId().toString();

      vi.spyOn(JobRequirement, 'findOne').mockImplementation((query: any) => {
        if (query._id?.toString() === reqIdAgencyA && query.agencyId?.toString() === agencyBId) {
          return Promise.resolve(null) as any;
        }
        return Promise.resolve(null) as any;
      });

      const response = await request(app)
        .post(`/api/requirements/${reqIdAgencyA}/purchase-package`)
        .set('Authorization', `Bearer ${tokenRecruiterAgencyB}`)
        .send({ packageType: '30_profiles' });

      expect(response.status).toBe(404);
      expect(response.body.success).toBe(false);
      expect(response.body.message).toContain('Requirement not found or access denied');
    });
  });

  // 3. Document Privacy & Access Control Gating
  describe('Resume Privacy & Direct Download Access Control', () => {
    it('rejects unauthenticated requests to candidate resume files with 401 Unauthorized', async () => {
      const response = await request(app)
        .get(`/api/candidates/documents/${candidateProfileId}/resume`);

      expect(response.status).toBe(401);
      expect(response.body.success).toBe(false);
    });

    it('rejects unauthorized recruitment agency attempts to download candidate resume without prior reveal', async () => {
      vi.spyOn(Candidate, 'findById').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        resumeFileUrl: '/uploads/resumes/secure_resume.pdf',
        internalStoragePath: 'c:/uploads/resumes/secure_resume.pdf',
      } as any);

      vi.spyOn(ProfileReveal, 'findOne').mockResolvedValue(null);
      vi.spyOn(JobApplication, 'findOne').mockResolvedValue(null);

      const response = await request(app)
        .get(`/api/candidates/documents/${candidateProfileId}/resume`)
        .set('Authorization', `Bearer ${tokenRecruiterAgencyA}`);

      expect(response.status).toBe(403);
      expect(response.body.success).toBe(false);
      expect(response.body.message).toContain('Forbidden: You do not have authorization to view or download this candidate');
    });
  });

  // 4. Requirement Slot Lifecycle & Abuse Protection
  describe('Requirement Slot Lifecycle & Slot Abuse Prevention', () => {
    it('blocks fundamental job title shifts on active requirement slots to prevent reuse abuse', async () => {
      const activeReqId = new mongoose.Types.ObjectId().toString();

      vi.spyOn(JobRequirement, 'findOne').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(activeReqId),
        agencyId: new mongoose.Types.ObjectId(agencyAId),
        title: 'Senior Java Microservices Architect',
        minExperienceYears: 5,
        maxExperienceYears: 8,
        save: vi.fn().mockResolvedValue(true),
      } as any);

      // Changing from Java Architect to React Mobile Architect has 0 shared domain words!
      const response = await request(app)
        .put(`/api/requirements/${activeReqId}`)
        .set('Authorization', `Bearer ${tokenRecruiterAgencyA}`)
        .send({
          title: 'Senior React Native Mobile Architect',
        });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.message).toContain('Fundamental role change detected');
    });

    it('blocks drastic experience range shifts (> 2 years) on active requirement slots', async () => {
      const activeReqId = new mongoose.Types.ObjectId().toString();

      vi.spyOn(JobRequirement, 'findOne').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(activeReqId),
        agencyId: new mongoose.Types.ObjectId(agencyAId),
        title: 'Senior Java Microservices Architect',
        minExperienceYears: 5,
        maxExperienceYears: 8,
        save: vi.fn().mockResolvedValue(true),
      } as any);

      // Attempting to shift experience from 5-8 down to 1-2 years
      const response = await request(app)
        .put(`/api/requirements/${activeReqId}`)
        .set('Authorization', `Bearer ${tokenRecruiterAgencyA}`)
        .send({
          minExperienceYears: 1,
        });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.message).toContain('Experience requirement changed drastically');
    });
  });

  // 5. Strict Wallet FIFO Allocation & Lot Expiry
  describe('Rupee Wallet FIFO Allocation & Lot Expiry Engine', () => {
    it('deducts funds strictly in FIFO order across credit lots and preserves newer balances', async () => {
      const agencyMockId = new mongoose.Types.ObjectId();
      const lot1 = {
        _id: new mongoose.Types.ObjectId(),
        amountRupees: 1000,
        remainingAmountRupees: 1000,
        createdAt: new Date('2026-01-01'),
        save: vi.fn().mockResolvedValue(true),
      };
      const lot2 = {
        _id: new mongoose.Types.ObjectId(),
        amountRupees: 1500,
        remainingAmountRupees: 1500,
        createdAt: new Date('2026-01-15'),
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(Agency, 'findById').mockResolvedValue({
        _id: agencyMockId,
        walletBalanceRupees: 2500,
        save: vi.fn().mockResolvedValue(true),
      } as any);

      vi.spyOn(WalletTransaction, 'find').mockReturnValue({
        sort: vi.fn().mockResolvedValue([lot1, lot2]),
      } as any);

      vi.spyOn(WalletTransaction, 'create').mockResolvedValue({} as any);

      // Deduct ₹1200: should consume all 1000 from lot1, and 200 from lot2
      const result = await BillingService.debitWallet(
        agencyMockId.toString(),
        1200,
        'Test FIFO Debit'
      );

      expect(result.newBalance).toBe(1300);
      expect(lot1.remainingAmountRupees).toBe(0);
      expect(lot2.remainingAmountRupees).toBe(1300);
    });

    it('expires ONLY the unspent remainder of lots without deducting already spent portions', async () => {
      const agencyMockId = new mongoose.Types.ObjectId();
      const expiredLot = {
        _id: new mongoose.Types.ObjectId(),
        agencyId: agencyMockId,
        lotId: 'LOT-EXP-001',
        amountRupees: 2000,
        remainingAmountRupees: 800, // 1200 was already spent!
        expiresAt: new Date(Date.now() - 1000),
        isExpired: false,
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(WalletTransaction, 'find').mockResolvedValue([expiredLot] as any);
      const mockAgency = {
        _id: agencyMockId,
        walletBalanceRupees: 3000,
        save: vi.fn().mockResolvedValue(true),
      };
      vi.spyOn(Agency, 'findById').mockResolvedValue(mockAgency as any);
      vi.spyOn(WalletTransaction, 'create').mockResolvedValue({} as any);
      vi.spyOn(Notification, 'create').mockResolvedValue({} as any);

      const result = await BillingService.expireOverdueCreditLots();

      expect(result.expiredLotsCount).toBe(1);
      expect(result.totalDeductedRupees).toBe(800); // Strictly 800 expired, never the original 2000!
      expect(mockAgency.walletBalanceRupees).toBe(2200);
      expect(expiredLot.isExpired).toBe(true);
      expect(expiredLot.remainingAmountRupees).toBe(0);
    });
  });

  // 6. Project-to-Requirement Intelligence Deterministic Rule Verification
  describe('Deterministic Matching Intelligence & Mandatory Rule Hard Cap', () => {
    it('strictly caps match score below 50% and disqualifies candidate when any Mandatory Current Project skill is missing', async () => {
      const mockRequirement: any = {
        _id: new mongoose.Types.ObjectId().toString(),
        title: 'Senior Java Microservices Architect',
        minExperienceYears: 4,
        maxExperienceYears: 8,
        openToRemote: true,
        maxSalaryLPA: 24,
        noticePeriodDaysMax: 60,
      };

      const mockCandidate: any = {
        _id: new mongoose.Types.ObjectId().toString(),
        fullName: 'Priya Sharma',
        totalExperienceYears: 6,
        currentCity: 'Bengaluru',
        preferences: {
          targetJobTitles: ['Java Developer'],
          openToRemote: true,
          expectedSalaryLPA: 20,
          noticePeriodDays: 30,
        },
      };

      const reqSkills: any = [
        {
          skillName: 'Java',
          normalizedSkillName: 'java',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, // Mandatory in current project!
          minYearsExperience: 3,
          weight: 10,
        },
        {
          skillName: 'Spring Boot',
          normalizedSkillName: 'spring boot',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          minYearsExperience: 2,
          weight: 10,
        },
      ];

      // Candidate has Java only in previous project (not current)
      vi.spyOn(CandidateSkill, 'find').mockReturnValue({
        lean: vi.fn().mockResolvedValue([
          {
            candidateId: mockCandidate._id,
            skillName: 'Java',
            normalizedSkillName: 'java',
            category: 'previous_project', // Category 2: Previous project
            evidenceStrength: EVIDENCE_STRENGTH.STRONG,
            yearsExperience: 4,
            responsibilityEvidence: ['Designed older services in Java.'],
          },
          {
            candidateId: mockCandidate._id,
            skillName: 'Spring Boot',
            normalizedSkillName: 'spring boot',
            category: 'current_project',
            evidenceStrength: EVIDENCE_STRENGTH.STRONG,
            yearsExperience: 3,
            responsibilityEvidence: ['Current project microservices.'],
          },
        ]),
      } as any);

      vi.spyOn(CandidateProject, 'find').mockReturnValue({
        lean: vi.fn().mockResolvedValue([]),
      } as any);

      const evalResult = await MatchingEngine.evaluateCandidate(mockRequirement, mockCandidate, reqSkills);

      // Section 8.4 Deterministic Rule: Mandatory skill failure caps overall score below 50% and marks disqualified
      expect(evalResult.mandatoryPassed).toBe(false);
      expect(evalResult.overallScore).toBeLessThan(50);
      expect(evalResult.scoreCategory).toBe('below_50');
      expect(evalResult.matchingExplanation).toContain('Mandatory current project experience required');
    });
  });
});
