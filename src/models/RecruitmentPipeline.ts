import mongoose, { Schema, Document } from 'mongoose';

export type SemanticCategory =
  | 'new'
  | 'screening'
  | 'shortlisted'
  | 'submitted'
  | 'interview_pending'
  | 'interview_scheduled'
  | 'interview_in_progress'
  | 'interview_passed'
  | 'rejected'
  | 'final_selected'
  | 'offered'
  | 'offer_accepted'
  | 'offer_declined'
  | 'onboarding_pending'
  | 'joined'
  | 'withdrawn'
  | 'on_hold';

export const GLOBAL_DEFAULT_STATUSES: Array<{
  code: string;
  displayName: string;
  semanticCategory: SemanticCategory;
  color: string;
  sortOrder: number;
  requiresReason?: boolean;
  triggerCandidateConfirmation?: boolean;
}> = [
  { code: 'new_candidate', displayName: 'New Candidate', semanticCategory: 'new', color: '#64748B', sortOrder: 1 },
  { code: 'under_review', displayName: 'Under Review', semanticCategory: 'screening', color: '#3B82F6', sortOrder: 2 },
  { code: 'shortlisted', displayName: 'Shortlisted', semanticCategory: 'shortlisted', color: '#10B981', sortOrder: 3, triggerCandidateConfirmation: true },
  { code: 'screen_reject', displayName: 'Screen Reject', semanticCategory: 'rejected', color: '#EF4444', sortOrder: 4, requiresReason: true },
  { code: 'cv_submitted_to_client', displayName: 'CV Submitted to Client', semanticCategory: 'submitted', color: '#6366F1', sortOrder: 5 },
  { code: 'client_shortlisted', displayName: 'Client Shortlisted', semanticCategory: 'shortlisted', color: '#059669', sortOrder: 6 },
  { code: 'interview_yet_to_schedule', displayName: 'Interview Yet to Schedule', semanticCategory: 'interview_pending', color: '#F59E0B', sortOrder: 7 },
  { code: 'interview_scheduled', displayName: 'Interview Scheduled', semanticCategory: 'interview_scheduled', color: '#8B5CF6', sortOrder: 8 },
  { code: 'l1_interview_reject', displayName: 'L1 Interview Reject', semanticCategory: 'rejected', color: '#DC2626', sortOrder: 9, requiresReason: true },
  { code: 'l1_selected', displayName: 'L1 Selected', semanticCategory: 'interview_passed', color: '#14B8A6', sortOrder: 10 },
  { code: 'l2_interview_yet_to_schedule', displayName: 'L2 Interview Yet to Schedule', semanticCategory: 'interview_pending', color: '#F59E0B', sortOrder: 11 },
  { code: 'l2_interview_scheduled', displayName: 'L2 Interview Scheduled', semanticCategory: 'interview_scheduled', color: '#7C3AED', sortOrder: 12 },
  { code: 'l2_interview_reject', displayName: 'L2 Interview Reject', semanticCategory: 'rejected', color: '#B91C1C', sortOrder: 13, requiresReason: true },
  { code: 'l2_selected', displayName: 'L2 Selected', semanticCategory: 'interview_passed', color: '#0D9488', sortOrder: 14 },
  { code: 'final_interview_scheduled', displayName: 'Final Interview Scheduled', semanticCategory: 'interview_scheduled', color: '#4F46E5', sortOrder: 15 },
  { code: 'final_interview_reject', displayName: 'Final Interview Reject', semanticCategory: 'rejected', color: '#991B1B', sortOrder: 16, requiresReason: true },
  { code: 'final_selected', displayName: 'Final Selected', semanticCategory: 'final_selected', color: '#16A34A', sortOrder: 17 },
  { code: 'offer_released', displayName: 'Offer Released', semanticCategory: 'offered', color: '#2563EB', sortOrder: 18 },
  { code: 'offer_accepted', displayName: 'Offer Accepted', semanticCategory: 'offer_accepted', color: '#15803D', sortOrder: 19 },
  { code: 'offer_declined', displayName: 'Offer Declined', semanticCategory: 'offer_declined', color: '#EA580C', sortOrder: 20, requiresReason: true },
  { code: 'onboarding_pending', displayName: 'Onboarding Pending', semanticCategory: 'onboarding_pending', color: '#0284C7', sortOrder: 21 },
  { code: 'onboarded', displayName: 'Onboarded', semanticCategory: 'joined', color: '#166534', sortOrder: 22 },
  { code: 'candidate_withdrawn', displayName: 'Candidate Withdrawn', semanticCategory: 'withdrawn', color: '#9CA3AF', sortOrder: 23, requiresReason: true },
  { code: 'on_hold', displayName: 'On Hold', semanticCategory: 'on_hold', color: '#D97706', sortOrder: 24 },
];

export interface IRecruitmentStatusDefinition extends Document {
  scope: 'global' | 'organization';
  agencyId?: mongoose.Types.ObjectId | null;
  code: string;
  displayName: string;
  semanticCategory: SemanticCategory;
  color: string;
  sortOrder: number;
  isActive: boolean;
  showOnDashboard: boolean;
  requiresReason: boolean;
  requiredFields: string[];
  triggerCandidateConfirmation: boolean;
  allowedNextCodes: string[];
  version: number;
}

