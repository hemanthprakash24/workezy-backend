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
