import { Router } from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { requireAuth, requireRole, AuthenticatedRequest } from '../middleware/auth.js';
import { Partner, ReferralAttribution, CommissionLedger } from '../models/Partner.js';
import { Payment } from '../models/Payment.js';
import { Candidate } from '../models/Candidate.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobApplication } from '../models/JobApplication.js';
import { Organization } from '../models/Organization.js';
import { OptimizedResumeVersion } from '../models/OptimizedResumeVersion.js';
import { ChallengeSession } from '../models/RecruiterChallenge.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { AuditLog } from '../models/AuditLog.js';

const router = Router();
router.use(requireAuth);

router.post('/register', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { category, organizationName, collegeName } = req.body || {};
    if (!['b2b_sales', 'career_partner'].includes(category)) {
      return res.status(400).json({ success: false, message: 'category must be b2b_sales or career_partner.' });
    }
    const existing = await Partner.findOne({ userId: req.user!.userId });
    if (existing) {
      return res.json({ success: true, partner: existing });
    }
    const referralCode = `WZK${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const partner = await Partner.create({
      userId: req.user!.userId,
      category,
      status: 'pending',
      referralCode,
      organizationName,
      collegeName,
    });
    res.status(201).json({ success: true, partner });
  } catch (err) {
    next(err);
  }
});

router.get('/dashboard', async (req: AuthenticatedRequest, res, next) => {
  try {
    const partner = await Partner.findOne({ userId: req.user!.userId }).lean<any>();
    if (!partner) return res.status(404).json({ success: false, message: 'Partner account not found.' });

    const [attributions, commissions] = await Promise.all([
      ReferralAttribution.find({ partnerId: partner._id }).select('referredType createdAt').lean(),
      CommissionLedger.find({ partnerId: partner._id }).sort({ createdAt: -1 }).lean<any[]>(),
    ]);

    const sumByStatus = (st: string) =>
      Math.round(commissions.filter((c) => c.status === st).reduce((s, c) => s + (c.commissionAmountRupees || 0), 0) * 100) / 100;

    res.json({
      success: true,
      partner: {
        referralCode: partner.referralCode,
        referralLink: `https://www.workezzy.co.in/?ref=${partner.referralCode}`,
        category: partner.category,
        status: partner.status,
      },
      metrics: {
        verifiedRegistrations: attributions.length,
        paidCustomers: new Set(commissions.map((c) => c.paymentOrderId)).size,
        pendingCommissionRupees: sumByStatus('pending'),
        approvedCommissionRupees: sumByStatus('approved'),
        paidCommissionRupees: sumByStatus('paid'),
        reversedCommissionRupees: sumByStatus('reversed'),
      },
      commissions,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/attribute', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { referralCode, referredType } = req.body || {};
    const partner = await Partner.findOne({ referralCode: String(referralCode || '').trim().toUpperCase(), status: 'approved' }).lean<any>();
    if (!partner) return res.status(404).json({ success: false, message: 'Approved referral code not found.' });

    if (String(partner.userId) === String(req.user!.userId)) {
      return res.status(400).json({ success: false, code: 'SELF_REFERRAL_BLOCKED', message: 'Self-referrals are not permitted.' });
    }
    const existing = await ReferralAttribution.findOne({ referredUserId: req.user!.userId });
    if (existing) {
      return res.status(409).json({ success: false, code: 'DUPLICATE_ATTRIBUTION', message: 'User already attributed.' });
    }

    const settings = await SystemSettings.findOne().select('growthConfig.partnerProgram').lean<any>();
    const windowDays = Number(settings?.growthConfig?.partnerProgram?.attributionWindowDays ?? 30);
    const attr = await ReferralAttribution.create({
      referralCode: partner.referralCode,
      partnerId: partner._id,
      referrerUserId: partner.userId,
      referredUserId: req.user!.userId,
      referredType: referredType === 'recruiter' ? 'recruiter' : 'candidate',
      expiresAt: new Date(Date.now() + windowDays * 86400000),
    });
    res.status(201).json({ success: true, attribution: attr });
  } catch (err) {
    next(err);
  }
});

router.get('/admin/list', requireRole('super_admin'), async (req, res, next) => {
  try {
    const page = Number(req.query.page ?? 1);
    if (!Number.isInteger(page) || page < 1 || page > 1000000) {
      return res.status(400).json({ success: false, message: 'Invalid page.' });
    }
    const rows = await Partner.find().select('organizationName collegeName referralCode category status')
      .sort({ _id: -1 }).skip((page - 1) * 20).limit(21).lean();
    res.json({ partners: rows.slice(0, 20), hasMore: rows.length > 20 });
  } catch (err) {
    next(err);
  }
});

