import { Router } from 'express';
import mongoose from 'mongoose';
import rateLimit from 'express-rate-limit';
import { requireAuth, requireRole, AuthenticatedRequest } from '../middleware/auth.js';
import {
  Partner,
  PartnerRelationshipHistory,
  ReferralAttribution,
  CommissionRule,
  CommissionLedger,
  PayoutRequest,
  UNIFIED_PARTNER_TYPES,
  UNIFIED_PRODUCTS,
  UnifiedPartnerType,
} from '../models/Partner.js';
import { Payment } from '../models/Payment.js';
import { User } from '../models/User.js';
import { Candidate } from '../models/Candidate.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobApplication } from '../models/JobApplication.js';
import { Organization } from '../models/Organization.js';
import { OptimizedResumeVersion } from '../models/OptimizedResumeVersion.js';
import { ChallengeSession } from '../models/RecruiterChallenge.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { AuditLog } from '../models/AuditLog.js';
import {
  ReferralError,
  buildProductReferralUrls,
  createPartnerPayoutRequest,
  generateUniqueReferralCode,
  normalizeReferralCode,
  validateCustomAliasFormat,
  validateReferralCodeForCheckout,
} from '../services/referralCommissionService.js';

const router = Router();

const validateRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
});

const partnerMutationLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
});

// Public / pre-auth referral code validation (strictly non-PII)
router.get('/validate', validateRateLimit, async (req, res, next) => {
  try {
    const code = normalizeReferralCode(req.query.code);
    const productRaw = String(req.query.product || 'hiresmart');
    const product = (UNIFIED_PRODUCTS as readonly string[]).includes(productRaw)
      ? (productRaw as (typeof UNIFIED_PRODUCTS)[number])
      : 'hiresmart';
    if (!code) {
      return res.status(400).json({ success: false, valid: false, message: 'Referral code is required.' });
    }
    const result = await validateReferralCodeForCheckout({
      referralCode: code,
      product,
      skuOrPlan: req.query.sku ? String(req.query.sku) : undefined,
    });
    return res.json({
      success: true,
      valid: true,
      referralCode: result.referralCode,
      partnerType: result.partnerType,
      displayLabel: result.displayLabel,
    });
  } catch (err) {
    if (err instanceof ReferralError) {
      return res.status(err.statusCode).json({
        success: false,
        valid: false,
        code: err.code,
        message: err.message,
      });
    }
    next(err);
  }
});

router.use(requireAuth);

router.post('/register', partnerMutationLimit, async (req: AuthenticatedRequest, res, next) => {
  try {
    const { category, partnerType, organizationName, collegeName, city, contactPhone } = req.body || {};
    const resolvedPartnerType: UnifiedPartnerType = (UNIFIED_PARTNER_TYPES as readonly string[]).includes(partnerType)
      ? partnerType
      : category === 'career_partner'
        ? 'career_partner'
        : 'b2b_sales';
    const resolvedCategory: 'b2b_sales' | 'career_partner' =
      category === 'career_partner' || resolvedPartnerType === 'career_partner'
        ? 'career_partner'
        : 'b2b_sales';

    if (
      !['b2b_sales', 'career_partner'].includes(resolvedCategory) ||
      !(UNIFIED_PARTNER_TYPES as readonly string[]).includes(resolvedPartnerType)
    ) {
      return res.status(400).json({ success: false, message: 'Invalid partner category or partnerType.' });
    }
    if (resolvedPartnerType === 'direct_salesperson') {
      return res.status(403).json({
        success: false,
        message: 'Direct salesperson accounts must be provisioned by Super Admin.',
      });
    }

    const existing = await Partner.findOne({ userId: req.user!.userId });
    if (existing) {
      return res.json({ success: true, partner: existing });
    }

    const prefixMap: Record<string, string> = {
      freelancer: 'FRL',
      shop: 'SHP',
      cctv_agency: 'CCTV',
      b2b_sales: 'WZK',
      career_partner: 'WZK',
    };
    const referralCode = await generateUniqueReferralCode(prefixMap[resolvedPartnerType] || 'WZK');
    const partner = await Partner.create({
      userId: req.user!.userId,
      category: resolvedCategory,
      partnerType: resolvedPartnerType,
      status: 'pending',
      referralCode,
      organizationName: typeof organizationName === 'string' ? organizationName.trim().slice(0, 120) : undefined,
      collegeName: typeof collegeName === 'string' ? collegeName.trim().slice(0, 120) : undefined,
      city: typeof city === 'string' ? city.trim().slice(0, 80) : undefined,
      contactPhone: typeof contactPhone === 'string' ? contactPhone.trim().slice(0, 24) : undefined,
    });

    await AuditLog.create({
      userId: req.user!.userId,
      entityType: 'Partner',
      entityId: partner._id,
      action: 'partner.registered',
      details: { partnerType: resolvedPartnerType, referralCode },
    }).catch(() => undefined);

    res.status(201).json({ success: true, partner });
  } catch (err) {
    next(err);
  }
});

