import mongoose, { Schema, Document } from 'mongoose';

export interface IAiQuotaState extends Document {
  provider: string;
  modelName: string;
  rpmLimit: number;
  tpmLimit: number;
  rpdLimit: number;
  tpdLimit: number;
  windowMinuteKey: string;
  minuteRequestsUsed: number;
  minuteTokensUsed: number;
  dayKey: string;
  dayRequestsUsed: number;
  dayTokensUsed: number;
  remainingRequestsHeader?: number;
  remainingTokensHeader?: number;
  retryAfterUntil?: Date;
  lastError?: string;
  updatedAt: Date;
}

const AiQuotaStateSchema = new Schema<IAiQuotaState>(
  {
    provider: { type: String, required: true },
    modelName: { type: String, required: true },
    rpmLimit: { type: Number, default: 15 },
    tpmLimit: { type: Number, default: 8000 },
    rpdLimit: { type: Number, default: 1500 },
    tpdLimit: { type: Number, default: 500000 },
    windowMinuteKey: { type: String, default: '' },
    minuteRequestsUsed: { type: Number, default: 0 },
    minuteTokensUsed: { type: Number, default: 0 },
    dayKey: { type: String, default: '' },
    dayRequestsUsed: { type: Number, default: 0 },
    dayTokensUsed: { type: Number, default: 0 },
    remainingRequestsHeader: { type: Number },
    remainingTokensHeader: { type: Number },
    retryAfterUntil: { type: Date },
    lastError: { type: String },
  },
  { timestamps: true }
);

AiQuotaStateSchema.index({ provider: 1, modelName: 1 }, { unique: true });

export interface IAiUsageDaily extends Document {
  day: string;
  feature: string;
  provider: string;
  modelName: string;
  requests: number;
  successes: number;
  failures: number;
  rateLimitErrors: number;
  retries: number;
  cacheHits: number;
  cacheMisses: number;
  avoidedRequests: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  totalLatencyMs: number;
  estimatedCostUsd: number;
}

const AiUsageDailySchema = new Schema<IAiUsageDaily>(
  {
    day: { type: String, required: true, index: true },
    feature: { type: String, required: true },
    provider: { type: String, required: true },
    modelName: { type: String, required: true },
    requests: { type: Number, default: 0 },
    successes: { type: Number, default: 0 },
    failures: { type: Number, default: 0 },
    rateLimitErrors: { type: Number, default: 0 },
    retries: { type: Number, default: 0 },
    cacheHits: { type: Number, default: 0 },
    cacheMisses: { type: Number, default: 0 },
    avoidedRequests: { type: Number, default: 0 },
    inputTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
    reasoningTokens: { type: Number, default: 0 },
    totalTokens: { type: Number, default: 0 },
    totalLatencyMs: { type: Number, default: 0 },
    estimatedCostUsd: { type: Number, default: 0 },
  },
  { timestamps: true }
);

AiUsageDailySchema.index({ day: 1, feature: 1, provider: 1, modelName: 1 }, { unique: true });

export const AiQuotaState =
  mongoose.models.AiQuotaState || mongoose.model<IAiQuotaState>('AiQuotaState', AiQuotaStateSchema);

export const AiUsageDaily =
  mongoose.models.AiUsageDaily || mongoose.model<IAiUsageDaily>('AiUsageDaily', AiUsageDailySchema);
