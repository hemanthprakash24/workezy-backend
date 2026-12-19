import mongoose, { Schema, Document } from 'mongoose';

export interface IClientHiringDna extends Document {
  agencyId: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  suggestedRules: Array<{
    ruleId: string;
    ruleType: 'mandatory_skill' | 'project_constraint' | 'experience' | 'notice_period' | 'location' | 'interview_round';
    label: string;
    value: any;
    evidenceCount: number;
    status: 'suggested' | 'approved' | 'rejected';
    reviewedBy?: mongoose.Types.ObjectId;
    reviewedAt?: Date;
  }>;
  preferredInterviewRounds: string[];
  statsSnapshot: Record<string, any>;
  lastComputedAt: Date;
}

const ClientHiringDnaSchema = new Schema<IClientHiringDna>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true },
    suggestedRules: { type: [Schema.Types.Mixed] as any, default: [] },
    preferredInterviewRounds: { type: [String], default: [] },
    statsSnapshot: { type: Schema.Types.Mixed, default: {} },
    lastComputedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);
ClientHiringDnaSchema.index({ agencyId: 1, clientId: 1 }, { unique: true });

export const ClientHiringDna = mongoose.model<IClientHiringDna>('ClientHiringDna', ClientHiringDnaSchema);

export interface IFeeAgreement extends Document {
  agencyId: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  requirementId?: mongoose.Types.ObjectId;
  feeType: 'percentage' | 'fixed' | 'retainer';
  percentageRate?: number;
  fixedAmountRupees?: number;
  billingMilestone: 'offer_accepted' | 'onboarded' | 'retention_90d';
  replacementDays: number;
  isActive: boolean;
}

const FeeAgreementSchema = new Schema<IFeeAgreement>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    requirementId: { type: Schema.Types.ObjectId, ref: 'JobRequirement' },
    feeType: { type: String, enum: ['percentage', 'fixed', 'retainer'], required: true },
    percentageRate: Number,
    fixedAmountRupees: Number,
    billingMilestone: { type: String, enum: ['offer_accepted', 'onboarded', 'retention_90d'], default: 'onboarded' },
    replacementDays: { type: Number, default: 90 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const FeeAgreement = mongoose.model<IFeeAgreement>('FeeAgreement', FeeAgreementSchema);

export interface IAgencyInvoice extends Document {
  agencyId: mongoose.Types.ObjectId;
  clientId?: mongoose.Types.ObjectId;
  requirementId: mongoose.Types.ObjectId;
  candidateAssociationId: string;
  invoiceNumber: string;
  offeredCtcRupees: number;
  potentialFeeRupees: number;
  earnedFeeRupees: number;
  invoicedAmountRupees: number;
  collectedAmountRupees: number;
  status: 'potential' | 'earned' | 'invoiced' | 'partially_collected' | 'collected' | 'reversed';
  expectedPaymentDate?: Date;
}

const AgencyInvoiceSchema = new Schema<IAgencyInvoice>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', index: true },
    requirementId: { type: Schema.Types.ObjectId, ref: 'JobRequirement', required: true, index: true },
    candidateAssociationId: { type: String, required: true },
    invoiceNumber: { type: String, required: true },
    offeredCtcRupees: { type: Number, default: 0 },
    potentialFeeRupees: { type: Number, default: 0 },
    earnedFeeRupees: { type: Number, default: 0 },
    invoicedAmountRupees: { type: Number, default: 0 },
    collectedAmountRupees: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ['potential', 'earned', 'invoiced', 'partially_collected', 'collected', 'reversed'],
      default: 'potential',
    },
    expectedPaymentDate: Date,
  },
  { timestamps: true }
);
AgencyInvoiceSchema.index({ agencyId: 1, invoiceNumber: 1 }, { unique: true });

export const AgencyInvoice = mongoose.model<IAgencyInvoice>('AgencyInvoice', AgencyInvoiceSchema);

export interface IAgencyCollection extends Document {
  agencyId: mongoose.Types.ObjectId;
  invoiceId: mongoose.Types.ObjectId;
  paymentReference: string;
  amountRupees: number;
  collectedAt: Date;
  recordedBy: mongoose.Types.ObjectId;
}

const AgencyCollectionSchema = new Schema<IAgencyCollection>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    invoiceId: { type: Schema.Types.ObjectId, ref: 'AgencyInvoice', required: true, index: true },
    paymentReference: { type: String, required: true },
    amountRupees: { type: Number, required: true, min: 0 },
    collectedAt: { type: Date, default: Date.now },
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);
AgencyCollectionSchema.index({ agencyId: 1, paymentReference: 1 }, { unique: true });

export const AgencyCollection = mongoose.model<IAgencyCollection>('AgencyCollection', AgencyCollectionSchema);