// Approved partner self-creates/updates custom referral alias or regenerates collision-resistant code
router.patch('/code', partnerMutationLimit, async (req: AuthenticatedRequest, res, next) => {
  try {
    const partner = await Partner.findOne({ userId: req.user!.userId });
    if (!partner) return res.status(404).json({ success: false, message: 'Partner account not found.' });
    if (partner.status !== 'approved') {
      return res.status(403).json({ success: false, message: 'Only approved active partners can customize their referral code.' });
    }

    const { customAlias, regenerate } = req.body || {};
    let nextCode: string;
    if (regenerate === true) {
      nextCode = await generateUniqueReferralCode(partner.partnerType.slice(0, 3).toUpperCase());
    } else if (typeof customAlias === 'string' && customAlias.trim()) {
      nextCode = validateCustomAliasFormat(customAlias);
      const conflict = await Partner.findOne({ referralCode: nextCode, _id: { $ne: partner._id } }).lean();
      if (conflict) {
        return res.status(409).json({ success: false, code: 'ALIAS_TAKEN', message: 'This referral code is already in use.' });
      }
      partner.customAlias = nextCode;
    } else {
      return res.status(400).json({ success: false, message: 'Provide customAlias or regenerate=true.' });
    }

    const previousCode = partner.referralCode;
    partner.referralCode = nextCode;
    await partner.save();

    await AuditLog.create({
      userId: req.user!.userId,
      entityType: 'Partner',
      entityId: partner._id,
      action: 'partner.code_updated',
      details: { previousCode, nextCode },
    }).catch(() => undefined);

    res.json({
      success: true,
      referralCode: partner.referralCode,
      productUrls: buildProductReferralUrls(partner.referralCode),
    });
  } catch (err) {
    if (err instanceof ReferralError) {
      return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
    }
    next(err);
  }
});

