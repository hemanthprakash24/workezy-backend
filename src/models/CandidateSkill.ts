import mongoose, { Schema, Document } from 'mongoose';
import { SKILL_CATEGORIES, SkillCategory, EVIDENCE_STRENGTH, EvidenceStrength } from '../config/constants.js';

export interface ICandidateSkill extends Document {
  _id: mongoose.Types.ObjectId;
  candidateId: mongoose.Types.ObjectId;
  skillName: string;
  normalizedSkillName: string;
  category: SkillCategory;
  projectIds: mongoose.Types.ObjectId[];
  responsibilityEvidence: string[];
  evidenceStrength: EvidenceStrength;
  evidenceType?: string;
  sourceLine?: number;
  yearsExperience: number;
  candidateConfirmed: boolean;
  sourceText?: string;
  createdAt: Date;
  updatedAt: Date;
}

const CandidateSkillSchema = new Schema<ICandidateSkill>(
  {
    candidateId: {
      type: Schema.Types.ObjectId,
      ref: 'Candidate',
      required: true,
      index: true,
    },
    skillName: {
      type: String,
      required: true,
      trim: true,
    },
    normalizedSkillName: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      index: true,
    },
    category: {
      type: String,
      enum: Object.values(SKILL_CATEGORIES),
      required: true,
      index: true,
    },
    projectIds: [
      {
        type: Schema.Types.ObjectId,
        ref: 'CandidateProject',
      },
    ],
    responsibilityEvidence: {
      type: [String],
      default: [],
    },
    evidenceStrength: {
      type: String,
      enum: Object.values(EVIDENCE_STRENGTH),
      required: true,
      default: EVIDENCE_STRENGTH.WEAK,
    },
    evidenceType: String,
    sourceLine: Number,
    yearsExperience: {
      type: Number,
      default: 0,
    },
    candidateConfirmed: {
      type: Boolean,
      default: false,
    },
    sourceText: {
      type: String,
    },
  },
  {
    timestamps: true,
  }
);

// Composite index to prevent duplicates per candidate and normalized skill
CandidateSkillSchema.index({ candidateId: 1, normalizedSkillName: 1 }, { unique: true });

export const CandidateSkill =
  (mongoose.models.CandidateSkill as mongoose.Model<ICandidateSkill>) ||
  mongoose.model<ICandidateSkill>('CandidateSkill', CandidateSkillSchema);
