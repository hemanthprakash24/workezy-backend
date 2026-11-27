import mongoose, { Schema, Document } from 'mongoose';

export interface IJobApplication extends Document {
  _id: mongoose.Types.ObjectId;
  requirementId: mongoose.Types.ObjectId;
  candidateId: mongoose.Types.ObjectId;
  source: 'job_assist_auto' | 'candidate_manual' | 'recruiter_sourced';
  status: 'submitted' | 'under_review' | 'shortlisted' | 'interview' | 'rejected' | 'hired';
  matchScore: number;
  matchExplanation: string;
  isEligible: boolean;
  notes?: string;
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
    status: {
      type: String,
      enum: ['submitted', 'under_review', 'shortlisted', 'interview', 'rejected', 'hired'],
      default: 'submitted',
      index: true,
    },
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
