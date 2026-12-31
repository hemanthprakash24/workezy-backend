import mongoose, { Schema, Document } from 'mongoose';

export const UNIFIED_PARTNER_TYPES = [
  'freelancer',
  'shop',
  'cctv_agency',
  'direct_salesperson',
  'b2b_sales',
  'career_partner',
] as const;
export type UnifiedPartnerType = (typeof UNIFIED_PARTNER_TYPES)[number];

export const UNIFIED_PRODUCTS = ['cyber_thad', 'hiresmart', 'ai_chiefs'] as const;
export type UnifiedProduct = (typeof UNIFIED_PRODUCTS)[number];

export interface IPartner extends Document {
  userId: mongoose.Types.ObjectId;
  category: 'b2b_sales' | 'career_partner';
  partnerType: UnifiedPartnerType;
  status: 'pending' | 'approved' | 'rejected' | 'suspended';
  referralCode: string;
  customAlias?: string;
  organizationName?: string;
  collegeName?: string;
  city?: string;
  contactPhone?: string;
  parentPartnerId?: mongoose.Types.ObjectId;
  parentAssignmentStatus: 'none' | 'pending' | 'approved' | 'rejected';
  clawbackBalancePaise: number;
  suspendedReason?: string;
  suspendedAt?: Date;
  suspendedBy?: mongoose.Types.ObjectId;
  approvedBy?: mongoose.Types.ObjectId;
  approvedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const PartnerSchema = new Schema<IPartner>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true, index: true },
    category: { type: String, enum: ['b2b_sales', 'career_partner'], required: true, index: true },
    partnerType: {
      type: String,
      enum: UNIFIED_PARTNER_TYPES,
      default: 'b2b_sales',
      index: true,
    },
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'suspended'], default: 'pending', index: true },
    referralCode: { type: String, required: true, unique: true, index: true },
    customAlias: { type: String, trim: true, uppercase: true },
    organizationName: { type: String, trim: true },
    collegeName: { type: String, trim: true },
    city: { type: String, trim: true },
    contactPhone: { type: String, trim: true },
    parentPartnerId: { type: Schema.Types.ObjectId, ref: 'Partner', index: true },
    parentAssignmentStatus: {
      type: String,
      enum: ['none', 'pending', 'approved', 'rejected'],
      default: 'none',
      index: true,
    },
    clawbackBalancePaise: { type: Number, default: 0, min: 0 },
    suspendedReason: { type: String },
    suspendedAt: { type: Date },
    suspendedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
  },
  { timestamps: true }
);

export const Partner =
  (mongoose.models.Partner as mongoose.Model<IPartner>) ||
  mongoose.model<IPartner>('Partner', PartnerSchema);

export interface IPartnerRelationshipHistory extends Document {
  childPartnerId: mongoose.Types.ObjectId;
  previousParentPartnerId?: mongoose.Types.ObjectId;
  newParentPartnerId?: mongoose.Types.ObjectId;
  status: 'pending' | 'approved' | 'rejected' | 'reassigned';
  changedBy: mongoose.Types.ObjectId;
  reason?: string;
  createdAt: Date;
}

