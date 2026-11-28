import mongoose, { Schema, Document } from 'mongoose';

export interface ISkillKnowledgeBase extends Document {
  _id: mongoose.Types.ObjectId;
  canonicalName: string;
  normalizedName: string;
  aliases: string[];
  domain: 'tech' | 'recruitment' | 'data_ai' | 'cloud_devops' | 'management' | 'general';
  frequency: number;
  source: 'seed' | 'resume_learning' | 'jd_learning' | 'ai_discovery';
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
    aliases: [
      {
        type: String,
        trim: true,
        lowercase: true,
      },
    ],
    domain: {
      type: String,
      enum: ['tech', 'recruitment', 'data_ai', 'cloud_devops', 'management', 'general'],
      default: 'tech',
      index: true,
    },
    frequency: {
      type: Number,
      default: 1,
      min: 1,
    },
    source: {
      type: String,
      enum: ['seed', 'resume_learning', 'jd_learning', 'ai_discovery'],
      default: 'resume_learning',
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
