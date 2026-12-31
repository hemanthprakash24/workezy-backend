import mongoose, { Schema, Document } from 'mongoose';

export interface IJobExecutionLock extends Document {
  jobName: string;
  executionKey: string; // e.g. "wallet_expiry_2026-11-26" or "job_assist_2026-11-26T04:00"
  status: 'running' | 'completed' | 'failed';
  ownerId?: string;
  attempt?: number;
  startedAt: Date;
  completedAt?: Date;
  result?: Record<string, any>;
  errorMessage?: string;
  expiresAt: Date;
}

const JobExecutionLockSchema = new Schema<IJobExecutionLock>(
  {
    jobName: {
      type: String,
      required: true,
      index: true,
    },
    executionKey: {
      type: String,
      required: true,
      unique: true, // Guarantees strictly one execution per scheduled key
      index: true,
    },
    status: {
      type: String,
      enum: ['running', 'completed', 'failed'],
      default: 'running',
    },
    ownerId: {
      type: String,
    },
    attempt: {
      type: Number,
      default: 1,
    },
    startedAt: {
      type: Date,
      default: Date.now,
    },
    completedAt: {
      type: Date,
    },
    result: {
      type: Schema.Types.Mixed,
    },
    errorMessage: {
      type: String,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: { expires: 0 }, // MongoDB TTL auto-cleanup
    },
  },
  { timestamps: true }
);

export const JobExecutionLock = mongoose.model<IJobExecutionLock>('JobExecutionLock', JobExecutionLockSchema);
