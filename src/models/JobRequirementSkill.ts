import mongoose, { Schema, Document } from 'mongoose';
import { MATCH_RULES, MatchRule } from '../config/constants.js';

export interface IJobRequirementSkill extends Document {
  _id: mongoose.Types.ObjectId;
  requirementId: mongoose.Types.ObjectId;
  skillName: string;
  normalizedSkillName: string;
  matchRule: MatchRule;
  minYearsExperience?: number;
  weight: number; // 1-10 priority weighting
  synonyms?: string[]; // Alternate keywords / synonyms for this skill
  groupType?: 'single' | 'or_alternative' | 'and_composite';
  groupId?: string;
  acceptableAlternatives?: string[];
  compositeSkills?: string[];
  parentTechnology?: string;
  parentSkill?: string;
  category?: string;
  skillCategory?: string;
  confidence?: 'high' | 'medium' | 'low';
  needsReview?: boolean;
  recruiterModified?: boolean;
  extractedPriority?: 'explicit_mandatory' | 'recommended_mandatory' | 'required' | 'preferred' | 'supporting' | 'needs_confirmation';
  recommendedPriority?: 'explicit_mandatory' | 'recommended_mandatory' | 'required' | 'preferred' | 'supporting' | 'needs_confirmation';
  classificationReason?: string;
  recruiterConfirmedPriority?: 'mandatory' | 'required' | 'preferred' | 'supporting';
  allowTechnicalEvidenceToSatisfyMandatory?: boolean;
  rawSnippet?: string;
  section?: string;
  matchedAlternative?: string;
  createdAt: Date;
  updatedAt: Date;
}

const JobRequirementSkillSchema = new Schema<IJobRequirementSkill>(
  {
    requirementId: {
      type: Schema.Types.ObjectId,
      ref: 'JobRequirement',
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
    matchRule: {
      type: String,
      enum: Object.values(MATCH_RULES),
      required: true,
      default: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
    },
    minYearsExperience: {
      type: Number,
      default: 0,
    },
    weight: {
      type: Number,
      default: 5,
      min: 1,
      max: 10,
    },
    synonyms: {
      type: [String],
      default: [],
    },
    groupType: {
      type: String,
      enum: ['single', 'or_alternative', 'and_composite'],
      default: 'single',
    },
    groupId: {
      type: String,
      trim: true,
    },
    acceptableAlternatives: {
      type: [String],
      default: [],
    },
    compositeSkills: {
      type: [String],
      default: [],
    },
    parentTechnology: {
      type: String,
      trim: true,
    },
    parentSkill: {
      type: String,
      trim: true,
    },
    category: {
      type: String,
      trim: true,
    },
    skillCategory: {
      type: String,
      trim: true,
      default: 'general',
    },
    confidence: {
      type: String,
      enum: ['high', 'medium', 'low'],
      default: 'medium',
    },
    needsReview: {
      type: Boolean,
      default: false,
    },
    recruiterModified: {
      type: Boolean,
      default: false,
    },
    extractedPriority: {
      type: String,
      enum: ['explicit_mandatory', 'recommended_mandatory', 'required', 'preferred', 'supporting', 'needs_confirmation'],
    },
    recommendedPriority: {
      type: String,
      enum: ['explicit_mandatory', 'recommended_mandatory', 'required', 'preferred', 'supporting', 'needs_confirmation'],
    },
    classificationReason: {
      type: String,
      trim: true,
    },
    recruiterConfirmedPriority: {
      type: String,
      enum: ['mandatory', 'required', 'preferred', 'supporting'],
    },
    allowTechnicalEvidenceToSatisfyMandatory: {
      type: Boolean,
      default: false,
    },
    rawSnippet: {
      type: String,
      trim: true,
    },
    section: {
      type: String,
      trim: true,
    },
    matchedAlternative: {
      type: String,
      trim: true,
    },
  },
  {
    timestamps: true,
  }
);

JobRequirementSkillSchema.index(
  { requirementId: 1, normalizedSkillName: 1 },
  { unique: true }
);

export const JobRequirementSkill = mongoose.model<IJobRequirementSkill>(
  'JobRequirementSkill',
  JobRequirementSkillSchema
);
