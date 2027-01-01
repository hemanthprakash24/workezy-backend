import { Router } from 'express';
import mongoose from 'mongoose';
import { requireAuth, requireRole, AuthenticatedRequest } from '../middleware/auth.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { Organization } from '../models/Organization.js';
import { AuditLog } from '../models/AuditLog.js';
import { BillingService } from '../services/billingService.js';
import { financialTransaction, financialSession } from '../services/financialTransaction.js';
import { resolveOrganizationAccess } from '../services/organizationService.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { ScreeningCreditService } from '../services/screeningCreditService.js';
import { EntitlementLedgerService } from '../services/entitlementLedgerService.js';
import { CostMonitorService } from '../services/costMonitorService.js';
import {
  getSeatMembershipConfig,
  calculateSeatMembershipPricing,
  hasActivePaidSeatPeriod,
} from '../services/organizationService.js';
import {
  evaluateOrganizationPromoEligibility,
  isPublicEmailDomain,
  isDisposableEmailDomain,
} from '../services/orgVerificationService.js';

const router = Router();

/**
 * Authoritative public commercial configuration (zero hardcoded frontend prices).
 */
router.get('/public-config', async (_req, res, next) => {
  try {
    const settings = await BillingService.getPricingSettings();
    const { config: membershipCfg, gstRatePercent, enabled: membershipEnabled } =
      await getSeatMembershipConfig();
    const gc = (settings as any)?.growthConfig || {};

    res.json({
      success: true,
      gstRatePercent,
      membership: {
        enabled: membershipEnabled,
        ...membershipCfg,
        examples: [1, 2, 3, 5, 10, 20].map((s) => calculateSeatMembershipPricing(s, membershipCfg, gstRatePercent)),
      },
      candidateProducts: {
        resumeProPriceRupees: gc?.candidateProducts?.resumeProPriceRupees ?? 199,
        resumeProCustomizations: gc?.candidateProducts?.resumeProCustomizations ?? 4,
        resumeProApplications: gc?.candidateProducts?.resumeProApplications ?? 4,
        resumeProValidityDays: gc?.candidateProducts?.resumeProValidityDays ?? 30,
        careerIntelligencePriceRupees: gc?.candidateProducts?.careerIntelligencePriceRupees ?? 699,
        careerIntelligenceDurationMonths: gc?.candidateProducts?.careerIntelligenceDurationMonths ?? 4,
        upgradeEnabled: gc?.candidateProducts?.upgradeEnabled ?? true,
        upgradeEligibilityDays: gc?.candidateProducts?.upgradeEligibilityDays ?? 7,
        upgradeCreditRupees: gc?.candidateProducts?.upgradeCreditRupees ?? 199,
        upgradePriceRupees: gc?.candidateProducts?.upgradePriceRupees ?? 500,
        jobAssistPriceRupees: settings?.jobAssistPriceRupees ?? 200,
        jobAssistDurationMonths: settings?.jobAssistDurationMonths ?? 6,
      },
      campaigns: {
        recruiterChallengeEnabled: Boolean(gc?.recruiterCampaigns?.challengeEnabled),
        fiveCvTrialEnabled: Boolean(gc?.recruiterCampaigns?.fiveCvTrialEnabled),
        fiveCvMaxResumes: gc?.recruiterCampaigns?.fiveCvMaxResumes ?? 5,
        fiveCvMaxReveals: gc?.recruiterCampaigns?.fiveCvMaxReveals ?? 2,
        candidateCampaignEnabled: Boolean(gc?.candidateCampaign?.enabled),
        scoringRubricVersion: gc?.candidateCampaign?.scoringRubricVersion ?? '2.1.0',
      },
      partnerProgram: {
        enabled: Boolean(gc?.partnerProgram?.enabled),
      },
      payments: {
        recruitmentPaymentsEnabled: Boolean(settings?.launchControls?.recruitmentPaymentsEnabled),
        paidScreeningEnabled: Boolean(settings?.launchControls?.paidScreeningEnabled),
        pauseNewPayments: Boolean(settings?.launchControls?.pauseNewPayments),
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Server-authoritative seat membership quote.
 */
router.get('/membership/quote', async (req, res, next) => {
  try {
    const seats = Number(req.query.seats || 1);
    if (!Number.isSafeInteger(seats) || seats < 1) {
      return res.status(400).json({ success: false, message: 'Valid seats (>= 1) required.' });
    }
    const { config, gstRatePercent, enabled } = await getSeatMembershipConfig();
    if(seats>config.maxOrganizationSeats) return res.status(400).json({success:false,message: "Seat count exceeds maximum."});
    const quote = calculateSeatMembershipPricing(seats, config, gstRatePercent);
    res.json({ success: true, enabled, quote });
  } catch (err) {
    next(err);
  }
});

/**
 * Organization email domain pre-check for registration / campaign eligibility.
 */
router.get('/org/email-check', async (req, res) => {
  const email = String(req.query.email || '').trim().toLowerCase();
  if (!email.includes('@')) {
    return res.status(400).json({ success: false, message: 'Valid email required.' });
  }
  const publicDomain = isPublicEmailDomain(email);
  const disposable = isDisposableEmailDomain(email);
  res.json({
    success: true,
    email,
    isPublicEmailDomain: publicDomain,
    isDisposableEmailDomain: disposable,
    autoQualifiesForOrgPromo: !publicDomain && !disposable,
    note: publicDomain
      ? 'Public email domains require Super Admin exception approval for organization-level promotional trials.'
      : undefined,
  });
});

/**
 * Recruiter organization membership benefits & separated entitlement ledger summary.
 */
router.get('/membership/benefits', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    if (!agencyId) {
      return res.status(403).json({ success: false, message: 'Organization scope required.' });
    }
    const [summary, org, promoEligibility, membershipConfig] = await Promise.all([
      EntitlementLedgerService.getActiveSummary('organization', agencyId),
      Organization.findOne({ agencyId }).select('plan version seats paidSeats expiresAt graceExpiresAt nextPlan review').lean(),
      evaluateOrganizationPromoEligibility(agencyId),
      getSeatMembershipConfig(),
    ]);
    res.json({
      success: true,
      organization: org,
      promoEligibility,
      membershipConfig,
      entitlements: req.organization?.permissions.includes('finance') ? summary : {totalsByCategory:summary.totalsByCategory},
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Atomically redeem 1 pooled monthly membership benefit into an eligible Talent Search or Screening package.
 */
router.post('/membership/redeem-benefit', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    const userId = req.user?.userId;
    if (!agencyId || !userId) {
      return res.status(403).json({ success: false, message: 'Organization scope required.' });
    }
    const { packageType, requirementId, idempotencyKey } = req.body || {};
    const { enabled } = await getSeatMembershipConfig();
    const access = await resolveOrganizationAccess(agencyId, userId);
    if (!enabled || !access?.permissions.includes('spend') || !access.permissions.includes('recruit'))
      return res.status(403).json({success:false,message:'Membership and spending access required.'});
    if (!['profile_pkg_10','screening_50'].includes(packageType)) {
      return res.status(400).json({
        success: false,
        message: `Package "${packageType}" is not eligible for monthly membership benefit redemption.`,

      });
    }
    if (String(packageType).startsWith('profile_pkg') && !requirementId) {
      return res.status(400).json({
        success: false,
        message: 'requirementId is required when redeeming a Talent Search package.',
      });
    }

    const effectiveKey =
      typeof idempotencyKey === 'string' && idempotencyKey.trim().length >= 8
        ? idempotencyKey.trim()
        : `redeem:${agencyId}:${packageType}:${requirementId || 'pool'}:${Date.now()}`;

    const result = await financialTransaction(async () => {
    const currentOrg=await Organization.findOne({agencyId}).session(financialSession());
    if(!currentOrg||!hasActivePaidSeatPeriod(currentOrg)) throw Object.assign(new Error('An active paid membership is required.'),{statusCode:403});
    if (requirementId && !await JobRequirement.exists({_id:requirementId, agencyId, status:'active',postingType:{$ne:'free_job_posting'}}))
      throw Object.assign(new Error('Active requirement required.'), {statusCode:403});
    const consumeResult = await EntitlementLedgerService.consumeEntitlement({
      ownerType: 'organization',
      ownerId: agencyId,
      category: 'membership_benefit',
      entitlementType: 'monthly_eligible_intelligence_service',
      quantity: 1,
      idempotencyKey: effectiveKey,
      action: `redeem_${packageType}`,
      resourceId: requirementId ? String(requirementId) : undefined,
      actorUserId: userId,
      eligiblePackageType: String(packageType),
    }, financialSession());

    if (!consumeResult.consumed) {
      return {
        success: false,
        code: consumeResult.reason==='IDEMPOTENCY_SCOPE_MISMATCH'?'IDEMPOTENCY_SCOPE_MISMATCH':'NO_MEMBERSHIP_BENEFIT',
        message: 'No active monthly membership benefits remaining for this organization.',
      };
    }

    if (consumeResult.idempotentReplay) {
      return {
        success: true,
        idempotentReplay: true,
        remainingBenefits: consumeResult.ledger?.remainingQuantity ?? 0,
      };
    }

    let granted: any = null;
    if (packageType === 'profile_pkg_10') {
      granted = await BillingService.purchaseProfilePackage(agencyId, String(requirementId), 'pkg_10', userId, {
        paymentMethod: 'admin_grant',
        skipLedger: true,
      });
    } else if (packageType === 'screening_50') {
      granted = await ScreeningCreditService.purchaseScreeningPackage(agencyId, 'screen_50', userId, {
        requirementId: requirementId ? String(requirementId) : undefined,
        scopeSource: 'private_cv',
      });
    }

    return {
      success: true,
      redeemedPackageType: packageType,
      remainingBenefits: consumeResult.ledger?.remainingQuantity ?? 0,
      granted,
    };
    });
    res.status(result.success ? 200 : 402).json(result);
  } catch (err) {
    next(err);
  }
});

/**
 * Super Admin Configuration Centre — read & update growthConfig with audit logging.
 */
router.get('/admin/config', requireAuth, requireRole('super_admin'), async (_req, res, next) => {
  try {
    let settings = await SystemSettings.findOne().lean<any>();
    if (!settings) {
      settings = (await SystemSettings.create({})).toObject();
    }
    res.json({ success: true, growthConfig: settings.growthConfig || {}, launchControls: settings.launchControls || {} });
  } catch (err) {
    next(err);
  }
});

router.patch('/admin/config', requireAuth, requireRole('super_admin'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const patch = req.body?.growthConfig;
    if (!patch || typeof patch !== 'object') {
      return res.status(400).json({ success: false, message: 'growthConfig payload required.' });
    }

    // Validate numeric bounds so negative prices or absurd quantities are rejected
    if (patch.membership?.pricePerAdditionalSeatRupees !== undefined && Number(patch.membership.pricePerAdditionalSeatRupees) < 0) {
      return res.status(400).json({ success: false, message: 'Seat price cannot be negative.' });
    }
    if (patch.candidateProducts?.resumeProPriceRupees !== undefined && Number(patch.candidateProducts.resumeProPriceRupees) < 0) {
      return res.status(400).json({ success: false, message: 'Resume Pro price cannot be negative.' });
    }
    if (patch.candidateProducts?.careerIntelligencePriceRupees !== undefined && Number(patch.candidateProducts.careerIntelligencePriceRupees) < 0) {
      return res.status(400).json({ success: false, message: 'Career Intelligence price cannot be negative.' });
    }

    let settings = await SystemSettings.findOne();
    if (!settings) settings = new SystemSettings();
    const current = (settings.growthConfig || {}) as any;
    settings.growthConfig = {
      membership: { ...(current.membership || {}), ...(patch.membership || {}) },
      recruiterCampaigns: { ...(current.recruiterCampaigns || {}), ...(patch.recruiterCampaigns || {}) },
      candidateProducts: { ...(current.candidateProducts || {}), ...(patch.candidateProducts || {}) },
      candidateCampaign: { ...(current.candidateCampaign || {}), ...(patch.candidateCampaign || {}) },
      partnerProgram: { ...(current.partnerProgram || {}), ...(patch.partnerProgram || {}) },
      aiCostBudget: { ...(current.aiCostBudget || {}), ...(patch.aiCostBudget || {}) },
    };
    settings.lastUpdatedBy = new mongoose.Types.ObjectId(req.user!.userId);
    await settings.save();

    await AuditLog.create({
      userId: req.user!.userId,
      entityType: 'SystemSettings',
      entityId: String(settings._id),
      action: 'growth_config.updated',
      details: { updatedSections: Object.keys(patch) },
    }).catch(() => undefined);

    res.json({ success: true, growthConfig: settings.growthConfig });
  } catch (err) {
    next(err);
  }
});

/**
 * Super Admin Cost & AI Usage Monitor.
 */
router.get('/admin/cost-monitor', requireAuth, requireRole('super_admin'), async (req, res, next) => {
  try {
    const days = Math.min(90, Math.max(1, Number(req.query.days || 7)));
    const [snapshot, dailyBudget] = await Promise.all([
      CostMonitorService.getDashboardSnapshot(days),
      CostMonitorService.checkDailyAiBudget(),
    ]);
    res.json({ success: true, snapshot, dailyBudget });
  } catch (err) {
    next(err);
  }
});

/**
 * Super Admin exception approval for legitimate small agencies using public email domains.
 */
router.patch('/admin/org-exception/:agencyId', requireAuth, requireRole('super_admin'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const { approved, reason } = req.body || {};
    if (typeof approved !== 'boolean' || !String(reason || '').trim()) {
      return res.status(400).json({ success: false, message: 'approved (boolean) and reason are required.' });
    }
    const org = await Organization.findOneAndUpdate(
      { agencyId: req.params.agencyId },
      {
        $set: {
          adminExceptionApproved: approved,
          review: approved ? 'verified' : 'rejected',
        },
      },
      { returnDocument: 'after' }
    );
    if (!org) return res.status(404).json({ success: false, message: 'Organization not found.' });

    await AuditLog.create({
      agencyId: org.agencyId,
      userId: req.user!.userId,
      entityType: 'Organization',
      action: approved ? 'org_public_domain_exception.approved' : 'org_public_domain_exception.rejected',
      details: { reason: String(reason).trim() },
    }).catch(() => undefined);

    res.json({ success: true, organization: org });
  } catch (err) {
    next(err);
  }
});

export default router;
