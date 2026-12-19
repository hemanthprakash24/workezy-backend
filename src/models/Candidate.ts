import mongoose, { Schema, Document } from 'mongoose';

export interface ICandidateConsent {
  profileVisibility: 'public_to_agencies' | 'confidential_anonymous' | 'private';
  allowResumeSharing: boolean;
  allowInternalAutoApply: boolean;
  consentTimestamp: Date;
}

export interface ICandidatePreferences {
  targetJobTitles: string[];
  targetLocations: string[];
  expectedSalaryLPA?: number;
  currentSalaryLPA?: number;
  noticePeriodDays?: number;
  openToRemote: boolean;
  preferredEmploymentType: 'full_time' | 'contract' | 'any';
  lastWorkingDate?: Date;
  preferredDesignation?: string;
  workModePreference?: 'remote' | 'hybrid' | 'office' | 'any' | 'unknown';
  relocationWillingness?: 'yes' | 'no' | 'conditional' | 'unknown';
  interviewAvailability?: string;
  careerAspirations?: string;
  availabilityStatus?: 'active' | 'passive' | 'unavailable' | 'unknown';
  opportunityInterest?: 'high' | 'selective' | 'not_interested' | 'unknown';
  intentUpdatedAt?: Date;
  intentFieldTimestamps?: Record<string, Date>;
}

export interface IProfileSnapshot {
  timestamp: Date;
  action: 'extracted' | 'confirmed' | 'manual_update';
  summary?: string;
  education?: any[];
  certifications?: string[];
  skillsCount?: number;
  projectsCount?: number;
}

