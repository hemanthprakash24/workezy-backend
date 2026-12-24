import mongoose, { Schema, Document } from 'mongoose';

export interface IReadinessBreakdownItem {
  criterion: string;
  maxPoints: number;
  awardedPoints: number;
  reason: string;
}

export interface IOptimizedResumeVersion extends Document {
  candidateId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  originalResumeFileId?: mongoose.Types.ObjectId;
  canonicalProfileVersion: number;
  optimizationVersion: string;
  rubricVersion: string;
  templateVersion: string;
  requestHash: string;
  mode: 'general' | 'jd_specific';
  targetDesignation: string;
  targetRequirementId?: mongoose.Types.ObjectId;
  targetJdTitle?: string;
  originalScore: number;
  optimizedScore: number;
  scoreDelta: number;
  originalBreakdown: IReadinessBreakdownItem[];
  optimizedBreakdown: IReadinessBreakdownItem[];
  structuredContent: {
    fullName: string;
    email?: string;
    phone?: string;
    location?: string;
    summary: string;
    skills: string[];
    experience: Array<{
      title: string;
      company: string;
      duration: string;
      highlights: string[];
    }>;
    projects: Array<{
      name: string;
      technologies: string[];
      description: string;
    }>;
    education: Array<{
      degree: string;
      institution: string;
      year: string;
    }>;
  };
  changeSummary: string[];
  missingInfoPrompts: string[];
  validationStatus: 'passed' | 'fallback_deterministic' | 'needs_candidate_input';
  validationIssues: string[];
  watermarkedPreviewHtml: string;
  pdfStorageKey?: string;
  isCleanDownloadUnlocked: boolean;
  associatedApplicationId?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ReadinessBreakdownSchema = new Schema<IReadinessBreakdownItem>(
  {
    criterion: { type: String, required: true },
    maxPoints: { type: Number, required: true },
    awardedPoints: { type: Number, required: true },
    reason: { type: String, required: true },
  },
  { _id: false }
);

const OptimizedResumeVersionSchema = new Schema<IOptimizedResumeVersion>(
  {
    candidateId: { type: Schema.Types.ObjectId, ref: 'Candidate', required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    originalResumeFileId: { type: Schema.Types.ObjectId, ref: 'CandidateResumeFile' },
    canonicalProfileVersion: { type: Number, default: 1 },
    optimizationVersion: { type: String, default: '2.1.0' },
    rubricVersion: { type: String, default: '2.1.0' },
    templateVersion: { type: String, default: 'ats-single-col-v1' },
    requestHash: { type: String, required: true, index: true },
    mode: { type: String, enum: ['general', 'jd_specific'], default: 'general' },
    targetDesignation: { type: String, default: 'General Professional' },
    targetRequirementId: { type: Schema.Types.ObjectId, ref: 'JobRequirement' },
    targetJdTitle: { type: String },
    originalScore: { type: Number, required: true },
    optimizedScore: { type: Number, required: true },
    scoreDelta: { type: Number, required: true },
    originalBreakdown: { type: [ReadinessBreakdownSchema], default: [] },
    optimizedBreakdown: { type: [ReadinessBreakdownSchema], default: [] },
    structuredContent: {
      fullName: { type: String, required: true },
      email: { type: String },
      phone: { type: String },
      location: { type: String },
      summary: { type: String, default: '' },
      skills: { type: [String], default: [] },
      experience: { type: [Schema.Types.Mixed], default: [] },
      projects: { type: [Schema.Types.Mixed], default: [] },
      education: { type: [Schema.Types.Mixed], default: [] },
    },
    changeSummary: { type: [String], default: [] },
    missingInfoPrompts: { type: [String], default: [] },
    validationStatus: {
      type: String,
      enum: ['passed', 'fallback_deterministic', 'needs_candidate_input'],
      default: 'passed',
    },
    validationIssues: { type: [String], default: [] },
    watermarkedPreviewHtml: { type: String, required: true },
    pdfStorageKey: { type: String },
    isCleanDownloadUnlocked: { type: Boolean, default: false },
    associatedApplicationId: { type: Schema.Types.ObjectId, ref: 'JobApplication' },
  },
  { timestamps: true }
);

OptimizedResumeVersionSchema.index({ candidateId: 1, requestHash: 1 });

export const OptimizedResumeVersion =
  (mongoose.models.OptimizedResumeVersion as mongoose.Model<IOptimizedResumeVersion>) ||
  mongoose.model<IOptimizedResumeVersion>('OptimizedResumeVersion', OptimizedResumeVersionSchema);
