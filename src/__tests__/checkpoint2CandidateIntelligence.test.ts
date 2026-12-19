import { isolatedDatabase } from './isolatedDatabase.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { ROLES } from '../config/constants.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { PassportVersion, AvailabilityConfirmation, NotificationOutbox } from '../models/CandidatePassport.js';
import { buildSkillPassport } from '../services/skillPassportService.js';
import { analyzeCandidateConsistency, recordCandidateClarification } from '../services/cvConsistencyService.js';
import {
  triggerShortlistConfirmation,
  respondToAvailabilityConfirmation,
  getAvailabilityConfirmationStatus,
  CONFIRMATION_PROMPT_MESSAGE,
} from '../services/candidateConfirmationService.js';
import { MatchingEngine } from '../services/matchingEngine.js';

describe('Checkpoint 2 — Candidate Skill Passport, Intent, Consistency & Active Confirmation', () => {
  beforeAll(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    await mongoose.connect(isolatedDatabase('cp2_candidate'));
  }, 60000);

  afterAll(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([
      Candidate.deleteMany({}),
      CandidateSkill.deleteMany({}),
      CandidateProject.deleteMany({}),
      PassportVersion.deleteMany({}),
      AvailabilityConfirmation.deleteMany({}),
      NotificationOutbox.deleteMany({}),
    ]);
  });

  it('builds Skill Passport without double-counting overlapping project durations or fabricating missing dates', async () => {
    const userId = new mongoose.Types.ObjectId();
    const cand = await Candidate.create({
      userId,
      fullName: 'Aarav Sharma',
      email: 'aarav@example.com',
      totalExperienceYears: 3,
      isProfileConfirmed: true,
      confirmedAt: new Date('2026-12-10T00:00:00Z'),
    });

    await CandidateProject.create([
      {
        candidateId: cand._id,
        projectName: 'Core Payments',
        clientOrCompany: 'FinCo',
        startDate: new Date('2024-01-01T00:00:00Z'),
        endDate: new Date('2024-12-01T00:00:00Z'),
        technologiesUsed: ['Node.js'],
        responsibilities: ['Built settlement workers'],
      },
      {
        candidateId: cand._id,
        projectName: 'Parallel Analytics',
        clientOrCompany: 'FinCo Consulting',
        startDate: new Date('2024-06-01T00:00:00Z'),
        endDate: new Date('2025-03-01T00:00:00Z'),
        technologiesUsed: ['Node.js'],
        responsibilities: ['Added telemetry pipeline'],
      },
      {
        candidateId: cand._id,
        projectName: 'Undated Lab',
        technologiesUsed: ['Rust'],
      },
    ]);

    await CandidateSkill.create([
      {
        candidateId: cand._id,
        skillName: 'Node.js',
        normalizedSkillName: 'node.js',
        category: 'current_project',
        evidenceStrength: 'strong',
        candidateConfirmed: true,
      },
      {
        candidateId: cand._id,
        skillName: 'Rust',
        normalizedSkillName: 'rust',
        category: 'general',
        evidenceStrength: 'weak',
      },
    ]);

    const passport = await buildSkillPassport(String(cand._id), { persistSnapshot: true });
    const nodeSkill = passport.skills.find((s) => s.skillName === 'Node.js')!;
    const rustSkill = passport.skills.find((s) => s.skillName === 'Rust')!;

    // 2024-01 to 2025-03 merged = 15 months (NOT 12 + 10 = 22 months)
    expect(nodeSkill.totalMonths).toBe(15);
    expect(nodeSkill.years).toBe(1);
    expect(nodeSkill.months).toBe(3);
    expect(nodeSkill.provenance).toBe('candidate_confirmed');
    expect(nodeSkill.isIndependentCertification).toBe(false);

    // Undated skill with no yearsExperience must remain 0, never fabricated
    expect(rustSkill.totalMonths).toBe(0);
    expect(rustSkill.provenance).toBe('extracted');
    expect(await PassportVersion.countDocuments({ candidateId: cand._id })).toBe(1);
  });

  it('captures live candidate intent with field timestamps while keeping technical fitment independent', async () => {
    const userId = new mongoose.Types.ObjectId();
    const cand = await Candidate.create({
      userId,
      fullName: 'Priya Nair',
      email: 'priya@example.com',
      totalExperienceYears: 4,
    });

    const token = generateToken({ userId: String(userId), email: 'priya@example.com', role: ROLES.CANDIDATE, candidateId: String(cand._id) });
    const res = await request(app)
      .put('/api/candidates/intent')
      .set('Authorization', `Bearer ${token}`)
      .send({
        currentSalaryLPA: 14,
        expectedSalaryLPA: 18,
        noticePeriodDays: 30,
        workModePreference: 'hybrid',
        relocationWillingness: 'conditional',
        availabilityStatus: 'active',
      });

    expect(res.status).toBe(200);
    expect(res.body.preferences.workModePreference).toBe('hybrid');
    expect(res.body.preferences.intentFieldTimestamps.noticePeriodDays).toBeDefined();

    // Missing preference remains unknown
    expect(res.body.preferences.opportunityInterest).toBe('unknown');

    // MatchingEngine technical score is unaffected by intent changes
    const score = MatchingEngine.evaluateCandidateInMemory(
      { _id: new mongoose.Types.ObjectId(), title: 'Java Dev', minExperienceYears: 2, maxExperienceYears: 8 } as any,
      { ...cand.toObject(), preferences: res.body.preferences } as any,
      [{ skillName: 'Java', normalizedSkillName: 'java', matchRule: 'mandatory_current_project', weight: 10 }] as any,
      [{ skillName: 'Java', normalizedSkillName: 'java', category: 'current_project', evidenceStrength: 'strong', yearsExperience: 3 }] as any,
      []
    );
    expect(score.overallScore).toBeGreaterThanOrEqual(80);
  });

  it('detects CV consistency issues without labelling fraudulent and records auditable clarifications', async () => {
    const cand = await Candidate.create({
      userId: new mongoose.Types.ObjectId(),
      fullName: 'Rohan Verma',
      email: 'rohan@example.com',
      totalExperienceYears: 2,
      isProfileConfirmed: false,
    });

    await CandidateProject.create([
      { candidateId: cand._id, projectName: 'Role A', startDate: '2024-01', endDate: '2024-10' },
      { candidateId: cand._id, projectName: 'Role B', startDate: '2024-06', endDate: '2025-01' },
    ]);
    await CandidateSkill.create({
      candidateId: cand._id,
      skillName: 'Kubernetes',
      normalizedSkillName: 'kubernetes',
      category: 'general',
      evidenceStrength: 'weak',
      yearsExperience: 6,
    });

    const report = await analyzeCandidateConsistency(String(cand._id));
    expect(report.issues.some((i) => i.code === 'OVERLAPPING_EMPLOYMENT')).toBe(true);
    expect(report.issues.some((i) => i.code === 'SKILL_DURATION_INCONSISTENCY')).toBe(true);
    expect(report.issues.some((i) => i.code === 'UNSUPPORTED_SKILL')).toBe(true);
    expect(JSON.stringify(report)).not.toMatch(/fraud/i);

    await recordCandidateClarification(String(cand._id), 'OVERLAPPING_EMPLOYMENT', 'Role B was weekend consulting.');
    const refreshed = await Candidate.findById(cand._id).lean<any>();
    expect(refreshed.profileUpdateHistory.some((h: any) => h.summary.includes('[Clarification:OVERLAPPING_EMPLOYMENT]'))).toBe(true);
  });

  it('emits at most one atomic global availability confirmation across concurrent shortlists and protects private CVs', async () => {
    const cand = await Candidate.create({
      userId: new mongoose.Types.ObjectId(),
      fullName: 'Meera Iyer',
      email: 'meera@example.com',
      totalExperienceYears: 5,
      consent: { profileVisibility: 'public_to_agencies', allowResumeSharing: true, allowInternalAutoApply: false, consentTimestamp: new Date() },
    });

    // Private CV cannot be contacted without authorization
    const privateAttempt = await triggerShortlistConfirmation({
      candidateId: String(cand._id),
      agencyId: String(new mongoose.Types.ObjectId()),
      requirementId: String(new mongoose.Types.ObjectId()),
      sourceType: 'private_cv',
      authorizedPrivateContact: false,
    });
    expect(privateAttempt.triggered).toBe(false);

    // Concurrent shortlists from two different agencies produce only 1 confirmation notification
    const [r1, r2] = await Promise.all([
      triggerShortlistConfirmation({
        candidateId: String(cand._id),
        agencyId: String(new mongoose.Types.ObjectId()),
        requirementId: String(new mongoose.Types.ObjectId()),
        sourceType: 'talent_search',
      }),
      triggerShortlistConfirmation({
        candidateId: String(cand._id),
        agencyId: String(new mongoose.Types.ObjectId()),
        requirementId: String(new mongoose.Types.ObjectId()),
        sourceType: 'talent_search',
      }),
    ]);

    expect([r1.triggered, r2.triggered].filter(Boolean)).toHaveLength(1);
    const outbox = await NotificationOutbox.find({ candidateId: cand._id }).lean();
    expect(outbox).toHaveLength(1);
    expect(outbox[0].message).toBe(CONFIRMATION_PROMPT_MESSAGE);

    // Candidate responds Yes, actively looking
    const resp = await respondToAvailabilityConfirmation(String(cand._id), 'active_looking');
    expect(resp.status).toBe('active_looking');
    expect(resp.isValid).toBe(true);

    const status = await getAvailabilityConfirmationStatus(String(cand._id));
    expect(status.status).toBe('active_looking');
    expect(status.isValid).toBe(true);
  });
});
