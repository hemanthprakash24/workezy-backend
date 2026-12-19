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
  },
  {
    timestamps: true,
  }
);

export const Agency = (mongoose.models.Agency as mongoose.Model<IAgency>) || mongoose.model<IAgency>('Agency', AgencySchema);
