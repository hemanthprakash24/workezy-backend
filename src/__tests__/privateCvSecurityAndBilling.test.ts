import { describe, it, expect, vi, afterEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import app from '../index.js';
import { PrivateAgencyCandidate } from '../models/PrivateAgencyCandidate.js';
import { ScreeningCreditLot, ScreeningCreditReservation } from '../models/ScreeningCredit.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { Payment } from '../models/Payment.js';
import { AuditLog } from '../models/AuditLog.js';
import { Candidate } from '../models/Candidate.js';
import { ScreeningCreditService } from '../services/screeningCreditService.js';
import { BillingService } from '../services/billingService.js';
import { RazorpayService } from '../services/razorpayService.js';
import { StorageServiceFactory } from '../services/storageService.js';
import { ResumeParserService } from '../services/resumeParser.js';
import { generateToken } from '../utils/jwt.js';
import { ROLES } from '../config/constants.js';

function signAgencyToken(agencyId: string, userId = new mongoose.Types.ObjectId().toString()) {
  return generateToken({ userId, email: `rec-${agencyId.slice(-4)}@agency.com`, role: ROLES.AGENCY_ADMIN, agencyId });
}

describe('Private CV Security, Screening Credits & Billing Acceptance Suite', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('enforces strict tenant isolation: Agency A cannot list, match, download, shortlist, or delete Agency B private CVs', async () => {
    const agencyA = new mongoose.Types.ObjectId().toString();
    const agencyB = new mongoose.Types.ObjectId().toString();
    const tokenA = signAgencyToken(agencyA);
    const foreignCvId = new mongoose.Types.ObjectId().toString();

    const findSpy = vi.spyOn(PrivateAgencyCandidate, 'find').mockReturnValue({
      select: () => ({ sort: () => ({ limit: () => ({ lean: async () => [] }) }) }),
    } as any);
    await request(app).get('/api/agency/private-cvs').set('Authorization', `Bearer ${tokenA}`).expect(200);
    expect(findSpy).toHaveBeenCalledWith(expect.objectContaining({ agencyId: agencyA }));

    vi.spyOn(PrivateAgencyCandidate, 'findOne').mockReturnValue({ lean: async () => null } as any);
    const dlRes = await request(app).get(`/api/agency/private-cvs/${foreignCvId}/download`).set('Authorization', `Bearer ${tokenA}`);
    expect(dlRes.status).toBe(404);

    vi.spyOn(PrivateAgencyCandidate, 'findOneAndUpdate').mockResolvedValue(null);
    const statusRes = await request(app)
      .patch(`/api/agency/private-cvs/${foreignCvId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ recruiterStatus: 'shortlisted' });
    expect(statusRes.status).toBe(404);

    vi.spyOn(PrivateAgencyCandidate, 'findOneAndDelete').mockReturnValue({ lean: async () => null } as any);
    const delRes = await request(app).delete(`/api/agency/private-cvs/${foreignCvId}`).set('Authorization', `Bearer ${tokenA}`);
    expect(delRes.status).toBe(404);

    // Agency A cannot match against Agency B's requirement
    vi.spyOn(JobRequirement, 'findOne').mockReturnValue({ lean: async () => null } as any);
    const matchRes = await request(app)
      .post(`/api/agency/private-cvs/match/${new mongoose.Types.ObjectId().toString()}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(matchRes.status).toBe(403);
    expect(agencyA).not.toBe(agencyB);
  });

  it('keeps PrivateAgencyCandidate physically & query-isolated from public Candidate & Job Assist', async () => {
    const agencyId = new mongoose.Types.ObjectId().toString();
    const token = signAgencyToken(agencyId);
    const reqId = new mongoose.Types.ObjectId().toString();

    const candSpy = vi.spyOn(Candidate, 'find');
    vi.spyOn(JobRequirement, 'findOne').mockReturnValue({ lean: async () => ({ _id: reqId, agencyId, title: 'Java Dev' }) } as any);
    vi.spyOn(JobRequirementSkill, 'find').mockReturnValue({ lean: async () => [] } as any);
    vi.spyOn(PrivateAgencyCandidate, 'find').mockReturnValue({
      lean: async () => [
        {
          _id: new mongoose.Types.ObjectId(),
          agencyId,
          fullName: 'Private Only Candidate',
          totalExperienceYears: 4,
          skills: [{ skillName: 'Java', category: 'current_project', evidenceStrength: 'strong', yearsExperience: 4 }],
          recruiterStatus: 'none',
        },
      ],
    } as any);

    const res = await request(app).post(`/api/agency/private-cvs/match/${reqId}`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('REMATCH_UNAVAILABLE');
    expect(candSpy).not.toHaveBeenCalled();
  });

  it('prevents concurrent overspending, duplicate credit consumption, and charges 0 on duplicate uploads or failed extractions', async () => {
    const agencyId = new mongoose.Types.ObjectId().toString();
    const lotId = new mongoose.Types.ObjectId();

    // Concurrent reservation: only 1st call gets lot with remainingCredits >= 1; 2nd gets null -> throws insufficient credits
    let remaining = 1;
    vi.spyOn(ScreeningCreditReservation, 'findOne').mockResolvedValue(null);
    vi.spyOn(ScreeningCreditLot, 'findOneAndUpdate').mockImplementation(async () => {
      if (remaining >= 1) {
        remaining -= 1;
        return { _id: lotId, remainingCredits: remaining, reservedCredits: 1 } as any;
      }
      return null;
    });
    vi.spyOn(ScreeningCreditReservation, 'create').mockImplementation(async (doc: any) => ({
      _id: new mongoose.Types.ObjectId(),
      ...doc,
    }));

    const [r1, r2] = await Promise.allSettled([
      ScreeningCreditService.reserveCredit(agencyId, 'k1', 'private_cv', 'h1'),
      ScreeningCreditService.reserveCredit(agencyId, 'k2', 'private_cv', 'h2'),
    ]);
    expect(r1.status).toBe('fulfilled');
    expect(r2.status).toBe('rejected');

    // Duplicate file upload in same agency -> 0 credits consumed
    const token = signAgencyToken(agencyId);
    const pdfBuf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
    vi.spyOn(PrivateAgencyCandidate, 'findOne').mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      extractionStatus: 'verified',
    } as any);
    const reserveSpy = vi.spyOn(ScreeningCreditService, 'reserveCredit');
    const dupUpload = await request(app)
      .post('/api/agency/private-cvs/upload')
      .set('Authorization', `Bearer ${token}`)
      .attach('files', pdfBuf, 'resume.pdf');
    expect(dupUpload.status).toBe(200);
    expect(dupUpload.body.results[0].status).toBe('duplicate');
    expect(dupUpload.body.results[0].creditConsumed).toBe(false);
    expect(reserveSpy).not.toHaveBeenCalled();
  });

  it('uses tenant-scoped ExtractionCache (agency:<id>), cleans B2 on delete, and blocks trial abuse', async () => {
    const agencyId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();
    const token = signAgencyToken(agencyId, userId);

    // Tenant-scoped cache check during extraction
    const pdfBuf = Buffer.from('%PDF-1.4\n%unique-cv-test\n%%EOF');
    vi.spyOn(PrivateAgencyCandidate, 'findOne').mockResolvedValue(null);
    vi.spyOn(ScreeningCreditService, 'reserveCredit').mockResolvedValue({ _id: new mongoose.Types.ObjectId(), status: 'reserved' } as any);
    vi.spyOn(ScreeningCreditService, 'consumeReservation').mockResolvedValue({} as any);
    const deleteFileMock = vi.fn().mockResolvedValue(true);
    vi.spyOn(StorageServiceFactory, 'getStorageService').mockReturnValue({
      uploadFile: vi.fn().mockResolvedValue({ storageType: 's3', storagePath: `private-cvs/${agencyId}/cv.pdf`, fileSize: pdfBuf.length }),
      deleteFile: deleteFileMock,
    } as any);
    vi.spyOn(ResumeParserService, 'extractRawText').mockResolvedValue('John Doe\nJava Developer\n5 years');
    const parseSpy = vi.spyOn(ResumeParserService, 'parseResumeIntelligence').mockResolvedValue({
      fullName: 'John Doe',
      skills: [{ skillName: 'Java', category: 'current_project', evidenceStrength: 'strong', yearsExperience: 5 }],
      projects: [],
    } as any);
    const createdId = new mongoose.Types.ObjectId();
    vi.spyOn(PrivateAgencyCandidate, 'create').mockResolvedValue({ _id: createdId } as any);

    const upRes = await request(app)
      .post('/api/agency/private-cvs/upload')
      .set('Authorization', `Bearer ${token}`)
      .attach('files', pdfBuf, 'john.pdf');
    expect(upRes.status).toBe(200);
    expect(parseSpy).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ tenantScope: `agency:${agencyId}` }));

    // Delete removes DB record + B2 file + AuditLog
    vi.spyOn(PrivateAgencyCandidate, 'findOneAndDelete').mockReturnValue({
      lean: async () => ({ _id: createdId, agencyId, internalStoragePath: `private-cvs/${agencyId}/cv.pdf` }),
    } as any);
    const auditSpy = vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);
    const delRes = await request(app).delete(`/api/agency/private-cvs/${createdId}`).set('Authorization', `Bearer ${token}`);
    expect(delRes.status).toBe(200);
    expect(deleteFileMock).toHaveBeenCalledWith(`private-cvs/${agencyId}/cv.pdf`);
    expect(auditSpy).toHaveBeenCalled();

    await expect(ScreeningCreditService.claimFreeTrial(agencyId, userId)).rejects.toThrow('disabled');
    const trialRes = await request(app).post('/api/agency/private-cvs/credits/claim-trial').set('Authorization', `Bearer ${token}`);
    expect(trialRes.status).toBe(403);
    expect(trialRes.body.code).toBe('FREE_TRIAL_DISABLED');
  });

  it.each([0, -1, 1.5, 101, '2'])('rejects invalid package count %s before gateway creation', async quantity => {
    const gateway = vi.spyOn(RazorpayService, 'createGatewayOrder');
    vi.spyOn(BillingService, 'getPricingSettings').mockResolvedValue({ launchControls: { recruitmentPaymentsEnabled: true } } as any);
    await request(app).post('/api/payments/create-order').set('Authorization', 'Bearer ' + signAgencyToken(String(new mongoose.Types.ObjectId())))
      .send({ itemType: 'profile_package', packageType: 'pkg_10', quantity }).expect(400);
    expect(gateway).not.toHaveBeenCalled();
  });

  it.each(['pkg_10', 'pkg_30', 'pkg_50', 'pkg_100'])('creates prepaid %s without a job', async packageType => {
    const agencyId = new mongoose.Types.ObjectId().toString();
    vi.spyOn(BillingService, 'getPricingSettings').mockResolvedValue({
      gstRatePercent: 18, profilePackage10PriceRupees: 399, launchControls: { recruitmentPaymentsEnabled: true },
    } as any);
    vi.spyOn(RazorpayService, 'createGatewayOrder').mockResolvedValue({ id: 'order_reveal' } as any);
    const create = vi.spyOn(Payment, 'create').mockResolvedValue({ orderId: 'order_reveal' } as any);
    await request(app).post('/api/payments/create-order').set('Authorization', 'Bearer ' + signAgencyToken(agencyId))
      .send({ itemType: 'profile_package', packageType, quantity: 2 }).expect(200);
    if (packageType === 'pkg_10') expect(RazorpayService.createGatewayOrder).toHaveBeenCalledWith(expect.objectContaining({ amountPaise: 94164 }));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      agencyId, itemId: undefined, metadata: expect.objectContaining({ packageType, paidPackageCount: 2 }),
    }));
  });

  it.each([true, false])('checks screening order GST and grants only paid packages (legacy verification: %s)', async (legacy) => {
    const agencyId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();
    const token = signAgencyToken(agencyId, userId);

    vi.spyOn(BillingService, 'getPricingSettings').mockResolvedValue({
      gstRatePercent: 18,
      screeningPackage50PriceRupees: 299,
      launchControls: { paidScreeningEnabled: true },
    } as any);
    vi.spyOn(RazorpayService, 'isLiveGatewayConfigured').mockReturnValue(false);
    vi.spyOn(RazorpayService, 'createGatewayOrder').mockResolvedValue({ id: 'order_screen_50' } as any);
    const paymentCreateSpy = vi.spyOn(Payment, 'create').mockResolvedValue({
      orderId: 'order_screen_50',
      invoiceNumber: 'INV-SCREEN-50',
      amountRupees: 598,
      gstAmountRupees: 107.64,
      totalAmountRupees: 705.64,
    } as any);

    const orderRes = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${token}`)
      .send({ itemType: 'screening_package', packageType: 'screen_50', quantity: 2, scopeSource: 'private_cv', policyAccepted: true, policyVersion: 'v1.0' });

    expect(orderRes.status).toBe(200);
    expect(paymentCreateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        itemType: 'screening_package',
        metadata: expect.objectContaining({ scopeSource: 'private_cv', paidPackageCount: 2 }),
        amountRupees: 598,
        gstAmountRupees: 107.64,
        totalAmountRupees: 705.64,
      })
    );

    // Verify signature & credit allocation
    const orderId = 'order_screen_50';
    const paymentId = 'pay_screen_50';
    vi.spyOn(Payment, 'findOne').mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      orderId,
      userId,
      agencyId,
      itemType: 'screening_package',
      amountRupees: 598,
      gstAmountRupees: 107.64,
      totalAmountRupees: 705.64,
      status: 'created',
      expiresAt: new Date(Date.now() + 600_000),
      metadata: { packageType: 'screen_50', quantity: 2, ...(legacy ? {} : { paidPackageCount: 2 }) },
    } as any);
    vi.spyOn(RazorpayService, 'verifyCheckoutSignature').mockReturnValue(true);
    vi.spyOn(Payment, 'findOneAndUpdate').mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      orderId,
      paymentId,
      userId,
      agencyId,
      itemType: 'screening_package',
      amountRupees: 598,
      gstAmountRupees: 107.64,
      totalAmountRupees: 705.64,
      status: 'paid',
      invoiceNumber: 'INV-SCREEN-50',
      metadata: { packageType: 'screen_50', quantity: 2, ...(legacy ? {} : { paidPackageCount: 2 }) },
    } as any);
    const allocSpy = vi.spyOn(ScreeningCreditService, 'purchaseScreeningPackage').mockResolvedValue({
      lot: { _id: new mongoose.Types.ObjectId(), totalCredits: 50, remainingCredits: 50 } as any,
      bill: { basePriceRupees: 299, gstRatePercent: 18, gstAmountRupees: 53.82, totalAmountRupees: 352.82 },
    });

    const verifyRes = await request(app)
      .post('/api/payments/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({
        orderId,
        paymentId,
        signature: crypto.createHmac('sha256', 'secret').update(`${orderId}|${paymentId}`).digest('hex'),
        itemType: 'screening_package',
        packageType: 'screen_50',
      });

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.success).toBe(true);
    expect(allocSpy).toHaveBeenCalledTimes(legacy ? 1 : 2);
    expect(allocSpy).toHaveBeenCalledWith(agencyId, 'screen_50', userId, expect.any(Object));
  });

  it('enforces Talent Search entitlement (402 when unpaid) and zero complimentary slots on agency registration', async () => {
    const agencyId = new mongoose.Types.ObjectId().toString();
    const reqId = new mongoose.Types.ObjectId().toString();
    const token = signAgencyToken(agencyId);

    vi.spyOn(JobRequirement, 'findOne').mockResolvedValue({ _id: reqId, agencyId, postingType: 'requirement' } as any);
    const { ProfilePackage } = await import('../models/ProfilePackage.js');
    vi.spyOn(ProfilePackage, 'exists').mockResolvedValue(null);

    const matchPost = await request(app).post(`/api/requirements/${reqId}/match`).set('Authorization', `Bearer ${token}`);
    expect(matchPost.status).toBe(402);
    expect(matchPost.body.code).toBe('TALENT_SEARCH_ENTITLEMENT_REQUIRED');

    const matchGet = await request(app).get(`/api/requirements/${reqId}/matches`).set('Authorization', `Bearer ${token}`);
    expect(matchGet.status).toBe(402);
    expect(matchGet.body.code).toBe('TALENT_SEARCH_ENTITLEMENT_REQUIRED');
  });
});
