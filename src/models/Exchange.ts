import mongoose, { Schema, Document } from 'mongoose';

export type ExchangePlanId = 'exchange_starter' | 'exchange_pro' | 'exchange_business';

export interface IExchangeSubscription extends Document {
  agencyId: mongoose.Types.ObjectId;
  plan: ExchangePlanId;
  status: 'active' | 'expired' | 'cancelled';
  optedIn: boolean;
  monthlyPriceRupees: number;
  gstAmountRupees: number;
  totalAmountRupees: number;
  outgoingRequestsLimit: number;
  outgoingRequestsUsed: number;
  outgoingRequestsReserved: number;
  billingPeriodStart: Date;
  billingPeriodEnd: Date;
  paymentId?: string;
  orderId?: string;
  createdAt: Date;
  updatedAt: Date;
}

const ExchangeSubscriptionSchema = new Schema<IExchangeSubscription>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    plan: {
      type: String,
      enum: ['exchange_starter', 'exchange_pro', 'exchange_business'],
      required: true,
    },
    status: { type: String, enum: ['active', 'expired', 'cancelled'], default: 'active', index: true },
    optedIn: { type: Boolean, default: true },
    monthlyPriceRupees: { type: Number, required: true },
    gstAmountRupees: { type: Number, required: true },
    totalAmountRupees: { type: Number, required: true },
    outgoingRequestsLimit: { type: Number, required: true },
    outgoingRequestsUsed: { type: Number, default: 0, min: 0 },
    outgoingRequestsReserved: { type: Number, default: 0, min: 0 },
    billingPeriodStart: { type: Date, required: true },
    billingPeriodEnd: { type: Date, required: true, index: true },
    paymentId: { type: String, index: true, sparse: true },
    orderId: { type: String },
  },
  { timestamps: true }
);

ExchangeSubscriptionSchema.index({ agencyId: 1, status: 1, billingPeriodEnd: 1 });

export const ExchangeSubscription =
  (mongoose.models.ExchangeSubscription as mongoose.Model<IExchangeSubscription>) ||
  mongoose.model<IExchangeSubscription>('ExchangeSubscription', ExchangeSubscriptionSchema);