const PartnerRelationshipHistorySchema = new Schema<IPartnerRelationshipHistory>(
  {
    childPartnerId: { type: Schema.Types.ObjectId, ref: 'Partner', required: true, index: true },
    previousParentPartnerId: { type: Schema.Types.ObjectId, ref: 'Partner' },
    newParentPartnerId: { type: Schema.Types.ObjectId, ref: 'Partner' },
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'reassigned'], required: true },
    changedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    reason: { type: String, trim: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const PartnerRelationshipHistory =
  (mongoose.models.PartnerRelationshipHistory as mongoose.Model<IPartnerRelationshipHistory>) ||
  mongoose.model<IPartnerRelationshipHistory>('PartnerRelationshipHistory', PartnerRelationshipHistorySchema);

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

export interface ICommissionRule extends Document {
  ruleKey: string;
  version: number;
  isActive: boolean;
  approved: boolean;
  channelType: 'partner_referral' | 'direct_salesperson';
  product: UnifiedProduct | '*';
  skuOrPlan: string;
  partnerType: UnifiedPartnerType;
  beneficiaryRole: 'primary' | 'parent_freelancer';
  calculationType: 'flat_paise' | 'percent_bps';
  flatAmountPaise: number;
  percentBps: number;
  isRenewal: boolean | null;
  holdingPeriodDays: number;
  effectiveFrom: Date;
  effectiveTo?: Date;
  createdBy: mongoose.Types.ObjectId;
  approvedBy?: mongoose.Types.ObjectId;
  approvedAt?: Date;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const CommissionRuleSchema = new Schema<ICommissionRule>(
  {
    ruleKey: { type: String, required: true, index: true },
    version: { type: Number, required: true, min: 1 },
    isActive: { type: Boolean, default: true, index: true },
    approved: { type: Boolean, default: false, index: true },
    channelType: { type: String, enum: ['partner_referral', 'direct_salesperson'], required: true, index: true },
    product: { type: String, enum: ['cyber_thad', 'hiresmart', 'ai_chiefs', '*'], required: true, index: true },
    skuOrPlan: { type: String, required: true, default: '*', trim: true },
    partnerType: { type: String, enum: UNIFIED_PARTNER_TYPES, required: true, index: true },
    beneficiaryRole: { type: String, enum: ['primary', 'parent_freelancer'], default: 'primary', required: true },
    calculationType: { type: String, enum: ['flat_paise', 'percent_bps'], required: true },
    flatAmountPaise: { type: Number, default: 0, min: 0 },
    percentBps: { type: Number, default: 0, min: 0, max: 10000 },
    isRenewal: { type: Boolean, default: null },
    holdingPeriodDays: { type: Number, default: 14, min: 0, max: 365 },
    effectiveFrom: { type: Date, required: true, default: () => new Date() },
    effectiveTo: { type: Date },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
    notes: { type: String, trim: true },
  },
  { timestamps: true }
);
CommissionRuleSchema.index({ ruleKey: 1, version: 1 }, { unique: true });

export const CommissionRule =
  (mongoose.models.CommissionRule as mongoose.Model<ICommissionRule>) ||
  mongoose.model<ICommissionRule>('CommissionRule', CommissionRuleSchema);

export interface IAppliedRuleSnapshot {
  ruleId?: mongoose.Types.ObjectId;
  ruleVersion: number;
  beneficiaryPartnerId: mongoose.Types.ObjectId;
  beneficiaryRole: 'primary' | 'parent_freelancer';
  commissionComponent: string;
  calculationType: 'flat_paise' | 'percent_bps';
  flatAmountPaise: number;
  percentBps: number;
  computedCommissionPaise: number;
  holdingPeriodDays: number;
}

export interface IOrderReferralSnapshot extends Document {
  orderId: string;
  product: UnifiedProduct;
  skuOrPlan: string;
  buyerAccountRef: string;
  referralCode: string;
  primaryPartnerId: mongoose.Types.ObjectId;
  primaryPartnerType: UnifiedPartnerType;
  parentPartnerId?: mongoose.Types.ObjectId;
  channelType: 'partner_referral' | 'direct_salesperson';
  isRenewal: boolean;
  eligibleAmountPaise: number;
  gstAmountPaise: number;
  discountAmountPaise: number;
  totalPaidPaise: number;
  currency: 'INR';
  appliedRulesSnapshot: IAppliedRuleSnapshot[];
  status: 'quoted' | 'settled' | 'partially_refunded' | 'refunded' | 'chargeback';
  processedReversalEvents: string[];
  settledAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const OrderReferralSnapshotSchema = new Schema<IOrderReferralSnapshot>(
  {
    orderId: { type: String, required: true, unique: true, index: true },
    product: { type: String, enum: UNIFIED_PRODUCTS, required: true, index: true },
    skuOrPlan: { type: String, required: true },
    buyerAccountRef: { type: String, required: true, index: true },
    referralCode: { type: String, required: true, index: true },
    primaryPartnerId: { type: Schema.Types.ObjectId, ref: 'Partner', required: true, index: true },
    primaryPartnerType: { type: String, enum: UNIFIED_PARTNER_TYPES, required: true },
    parentPartnerId: { type: Schema.Types.ObjectId, ref: 'Partner', index: true },
    channelType: { type: String, enum: ['partner_referral', 'direct_salesperson'], required: true },
    isRenewal: { type: Boolean, default: false },
    eligibleAmountPaise: { type: Number, required: true, min: 0 },
    gstAmountPaise: { type: Number, required: true, min: 0 },
    discountAmountPaise: { type: Number, default: 0, min: 0 },
    totalPaidPaise: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'INR' },
    appliedRulesSnapshot: [
      {
        ruleId: { type: Schema.Types.ObjectId, ref: 'CommissionRule' },
        ruleVersion: { type: Number, required: true },
        beneficiaryPartnerId: { type: Schema.Types.ObjectId, ref: 'Partner', required: true },
        beneficiaryRole: { type: String, enum: ['primary', 'parent_freelancer'], required: true },
        commissionComponent: { type: String, required: true },
        calculationType: { type: String, enum: ['flat_paise', 'percent_bps'], required: true },
        flatAmountPaise: { type: Number, default: 0 },
        percentBps: { type: Number, default: 0 },
        computedCommissionPaise: { type: Number, required: true, min: 0 },
        holdingPeriodDays: { type: Number, default: 14 },
      },
    ],
    status: {
      type: String,
      enum: ['quoted', 'settled', 'partially_refunded', 'refunded', 'chargeback'],
      default: 'quoted',
      index: true,
    },
    processedReversalEvents: { type: [String], default: [] },
    settledAt: { type: Date },
  },
  { timestamps: true }
);

export const OrderReferralSnapshot =
  (mongoose.models.OrderReferralSnapshot as mongoose.Model<IOrderReferralSnapshot>) ||
  mongoose.model<IOrderReferralSnapshot>('OrderReferralSnapshot', OrderReferralSnapshotSchema);

export interface ICommissionLedger extends Document {
  partnerId: mongoose.Types.ObjectId;
  paymentOrderId: string;
  commissionComponent: string;
  productCode: string;
  product?: UnifiedProduct;
  skuOrPlan?: string;
  beneficiaryRole: 'primary' | 'parent_freelancer';
  sourcePartnerId?: mongoose.Types.ObjectId;
  eligibleRevenueRupees: number;
  eligibleRevenuePaise: number;
  commissionRatePercent: number;
  commissionAmountRupees: number;
  commissionAmountPaise: number;
  reversedAmountPaise: number;
  clawbackAmountPaise: number;
  ruleId?: mongoose.Types.ObjectId;
  ruleVersion?: number;
  holdingPeriodDays: number;
  eligibleForPayoutAt?: Date;
  payoutRequestId?: mongoose.Types.ObjectId;
  offPlatformPaidRef?: string;
  isRenewal: boolean;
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
    paymentOrderId: { type: String, required: true, index: true },
    commissionComponent: { type: String, required: true, default: 'primary_partner' },
    productCode: { type: String, required: true },
    product: { type: String, enum: UNIFIED_PRODUCTS, index: true },
    skuOrPlan: { type: String },
    beneficiaryRole: { type: String, enum: ['primary', 'parent_freelancer'], default: 'primary' },
    sourcePartnerId: { type: Schema.Types.ObjectId, ref: 'Partner', index: true },
    eligibleRevenueRupees: { type: Number, required: true },
    eligibleRevenuePaise: { type: Number, required: true, default: 0 },
    commissionRatePercent: { type: Number, required: true },
    commissionAmountRupees: { type: Number, required: true },
    commissionAmountPaise: { type: Number, required: true, default: 0 },
    reversedAmountPaise: { type: Number, default: 0, min: 0 },
    clawbackAmountPaise: { type: Number, default: 0, min: 0 },
    ruleId: { type: Schema.Types.ObjectId, ref: 'CommissionRule' },
    ruleVersion: { type: Number },
    holdingPeriodDays: { type: Number, default: 0, min: 0 },
    eligibleForPayoutAt: { type: Date, index: true },
    payoutRequestId: { type: Schema.Types.ObjectId, ref: 'PayoutRequest', index: true },
    offPlatformPaidRef: { type: String, trim: true },
    isRenewal: { type: Boolean, default: false },
    status: { type: String, enum: ['pending', 'approved', 'paid', 'reversed'], default: 'pending', index: true },
    reversalReason: { type: String },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
    paidAt: { type: Date },
  },
  { timestamps: true }
);
CommissionLedgerSchema.index(
  { paymentOrderId: 1, partnerId: 1, commissionComponent: 1 },
  { unique: true }
);

export const CommissionLedger =
  (mongoose.models.CommissionLedger as mongoose.Model<ICommissionLedger>) ||
  mongoose.model<ICommissionLedger>('CommissionLedger', CommissionLedgerSchema);

export interface IPayoutRequest extends Document {
  partnerId: mongoose.Types.ObjectId;
  requestedAmountPaise: number;
  clawbackDeductedPaise: number;
  netPayablePaise: number;
  ledgerEntryIds: mongoose.Types.ObjectId[];
  status: 'pending' | 'approved' | 'rejected' | 'paid';
  reviewedBy?: mongoose.Types.ObjectId;
  reviewedAt?: Date;
  rejectionReason?: string;
  paidBy?: mongoose.Types.ObjectId;
  paidAt?: Date;
  offPlatformPaidRef?: string;
  paymentNotes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const PayoutRequestSchema = new Schema<IPayoutRequest>(
  {
    partnerId: { type: Schema.Types.ObjectId, ref: 'Partner', required: true, index: true },
    requestedAmountPaise: { type: Number, required: true, min: 1 },
    clawbackDeductedPaise: { type: Number, default: 0, min: 0 },
    netPayablePaise: { type: Number, required: true, min: 0 },
    ledgerEntryIds: [{ type: Schema.Types.ObjectId, ref: 'CommissionLedger' }],
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'paid'], default: 'pending', index: true },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
    rejectionReason: { type: String },
    paidBy: { type: Schema.Types.ObjectId, ref: 'User' },
    paidAt: { type: Date },
    offPlatformPaidRef: { type: String, trim: true },
    paymentNotes: { type: String, trim: true },
  },
  { timestamps: true }
);

export const PayoutRequest =
  (mongoose.models.PayoutRequest as mongoose.Model<IPayoutRequest>) ||
  mongoose.model<IPayoutRequest>('PayoutRequest', PayoutRequestSchema);
