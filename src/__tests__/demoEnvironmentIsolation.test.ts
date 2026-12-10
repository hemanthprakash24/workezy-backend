import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { ROLES } from '../config/constants.js';
import { DEMO_CANDIDATES } from '../demo/demoCandidatesData.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { JDIntelligenceService } from '../services/jdIntelligence.js';
import {
  DemoSessionService,
  MAX_AI_ANALYSES_PER_SESSION,
} from '../services/demoSessionService.js';

describe('Workezzy Isolated Interactive Recruiter Demo — Security & Isolation Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('1. Provides 30 fabricated SAMPLE DATA candidates across Java, Python, React, DevOps, and QA without touching production DB', async () => {
    expect(DEMO_CANDIDATES).toHaveLength(30);
    const byStack = DEMO_CANDIDATES.reduce<Record<string, number>>((acc, c) => {
      acc[c.stack] = (acc[c.stack] || 0) + 1;
      expect(c.isSampleData).toBe(true);
      expect(c.sampleBadge).toBe('SAMPLE DATA');
      expect(c.maskedEmail).toContain('@sample.workezzy.demo');
      return acc;
    }, {});

    expect(byStack).toEqual({
      Java: 6,
      Python: 6,
      React: 6,
      DevOps: 6,
      QA: 6,
    });

    const candSpy = vi.spyOn(Candidate, 'find');
    const skillSpy = vi.spyOn(CandidateSkill, 'find');
    const projSpy = vi.spyOn(CandidateProject, 'find');

    const startRes = await request(app).post('/api/demo/session');
    expect(startRes.status).toBe(201);
    const demoToken = startRes.body.demoToken;

    const listRes = await request(app)
      .get('/api/demo/candidates')
      .set('Authorization', `Bearer ${demoToken}`);

    expect(listRes.status).toBe(200);
    expect(listRes.body.total).toBe(30);
    expect(listRes.body.isSampleData).toBe(true);
    expect(candSpy).not.toHaveBeenCalled();
    expect(skillSpy).not.toHaveBeenCalled();
    expect(projSpy).not.toHaveBeenCalled();
  });

  it('2. Blocks demo tokens from accessing production candidate, agency, requirement, and admin APIs (403)', async () => {
    const startRes = await request(app).post('/api/demo/session');
    const demoToken = startRes.body.demoToken;

    const blockedEndpoints = [
      { method: 'get', path: '/api/candidates/profile' },
      { method: 'get', path: '/api/agency/dashboard-stats' },
      { method: 'get', path: '/api/requirements' },
      { method: 'post', path: '/api/requirements' },
      { method: 'get', path: '/api/admin/overview-metrics' },
    ];

    for (const ep of blockedEndpoints) {
      const res = await (request(app) as any)[ep.method](ep.path).set(
        'Authorization',
        `Bearer ${demoToken}`
      );
      expect(res.status).toBe(403);
    }
  });

  it('3. Blocks demo tokens from production CV storage (/uploads) and real payment endpoints (403)', async () => {
    const startRes = await request(app).post('/api/demo/session');
    const demoToken = startRes.body.demoToken;

    const uploadRes = await request(app)
      .get('/uploads/real-candidate-cv.pdf')
      .set('Authorization', `Bearer ${demoToken}`);
    expect(uploadRes.status).toBe(403);

    const razorpayRes = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${demoToken}`)
      .send({ itemType: 'slot', quantity: 1 });
    expect(razorpayRes.status).toBe(403);

    const cvDownloadRes = await request(app)
      .get('/api/candidates/documents/507f1f77bcf86cd799439011/resume')
      .set('Authorization', `Bearer ${demoToken}`);
    expect(cvDownloadRes.status).toBe(403);

    const walletRes = await request(app)
      .post('/api/agency/slots/purchase')
      .set('Authorization', `Bearer ${demoToken}`)
      .send({ quantity: 1 });
    expect(walletRes.status).toBe(403);
  });

  it('4. Blocks restricted operations inside /api/demo/* (reveals, payments, job publishing, messaging)', async () => {
    const startRes = await request(app).post('/api/demo/session');
    const demoToken = startRes.body.demoToken;

    for (const path of [
      '/api/demo/reveal',
      '/api/demo/payments',
      '/api/demo/wallet',
      '/api/demo/publish-job',
      '/api/demo/message-candidate',
    ]) {
      const res = await request(app)
        .post(path)
        .set('Authorization', `Bearer ${demoToken}`)
        .send({});
      expect(res.status).toBe(403);
    }
  });

  it('5. Isolates private session changes between concurrent demo sessions', async () => {
    const sessionA = await request(app).post('/api/demo/session');
    const sessionB = await request(app).post('/api/demo/session');
    const tokenA = sessionA.body.demoToken;
    const tokenB = sessionB.body.demoToken;

    // Session A shortlists demo-cand-01 and updates requirement title
    const decRes = await request(app)
      .patch('/api/demo/candidates/demo-cand-01/decision')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'shortlisted' });
    expect(decRes.status).toBe(200);

    await request(app)
      .put('/api/demo/requirement')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ title: 'Session A Secret Role' });

    // Session B must NOT see Session A's shortlist or custom title
    const sessionBState = await request(app)
      .get('/api/demo/session')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(sessionBState.status).toBe(200);
    expect(sessionBState.body.session.dashboardStats.shortlistedCount).toBe(0);
    expect(sessionBState.body.session.activeRequirement.title).not.toBe('Session A Secret Role');

    const sessionBCands = await request(app)
      .get('/api/demo/candidates')
      .set('Authorization', `Bearer ${tokenB}`);
    const cand01InB = sessionBCands.body.candidates.find((c: any) => c._id === 'demo-cand-01');
    expect(cand01InB.demoStatus).toBe('pending');
  });

  it('6. Rejects expired demo sessions across all demo endpoints (401)', async () => {
    const startRes = await request(app).post('/api/demo/session');
    const token = startRes.body.demoToken;
    const sessionId = startRes.body.session.sessionId;

    await DemoSessionService.expireSessionForTest(sessionId);

    const getRes = await request(app)
      .get('/api/demo/session')
      .set('Authorization', `Bearer ${token}`);
    expect(getRes.status).toBe(401);

    const matchRes = await request(app)
      .post('/api/demo/match')
      .set('Authorization', `Bearer ${token}`);
    expect(matchRes.status).toBe(401);

    const candRes = await request(app)
      .get('/api/demo/candidates')
      .set('Authorization', `Bearer ${token}`);
    expect(candRes.status).toBe(401);
  });

  it('7. Rejects non-demo production tokens from demo endpoints (403)', async () => {
    const agencyToken = generateToken({
      userId: '507f1f77bcf86cd799439011',
      email: 'agency@example.com',
      role: ROLES.AGENCY_ADMIN,
      agencyId: '507f1f77bcf86cd799439012',
    });

    const res = await request(app)
      .get('/api/demo/candidates')
      .set('Authorization', `Bearer ${agencyToken}`);
    expect(res.status).toBe(403);
  });

  it('8. Reuses genuine MatchingEngine.evaluateCandidateInMemory and enforces AI JD analysis quota', async () => {
    const evalSpy = vi.spyOn(MatchingEngine, 'evaluateCandidateInMemory');
    const startRes = await request(app).post('/api/demo/session');
    const demoToken = startRes.body.demoToken;

    const matchRes = await request(app)
      .post('/api/demo/match')
      .set('Authorization', `Bearer ${demoToken}`);

    expect(matchRes.status).toBe(200);
    expect(matchRes.body.isIllustrative).toBe(true);
    expect(matchRes.body.matches).toHaveLength(30);
    expect(evalSpy).toHaveBeenCalledTimes(30);

    // Sample CV generation works strictly from fictional data
    const cvRes = await request(app)
      .get('/api/demo/candidates/demo-cand-01/sample-cv')
      .set('Authorization', `Bearer ${demoToken}`);
    expect(cvRes.status).toBe(200);
    expect(cvRes.body.watermark).toContain('SAMPLE DATA');

    // Enforce AI JD analysis cap per session
    vi.spyOn(JDIntelligenceService, 'analyzeJobDescription').mockResolvedValue({
      title: 'Custom Sample Java Role',
      extractedSkills: [],
      location: 'Bengaluru',
      openToRemote: true,
      minExperienceYears: 3,
      maxExperienceYears: 7,
    } as any);

    for (let i = 0; i < MAX_AI_ANALYSES_PER_SESSION; i++) {
      const okRes = await request(app)
        .post('/api/demo/analyze-jd')
        .set('Authorization', `Bearer ${demoToken}`)
        .send({ title: 'Sample JD', description: 'Looking for Java Spring Boot and Kafka engineers with 4 years experience.' });
      expect(okRes.status).toBe(200);
    }

    const overQuotaRes = await request(app)
      .post('/api/demo/analyze-jd')
      .set('Authorization', `Bearer ${demoToken}`)
      .send({ title: 'Sample JD', description: 'Looking for Java Spring Boot and Kafka engineers with 4 years experience.' });
    expect(overQuotaRes.status).toBe(429);
  });

  it('9. Requires explicit consent on conversion lead capture (POST /api/demo/leads)', async () => {
    const noConsentRes = await request(app).post('/api/demo/leads').send({
      actionType: 'request_demo',
      name: 'Priya Recruiter',
      email: 'priya@agency.com',
      companyName: 'Apex Staffing',
      consentGiven: false,
    });
    expect(noConsentRes.status).toBe(400);

    const okRes = await request(app).post('/api/demo/leads').send({
      actionType: 'request_demo',
      name: 'Priya Recruiter',
      email: 'priya@agency.com',
      companyName: 'Apex Staffing',
      consentGiven: true,
    });
    expect(okRes.status).toBe(201);
    expect(okRes.body.success).toBe(true);
  });
});
