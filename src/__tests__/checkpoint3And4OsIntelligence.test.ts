import { isolatedDatabase } from './isolatedDatabase.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { ROLES } from '../config/constants.js';
import { Agency } from '../models/Agency.js';
import { User } from '../models/User.js';
import { Organization } from '../models/Organization.js';
import { Client } from '../models/Client.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { JobApplication } from '../models/JobApplication.js';
import { PrivateAgencyCandidate } from '../models/PrivateAgencyCandidate.js';
import { ScreeningCreditLot } from '../models/ScreeningCredit.js';
import { ProfilePackage } from '../models/ProfilePackage.js';
import { AvailabilityConfirmation, NotificationOutbox } from '../models/CandidatePassport.js';
import { InboundMessage, InboundAttachment, FeasibilitySnapshot, SourceRecord } from '../models/SourcingAndFeasibility.js';
import {
  RecruitmentStatusDefinition,
  PipelineTemplate,
  CandidatePipelineState,
  OutcomeEvent,
} from '../models/RecruitmentPipeline.js';
import { ClientHiringDna, FeeAgreement, AgencyInvoice, AgencyCollection } from '../models/AgencyIntelligence.js';
import { generateForwardingReference, ingestForwardedEmail } from '../services/mailerIntelligenceService.js';
import { analyzeRequirementFeasibility, FEASIBILITY_SCOPE_NOTE } from '../services/feasibilityService.js';
import { triggerShortlistConfirmation } from '../services/candidateConfirmationService.js';

