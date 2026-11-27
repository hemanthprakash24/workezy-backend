import mongoose, { Schema, Document } from 'mongoose';
import { SYSTEM_DEFAULTS } from '../config/constants.js';

export interface ISystemSettings extends Document {
  _id: mongoose.Types.ObjectId;
  requirementSlotPriceRupees: number;
  profilePackage30PriceRupees: number;
  profilePackage50PriceRupees: number;
  jobAssistPriceRupees: number;
  jobAssistDurationMonths: number;
  gstRatePercent: number;
  defaultSlotValidityDays: number;
  slotExtensionDays: number;
  walletExpiryDays: number;
  aiProvider: 'gemini' | 'groq' | 'ollama' | 'openai' | 'mock';
  activeAIModel: string;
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
    profilePackage30PriceRupees: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_PKG_30_PRICE,
    },
    profilePackage50PriceRupees: {
      type: Number,
      default: SYSTEM_DEFAULTS.DEFAULT_PKG_50_PRICE,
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
      default: 'gemini',
    },
    activeAIModel: {
      type: String,
      default: 'gemini-1.5-flash',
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

export const SystemSettings = mongoose.model<ISystemSettings>(
  'SystemSettings',
  SystemSettingsSchema
);
