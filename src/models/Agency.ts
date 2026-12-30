import mongoose, { Schema, Document } from 'mongoose';

export interface IAgency extends Document {
  _id: mongoose.Types.ObjectId;
  name: string;
  companyRegistrationNumber?: string;
  gstNumber?: string;
  officialEmail: string;
  phone: string;
  city: string;
  address?: string;
  verificationStatus: 'pending' | 'verified' | 'rejected';
  verifiedAt?: Date;
  verifiedBy?: mongoose.Types.ObjectId;
  availableSlots: number;
  totalSlotsPurchased: number;
  walletBalanceRupees: number;
  admissionRevision?: number;
  sidebarFeaturePermissions?: {
    recruiterFeatures?: string[];
    teamLeadFeatures?: string[];
    userOverrides?: Record<string, string[]>;
  };
  productAccountType?: 'hiresmart' | 'ai_chiefs_only';
  aiCeoRental?: {
    enabled: boolean;
    standaloneOnly?: boolean;
    paymentManaged?: boolean;
    latestOrderId?: string | null;
    planName?: string;
    monthlyPriceRupees?: number;
    maxEmployees?: number;
    expiresAt?: Date | null;
    updatedAt?: Date;
  };
  createdAt: Date;
  updatedAt: Date;
}

const AgencySchema = new Schema<IAgency>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    companyRegistrationNumber: {
      type: String,
      trim: true,
    },
    gstNumber: {
      type: String,
      trim: true,
      uppercase: true,
    },
    officialEmail: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    phone: {
      type: String,
      required: true,
      trim: true,
    },
    city: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    address: {
      type: String,
      trim: true,
    },
    verificationStatus: {
      type: String,
      enum: ['pending', 'verified', 'rejected'],
      default: 'verified', // Auto-verify or manual review via Admin
      index: true,
    },
    verifiedAt: {
      type: Date,
    },
    verifiedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    availableSlots: {
      type: Number,
      default: 0,
    },
    totalSlotsPurchased: {
      type: Number,
      default: 0,
    },
    admissionRevision: Number,
    walletBalanceRupees: {
      type: Number,
      default: 0,
    },
    sidebarFeaturePermissions: {
      recruiterFeatures: {
        type: [String],
        default: ['dashboard', 'my_growth', 'requirements', 'pipeline', 'team_ops'],
      },
      teamLeadFeatures: {
        type: [String],
        default: ['dashboard', 'my_growth', 'requirements', 'pipeline', 'outcomes', 'team_ops'],
      },
      userOverrides: { type: Schema.Types.Mixed, default: {} },
    },
    productAccountType: { type: String, enum: ['hiresmart','ai_chiefs_only'], default: 'hiresmart' },
    aiCeoRental: {
      enabled: { type: Boolean, default: false },
      standaloneOnly: { type: Boolean, default: false },
      paymentManaged: { type: Boolean, default: false },
      latestOrderId: { type: String, default: null, select: false },
      planName: { type: String, default: 'AI CEO Standalone' },
      monthlyPriceRupees: { type: Number, default: 0, min: 0 },
      maxEmployees: { type: Number, default: 50, min: 1 },
      expiresAt: { type: Date, default: null },
      updatedAt: { type: Date },
    },
  },
  {
    timestamps: true,
  }
);

export const Agency = (mongoose.models.Agency as mongoose.Model<IAgency>) || mongoose.model<IAgency>('Agency', AgencySchema);