router.patch('/admin/:partnerId/approve', requireRole('super_admin'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const { status } = req.body || {};
    if (!['approved', 'rejected', 'suspended'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid partner status.' });
    }
    const partner = await Partner.findByIdAndUpdate(
      req.params.partnerId,
      { $set: { status, approvedBy: req.user!.userId, approvedAt: new Date() } },
      { new: true }
    );
    if (!partner) return res.status(404).json({ success: false, message: 'Partner not found.' });
    await AuditLog.create({
      userId: req.user!.userId,
      entityType: 'Partner',
      entityId: partner._id,
      action: `partner.${status}`,
    }).catch(() => undefined);
    res.json({ success: true, partner });
  } catch (err) {
    next(err);
  }
});

router.patch('/admin/commission/:commissionId/approve-payout', requireRole('super_admin'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const { status } = req.body || {};
    if (!['approved', 'paid', 'reversed'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid commission status.' });
    }
    const comm = await CommissionLedger.findByIdAndUpdate(
      req.params.commissionId,
      {
        $set: {
          status,
          approvedBy: req.user!.userId,
          approvedAt: new Date(),
          ...(status === 'paid' ? { paidAt: new Date() } : {}),
        },
      },
      { new: true }
    );
    if (!comm) return res.status(404).json({ success: false, message: 'Commission record not found.' });
    res.json({ success: true, commission: comm });
  } catch (err) {
    next(err);
  }
});

/**
 * Super Admin Unified Growth Command Centre (live DB metrics, zero fabricated stats).
 */
router.get('/admin/command-centre', requireRole('super_admin'), async (_req, res, next) => {
  try {
    const [
      verifiedOrgs,
      challengesStarted,
      challengesCompleted,
      paidPayments,
      candidateCount,
      resumeVersionsCount,
      activeJobsCount,
      appsCount,
      partnersCount,
    ] = await Promise.all([
      Organization.countDocuments({ review: 'verified' }),
      ChallengeSession.countDocuments(),
      ChallengeSession.countDocuments({ isValidForPublicStats: true }),
      Payment.find({ status: 'paid' }).select('itemType amountRupees gstAmountRupees totalAmountRupees refundedAmountRupees').lean<any[]>(),
      Candidate.countDocuments(),
      OptimizedResumeVersion.countDocuments(),
      JobRequirement.countDocuments({ status: 'active' }),
      JobApplication.countDocuments(),
      Partner.countDocuments({ status: 'approved' }),
    ]);

    const grossCollectionsInr = paidPayments.reduce((s, p) => s + (p.totalAmountRupees || p.amountRupees || 0), 0);
    const taxesInr = paidPayments.reduce((s, p) => s + (p.gstAmountRupees || 0), 0);
    const refundsInr = paidPayments.reduce((s, p) => s + (p.refundedAmountRupees || 0), 0);
    const netCollectionsExclTaxInr = paidPayments.reduce((s, p) => s + (p.amountRupees || 0), 0) - refundsInr;

    res.json({
      success: true,
      recruiterFunnel: {
        verifiedOrganizations: verifiedOrgs,
        challengesStarted,
        challengesCompleted,
        membershipPurchases: paidPayments.filter((p) => p.itemType === 'seat_membership' || p.itemType === 'membership').length,
      },
      candidateFunnel: {
        registeredCandidates: candidateCount,
        improvedResumePreviews: resumeVersionsCount,
        resumeProPurchases: paidPayments.filter((p) => p.itemType === 'resume_pro').length,
        careerIntelligencePurchases: paidPayments.filter((p) => p.itemType === 'career_intelligence_apply').length,
        resumeProUpgrades: paidPayments.filter((p) => p.itemType === 'resume_pro_upgrade').length,
        applicationsSubmitted: appsCount,
      },
      revenueDashboard: {
        grossCollectionsInr: Math.round(grossCollectionsInr * 100) / 100,
        taxesInr: Math.round(taxesInr * 100) / 100,
        refundsInr: Math.round(refundsInr * 100) / 100,
        netCollectionsExclTaxInr: Math.round(netCollectionsExclTaxInr * 100) / 100,
        note: 'Four-month subscription collections are reported separately from monthly recurring revenue.',
      },
      jobMarketplaceHealth: {
        activeJobs: activeJobsCount,
        totalApplications: appsCount,
        approvedPartners: partnersCount,
      },
    });
  } catch (err) {
    next(err);
  }
});

export default router;
