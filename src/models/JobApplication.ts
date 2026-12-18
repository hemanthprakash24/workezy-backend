import mongoose, { Schema, Document } from 'mongoose';

export interface IStatusHistoryItem {
  status: 'submitted' | 'under_review' | 'shortlisted' | 'interview' | 'offered' | 'rejected' | 'hired';
  changedBy: mongoose.Types.ObjectId;
  changedByRole: string;
  changedAt: Date;
  notes?: string;
}

export interface IJobApplication extends Document {
  _id: mongoose.Types.ObjectId;
  requirementId: mongoose.Types.ObjectId;
  candidateId: mongoose.Types.ObjectId;
  source: 'job_assist_auto' | 'candidate_manual' | 'recruiter_sourced';
  applicationConsentScope?: 'requirement_only' | 'public_to_agencies';
  screeningStatus?: 'screened' | 'pending_screening';
  referralSource?: string;
  utmSource?: string;
  status: 'submitted' | 'under_review' | 'shortlisted' | 'interview' | 'offered' | 'rejected' | 'hired';
  statusHistory: IStatusHistoryItem[];
  matchScore: number;
  matchExplanation: string;
  isEligible: boolean;
  notes?: string;
  offeredAt?: Date;
  lastOfferedDigestSentAt?: Date;
  appliedAt: Date;
  updatedAt: Date;
}

const JobApplicationSchema = new Schema<IJobApplication>(
  {
    requirementId: {
      type: Schema.Types.ObjectId,
      ref: 'JobRequirement',
      required: true,
      index: true,
    },
    candidateId: {
      type: Schema.Types.ObjectId,
      ref: 'Candidate',
      required: true,
      index: true,
    },
    source: {
      type: String,
      enum: ['job_assist_auto', 'candidate_manual', 'recruiter_sourced'],
      required: true,
      index: true,
    },
    applicationConsentScope: {
      type: String,
      enum: ['requirement_only', 'public_to_agencies'],
      default: 'requirement_only',
    },
    screeningStatus: {
      type: String,
      enum: ['screened', 'pending_screening'],
      default: 'screened',
      index: true,
    },
    referralSource: {
      type: String,
      trim: true,
    },
    utmSource: {
      type: String,
      trim: true,
    },
    status: {
      type: String,
      enum: ['submitted', 'under_review', 'shortlisted', 'interview', 'offered', 'rejected', 'hired'],
      default: 'submitted',
      index: true,
    },
    statusHistory: [
      {
        status: {
          type: String,
          enum: ['submitted', 'under_review', 'shortlisted', 'interview', 'offered', 'rejected', 'hired'],
          required: true,
        },
        changedBy: {
          type: Schema.Types.ObjectId,
          ref: 'User',
          required: true,
        },
        changedByRole: {
          type: String,
          required: true,
        },
        changedAt: {
          type: Date,
          default: Date.now,
        },
        notes: {
          type: String,
        },
      },
    ],
    matchScore: {
      type: Number,
      required: true,
    },
    matchExplanation: {
      type: String,
      required: true,
    },
    isEligible: {
      type: Boolean,
      default: true,
    },
    notes: {
      type: String,
    },
    offeredAt: {
      type: Date,
    },
    lastOfferedDigestSentAt: {
      type: Date,
    },
    appliedAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

// Prevent duplicate applications by the same candidate to the same requirement
JobApplicationSchema.index(
  { requirementId: 1, candidateId: 1 },
  { unique: true }
);

export const JobApplication = mongoose.model<IJobApplication>(
  'JobApplication',
  JobApplicationSchema
);
