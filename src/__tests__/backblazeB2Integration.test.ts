import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'crypto';
import request from 'supertest';
import mongoose from 'mongoose';
import { HeadBucketCommand } from '@aws-sdk/client-s3';
import app from '../index.js';
import {
  StorageServiceFactory,
  BackblazeB2StorageService,
  S3StorageService,
} from '../services/storageService.js';
import { validateProductionConfig } from '../config/secrets.js';
import { generateToken } from '../utils/jwt.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { ResumeParserService } from '../services/resumeParser.js';
import { JDIntelligenceService } from '../services/jdIntelligence.js';
import { ROLES } from '../config/constants.js';

const hasLiveB2Creds = Boolean(
  process.env.RUN_LIVE_B2_TESTS === 'true' &&
  process.env.B2_BUCKET_NAME &&
  process.env.B2_KEY_ID &&
  process.env.B2_APPLICATION_KEY
);

function createSyntheticPdf(label: string, padBytes: number = 0): Buffer {
  const base = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj
4 0 obj << /Length 44 >> stream
BT /F1 12 Tf 72 720 Td (${label}) Tj ET
endstream endobj
trailer << /Root 1 0 R >>
%%EOF
`;
  const baseBuf = Buffer.from(base, 'utf8');
  if (padBytes <= 0) return baseBuf;
  const padding = Buffer.alloc(padBytes, 0x20); // trailing spaces are valid in PDF after %%EOF for size testing
  return Buffer.concat([baseBuf, padding]);
}

describe('Backblaze B2 Storage Integration & Rollback Suite', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    StorageServiceFactory.reset();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    StorageServiceFactory.reset();
    vi.restoreAllMocks();
  });

  describe('1. Provider Selection, Secrets Validation & Rollback Guards', () => {
    it('selects Backblaze B2 when STORAGE_PROVIDER=b2 and validates B2 configuration in production', () => {
      process.env.NODE_ENV = 'production';
      process.env.STORAGE_PROVIDER = 'b2';
      process.env.B2_BUCKET_NAME = 'workezzy-files';
      process.env.B2_BUCKET_ID = '4620b6a1a2f736a3a1290f19';
      process.env.B2_ENDPOINT = 'https://s3.us-east-005.backblazeb2.com';
      process.env.B2_REGION = 'us-east-005';
      process.env.B2_KEY_ID = '005_test_key_id';
      process.env.B2_APPLICATION_KEY = 'K005_test_app_key';
      process.env.JWT_SECRET = 'prod_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c';
      process.env.RAZORPAY_KEY_ID = 'rzp_live_workezzy_12345';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_live_secret_abcdef123456';
      process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_live_abcdef123456';
      process.env.MONGODB_URI = 'mongodb+srv://user:pass@cluster.mongodb.net/workessy';
      process.env.MONGODB_DB_NAME = 'workessy';
      process.env.FRONTEND_URL = 'https://app.workezzy.com';
      process.env.RESEND_API_KEY = 're_prod_key';
      process.env.EMAIL_FROM = 'no-reply@workezzy.com';

      expect(() => validateProductionConfig()).not.toThrow();
      expect(StorageServiceFactory.getActiveProvider()).toBe('b2');
      const svc = StorageServiceFactory.getStorageService();
      expect(svc).toBeInstanceOf(BackblazeB2StorageService);
    });

    it('supports instant rollback to AWS S3 via STORAGE_PROVIDER=s3 and provides legacy S3 fallback during B2 transition', () => {
      process.env.STORAGE_PROVIDER = 'b2';
      process.env.B2_BUCKET_NAME = 'workezzy-files';
      process.env.B2_KEY_ID = '005_test_key_id';
      process.env.B2_APPLICATION_KEY = 'K005_test_app_key';
      process.env.AWS_S3_BUCKET = 'legacy-aws-bucket';
      process.env.AWS_ACCESS_KEY_ID = 'AKIA_LEGACY';
      process.env.AWS_SECRET_ACCESS_KEY = 'secret_legacy';

      const fallback = StorageServiceFactory.getLegacyS3FallbackService();
      expect(fallback).toBeInstanceOf(S3StorageService);

      // Rollback to AWS S3
      StorageServiceFactory.reset();
      process.env.STORAGE_PROVIDER = 's3';
      process.env.STORAGE_TYPE = 's3';
      expect(StorageServiceFactory.getActiveProvider()).toBe('s3');
      expect(StorageServiceFactory.getStorageService()).toBeInstanceOf(S3StorageService);
    });
  });

  describe.runIf(hasLiveB2Creds)('2. Live Backblaze B2 Bucket Integration Tests (workezzy-files)', () => {
    const uploadedKeys: string[] = [];

    afterEach(async () => {
      if (uploadedKeys.length > 0 && hasLiveB2Creds) {
        const b2 = new BackblazeB2StorageService();
        while (uploadedKeys.length > 0) {
          const key = uploadedKeys.pop()!;
          await b2.deleteFile(key);
        }
      }
    });

    it('1-9 & 13: validates credentials, bucket connectivity, upload, head metadata, presigned URL download, private access block, expiration, stream OCR read, and deletion', async () => {
      const b2 = new BackblazeB2StorageService();
      const s3Client = (b2 as any).s3Client;

      // 1 & 2. Validate credentials & bucket connectivity
      const headBucket = await s3Client.send(
        new HeadBucketCommand({ Bucket: process.env.B2_BUCKET_NAME })
      );
      expect(headBucket.$metadata.httpStatusCode).toBe(200);

      // 3. Upload synthetic test PDF
      const pdfBuffer = createSyntheticPdf('Workezzy B2 Live Verification Resume');
      const expectedHash = crypto.createHash('sha256').update(pdfBuffer).digest('hex');
      const uploadRes = await b2.uploadFile(pdfBuffer, 'Synthetic_Candidate_CV.pdf', 'application/pdf', 'test-resumes');
      uploadedKeys.push(uploadRes.storagePath);

      expect(uploadRes.storageType).toBe('s3');
      expect(uploadRes.publicOrSignedUrl).toContain(`b2://${process.env.B2_BUCKET_NAME}/`);
      expect(uploadRes.fileSize).toBe(pdfBuffer.length);

      // 4. Verify uploaded object metadata & content-type
      const headObj = await b2.headObject(uploadRes.storagePath);
      expect(headObj.ContentType).toBe('application/pdf');
      expect(headObj.ContentLength).toBe(pdfBuffer.length);
      expect(headObj.Metadata?.['original-filename']).toBe('Synthetic_Candidate_CV.pdf');

      // 5 & 6. Generate presigned download URL, download & compare exact bytes
      const presignedUrl = await b2.getDownloadUrl(uploadRes.storagePath, 'Synthetic_Candidate_CV.pdf', 120);
      expect(presignedUrl).toContain(process.env.B2_BUCKET_NAME!);
      const downloadRes = await fetch(presignedUrl);
      expect(downloadRes.status).toBe(200);
      const downloadedBuf = Buffer.from(await downloadRes.arrayBuffer());
      const actualHash = crypto.createHash('sha256').update(downloadedBuf).digest('hex');
      expect(actualHash).toBe(expectedHash);

      // 7. Verify private access without authorization is blocked (401/403)
      const baseEndpoint = process.env.B2_ENDPOINT!.replace(/\/$/, '');
      const unauthUrl = `${baseEndpoint}/${process.env.B2_BUCKET_NAME}/${uploadRes.storagePath}`;
      const unauthRes = await fetch(unauthUrl);
      expect([401, 403]).toContain(unauthRes.status);

      // 8. Test presigned URL expiration (1 second expiry)
      const shortUrl = await b2.getDownloadUrl(uploadRes.storagePath, 'Synthetic_Candidate_CV.pdf', 1);
      await new Promise((r) => setTimeout(r, 2500));
      const expiredRes = await fetch(shortUrl);
      expect([401, 403]).toContain(expiredRes.status);

      // 13. Test stream retrieval (used for OCR / direct download)
      const streamResult = await b2.getFileStreamOrPath(uploadRes.storagePath);
      expect(streamResult.isLocal).toBe(false);
      expect(streamResult.stream).toBeDefined();
      const chunks: Buffer[] = [];
      for await (const chunk of streamResult.stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      expect(Buffer.concat(chunks).equals(pdfBuffer)).toBe(true);

      // 9. Test deletion & verify object is no longer accessible
      const deleted = await b2.deleteFile(uploadRes.storagePath);
      expect(deleted).toBe(true);
      await expect(b2.headObject(uploadRes.storagePath)).rejects.toThrow();
      uploadedKeys.pop();
    }, 30000);

    it('10: rejects invalid Backblaze B2 credentials', async () => {
      process.env.B2_APPLICATION_KEY = 'K005_INVALID_SECRET_KEY_FOR_TEST';
      const badB2 = new BackblazeB2StorageService();
      await expect(
        badB2.uploadFile(createSyntheticPdf('Should Fail'), 'fail.pdf', 'application/pdf', 'test-resumes')
      ).rejects.toThrow();
    }, 15000);

    it('12: supports larger document multipart upload (> 5 MB) and cleans up', async () => {
      const b2 = new BackblazeB2StorageService();
      const largeBuffer = createSyntheticPdf('Large Multipart Test PDF', 5 * 1024 * 1024 + 128 * 1024);
      const res = await b2.uploadFile(largeBuffer, 'Large_Portfolio_CV.pdf', 'application/pdf', 'test-multipart');
      uploadedKeys.push(res.storagePath);

      const head = await b2.headObject(res.storagePath);
      expect(head.ContentLength).toBe(largeBuffer.length);
      expect(head.ContentType).toBe('application/pdf');
    }, 90000);

    it('11, 14 & 15: tests unsupported file type rejection, candidate resume upload/download E2E, and recruiter JD upload/download E2E', async () => {
      process.env.STORAGE_PROVIDER = 'b2';
      StorageServiceFactory.reset();

      const candUserId = new mongoose.Types.ObjectId();
      const candId = new mongoose.Types.ObjectId();
      const candToken = generateToken({
        userId: candUserId.toString(),
        email: 'b2cand@workezzy.com',
        role: ROLES.CANDIDATE,
        candidateId: candId.toString(),
      });

      const agencyId = new mongoose.Types.ObjectId();
      const reqId = new mongoose.Types.ObjectId();
      const recruiterToken = generateToken({
        userId: new mongoose.Types.ObjectId().toString(),
        email: 'b2rec@agency.com',
        role: ROLES.RECRUITER,
        agencyId: agencyId.toString(),
      });

      // 11. Unsupported file type (.exe) rejected with 400
      const badFileRes = await request(app)
        .post('/api/candidates/upload-resume')
        .set('Authorization', `Bearer ${candToken}`)
        .attach('resume', Buffer.from('MZ_FAKE_EXECUTABLE'), 'malware.exe');
      expect(badFileRes.status).toBe(400);

      // 14. Candidate resume upload -> stored in B2 -> presigned download redirect
      const candidateRecord: any = {
        _id: candId,
        userId: candUserId,
        fullName: 'B2 Test Candidate',
        email: 'b2cand@workezzy.com',
        internalStoragePath: '',
        originalFileName: 'B2_Test_CV.pdf',
        storageType: 's3',
      };
      vi.spyOn(Candidate, 'findOne').mockResolvedValue(candidateRecord);
      vi.spyOn(ResumeParserService, 'extractRawText').mockResolvedValue('Senior Node.js Engineer with TypeScript and MongoDB');
      vi.spyOn(ResumeParserService, 'parseResumeIntelligence').mockResolvedValue({
        fullName: 'B2 Test Candidate',
        totalExperienceYears: 5,
        projects: [],
        skills: [],
      } as any);
      vi.spyOn(ResumeParserService, 'persistCandidateProfile').mockImplementation(
        async (_id, _prof, _raw, storagePath, fileName, details) => {
          candidateRecord.internalStoragePath = storagePath;
          candidateRecord.originalFileName = fileName;
          candidateRecord.storageType = details?.storageType || 's3';
        }
      );
      vi.spyOn(Candidate, 'findById').mockResolvedValue(candidateRecord);
      vi.spyOn(CandidateProject, 'find').mockResolvedValue([]);
      vi.spyOn(CandidateSkill, 'find').mockResolvedValue([]);

      const candPdf = createSyntheticPdf('Candidate B2 E2E Resume');
      const uploadRes = await request(app)
        .post('/api/candidates/upload-resume')
        .set('Authorization', `Bearer ${candToken}`)
        .attach('resume', candPdf, 'B2_Test_CV.pdf');

      expect(uploadRes.status).toBe(200);
      expect(uploadRes.body.success).toBe(true);
      expect(candidateRecord.internalStoragePath).toContain('resumes/');
      uploadedKeys.push(candidateRecord.internalStoragePath);

      const dlRedirect = await request(app)
        .get(`/api/candidates/documents/${candId}/resume`)
        .set('Authorization', `Bearer ${candToken}`);
      expect(dlRedirect.status).toBe(302);
      expect(dlRedirect.headers.location).toContain(process.env.B2_BUCKET_NAME!);

      // 15. Recruiter JD upload -> stored in B2 -> presigned JD URL retrieval
      vi.spyOn(ResumeParserService, 'extractJdTextStrict').mockResolvedValue({
        text: 'Senior Backend Engineer JD with Node.js, TypeScript, and Backblaze B2',
        extractionMethod: 'pdf_text',
      });
      vi.spyOn(JDIntelligenceService, 'analyzeJobDescription').mockResolvedValue({
        title: 'Senior Backend Engineer',
        extractedSkills: [],
      } as any);

      const jdPdf = createSyntheticPdf('Recruiter B2 E2E JD');
      const jdUploadRes = await request(app)
        .post('/api/requirements/upload-jd')
        .set('Authorization', `Bearer ${recruiterToken}`)
        .attach('jdFile', jdPdf, 'B2_Test_JD.pdf');

      expect(jdUploadRes.status).toBe(200);
      expect(jdUploadRes.body.success).toBe(true);
      expect(jdUploadRes.body.jdDocument.storageType).toBe('s3');
      uploadedKeys.push(jdUploadRes.body.jdDocument.storagePath);

      vi.spyOn(JobRequirement, 'findById').mockResolvedValue({
        _id: reqId,
        agencyId,
        jdDocument: jdUploadRes.body.jdDocument,
      } as any);

      const jdDlRes = await request(app)
        .get(`/api/requirements/${reqId}/jd-document`)
        .set('Authorization', `Bearer ${recruiterToken}`);
      expect(jdDlRes.status).toBe(200);
      expect(jdDlRes.body.downloadUrl).toContain(process.env.B2_BUCKET_NAME!);
    }, 30000);
  });
});
