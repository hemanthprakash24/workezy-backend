import mongoose, { Schema, Document } from 'mongoose';

export type ExtractionJobType = 'resume_extract' | 'jd_extract';
export type ExtractionJobStatus =
  | 'uploaded'
  | 'queued'
  | 'processing'
  | 'waiting_for_ai_capacity'
  | 'verifying'
  | 'correcting'
  | 'ready_for_confirmation'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'superseded';

export interface IExtractionJob extends Document {
  jobId: string;
  ownerId: string;
  tenantScope: string;
  documentId: string;
  documentVersion: number;
  contentHash: string;
  jobType: ExtractionJobType;
  priority: number;
  queueSlot?:number;
  tenantSlot?:string;
  status: ExtractionJobStatus;
  attempts: number;
  maxAttempts: number;
  nextRunAt: Date;
  workerLeaseId?: string;
  leaseExpiresAt?: Date;
  lastHeartbeatAt?: Date;
  fencingToken: number;
  errorCode?: string;
  errorMessage?: string;
  idempotencyKey?: string;
  storagePath?: string;
  originalFileName?: string;
  mimeType?: string;
  payload: Record<string, any>;
  resultSummary?: Record<string, any>;
  createdAt: Date;
  updatedAt: Date;
}

const ExtractionJobSchema = new Schema<IExtractionJob>(
  {
    jobId: { type: String, required: true, unique: true, index: true },
    ownerId: { type: String, required: true, index: true },
    tenantScope: { type: String, required: true, index: true },
    documentId: { type: String, required: true, index: true },
    documentVersion: { type: Number, default: 1 },
    contentHash: { type: String, required: true, index: true },
    jobType: { type: String, enum: ['resume_extract', 'jd_extract'], required: true, index: true },
    priority: { type: Number, default: 2, index: true },
    queueSlot:{type:Number,unique:true,sparse:true},
    tenantSlot:{type:String,unique:true,sparse:true},
    status: {
      type: String,
      enum: [
        'uploaded',
        'queued',
        'processing',
        'waiting_for_ai_capacity',
        'verifying',
        'correcting',
        'ready_for_confirmation',
        'completed',
        'failed',
        'cancelled',
        'superseded',
      ],
      default: 'queued',
      index: true,
    },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 4 },
    nextRunAt: { type: Date, default: () => new Date(), index: true },
    workerLeaseId: { type: String },
    leaseExpiresAt: { type: Date, index: true },
    lastHeartbeatAt: { type: Date },
    fencingToken: { type: Number, default: 0 },
    errorCode: { type: String },
    errorMessage: { type: String },
    idempotencyKey: { type: String, sparse: true, index: true },
    storagePath: { type: String },
    originalFileName: { type: String },
    mimeType: { type: String },
    payload: { type: Schema.Types.Mixed, default: {} },
    resultSummary: { type: Schema.Types.Mixed },
  },
  { timestamps: true }
);

ExtractionJobSchema.index({ status: 1, priority: 1, nextRunAt: 1 });
ExtractionJobSchema.index({ ownerId: 1, jobType: 1, createdAt: -1 });

export const ExtractionJob =
  mongoose.models.ExtractionJob || mongoose.model<IExtractionJob>('ExtractionJob', ExtractionJobSchema);
