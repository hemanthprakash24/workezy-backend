import mongoose, { Schema, Document } from 'mongoose';
import { SYSTEM_DEFAULTS } from '../config/constants.js';

export interface ISystemSettings extends Document {
  _id: mongoose.Types.ObjectId;
  requirementSlotPriceRupees: number;
  profilePackage10PriceRupees: number;
  profilePackage30PriceRupees: number;
  profilePackage50PriceRupees: number;
  profilePackage100PriceRupees: number;
  raasCatalogVersion?: number;
  screeningResultLimits?: number[];
  additionalResultPrices?: number[];
  screeningTrialCredits: number;
  externalAppFreeAllowance: number;
  screeningPackage50PriceRupees: number;
  screeningPackage100PriceRupees: number;
  screeningPackage250PriceRupees: number;
  screeningPackage500PriceRupees: number;
  screeningPackage1000PriceRupees: number;
  jobAssistPriceRupees: number;
  jobAssistDurationMonths: number;
  gstRatePercent: number;
  defaultSlotValidityDays: number;
  slotExtensionDays: number;
  walletExpiryDays: number;
  aiProvider: 'gemini' | 'groq' | 'ollama' | 'openai' | 'mock';
  activeAIModel: string;
  ollamaBaseUrl?: string;
  ollamaTimeoutMs?: number;
  aiFallbackProvider?: 'gemini' | 'groq' | 'ollama' | 'openai' | 'none';
  aiFallbackModel?: string;
  launchControls?: {
    allowCandidateRegistration: boolean;
    allowAgencyRegistration: boolean;
    allowResumeUploads: boolean;
    pauseResumeProcessing: boolean;
    pauseJdProcessing: boolean;
    pauseJobAssistProcessing: boolean;
    pauseNewPayments: boolean;
    academyPurchasesEnabled?: boolean;
    recruitmentPaymentsEnabled?: boolean;
    paidScreeningEnabled?: boolean;
    requireSlotForRequirement?: boolean;
    freeRequirementsPerDayLimit?: number;
    freeJdsPerDayLimit?: number;
    liveRefundsEnabled?: boolean;
    maintenanceMode: boolean;
    aiConcurrencyLimit: number;
    agencyQuotaReservedPercent: number;
  };
  growthConfig?: {
    membership: {
      enabled: boolean;
      freeSeatsPerOrg: number;
      pricePerAdditionalSeatRupees: number;
      includedServicesPerPaidSeat: number;
      eligiblePackageTypes: string[];
      benefitValidityDays: number;
      benefitRollover: boolean;
      benefitPooling: boolean;
      maxOrganizationSeats: number;
      billingIntervalDays: number;
      prorationPolicy: 'none' | 'prorate_days';
      gracePeriodDays: number;
    };
    recruiterCampaigns: {
      challengeEnabled: boolean;
      fiveCvTrialEnabled: boolean;
      challengeShortlistSize: number;
      fiveCvMaxResumes: number;
      fiveCvMaxReveals: number;
      fiveCvTrialValidityDays: number;
    };
    candidateProducts: {
      resumeProPriceRupees: number;
      resumeProCustomizations: number;
      resumeProApplications: number;
      resumeProValidityDays: number;
      careerIntelligencePriceRupees: number;
      careerIntelligenceDurationMonths: number;
      careerIntelligenceDailyLimit: number;
      careerIntelligenceMonthlyLimit: number;
      upgradeEnabled: boolean;
      upgradeEligibilityDays: number;
      upgradeCreditRupees: number;
      upgradePriceRupees: number;
    };
    candidateCampaign: {
      enabled: boolean;
      freeAssessmentsPerCandidate: number;
      freePreviewsPerCandidate: number;
      scoringRubricVersion: string;
      watermarkText: string;
      dailyPreviewBudget: number;
    };
    partnerProgram: {
      enabled: boolean;
      b2bCommissionPercent: number;
      careerCommissionPercent: number;
      attributionWindowDays: number;
      minPayoutRupees: number;
      refundHoldDays: number;
    };
    aiCostBudget: {
      dailyRequestBudget: number;
      dailyTokenBudget: number;
      campaignProcessingBudgetUsd: number;
      maxFreeScreeningsPerDay: number;
      maxFreeCandidatePreviewsPerDay: number;
      queueConcurrency: number;
      maxRetries: number;
    };
  };
  workezzy3?: {
    exchangeEnabled: boolean;
    exchangeDiscoveryEnabled: boolean;
    exchangeRequestsEnabled: boolean;
    exchangeMessagingEnabled: boolean;
    exchangeAutoShareEnabled: boolean;
    exchangeCommissionsEnabled: boolean;
    exchangeSuccessFeesEnabled: boolean;
    aiCeoEnabled: boolean;
    aiCeoAutonomousActionsEnabled: boolean;
    careerAgentEnabled: boolean;
    careerAgentAutoApplyEnabled: boolean;
    careerAgentReverseRecruitmentEnabled: boolean;
    exchangePlans: {
      exchange_starter: { name: string; monthlyPriceRupees: number; outgoingRequestsLimit: number; gstRatePercent: number; enabled: boolean };
      exchange_pro: { name: string; monthlyPriceRupees: number; outgoingRequestsLimit: number; gstRatePercent: number; enabled: boolean };
      exchange_business: { name: string; monthlyPriceRupees: number; outgoingRequestsLimit: number; gstRatePercent: number; enabled: boolean };
    };
    exchangeSettings: {
      requestExpiryHours: number;
      billingIntervalDays: number;
      allowAnonymousClientOnly: boolean;
    };
  };
  lastUpdatedBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const SystemSettingsSchema = new Schema<ISystemSettings>(
  {
    requirementSlotPriceRupees: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_SLOT_PRICE,
    },
    profilePackage10PriceRupees: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_PKG_10_PRICE,
    },
    profilePackage30PriceRupees: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_PKG_30_PRICE,
    },
    profilePackage50PriceRupees: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_PKG_50_PRICE,
    },
    profilePackage100PriceRupees: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_PKG_100_PRICE,
    },
    raasCatalogVersion: Number,
    screeningResultLimits: { type: [Number], default: [15, 15, 25, 40, 75] },
    additionalResultPrices: { type: [Number], default: [149, 249, 349, 499] },
    screeningTrialCredits: {
      type: Number,
      default: 0,
    },
    externalAppFreeAllowance: {
      type: Number,
      default: 0,
    },
    screeningPackage50PriceRupees: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_SCREENING_50_PRICE,
    },
    screeningPackage100PriceRupees: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_SCREENING_100_PRICE,
    },
    screeningPackage250PriceRupees: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_SCREENING_250_PRICE,
    },
    screeningPackage500PriceRupees: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_SCREENING_500_PRICE,
    },
    screeningPackage1000PriceRupees: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_SCREENING_1000_PRICE,
    },
    jobAssistPriceRupees: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_JOB_ASSIST_PRICE,
    },
    jobAssistDurationMonths: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_JOB_ASSIST_MONTHS,
    },
    gstRatePercent: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_GST_RATE_PERCENT,
    },
    defaultSlotValidityDays: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_SLOT_VALIDITY_DAYS,
    },
    slotExtensionDays: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_SLOT_EXTENSION_DAYS,
    },
    walletExpiryDays: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_WALLET_EXPIRY_DAYS,
    },
    aiProvider: {
      type: String,
      enum: ['gemini', 'groq', 'ollama', 'openai', 'mock'],
      default: 'groq',
    },
    activeAIModel: {
      type: String,
      default: 'openai/gpt-oss-20b',
    },
    ollamaBaseUrl: {
      type: String,
      default: 'http://127.0.0.1:11434',
    },
    ollamaTimeoutMs: {
      type: Number,
      default: 30000,
    },
    aiFallbackProvider: {
      type: String,
      enum: ['gemini', 'groq', 'ollama', 'openai', 'none'],
      default: 'groq',
    },
    aiFallbackModel: {
      type: String,
      default: 'openai/gpt-oss-120b',
    },
    launchControls: {
      allowCandidateRegistration: { type: Boolean, default: true },
      allowAgencyRegistration: { type: Boolean, default: true },
      allowResumeUploads: { type: Boolean, default: true },
      pauseResumeProcessing: { type: Boolean, default: false },
      pauseJdProcessing: { type: Boolean, default: false },
      pauseJobAssistProcessing: { type: Boolean, default: false },
      pauseNewPayments: { type: Boolean, default: false },
      academyPurchasesEnabled: { type: Boolean, default: true },
      recruitmentPaymentsEnabled: { type: Boolean, default: true },
      paidScreeningEnabled: { type: Boolean, default: true },
      requireSlotForRequirement: { type: Boolean, default: false },
      freeRequirementsPerDayLimit: { type: Number, default: 25 },
      freeJdsPerDayLimit: { type: Number, default: 30 },
      liveRefundsEnabled: { type: Boolean, default: false },
      maintenanceMode: { type: Boolean, default: false },
      aiConcurrencyLimit: { type: Number, default: 2 },
      agencyQuotaReservedPercent: { type: Number, default: 20 },
    },
    growthConfig: {
      membership: {
        enabled: { type: Boolean, default: true },
        freeSeatsPerOrg: { type: Number, default: 1 },
        pricePerAdditionalSeatRupees: { type: Number, default: 449 },
        includedServicesPerPaidSeat: { type: Number, default: 1 },
        eligiblePackageTypes: { type: [String], default: ['profile_pkg_10', 'screening_50'] },
        benefitValidityDays: { type: Number, default: 30 },
        benefitRollover: { type: Boolean, default: false },
        benefitPooling: { type: Boolean, default: true },
        maxOrganizationSeats: { type: Number, default: 50 },
        billingIntervalDays: { type: Number, default: 30 },
        prorationPolicy: { type: String, enum: ['none', 'prorate_days'], default: 'none' },
        gracePeriodDays: { type: Number, default: 3 },
      },
      recruiterCampaigns: {
        challengeEnabled: { type: Boolean, default: false },
        fiveCvTrialEnabled: { type: Boolean, default: false },
        challengeShortlistSize: { type: Number, default: 3 },
        fiveCvMaxResumes: { type: Number, default: 5 },
        fiveCvMaxReveals: { type: Number, default: 2 },
        fiveCvTrialValidityDays: { type: Number, default: 14 },
      },
      candidateProducts: {
        resumeProPriceRupees: { type: Number, default: 199 },
        resumeProCustomizations: { type: Number, default: 4 },
        resumeProApplications: { type: Number, default: 4 },
        resumeProValidityDays: { type: Number, default: 30 },
        careerIntelligencePriceRupees: { type: Number, default: 699 },
        careerIntelligenceDurationMonths: { type: Number, default: 4 },
        careerIntelligenceDailyLimit: { type: Number, default: 5 },
        careerIntelligenceMonthlyLimit: { type: Number, default: 60 },
        upgradeEnabled: { type: Boolean, default: true },
        upgradeEligibilityDays: { type: Number, default: 7 },
        upgradeCreditRupees: { type: Number, default: 199 },
        upgradePriceRupees: { type: Number, default: 500 },
      },
      candidateCampaign: {
        enabled: { type: Boolean, default: false },
        freeAssessmentsPerCandidate: { type: Number, default: 2 },
        freePreviewsPerCandidate: { type: Number, default: 2 },
        scoringRubricVersion: { type: String, default: '2.1.0' },
        watermarkText: { type: String, default: 'WORKEZZY PREVIEW — UNLOCK CLEAN PDF FOR ₹199' },
        dailyPreviewBudget: { type: Number, default: 200 },
      },
      partnerProgram: {
        enabled: { type: Boolean, default: false },
        b2bCommissionPercent: { type: Number, default: 15 },
        careerCommissionPercent: { type: Number, default: 15 },
        attributionWindowDays: { type: Number, default: 30 },
        minPayoutRupees: { type: Number, default: 500 },
        refundHoldDays: { type: Number, default: 14 },
      },
      aiCostBudget: {
        dailyRequestBudget: { type: Number, default: 1200 },
        dailyTokenBudget: { type: Number, default: 400000 },
        campaignProcessingBudgetUsd: { type: Number, default: 5 },
        maxFreeScreeningsPerDay: { type: Number, default: 50 },
        maxFreeCandidatePreviewsPerDay: { type: Number, default: 200 },
        queueConcurrency: { type: Number, default: 2 },
        maxRetries: { type: Number, default: 1 },
      },
    },
    workezzy3: {
      exchangeEnabled: { type: Boolean, default: false },
      exchangeDiscoveryEnabled: { type: Boolean, default: false },
      exchangeRequestsEnabled: { type: Boolean, default: false },
      exchangeMessagingEnabled: { type: Boolean, default: false },
      exchangeAutoShareEnabled: { type: Boolean, default: false },
      exchangeCommissionsEnabled: { type: Boolean, default: false },
      exchangeSuccessFeesEnabled: { type: Boolean, default: false },
      aiCeoEnabled: { type: Boolean, default: false },
      aiCeoAutonomousActionsEnabled: { type: Boolean, default: false },
      careerAgentEnabled: { type: Boolean, default: false },
      careerAgentAutoApplyEnabled: { type: Boolean, default: false },
      careerAgentReverseRecruitmentEnabled: { type: Boolean, default: false },
      exchangePlans: {
        exchange_starter: {
          name: { type: String, default: 'Exchange Starter' },
          monthlyPriceRupees: { type: Number, default: 499 },
          outgoingRequestsLimit: { type: Number, default: 5 },
          gstRatePercent: { type: Number, default: 18 },
          enabled: { type: Boolean, default: true },
        },
        exchange_pro: {
          name: { type: String, default: 'Exchange Pro' },
          monthlyPriceRupees: { type: Number, default: 999 },
          outgoingRequestsLimit: { type: Number, default: 25 },
          gstRatePercent: { type: Number, default: 18 },
          enabled: { type: Boolean, default: true },
        },
        exchange_business: {
          name: { type: String, default: 'Exchange Business' },
          monthlyPriceRupees: { type: Number, default: 2499 },
          outgoingRequestsLimit: { type: Number, default: 100 },
          gstRatePercent: { type: Number, default: 18 },
          enabled: { type: Boolean, default: true },
        },
      },
      exchangeSettings: {
        requestExpiryHours: { type: Number, default: 72 },
        billingIntervalDays: { type: Number, default: 30 },
        allowAnonymousClientOnly: { type: Boolean, default: true },
      },
    },
    lastUpdatedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
  }
);

export const SystemSettings =
  (mongoose.models.SystemSettings as mongoose.Model<ISystemSettings>) ||
  mongoose.model<ISystemSettings>('SystemSettings', SystemSettingsSchema);
