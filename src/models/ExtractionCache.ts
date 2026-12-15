import mongoose, { Schema, Document } from 'mongoose';

export interface IExtractionCache extends Document {
  cacheKey: string;
  tenantScope: string;
  documentType: 'resume' | 'jd';
  contentHash: string;
  fileHash?: string;
  promptVersion: string;
  schemaVersion: string;
  provider: string;
  modelName: string;
  verificationStatus: 'verified' | 'needs_review';
  extractedPayload: Record<string, any>;
  hitCount: number;
  lastHitAt?: Date;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const ExtractionCacheSchema = new Schema<IExtractionCache>(
  {
    cacheKey: { type: String, required: true, unique: true, index: true },
    tenantScope: { type: String, required: true, index: true },
    documentType: { type: String, enum: ['resume', 'jd'], required: true },
    contentHash: { type: String, required: true, index: true },
    fileHash: { type: String },
    promptVersion: { type: String, required: true },
    schemaVersion: { type: String, required: true },
    provider: { type: String, required: true },
    modelName: { type: String, required: true },
    verificationStatus: { type: String, enum: ['verified', 'needs_review'], default: 'verified' },
    extractedPayload: { type: Schema.Types.Mixed, required: true },
    hitCount: { type: Number, default: 0 },
    lastHitAt: { type: Date },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
      index: { expireAfterSeconds: 0 },
    },
  },
  { timestamps: true }
);

ExtractionCacheSchema.index({ tenantScope: 1, documentType: 1, contentHash: 1 });

export const ExtractionCache =
  mongoose.models.ExtractionCache || mongoose.model<IExtractionCache>('ExtractionCache', ExtractionCacheSchema);
