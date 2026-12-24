import mongoose, { ClientSession } from 'mongoose';
import { Candidate } from '../models/Candidate.js';
import { Payment } from '../models/Payment.js';
import { Subscription } from '../models/Subscription.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { EntitlementLedgerService } from './entitlementLedgerService.js';

export class CandidateMonetizationService {
  static async getCandidateProductConfig() {
    const settings = await SystemSettings.findOne().select('gstRatePercent growthConfig.candidateProducts').lean<any>();
    const cp = settings?.growthConfig?.candidateProducts || {};
    return {
      gstRatePercent: Number(settings?.gstRatePercent ?? 18),
      resumeProPriceRupees: Number(cp.resumeProPriceRupees ?? 199),
      resumeProCustomizations: Number(cp.resumeProCustomizations ?? 4),
      resumeProApplications: Number(cp.resumeProApplications ?? 4),
      resumeProValidityDays: Number(cp.resumeProValidityDays ?? 30),
      careerIntelligencePriceRupees: Number(cp.careerIntelligencePriceRupees ?? 699),
      careerIntelligenceDurationMonths: Number(cp.careerIntelligenceDurationMonths ?? 4),
      careerIntelligenceDailyLimit: Number(cp.careerIntelligenceDailyLimit ?? 5),
      careerIntelligenceMonthlyLimit: Number(cp.careerIntelligenceMonthlyLimit ?? 60),
      upgradeEnabled: cp.upgradeEnabled !== false,
      upgradeEligibilityDays: Number(cp.upgradeEligibilityDays ?? 7),
      upgradeCreditRupees: Number(cp.upgradeCreditRupees ?? 199),
      upgradePriceRupees: Number(cp.upgradePriceRupees ?? 500),
    };
  }

  /**
   * Fulfill Resume Pro (₹199): permanent clean general PDF unlock + 4 customizations + 4 applications.
   */
  static async fulfillResumePro(
    candidateId: string,
    userId: string,
    paymentId: string,
    session?: ClientSession
  ) {
    const cfg = await this.getCandidateProductConfig();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + cfg.resumeProValidityDays * 86400000);

    const [pdfUnlock, customizations, applications] = await Promise.all([
      EntitlementLedgerService.grantEntitlement(
        {
          productCode: 'resume_pro_199',
          category: 'candidate_resume_pro',
          ownerType: 'candidate',
          ownerId: candidateId,
          candidateId,
          purchaseRef: paymentId,
          grantIdempotencyKey: `resume_pro:pdf:${candidateId}:${paymentId}`,
          entitlementType: 'clean_general_pdf_unlock',
          quantity: 1,
          validFrom: now,
          // General resume download access does not expire with 30-day application benefits
          expiresAt: undefined,
        },
        session
      ),
      EntitlementLedgerService.grantEntitlement(
        {
          productCode: 'resume_pro_199',
          category: 'candidate_resume_pro',
          ownerType: 'candidate',
          ownerId: candidateId,
          candidateId,
          purchaseRef: paymentId,
          grantIdempotencyKey: `resume_pro:cust:${candidateId}:${paymentId}`,
          entitlementType: 'jd_resume_customization',
          quantity: cfg.resumeProCustomizations,
          validFrom: now,
          expiresAt,
        },
        session
      ),
      EntitlementLedgerService.grantEntitlement(
        {
          productCode: 'resume_pro_199',
          category: 'candidate_resume_pro',
          ownerType: 'candidate',
          ownerId: candidateId,
          candidateId,
          purchaseRef: paymentId,
          grantIdempotencyKey: `resume_pro:app:${candidateId}:${paymentId}`,
          entitlementType: 'intelligent_application',
          quantity: cfg.resumeProApplications,
          validFrom: now,
          expiresAt,
        },
        session
      ),
    ]);

