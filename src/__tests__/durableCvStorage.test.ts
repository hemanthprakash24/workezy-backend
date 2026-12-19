import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { CandidateExtraction } from '../services/candidateAllowance.js';
import { JobApplication } from '../models/JobApplication.js';
import { StorageServiceFactory, IStorageService, UploadedFileResult } from '../services/storageService.js';
import { ResumeParserService } from '../services/resumeParser.js';
import { validateFileContent } from '../utils/fileValidation.js';
import { ROLES } from '../config/constants.js';

describe('P0-1: Durable CV Storage & Retrieval Validation Suite', () => {
  const candidateUserId = new mongoose.Types.ObjectId().toString();
  const candidateProfileId = new mongoose.Types.ObjectId().toString();
  const otherCandidateUserId = new mongoose.Types.ObjectId().toString();
  const otherCandidateProfileId = new mongoose.Types.ObjectId().toString();
  const superAdminUserId = new mongoose.Types.ObjectId().toString();
  const agencyAdminUserId = new mongoose.Types.ObjectId().toString();
  const agencyId = new mongoose.Types.ObjectId().toString();

  const tokenCandidate = generateToken({
    userId: candidateUserId,
    email: 'candidate@test.com',
    role: ROLES.CANDIDATE,
    candidateId: candidateProfileId,
  });

  const tokenOtherCandidate = generateToken({
    userId: otherCandidateUserId,
    email: 'other@test.com',
    role: ROLES.CANDIDATE,
    candidateId: otherCandidateProfileId,
  });

  const tokenSuperAdmin = generateToken({
    userId: superAdminUserId,
    email: 'admin@workessy.com',
    role: ROLES.SUPER_ADMIN,
  });

  const tokenAgency = generateToken({
    userId: agencyAdminUserId,
    email: 'recruiter@agency.com',
    role: ROLES.AGENCY_ADMIN,
    agencyId,
  });

  // Sample buffers
  const samplePdfBuffer = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Title (Software Engineer Resume) >>\nendobj\nstream\nSenior Full Stack Developer with Java and Spring Boot experience.\nendstream\n%%EOF');
  const sampleDocxBuffer = Buffer.concat([
    Buffer.from('PK\x03\x04\x14\x00\x06\x00\x08\x00\x00\x00! \x00[Content_Types].xml'),
    Buffer.from('PK\x03\x04\x14\x00\x06\x00\x08\x00\x00\x00! \x00word/document.xml'),
    Buffer.from('word processing content here'),
  ]);
  const sampleNonDocxZip = Buffer.concat([
    Buffer.from('PK\x03\x04\x14\x00\x06\x00\x08\x00\x00\x00! \x00arbitrary_file.txt'),
    Buffer.from('arbitrary file inside zip'),
  ]);
  const sampleExeDisguisedAsPdf = Buffer.from('MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xff\xff\x00\x00Windows Executable Binary');

  let replSet: MongoMemoryReplSet | undefined;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    await mongoose.connect(replSet.getUri());
  }, 60000);

  afterAll(async () => {
    StorageServiceFactory.reset();
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    if (replSet) {
      await replSet.stop({ doCleanup: true, force: true });
    }
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    StorageServiceFactory.reset();
    if (mongoose.connection.readyState === 1) {
      await CandidateExtraction.deleteMany({});
    }

    vi.spyOn(ResumeParserService, 'parseResumeIntelligence').mockResolvedValue({
      fullName: 'Hemanth P',
      email: 'candidate@test.com',
      phone: '9876543210',
      currentTitle: 'Senior Full Stack Developer',
      totalExperienceYears: 5,
      currentCity: 'Bengaluru',
      summary: 'Experienced developer with Java and cloud storage expertise.',
      education: [],
      certifications: [],
      skills: [
        { skillName: 'Java', category: 'current_project', evidenceStrength: 'strong' },
        { skillName: 'Spring Boot', category: 'current_project', evidenceStrength: 'strong' },
      ],
      projects: [
        {
          projectName: 'Workessy SaaS',
          role: 'Full Stack Lead',
          responsibilities: ['Architecture and storage pipelines'],
          technologiesUsed: ['Java', 'Node.js', 'PostgreSQL'],
        },
      ],
    } as any);
  });

  // 1. Binary Content Validation Tests
  describe('1. File Type & Binary Signature Anti-Spoofing Validation', () => {
    it('accepts valid PDF with proper %PDF header', () => {
      const result = validateFileContent(samplePdfBuffer, 'resume.pdf', 'application/pdf');
      expect(result.isValid).toBe(true);
      expect(result.detectedType).toBe('pdf');
    });

    it('accepts valid DOCX with PK archive header', () => {
      const result = validateFileContent(sampleDocxBuffer, 'resume.docx');
      expect(result.isValid).toBe(true);
      expect(result.detectedType).toBe('docx');
    });

    it('rejects generic ZIP archive disguised as DOCX missing WordprocessingML structure', () => {
      const result = validateFileContent(sampleNonDocxZip, 'fake_resume.docx');
      expect(result.isValid).toBe(false);
      expect(result.error).toContain('Archive is missing WordprocessingML structure');
    });

    it('rejects executable disguised as PDF (MZ header named .pdf)', () => {
      const result = validateFileContent(sampleExeDisguisedAsPdf, 'resume.pdf');
      expect(result.isValid).toBe(false);
      expect(result.error).toContain('Invalid file format');
    });

    it('rejects files exceeding 10 MB limit', () => {
      const largeBuffer = Buffer.alloc(10 * 1024 * 1024 + 1024);
      const result = validateFileContent(largeBuffer, 'huge_resume.pdf');
      expect(result.isValid).toBe(false);
      expect(result.error).toContain('10 MB');
    });

    it('rejects empty (0 byte) file', () => {
      const emptyBuffer = Buffer.alloc(0);
      const result = validateFileContent(emptyBuffer, 'empty.pdf');
      expect(result.isValid).toBe(false);
      expect(result.error).toContain('empty');
    });
  });

  // 2. Upload Route Integration Tests
  describe('2. Upload Route Execution & Durable Storage Persistence', () => {
    it('successfully uploads valid PDF and stores durable reference in MongoDB', async () => {
      const candidateDoc: any = {
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        fullName: 'Hemanth P',
        email: 'candidate@test.com',
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(Candidate, 'findOne').mockResolvedValue(candidateDoc as any);
      vi.spyOn(Candidate, 'findById').mockResolvedValue(candidateDoc as any);

      // Mock Storage Service
      const mockStorage: IStorageService = {
        uploadFile: vi.fn().mockResolvedValue({
          storageType: 's3',
          storagePath: 'resumes/durable-test-key-123.pdf',
          publicOrSignedUrl: 's3://workessy-resumes/resumes/durable-test-key-123.pdf',
          fileSize: samplePdfBuffer.length,
        }),
        getDownloadUrl: vi.fn().mockResolvedValue('https://workessy-resumes.s3.ap-south-1.amazonaws.com/resumes/durable-test-key-123.pdf?signed=true'),
        getFileStreamOrPath: vi.fn().mockResolvedValue({ isLocal: false }),
        deleteFile: vi.fn().mockResolvedValue(true),
      };
      StorageServiceFactory.setStorageService(mockStorage);

      const res = await request(app)
        .post('/api/candidates/upload-resume')
        .set('Authorization', `Bearer ${tokenCandidate}`)
        .attach('resume', samplePdfBuffer, 'hemanth_resume.pdf');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(mockStorage.uploadFile).toHaveBeenCalledWith(
        expect.any(Buffer),
        'hemanth_resume.pdf',
        'application/pdf',
        'resumes'
      );
      expect(candidateDoc.internalStoragePath).toBe('resumes/durable-test-key-123.pdf');
      expect(candidateDoc.storageType).toBe('s3');
      expect(candidateDoc.originalResumeUrl).toBe(`/api/candidates/documents/${candidateProfileId}/resume`);
    });

    it('rejects unrelated resume identity before storage or replacement', async () => {
      vi.spyOn(Candidate, 'findOne').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(candidateProfileId), userId: candidateUserId,
        fullName: 'Different Owner', email: 'owner@example.invalid', internalStoragePath: 'old.pdf'
      } as any);
      const storage = vi.spyOn(StorageServiceFactory, 'getStorageService');
      const persist = vi.spyOn(ResumeParserService, 'persistCandidateProfile');
      const res = await request(app).post('/api/candidates/upload-resume')
        .set('Authorization', 'Bearer ' + tokenCandidate).attach('resume', samplePdfBuffer, 'identity.pdf');
      expect(res.status).toBe(409);
      expect(storage).not.toHaveBeenCalled();
      expect(persist).not.toHaveBeenCalled();
    });

    it('successfully uploads valid DOCX and extracts profile', async () => {
      const candidateDoc: any = {
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        fullName: 'Hemanth P',
        email: 'candidate@test.com',
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(Candidate, 'findOne').mockResolvedValue(candidateDoc as any);
      vi.spyOn(Candidate, 'findById').mockResolvedValue(candidateDoc as any);

      const mockStorage: IStorageService = {
        uploadFile: vi.fn().mockResolvedValue({
          storageType: 's3',
          storagePath: 'resumes/durable-docx-key-456.docx',
          publicOrSignedUrl: 's3://workessy-resumes/resumes/durable-docx-key-456.docx',
          fileSize: sampleDocxBuffer.length,
        }),
        getDownloadUrl: vi.fn().mockResolvedValue('https://signed-url.com'),
        getFileStreamOrPath: vi.fn().mockResolvedValue({ isLocal: false }),
        deleteFile: vi.fn().mockResolvedValue(true),
      };
      StorageServiceFactory.setStorageService(mockStorage);

      const res = await request(app)
        .post('/api/candidates/upload-resume')
        .set('Authorization', `Bearer ${tokenCandidate}`)
        .attach('resume', sampleDocxBuffer, 'sameera_resume.docx');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(mockStorage.uploadFile).toHaveBeenCalled();
      expect(candidateDoc.internalStoragePath).toBe('resumes/durable-docx-key-456.docx');
    });

    it('rejects spoofed file upload with 400 Bad Request', async () => {
      const candidateDoc: any = {
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        save: vi.fn().mockResolvedValue(true),
      };
      vi.spyOn(Candidate, 'findOne').mockResolvedValue(candidateDoc as any);

      const mockStorage: IStorageService = {
        uploadFile: vi.fn(),
        getDownloadUrl: vi.fn(),
        getFileStreamOrPath: vi.fn(),
        deleteFile: vi.fn(),
      };
      StorageServiceFactory.setStorageService(mockStorage);

      const res = await request(app)
        .post('/api/candidates/upload-resume')
        .set('Authorization', `Bearer ${tokenCandidate}`)
        .attach('resume', sampleExeDisguisedAsPdf, 'hacked.pdf');

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toContain('Invalid file format');
      // Storage upload MUST NOT be called for invalid file!
      expect(mockStorage.uploadFile).not.toHaveBeenCalled();
    });
  });

  // 3. Resume Replacement and Cleanup Tests
  describe('3. Resume Replacement & Atomic Cleanup Behavior', () => {
    it('deletes old object from storage ONLY after new upload is safely committed', async () => {
      const oldKey = 'resumes/old-resume-111.pdf';
      const newKey = 'resumes/new-resume-222.pdf';

      const candidateDoc: any = {
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        internalStoragePath: oldKey,
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(Candidate, 'findOne').mockResolvedValue(candidateDoc as any);
      vi.spyOn(Candidate, 'findById').mockResolvedValue(candidateDoc as any);

      const deleteSpy = vi.fn().mockResolvedValue(true);
      const mockStorage: IStorageService = {
        uploadFile: vi.fn().mockResolvedValue({
          storageType: 's3',
          storagePath: newKey,
          publicOrSignedUrl: `s3://workessy-resumes/${newKey}`,
          fileSize: samplePdfBuffer.length,
        }),
        getDownloadUrl: vi.fn(),
        getFileStreamOrPath: vi.fn(),
        deleteFile: deleteSpy,
      };
      StorageServiceFactory.setStorageService(mockStorage);

      const res = await request(app)
        .post('/api/candidates/upload-resume')
        .set('Authorization', `Bearer ${tokenCandidate}`)
        .attach('resume', samplePdfBuffer, 'updated_resume.pdf');

      expect(res.status).toBe(200);
      expect(candidateDoc.internalStoragePath).toBe(newKey);
      expect(deleteSpy).toHaveBeenCalledWith(oldKey);
    });

    it('preserves previous resume reference if replacement upload fails or throws', async () => {
      const originalKey = 'resumes/original-resume-keeper.pdf';

      const candidateDoc: any = {
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        internalStoragePath: originalKey,
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(Candidate, 'findOne').mockResolvedValue(candidateDoc as any);

      const deleteSpy = vi.fn();
      // Storage outage simulated
      const mockStorage: IStorageService = {
        uploadFile: vi.fn().mockRejectedValue(new Error('S3 Connection Timeout / Bucket Unreachable')),
        getDownloadUrl: vi.fn(),
        getFileStreamOrPath: vi.fn(),
        deleteFile: deleteSpy,
      };
      StorageServiceFactory.setStorageService(mockStorage);

      const res = await request(app)
        .post('/api/candidates/upload-resume')
        .set('Authorization', `Bearer ${tokenCandidate}`)
        .attach('resume', samplePdfBuffer, 'new_attempt.pdf');

      expect(res.status).toBe(500);
      // Original key MUST remain intact in candidate record
      expect(candidateDoc.internalStoragePath).toBe(originalKey);
      // Old file must NOT be deleted
      expect(deleteSpy).not.toHaveBeenCalled();
    });

    it('cleanup failure on old object does not fail the request or corrupt candidate record', async () => {
      const oldKey = 'resumes/old-resume-orphan.pdf';
      const newKey = 'resumes/new-resume-clean.pdf';

      const candidateDoc: any = {
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        internalStoragePath: oldKey,
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(Candidate, 'findOne').mockResolvedValue(candidateDoc as any);
      vi.spyOn(Candidate, 'findById').mockResolvedValue(candidateDoc as any);

      // Delete throws error, but upload succeeds
      const mockStorage: IStorageService = {
        uploadFile: vi.fn().mockResolvedValue({
          storageType: 's3',
          storagePath: newKey,
          publicOrSignedUrl: `s3://workessy-resumes/${newKey}`,
          fileSize: samplePdfBuffer.length,
        }),
        getDownloadUrl: vi.fn(),
        getFileStreamOrPath: vi.fn(),
        deleteFile: vi.fn().mockRejectedValue(new Error('S3 Access Denied on DeleteObject')),
      };
      StorageServiceFactory.setStorageService(mockStorage);

      const res = await request(app)
        .post('/api/candidates/upload-resume')
        .set('Authorization', `Bearer ${tokenCandidate}`)
        .attach('resume', samplePdfBuffer, 'resume_clean.pdf');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(candidateDoc.internalStoragePath).toBe(newKey);
    });

    it('rolls back newly uploaded storage object if database persistence fails', async () => {
      const candidateDoc: any = {
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        internalStoragePath: 'resumes/existing-safe.pdf',
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(Candidate, 'findOne').mockResolvedValue(candidateDoc as any);
      vi.spyOn(ResumeParserService, 'persistCandidateProfile').mockRejectedValue(new Error('MongoDB Connection Dropped'));

      const deleteSpy = vi.fn().mockResolvedValue(true);
      const mockStorage: IStorageService = {
        uploadFile: vi.fn().mockResolvedValue({
          storageType: 's3',
          storagePath: 'resumes/uploaded-to-be-rolled-back.pdf',
          publicOrSignedUrl: 's3://workessy-resumes/resumes/uploaded-to-be-rolled-back.pdf',
          fileSize: samplePdfBuffer.length,
        }),
        getDownloadUrl: vi.fn(),
        getFileStreamOrPath: vi.fn(),
        deleteFile: deleteSpy,
      };
      StorageServiceFactory.setStorageService(mockStorage);

      const res = await request(app)
        .post('/api/candidates/upload-resume')
        .set('Authorization', `Bearer ${tokenCandidate}`)
        .attach('resume', samplePdfBuffer, 'attempt.pdf');

      expect(res.status).toBe(500);
      // Compensating delete MUST be called for the newly uploaded file to avoid orphaned S3 objects
      expect(deleteSpy).toHaveBeenCalledWith('resumes/uploaded-to-be-rolled-back.pdf');
    });
  });

  // 4. Authorized vs Unauthorized Retrieval Tests
  describe('4. Authorized & Unauthorized Document Retrieval Security', () => {
    it('allows candidate owner to retrieve their own resume', async () => {
      const candidateDoc = {
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        internalStoragePath: 'resumes/owner-resume.pdf',
        originalFileName: 'Hemanth_Resume.pdf',
        storageType: 's3',
      };
      vi.spyOn(Candidate, 'findById').mockResolvedValue(candidateDoc as any);

      const presignedUrl = 'https://workessy-resumes.s3.ap-south-1.amazonaws.com/resumes/owner-resume.pdf?X-Amz-Signature=abc';
      const mockStorage: IStorageService = {
        uploadFile: vi.fn(),
        getDownloadUrl: vi.fn().mockResolvedValue(presignedUrl),
        getFileStreamOrPath: vi.fn(),
        deleteFile: vi.fn(),
      };
      StorageServiceFactory.setStorageService(mockStorage);

      const res = await request(app)
        .get(`/api/candidates/documents/${candidateProfileId}/resume`)
        .set('Authorization', `Bearer ${tokenCandidate}`);

      expect(res.status).toBe(302); // Redirect to secure presigned URL
      expect(res.header.location).toBe(presignedUrl);
      expect(mockStorage.getDownloadUrl).toHaveBeenCalledWith('resumes/owner-resume.pdf', 'Hemanth_Resume.pdf', 180);
    });

    it('allows Super Admin to retrieve any candidate resume', async () => {
      const candidateDoc = {
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        internalStoragePath: 'resumes/candidate-admin-audit.pdf',
        originalFileName: 'Candidate_Audit.pdf',
        storageType: 's3',
      };
      vi.spyOn(Candidate, 'findById').mockResolvedValue(candidateDoc as any);

      const presignedUrl = 'https://s3.amazonaws.com/presigned-admin';
      const mockStorage: IStorageService = {
        uploadFile: vi.fn(),
        getDownloadUrl: vi.fn().mockResolvedValue(presignedUrl),
        getFileStreamOrPath: vi.fn(),
        deleteFile: vi.fn(),
      };
      StorageServiceFactory.setStorageService(mockStorage);

      const res = await request(app)
        .get(`/api/candidates/documents/${candidateProfileId}/resume`)
        .set('Authorization', `Bearer ${tokenSuperAdmin}`);

      expect(res.status).toBe(302);
      expect(res.header.location).toBe(presignedUrl);
    });

    it('rejects another candidate attempting to access a different candidate resume (403 Forbidden)', async () => {
      const candidateDoc = {
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        internalStoragePath: 'resumes/private-candidate.pdf',
      };
      vi.spyOn(Candidate, 'findById').mockResolvedValue(candidateDoc as any);

      const res = await request(app)
        .get(`/api/candidates/documents/${candidateProfileId}/resume`)
        .set('Authorization', `Bearer ${tokenOtherCandidate}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toContain('Forbidden');
    });

    it('rejects unauthenticated request with 401 Unauthorized', async () => {
      const res = await request(app)
        .get(`/api/candidates/documents/${candidateProfileId}/resume`);

      expect(res.status).toBe(401);
    });

    it('rejects unrevealed agency recruiter without reveal or application (403 Forbidden)', async () => {
      const candidateDoc = {
        _id: new mongoose.Types.ObjectId(candidateProfileId),
        userId: new mongoose.Types.ObjectId(candidateUserId),
        internalStoragePath: 'resumes/unrevealed.pdf',
      };
      vi.spyOn(Candidate, 'findById').mockResolvedValue(candidateDoc as any);
      vi.spyOn(CandidateMatch, 'findOne').mockResolvedValue(null);
      vi.spyOn(JobApplication, 'findOne').mockResolvedValue(null);

      const res = await request(app)
        .get(`/api/candidates/documents/${candidateProfileId}/resume?requirementId=req123`)
        .set('Authorization', `Bearer ${tokenAgency}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toContain('Forbidden');
    });
  });

  // 5. Production Storage Configuration & Safety Guards
  describe('5. Production Storage Configuration & Safety Guards', () => {
    const originalEnv = { ...process.env };

    afterEach(() => {
      process.env = { ...originalEnv };
      StorageServiceFactory.reset();
    });

    it('throws fatal error in production if STORAGE_TYPE is not S3 and S3 credentials are missing', () => {
      StorageServiceFactory.reset();
      process.env.NODE_ENV = 'production';
      delete process.env.STORAGE_TYPE;
      delete process.env.AWS_ACCESS_KEY_ID;
      delete process.env.AWS_SECRET_ACCESS_KEY;
      delete process.env.AWS_S3_BUCKET;
      delete process.env.PERSISTENT_STORAGE_ALLOWED;

      expect(() => StorageServiceFactory.getStorageService()).toThrow(
        /Production environment requires durable object storage/
      );
    });

    it('throws fatal error if STORAGE_TYPE=s3 but required AWS credentials are missing', () => {
      StorageServiceFactory.reset();
      process.env.NODE_ENV = 'production';
      process.env.STORAGE_TYPE = 's3';
      delete process.env.AWS_ACCESS_KEY_ID;
      delete process.env.AWS_SECRET_ACCESS_KEY;
      delete process.env.AWS_S3_BUCKET;
      delete process.env.AWS_ENDPOINT;

      expect(() => StorageServiceFactory.getStorageService()).toThrow(
        /STORAGE_TYPE is set to s3 but required AWS configuration/
      );
    });
  });
});
