import mongoose, { Schema, Document } from 'mongoose';

export interface ICareerAgentProfile extends Document {
  candidateId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  targetRole: string;
  targetSalaryMinLakhs: number;
  targetLocations: string[];
  consents: {
    autoApplyEnabled: boolean;
    reverseRecruitmentOptIn: boolean;
    allowResumeOptimization: boolean;
    allowInterviewPrep: boolean;
    updatedAt?: Date;
    revokedAt?: Date;
  };
  createdAt: Date;
  updatedAt: Date;
}

const CareerAgentProfileSchema = new Schema<ICareerAgentProfile>(
  {
    candidateId: { type: Schema.Types.ObjectId, ref: 'Candidate', required: true, unique: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    targetRole: { type: String, default: '' },
    targetSalaryMinLakhs: { type: Number, default: 0, min: 0 },
    targetLocations: { type: [String], default: [] },
    consents: {
      autoApplyEnabled: { type: Boolean, default: false },
      reverseRecruitmentOptIn: { type: Boolean, default: false },
      allowResumeOptimization: { type: Boolean, default: true },
      allowInterviewPrep: { type: Boolean, default: true },
      updatedAt: Date,
      revokedAt: Date,
    },
  },
  { timestamps: true }
);

export const CareerAgentProfile =
  (mongoose.models.CareerAgentProfile as mongoose.Model<ICareerAgentProfile>) ||
  mongoose.model<ICareerAgentProfile>('CareerAgentProfile', CareerAgentProfileSchema);

export interface ICareerAgentActivity extends Document {
  candidateId: mongoose.Types.ObjectId;
  actionType:
    | 'job_queued'
    | 'auto_applied'
    | 'review_approved'
    | 'resume_tailored'
    | 'reverse_invite_received'
    | 'reverse_invite_responded'
    | 'consent_updated';
  summary: string;
  requirementId?: mongoose.Types.ObjectId;
  truthfulOnly: boolean;
  createdAt: Date;
}

const CareerAgentActivitySchema = new Schema<ICareerAgentActivity>(
  {
    candidateId: { type: Schema.Types.ObjectId, ref: 'Candidate', required: true, index: true },
    actionType: {
      type: String,
      enum: [
        'job_queued',
        'auto_applied',
        'review_approved',
        'resume_tailored',
        'reverse_invite_received',
        'reverse_invite_responded',
        'consent_updated',
      ],
      required: true,
    },
    summary: { type: String, required: true },
    requirementId: { type: Schema.Types.ObjectId, ref: 'JobRequirement' },
    truthfulOnly: { type: Boolean, default: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const CareerAgentActivity =
  (mongoose.models.CareerAgentActivity as mongoose.Model<ICareerAgentActivity>) ||
  mongoose.model<ICareerAgentActivity>('CareerAgentActivity', CareerAgentActivitySchema);

export interface ICareerAgentApplication extends Document {
  candidateId: mongoose.Types.ObjectId;
  requirementId: mongoose.Types.ObjectId;
  mode: 'review_first' | 'auto_apply';
  status: 'pending_review' | 'submitted' | 'skipped';
  tailoredSummary: string;
  interviewQuestions: string[];
  skillGaps: string[];
  submittedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const CareerAgentApplicationSchema = new Schema<ICareerAgentApplication>(
  {
    candidateId: { type: Schema.Types.ObjectId, ref: 'Candidate', required: true },
    requirementId: { type: Schema.Types.ObjectId, ref: 'JobRequirement', required: true },
    mode: { type: String, enum: ['review_first', 'auto_apply'], required: true },
    status: { type: String, enum: ['pending_review', 'submitted', 'skipped'], default: 'pending_review' },
    tailoredSummary: { type: String, default: '' },
    interviewQuestions: { type: [String], default: [] },
    skillGaps: { type: [String], default: [] },
    submittedAt: Date,
  },
  { timestamps: true }
);

CareerAgentApplicationSchema.index({ candidateId: 1, requirementId: 1 }, { unique: true });

export const CareerAgentApplication =
  (mongoose.models.CareerAgentApplication as mongoose.Model<ICareerAgentApplication>) ||
  mongoose.model<ICareerAgentApplication>('CareerAgentApplication', CareerAgentApplicationSchema);

export interface ICareerAgentReverseInvite extends Document {
  candidateId: mongoose.Types.ObjectId;
  agencyId: mongoose.Types.ObjectId;
  requirementId?: mongoose.Types.ObjectId;
  sanitizedPitch: string;
  status: 'pending' | 'accepted' | 'declined';
  respondedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const CareerAgentReverseInviteSchema = new Schema<ICareerAgentReverseInvite>(
  {
    candidateId: { type: Schema.Types.ObjectId, ref: 'Candidate', required: true, index: true },
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true },
    requirementId: { type: Schema.Types.ObjectId, ref: 'JobRequirement' },
    sanitizedPitch: { type: String, required: true },
    status: { type: String, enum: ['pending', 'accepted', 'declined'], default: 'pending' },
    respondedAt: Date,
  },
  { timestamps: true }
);

export const CareerAgentReverseInvite =
  (mongoose.models.CareerAgentReverseInvite as mongoose.Model<ICareerAgentReverseInvite>) ||
  mongoose.model<ICareerAgentReverseInvite>('CareerAgentReverseInvite', CareerAgentReverseInviteSchema);
