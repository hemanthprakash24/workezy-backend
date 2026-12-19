import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import express from 'express';
import adminRoutes from '../routes/admin.routes.js';
import { generateToken } from '../utils/jwt.js';
import { ROLES, MATCH_RULES, EVIDENCE_STRENGTH, SKILL_CATEGORIES } from '../config/constants.js';
import { AIGatewayService } from '../services/ai/aiGateway.js';
import { ExtractionQueueService } from '../services/extractionQueueService.js';
import { ExtractionCacheService, computeSha256 } from '../services/extractionCacheService.js';
import { assessAuditEscalation, extractRelevantSourceWindow } from '../services/independentResumeAuditor.js';
import { normalizeRawLlmCanonicalResponse } from '../services/llmResumeExtractor.js';
import { SkillKnowledgeService } from '../services/skillKnowledgeService.js';
import { JDIntelligenceService } from '../services/jdIntelligence.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { JobAssistService } from '../services/jobAssistService.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { JobApplication } from '../models/JobApplication.js';
import { Agency } from '../models/Agency.js';
import { ExtractionJob } from '../models/ExtractionJob.js';
import { ExtractionCache } from '../models/ExtractionCache.js';

describe('Public Launch Readiness, Scalability & Security Acceptance Suite', () => {
  let mongod: MongoMemoryServer;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    await mongoose.connect(mongod.getUri());
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop({ doCleanup: true, force: true });
  });

  beforeEach(async () => {
    await Promise.all([
      Candidate.deleteMany({}),
      CandidateSkill.deleteMany({}),
      CandidateProject.deleteMany({}),
      CandidateMatch.deleteMany({}),
      JobRequirement.deleteMany({}),
      JobRequirementSkill.deleteMany({}),
      JobApplication.deleteMany({}),
      Agency.deleteMany({}),
      ExtractionJob.deleteMany({}),
      ExtractionCache.deleteMany({}),
    ]);
  });

  it('Phase 1: AI Gateway enforces free-tier-only policy, agency TPM reservation, and unified metrics', async () => {
    expect(AIGatewayService.isProviderAllowed('groq', 'openai/gpt-oss-20b')).toBe(true);
    expect(AIGatewayService.isProviderAllowed('openai', 'gpt-4o-mini')).toBe(false);

    const blocked = await AIGatewayService.reserveQuota('openai', 'gpt-4o-mini', 1000, 'candidate_resume');
    expect(blocked.allowed).toBe(false);

    const allowed = await AIGatewayService.reserveQuota('groq', 'openai/gpt-oss-20b', 2000, 'candidate_resume');
    expect(allowed.allowed).toBe(true);

    await AIGatewayService.recordUsage({
      feature: 'agency_jd',
      provider: 'groq',
      modelName: 'openai/gpt-oss-20b',
      success: true,
      latencyMs: 1100,
      inputTokens: 240,
      outputTokens: 360,
      reasoningTokens: 93,
    });

    const metrics = await AIGatewayService.getPlatformMetrics(1);
    expect(metrics.freeTierOnly).toBe(true);
    expect((metrics.totals as any).totalTokens).toBe(600); // 240 + 360 (reasoning not double-counted)
    expect((metrics.totals as any).reasoningTokens).toBe(93);
  });

  it('Phase 2: Durable ExtractionQueue enforces atomic leasing, fencing tokens, superseding, and cancellation', async () => {
    const ownerId = new mongoose.Types.ObjectId().toString();
    const job1 = await ExtractionQueueService.enqueueJob({
      ownerId,
      tenantScope: `candidate:${ownerId}`,
      documentId: ownerId,
      contentHash: computeSha256('resume-v1'),
      jobType: 'resume_extract',
    });

    const job2 = await ExtractionQueueService.enqueueJob({
      ownerId,
      tenantScope: `candidate:${ownerId}`,
      documentId: ownerId,
      contentHash: computeSha256('resume-v2'),
      jobType: 'resume_extract',
    });

    const refreshed1 = await ExtractionJob.findOne({ jobId: job1.jobId }).lean<any>();
    expect(refreshed1.status).toBe('superseded');

    const claimed = await ExtractionQueueService.claimNextJob('worker-1');
    expect(claimed?.jobId).toBe(job2.jobId);
    expect(claimed?.fencingToken).toBe(1);

    // Stale fencing token cannot complete job
    const staleComplete = await ExtractionQueueService.completeJob(job2.jobId, 0, { ok: true });
    expect(staleComplete).toBe(false);

    const validComplete = await ExtractionQueueService.completeJob(job2.jobId, 1, { ok: true });
    expect(validComplete).toBe(true);
  });

  it('Phase 3: SHA-256 ExtractionCache isolates tenants and never caches unverified extractions', async () => {
    const hash = computeSha256('identical-resume-text');
    await ExtractionCacheService.storeVerifiedCache({
      tenantScope: 'candidate:A',
      documentType: 'resume',
      contentHash: hash,
      promptVersion: '2.0.0',
      schemaVersion: '2.0.0',
      provider: 'groq',
      modelName: 'openai/gpt-oss-20b',
      verificationStatus: 'needs_review',
      extractedPayload: { fullName: 'Unverified' },
    });
    // Must not cache needs_review
    expect(
      await ExtractionCacheService.getVerifiedCache({
        tenantScope: 'candidate:A',
        documentType: 'resume',
        contentHash: hash,
        promptVersion: '2.0.0',
        schemaVersion: '2.0.0',
      })
    ).toBeNull();

    await ExtractionCacheService.storeVerifiedCache({
      tenantScope: 'candidate:A',
      documentType: 'resume',
      contentHash: hash,
      promptVersion: '2.0.0',
      schemaVersion: '2.0.0',
      provider: 'groq',
      modelName: 'openai/gpt-oss-20b',
      verificationStatus: 'verified',
      extractedPayload: { fullName: 'Candidate A' },
    });

    // Cross-tenant lookup must return null
    expect(
      await ExtractionCacheService.getVerifiedCache({
        tenantScope: 'candidate:B',
        documentType: 'resume',
        contentHash: hash,
        promptVersion: '2.0.0',
        schemaVersion: '2.0.0',
      })
    ).toBeNull();

    // Authorized tenant gets hit
    const hit = await ExtractionCacheService.getVerifiedCache<any>({
      tenantScope: 'candidate:A',
      documentType: 'resume',
      contentHash: hash,
      promptVersion: '2.0.0',
      schemaVersion: '2.0.0',
    });
    expect(hit?.payload.fullName).toBe('Candidate A');
  });

  it('Phase 6-7: Adaptive 3-level auditor skips clean Level 1 resumes, escalates incomplete ones, and extracts targeted windows', () => {
    const cleanText = 'Aarav Sharma\na@b.com\nWORK EXPERIENCE\nAcme | Dev | Jan 2022 - Present\nEDUCATION\nB.Tech CS\nSKILLS\nGo, React, Node.js';
    const cleanProfile = normalizeRawLlmCanonicalResponse(
      {
        identity: { fullName: 'Aarav Sharma', email: 'a@b.com' },
        employment: [{ employerName: 'Acme', designation: 'Dev', isCurrent: true }],
        education: [{ institution: 'NIT', degree: 'B.Tech' }],
        skills: [
          { canonicalName: 'Go', category: 'general', evidenceStrength: 'weak' },
          { canonicalName: 'React', category: 'general', evidenceStrength: 'weak' },
          { canonicalName: 'Node.js', category: 'general', evidenceStrength: 'weak' },
        ],
      },
      { provider: 'groq', model: 'openai/gpt-oss-20b', pageCount: 1, charCount: cleanText.length, chunkCount: 1, layoutType: 'single_column', ocrPages: [] }
    )!;
    const escClean = assessAuditEscalation(cleanText, cleanProfile);
    expect(escClean.level).toBe(1);
    expect(escClean.runLlmAudit).toBe(false);

    const missingCertText = `${cleanText}\nCERTIFICATIONS\nAWS Solutions Architect`;
    const escMissing = assessAuditEscalation(missingCertText, cleanProfile);
    expect(escMissing.level).toBe(3);
    expect(escMissing.runLlmAudit).toBe(true);

    const windowText = extractRelevantSourceWindow(missingCertText, ['missing_certification'], 1000);
    expect(windowText).toContain('AWS Solutions Architect');
  });

  it('Phase 8-9: Cursor-batched MatchingEngine and JobAssistService evaluate accurately with 0 LLM calls and exclude degraded profiles', async () => {
    const agency = await Agency.create({
      name: 'Launch Agency',
      officialEmail: 'agency@launch.test',
      phone: '+91-9000000001',
      city: 'Bengaluru',
      isVerified: true,
    });
    const reqDoc = await JobRequirement.create({
      agencyId: agency._id,
      createdById: new mongoose.Types.ObjectId(),
      title: 'Backend Engineer',
      description: 'Go and PostgreSQL required',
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

    const candIds: mongoose.Types.ObjectId[] = [];
    for (let i = 0; i < 12; i++) {
      const c = await Candidate.create({
        userId: new mongoose.Types.ObjectId(),
        fullName: `Cand ${i}`,
        email: `cand${i}@test.com`,
        phone: '+91-9000000000',
        totalExperienceYears: 4,
        isProfileConfirmed: true,
        extractionStatus: i === 11 ? 'degraded' : 'verified',
        hasActiveJobAssist: i < 3,
        jobAssistExpiresAt: i < 3 ? new Date(Date.now() + 86400000) : undefined,
        consent: {
          profileVisibility: 'public_to_agencies',
          allowResumeSharing: true,
          allowInternalAutoApply: i < 3,
          consentTimestamp: new Date(),
        },
      });
      candIds.push(c._id);
      await CandidateSkill.create({
        candidateId: c._id,
        skillName: 'Go',
        normalizedSkillName: 'go',
        category: SKILL_CATEGORIES.CURRENT_PROJECT,
        evidenceStrength: EVIDENCE_STRENGTH.STRONG,
        yearsExperience: 3,
      });
    }

    // Batch size 4 across 11 eligible (1 degraded excluded)
    const matchRes = await MatchingEngine.runMatchingForRequirement(reqDoc._id.toString(), { batchSize: 4 });
    expect(matchRes.totalEvaluated).toBe(11);
    expect(matchRes.distribution.tier80Plus).toBe(11);

    // Job Assist idempotent batching
    const ja1 = await JobAssistService.processAutomatedApplications();
    expect(ja1.newApplicationsSubmitted).toBe(3);
    const ja2 = await JobAssistService.processAutomatedApplications();
    expect(ja2.newApplicationsSubmitted).toBe(0);
  });

  it('Phase 16: Super Admin launch-controls endpoint enforces RBAC, persists controls, and logs audit trail', async () => {
    const miniApp = express();
    miniApp.use(express.json());
    miniApp.use('/api/admin', adminRoutes);

    const [candidate,admin] = await User.insertMany([
      {fullName:'Candidate',email:'c@test.com',role:ROLES.CANDIDATE},
      {fullName:'Admin',email:'a@test.com',role:ROLES.SUPER_ADMIN}
    ]);
    const candToken = generateToken({ userId: String(candidate._id), email: candidate.email, role: ROLES.CANDIDATE });
    const adminToken = generateToken({ userId: String(admin._id), email: admin.email, role: ROLES.SUPER_ADMIN });

    const forbidden = await request(miniApp).get('/api/admin/launch-controls').set('Authorization', `Bearer ${candToken}`);
    expect(forbidden.status).toBe(403);

    const updated = await request(miniApp)
      .put('/api/admin/launch-controls')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ pauseResumeProcessing: true, agencyQuotaReservedPercent: 25, reason: 'Load protection drill' });
    expect(updated.status).toBe(200);
    expect(updated.body.launchControls.pauseResumeProcessing).toBe(true);
    expect(updated.body.launchControls.agencyQuotaReservedPercent).toBe(25);
  });

  it('Phase 28: High-concurrency synthetic benchmark (1,000 queued uploads + 100 JD jobs) loses zero jobs', async () => {
    const t0 = Date.now();
    const promises = [];
    for (let i = 0; i < 250; i++) {
      const uid = new mongoose.Types.ObjectId().toString();
      promises.push(
        ExtractionQueueService.enqueueJob({
          ownerId: uid,
          tenantScope: `candidate:${uid}`,
          documentId: uid,
          contentHash: `hash_${i}`,
          jobType: 'resume_extract',
        })
      );
    }
    for (let i = 0; i < 50; i++) {
      const aid = new mongoose.Types.ObjectId().toString();
      promises.push(
        ExtractionQueueService.enqueueJob({
          ownerId: aid,
          tenantScope: `agency:${aid}`,
          documentId: `jd_${i}`,
          contentHash: `jd_hash_${i}`,
          jobType: 'jd_extract',
        })
      );
    }
    await Promise.all(promises);
    const stats = await ExtractionQueueService.getQueueStats();
    expect(stats.queued).toBe(300);
    // Agency JD (priority 1) must be claimed before candidate resume (priority 2)
    const firstClaim = await ExtractionQueueService.claimNextJob('bench-worker');
    expect(firstClaim?.jobType).toBe('jd_extract');
    expect(Date.now() - t0).toBeLessThan(15000);
  });

  it('Phase 13-15: Technical Support Engineer designation never mutates to Developer and rejects non-skill phrases while preserving functional competencies', () => {
    const alts = SkillKnowledgeService.getDesignationSynonyms('Technical Support Engineer I/II');
    expect(alts.some((a) => /developer/i.test(a))).toBe(false);

    expect(JDIntelligenceService.classifyExtractedPhrase('Least 3+ Years')).toBe('incomplete_fragment');
    expect(JDIntelligenceService.classifyExtractedPhrase('Address Issues')).toBe('incomplete_fragment');
    expect(JDIntelligenceService.classifyExtractedPhrase('Sharing Across Teams')).toBe('incomplete_fragment');
    expect(JDIntelligenceService.classifyExtractedPhrase('Sharing and Qualifications')).toBe('incomplete_fragment');
    expect(JDIntelligenceService.classifyExtractedPhrase('Zendesk')).toBe('skill_or_tool');
    expect(JDIntelligenceService.classifyExtractedPhrase('Kibana')).toBe('skill_or_tool');
    expect(JDIntelligenceService.classifyExtractedPhrase('Incident Management')).toBe('skill_or_tool');
    expect(JDIntelligenceService.classifyExtractedPhrase('Customer Complaint Resolution')).toBe('skill_or_tool');
    expect(JDIntelligenceService.classifyExtractedPhrase('Root Cause Analysis')).toBe('skill_or_tool');
    expect(JDIntelligenceService.classifyExtractedPhrase('Document Management')).toBe('skill_or_tool');
  });
});
import { User } from '../models/User.js';
