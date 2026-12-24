import mongoose, { Schema, Document } from 'mongoose';

export interface IChallengeResume {
  candidateCode: string;
  displayLabel: string;
  yearsExperience: number;
  summary: string;
  skills: string[];
  highlights: string[];
}

export interface IChallengePackage extends Document {
  packageCode: string;
  category: 'it' | 'non_it';
  displayTitle: string;
  status: 'draft' | 'approved' | 'archived';
  datasetVersion: number;
  jdTitle: string;
  jdText: string;
  mandatorySkills: string[];
  shortlistSize: number;
  resumes: IChallengeResume[];
  acceptableShortlists: string[][];
  evidenceNotes: Record<string, string>;
  workezzyShortlist: string[];
  workezzyMatchTimeMs: number;
  workezzyAccuracyPercent: number;
  preprocessingDisclosed: boolean;
  approvedBy?: mongoose.Types.ObjectId;
  approvedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const ChallengePackageSchema = new Schema<IChallengePackage>(
  {
    packageCode: { type: String, required: true, unique: true, index: true },
    category: { type: String, enum: ['it', 'non_it'], required: true, index: true },
    displayTitle: { type: String, required: true },
    status: { type: String, enum: ['draft', 'approved', 'archived'], default: 'draft', index: true },
    datasetVersion: { type: Number, default: 1 },
    jdTitle: { type: String, required: true },
    jdText: { type: String, required: true },
    mandatorySkills: { type: [String], default: [] },
    shortlistSize: { type: Number, default: 3 },
    resumes: { type: [Schema.Types.Mixed] as any, default: [] },
    acceptableShortlists: { type: [[String]], default: [] },
    evidenceNotes: { type: Schema.Types.Mixed, default: {} },
    workezzyShortlist: { type: [String], default: [] },
    workezzyMatchTimeMs: { type: Number, default: 38 },
    workezzyAccuracyPercent: { type: Number, default: 100 },
    preprocessingDisclosed: { type: Boolean, default: true },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
  },
  { timestamps: true }
);

export const ChallengePackage =
  (mongoose.models.ChallengePackage as mongoose.Model<IChallengePackage>) ||
  mongoose.model<IChallengePackage>('ChallengePackage', ChallengePackageSchema);

export interface IChallengeSession extends Document {
  sessionId: string;
  packageId: mongoose.Types.ObjectId;
  packageCode: string;
  category: 'it' | 'non_it';
  userId: mongoose.Types.ObjectId;
  agencyId?: mongoose.Types.ObjectId;
  startedAt: Date;
  submittedAt?: Date;
  recruiterElapsedMs?: number;
  workezzyCompletionMs: number;
  recruiterShortlist: string[];
  recruiterAccuracyPercent?: number;
  workezzyAccuracyPercent?: number;
  mandatoryMissedByRecruiter: string[];
  outcome: 'in_progress' | 'recruiter_win' | 'workezzy_win' | 'draw' | 'under_review' | 'invalid';
  certificateId?: string;
  certificateTitle?: string;
  publicConsentName?: string;
  isValidForPublicStats: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const ChallengeSessionSchema = new Schema<IChallengeSession>(
  {
    sessionId: { type: String, required: true, unique: true, index: true },
    packageId: { type: Schema.Types.ObjectId, ref: 'ChallengePackage', required: true, index: true },
    packageCode: { type: String, required: true },
    category: { type: String, enum: ['it', 'non_it'], required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', index: true },
    startedAt: { type: Date, required: true, default: Date.now },
    submittedAt: { type: Date },
    recruiterElapsedMs: { type: Number },
    workezzyCompletionMs: { type: Number, default: 38 },
    recruiterShortlist: { type: [String], default: [] },
    recruiterAccuracyPercent: { type: Number },
    workezzyAccuracyPercent: { type: Number },
    mandatoryMissedByRecruiter: { type: [String], default: [] },
    outcome: {
      type: String,
      enum: ['in_progress', 'recruiter_win', 'workezzy_win', 'draw', 'under_review', 'invalid'],
      default: 'in_progress',
      index: true,
    },
    certificateId: { type: String, unique: true, sparse: true },
    certificateTitle: { type: String },
    publicConsentName: { type: String },
    isValidForPublicStats: { type: Boolean, default: false, index: true },
  },
  { timestamps: true }
);

export const ChallengeSession =
  (mongoose.models.ChallengeSession as mongoose.Model<IChallengeSession>) ||
  mongoose.model<IChallengeSession>('ChallengeSession', ChallengeSessionSchema);
