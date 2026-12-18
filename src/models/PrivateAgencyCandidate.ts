import mongoose, { Schema, Document } from 'mongoose';

export interface IPrivateAgencyCandidate extends Document {
  _id: mongoose.Types.ObjectId;
  agencyId: mongoose.Types.ObjectId;
  uploadedByUserId: mongoose.Types.ObjectId;
  fullName: string;
  email?: string;
  phone?: string;
  currentTitle?: string;
  totalExperienceYears: number;
  currentCity?: string;
  summary?: string;
  skills: Array<{
    skillName: string;
    category: 'current_project' | 'previous_project' | 'general';
    evidenceStrength: 'strong' | 'partial' | 'weak';
    yearsExperience?: number;
  }>;
  projects: Array<{
    projectName: string;
    companyName?: string;
    isCurrentProject?: boolean;
    role?: string;
    skillsUsed: string[];
  }>;
  resumeIntelligence?: Record<string, any>;
  sourceFileHash: string;
  originalFileName: string;
  mimeType: string;
  internalStoragePath?: string;
  storageType?: 'local' | 's3';
  fileSizeBytes?: number;
  extractionStatus: 'queued' | 'processing' | 'verified' | 'needs_review' | 'degraded' | 'failed';
  extractionError?: string;
  recruiterStatus: 'none' | 'shortlisted' | 'rejected';
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const PrivateAgencyCandidateSchema = new Schema<IPrivateAgencyCandidate>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    uploadedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    fullName: { type: String, required: true, trim: true },
    email: { type: String, trim: true, lowercase: true },
    phone: { type: String, trim: true },
    currentTitle: { type: String, trim: true },
    totalExperienceYears: { type: Number, default: 0 },
    currentCity: { type: String, trim: true },
    summary: { type: String },
    skills: [
      {
        skillName: { type: String, required: true },
        category: { type: String, enum: ['current_project', 'previous_project', 'general'], default: 'general' },
        evidenceStrength: { type: String, enum: ['strong', 'partial', 'weak'], default: 'weak' },
        yearsExperience: { type: Number },
      },
    ],
    projects: [
      {
        projectName: { type: String, required: true },
        companyName: { type: String },
        isCurrentProject: { type: Boolean, default: false },
        role: { type: String },
        skillsUsed: [{ type: String }],
      },
    ],
    resumeIntelligence: { type: Schema.Types.Mixed },
    sourceFileHash: { type: String, required: true, index: true },
    originalFileName: { type: String, required: true },
    mimeType: { type: String, required: true },
    internalStoragePath: { type: String },
    storageType: { type: String, enum: ['local', 's3'], default: 's3' },
    fileSizeBytes: { type: Number },
    extractionStatus: {
      type: String,
      enum: ['queued', 'processing', 'verified', 'needs_review', 'degraded', 'failed'],
      default: 'queued',
      index: true,
    },
    extractionError: { type: String },
    recruiterStatus: { type: String, enum: ['none', 'shortlisted', 'rejected'], default: 'none' },
    notes: { type: String },
  },
  { timestamps: true }
);

// Tenant-isolated duplicate detection index
PrivateAgencyCandidateSchema.index({ agencyId: 1, sourceFileHash: 1 });

export const PrivateAgencyCandidate = mongoose.model<IPrivateAgencyCandidate>(
  'PrivateAgencyCandidate',
  PrivateAgencyCandidateSchema
);
