import mongoose, { Schema, Document } from 'mongoose';

export type ScreeningPackageType =
  | 'trial_10'
  | 'screen_50'
  | 'screen_100'
  | 'screen_250'
  | 'screen_500'
  | 'screen_1000'
  | 'admin_grant';

export interface IScreeningCreditLot extends Document {
  _id: mongoose.Types.ObjectId;
  agencyId: mongoose.Types.ObjectId;
  source: ScreeningPackageType;
  pendingAssignment?: boolean;
  requirementId?: mongoose.Types.ObjectId;
  requirementVersion?: number;
  scopeSource?: 'private_cv' | 'external_app' | 'inbound_email';
  resultAllowance?: number;
  remainingResults?: number;
  resultExpiresAt?: Date;
  totalCredits: number;
  remainingCredits: number;
  reservedCredits: number;
  pricePaidRupees: number;
  gstAmountRupees: number;
  status: 'active' | 'exhausted' | 'expired';
  expiryDate?: Date;
  purchasedByUserId: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ScreeningCreditLotSchema = new Schema<IScreeningCreditLot>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    source: {
      type: String,
      enum: ['trial_10', 'screen_50', 'screen_100', 'screen_250', 'screen_500', 'screen_1000', 'admin_grant'],
      required: true,
    },
    pendingAssignment: Boolean,
    requirementId: { type: Schema.Types.ObjectId, ref: 'JobRequirement' },
    requirementVersion: Number,
    scopeSource: { type: String, enum: ['private_cv', 'external_app', 'inbound_email'] },
    resultAllowance: { type: Number, min: 0 },
    remainingResults: { type: Number, min: 0 },
    resultExpiresAt: Date,
    totalCredits: { type: Number, required: true, min: 1 },
    remainingCredits: { type: Number, required: true, min: 0 },
    reservedCredits: { type: Number, default: 0, min: 0 },
    pricePaidRupees: { type: Number, default: 0 },
    gstAmountRupees: { type: Number, default: 0 },
    status: { type: String, enum: ['active', 'exhausted', 'expired'], default: 'active', index: true },
    expiryDate: { type: Date },
    purchasedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

ScreeningCreditLotSchema.index({ agencyId: 1, status: 1, remainingCredits: 1 });

export const ScreeningCreditLot = mongoose.model<IScreeningCreditLot>('ScreeningCreditLot', ScreeningCreditLotSchema);

export interface IScreeningCreditReservation extends Document {
  _id: mongoose.Types.ObjectId;
  agencyId: mongoose.Types.ObjectId;
  lotId: mongoose.Types.ObjectId;
  idempotencyKey: string;
  purpose: 'private_cv' | 'external_app' | 'inbound_email';
  fileHash?: string;
  targetId?: string;
  credits: number;
  status: 'reserved' | 'consumed' | 'released';
  settledAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const ScreeningCreditReservationSchema = new Schema<IScreeningCreditReservation>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    lotId: { type: Schema.Types.ObjectId, ref: 'ScreeningCreditLot', required: true },
    idempotencyKey: { type: String, required: true, unique: true, index: true },
    purpose: { type: String, enum: ['private_cv', 'external_app', 'inbound_email'], required: true },
    fileHash: { type: String },
    targetId: { type: String },
    credits: { type: Number, default: 1, min: 1 },
    status: { type: String, enum: ['reserved', 'consumed', 'released'], default: 'reserved', index: true },
    settledAt: { type: Date },
  },
  { timestamps: true }
);

export const ScreeningCreditReservation = mongoose.model<IScreeningCreditReservation>(
  'ScreeningCreditReservation',
  ScreeningCreditReservationSchema
);
