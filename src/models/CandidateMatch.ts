import mongoose, { Schema, Document } from 'mongoose';
import { EvidenceStrength } from '../config/constants.js';

export interface ISkillMatchItem {
  skillName: string;
  rule: string;
  ruleSatisfied: boolean;
  candidateCategory?: string; // current_project, previous_project, general, none
  evidenceStrength: EvidenceStrength;
  candidateExperienceYears: number;
  demonstratedResponsibilities: string[];
  scoreContribution: number;
  reason: string;
  matchedAlternative?: string;
  actualCandidateKeyword?: string;
  relationshipType?: string;
  evidenceSource?: 'structured_skill' | 'technical_evidence' | 'raw_resume_mention' | 'missing';
  groupType?: 'single' | 'or_alternative' | 'and_composite';
}

export interface ICandidateMatch extends Document {
  _id: mongoose.Types.ObjectId;
  requirementId: mongoose.Types.ObjectId;
  candidateId: mongoose.Types.ObjectId;
  overallScore: number; // 0-100%
  mandatoryPassed: boolean;
  scoreCategory: '80_plus' | '70_to_79' | '50_to_69' | 'below_50';
  skillMatches: ISkillMatchItem[];
  matchingExplanation: string;
  experienceMatchScore: number;
  locationMatch: boolean;
  salaryMatch: boolean;
  noticePeriodMatch: boolean;
  isRevealed: boolean;
  revealedAt?: Date;
  revealedByRecruiterId?: mongoose.Types.ObjectId;
  packageId?: mongoose.Types.ObjectId;
  recruiterStatus?: 'none' | 'shortlisted' | 'offered' | 'rejected';
  recruiterStatusUpdatedAt?: Date;
  offeredAt?: Date;
  lastOfferedDigestSentAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const CandidateMatchSchema = new Schema<ICandidateMatch>(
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
    overallScore: {
      type: Number,
      required: true,
      min: 0,
      max: 100,
      index: true,
    },
    mandatoryPassed: {
      type: Boolean,
      required: true,
      index: true,
    },
    scoreCategory: {
      type: String,
      enum: ['80_plus', '70_to_79', '50_to_69', 'below_50'],
      required: true,
      index: true,
    },
    skillMatches: [
      {
        skillName: String,
        rule: String,
        ruleSatisfied: Boolean,
        candidateCategory: String,
        evidenceStrength: String,
        candidateExperienceYears: Number,
        demonstratedResponsibilities: [String],
        scoreContribution: Number,
        reason: String,
        matchedAlternative: String,
        groupType: String,
      },
    ],
    matchingExplanation: {
      type: String,
      required: true,
    },
    experienceMatchScore: {
      type: Number,
      default: 100,
    },
    locationMatch: {
      type: Boolean,
      default: true,
    },
    salaryMatch: {
      type: Boolean,
      default: true,
    },
    noticePeriodMatch: {
      type: Boolean,
      default: true,
    },
    isRevealed: {
      type: Boolean,
      default: false,
      index: true,
    },
    revealedAt: {
      type: Date,
    },
    revealedByRecruiterId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    packageId: {
      type: Schema.Types.ObjectId,
      ref: 'ProfilePackage',
    },
    recruiterStatus: {
      type: String,
      enum: ['none', 'shortlisted', 'offered', 'rejected'],
      default: 'none',
      index: true,
    },
    recruiterStatusUpdatedAt: {
      type: Date,
    },
    offeredAt: {
      type: Date,
    },
    lastOfferedDigestSentAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
  }
);

CandidateMatchSchema.index(
  { requirementId: 1, candidateId: 1 },
  { unique: true }
);

CandidateMatchSchema.index(
  { requirementId: 1, overallScore: -1 }
);

export const CandidateMatch = mongoose.model<ICandidateMatch>(
  'CandidateMatch',
  CandidateMatchSchema
);