export interface IExchangeRequirement extends Document {
  sourceRequirementId: mongoose.Types.ObjectId;
  ownerAgencyId: mongoose.Types.ObjectId;
  sanitizedTitle: string;
  requiredSkills: string[];
  preferredSkills: string[];
  experienceMin: number;
  experienceMax: number;
  location: string;
  workMode: string;
  noticePeriodDays?: number;
  compensationBand?: string;
  anonymizedClientSummary: string;
  proposedOwnerSplitPercent: number;
  proposedPartnerSplitPercent: number;
  status: 'open' | 'paused' | 'closed';
  confidentialityCheckedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const ExchangeRequirementSchema = new Schema<IExchangeRequirement>(
  {
    sourceRequirementId: { type: Schema.Types.ObjectId, ref: 'JobRequirement', required: true, unique: true },
    ownerAgencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    sanitizedTitle: { type: String, required: true, trim: true },
    requiredSkills: { type: [String], default: [] },
    preferredSkills: { type: [String], default: [] },
    experienceMin: { type: Number, default: 0 },
    experienceMax: { type: Number, default: 15 },
    location: { type: String, default: 'Flexible' },
    workMode: { type: String, default: 'hybrid' },
    noticePeriodDays: { type: Number },
    compensationBand: { type: String },
    anonymizedClientSummary: { type: String, required: true },
    proposedOwnerSplitPercent: { type: Number, default: 50, min: 10, max: 90 },
    proposedPartnerSplitPercent: { type: Number, default: 50, min: 10, max: 90 },
    status: { type: String, enum: ['open', 'paused', 'closed'], default: 'open', index: true },
    confidentialityCheckedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

export const ExchangeRequirement =
  (mongoose.models.ExchangeRequirement as mongoose.Model<IExchangeRequirement>) ||
  mongoose.model<IExchangeRequirement>('ExchangeRequirement', ExchangeRequirementSchema);

export interface IExchangeRequestNegotiationVersion {
  version: number;
  proposedByAgencyId: mongoose.Types.ObjectId;
  ownerSplitPercent: number;
  partnerSplitPercent: number;
  notes?: string;
  createdAt: Date;
}

export interface IExchangeRequest extends Document {
  exchangeRequirementId: mongoose.Types.ObjectId;
  ownerAgencyId: mongoose.Types.ObjectId;
  partnerAgencyId: mongoose.Types.ObjectId;
  initiatorAgencyId: mongoose.Types.ObjectId;
  direction: 'supply_to_demand' | 'demand_to_supply';
  status: 'pending' | 'countered' | 'accepted' | 'declined' | 'expired' | 'cancelled';
  reservedFromSubscriptionId: mongoose.Types.ObjectId;
  allowanceReleased: boolean;
  expiresAt: Date;
  currentVersion: number;
  negotiationVersions: IExchangeRequestNegotiationVersion[];
  acceptedTerms?: {
    version: number;
    ownerSplitPercent: number;
    partnerSplitPercent: number;
    acceptedAt: Date;
  };
  createdAt: Date;
  updatedAt: Date;
}

const ExchangeRequestSchema = new Schema<IExchangeRequest>(
  {
    exchangeRequirementId: { type: Schema.Types.ObjectId, ref: 'ExchangeRequirement', required: true, index: true },
    ownerAgencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    partnerAgencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    initiatorAgencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    direction: { type: String, enum: ['supply_to_demand', 'demand_to_supply'], required: true },
    status: {
      type: String,
      enum: ['pending', 'countered', 'accepted', 'declined', 'expired', 'cancelled'],
      default: 'pending',
      index: true,
    },
    reservedFromSubscriptionId: { type: Schema.Types.ObjectId, ref: 'ExchangeSubscription', required: true },
    allowanceReleased: { type: Boolean, default: false },
    expiresAt: { type: Date, required: true, index: true },
    currentVersion: { type: Number, default: 1 },
    negotiationVersions: [
      {
        version: { type: Number, required: true },
        proposedByAgencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true },
        ownerSplitPercent: { type: Number, required: true },
        partnerSplitPercent: { type: Number, required: true },
        notes: { type: String },
        createdAt: { type: Date, default: Date.now },
      },
    ],
    acceptedTerms: {
      version: Number,
      ownerSplitPercent: Number,
      partnerSplitPercent: Number,
      acceptedAt: Date,
    },
  },
  { timestamps: true }
);

export const ExchangeRequest =
  (mongoose.models.ExchangeRequest as mongoose.Model<IExchangeRequest>) ||
  mongoose.model<IExchangeRequest>('ExchangeRequest', ExchangeRequestSchema);

export interface IExchangeCollaborationWorkspace extends Document {
  exchangeRequestId: mongoose.Types.ObjectId;
  exchangeRequirementId: mongoose.Types.ObjectId;
  ownerAgencyId: mongoose.Types.ObjectId;
  partnerAgencyId: mongoose.Types.ObjectId;
  agreedOwnerSplitPercent: number;
  agreedPartnerSplitPercent: number;
  status: 'active' | 'paused' | 'closed' | 'disputed';
  createdAt: Date;
  updatedAt: Date;
}

const ExchangeCollaborationWorkspaceSchema = new Schema<IExchangeCollaborationWorkspace>(
  {
    exchangeRequestId: { type: Schema.Types.ObjectId, ref: 'ExchangeRequest', required: true, unique: true },
    exchangeRequirementId: { type: Schema.Types.ObjectId, ref: 'ExchangeRequirement', required: true },
    ownerAgencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    partnerAgencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    agreedOwnerSplitPercent: { type: Number, required: true },
    agreedPartnerSplitPercent: { type: Number, required: true },
    status: { type: String, enum: ['active', 'paused', 'closed', 'disputed'], default: 'active', index: true },
  },
  { timestamps: true }
);

export const ExchangeCollaborationWorkspace =
  (mongoose.models.ExchangeCollaborationWorkspace as mongoose.Model<IExchangeCollaborationWorkspace>) ||
  mongoose.model<IExchangeCollaborationWorkspace>('ExchangeCollaborationWorkspace', ExchangeCollaborationWorkspaceSchema);

export interface IExchangeMessage extends Document {
  workspaceId: mongoose.Types.ObjectId;
  senderAgencyId: mongoose.Types.ObjectId;
  senderUserId: mongoose.Types.ObjectId;
  body: string;
  createdAt: Date;
}

const ExchangeMessageSchema = new Schema<IExchangeMessage>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: 'ExchangeCollaborationWorkspace', required: true, index: true },
    senderAgencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true },
    senderUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    body: { type: String, required: true, maxlength: 4000 },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const ExchangeMessage =
  (mongoose.models.ExchangeMessage as mongoose.Model<IExchangeMessage>) ||
  mongoose.model<IExchangeMessage>('ExchangeMessage', ExchangeMessageSchema);

