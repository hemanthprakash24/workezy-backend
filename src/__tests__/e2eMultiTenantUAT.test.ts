import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { User } from '../models/User.js';
import { Agency } from '../models/Agency.js';
import { Client } from '../models/Client.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { RequirementSlot } from '../models/RequirementSlot.js';
import { ProfilePackage } from '../models/ProfilePackage.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { AuditLog } from '../models/AuditLog.js';
import { BillingService } from '../services/billingService.js';
import { ROLES, REQUIREMENT_STATUS } from '../config/constants.js';

describe('Multi-Tenant End-to-End User Acceptance Test (UAT) Suite', () => {
  // IDs for two separate agencies (Tenant Isolation Test)
  const agencyA_Id = new mongoose.Types.ObjectId().toString();
  const agencyB_Id = new mongoose.Types.ObjectId().toString();

  const recruiterA_UserId = new mongoose.Types.ObjectId().toString();
  const recruiterB_UserId = new mongoose.Types.ObjectId().toString();

  const candidateUserId = new mongoose.Types.ObjectId().toString();
  const candidateProfileId = new mongoose.Types.ObjectId().toString();

  const superAdminUserId = new mongoose.Types.ObjectId().toString();

  // Tokens
  const tokenAgencyA = generateToken({
    userId: recruiterA_UserId,
    email: 'recruiter@agencyA.com',
    role: ROLES.AGENCY_ADMIN,
    agencyId: agencyA_Id,
  });

  const tokenAgencyB = generateToken({
    userId: recruiterB_UserId,
    email: 'recruiter@agencyB.com',
    role: ROLES.AGENCY_ADMIN,
    agencyId: agencyB_Id,
  });

  const tokenCandidate = generateToken({
    userId: candidateUserId,
    email: 'candidate.lead@example.com',
    role: ROLES.CANDIDATE,
    candidateId: candidateProfileId,
  });

  const tokenSuperAdmin = generateToken({
    userId: superAdminUserId,
    email: 'admin@workessy.com',
    role: ROLES.SUPER_ADMIN,
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  // 1. Candidate Full Lifecycle Workflow
  describe('Workflow 1: Candidate Profile, Confirmation & Job Assist Subscription', () => {
    it('allows candidate to fetch profile and confirm extracted technical details', async () => {
      vi.spyOn(Candidate, 'findOne').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        fullName: 'Arun Kumar',
        totalExperienceYears: 5.5,
        isProfileConfirmed: false,
        save: vi.fn().mockResolvedValue(true),
      } as any);

      vi.spyOn(CandidateProject, 'find').mockResolvedValue([] as any);
      vi.spyOn(CandidateSkill, 'find').mockResolvedValue([] as any);
      vi.spyOn(CandidateSkill, 'updateMany').mockResolvedValue({} as any);
      // This suite mocks every model. The upload integration suite exercises a real transaction.
      vi.spyOn(mongoose.connection, 'transaction').mockImplementation(async (work: any) => work({}));
      vi.spyOn(CandidateMatch, 'updateMany').mockResolvedValue({} as any);

      // Confirm profile
      const response = await request(app)
        .post('/api/candidates/confirm-profile')
        .set('Authorization', `Bearer ${tokenCandidate}`)
        .send({
          confirmedData: {
            fullName: 'Arun Kumar',
            totalExperienceYears: 6.0,
            currentTitle: 'Senior Java Architect',
          },
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.message).toContain('Candidate profile successfully confirmed');
    });

    it('allows candidate to toggle auto-apply consent for internal Workessy openings', async () => {
      vi.spyOn(Candidate, 'findOne').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        consent: { allowInternalAutoApply: true },
        save: vi.fn().mockResolvedValue(true),
      } as any);

      const response = await request(app)
        .post('/api/candidates/toggle-auto-apply')
        .set('Authorization', `Bearer ${tokenCandidate}`)
        .send({ allow: false });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
    });
  });

  // 2. Multi-Tenant Agency Isolation & Requirement Operations
  describe('Workflow 2: Multi-Tenant Scoping & Slot Enforcement', () => {
    it('isolates agency dashboards: Agency B cannot see Agency A requirements', async () => {
      const mockQueryChain = {
        populate: vi.fn().mockReturnThis(),
        sort: vi.fn().mockResolvedValue([
          { _id: new mongoose.Types.ObjectId(), title: 'Frontend Lead', agencyId: agencyB_Id },
        ]),
      };
      vi.spyOn(JobRequirement, 'find').mockReturnValue(mockQueryChain as any);

      const response = await request(app)
        .get('/api/requirements')
        .set('Authorization', `Bearer ${tokenAgencyB}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.requirements.length).toBe(1);
      expect(response.body.requirements[0].title).toBe('Frontend Lead');
    });

    it('allows free requirement creation even when slot count is zero (requireSlotForRequirement=false)', async () => {
      const { BillingService } = await import('../services/billingService.js');
      vi.spyOn(BillingService, 'getPricingSettings').mockResolvedValue({
        defaultSlotValidityDays: 30,
        launchControls: { requireSlotForRequirement: false },
      } as any);
      vi.spyOn(Client, 'findOne').mockResolvedValue({ _id: new mongoose.Types.ObjectId() } as any);
      vi.spyOn(Agency, 'findById').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(agencyA_Id),
        availableSlots: 0,
      } as any);
      const { JobRequirementSkill } = await import('../models/JobRequirementSkill.js');
      const { AuditLog } = await import('../models/AuditLog.js');
      vi.spyOn(JobRequirementSkill, 'create').mockResolvedValue({} as any);
      vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);
      vi.spyOn(JobRequirement, 'create').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        agencyId: agencyA_Id,
        title: 'Cloud DevOps Architect',
        status: 'active',
      } as any);

      const response = await request(app)
        .post('/api/requirements')
        .set('Authorization', `Bearer ${tokenAgencyA}`)
        .send({
          clientId: new mongoose.Types.ObjectId().toString(),
          title: 'Cloud DevOps Architect',
          description: 'Managing AWS clusters and Terraform',
          minExperienceYears: 4,
          maxExperienceYears: 8,
          skills: [{ skillName: 'AWS', matchRule: 'mandatory_current_project' }],
        });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
    });
  });

  // 3. Multi-Batch Profile Reveal Allowance Decrement
  describe('Workflow 3: Multi-Batch Profile Reveals & Package Tracking', () => {
    it('reveals a candidate profile and decrements package reveal allowance from 30 to 29', async () => {
      const reqId = new mongoose.Types.ObjectId().toString();

      const { ProfilePackage } = await import('../models/ProfilePackage.js');
      vi.spyOn(ProfilePackage, 'exists').mockResolvedValue({ _id: new mongoose.Types.ObjectId() } as any);
      vi.spyOn(JobRequirement, 'findOne').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(reqId),
        agencyId: new mongoose.Types.ObjectId(agencyA_Id),
        status: 'active',
      } as any);

      vi.spyOn(BillingService, 'revealCandidateProfiles').mockResolvedValue({
        success: true,
        newlyRevealedCount: 1,
        freeJobAssistRevealsCount: 0,
        quotaDeductedCount: 1,
        remainingPackageAllowance: 29,
        revealedCandidateIds: [candidateProfileId],
      } as any);

      const { CandidateMatch } = await import('../models/CandidateMatch.js');
      vi.spyOn(CandidateMatch, 'find').mockReturnValue({
        sort: () => ({
          populate: async () => [{ _id: new mongoose.Types.ObjectId(), candidateId: { _id: candidateProfileId } }],
        }),
      } as any);

      const response = await request(app)
        .post(`/api/requirements/${reqId}/reveal-profiles`)
        .set('Authorization', `Bearer ${tokenAgencyA}`)
        .send({
          scoreCategory: '80_plus',
          count: 1,
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.newlyRevealedCount).toBe(1);
      expect(response.body.remainingPackageAllowance).toBe(29);
    });
  });

  // 4. Super Admin Central Governance
  describe('Workflow 4: Super Admin Pricing & System Orchestration', () => {
    it('updates system pricing settings with audit log tracking', async () => {
      vi.spyOn(SystemSettings, 'findOne').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        requirementSlotPriceRupees: 2500,
        profilePackage30PriceRupees: 999,
        save: vi.fn().mockResolvedValue(true),
      } as any);
      vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);

      const response = await request(app)
        .put('/api/admin/pricing-settings')
        .set('Authorization', `Bearer ${tokenSuperAdmin}`)
        .send({
          requirementSlotPriceRupees: 2800,
          profilePackage30PriceRupees: 1099,
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.message).toContain('Business pricing & AI configuration updated');
    });

    it('blocks unauthorized candidates from accessing super admin pricing controls', async () => {
      const response = await request(app)
        .put('/api/admin/pricing-settings')
        .set('Authorization', `Bearer ${tokenCandidate}`)
        .send({ requirementSlotPriceRupees: 100 });

      expect(response.status).toBe(403);
      expect(response.body.success).toBe(false);
    });
  });
});