const RecruitmentStatusDefinitionSchema = new Schema<IRecruitmentStatusDefinition>(
  {
    scope: { type: String, enum: ['global', 'organization'], default: 'organization', required: true },
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', default: null, index: true },
    code: { type: String, required: true, trim: true, lowercase: true },
    displayName: { type: String, required: true, trim: true },
    semanticCategory: {
      type: String,
      enum: [
        'new', 'screening', 'shortlisted', 'submitted', 'interview_pending',
        'interview_scheduled', 'interview_in_progress', 'interview_passed',
        'rejected', 'final_selected', 'offered', 'offer_accepted',
        'offer_declined', 'onboarding_pending', 'joined', 'withdrawn', 'on_hold',
      ],
      required: true,
    },
    color: { type: String, default: '#4F46E5' },
    sortOrder: { type: Number, default: 100 },
    isActive: { type: Boolean, default: true },
    showOnDashboard: { type: Boolean, default: true },
    requiresReason: { type: Boolean, default: false },
    requiredFields: { type: [String], default: [] },
    triggerCandidateConfirmation: { type: Boolean, default: false },
    allowedNextCodes: { type: [String], default: [] },
    version: { type: Number, default: 1 },
  },
  { timestamps: true }
);
RecruitmentStatusDefinitionSchema.index({ scope: 1, agencyId: 1, code: 1 }, { unique: true });

export const RecruitmentStatusDefinition = mongoose.model<IRecruitmentStatusDefinition>(
  'RecruitmentStatusDefinition',
  RecruitmentStatusDefinitionSchema
);

export interface IPipelineTemplate extends Document {
  scope: 'global' | 'organization';
  agencyId?: mongoose.Types.ObjectId | null;
  clientId?: mongoose.Types.ObjectId | null;
  name: string;
  statusCodes: string[];
  isDefault: boolean;
  version: number;
}

const PipelineTemplateSchema = new Schema<IPipelineTemplate>(
  {
    scope: { type: String, enum: ['global', 'organization'], default: 'organization', required: true },
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', default: null, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', default: null, index: true },
    name: { type: String, required: true, trim: true },
    statusCodes: { type: [String], default: [] },
    isDefault: { type: Boolean, default: false },
    version: { type: Number, default: 1 },
  },
  { timestamps: true }
);

export const PipelineTemplate = mongoose.model<IPipelineTemplate>('PipelineTemplate', PipelineTemplateSchema);

export interface ICandidatePipelineState extends Document {
  agencyId: mongoose.Types.ObjectId;
  requirementId: mongoose.Types.ObjectId;
  clientId?: mongoose.Types.ObjectId;
  candidateAssociationId: string;
  candidateId?: mongoose.Types.ObjectId;
  sourceType: 'talent_search' | 'job_application' | 'private_cv' | 'mailer_attachment';
  currentStatusCode: string;
  semanticCategory: SemanticCategory;
  assignedRecruiterId?: mongoose.Types.ObjectId;
  interviewDate?: Date;
  interviewRound?: string;
  interviewFeedback?: string;
  offerDate?: Date;
  offeredCtcRupees?: number;
  expectedJoiningDate?: Date;
  actualJoiningDate?: Date;
  rejectionReason?: string;
  internalNotes?: string;
  candidateVisibleNote?: string;
  updatedBy?: mongoose.Types.ObjectId;
}

const CandidatePipelineStateSchema = new Schema<ICandidatePipelineState>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    requirementId: { type: Schema.Types.ObjectId, ref: 'JobRequirement', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', index: true },
    candidateAssociationId: { type: String, required: true },
    candidateId: { type: Schema.Types.ObjectId, ref: 'Candidate', index: true },
    sourceType: {
      type: String,
      enum: ['talent_search', 'job_application', 'private_cv', 'mailer_attachment'],
      required: true,
    },
    currentStatusCode: { type: String, required: true, index: true },
    semanticCategory: { type: String, required: true, index: true },
    assignedRecruiterId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    interviewDate: Date,
    interviewRound: String,
    interviewFeedback: String,
    offerDate: Date,
    offeredCtcRupees: Number,
    expectedJoiningDate: Date,
    actualJoiningDate: Date,
    rejectionReason: String,
    internalNotes: String,
    candidateVisibleNote: String,
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);
CandidatePipelineStateSchema.index(
  { agencyId: 1, requirementId: 1, candidateAssociationId: 1 },
  { unique: true }
);

export const CandidatePipelineState = mongoose.model<ICandidatePipelineState>(
  'CandidatePipelineState',
  CandidatePipelineStateSchema
);

export interface IOutcomeEvent extends Document {
  eventKey: string;
  agencyId: mongoose.Types.ObjectId;
  requirementId: mongoose.Types.ObjectId;
  clientId?: mongoose.Types.ObjectId;
  candidateAssociationId: string;
  candidateId?: mongoose.Types.ObjectId;
  sourceType: string;
  previousStatusCode?: string;
  newStatusCode: string;
  semanticCategory: SemanticCategory;
  changedBy: mongoose.Types.ObjectId;
  reason?: string;
  notes?: string;
  metadata: Record<string, any>;
  configVersion: number;
  occurredAt: Date;
}

const OutcomeEventSchema = new Schema<IOutcomeEvent>(
  {
    eventKey: { type: String, required: true, unique: true },
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    requirementId: { type: Schema.Types.ObjectId, ref: 'JobRequirement', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', index: true },
    candidateAssociationId: { type: String, required: true, index: true },
    candidateId: { type: Schema.Types.ObjectId, ref: 'Candidate' },
    sourceType: { type: String, required: true },
    previousStatusCode: String,
    newStatusCode: { type: String, required: true },
    semanticCategory: { type: String, required: true, index: true },
    changedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    reason: String,
    notes: String,
    metadata: { type: Schema.Types.Mixed, default: {} },
    configVersion: { type: Number, default: 1 },
    occurredAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true }
);
OutcomeEventSchema.index({ agencyId: 1, clientId: 1, occurredAt: -1 });
OutcomeEventSchema.index({ agencyId: 1, changedBy: 1, occurredAt: -1 });

export const OutcomeEvent = mongoose.model<IOutcomeEvent>('OutcomeEvent', OutcomeEventSchema);