describe('Checkpoints 3 & 4 — Mailer, Feasibility, Custom Recruitment Pipeline (40 Scenarios), Outcomes, Client DNA & Revenue', () => {
  beforeAll(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    await mongoose.connect(isolatedDatabase('cp3_4_os'));
  }, 60000);

  afterAll(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([
      Agency.deleteMany({}),
      User.deleteMany({}),
      Organization.deleteMany({}),
      Client.deleteMany({}),
      JobRequirement.deleteMany({}),
      JobRequirementSkill.deleteMany({}),
      Candidate.deleteMany({}),
      CandidateSkill.deleteMany({}),
      CandidateMatch.deleteMany({}),
      JobApplication.deleteMany({}),
      PrivateAgencyCandidate.deleteMany({}),
      ScreeningCreditLot.deleteMany({}),
      AvailabilityConfirmation.deleteMany({}),
      NotificationOutbox.deleteMany({}),
      InboundMessage.deleteMany({}),
      InboundAttachment.deleteMany({}),
      FeasibilitySnapshot.deleteMany({}),
      SourceRecord.deleteMany({}),
      RecruitmentStatusDefinition.deleteMany({}),
      PipelineTemplate.deleteMany({}),
      CandidatePipelineState.deleteMany({}),
      OutcomeEvent.deleteMany({}),
      ClientHiringDna.deleteMany({}),
      FeeAgreement.deleteMany({}),
      AgencyInvoice.deleteMany({}),
      AgencyCollection.deleteMany({}),
    ]);
  });

  async function seedAgency(name: string, email: string) {
    const ownerUser = await User.create({
      fullName: `${name} Owner`,
      email,
      passwordHash: 'hash',
      role: ROLES.AGENCY_ADMIN,
      status: 'active',
    });
    const agency = await Agency.create({
      name,
      city: 'Bengaluru',
      officialEmail: email,
      phone: '9999999999',
      availableSlots: 0,
      walletBalanceRupees: 0,
      status: 'active',
    });
    ownerUser.agencyId = agency._id;
    await ownerUser.save();
    await Organization.create({
      agencyId: agency._id,
      owner: ownerUser._id,
      plan: 'solo',
      seats: 1,
      review: 'verified',
      members: [],
    });
    const token = generateToken({
      userId: String(ownerUser._id),
      email,
      role: ROLES.AGENCY_ADMIN,
      agencyId: String(agency._id),
    });
    return { agency, ownerUser, token };
  }

  it('enforces Mailer Intelligence security, quarantine, credit reservation, and public DB isolation', async () => {
    const { agency, ownerUser, token } = await seedAgency('Mailer Org', 'mailer@org.com');
    const reqDoc = await JobRequirement.create({
      agencyId: agency._id,
      createdById: ownerUser._id,
      title: 'Backend Engineer',
      description: 'Node.js APIs',
      status: 'active',
    });

    const refRes = await request(app)
      .get(`/api/os/mailer/forwarding/${reqDoc._id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(refRes.status).toBe(200);
    expect(refRes.body.retentionDays).toBe(7);
    expect(refRes.body.ingressEnabled).toBe(false);

    // Live ingress HTTP endpoint stays disabled when MAILER_INGRESS_ENABLED !== 'true'
    const disabledHttp = await request(app)
      .post('/api/os/mailer/ingest')
      .set('Authorization', `Bearer ${token}`)
      .send({ providerDeliveryId: 'd0', senderEmail: 'mailer@org.com', forwardingToken: refRes.body.token });
    expect(disabledHttp.status).toBe(503);

    // Spoofed token is quarantined
    const spoofed = await ingestForwardedEmail({
      providerDeliveryId: 'deliv-spoof-1',
      senderEmail: 'mailer@org.com',
      forwardingToken: `req-${reqDoc._id}-deadbeef00000000`,
      attachments: [],
      allowIsolatedTest: true,
    });
    expect(spoofed.status).toBe('quarantined');

    // Unauthorized sender is quarantined
    const unauth = await ingestForwardedEmail({
      providerDeliveryId: 'deliv-unauth-1',
      senderEmail: 'attacker@evil.com',
      forwardingToken: refRes.body.token,
      attachments: [],
      allowIsolatedTest: true,
    });
    expect(unauth.status).toBe('quarantined');

    // Valid sender with 0 credits pauses safely without touching public Candidate collection
    const pdfBuf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
    const noCredits = await ingestForwardedEmail({
      providerDeliveryId: 'deliv-nocred-1',
      senderEmail: 'mailer@org.com',
      forwardingToken: refRes.body.token,
      attachments: [{ fileName: 'cv.pdf', mimeType: 'application/pdf', buffer: pdfBuf }],
      allowIsolatedTest: true,
    });
    expect(noCredits.status).toBe('paused_insufficient_credits');
    expect(await Candidate.countDocuments({})).toBe(0);
  });

  it('computes deterministic Requirement Feasibility funnel, leave-one-out deltas, and unknowns', async () => {
    const { agency, ownerUser, token } = await seedAgency('Feasibility Org', 'feas@org.com');
    const reqDoc = await JobRequirement.create({
      agencyId: agency._id,
      createdById: ownerUser._id,
      title: 'Java Developer',
      description: 'Java backend role',
      minExperienceYears: 2,
      maxExperienceYears: 6,
      location: 'Bengaluru',
      noticePeriodDaysMax: 30,
      salaryMaxLPA: 20,
      status: 'active',
    });
    await JobRequirementSkill.create({
      requirementId: reqDoc._id,
      skillName: 'Java',
      normalizedSkillName: 'java',
      matchRule: 'mandatory_current_project',
      weight: 10,
    });

    const c1 = await Candidate.create({
      userId: new mongoose.Types.ObjectId(),
      fullName: 'Fit Candidate',
      email: 'fit@example.com',
      consent: { profileVisibility: 'public_to_agencies', allowResumeSharing: true, allowInternalAutoApply: false, consentTimestamp: new Date() },
      totalExperienceYears: 4,
      currentCity: 'Bengaluru',
      preferences: { noticePeriodDays: 15, expectedSalaryLPA: 16, openToRemote: true, preferredEmploymentType: 'full_time', targetJobTitles: [], targetLocations: [] },
    });
    const c2 = await Candidate.create({
      userId: new mongoose.Types.ObjectId(),
      fullName: 'Long Notice Candidate',
      email: 'notice@example.com',
      consent: { profileVisibility: 'public_to_agencies', allowResumeSharing: true, allowInternalAutoApply: false, consentTimestamp: new Date() },
      totalExperienceYears: 4,
      currentCity: 'Bengaluru',
      preferences: { noticePeriodDays: 60, expectedSalaryLPA: 16, openToRemote: true, preferredEmploymentType: 'full_time', targetJobTitles: [], targetLocations: [] },
    });
    // A technically identical private-by-default candidate must never enter the eligible pool.
    const privateCandidate = await Candidate.create({
      userId: new mongoose.Types.ObjectId(), fullName: 'Private Candidate', email: 'private-feas@example.com',
      totalExperienceYears: 4, currentCity: 'Bengaluru',
      preferences: { noticePeriodDays: 15, expectedSalaryLPA: 16, openToRemote: true, preferredEmploymentType: 'full_time', targetJobTitles: [], targetLocations: [] },
    });
    expect(privateCandidate.consent.profileVisibility).toBe('private');
    expect(privateCandidate.consent.allowResumeSharing).toBe(false);
    // Raw legacy inserts deliberately bypass Mongoose's new defaults.
    const legacyNoConsent = new mongoose.Types.ObjectId();
    const legacyPartialConsent = new mongoose.Types.ObjectId();
    await Candidate.collection.insertMany([
      { _id: legacyNoConsent, userId: new mongoose.Types.ObjectId(), fullName: 'Legacy No Consent', email: 'legacy-no-consent@example.invalid', totalExperienceYears: 4, currentCity: 'Bengaluru' },
      { _id: legacyPartialConsent, userId: new mongoose.Types.ObjectId(), fullName: 'Legacy Partial Consent', email: 'legacy-partial@example.invalid', totalExperienceYears: 4, currentCity: 'Bengaluru', consent: { allowResumeSharing: true } },
    ] as any);
    await CandidateSkill.create([
      { candidateId: legacyNoConsent, skillName: 'Java', normalizedSkillName: 'java', category: 'current_project', evidenceStrength: 'strong', yearsExperience: 4 },
      { candidateId: legacyPartialConsent, skillName: 'Java', normalizedSkillName: 'java', category: 'current_project', evidenceStrength: 'strong', yearsExperience: 4 },
      { candidateId: privateCandidate._id, skillName: 'Java', normalizedSkillName: 'java', category: 'current_project', evidenceStrength: 'strong', yearsExperience: 4 },
      { candidateId: c1._id, skillName: 'Java', normalizedSkillName: 'java', category: 'current_project', evidenceStrength: 'strong', yearsExperience: 4 },
      { candidateId: c2._id, skillName: 'Java', normalizedSkillName: 'java', category: 'current_project', evidenceStrength: 'strong', yearsExperience: 4 },
    ]);

    // Free requirement without active Talent Search package must be blocked (402)
    const blockedRes = await request(app)
      .post(`/api/os/feasibility/${reqDoc._id}/analyze`)
      .set('Authorization', `Bearer ${token}`);
    expect(blockedRes.status).toBe(402);

    // Grant active Talent Search package entitlement for this requirement
    await ProfilePackage.create({
      agencyId: agency._id,
      purchasedByUserId: ownerUser._id,
      requirementId: reqDoc._id,
      packageType: 'pkg_10',
      pricePaidRupees: 399,
      profileAllowance: 10,
      remainingCredits: 10,
      status: 'active',
      requirementVersion: 1,
    });

    // Cross-organization access must be rejected (404)
    const { token: otherOrgToken } = await seedAgency('Other Feasibility Org', 'otherfeas@org.com');
    const crossOrgRes = await request(app)
      .post(`/api/os/feasibility/${reqDoc._id}/analyze`)
      .set('Authorization', `Bearer ${otherOrgToken}`);
    expect(crossOrgRes.status).toBe(404);

    // Exhausted package must not unlock feasibility (402)
    await ProfilePackage.updateOne({ requirementId: reqDoc._id }, { $set: { status: 'exhausted' } });
    const exhaustedRes = await request(app)
      .post(`/api/os/feasibility/${reqDoc._id}/analyze`)
      .set('Authorization', `Bearer ${token}`);
    expect(exhaustedRes.status).toBe(402);

    // Re-activate package for eligible run & confirm zero reveal credit deduction
    await ProfilePackage.updateOne({ requirementId: reqDoc._id }, { $set: { status: 'active' } });
    const res = await request(app)
      .post(`/api/os/feasibility/${reqDoc._id}/analyze`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    const pkgAfter = await ProfilePackage.findOne({ requirementId: reqDoc._id }).lean();
    expect(pkgAfter?.profilesRevealedCount).toBe(0);
    expect(res.body.snapshot.totalEligiblePool).toBe(2);
    expect(res.body.snapshot.scopeNote).toBe(FEASIBILITY_SCOPE_NOTE);
    const noticeRelax = res.body.snapshot.leaveOneOut.find((l: any) => l.condition === 'noticePeriodDaysMax');
    expect(noticeRelax.delta).toBe(1);
    expect(res.body.snapshot.recommendations.length).toBeGreaterThanOrEqual(1);
    expect(res.body.snapshot.recommendations.join(' ')).not.toContain('noticePeriodDaysMax');
    expect(res.body.snapshot.recommendations.join(' ')).not.toContain('experienceRange');
  });

  it('supports customizable recruitment pipeline, multi-requirement isolation, outcome analytics, Client DNA, and Revenue Intelligence', async () => {
    const adminToken = generateToken({
      userId: String(new mongoose.Types.ObjectId()),
      email: 'super@workezzy.co.in',
      role: ROLES.SUPER_ADMIN,
    });

    // 1. Super Admin global status master
    const globalList = await request(app).get('/api/os/admin/statuses').set('Authorization', `Bearer ${adminToken}`);
    expect(globalList.status).toBe(200);
    expect(globalList.body.statuses.length).toBe(24);

    const { agency: agencyA, ownerUser: ownerA, token: tokenA } = await seedAgency('Alpha Recruiters', 'alpha@org.com');
    const { token: tokenB } = await seedAgency('Beta Recruiters', 'beta@org.com');

    // 2. Agency owner creates custom status + client-specific template
    const client = await Client.create({ agencyId: agencyA._id, clientName: 'Acme Corp' });
    const customRes = await request(app)
      .post('/api/os/pipeline/statuses')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        code: 'coding_test_completed',
        displayName: 'Coding Test Completed',
        semanticCategory: 'interview_passed',
        sortOrder: 9,
      });
    expect(customRes.status).toBe(201);

    // Org B cannot see Org A's custom status
    const orgBStatuses = await request(app).get('/api/os/pipeline/statuses').set('Authorization', `Bearer ${tokenB}`);
    expect(orgBStatuses.body.statuses.some((s: any) => s.code === 'coding_test_completed')).toBe(false);

    // 3. Create 3 requirements and verify requirement-specific coexistence for Candidate A
    const req1 = await JobRequirement.create({ agencyId: agencyA._id, clientId: client._id, createdById: ownerA._id, title: 'Req 1', description: 'JD 1', status: 'active' });
    const req2 = await JobRequirement.create({ agencyId: agencyA._id, clientId: client._id, createdById: ownerA._id, title: 'Req 2', description: 'JD 2', status: 'active' });
    const req3 = await JobRequirement.create({ agencyId: agencyA._id, clientId: client._id, createdById: ownerA._id, title: 'Req 3', description: 'JD 3', status: 'active' });

    const candA = await Candidate.create({
      userId: new mongoose.Types.ObjectId(),
      fullName: 'Candidate A',
      email: 'canda@example.com',
      consent: { profileVisibility: 'public_to_agencies', allowResumeSharing: true, allowInternalAutoApply: false, consentTimestamp: new Date() },
      totalExperienceYears: 5,
    });
    const candToken = generateToken({ userId: String(candA.userId), email: 'canda@example.com', role: ROLES.CANDIDATE, candidateId: String(candA._id) });

    // Create 1 locked match and 3 revealed matches
    const lockedMatch = await CandidateMatch.create({
      requirementId: req1._id,
      candidateId: new mongoose.Types.ObjectId(),
      overallScore: 90,
      mandatoryPassed: true,
      scoreCategory: '80_plus',
      matchingExplanation: 'Strong fit',
      isRevealed: false,
    });
    const m1 = await CandidateMatch.create({ requirementId: req1._id, candidateId: candA._id, overallScore: 88, mandatoryPassed: true, scoreCategory: '80_plus', matchingExplanation: 'Strong fit', isRevealed: true });
    const m2 = await CandidateMatch.create({ requirementId: req2._id, candidateId: candA._id, overallScore: 92, mandatoryPassed: true, scoreCategory: '80_plus', matchingExplanation: 'Strong fit', isRevealed: true });
    const m3 = await CandidateMatch.create({ requirementId: req3._id, candidateId: candA._id, overallScore: 85, mandatoryPassed: true, scoreCategory: '80_plus', matchingExplanation: 'Strong fit', isRevealed: true });

    // Locked candidate transition is blocked (402)
    const lockedAttempt = await request(app)
      .post('/api/os/pipeline/transition')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        requirementId: String(req1._id),
        candidateAssociationId: String(lockedMatch._id),
        sourceType: 'talent_search',
        newStatusCode: 'shortlisted',
      });
    expect(lockedAttempt.status).toBe(402);

    // Agreement for Revenue Intelligence (8.33% on onboarded milestone)
    await request(app)
      .post('/api/os/revenue/agreements')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ clientId: String(client._id), feeType: 'percentage', percentageRate: 8.33, billingMilestone: 'onboarded' });

    // Move Candidate A to 3 independent statuses across Req 1, 2, 3
    await request(app).post('/api/os/pipeline/transition').set('Authorization', `Bearer ${tokenA}`).send({
      requirementId: String(req1._id),
      candidateAssociationId: String(m1._id),
      sourceType: 'talent_search',
      newStatusCode: 'l1_interview_reject',
      reason: 'Insufficient concurrency depth',
      notes: 'CONFIDENTIAL INTERNAL NOTE',
    });
    await request(app).post('/api/os/pipeline/transition').set('Authorization', `Bearer ${tokenA}`).send({
      requirementId: String(req2._id),
      candidateAssociationId: String(m2._id),
      sourceType: 'talent_search',
      newStatusCode: 'shortlisted',
    });
    await request(app).post('/api/os/pipeline/transition').set('Authorization', `Bearer ${tokenA}`).send({
      requirementId: String(req2._id),
      candidateAssociationId: String(m2._id),
      sourceType: 'talent_search',
      newStatusCode: 'offer_released',
      offeredCtcRupees: 1200000,
    });
    await request(app).post('/api/os/pipeline/transition').set('Authorization', `Bearer ${tokenA}`).send({
      requirementId: String(req3._id),
      candidateAssociationId: String(m3._id),
      sourceType: 'talent_search',
      newStatusCode: 'interview_scheduled',
      interviewRound: 'Technical L1',
      interviewDate: '2026-12-22T10:00:00Z',
    });

    // Candidate-facing status exposes all 3 without internalNotes or confidential rejectionReason
    const candView = await request(app).get('/api/os/pipeline/candidate-status').set('Authorization', `Bearer ${candToken}`);
    expect(candView.status).toBe(200);
    expect(candView.body.statuses).toHaveLength(3);
    expect(JSON.stringify(candView.body.statuses)).not.toContain('CONFIDENTIAL INTERNAL NOTE');
    expect(JSON.stringify(candView.body.statuses)).not.toContain('Insufficient concurrency depth');

    // Genuine shortlist triggered global availability confirmation
    expect(await NotificationOutbox.countDocuments({ candidateId: candA._id })).toBe(1);
    // The same talent-search shortlist signal must not contact a private-by-default candidate.
    const privateCandidate = await Candidate.create({ userId: new mongoose.Types.ObjectId(), fullName: 'Private Candidate', email: 'private-pipeline@example.com' });
    const privateConfirmation = await triggerShortlistConfirmation({ candidateId: String(privateCandidate._id), agencyId: String(agencyA._id), requirementId: String(req2._id), sourceType: 'talent_search' });
    expect(privateConfirmation.triggered).toBe(false);
    expect(privateConfirmation.reason).toBe('privacy_restricted');
    expect(await NotificationOutbox.countDocuments({candidateId: privateCandidate._id})).toBe(0);
    const legacyCandidateId = new mongoose.Types.ObjectId();
    await Candidate.collection.insertOne({ _id: legacyCandidateId, userId: new mongoose.Types.ObjectId(), fullName: 'Legacy Candidate', email: 'legacy-notify@example.invalid' } as any);
    const legacyConfirmation = await triggerShortlistConfirmation({ candidateId: String(legacyCandidateId), agencyId: String(agencyA._id), requirementId: String(req2._id), sourceType: 'talent_search' });
    expect(legacyConfirmation.triggered).toBe(false);
    expect(legacyConfirmation.reason).toBe('privacy_restricted');
    expect(await NotificationOutbox.countDocuments({candidateId: legacyCandidateId})).toBe(0);

    // Offer Released creates potential fee (99,960), NEVER earned revenue or collected revenue
    const revBeforeJoin = await request(app).get('/api/os/revenue/summary').set('Authorization', `Bearer ${tokenA}`);
    expect(revBeforeJoin.status).toBe(200);
    expect(revBeforeJoin.body.potentialPlacementFees).toBe(99960);
    expect(revBeforeJoin.body.earnedPlacementFees).toBe(0);
    expect(revBeforeJoin.body.actualCollectedRevenue).toBe(0);
    expect(revBeforeJoin.body.forecastAvailable).toBe(false);

    // Onboarded reaches milestone -> earnedPlacementFees becomes 99,960
    await request(app).post('/api/os/pipeline/transition').set('Authorization', `Bearer ${tokenA}`).send({
      requirementId: String(req2._id),
      candidateAssociationId: String(m2._id),
      sourceType: 'talent_search',
      newStatusCode: 'onboarded',
      actualJoiningDate: '2026-12-28T00:00:00Z',
    });
    const revAfterJoin = await request(app).get('/api/os/revenue/summary').set('Authorization', `Bearer ${tokenA}`);
    expect(revAfterJoin.body.earnedPlacementFees).toBe(99960);
    expect(revAfterJoin.body.actualCollectedRevenue).toBe(0);

    // Hiring Outcomes & Client DNA
    const outcomes = await request(app).get('/api/os/outcomes').set('Authorization', `Bearer ${tokenA}`);
    expect(outcomes.status).toBe(200);
    expect(outcomes.body.totalDistinctAssociations).toBe(3);

    const dna = await request(app).get(`/api/os/client-dna/${client._id}`).set('Authorization', `Bearer ${tokenA}`);
    expect(dna.status).toBe(200);
    expect(dna.body.dna.preferredInterviewRounds).toContain('Technical L1');
  });
});
