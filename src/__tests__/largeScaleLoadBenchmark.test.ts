import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import express from 'express';
import request from 'supertest';
import candidateRoutes from '../routes/candidate.routes.js';
import { generateToken } from '../utils/jwt.js';
import { ROLES } from '../config/constants.js';
import { StorageServiceFactory } from '../services/storageService.js';
import { ResumeParserService } from '../services/resumeParser.js';
import { ExtractionQueueService } from '../services/extractionQueueService.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { JobAssistService } from '../services/jobAssistService.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { Agency } from '../models/Agency.js';
import { ExtractionJob } from '../models/ExtractionJob.js';
import { MATCH_RULES, SKILL_CATEGORIES, EVIDENCE_STRENGTH } from '../config/constants.js';

describe('Phase 6 & 27: Isolated Large-Scale Synthetic Load Benchmark', () => {
  let mongod: MongoMemoryServer;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    await mongoose.connect(mongod.getUri());
  }, 60000);

  afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop({ doCleanup: true, force: true });
  });

  it('handles 1,000 simultaneous resume uploads + 100 JD submissions with 0 lost jobs and priority ordering', async () => {
    const memBefore = process.memoryUsage().heapUsed;
    const t0 = Date.now();
    const tasks: Promise<any>[] = [];

    for (let i = 0; i < 1000; i++) {
      const uid = new mongoose.Types.ObjectId().toString();
      tasks.push(
        ExtractionQueueService.enqueueJob({
          ownerId: uid,
          tenantScope: `candidate:${uid}`,
          documentId: uid,
          contentHash: `res_hash_${i}`,
          jobType: 'resume_extract',
        })
      );
    }
    for (let i = 0; i < 100; i++) {
      const aid = new mongoose.Types.ObjectId().toString();
      tasks.push(
        ExtractionQueueService.enqueueJob({
          ownerId: aid,
          tenantScope: `agency:${aid}`,
          documentId: `jd_${i}`,
          contentHash: `jd_hash_${i}`,
          jobType: 'jd_extract',
        })
      );
    }

    await Promise.all(tasks);
    const elapsedMs = Date.now() - t0;
    const stats = await ExtractionQueueService.getQueueStats();
    const memDeltaMb = Math.round(((process.memoryUsage().heapUsed - memBefore) / (1024 * 1024)) * 100) / 100;

    console.log(`[LOAD_1000_UPLOADS] 1100 jobs enqueued in ${elapsedMs}ms, heapDelta=${memDeltaMb}MB, queued=${stats.queued}`);
    expect(stats.queued).toBe(1100);

    const first = await ExtractionQueueService.claimNextJob('load-worker-1');
    expect(first?.jobType).toBe('jd_extract');
    await ExtractionJob.deleteMany({});
  }, 60000);

  it('evaluates 5,000 synthetic candidates with cursor batching (batchSize=500) and concurrent Job Assist batching', async () => {
    const agency = await Agency.create({
      name: 'Scale Agency',
      officialEmail: 'scale@agency.test',
      phone: '+91-9000000099',
      city: 'Bengaluru',
      isVerified: true,
    });
    const reqDoc = await JobRequirement.create({
      agencyId: agency._id,
      createdById: new mongoose.Types.ObjectId(),
      title: 'Platform Engineer',
      description: 'Go and Kubernetes required',
      status: 'active',
      minExperienceYears: 2,
      expiresAt: new Date(Date.now() + 86400000),
    });
    await JobRequirementSkill.create({
      requirementId: reqDoc._id,
      skillName: 'Go',
      normalizedSkillName: 'go',
      matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
      weight: 10,
    });

    const candDocs: any[] = [];
    const skillDocs: any[] = [];
    for (let i = 0; i < 5000; i++) {
      const cid = new mongoose.Types.ObjectId();
      candDocs.push({
        _id: cid,
        userId: new mongoose.Types.ObjectId(),
        fullName: `Scale Cand ${i}`,
        email: `scale${i}@test.com`,
        phone: '+91-9000000000',
        totalExperienceYears: 4,
        isProfileConfirmed: true,
        extractionStatus: 'verified',
        hasActiveJobAssist: i < 500,
        jobAssistExpiresAt: i < 500 ? new Date(Date.now() + 86400000) : undefined,
        consent: {
          profileVisibility: 'public_to_agencies',
          allowResumeSharing: true,
          allowInternalAutoApply: i < 500,
          consentTimestamp: new Date(),
        },
      });
      skillDocs.push({
        candidateId: cid,
        skillName: i % 2 === 0 ? 'Go' : 'Python',
        normalizedSkillName: i % 2 === 0 ? 'go' : 'python',
        category: SKILL_CATEGORIES.CURRENT_PROJECT,
        evidenceStrength: EVIDENCE_STRENGTH.STRONG,
        yearsExperience: 3,
      });
    }
    await Candidate.insertMany(candDocs, { ordered: false });
    await CandidateSkill.insertMany(skillDocs, { ordered: false });

    const tMatch = Date.now();
    const matchRes = await MatchingEngine.runMatchingForRequirement(reqDoc._id.toString(), { batchSize: 500 });
    const matchMs = Date.now() - tMatch;

    const tJa = Date.now();
    const jaRes = await JobAssistService.processAutomatedApplications();
    const jaMs = Date.now() - tJa;

    console.log(`[LOAD_5000_CANDS] matchMs=${matchMs}ms (evaluated=${matchRes.totalEvaluated}, 80+=${matchRes.distribution.tier80Plus}), jobAssistMs=${jaMs}ms (applied=${jaRes.newApplicationsSubmitted})`);
    expect(matchRes.totalEvaluated).toBe(5000);
    expect(matchRes.distribution.tier80Plus).toBe(2500);
    expect(matchRes.distribution.tierBelow50).toBe(2500);
    expect(jaRes.newApplicationsSubmitted).toBe(250);
  }, 60000);

  it('handles 200 concurrent actual HTTP multipart POST /upload-resume?async=true requests with 202 Accepted & 0 lost jobs', async () => {
    const miniApp = express();
    miniApp.use(express.json());
    miniApp.use('/api/candidates', candidateRoutes);

    StorageServiceFactory.setStorageService({
      uploadFile: async (_buf: Buffer, name: string) => ({
        storageType: 'local',
        storagePath: `uploads/${name}`,
        fileSize: 120,
      }),
      getDownloadUrl: async () => '',
      getFileStreamOrPath: async () => ({ isLocal: true, localPath: '' }),
      deleteFile: async () => true,
    } as any);

    const origExtract = ResumeParserService.extractRawText;
    ResumeParserService.extractRawText = async () => 'Synthetic Candidate\nsynth@test.com\nEXPERIENCE\nAcme | Engineer | Jan 2022 - Present\nSKILLS\nGo, React';

    const pdfBuf = Buffer.from('%PDF-1.4\nSynthetic Candidate\n%%EOF');
    const t0 = Date.now();
    const fixtures=await User.insertMany(Array.from({length:200},(_,i)=>({
      fullName:'Synthetic User',email:`http${i}@test.com`,role:ROLES.CANDIDATE
    })));
    const reqs = fixtures.map((user, i) => {
      const uid = String(user._id);
      const tok = generateToken({ userId: uid, email: `http${i}@test.com`, role: ROLES.CANDIDATE });
      return request(miniApp)
        .post('/api/candidates/upload-resume?async=true')
        .set('Authorization', `Bearer ${tok}`)
        .attach('resume', pdfBuf, `resume_${i}.pdf`);
    });

    const responses = await Promise.all(reqs);
    ResumeParserService.extractRawText = origExtract;
    StorageServiceFactory.reset();

    const ok202 = responses.filter((r) => r.status === 202).length;
    const ms = Date.now() - t0;
    console.log(`[HTTP_200_UPLOADS] 202Accepted=${ok202}/200 in ${ms}ms`);
    expect(ok202).toBe(200);
  }, 60000);
});
import { User } from '../models/User.js';
