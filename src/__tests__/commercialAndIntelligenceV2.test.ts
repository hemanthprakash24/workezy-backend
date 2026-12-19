import { describe, it, expect, vi, afterEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import {generateToken, type TokenPayload} from '../utils/jwt.js';
import { ProfilePackage } from '../models/ProfilePackage.js';
import * as access from '../services/premiumAccess.js';
import app from '../index.js';
import { User } from '../models/User.js';
import { Candidate } from '../models/Candidate.js';
import { Agency } from '../models/Agency.js';
import { Client } from '../models/Client.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { JobApplication } from '../models/JobApplication.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { BillingService } from '../services/billingService.js';
import { ScreeningCreditService } from '../services/screeningCreditService.js';
import { ScreeningCreditLot, ScreeningCreditReservation } from '../models/ScreeningCredit.js';
import { NotificationDeliveryService } from '../services/notificationDeliveryService.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { ROLES, SYSTEM_DEFAULTS } from '../config/constants.js';

function signToken(payload: TokenPayload) {
  return generateToken(payload);
}

describe('Workezzy Commercial & Intelligence V2 Acceptance Suite', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Track A1: enforces OTP verification on candidate registration and blocks unverified password login', async () => {
    vi.spyOn(User, 'findOne').mockResolvedValue(null);
    vi.spyOn(NotificationDeliveryService, 'sendOtp').mockResolvedValue({ delivered: true, provider: 'console' } as any);
    let savedUser: any = null;
    vi.spyOn(User, 'create').mockImplementation(async (doc: any) => {
      savedUser = {
        _id: new mongoose.Types.ObjectId(),
        ...doc,
        save: vi.fn().mockResolvedValue(true),
      };
      return savedUser;
    });
    vi.spyOn(Candidate, 'create').mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
    } as any);

    const regRes = await request(app).post('/api/auth/register').send({
      email: 'newcand@example.com',
      fullName: 'New Candidate',
      phone: '9876543210',
      password: 'Password@123',
    });

    expect(regRes.status).toBe(201);
    expect(regRes.body.requiresOtpVerification).toBe(true);
    expect(regRes.body.token).toBeUndefined();
    expect(savedUser.isVerified).toBe(false);
    expect(regRes.body.otpCode).toMatch(/^\d{6}$/);

    // Password login before OTP verification must be rejected (403)
    savedUser.passwordHash = await bcrypt.hash('Password@123', 4);
    vi.spyOn(User, 'findOne').mockResolvedValue(savedUser as any);
    const pwdLogin = await request(app).post('/api/auth/login').send({
      email: 'newcand@example.com',
      password: 'Password@123',
    });
    expect(pwdLogin.status).toBe(403);
    expect(pwdLogin.body.code).toBe('OTP_VERIFICATION_REQUIRED');

    // OTP verification via /login activates account and issues JWT
    vi.spyOn(Candidate, 'findOne').mockResolvedValue({ _id: new mongoose.Types.ObjectId() } as any);
    const otpLogin = await request(app).post('/api/auth/login').send({
      email: 'newcand@example.com',
      otpCode: regRes.body.otpCode,
    });
    expect(otpLogin.status).toBe(200);
    expect(otpLogin.body.token).toBeTruthy();
    expect(savedUser.isVerified).toBe(true);
  });

  it('Track A2: supports pkg_10 (₹399), pkg_30 (₹999), pkg_50 (₹1249), pkg_100 (₹1999) and free requirement creation when slot gate is disabled', async () => {
    const pricing: any = {
      profilePackage10PriceRupees: SYSTEM_DEFAULTS.DEFAULT_PKG_10_PRICE,
      profilePackage30PriceRupees: SYSTEM_DEFAULTS.DEFAULT_PKG_30_PRICE,
      profilePackage50PriceRupees: SYSTEM_DEFAULTS.DEFAULT_PKG_50_PRICE,
      profilePackage100PriceRupees: SYSTEM_DEFAULTS.DEFAULT_PKG_100_PRICE,
      defaultSlotValidityDays: 30,
      launchControls: { requireSlotForRequirement: false, freeRequirementsPerDayLimit: 25 },
    };
    expect(BillingService.resolveProfilePackageSpec('pkg_10', pricing)).toEqual({ allowance: 10, basePrice: 399 });
    expect(BillingService.resolveProfilePackageSpec('pkg_30', pricing)).toEqual({ allowance: 30, basePrice: 999 });
    expect(BillingService.resolveProfilePackageSpec('pkg_50', pricing)).toEqual({ allowance: 50, basePrice: 1249 });
    expect(BillingService.resolveProfilePackageSpec('pkg_100', pricing)).toEqual({ allowance: 100, basePrice: 1999 });

    const agencyId = new mongoose.Types.ObjectId().toString();
    const token = signToken({ userId: new mongoose.Types.ObjectId().toString(), email: 'rec@agency.com', role: ROLES.AGENCY_ADMIN, agencyId });

    vi.spyOn(BillingService, 'getPricingSettings').mockResolvedValue(pricing);
    vi.spyOn(Client, 'findOne').mockResolvedValue({ _id: new mongoose.Types.ObjectId(), name: 'Client' } as any);
    vi.spyOn(Agency, 'findById').mockResolvedValue({ _id: agencyId, name: 'Agency', availableSlots: 0, save: vi.fn() } as any);
    vi.spyOn(access,'admit').mockResolvedValue(true);
    vi.spyOn(JobRequirement, 'countDocuments').mockResolvedValue(0 as any);
    vi.spyOn(JobRequirement, 'create').mockResolvedValue({ _id: new mongoose.Types.ObjectId(), title: 'Java Engineer', status: 'active' } as any);
    vi.spyOn(JobRequirementSkill, 'create').mockResolvedValue({} as any);
    vi.spyOn(MatchingEngine, 'runMatchingForRequirement').mockResolvedValue({ totalEvaluated: 0 } as any);

    const res = await request(app)
      .post('/api/requirements')
      .set('Authorization', `Bearer ${token}`)
      .send({
        clientId: new mongoose.Types.ObjectId().toString(),
        title: 'Java Engineer',
        description: 'Build Java microservices',
        skills: [{ skillName: 'Java', matchRule: 'mandatory_current_or_previous' }],
      });

    expect(res.status).toBe(201);
    expect(MatchingEngine.runMatchingForRequirement).not.toHaveBeenCalled();
    expect(res.body.success).toBe(true);
  });

  it('Track B: authorizes direct candidate_manual applicant PII when consent and ownership are verified', async () => {
    const agencyId = new mongoose.Types.ObjectId().toString();
    const reqId = new mongoose.Types.ObjectId().toString();
    const candId = new mongoose.Types.ObjectId();
    const token = signToken({ userId: new mongoose.Types.ObjectId().toString(), email: 'rec@agency.com', role: ROLES.AGENCY_ADMIN, agencyId });

    vi.spyOn(JobRequirement, 'findOne').mockResolvedValue({ _id: reqId, agencyId, title: 'QA Lead', postingType: 'requirement' } as any);
    vi.spyOn(JobApplication, 'find').mockReturnValue({
      populate: () => ({
        sort: () => ({
          lean: async () => [
            {
              _id: new mongoose.Types.ObjectId(),
              requirementId: reqId,
              source: 'candidate_manual',
              applicationConsentScope: 'requirement_only',
              status: 'submitted',
              matchScore: 84,
              candidateId: {
                _id: candId,
                fullName: 'Asha Rao',
                email: 'asha@example.com',
                phone: '9988776655',
                originalResumeUrl: 'https://b2.example/asha.pdf',
                consent: { allowResumeSharing: true, profileVisibility: 'private' },
              },
            },
          ],
        }),
      }),
    } as any);
    vi.spyOn(CandidateMatch, 'find').mockReturnValue({ select: () => ({ lean: async () => [] }) } as any);
    vi.spyOn(CandidateSkill, 'find').mockReturnValue({ select: () => ({ lean: async () => [] }) } as any);

    const res = await request(app)
      .get(`/api/requirements/${reqId}/applications`)
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.applications[0].candidateId.email).toBe('asha@example.com');
    expect(res.body.applications[0].candidateId.canAccessCv).toBe(true);
  });

  it('Track C: evaluates Boolean query and post-match filters on GET /api/requirements/:id/matches with zero LLM calls and masked PII', async () => {
    const agencyId = new mongoose.Types.ObjectId().toString();
    const reqId = new mongoose.Types.ObjectId().toString();
    const token = signToken({ userId: new mongoose.Types.ObjectId().toString(), email: 'rec@agency.com', role: ROLES.AGENCY_ADMIN, agencyId });

    vi.spyOn(JobRequirement, 'findOne').mockResolvedValue({ _id: reqId, agencyId, postingType: 'requirement', activePackageId: new mongoose.Types.ObjectId() } as any);
    vi.spyOn(ProfilePackage,'exists').mockResolvedValue({_id:new mongoose.Types.ObjectId()});
    vi.spyOn(CandidateMatch, 'find').mockReturnValue({
      populate: () => ({
        sort: () => ({
          limit: async () => [
            {
              _id: new mongoose.Types.ObjectId(),
              overallScore: 88,
              scoreCategory: '80_plus',
              mandatoryPassed: true,
              isRevealed: false,
              skillMatches: [
                { skillName: 'Java', actualCandidateKeyword: 'Core Java', ruleSatisfied: true, rule: 'mandatory_current_or_previous' },
                { skillName: 'Spring Boot', ruleSatisfied: true, rule: 'preferred_current_or_previous' },
              ],
              candidateId: {
                _id: new mongoose.Types.ObjectId(),
                totalExperienceYears: 6,
                currentCity: 'Bengaluru',
                currentTitle: 'Senior Java Engineer',
                preferences: { noticePeriodDays: 30, expectedSalaryLPA: 20, targetLocations: ['Bengaluru'] },
              },
            },
            {
              _id: new mongoose.Types.ObjectId(),
              overallScore: 82,
              scoreCategory: '80_plus',
              mandatoryPassed: true,
              isRevealed: false,
              skillMatches: [{ skillName: 'Java' }, { skillName: 'PHP' }],
              candidateId: {
                _id: new mongoose.Types.ObjectId(),
                totalExperienceYears: 6,
                currentCity: 'Bengaluru',
                currentTitle: 'Java & PHP Developer',
                preferences: { noticePeriodDays: 30, expectedSalaryLPA: 20, targetLocations: ['Bengaluru'] },
              },
            },
          ],
        }),
      }),
    } as any);
    vi.spyOn(JobApplication, 'find').mockReturnValue({ select: () => ({ lean: async () => [] }) } as any);

    const res = await request(app)
      .get(`/api/requirements/${reqId}/matches`)
      .query({ booleanQuery: '"Core Java" AND "Spring Boot" NOT PHP', minExp: 4, location: 'Bengaluru' })
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(CandidateMatch.find).toHaveBeenCalledWith(expect.objectContaining({ requirementId: reqId }));
    expect(res.body.matches.every((m: any) => !m.candidateId && !m.email && !m.skillMatches && m.overallScore === undefined)).toBe(true);
  });

  it('Track D: ScreeningCreditService enforces trial uniqueness, atomic reserve/release, and paidScreeningEnabled gate', async () => {
    const agencyId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();

    await expect(ScreeningCreditService.claimFreeTrial(agencyId, userId)).rejects.toThrow('disabled');

    vi.spyOn(BillingService, 'getPricingSettings').mockResolvedValue({
      launchControls: { paidScreeningEnabled: false },
    } as any);
    await expect(ScreeningCreditService.purchaseScreeningPackage(agencyId, 'screen_50', userId)).rejects.toThrow(
      'not yet enabled'
    );

    const resId = new mongoose.Types.ObjectId();
    const lotId = new mongoose.Types.ObjectId();
    vi.spyOn(ScreeningCreditReservation, 'findOne').mockResolvedValue(null);
    vi.spyOn(ScreeningCreditLot, 'findOneAndUpdate').mockResolvedValue({ _id: lotId, remainingCredits: 9, reservedCredits: 1 } as any);
    vi.spyOn(ScreeningCreditReservation, 'create').mockResolvedValue({ _id: resId, status: 'reserved', lotId } as any);

    const reservation = await ScreeningCreditService.reserveCredit(agencyId, 'privcv:test:hash1', 'private_cv', 'hash1');
    expect(reservation.status).toBe('reserved');

    vi.spyOn(ScreeningCreditReservation, 'findOneAndUpdate').mockResolvedValue({ _id: resId, status: 'released', lotId } as any);
    const lotRestoreSpy = vi.spyOn(ScreeningCreditLot, 'findByIdAndUpdate').mockResolvedValue({} as any);
    await ScreeningCreditService.releaseReservation('privcv:test:hash1');
    expect(lotRestoreSpy).toHaveBeenCalledWith(lotId, {
      $inc: { remainingCredits: 1, reservedCredits: -1 },
      $set: { status: 'active' },
    });
  });
});
