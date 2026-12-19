import { isolatedDatabase } from './isolatedDatabase.js';
import { CandidateResumeFile } from '../models/CandidateResumeFile.js';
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
import { JobRequirement } from '../models/JobRequirement.js';
import { Payment } from '../models/Payment.js';
import { AuditLog } from '../models/AuditLog.js';
import { StorageServiceFactory, IStorageService } from '../services/storageService.js';
import { ROLES } from '../config/constants.js';

describe('P1: Candidate Right to be Forgotten & Super Admin Management Endpoints', () => {
  const candidateUserId = new mongoose.Types.ObjectId().toString();
  const candidateProfileId = new mongoose.Types.ObjectId().toString();
  const superAdminUserId = new mongoose.Types.ObjectId().toString();

  const tokenCandidate = generateToken({
    userId: candidateUserId,
    email: 'delete_me@test.com',
    role: ROLES.CANDIDATE,
    candidateId: candidateProfileId,
  });

  const tokenSuperAdmin = generateToken({
    userId: superAdminUserId,
    email: 'admin@workessy.com',
    role: ROLES.SUPER_ADMIN,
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

  describe('1. Candidate Account Deletion (DELETE /api/candidates/profile)', () => {
    it('deletes durable CV file from storage, cascade deletes skills/projects/matches, and logs audit', async () => {
      const mockCandidate = {
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        fullName: 'Hemanth ToDelete',
        internalStoragePath: 'resumes/durable-to-delete.pdf',
      };

      vi.spyOn(Candidate, 'findOne').mockResolvedValue(mockCandidate as any);
      vi.spyOn(Candidate, 'findByIdAndDelete').mockResolvedValue(mockCandidate as any);
      vi.spyOn(CandidateSkill, 'deleteMany').mockResolvedValue({ deletedCount: 5 } as any);
      vi.spyOn(CandidateResumeFile,'deleteOne').mockResolvedValue({deletedCount:1} as any);
      vi.spyOn(CandidateProject, 'deleteMany').mockResolvedValue({ deletedCount: 2 } as any);
      vi.spyOn(CandidateMatch, 'deleteMany').mockResolvedValue({ deletedCount: 10 } as any);
      vi.spyOn(JobApplication, 'deleteMany').mockResolvedValue({ deletedCount: 3 } as any);
      vi.spyOn(Subscription, 'deleteMany').mockResolvedValue({ deletedCount: 1 } as any);
      vi.spyOn(User, 'findByIdAndUpdate').mockResolvedValue({} as any);
      vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);

      const deleteStorageSpy = vi.fn().mockResolvedValue(true);
      const mockStorage: IStorageService = {
        uploadFile: vi.fn(),
        getDownloadUrl: vi.fn(),
        getFileStreamOrPath: vi.fn(),
        deleteFile: deleteStorageSpy,
      };
      StorageServiceFactory.setStorageService(mockStorage);

      const res = await request(app)
        .delete('/api/candidates/profile')
        .set('Authorization', `Bearer ${tokenCandidate}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toContain('permanently deleted');

      // Verify physical storage deletion
      expect(deleteStorageSpy).toHaveBeenCalledWith('resumes/durable-to-delete.pdf');

      // Verify database cascades
      const options=vi.mocked(CandidateSkill.deleteMany).mock.calls[0][1];
      const args=options?[options]:[];
      if(options)expect(options.session).toBeTruthy();
      expect(CandidateResumeFile.deleteOne).toHaveBeenCalledWith({candidateId:mockCandidate._id},options);
      expect(CandidateSkill.deleteMany).toHaveBeenCalledWith({ candidateId: mockCandidate._id },...args);
      expect(CandidateProject.deleteMany).toHaveBeenCalledWith({ candidateId: mockCandidate._id },...args);
      expect(Candidate.findByIdAndDelete).toHaveBeenCalledWith(mockCandidate._id,...args);
      expect(AuditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'CANDIDATE_ACCOUNT_DELETED',
          entityType: 'Candidate',
        })
      );
    });

    it('rejects unauthenticated deletion request with 401', async () => {
      const res = await request(app).delete('/api/candidates/profile');
      expect(res.status).toBe(401);
    });
  });

  describe('2. Super Admin Management Endpoints', () => {
    it('GET /api/admin/candidates lists candidates with pagination & search', async () => {
      vi.spyOn(Candidate, 'countDocuments').mockResolvedValue(1 as any);
      vi.spyOn(Candidate, 'find').mockReturnValue({
        sort: vi.fn().mockReturnThis(),
        skip: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue([
          { _id: candidateProfileId, fullName: 'Hemanth Prakash', isProfileConfirmed: true },
        ]),
      } as any);

      const res = await request(app)
        .get('/api/admin/candidates?search=Hemanth')
        .set('Authorization', `Bearer ${tokenSuperAdmin}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.total).toBe(1);
      expect(res.body.candidates.length).toBe(1);
      expect(res.body.candidates[0].fullName).toBe('Hemanth Prakash');
    });

    it('GET /api/admin/requirements lists all cross-agency requirements', async () => {
      vi.spyOn(JobRequirement, 'countDocuments').mockResolvedValue(2 as any);
      vi.spyOn(JobRequirement, 'find').mockReturnValue({
        populate: vi.fn().mockReturnThis(),
        sort: vi.fn().mockReturnThis(),
        skip: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue([
          { _id: 'req1', title: 'Lead Architect', status: 'active' },
          { _id: 'req2', title: 'React Lead', status: 'closed' },
        ]),
      } as any);

      const res = await request(app)
        .get('/api/admin/requirements?status=active')
        .set('Authorization', `Bearer ${tokenSuperAdmin}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.total).toBe(2);
      expect(res.body.requirements.length).toBe(2);
    });

    it('GET /api/admin/applications returns platform-wide candidate application log', async () => {
      vi.spyOn(JobApplication, 'countDocuments').mockResolvedValue(1 as any);
      vi.spyOn(JobApplication, 'find').mockReturnValue({
        populate: vi.fn().mockReturnThis(),
        sort: vi.fn().mockReturnThis(),
        skip: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue([
          { _id: 'app1', source: 'candidate_manual', matchScore: 92, status: 'submitted' },
        ]),
      } as any);

      const res = await request(app)
        .get('/api/admin/applications')
        .set('Authorization', `Bearer ${tokenSuperAdmin}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.applications[0].source).toBe('candidate_manual');
    });

    it('GET /api/admin/payments returns revenue summary and transaction logs', async () => {
      vi.spyOn(Payment, 'countDocuments').mockResolvedValue(3 as any);
      vi.spyOn(Payment, 'find').mockReturnValue({
        populate: vi.fn().mockReturnThis(),
        sort: vi.fn().mockReturnThis(),
        skip: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue([
          { _id: 'pay1', amountRupees: 2500, totalAmountRupees: 2950, status: 'paid', itemType: 'requirement_slots' },
        ]),
      } as any);

      vi.spyOn(Payment, 'aggregate').mockResolvedValue([
        {
          _id: null,
          totalBase: 2500,
          totalGst: 450,
          totalCollected: 2950,
          paidCount: 1,
        },
      ] as any);

      const res = await request(app)
        .get('/api/admin/payments')
        .set('Authorization', `Bearer ${tokenSuperAdmin}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.revenueSummary.totalCollected).toBe(2950);
      expect(res.body.payments.length).toBe(1);
    });

    it('rejects non-admin users with 403 Forbidden', async () => {
      const res = await request(app)
        .get('/api/admin/candidates')
        .set('Authorization', `Bearer ${tokenCandidate}`);

      expect(res.status).toBe(403);
    });
  });
});
