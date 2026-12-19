import mongoose, { Schema, Document } from 'mongoose';

export type TalentSourceType =
  | 'workezzy_db'
  | 'external_application'
  | 'direct_application'
  | 'private_cv'
  | 'mailer_attachment'
  | 'referral'
  | 'ats_connector';

export interface ISourceRecord extends Document {
  agencyId?: mongoose.Types.ObjectId;
  requirementId?: mongoose.Types.ObjectId;
  sourceType: TalentSourceType;
  subjectId: string;
  sourceFileHash?: string;
  isPublicPoolEligible: boolean;
  consentStatus: 'consented' | 'agency_private' | 'restricted';
  provenance: Record<string, any>;
  createdAt: Date;
}

const SourceRecordSchema = new Schema<ISourceRecord>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', index: true },
    requirementId: { type: Schema.Types.ObjectId, ref: 'JobRequirement', index: true },
    sourceType: {
      type: String,
      enum: [
        'workezzy_db',
        'external_application',
        'direct_application',
        'private_cv',
        'mailer_attachment',
        'referral',
        'ats_connector',
      ],
      required: true,
    },
    subjectId: { type: String, required: true, index: true },
    sourceFileHash: { type: String, index: true },
    isPublicPoolEligible: { type: Boolean, default: false },
    consentStatus: {
      type: String,
      enum: ['consented', 'agency_private', 'restricted'],
      default: 'agency_private',
    },
    provenance: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);
SourceRecordSchema.index({ agencyId: 1, sourceFileHash: 1, sourceType: 1 });

export const SourceRecord = mongoose.model<ISourceRecord>('SourceRecord', SourceRecordSchema);

export interface IInboundMessage extends Document {
  agencyId?: mongoose.Types.ObjectId;
  requirementId?: mongoose.Types.ObjectId;
  senderEmail: string;
  providerDeliveryId: string;
  messageDigest: string;
  forwardingRef: string;
  status: 'accepted' | 'quarantined' | 'rejected' | 'paused_insufficient_credits' | 'processed';
  quarantineReason?: string;
  quarantineUntil: Date;
  attachmentCount: number;
  createdAt: Date;
}

const InboundMessageSchema = new Schema<IInboundMessage>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', index: true },
    requirementId: { type: Schema.Types.ObjectId, ref: 'JobRequirement', index: true },
    senderEmail: { type: String, required: true, lowercase: true, trim: true },
    providerDeliveryId: { type: String, required: true, unique: true },
    messageDigest: { type: String, required: true },
    forwardingRef: { type: String, required: true },
    status: {
      type: String,
      enum: ['accepted', 'quarantined', 'rejected', 'paused_insufficient_credits', 'processed'],
      default: 'accepted',
    },
    quarantineReason: String,
    quarantineUntil: { type: Date, required: true, index: true },
    attachmentCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);
InboundMessageSchema.index({ agencyId: 1, messageDigest: 1 });

export const InboundMessage = mongoose.model<IInboundMessage>('InboundMessage', InboundMessageSchema);

export interface IInboundAttachment extends Document {
  messageId: mongoose.Types.ObjectId;
  attachmentDigest: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  status: 'queued' | 'extracted' | 'duplicate' | 'unsafe_rejected' | 'failed';
  privateCandidateId?: mongoose.Types.ObjectId;
  errorMessage?: string;
}

const InboundAttachmentSchema = new Schema<IInboundAttachment>(
  {
    messageId: { type: Schema.Types.ObjectId, ref: 'InboundMessage', required: true, index: true },
    attachmentDigest: { type: String, required: true },
    fileName: { type: String, required: true },
    mimeType: { type: String, required: true },
    fileSizeBytes: { type: Number, required: true },
    status: {
      type: String,
      enum: ['queued', 'extracted', 'duplicate', 'unsafe_rejected', 'failed'],
      default: 'queued',
    },
    privateCandidateId: { type: Schema.Types.ObjectId, ref: 'PrivateAgencyCandidate' },
    errorMessage: String,
  },
  { timestamps: true }
);
InboundAttachmentSchema.index({ messageId: 1, attachmentDigest: 1 }, { unique: true });

export const InboundAttachment = mongoose.model<IInboundAttachment>(
  'InboundAttachment',
  InboundAttachmentSchema
);

export interface IFeasibilitySnapshot extends Document {
  requirementId: mongoose.Types.ObjectId;
  agencyId: mongoose.Types.ObjectId;
  requirementVersion: number;
  totalEligiblePool: number;
  funnel: Array<{ stage: string; label: string; count: number; unknownCount: number }>;
  leaveOneOut: Array<{ condition: string; relaxedPoolCount: number; delta: number }>;
  contradictions: string[];
  recommendations: string[];
  scopeNote: string;
  createdAt: Date;
}

const FeasibilitySnapshotSchema = new Schema<IFeasibilitySnapshot>(
  {
    requirementId: { type: Schema.Types.ObjectId, ref: 'JobRequirement', required: true, index: true },
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    requirementVersion: { type: Number, default: 1 },
    totalEligiblePool: { type: Number, default: 0 },
    funnel: { type: [Schema.Types.Mixed] as any, default: [] },
    leaveOneOut: { type: [Schema.Types.Mixed] as any, default: [] },
    contradictions: { type: [String], default: [] },
    recommendations: { type: [String], default: [] },
    scopeNote: { type: String, required: true },
  },
  { timestamps: true }
);

export const FeasibilitySnapshot = mongoose.model<IFeasibilitySnapshot>(
  'FeasibilitySnapshot',
  FeasibilitySnapshotSchema
);