export interface IExchangeSubmission extends Document {
  workspaceId: mongoose.Types.ObjectId;
  submittingAgencyId: mongoose.Types.ObjectId;
  ownerAgencyId: mongoose.Types.ObjectId;
  anonymizedCandidateCode: string;
  candidateSummary: string;
  skillsMatched: string[];
  experienceYears: number;
  stage: 'submitted' | 'shortlisted' | 'interview' | 'offered' | 'placed' | 'rejected';
  placementFeePaise?: number;
  placedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const ExchangeSubmissionSchema = new Schema<IExchangeSubmission>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: 'ExchangeCollaborationWorkspace', required: true, index: true },
    submittingAgencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true },
    ownerAgencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true },
    anonymizedCandidateCode: { type: String, required: true },
    candidateSummary: { type: String, required: true },
    skillsMatched: { type: [String], default: [] },
    experienceYears: { type: Number, default: 0 },
    stage: {
      type: String,
      enum: ['submitted', 'shortlisted', 'interview', 'offered', 'placed', 'rejected'],
      default: 'submitted',
    },
    placementFeePaise: { type: Number, min: 0 },
    placedAt: { type: Date },
  },
  { timestamps: true }
);

export const ExchangeSubmission =
  (mongoose.models.ExchangeSubmission as mongoose.Model<IExchangeSubmission>) ||
  mongoose.model<IExchangeSubmission>('ExchangeSubmission', ExchangeSubmissionSchema);

export interface IExchangeRevenueSplit extends Document {
  workspaceId: mongoose.Types.ObjectId;
  submissionId: mongoose.Types.ObjectId;
  ownerAgencyId: mongoose.Types.ObjectId;
  partnerAgencyId: mongoose.Types.ObjectId;
  grossFeePaise: number;
  ownerSharePaise: number;
  partnerSharePaise: number;
  workezzySuccessFeePaise: number;
  status: 'recorded' | 'invoiced' | 'settled' | 'disputed';
  createdAt: Date;
  updatedAt: Date;
}

const ExchangeRevenueSplitSchema = new Schema<IExchangeRevenueSplit>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: 'ExchangeCollaborationWorkspace', required: true, index: true },
    submissionId: { type: Schema.Types.ObjectId, ref: 'ExchangeSubmission', required: true, unique: true },
    ownerAgencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true },
    partnerAgencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true },
    grossFeePaise: { type: Number, required: true, min: 0 },
    ownerSharePaise: { type: Number, required: true, min: 0 },
    partnerSharePaise: { type: Number, required: true, min: 0 },
    workezzySuccessFeePaise: { type: Number, default: 0, min: 0 },
    status: { type: String, enum: ['recorded', 'invoiced', 'settled', 'disputed'], default: 'recorded' },
  },
  { timestamps: true }
);

export const ExchangeRevenueSplit =
  (mongoose.models.ExchangeRevenueSplit as mongoose.Model<IExchangeRevenueSplit>) ||
  mongoose.model<IExchangeRevenueSplit>('ExchangeRevenueSplit', ExchangeRevenueSplitSchema);

export interface IExchangeDispute extends Document {
  workspaceId: mongoose.Types.ObjectId;
  raisedByAgencyId: mongoose.Types.ObjectId;
  reason: string;
  status: 'open' | 'under_review' | 'resolved';
  resolutionNotes?: string;
  resolvedByUserId?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ExchangeDisputeSchema = new Schema<IExchangeDispute>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: 'ExchangeCollaborationWorkspace', required: true, index: true },
    raisedByAgencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true },
    reason: { type: String, required: true, maxlength: 2000 },
    status: { type: String, enum: ['open', 'under_review', 'resolved'], default: 'open' },
    resolutionNotes: { type: String },
    resolvedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

export const ExchangeDispute =
  (mongoose.models.ExchangeDispute as mongoose.Model<IExchangeDispute>) ||
  mongoose.model<IExchangeDispute>('ExchangeDispute', ExchangeDisputeSchema);
