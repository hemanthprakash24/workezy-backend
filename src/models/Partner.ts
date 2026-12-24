import mongoose, { Schema, Document } from 'mongoose';

export interface IPartner extends Document {
  userId: mongoose.Types.ObjectId;
  category: 'b2b_sales' | 'career_partner';
  status: 'pending' | 'approved' | 'rejected' | 'suspended';
  referralCode: string;
  organizationName?: string;
  collegeName?: string;
  approvedBy?: mongoose.Types.ObjectId;
  approvedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const PartnerSchema = new Schema<IPartner>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true, index: true },
    category: { type: String, enum: ['b2b_sales', 'career_partner'], required: true, index: true },
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'suspended'], default: 'pending', index: true },
    referralCode: { type: String, required: true, unique: true, index: true },
    organizationName: { type: String },
    collegeName: { type: String },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
  },
  { timestamps: true }
);

export const Partner =
  (mongoose.models.Partner as mongoose.Model<IPartner>) ||
  mongoose.model<IPartner>('Partner', PartnerSchema);

export interface IReferralAttribution extends Document {
  referralCode: string;
  partnerId?: mongoose.Types.ObjectId;
  referrerUserId: mongoose.Types.ObjectId;
  referredUserId: mongoose.Types.ObjectId;
  referredType: 'recruiter' | 'candidate';
  expiresAt: Date;
  createdAt: Date;
}

const ReferralAttributionSchema = new Schema<IReferralAttribution>(
  {
    referralCode: { type: String, required: true, index: true },
    partnerId: { type: Schema.Types.ObjectId, ref: 'Partner', index: true },
    referrerUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    referredUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    referredType: { type: String, enum: ['recruiter', 'candidate'], required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

export const ReferralAttribution =
  (mongoose.models.ReferralAttribution as mongoose.Model<IReferralAttribution>) ||
  mongoose.model<IReferralAttribution>('ReferralAttribution', ReferralAttributionSchema);

export interface ICommissionLedger extends Document {
  partnerId: mongoose.Types.ObjectId;
  paymentOrderId: string;
  productCode: string;
  eligibleRevenueRupees: number;
  commissionRatePercent: number;
  commissionAmountRupees: number;
  status: 'pending' | 'approved' | 'paid' | 'reversed';
  reversalReason?: string;
  approvedBy?: mongoose.Types.ObjectId;
  approvedAt?: Date;
  paidAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const CommissionLedgerSchema = new Schema<ICommissionLedger>(
  {
    partnerId: { type: Schema.Types.ObjectId, ref: 'Partner', required: true, index: true },
    paymentOrderId: { type: String, required: true, unique: true },
    productCode: { type: String, required: true },
    eligibleRevenueRupees: { type: Number, required: true },
    commissionRatePercent: { type: Number, required: true },
    commissionAmountRupees: { type: Number, required: true },
    status: { type: String, enum: ['pending', 'approved', 'paid', 'reversed'], default: 'pending', index: true },
    reversalReason: { type: String },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
    paidAt: { type: Date },
  },
  { timestamps: true }
);

export const CommissionLedger =
  (mongoose.models.CommissionLedger as mongoose.Model<ICommissionLedger>) ||
  mongoose.model<ICommissionLedger>('CommissionLedger', CommissionLedgerSchema);
