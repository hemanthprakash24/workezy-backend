import mongoose, { Schema } from 'mongoose';

export type Counters = Record<string, number>;
export interface QualityRow {
  _id: string;
  day: string;
  parser: string;
  audit: string;
  counts: Counters;
}
export interface QualityReceipt extends QualityRow {
  started: Date;
  state: 'pending' | 'ready' | 'rolled';
  expiresAt?: Date;
}

const dimensions = {
  _id: { type: String, required: true },
  day: { type: String, required: true },
  parser: { type: String, required: true },
  audit: { type: String, required: true },
  counts: { type: Schema.Types.Mixed, default: () => ({}) },
};
const options = { versionKey: false, strict: 'throw' } as const;
const receipt = new Schema<QualityReceipt>(
  {
    ...dimensions,
    started: { type: Date, required: true },
    state: { type: String, enum: ['pending', 'ready', 'rolled'], required: true },
    expiresAt: Date,
  },
  options,
);
receipt.index({ state: 1, started: 1 });
receipt.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const ResumeReceipt = mongoose.model<QualityReceipt>('ResumeQualityReceipt', receipt);
export const ResumeDaily = mongoose.model<QualityRow>(
  'ResumeQualityDaily',
  new Schema<QualityRow>(dimensions, options),
);