// Freelancer onboards a shop or CCTV agency assigned to them (no commission for onboarding)
router.post('/onboard-shop', partnerMutationLimit, async (req: AuthenticatedRequest, res, next) => {
  try {
    const freelancer = await Partner.findOne({ userId: req.user!.userId }).lean<any>();
    if (!freelancer) return res.status(404).json({ success: false, message: 'Partner account not found.' });
    if (freelancer.status !== 'approved' || !['freelancer', 'b2b_sales'].includes(freelancer.partnerType)) {
      return res.status(403).json({
        success: false,
        message: 'Only approved freelancers can onboard assigned shops or CCTV agencies.',
      });
    }

    const { partnerEmail, partnerType, organizationName, city, contactPhone } = req.body || {};
    const targetEmail = String(partnerEmail || '').trim().toLowerCase();
    const targetType: UnifiedPartnerType = partnerType === 'cctv_agency' ? 'cctv_agency' : 'shop';
    if (!targetEmail || !organizationName) {
      return res.status(400).json({ success: false, message: 'partnerEmail and organizationName are required.' });
    }

    const targetUser = await User.findOne({ email: targetEmail }).select('_id email').lean<any>();
    if (!targetUser) {
      return res.status(404).json({
        success: false,
        message: 'Target partner user account not found. Ask them to register an account first.',
      });
    }
    if (String(targetUser._id) === String(req.user!.userId)) {
      return res.status(400).json({ success: false, code: 'SELF_ONBOARD_BLOCKED', message: 'Cannot onboard yourself as a shop.' });
    }

    const existingPartner = await Partner.findOne({ userId: targetUser._id });
    if (existingPartner) {
      return res.status(409).json({
        success: false,
        message: 'This user already has a partner profile.',
      });
    }

    const referralCode = await generateUniqueReferralCode(targetType === 'cctv_agency' ? 'CCTV' : 'SHP');
    const shopPartner = await Partner.create({
      userId: targetUser._id,
      category: 'b2b_sales',
      partnerType: targetType,
      status: 'pending',
      referralCode,
      organizationName: String(organizationName).trim().slice(0, 120),
      city: typeof city === 'string' ? city.trim().slice(0, 80) : undefined,
      contactPhone: typeof contactPhone === 'string' ? contactPhone.trim().slice(0, 24) : undefined,
      parentPartnerId: freelancer._id,
      parentAssignmentStatus: 'pending',
    });

    await PartnerRelationshipHistory.create({
      childPartnerId: shopPartner._id,
      newParentPartnerId: freelancer._id,
      status: 'pending',
      changedBy: req.user!.userId,
      reason: 'Freelancer onboarded partner',
    });

    res.status(201).json({
      success: true,
      partner: {
        _id: shopPartner._id,
        partnerType: shopPartner.partnerType,
        organizationName: shopPartner.organizationName,
        status: shopPartner.status,
        parentAssignmentStatus: shopPartner.parentAssignmentStatus,
        referralCode: shopPartner.referralCode,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/dashboard', async (req: AuthenticatedRequest, res, next) => {
  try {
    const partner = await Partner.findOne({ userId: req.user!.userId }).lean<any>();
    if (!partner) return res.status(404).json({ success: false, message: 'Partner account not found.' });

    const { product, status: statusFilter } = req.query;
    const ledgerQuery: Record<string, any> = { partnerId: partner._id };
    if (product && (UNIFIED_PRODUCTS as readonly string[]).includes(String(product))) {
      ledgerQuery.product = String(product);
    }
    if (statusFilter && ['pending', 'approved', 'paid', 'reversed'].includes(String(statusFilter))) {
      ledgerQuery.status = String(statusFilter);
    }

    const [attributions, allCommissions, filteredCommissions, payoutRequests, assignedShops] = await Promise.all([
      ReferralAttribution.find({ partnerId: partner._id }).select('referredType createdAt').lean(),
      CommissionLedger.find({ partnerId: partner._id }).lean<any[]>(),
      CommissionLedger.find(ledgerQuery)
        .select(
          'paymentOrderId commissionComponent productCode product skuOrPlan beneficiaryRole eligibleRevenuePaise eligibleRevenueRupees commissionRatePercent commissionAmountPaise commissionAmountRupees reversedAmountPaise clawbackAmountPaise status eligibleForPayoutAt offPlatformPaidRef isRenewal createdAt paidAt'
        )
        .sort({ createdAt: -1 })
        .limit(200)
        .lean<any[]>(),
      PayoutRequest.find({ partnerId: partner._id }).sort({ createdAt: -1 }).limit(50).lean<any[]>(),
      Partner.find({ parentPartnerId: partner._id })
        .select('organizationName partnerType status parentAssignmentStatus city createdAt')
        .lean<any[]>(),
    ]);

    const sumPaise = (st: string) =>
      allCommissions
        .filter((c) => c.status === st)
        .reduce((s, c) => s + (c.commissionAmountPaise ?? Math.round((c.commissionAmountRupees || 0) * 100)), 0);

    // Aggregate per assigned shop (zero buyer PII)
    const assignedShopAggregates = await Promise.all(
      assignedShops.map(async (shop) => {
        const overrideEntries = allCommissions.filter(
          (c) => String(c.sourcePartnerId || '') === String(shop._id)
        );
        const shopPurchaseCount = await CommissionLedger.countDocuments({
          partnerId: shop._id,
          beneficiaryRole: 'primary',
        });
        return {
          shopPartnerId: String(shop._id),
          organizationName: shop.organizationName || 'Partner Shop',
          partnerType: shop.partnerType,
          status: shop.status,
          parentAssignmentStatus: shop.parentAssignmentStatus,
          city: shop.city,
          attributedPurchases: shopPurchaseCount,
          freelancerOverrideEarnedPaise: overrideEntries
            .filter((e) => e.status !== 'reversed')
            .reduce((s, e) => s + (e.commissionAmountPaise || 0), 0),
        };
      })
    );

    const pendingPaise = sumPaise('pending');
    const approvedPaise = sumPaise('approved');
    const paidPaise = sumPaise('paid');
    const reversedPaise = sumPaise('reversed');

    res.json({
      success: true,
      partner: {
        _id: partner._id,
        referralCode: partner.referralCode,
        referralLink: `https://www.workezzy.co.in/?ref=${partner.referralCode}`,
        productUrls: buildProductReferralUrls(partner.referralCode),
        category: partner.category,
        partnerType: partner.partnerType,
        organizationName: partner.organizationName,
        city: partner.city,
        status: partner.status,
        parentAssignmentStatus: partner.parentAssignmentStatus,
        clawbackBalancePaise: partner.clawbackBalancePaise || 0,
      },
      metrics: {
        verifiedRegistrations: attributions.length,
        paidCustomers: new Set(allCommissions.map((c) => c.paymentOrderId)).size,
        attributedPurchases: allCommissions.length,
        pendingCommissionPaise: pendingPaise,
        approvedCommissionPaise: approvedPaise,
        paidCommissionPaise: paidPaise,
        reversedCommissionPaise: reversedPaise,
        clawbackBalancePaise: partner.clawbackBalancePaise || 0,
        pendingCommissionRupees: Math.round(pendingPaise) / 100,
        approvedCommissionRupees: Math.round(approvedPaise) / 100,
        paidCommissionRupees: Math.round(paidPaise) / 100,
        reversedCommissionRupees: Math.round(reversedPaise) / 100,
      },
      commissions: filteredCommissions,
      payoutRequests,
      assignedPartnersAggregate: assignedShopAggregates,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/payout-request', partnerMutationLimit, async (req: AuthenticatedRequest, res, next) => {
  try {
    const partner = await Partner.findOne({ userId: req.user!.userId }).lean<any>();
    if (!partner) return res.status(404).json({ success: false, message: 'Partner account not found.' });
    const payout = await createPartnerPayoutRequest(String(partner._id));
    res.status(201).json({ success: true, payoutRequest: payout });
  } catch (err) {
    if (err instanceof ReferralError) {
      return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
    }
    next(err);
  }
});

router.post('/attribute', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { referralCode, referredType } = req.body || {};
    const partner = await Partner.findOne({
      referralCode: normalizeReferralCode(referralCode),
      status: 'approved',
    }).lean<any>();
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

// ================= SUPER ADMIN ENDPOINTS =================

router.get('/admin/list', requireRole('super_admin'), async (req, res, next) => {
  try {
    const page = Number(req.query.page ?? 1);
    if (!Number.isInteger(page) || page < 1 || page > 1000000) {
      return res.status(400).json({ success: false, message: 'Invalid page.' });
    }
    const filter: Record<string, any> = {};
    if (req.query.status && ['pending', 'approved', 'rejected', 'suspended'].includes(String(req.query.status))) {
      filter.status = String(req.query.status);
    }
    if (req.query.partnerType && (UNIFIED_PARTNER_TYPES as readonly string[]).includes(String(req.query.partnerType))) {
      filter.partnerType = String(req.query.partnerType);
    }
    const rows = await Partner.find(filter)
      .select(
        'userId organizationName collegeName city contactPhone referralCode category partnerType status parentPartnerId parentAssignmentStatus clawbackBalancePaise approvedAt createdAt'
      )
      .populate('parentPartnerId', 'organizationName referralCode partnerType')
      .sort({ _id: -1 })
      .skip((page - 1) * 20)
      .limit(21)
      .lean();
    res.json({ partners: rows.slice(0, 20), hasMore: rows.length > 20 });
  } catch (err) {
    next(err);
  }
});

router.patch('/admin/:partnerId/approve', requireRole('super_admin'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const { status, reason } = req.body || {};
    if (!['approved', 'rejected', 'suspended'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid partner status.' });
    }
    const update: Record<string, any> = {
      status,
      approvedBy: req.user!.userId,
      approvedAt: new Date(),
    };
    if (status === 'suspended') {
      update.suspendedAt = new Date();
      update.suspendedBy = req.user!.userId;
      update.suspendedReason = typeof reason === 'string' ? reason.trim().slice(0, 250) : 'Suspended by Super Admin';
    }
    const partner = await Partner.findByIdAndUpdate(req.params.partnerId, { $set: update }, { new: true });
    if (!partner) return res.status(404).json({ success: false, message: 'Partner not found.' });
    await AuditLog.create({
      userId: req.user!.userId,
      entityType: 'Partner',
      entityId: partner._id,
      action: `partner.${status}`,
      details: { reason },
    }).catch(() => undefined);
    res.json({ success: true, partner });
  } catch (err) {
    next(err);
  }
});

// Approve or reassign freelancer -> shop relationship (historical attribution remains immutable)
router.patch('/admin/:partnerId/reassign', requireRole('super_admin'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const { parentPartnerId, assignmentStatus, reason } = req.body || {};
    const partner = await Partner.findById(req.params.partnerId);
    if (!partner) return res.status(404).json({ success: false, message: 'Partner not found.' });

    const previousParent = partner.parentPartnerId;
    let nextParent: mongoose.Types.ObjectId | undefined = previousParent;
    if (parentPartnerId === null || parentPartnerId === '') {
      nextParent = undefined;
    } else if (parentPartnerId) {
      if (!mongoose.isValidObjectId(parentPartnerId) || String(parentPartnerId) === String(partner._id)) {
        return res.status(400).json({ success: false, message: 'Invalid parentPartnerId.' });
      }
      const parentDoc = await Partner.findById(parentPartnerId).select('_id partnerType status').lean<any>();
      if (!parentDoc) return res.status(404).json({ success: false, message: 'Parent freelancer partner not found.' });
      nextParent = parentDoc._id;
    }

    const nextStatus = ['approved', 'rejected', 'pending', 'none'].includes(assignmentStatus)
      ? assignmentStatus
      : nextParent
        ? 'approved'
        : 'none';

    partner.parentPartnerId = nextParent;
    partner.parentAssignmentStatus = nextStatus;
    await partner.save();

    await PartnerRelationshipHistory.create({
      childPartnerId: partner._id,
      previousParentPartnerId: previousParent,
      newParentPartnerId: nextParent,
      status: nextStatus === 'rejected' ? 'rejected' : previousParent && String(previousParent) !== String(nextParent) ? 'reassigned' : 'approved',
      changedBy: req.user!.userId,
      reason: typeof reason === 'string' ? reason.trim().slice(0, 250) : 'Admin relationship update',
    });

    await AuditLog.create({
      userId: req.user!.userId,
      entityType: 'Partner',
      entityId: partner._id,
      action: 'partner.relationship_updated',
      details: { previousParent, nextParent, nextStatus, reason },
    }).catch(() => undefined);

    res.json({ success: true, partner });
  } catch (err) {
    next(err);
  }
});

// Versioned Commission Rules Management
router.get('/admin/rules', requireRole('super_admin'), async (req, res, next) => {
  try {
    const filter: Record<string, any> = {};
    if (req.query.activeOnly === 'true') filter.isActive = true;
    const rules = await CommissionRule.find(filter).sort({ ruleKey: 1, version: -1 }).limit(200).lean();
    res.json({ success: true, rules });
  } catch (err) {
    next(err);
  }
});

router.post('/admin/rules', requireRole('super_admin'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const {
      channelType,
      product,
      skuOrPlan = '*',
      partnerType,
      beneficiaryRole = 'primary',
      calculationType,
      flatAmountPaise = 0,
      percentBps = 0,
      isRenewal = null,
      holdingPeriodDays = 14,
      effectiveFrom,
      effectiveTo,
      approveImmediately = false,
      notes,
    } = req.body || {};

    if (!['partner_referral', 'direct_salesperson'].includes(channelType)) {
      return res.status(400).json({ success: false, message: 'Invalid channelType.' });
    }
    if (!['cyber_thad', 'hiresmart', 'ai_chiefs', '*'].includes(product)) {
      return res.status(400).json({ success: false, message: 'Invalid product.' });
    }
    if (!(UNIFIED_PARTNER_TYPES as readonly string[]).includes(partnerType)) {
      return res.status(400).json({ success: false, message: 'Invalid partnerType.' });
    }
    if (!['primary', 'parent_freelancer'].includes(beneficiaryRole)) {
      return res.status(400).json({ success: false, message: 'Invalid beneficiaryRole.' });
    }
    if (!['flat_paise', 'percent_bps'].includes(calculationType)) {
      return res.status(400).json({ success: false, message: 'Invalid calculationType.' });
    }
    if (calculationType === 'flat_paise' && (!Number.isSafeInteger(flatAmountPaise) || flatAmountPaise < 0)) {
      return res.status(400).json({ success: false, message: 'flatAmountPaise must be a non-negative integer.' });
    }
    if (calculationType === 'percent_bps' && (!Number.isSafeInteger(percentBps) || percentBps < 0 || percentBps > 10000)) {
      return res.status(400).json({ success: false, message: 'percentBps must be an integer between 0 and 10000.' });
    }

    const cleanSku = String(skuOrPlan || '*').trim() || '*';
    const renewalTag = isRenewal === true ? 'renewal' : isRenewal === false ? 'initial' : 'any';
    const ruleKey = `${channelType}:${product}:${cleanSku}:${partnerType}:${beneficiaryRole}:${renewalTag}`;

    const latest = await CommissionRule.findOne({ ruleKey }).sort({ version: -1 }).lean<any>();
    const nextVersion = latest ? latest.version + 1 : 1;

    await CommissionRule.updateMany({ ruleKey, isActive: true }, { $set: { isActive: false } });

    const rule = await CommissionRule.create({
      ruleKey,
      version: nextVersion,
      isActive: true,
      approved: Boolean(approveImmediately),
      approvedBy: approveImmediately ? req.user!.userId : undefined,
      approvedAt: approveImmediately ? new Date() : undefined,
      channelType,
      product,
      skuOrPlan: cleanSku,
      partnerType,
      beneficiaryRole,
      calculationType,
      flatAmountPaise: calculationType === 'flat_paise' ? flatAmountPaise : 0,
      percentBps: calculationType === 'percent_bps' ? percentBps : 0,
      isRenewal: isRenewal === true ? true : isRenewal === false ? false : null,
      holdingPeriodDays: Math.max(0, Math.min(365, Math.round(Number(holdingPeriodDays) || 0))),
      effectiveFrom: effectiveFrom ? new Date(effectiveFrom) : new Date(),
      effectiveTo: effectiveTo ? new Date(effectiveTo) : undefined,
      createdBy: req.user!.userId,
      notes: typeof notes === 'string' ? notes.trim().slice(0, 300) : undefined,
    });

    await AuditLog.create({
      userId: req.user!.userId,
      entityType: 'CommissionRule',
      entityId: rule._id,
      action: 'commission_rule.created',
      details: { ruleKey, version: nextVersion, approved: rule.approved },
    }).catch(() => undefined);

    res.status(201).json({ success: true, rule });
  } catch (err) {
    next(err);
  }
});

router.patch('/admin/rules/:ruleId/approve', requireRole('super_admin'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const rule = await CommissionRule.findByIdAndUpdate(
      req.params.ruleId,
      { $set: { approved: true, approvedBy: req.user!.userId, approvedAt: new Date() } },
      { new: true }
    );
    if (!rule) return res.status(404).json({ success: false, message: 'Commission rule not found.' });
    res.json({ success: true, rule });
  } catch (err) {
    next(err);
  }
});

router.patch('/admin/rules/:ruleId/deactivate', requireRole('super_admin'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const rule = await CommissionRule.findByIdAndUpdate(
      req.params.ruleId,
      { $set: { isActive: false } },
      { new: true }
    );
    if (!rule) return res.status(404).json({ success: false, message: 'Commission rule not found.' });
    res.json({ success: true, rule });
  } catch (err) {
    next(err);
  }
});

router.get('/admin/ledger', requireRole('super_admin'), async (req, res, next) => {
  try {
    const filter: Record<string, any> = {};
    if (req.query.status && ['pending', 'approved', 'paid', 'reversed'].includes(String(req.query.status))) {
      filter.status = String(req.query.status);
    }
    if (req.query.product && (UNIFIED_PRODUCTS as readonly string[]).includes(String(req.query.product))) {
      filter.product = String(req.query.product);
    }
    if (req.query.partnerId && mongoose.isValidObjectId(String(req.query.partnerId))) {
      filter.partnerId = String(req.query.partnerId);
    }
    const entries = await CommissionLedger.find(filter)
      .populate('partnerId', 'organizationName referralCode partnerType')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    res.json({ success: true, ledger: entries });
  } catch (err) {
    next(err);
  }
});

router.get('/admin/audit-export', requireRole('super_admin'), async (req, res, next) => {
  try {
    const format = String(req.query.format || 'json').toLowerCase();
    const entries = await CommissionLedger.find()
      .populate('partnerId', 'organizationName referralCode partnerType')
      .sort({ createdAt: -1 })
      .limit(1000)
      .lean<any[]>();

    if (format === 'csv') {
      const header = [
        'ledgerId',
        'paymentOrderId',
        'partnerCode',
        'partnerType',
        'commissionComponent',
        'productCode',
        'eligibleRevenuePaise',
        'commissionAmountPaise',
        'reversedAmountPaise',
        'clawbackAmountPaise',
        'status',
        'offPlatformPaidRef',
        'createdAt',
      ].join(',');
      const lines = entries.map((e) =>
        [
          e._id,
          e.paymentOrderId,
          e.partnerId?.referralCode || '',
          e.partnerId?.partnerType || '',
          e.commissionComponent || 'primary_partner',
          e.productCode,
          e.eligibleRevenuePaise ?? Math.round((e.eligibleRevenueRupees || 0) * 100),
          e.commissionAmountPaise ?? Math.round((e.commissionAmountRupees || 0) * 100),
          e.reversedAmountPaise || 0,
          e.clawbackAmountPaise || 0,
          e.status,
          e.offPlatformPaidRef || '',
          new Date(e.createdAt).toISOString(),
        ]
          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
          .join(',')
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="workezzy-commission-audit.csv"');
      return res.send([header, ...lines].join('\n'));
    }

    res.json({ success: true, count: entries.length, entries });
  } catch (err) {
    next(err);
  }
});

router.get('/admin/payouts', requireRole('super_admin'), async (req, res, next) => {
  try {
    const filter: Record<string, any> = {};
    if (req.query.status && ['pending', 'approved', 'rejected', 'paid'].includes(String(req.query.status))) {
      filter.status = String(req.query.status);
    }
    const payouts = await PayoutRequest.find(filter)
      .populate('partnerId', 'organizationName referralCode partnerType clawbackBalancePaise')
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    res.json({ success: true, payouts });
  } catch (err) {
    next(err);
  }
});

router.patch('/admin/payouts/:payoutId/review', requireRole('super_admin'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const { decision, rejectionReason } = req.body || {};
    if (!['approved', 'rejected'].includes(decision)) {
      return res.status(400).json({ success: false, message: 'decision must be approved or rejected.' });
    }
    const payout = await PayoutRequest.findById(req.params.payoutId);
    if (!payout) return res.status(404).json({ success: false, message: 'Payout request not found.' });
    if (payout.status !== 'pending') {
      return res.status(409).json({ success: false, message: 'Only pending payout requests can be reviewed.' });
    }

    payout.status = decision;
    payout.reviewedBy = new mongoose.Types.ObjectId(req.user!.userId);
    payout.reviewedAt = new Date();
    if (decision === 'rejected') {
      payout.rejectionReason = typeof rejectionReason === 'string' ? rejectionReason.trim().slice(0, 250) : 'Rejected by Super Admin';
      await CommissionLedger.updateMany(
        { _id: { $in: payout.ledgerEntryIds } },
        { $unset: { payoutRequestId: 1 } }
      );
    } else {
      await CommissionLedger.updateMany(
        { _id: { $in: payout.ledgerEntryIds }, status: 'pending' },
        { $set: { status: 'approved', approvedBy: req.user!.userId, approvedAt: new Date() } }
      );
    }
    await payout.save();
    res.json({ success: true, payoutRequest: payout });
  } catch (err) {
    next(err);
  }
});

// Record off-platform paid reference (NEVER auto-transfer funds)
router.patch('/admin/payouts/:payoutId/mark-paid', requireRole('super_admin'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const { offPlatformPaidRef, paymentNotes } = req.body || {};
    const ref = String(offPlatformPaidRef || '').trim();
    if (!ref || ref.length < 3) {
      return res.status(400).json({ success: false, message: 'Valid off-platform paid reference (e.g. UTR/NEFT ref) is required.' });
    }

    const payout = await PayoutRequest.findById(req.params.payoutId);
    if (!payout) return res.status(404).json({ success: false, message: 'Payout request not found.' });
    if (payout.status !== 'approved') {
      return res.status(409).json({ success: false, message: 'Payout request must be approved before marking paid.' });
    }

    payout.status = 'paid';
    payout.paidBy = new mongoose.Types.ObjectId(req.user!.userId);
    payout.paidAt = new Date();
    payout.offPlatformPaidRef = ref.slice(0, 120);
    payout.paymentNotes = typeof paymentNotes === 'string' ? paymentNotes.trim().slice(0, 250) : undefined;
    await payout.save();

    await CommissionLedger.updateMany(
      { _id: { $in: payout.ledgerEntryIds }, status: { $in: ['pending', 'approved'] } },
      { $set: { status: 'paid', paidAt: new Date(), offPlatformPaidRef: payout.offPlatformPaidRef } }
    );

    if (payout.clawbackDeductedPaise > 0) {
      await Partner.updateOne(
        { _id: payout.partnerId },
        { $inc: { clawbackBalancePaise: -payout.clawbackDeductedPaise } }
      );
    }

    await AuditLog.create({
      userId: req.user!.userId,
      entityType: 'PayoutRequest',
      entityId: payout._id,
      action: 'payout.marked_paid_off_platform',
      details: { offPlatformPaidRef: payout.offPlatformPaidRef, netPayablePaise: payout.netPayablePaise },
    }).catch(() => undefined);

    res.json({ success: true, payoutRequest: payout });
  } catch (err) {
    next(err);
  }
});

router.patch('/admin/commission/:commissionId/approve-payout', requireRole('super_admin'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const { status, offPlatformPaidRef } = req.body || {};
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
          ...(status === 'paid'
            ? { paidAt: new Date(), ...(offPlatformPaidRef ? { offPlatformPaidRef: String(offPlatformPaidRef).trim() } : {}) }
            : {}),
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
