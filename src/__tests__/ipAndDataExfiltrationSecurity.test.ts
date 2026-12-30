import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import mongoose from 'mongoose';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { BillingService } from '../services/billingService.js';
import { JobAssistService } from '../services/jobAssistService.js';
import { StorageServiceFactory } from '../services/storageService.js';
import { Agency } from '../models/Agency.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { JobApplication } from '../models/JobApplication.js';
import { ProfilePackage } from '../models/ProfilePackage.js';
import { ProfileReveal } from '../models/ProfileReveal.js';
import { Payment } from '../models/Payment.js';
import { Candidate } from '../models/Candidate.js';
import { WalletTransaction } from '../models/WalletTransaction.js';
import { RequirementSlot } from '../models/RequirementSlot.js';
import { AuditLog } from '../models/AuditLog.js';
import { ROLES } from '../config/constants.js';

describe('IP Protection, Payment Hardening & Data Exfiltration Security Suite', () => {
  const originalEnv = { ...process.env };
  const agencyAId = new mongoose.Types.ObjectId().toString();
  const agencyBId = new mongoose.Types.ObjectId().toString();
  const userAId = new mongoose.Types.ObjectId().toString();
  const userBId = new mongoose.Types.ObjectId().toString();
  const candUserId = new mongoose.Types.ObjectId().toString();
  const candId = new mongoose.Types.ObjectId().toString();
  const superAdminId = new mongoose.Types.ObjectId().toString();

  const tokenAgencyA = generateToken({
    userId: userAId,
    email: 'rec@agencya.com',
    role: ROLES.AGENCY_ADMIN,
    agencyId: agencyAId,
  });
  const tokenAgencyB = generateToken({
    userId: userBId,
    email: 'rec@agencyb.com',
    role: ROLES.AGENCY_ADMIN,
    agencyId: agencyBId,
  });
  const tokenCandidate = generateToken({
    userId: candUserId,
    email: 'cand@workezzy.com',
    role: ROLES.CANDIDATE,
    candidateId: candId,
  });
  const tokenSuperAdmin = generateToken({
    userId: superAdminId,
    email: 'super@workezzy.com',
    role: ROLES.SUPER_ADMIN,
  });

  beforeEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
    StorageServiceFactory.reset();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
    StorageServiceFactory.reset();
  });

  // =========================================================================
  // 1. PAYMENT BYPASS LOCKDOWN & SUPER ADMIN GRANT
  // =========================================================================
  describe('1. Payment Bypass Lockdown & Entitlement Security', () => {
    it('rejects unverified direct slot purchase without wallet/Razorpay payment (402)', async () => {
      const slotSpy = vi.spyOn(BillingService, 'purchaseRequirementSlots');
      const res = await request(app)
        .post('/api/agency/slots/purchase')
        .set('Authorization', `Bearer ${tokenAgencyA}`)
        .send({ quantity: 10 });

      expect(res.status).toBe(402);
      expect(res.body.success).toBe(false);
      expect(slotSpy).not.toHaveBeenCalled();
    });

    it('rejects unverified direct package purchase without wallet/Razorpay payment (402)', async () => {
      const reqId = new mongoose.Types.ObjectId().toString();
      vi.spyOn(JobRequirement, 'findOne').mockResolvedValue({ _id: reqId, agencyId: agencyAId, activePackageId: new mongoose.Types.ObjectId() } as any);
      const pkgSpy = vi.spyOn(BillingService, 'purchaseProfilePackage');

      const res = await request(app)
        .post(`/api/requirements/${reqId}/purchase-package`)
        .set('Authorization', `Bearer ${tokenAgencyA}`)
        .send({ packageType: 'pkg_50' });

      expect(res.status).toBe(402);
      expect(res.body.success).toBe(false);
      expect(pkgSpy).not.toHaveBeenCalled();
    });

    it('allows authorized wallet purchase when agency has sufficient balance', async () => {
      vi.spyOn(BillingService, 'getPricingSettings').mockResolvedValue({
        requirementSlotPriceRupees: 2500,
        gstRatePercent: 18,
      } as any);
      vi.spyOn(Agency, 'findById').mockResolvedValue({
        _id: agencyAId,
        walletBalanceRupees: 5000,
        availableSlots: 1,
        totalSlotsPurchased: 1,
        save: vi.fn().mockResolvedValue(true),
      } as any);
      vi.spyOn(BillingService, 'debitWallet').mockResolvedValue({ newBalance: 2050 } as any);
      vi.spyOn(RequirementSlot, 'create').mockResolvedValue({ _id: new mongoose.Types.ObjectId(), slotCode: 'SLOT-1' } as any);
      const paymentCreateSpy = vi.spyOn(Payment, 'create').mockResolvedValue({} as any);

      const res = await request(app)
        .post('/api/agency/slots/purchase')
        .set('Authorization', `Bearer ${tokenAgencyA}`)
        .send({ quantity: 1, paymentMethod: 'wallet' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(paymentCreateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ paymentMethod: 'wallet' })
      );
    });

    it('rejects /api/payments/verify when order belongs to a different user/agency (403)', async () => {
      vi.spyOn(Payment, 'findOne').mockResolvedValue({
        orderId: 'order_belongs_to_B',
        userId: new mongoose.Types.ObjectId(userBId),
        agencyId: new mongoose.Types.ObjectId(agencyBId),
        itemType: 'requirement_slots',
        amountRupees: 2500,
        totalAmountRupees: 2950,
        status: 'created',
      } as any);

      const res = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', `Bearer ${tokenAgencyA}`)
        .send({ orderId: 'order_belongs_to_B', paymentId: 'pay_123', signature: 'sig_123' });

      expect(res.status).toBe(403);
    });

    it('restricts complimentary entitlement grants to super_admin with mandatory AuditLog', async () => {
      const denied = await request(app)
        .post('/api/admin/grant-entitlement')
        .set('Authorization', `Bearer ${tokenAgencyA}`)
        .send({ agencyId: agencyAId, grantType: 'requirement_slots', quantity: 5, reason: 'Free' });
      expect(denied.status).toBe(403);

      vi.spyOn(BillingService, 'purchaseRequirementSlots').mockResolvedValue({ totalAvailableSlots: 6 } as any);
      const auditSpy = vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);

      const ok = await request(app)
        .post('/api/admin/grant-entitlement')
        .set('Authorization', `Bearer ${tokenSuperAdmin}`)
        .send({ agencyId: agencyAId, grantType: 'requirement_slots', quantity: 2, reason: 'Pilot partner grant' });
      expect(ok.status).toBe(200);
      expect(auditSpy).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'ADMIN_COMPLIMENTARY_ENTITLEMENT_GRANT' })
      );
    });
  });

  // =========================================================================
  // 2. ATOMIC CV REVEAL QUOTA & CONCURRENCY INVARIANT
  // =========================================================================
  describe('2. Atomic CV Reveal Quota & Concurrency Protection', () => {
    it('deduplicates candidateIds and never exceeds package allowance under concurrent reveal calls', async () => {
      const reqId = new mongoose.Types.ObjectId().toString();
      const pkgId = new mongoose.Types.ObjectId();
      const c1 = new mongoose.Types.ObjectId().toString();
      const c2 = new mongoose.Types.ObjectId().toString();
      const c3 = new mongoose.Types.ObjectId().toString();

      const sharedPkg: any = {
        _id: pkgId,
        agencyId: agencyAId,
        requirementId: reqId,
        profileAllowance: 2,
        profilesRevealedCount: 0,
        status: 'active',
        save: vi.fn().mockImplementation(async function (this: any) { return this; }),
      };

      const createdReveals = new Set<string>();
      vi.spyOn(ProfilePackage, 'findOne').mockResolvedValue(sharedPkg);
      vi.spyOn(ProfileReveal, 'find').mockReturnValue({
        lean: vi.fn().mockImplementation(async () =>
          Array.from(createdReveals).map((cid) => ({ candidateId: cid }))
        ),
      } as any);
      vi.spyOn(JobApplication, 'find').mockReturnValue({ lean: vi.fn().mockResolvedValue([]) } as any);
      vi.spyOn(CandidateMatch, 'findOne').mockResolvedValue({ overallScore: 85, save: vi.fn() } as any);
      vi.spyOn(ProfileReveal, 'create').mockImplementation(async (doc: any) => {
        createdReveals.add(doc.candidateId.toString());
        return doc;
      });

      // Fire two concurrent reveal batches (with duplicates!) against a 2-slot package
      const settled = await Promise.allSettled([
        BillingService.revealCandidateProfiles(agencyAId, reqId, [c1, c1, c2], userAId),
        BillingService.revealCandidateProfiles(agencyAId, reqId, [c2, c3], userAId),
      ]);

      const fulfilled = settled.filter((s): s is PromiseFulfilledResult<any> => s.status === 'fulfilled');
      const rejected = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected');

      expect(fulfilled).toHaveLength(1);
      expect(fulfilled[0].value.newlyRevealedCount).toBe(2);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason.message).toContain('Profile package quota exhausted');
      expect(createdReveals.size).toBe(2);
      expect(sharedPkg.profilesRevealedCount).toBe(2);
      expect(sharedPkg.status).toBe('exhausted');
    });

    it('compensates reserved quota if ProfileReveal.create fails', async () => {
      const reqId = new mongoose.Types.ObjectId().toString();
      const c1 = new mongoose.Types.ObjectId().toString();
      const pkg: any = {
        _id: new mongoose.Types.ObjectId(),
        profileAllowance: 5,
        profilesRevealedCount: 0,
        status: 'active',
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(ProfilePackage, 'findOne').mockResolvedValue(pkg);
      vi.spyOn(ProfileReveal, 'find').mockReturnValue({ lean: vi.fn().mockResolvedValue([]) } as any);
      vi.spyOn(JobApplication, 'find').mockReturnValue({ lean: vi.fn().mockResolvedValue([]) } as any);
      vi.spyOn(CandidateMatch, 'findOne').mockResolvedValue(null);
      vi.spyOn(ProfileReveal, 'create').mockRejectedValue(new Error('DB write error'));

      await expect(
        BillingService.revealCandidateProfiles(agencyAId, reqId, [c1], userAId)
      ).rejects.toThrow('DB write error');

      // Quota must be rolled back to 0!
      expect(pkg.profilesRevealedCount).toBe(0);
    });
  });

  // =========================================================================
  // 3. CANDIDATE IDENTITY, PAGINATION & MATCHING INTELLIGENCE PROTECTION
  // =========================================================================
  describe('3. Candidate Identity, Pagination & Matching Intelligence Protection', () => {
    it('hides candidateId, PII, exact scores, and skillMatches for unrevealed matches and enforces max limit=25', async () => {
      const reqId = new mongoose.Types.ObjectId().toString();
      const matchId1 = new mongoose.Types.ObjectId();
      const matchId2 = new mongoose.Types.ObjectId();
      const hiddenCandId = new mongoose.Types.ObjectId();
      const revealedCandId = new mongoose.Types.ObjectId();

      vi.spyOn(JobRequirement, 'findOne').mockResolvedValue({ _id: reqId, agencyId: agencyAId, activePackageId: new mongoose.Types.ObjectId() } as any);
      vi.spyOn(CandidateMatch, 'countDocuments').mockResolvedValue(50);

      const limitSpy = vi.fn().mockResolvedValue([
        {
          _id: matchId1,
          candidateId: { _id: hiddenCandId, fullName: 'Secret Name', email: 'secret@x.com', phone: '9999999999', currentTitle: 'Staff Eng', totalExperienceYears: 7, currentCity: 'Bengaluru', consent: { profileVisibility: 'public_to_agencies', allowResumeSharing: true } },
          overallScore: 92,
          mandatoryPassed: true,
          scoreCategory: '80_plus',
          skillMatches: [{ skillName: 'Node.js', matched: true, evidenceStrength: 'strong' }],
          matchingExplanation: 'Strong Node.js in current project',
          isRevealed: false,
        },
        {
          _id: matchId2,
          candidateId: { _id: revealedCandId, fullName: 'Revealed Name', email: 'rev@x.com', phone: '8888888888', currentTitle: 'Lead Eng', totalExperienceYears: 5, currentCity: 'Pune', consent: { profileVisibility: 'public_to_agencies', allowResumeSharing: true } },
          overallScore: 84,
          mandatoryPassed: true,
          scoreCategory: '80_plus',
          skillMatches: [{ skillName: 'React', matched: true, evidenceStrength: 'strong' }],
          matchingExplanation: 'Strong React in current project',
          isRevealed: true,
        },
      ]);

      const queryChain: any = {
        populate: vi.fn().mockReturnThis(),
        sort: vi.fn().mockReturnThis(),
        skip: vi.fn().mockReturnThis(),
        limit: limitSpy,
      };
      vi.spyOn(CandidateMatch, 'find').mockReturnValue(queryChain);
      vi.spyOn(JobApplication, 'find').mockReturnValue({ select: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([]) }) } as any);

      // Request excessive limit=500 -> must clamp to 25
      const res = await request(app)
        .get(`/api/requirements/${reqId}/matches?limit=500`)
        .set('Authorization', `Bearer ${tokenAgencyA}`);

      expect(res.status).toBe(200);
      expect(res.body.limit).toBe(25);
      expect(limitSpy).toHaveBeenCalledWith(25);

      const [unrevealed, revealed] = res.body.matches;
      // Unrevealed match must NOT leak candidateId, PII, exact score, or skillMatches
      expect(unrevealed.matchId).toBe(matchId1.toString());
      expect(unrevealed.candidateId).toBeUndefined();
      expect(unrevealed.email).toBeUndefined();
      expect(unrevealed.phone).toBeUndefined();
      expect(unrevealed.overallScore).toBeUndefined();
      expect(unrevealed.skillMatches).toBeUndefined();
      expect(unrevealed.matchingExplanation).toBeUndefined();
      expect(unrevealed.scoreCategory).toBe('80_plus');
      expect(JSON.stringify(unrevealed)).not.toContain(hiddenCandId.toString());

      // Revealed match retains full details
      expect(revealed.candidateId).toBe(revealedCandId.toString());
      expect(revealed.email).toBe('rev@x.com');
      expect(revealed.overallScore).toBe(84);
      expect(revealed.skillMatches).toHaveLength(1);
    });
  });

  // =========================================================================
  // 4. JOB ASSIST PAYMENT OWNERSHIP & RESUME DOCUMENT HEADERS
  // =========================================================================
  describe('4. Job Assist Ownership/Idempotency & Resume URL Security', () => {
    it('rejects wrong-owner payment and duplicate fulfillment on /api/candidates/subscribe-job-assist', async () => {
      const orderId = 'order_ja_1';
      const paymentId = 'pay_ja_1';
      const secret = process.env.RAZORPAY_KEY_SECRET || 'workessy_test_secret';
      const sig = crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');

      vi.spyOn(Candidate, 'findOne').mockResolvedValue({ _id: candId, userId: candUserId } as any);

      // Wrong owner -> 403
      vi.spyOn(Payment, 'findOne').mockResolvedValueOnce({
        orderId,
        userId: new mongoose.Types.ObjectId(userBId),
        itemType: 'job_assist',
        status: 'created',
      } as any);
      const wrongOwner = await request(app)
        .post('/api/candidates/subscribe-job-assist')
        .set('Authorization', `Bearer ${tokenCandidate}`)
        .send({ orderId, paymentId, signature: sig });
      expect(wrongOwner.status).toBe(403);

      // Already paid -> idempotent alreadyFulfilled without re-subscribing
      vi.spyOn(Payment, 'findOne').mockResolvedValueOnce({
        orderId,
        userId: new mongoose.Types.ObjectId(candUserId),
        itemType: 'job_assist',
        status: 'paid',
        paymentId,
        fulfillmentStatus: 'fulfilled',
      } as any);
      const subSpy = vi.spyOn(JobAssistService, 'subscribeJobAssist');
      const dupRes = await request(app)
        .post('/api/candidates/subscribe-job-assist')
        .set('Authorization', `Bearer ${tokenCandidate}`)
        .send({ orderId, paymentId, signature: sig });
      expect(dupRes.status).toBe(200);
      expect(dupRes.body.alreadyFulfilled).toBe(true);
      expect(subSpy).not.toHaveBeenCalled();
      vi.spyOn(Payment,'findOne').mockResolvedValueOnce({orderId,userId:new mongoose.Types.ObjectId(candUserId),itemType:'job_assist',status:'created'} as any);
      const pending=await request(app).post('/api/candidates/subscribe-job-assist').set('Authorization','Bearer '+tokenCandidate).send({orderId,paymentId,signature:sig});
      expect(pending.status).toBe(202);
      expect(subSpy).not.toHaveBeenCalled();
      vi.spyOn(Payment,'findOne').mockResolvedValueOnce({orderId,userId:new mongoose.Types.ObjectId(candUserId),itemType:'job_assist',status:'refunded',paymentId} as any);
      const refunded=await request(app).post('/api/candidates/subscribe-job-assist').set('Authorization','Bearer '+tokenCandidate).send({orderId,paymentId,signature:sig});
      expect(refunded.status).toBe(409);

    });

    it('issues short-lived presigned resume URLs (<= 300s) with Cache-Control: no-store', async () => {
      vi.spyOn(Candidate, 'findById').mockResolvedValue({
        _id: candId,
        userId: candUserId,
        internalStoragePath: 'prod/resumes/test.pdf',
        originalFileName: 'test.pdf',
        storageType: 's3',
      } as any);

      const getDownloadSpy = vi.fn().mockResolvedValue('https://s3.us-east-005.backblazeb2.com/workezzy-files/signed');
      StorageServiceFactory.setStorageService({ getDownloadUrl: getDownloadSpy } as any);

      const res = await request(app)
        .get(`/api/candidates/documents/${candId}/resume`)
        .set('Authorization', `Bearer ${tokenCandidate}`);

      expect(res.status).toBe(302);
      expect(res.headers['cache-control']).toContain('no-store');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(getDownloadSpy).toHaveBeenCalledWith('prod/resumes/test.pdf', 'test.pdf', 180);
    });

    it('rejects invalid and cross-requirement matchIds without consuming reveal quota', async () => {
      const reqId = new mongoose.Types.ObjectId().toString();
      const otherMatchId = new mongoose.Types.ObjectId().toString();
      const validPkg = {
        _id: new mongoose.Types.ObjectId(),
        agencyId: new mongoose.Types.ObjectId(agencyAId),
        requirementId: new mongoose.Types.ObjectId(reqId),
        profileAllowance: 30,
        profilesRevealedCount: 0,
        status: 'active',
      };

      vi.spyOn(ProfilePackage, 'findOne').mockResolvedValue(validPkg as any);
      const findOneAndUpdateSpy = vi.spyOn(ProfilePackage, 'findOneAndUpdate');
      vi.spyOn(JobRequirement, 'exists').mockResolvedValue({ _id: reqId } as any);
      vi.spyOn(CandidateMatch, 'find').mockReturnValue({
        select: () => ({ lean: () => Promise.resolve([]) }),
      } as any);
      vi.spyOn(JobApplication, 'find').mockReturnValue({
        select: () => ({ lean: () => Promise.resolve([]) }),
      } as any);

      // Invalid non-ObjectId matchId
      await expect(
        BillingService.revealCandidateProfiles(agencyAId, reqId, ['not-an-object-id'], userAId)
      ).rejects.toThrow(/invalid/i);

      // Cross-requirement matchId when DB connection is active (belongs to another requirement, not reqId)
      const origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
      Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
      try {
        await expect(
          BillingService.revealCandidateProfiles(agencyAId, reqId, [otherMatchId], userAId)
        ).rejects.toThrow(/invalid or do not belong/i);
      } finally {
        if (origReadyState) Object.defineProperty(mongoose.connection, 'readyState', origReadyState);
        else Reflect.deleteProperty(mongoose.connection,'readyState');
      }

      expect(findOneAndUpdateSpy).not.toHaveBeenCalled();
    });
  });
});
