import mongoose, { Schema, Document } from 'mongoose';
import { REQUIREMENT_STATUS, RequirementStatus } from '../config/constants.js';

export interface IJobRequirement extends Document {
  intelligenceVersion?: number;
  _id: mongoose.Types.ObjectId;
  agencyId: mongoose.Types.ObjectId;
  clientId?: mongoose.Types.ObjectId | null;
  clientDisclosureMode?: 'named' | 'confidential';
  isConfidential?: boolean;
  clientDisplayName?: string;
  createdById: mongoose.Types.ObjectId;
  title: string;
  originalTitle?: string;
  domain?: string;
  jobFamily?: string;
  alternateDesignations?: string[];
  description: string;
  minExperienceYears: number | null;
  maxExperienceYears: number | null;
  relevantExperienceYears?: number | null;
  isExperienceUnspecified?: boolean;
  educationRequirements?: Array<{
    degreeLevel: string;
    fieldOfStudy?: string;
    isMandatory: boolean;
    rawSnippet?: string;
    section?: string;
  }>;
  certificationRequirements?: Array<{
    certificationName: string;
    isMandatory: boolean;
    verificationTier?: string;
    rawSnippet?: string;
    section?: string;
  }>;
  extractionConfidence?: {
    ehriScore: number;
    sourceCoverageScore?: number;
    domainCertaintyScore?: number;
    consistencyScore?: number;
    schemaValidationScore?: number;
    requiresRecruiterReview: boolean;
    criticalWarnings: string[];
    advisory?: string;
  };
  location: string;
  openToRemote: boolean;
  workMode?: 'onsite' | 'remote' | 'hybrid' | 'unspecified';
  shiftRequirements?: string;
  workingDays?: string;
  interviewRequirements?: string;
  languageRequirements?: string[];
  isFresherEligible?: boolean;
  designationConfidence?: 'high' | 'medium' | 'low';
  designationDiscrepancy?: {
    detected: boolean;
    message?: string;
  };
  conflictWarnings?: Array<{
    code: string;
    severity: 'warning' | 'critical';
    message: string;
    resolved?: boolean;
    resolutionNote?: string;
  }>;
  jdDocument?: {
    filename: string;
    mimeType: string;
    fileSize: number;
    storageType: 'local' | 's3';
    storagePath: string;
    extractionMethod?: string;
    uploadedAt: Date;
    uploadedById?: mongoose.Types.ObjectId;
  };
  analysisMetadata?: {
    version: string;
    status: 'pending' | 'completed' | 'failed';
    analyzedAt?: Date;
    providerUsed?: string;
    recruiterApproved: boolean;
    approvedAt?: Date;
    approvedById?: mongoose.Types.ObjectId;
    recruiterModified: boolean;
  };
  minSalaryLPA?: number;
  maxSalaryLPA?: number;
  noticePeriodDaysMax?: number;
  diversityPreference?: 'open' | 'women';
  targetCompanies?: string[];
  targetProjectNames?: string[];
  experienceCountMode?: 'current_track_only' | 'include_related_consultant' | 'total_experience';
  consultantProfilePreference?: 'any' | 'technical_consultant' | 'techno_functional_consultant' | 'functional_consultant';
  minTechnicalPercent?: number;
  minClientFacingPercent?: number;
  sourceCurrentLocation?: string;
  preferredRelocationLocation?: string;
  employmentType: 'full_time' | 'contract' | 'any';
  postingType?: 'requirement' | 'free_job_posting';
  isPublic?: boolean;
  externalApplyUrl?: string;
  openingsCount: number;
  status: RequirementStatus;
  slotId?: mongoose.Types.ObjectId;
  slotOccupiedAt?: Date;
  expiresAt?: Date;
  remindersSent: number[];
  extensionCount: number;
  lastExtendedAt?: Date;
  closureReason?: string;
  activePackageId?: mongoose.Types.ObjectId;
  allowTechnicalEvidenceToSatisfyMandatory?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const JobRequirementSchema = new Schema<IJobRequirement>(
  {
    intelligenceVersion: {type:Number, min:1, default:1},
    agencyId: {
      type: Schema.Types.ObjectId,
      ref: 'Agency',
      required: true,
      index: true,
    },
    clientId: {
      type: Schema.Types.ObjectId,
      ref: 'Client',
      required: false,
      default: null,
      index: true,
    },
    clientDisclosureMode: {
      type: String,
      enum: ['named', 'confidential'],
      default: 'named',
    },
    isConfidential: {
      type: Boolean,
      default: false,
      index: true,
    },
    clientDisplayName: {
      type: String,
      trim: true,
    },
    isPublic: {
      type: Boolean,
      default: true,
      index: true,
    },
    createdById: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    originalTitle: {
      type: String,
      trim: true,
    },
    domain: {
      type: String,
      trim: true,
      index: true,
    },
    jobFamily: {
      type: String,
      trim: true,
    },
    alternateDesignations: {
      type: [String],
      default: [],
    },
    description: {
      type: String,
      required: true,
    },
    minExperienceYears: {
      type: Number,
      default: null,
    },
    maxExperienceYears: {
      type: Number,
      default: null,
    },
    relevantExperienceYears: {
      type: Number,
      default: null,
    },
    isExperienceUnspecified: {
      type: Boolean,
      default: false,
    },
    educationRequirements: [
      {
        degreeLevel: String,
        fieldOfStudy: String,
        isMandatory: { type: Boolean, default: false },
        rawSnippet: String,
        section: String,
      },
    ],
    certificationRequirements: [
      {
        certificationName: String,
        isMandatory: { type: Boolean, default: false },
        verificationTier: { type: String, default: 'preferred' },
        rawSnippet: String,
        section: String,
      },
    ],
    extractionConfidence: {
      ehriScore: Number,
      sourceCoverageScore: Number,
      domainCertaintyScore: Number,
      consistencyScore: Number,
      schemaValidationScore: Number,
      requiresRecruiterReview: Boolean,
      criticalWarnings: [String],
      advisory: String,
    },
    location: {
      type: String,
      required: false,
      default: '',
      trim: true,
      index: true,
    },
    openToRemote: {
      type: Boolean,
      default: false,
    },
    workMode: {
      type: String,
      enum: ['onsite', 'remote', 'hybrid', 'unspecified'],
      default: 'unspecified',
    },
    shiftRequirements: {
      type: String,
      trim: true,
    },
    workingDays: {
      type: String,
      trim: true,
    },
    interviewRequirements: {
      type: String,
      trim: true,
    },
    languageRequirements: {
      type: [String],
      default: [],
    },
    isFresherEligible: {
      type: Boolean,
      default: false,
    },
    designationConfidence: {
      type: String,
      enum: ['high', 'medium', 'low'],
    },
    designationDiscrepancy: {
      detected: { type: Boolean, default: false },
      message: String,
    },
    conflictWarnings: [
      {
        code: String,
        severity: { type: String, enum: ['warning', 'critical'], default: 'warning' },
        message: String,
        resolved: { type: Boolean, default: false },
        resolutionNote: String,
      },
    ],
    jdDocument: {
      filename: String,
      mimeType: String,
      fileSize: Number,
      storageType: { type: String, enum: ['local', 's3'] },
      storagePath: String,
      extractionMethod: String,
      uploadedAt: Date,
      uploadedById: { type: Schema.Types.ObjectId, ref: 'User' },
    },
    analysisMetadata: {
      version: { type: String, default: '2.1.0' },
      status: { type: String, enum: ['pending', 'completed', 'failed'], default: 'completed' },
      analyzedAt: Date,
      providerUsed: String,
      recruiterApproved: { type: Boolean, default: false },
      approvedAt: Date,
      approvedById: { type: Schema.Types.ObjectId, ref: 'User' },
      recruiterModified: { type: Boolean, default: false },
    },
    allowTechnicalEvidenceToSatisfyMandatory: {
      type: Boolean,
      default: false,
    },
    minSalaryLPA: Number,
    maxSalaryLPA: Number,
    noticePeriodDaysMax: Number,
    diversityPreference: {
      type: String,
      enum: ['open', 'women'],
      default: 'open',
    },
    targetCompanies: {
      type: [String],
      default: [],
    },
    targetProjectNames: {
      type: [String],
      default: [],
    },
    experienceCountMode: {
      type: String,
      enum: ['current_track_only', 'include_related_consultant', 'total_experience'],
      default: 'include_related_consultant',
    },
    consultantProfilePreference: {
      type: String,
      enum: ['any', 'technical_consultant', 'techno_functional_consultant', 'functional_consultant'],
      default: 'any',
    },
    minTechnicalPercent: {
      type: Number,
      min: 0,
      max: 100,
    },
    minClientFacingPercent: {
      type: Number,
      min: 0,
      max: 100,
    },
    sourceCurrentLocation: {
      type: String,
      trim: true,
    },
    preferredRelocationLocation: {
      type: String,
      trim: true,
    },
    employmentType: {
      type: String,
      enum: ['full_time', 'contract', 'any'],
      default: 'full_time',
    },
    postingType: {
      type: String,
      enum: ['requirement', 'free_job_posting'],
      default: 'requirement',
      index: true,
    },
    externalApplyUrl: {
      type: String,
      trim: true,
    },
    openingsCount: {
      type: Number,
      default: 1,
    },
    status: {
      type: String,
      enum: Object.values(REQUIREMENT_STATUS),
      default: REQUIREMENT_STATUS.DRAFT,
      index: true,
    },
    slotId: {
      type: Schema.Types.ObjectId,
      ref: 'RequirementSlot',
    },
    slotOccupiedAt: {
      type: Date,
    },
    expiresAt: {
      type: Date,
      index: true,
    },
    remindersSent: {
      type: [Number],
      default: [],
    },
    extensionCount: {
      type: Number,
      default: 0,
    },
    lastExtendedAt: {
      type: Date,
    },
    closureReason: {
      type: String,
    },
    activePackageId: {
      type: Schema.Types.ObjectId,
      ref: 'ProfilePackage',
    },
  },
  {
    timestamps: true,
  }
);

export const JobRequirement = mongoose.model<IJobRequirement>(
  'JobRequirement',
  JobRequirementSchema
);
