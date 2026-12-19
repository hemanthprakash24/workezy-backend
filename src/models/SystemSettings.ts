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
      recruitmentPaymentsEnabled: { type: Boolean, default: false },
      paidScreeningEnabled: { type: Boolean, default: false },
      requireSlotForRequirement: { type: Boolean, default: false },
      freeRequirementsPerDayLimit: { type: Number, default: 25 },
      freeJdsPerDayLimit: { type: Number, default: 30 },
      liveRefundsEnabled: { type: Boolean, default: false },
      maintenanceMode: { type: Boolean, default: false },
      aiConcurrencyLimit: { type: Number, default: 2 },
      agencyQuotaReservedPercent: { type: Number, default: 20 },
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