    return {
      alreadyGranted: pdfUnlock.alreadyGranted,
      userId,
      expiresAt,
      granted: {
        cleanPdfUnlock: !pdfUnlock.alreadyGranted,
        customizations: cfg.resumeProCustomizations,
        applications: cfg.resumeProApplications,
      },
    };
  }

  /**
   * Fulfill Career Intelligence Apply (₹699 / 4 calendar months).
   * Coexists cleanly with legacy ₹200 Job Assist without replacing it.
   */
  static async fulfillCareerIntelligenceApply(
    candidateId: string,
    userId: string,
    paymentId: string,
    orderId: string,
    pricePaidRupees: number,
    gstPaidRupees: number,
    session?: ClientSession
  ) {
    const cfg = await this.getCandidateProductConfig();
    const startDate = new Date();
    const expiresDate = new Date(startDate);
    expiresDate.setMonth(expiresDate.getMonth() + cfg.careerIntelligenceDurationMonths);

    const existingSub = await Subscription.findOne({ paymentId }).session(session ?? null);
    if (!existingSub) {
      await Subscription.create(
        [
          {
            candidateId: new mongoose.Types.ObjectId(candidateId),
            userId: new mongoose.Types.ObjectId(userId),
            planType: 'career_intelligence_4m' as any,
            durationMonths: cfg.careerIntelligenceDurationMonths,
            pricePaidRupees,
            gstPaidRupees,
            paymentId,
            orderId,
            startDate,
            expiresDate,
            isActive: true,
          },
        ],
        session ? { session } : undefined
      );
    }

    await Promise.all([
      EntitlementLedgerService.grantEntitlement(
        {
          productCode: 'career_intelligence_699',
          category: 'candidate_career_apply',
          ownerType: 'candidate',
          ownerId: candidateId,
          candidateId,
          purchaseRef: paymentId,
          grantIdempotencyKey: `career_apply:pdf:${candidateId}:${paymentId}`,
          entitlementType: 'clean_general_pdf_unlock',
          quantity: 1,
          validFrom: startDate,
        },
        session
      ),
      EntitlementLedgerService.grantEntitlement(
        {
          productCode: 'career_intelligence_699',
          category: 'candidate_career_apply',
          ownerType: 'candidate',
          ownerId: candidateId,
          candidateId,
          purchaseRef: paymentId,
          grantIdempotencyKey: `career_apply:cust:${candidateId}:${paymentId}`,
          entitlementType: 'jd_resume_customization',
          quantity: cfg.careerIntelligenceMonthlyLimit * cfg.careerIntelligenceDurationMonths,
          validFrom: startDate,
          expiresAt: expiresDate,
        },
        session
      ),
      EntitlementLedgerService.grantEntitlement(
        {
          productCode: 'career_intelligence_699',
          category: 'candidate_career_apply',
          ownerType: 'candidate',
          ownerId: candidateId,
          candidateId,
          purchaseRef: paymentId,
          grantIdempotencyKey: `career_apply:app:${candidateId}:${paymentId}`,
          entitlementType: 'intelligent_application',
          quantity: cfg.careerIntelligenceMonthlyLimit * cfg.careerIntelligenceDurationMonths,
          validFrom: startDate,
          expiresAt: expiresDate,
        },
        session
      ),
    ]);

    await Candidate.updateOne(
      { _id: candidateId },
      {
        $set: {
          hasActiveJobAssist: true,
          jobAssistExpiresAt: expiresDate,
          'consent.allowInternalAutoApply': true,
        },
      },
      session ? { session } : undefined
    );

    return { expiresDate, durationMonths: cfg.careerIntelligenceDurationMonths };
  }

  /**
   * Compute authoritative Resume Pro -> Career Intelligence Apply upgrade quote.
   */
  static async evaluateUpgradeEligibility(userId: string) {
    const cfg = await this.getCandidateProductConfig();
    if (!cfg.upgradeEnabled) {
      return { eligible: false, reason: 'UPGRADE_OFFER_DISABLED', upgradePriceRupees: cfg.careerIntelligencePriceRupees };
    }

    const cutoff = new Date(Date.now() - cfg.upgradeEligibilityDays * 86400000);
    const [eligiblePayment, alreadyUpgraded] = await Promise.all([
      Payment.findOne({
        userId: new mongoose.Types.ObjectId(userId),
        itemType: 'resume_pro',
        status: 'paid',
        fulfillmentStatus: 'fulfilled',
        refundedAmountRupees: { $in: [0, null, undefined] },
        createdAt: { $gte: cutoff },
      })
        .sort({ createdAt: -1 })
        .lean(),
      Payment.exists({
        userId: new mongoose.Types.ObjectId(userId),
        itemType: 'resume_pro_upgrade',
        status: 'paid',
      }),
    ]);

    if (alreadyUpgraded) {
      return { eligible: false, reason: 'UPGRADE_ALREADY_REDEEMED', upgradePriceRupees: cfg.careerIntelligencePriceRupees };
    }
    if (!eligiblePayment) {
      return { eligible: false, reason: 'NO_ELIGIBLE_RESUME_PRO_PURCHASE', upgradePriceRupees: cfg.careerIntelligencePriceRupees };
    }

    const actualPaid = Number(eligiblePayment.amountRupees || 0);
    const credit = Math.min(cfg.upgradeCreditRupees, actualPaid);
    const payable = Math.max(0, cfg.careerIntelligencePriceRupees - credit);

    return {
      eligible: true,
      sourcePaymentOrderId: eligiblePayment.orderId,
      upgradeCreditRupees: credit,
      upgradePriceRupees: payable,
      regularPriceRupees: cfg.careerIntelligencePriceRupees,
    };
  }
}
