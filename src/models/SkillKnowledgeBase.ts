import mongoose, { Schema, Document } from 'mongoose';

export type UniversalDomain =
  | 'it_software'
  | 'cloud_devops'
  | 'data_ai'
  | 'cybersecurity'
  | 'hr_recruitment'
  | 'sales_marketing'
  | 'finance_accounting'
  | 'healthcare_lifesciences'
  | 'engineering_manufacturing'
  | 'operations_supplychain'
  | 'general_professional'
  | 'tech'
  | 'recruitment'
  | 'management'
  | 'general';

export type SkillRelationshipCategory =
  | 'exact_equivalence'
  | 'formatting_spelling_variation'
  | 'acronym_expanded_form'
  | 'parent_technology'
  | 'child_technology'
  | 'technical_evidence'
  | 'related_competency'
  | 'related_designation'
  | 'alternative_product'
  | 'transferable_competency'
  | 'unrelated_incompatible';

export type SkillValidationStatus = 'seed_verified' | 'recruiter_verified' | 'ai_unverified' | 'invalidated';

export interface ISkillKnowledgeBase extends Document {
  _id: mongoose.Types.ObjectId;
  canonicalName: string;
  normalizedName: string;
  compactKey: string;
  officialName?: string;
  domain: string;
  jobFamily?: string;
  aliases: string[];
  exactSynonyms?: string[];
  spacingVariants?: string[];
  abbreviationVariants?: string[];
  commonSpellingVariants?: string[];
  relatedTechnologies?: string[];
  parentTechnology?: string;
  isParentPlatform?: boolean;
  isVerified: boolean;
  confidence: number;
  frequency: number;
  source: 'seed' | 'resume_learning' | 'jd_learning' | 'ai_discovery' | 'recruiter_verified';
  relationshipCategory?: SkillRelationshipCategory;
  provenance?: string;
  modelVersion?: string;
  schemaVersion?: string;
  validationStatus?: SkillValidationStatus;
  firstSeenAt: Date;
  lastSeenAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const SkillKnowledgeBaseSchema = new Schema<ISkillKnowledgeBase>(
  {
    canonicalName: {
      type: String,
      required: true,
      trim: true,
    },
    normalizedName: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      unique: true,
      index: true,
    },
    compactKey: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      index: true,
    },
    officialName: {
      type: String,
      trim: true,
    },
    domain: {
      type: String,
      default: 'it_software',
      index: true,
    },
    jobFamily: {
      type: String,
      trim: true,
    },
    aliases: [
      {
        type: String,
        trim: true,
        lowercase: true,
      },
    ],
    exactSynonyms: [
      {
        type: String,
        trim: true,
      },
    ],
    spacingVariants: [
      {
        type: String,
        trim: true,
      },
    ],
    abbreviationVariants: [
      {
        type: String,
        trim: true,
      },
    ],
    commonSpellingVariants: [
      {
        type: String,
        trim: true,
      },
    ],
    relatedTechnologies: [
      {
        type: String,
        trim: true,
      },
    ],
    parentTechnology: {
      type: String,
      trim: true,
    },
    isParentPlatform: {
      type: Boolean,
      default: false,
    },
    isVerified: {
      type: Boolean,
      default: true,
    },
    confidence: {
      type: Number,
      default: 1.0,
      min: 0.0,
      max: 1.0,
    },
    frequency: {
      type: Number,
      default: 1,
      min: 1,
    },
    source: {
      type: String,
      enum: ['seed', 'resume_learning', 'jd_learning', 'ai_discovery', 'recruiter_verified'],
      default: 'resume_learning',
    },
    relationshipCategory: {
      type: String,
      enum: [
        'exact_equivalence',
        'formatting_spelling_variation',
        'acronym_expanded_form',
        'parent_technology',
        'child_technology',
        'technical_evidence',
        'related_competency',
        'related_designation',
        'alternative_product',
        'transferable_competency',
        'unrelated_incompatible',
      ],
      default: 'exact_equivalence',
    },
    provenance: {
      type: String,
      trim: true,
    },
    modelVersion: {
      type: String,
      trim: true,
    },
    schemaVersion: {
      type: String,
      trim: true,
    },
    validationStatus: {
      type: String,
      enum: ['seed_verified', 'recruiter_verified', 'ai_unverified', 'invalidated'],
      default: 'seed_verified',
    },
    firstSeenAt: {
      type: Date,
      default: Date.now,
    },
    lastSeenAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

// Index for alias lookups
SkillKnowledgeBaseSchema.index({ aliases: 1 });

export const SkillKnowledgeBase = mongoose.model<ISkillKnowledgeBase>(
  'SkillKnowledgeBase',
  SkillKnowledgeBaseSchema
);
