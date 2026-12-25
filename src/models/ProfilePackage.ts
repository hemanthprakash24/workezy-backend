import mongoose, { Schema, Document } from 'mongoose';

export interface IProfilePackage extends Document {
  requirementVersion?: number;
  _id: mongoose.Types.ObjectId;
  agencyId: mongoose.Types.ObjectId;
  requirementId?: mongoose.Types.ObjectId;
  pendingAssignment?: boolean;
  packageType: 'pkg_10' | 'pkg_30' | 'pkg_50' | 'pkg_100' | 'custom';
  profileAllowance: number;
  profilesRevealedCount: number;
  pricePaidRupees: number;
  gstAmountRupees: number;
  status: 'active' | 'exhausted';
  purchasedByUserId: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ProfilePackageSchema = new Schema<IProfilePackage>(
  {
    requirementVersion: {type:Number, min:1, default:1},
    agencyId: {
      type: Schema.Types.ObjectId,
      ref: 'Agency',
      required: true,
      index: true,
    },
    pendingAssignment: Boolean,
    requirementId: {
      type: Schema.Types.ObjectId,
      ref: 'JobRequirement',
      required: function () { return !this.pendingAssignment; },
      index: true,
    },
    packageType: {
      type: String,
      enum: ['pkg_10', 'pkg_30', 'pkg_50', 'pkg_100', 'custom'],
      required: true,
    },
    profileAllowance: {
      type: Number,
      required: true,
    },
    profilesRevealedCount: {
      type: Number,
      default: 0,
    },
    pricePaidRupees: {
      type: Number,
      required: true,
    },
    gstAmountRupees: {
      type: Number,
      default: 0,
    },
    status: {
      type: String,
      enum: ['active', 'exhausted'],
      default: 'active',
      index: true,
    },
    purchasedByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

export const ProfilePackage = mongoose.model<IProfilePackage>(
  'ProfilePackage',
  ProfilePackageSchema
);