export interface ICandidate extends Document {
  _id: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  fullName: string;
  email: string;
  phone: string;
  linkedinUrl?: string;
  githubUrl?: string;
  portfolioUrl?: string;
  gender?: 'female' | 'male' | 'other' | 'prefer_not_to_say';
  currentTitle?: string;
  totalExperienceYears: number;
  relevantExperienceYears?: number;
  experienceByTrack?: Array<{
    track: string;
    years: number;
    isCurrentTrack: boolean;
  }>;
  technicalPercent?: number;
  clientFacingPercent?: number;
  consultantRoleType?: 'technical_consultant' | 'techno_functional_consultant' | 'functional_consultant' | 'standard';
  roleSpecialization?: string;
  currentCity?: string;
  summary?: string;
  education: Array<{
    institution: string;
    degree: string;
    fieldOfStudy?: string;
    graduationYear?: number;
  }>;
  certifications: string[];
  originalResumeUrl?: string;
  internalStoragePath?: string;
  originalFileName?: string;
  mimeType?: string;
  storageType?: 'local' | 's3';
  fileSizeBytes?: number;
  resumeTextRaw?: string;
  extractedProfileAt?: Date;
  resumeIntelligence?: import('../services/resumeEvidence.js').ResumeIntelligence;
  parserVersion?: string;
  extractionStatus?: 'verified' | 'needs_review' | 'degraded' | 'failed';
  extractionProvider?: string;
  extractionModel?: string;
  isProfileConfirmed: boolean;
  confirmedAt?: Date;
  extractedProfileSnapshot?: Record<string, any>;
  confirmedProfileSnapshot?: Record<string, any>;
  profileUpdateHistory: IProfileSnapshot[];
  consent: ICandidateConsent;
  preferences: ICandidatePreferences;
  hasActiveJobAssist: boolean;
  jobAssistExpiresAt?: Date;
  lastActiveAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const CandidateSchema = new Schema<ICandidate>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
      index: true,
    },
    fullName: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      index: true,
    },
    phone: {
      type: String,
      trim: true,
    },
    linkedinUrl: {
      type: String,
      trim: true,
    },
    githubUrl: {
      type: String,
      trim: true,
    },
    portfolioUrl: {
      type: String,
      trim: true,
    },
    gender: {
      type: String,
      enum: ['female', 'male', 'other', 'prefer_not_to_say'],
      default: 'prefer_not_to_say',
    },
    currentTitle: {
      type: String,
      trim: true,
    },
    totalExperienceYears: {
      type: Number,
      default: 0,
    },
    relevantExperienceYears: {
      type: Number,
    },
    experienceByTrack: [
      {
        track: { type: String, trim: true },
        years: { type: Number, default: 0 },
        isCurrentTrack: { type: Boolean, default: false },
      },
    ],
    technicalPercent: {
      type: Number,
      min: 0,
      max: 100,
    },
    clientFacingPercent: {
      type: Number,
      min: 0,
      max: 100,
    },
    consultantRoleType: {
      type: String,
      enum: ['technical_consultant', 'techno_functional_consultant', 'functional_consultant', 'standard'],
      default: 'standard',
    },
    roleSpecialization: {
      type: String,
      trim: true,
    },
    currentCity: {
      type: String,
      trim: true,
    },
    summary: {
      type: String,
    },
    education: [
      {
        institution: String,
        degree: String,
        fieldOfStudy: String,
        graduationYear: Number,
      },
    ],
    certifications: [String],
    originalResumeUrl: {
      type: String,
    },
    internalStoragePath: {
      type: String,
    },
    originalFileName: {
      type: String,
    },
    mimeType: {
      type: String,
    },
    storageType: {
      type: String,
      enum: ['local', 's3'],
      default: 'local',
    },
    fileSizeBytes: {
      type: Number,
    },
    resumeTextRaw: {
      type: String,
    },
    extractedProfileAt: {
      type: Date,
    },
    resumeIntelligence: { type: Schema.Types.Mixed, select: false },
    parserVersion: {
      type: String,
      default: '2.1.0',
    },
    extractionStatus: {
      type: String,
      enum: ['verified', 'needs_review', 'degraded', 'failed'],
      default: 'verified',
    },
    extractionProvider: {
      type: String,
    },
    extractionModel: {
      type: String,
    },
    isProfileConfirmed: {
      type: Boolean,
      default: false,
    },
    confirmedAt: {
      type: Date,
    },
    extractedProfileSnapshot: {
      type: Schema.Types.Mixed,
    },
    confirmedProfileSnapshot: {
      type: Schema.Types.Mixed,
    },
    profileUpdateHistory: [
      {
        timestamp: { type: Date, default: Date.now },
        action: { type: String, enum: ['extracted', 'confirmed', 'manual_update'] },
        summary: String,
        education: [Schema.Types.Mixed],
        certifications: [String],
        skillsCount: Number,
        projectsCount: Number,
      },
    ],
    consent: {
      profileVisibility: {
        type: String,
        enum: ['public_to_agencies', 'confidential_anonymous', 'private'],
        default: 'public_to_agencies',
      },
      allowResumeSharing: {
        type: Boolean,
        default: true,
      },
      allowInternalAutoApply: {
        type: Boolean,
        default: false,
      },
      consentTimestamp: {
        type: Date,
        default: Date.now,
      },
    },
    preferences: {
      targetJobTitles: {
        type: [String],
        default: [],
      },
      targetLocations: {
        type: [String],
        default: [],
      },
      expectedSalaryLPA: Number,
      currentSalaryLPA: Number,
      noticePeriodDays: Number,
      openToRemote: {
        type: Boolean,
        default: true,
      },
      preferredEmploymentType: {
        type: String,
        enum: ['full_time', 'contract', 'any'],
        default: 'full_time',
      },
      lastWorkingDate: Date,
      preferredDesignation: String,
      workModePreference: {
        type: String,
        enum: ['remote', 'hybrid', 'office', 'any', 'unknown'],
        default: 'unknown',
      },
      relocationWillingness: {
        type: String,
        enum: ['yes', 'no', 'conditional', 'unknown'],
        default: 'unknown',
      },
      interviewAvailability: String,
      careerAspirations: String,
      availabilityStatus: {
        type: String,
        enum: ['active', 'passive', 'unavailable', 'unknown'],
        default: 'unknown',
      },
      opportunityInterest: {
        type: String,
        enum: ['high', 'selective', 'not_interested', 'unknown'],
        default: 'unknown',
      },
      intentUpdatedAt: Date,
      intentFieldTimestamps: {
        type: Schema.Types.Mixed,
        default: {},
      },
    },
    hasActiveJobAssist: {
      type: Boolean,
      default: false,
      index: true,
    },
    jobAssistExpiresAt: {
      type: Date,
    },
    lastActiveAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

export const Candidate = mongoose.model<ICandidate>('Candidate', CandidateSchema);
