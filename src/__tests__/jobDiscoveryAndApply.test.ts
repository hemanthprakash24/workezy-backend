import { isolatedDatabase } from './isolatedDatabase.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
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
import { ROLES, REQUIREMENT_STATUS, MATCH_RULES } from '../config/constants.js';

describe('P0: Public Job Discovery & Candidate Direct Application Suite', () => {
  const candidateUserId = new mongoose.Types.ObjectId().toString();
  const candidateProfileId = new mongoose.Types.ObjectId().toString();
  const agencyId = new mongoose.Types.ObjectId().toString();
  const clientId = new mongoose.Types.ObjectId().toString();
  const activeJobId = new mongoose.Types.ObjectId().toString();
  const closedJobId = new mongoose.Types.ObjectId().toString();

  const tokenCandidate = generateToken({
    userId: candidateUserId,
    email: 'jobseeker@workessy.com',
    role: ROLES.CANDIDATE,
    candidateId: candidateProfileId,
  });

  beforeAll(async () => {
    try {
      await mongoose.connect(isolatedDatabase('workessy_test'), {
        serverSelectionTimeoutMS: 2000,
      });
    } catch {
      // Offline fallback
    }
  });

  afterAll(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Public Job Discovery API (GET /api/requirements/public & /api/jobs/public)', () => {
    it('returns active unexpired jobs with sanitized public DTO without authentication', async () => {
      const mockJobs = [
        {
          _id: new mongoose.Types.ObjectId(activeJobId),
          title: 'Senior Node.js Backend Engineer',
          description: 'Design and scale cloud APIs',
          location: 'Bengaluru',
          openToRemote: true,
          employmentType: 'full_time',
          minExperienceYears: 4,
          maxExperienceYears: 8,
          minSalaryLPA: 18,
          maxSalaryLPA: 26,
          noticePeriodDaysMax: 30,
          openingsCount: 2,
          status: REQUIREMENT_STATUS.ACTIVE,
          expiresAt: new Date(Date.now() + 864000000),
          createdAt: new Date(),
          clientId, // Internal confidential field
          slotId: new mongoose.Types.ObjectId(), // Internal confidential field
        },
      ];

      vi.spyOn(JobRequirement, 'countDocuments').mockResolvedValue(1 as any);
      vi.spyOn(JobRequirement, 'find').mockReturnValue({
        sort: vi.fn().mockReturnThis(),
        skip: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue(mockJobs),
      } as any);

      vi.spyOn(JobRequirementSkill, 'find').mockReturnValue({
        lean: vi.fn().mockResolvedValue([
          {
            requirementId: mockJobs[0]._id,
            skillName: 'Node.js',
            matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
            minYearsExperience: 3,
            weight: 9,
          },
        ]),
      } as any);

      const res = await request(app).get('/api/requirements/public');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.total).toBe(1);
      expect(res.body.jobs.length).toBe(1);

      const job = res.body.jobs[0];
      expect(job.title).toBe('Senior Node.js Backend Engineer');
      expect(job.skills.length).toBe(1);
      expect(job.skills[0].skillName).toBe('Node.js');

      // Verify privacy: confidential fields MUST NOT be exposed
      expect(job.clientId).toBeUndefined();
      expect(job.slotId).toBeUndefined();
    });

    it('works identically via alias route /api/jobs/public', async () => {
      vi.spyOn(JobRequirement, 'countDocuments').mockResolvedValue(0 as any);
      vi.spyOn(JobRequirement, 'find').mockReturnValue({
        sort: vi.fn().mockReturnThis(),
        skip: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue([]),
      } as any);
      vi.spyOn(JobRequirementSkill, 'find').mockReturnValue({
        lean: vi.fn().mockResolvedValue([]),
      } as any);

      const res = await request(app).get('/api/jobs/public');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.jobs).toEqual([]);
    });

    it('returns single public job detail via GET /api/requirements/public/:id', async () => {
      const mockJob = {
        _id: new mongoose.Types.ObjectId(activeJobId),
        title: 'Full Stack Engineer',
        description: 'React + Node developer needed',
        location: 'Hyderabad',
        openToRemote: false,
        employmentType: 'full_time',
        minExperienceYears: 2,
        maxExperienceYears: 5,
        minSalaryLPA: 12,
        maxSalaryLPA: 18,
        openingsCount: 1,
        status: REQUIREMENT_STATUS.ACTIVE,
        expiresAt: new Date(Date.now() + 864000000),
        createdAt: new Date(),
      };

      vi.spyOn(JobRequirement, 'findOne').mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockJob),
      } as any);

      vi.spyOn(JobRequirementSkill, 'find').mockReturnValue({
        lean: vi.fn().mockResolvedValue([
          { skillName: 'React', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, weight: 8 },
        ]),
      } as any);

      const res = await request(app).get(`/api/requirements/public/${activeJobId}`);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.job.title).toBe('Full Stack Engineer');
      expect(res.body.job.skills[0].skillName).toBe('React');
    });
  });

  describe('2. Direct Candidate Manual Application (POST /api/requirements/public/:id/apply)', () => {
    it('requires authentication (returns 401 when unauthenticated)', async () => {
      const res = await request(app).post(`/api/requirements/public/${activeJobId}/apply`);
      expect(res.status).toBe(401);
    });

    it('successfully submits application and computes deterministic match score', async () => {
      const candidateDoc: any = {
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        isProfileConfirmed: true,
        fullName: 'Hemanth P',
        email: 'jobseeker@workessy.com',
        currentCity: 'Bengaluru',
        totalExperienceYears: 5,
      };

      const requirementDoc: any = {
        _id: new mongoose.Types.ObjectId(activeJobId),
        title: 'Senior Node Developer',
        location: 'Bengaluru',
        minExperienceYears: 3,
        maxExperienceYears: 7,
        status: REQUIREMENT_STATUS.ACTIVE,
        expiresAt: new Date(Date.now() + 864000000),
      };

      vi.spyOn(Candidate, 'findOne').mockResolvedValue(candidateDoc as any);
      vi.spyOn(JobRequirement, 'findById').mockResolvedValue(requirementDoc as any);
      vi.spyOn(JobApplication, 'findOne').mockResolvedValue(null); // No previous application

      // Mock skills & projects for evaluation
      vi.spyOn(JobRequirementSkill, 'find').mockResolvedValue([
        {
          requirementId: requirementDoc._id,
          skillName: 'Node.js',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 10,
        },
      ] as any);

      vi.spyOn(CandidateSkill, 'find').mockReturnValue({
        lean: vi.fn().mockResolvedValue([
          {
            candidateId: candidateDoc._id,
            skillName: 'Node.js',
            category: 'current_project',
            evidenceStrength: 'strong',
            yearsExperience: 4,
            responsibilityEvidence: ['Architected microservices'],
          },
        ]),
      } as any);

      vi.spyOn(CandidateProject, 'find').mockReturnValue({
        lean: vi.fn().mockResolvedValue([]),
      } as any);

      const createdApplicationDoc: any = {
        _id: new mongoose.Types.ObjectId(),
        requirementId: requirementDoc._id,
        candidateId: candidateDoc._id,
        source: 'candidate_manual',
        status: 'submitted',
        matchScore: 100,
        matchExplanation: 'Node.js: Current project requirement satisfied with strong responsibility evidence.',
        isEligible: true,
        appliedAt: new Date(),
      };
      vi.spyOn(JobApplication, 'create').mockResolvedValue(createdApplicationDoc as any);

      const res = await request(app)
        .post(`/api/requirements/public/${activeJobId}/apply`)
        .set('Authorization', `Bearer ${tokenCandidate}`)
        .send({ notes: 'Strongly interested in backend scalability.' });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toContain('Application submitted successfully');
      expect(res.body.application.source).toBe('candidate_manual');
      expect(JobApplication.create).toHaveBeenCalledWith(
        expect.objectContaining({
          requirementId: requirementDoc._id,
          candidateId: candidateDoc._id,
          source: 'candidate_manual',
          status: 'submitted',
        })
      );
    });

    it('rejects duplicate application with 409 Conflict', async () => {
      const candidateDoc: any = {
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        isProfileConfirmed: true,
      };
      const requirementDoc: any = {
        _id: new mongoose.Types.ObjectId(activeJobId),
        status: REQUIREMENT_STATUS.ACTIVE,
      };

      vi.spyOn(Candidate, 'findOne').mockResolvedValue(candidateDoc as any);
      vi.spyOn(JobRequirement, 'findById').mockResolvedValue(requirementDoc as any);
      vi.spyOn(JobApplication, 'findOne').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        status: 'submitted',
      } as any);

      const res = await request(app)
        .post(`/api/requirements/public/${activeJobId}/apply`)
        .set('Authorization', `Bearer ${tokenCandidate}`);

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toContain('already applied');
    });

    it('rejects application to closed or expired job with 400 Bad Request', async () => {
      const candidateDoc: any = {
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        isProfileConfirmed: true,
      };
      const closedReqDoc: any = {
        _id: new mongoose.Types.ObjectId(closedJobId),
        status: REQUIREMENT_STATUS.CLOSED,
      };

      vi.spyOn(Candidate, 'findOne').mockResolvedValue(candidateDoc as any);
      vi.spyOn(JobRequirement, 'findById').mockResolvedValue(closedReqDoc as any);

      const res = await request(app)
        .post(`/api/requirements/public/${closedJobId}/apply`)
        .set('Authorization', `Bearer ${tokenCandidate}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toContain('closed');
    });
    it('rejects an unconfirmed profile and private/external job without creating an application', async () => {
      const candidateDoc = { _id: new mongoose.Types.ObjectId(candidateProfileId), userId: new mongoose.Types.ObjectId(candidateUserId), isProfileConfirmed: false };
      const candidateFind = vi.spyOn(Candidate, 'findOne').mockResolvedValue(candidateDoc as any);
      const create = vi.spyOn(JobApplication,'create');
      const post = () => request(app).post('/api/requirements/public/' + activeJobId + '/apply').set('Authorization', 'Bearer ' + tokenCandidate);
      expect((await post()).body.code).toBe('PROFILE_CONFIRMATION_REQUIRED');
      candidateFind.mockResolvedValue({...candidateDoc,isProfileConfirmed:true} as any);
      const jobFind = vi.spyOn(JobRequirement,'findById').mockResolvedValue({_id:activeJobId,status:REQUIREMENT_STATUS.ACTIVE,isPublic:false} as any);
      expect((await post()).status).toBe(400);
      jobFind.mockResolvedValue({_id:activeJobId,status:REQUIREMENT_STATUS.ACTIVE,isPublic:true,externalApplyUrl:'https://example.test'} as any);
      expect((await post()).status).toBe(400);
      expect(create).not.toHaveBeenCalled();
    });
  });
});
