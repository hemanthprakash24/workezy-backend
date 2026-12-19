import mongoose, { Schema, Document } from 'mongoose';

export interface IPassportSkillEntry {
  skillName: string;
  normalizedSkillName: string;
  category: 'current_project' | 'previous_project' | 'general';
  evidenceStrength: 'strong' | 'partial' | 'weak';
  provenance: 'extracted' | 'candidate_confirmed' | 'verified';
  isIndependentCertification: false;
  years: number;
  months: number;
  totalMonths: number;
  lastUsedDate?: string;
  supportingResponsibilities: string[];
  confirmedAt?: Date;
}

export interface IPassportVersion extends Document {
  candidateId: mongoose.Types.ObjectId;
  version: number;
  parserVersion: string;
  isProfileConfirmed: boolean;
  confirmedAt?: Date;
  totalExperienceYears: number;
  employmentHistory: Array<{
    companyName?: string;
    role?: string;
    startDate?: string;
    endDate?: string;
    isCurrent?: boolean;
    provenance: 'extracted' | 'candidate_confirmed';
  }>;
  skills: IPassportSkillEntry[];
  education: any[];
  certifications: string[];
  correctionCount: number;
  clarifications: Array<{
    issueCode: string;
    explanation: string;
    submittedAt: Date;
  }>;
  createdAt: Date;
}

const PassportVersionSchema = new Schema<IPassportVersion>(
  {
    candidateId: { type: Schema.Types.ObjectId, ref: 'Candidate', required: true, index: true },
    version: { type: Number, required: true, min: 1 },
    parserVersion: { type: String, default: '2.1.0' },
    isProfileConfirmed: { type: Boolean, default: false },
    confirmedAt: Date,
    totalExperienceYears: { type: Number, default: 0 },
    employmentHistory: { type: [Schema.Types.Mixed] as any, default: [] },
    skills: { type: [Schema.Types.Mixed] as any, default: [] },
    education: { type: [Schema.Types.Mixed] as any, default: [] },
    certifications: { type: [String], default: [] },
    correctionCount: { type: Number, default: 0 },
    clarifications: { type: [Schema.Types.Mixed] as any, default: [] },
  },
  { timestamps: true }
);
PassportVersionSchema.index({ candidateId: 1, version: 1 }, { unique: true });

export const PassportVersion = mongoose.model<IPassportVersion>('PassportVersion', PassportVersionSchema);

export interface IAvailabilityConfirmation extends Document {
  candidateId: mongoose.Types.ObjectId;
  status: 'active_looking' | 'not_looking' | 'pending' | 'unknown';
  confirmedAt?: Date;
  validUntil?: Date;
  lastPromptedAt?: Date;
  lastPromptMessage?: string;
  lastOutboxKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

const AvailabilityConfirmationSchema = new Schema<IAvailabilityConfirmation>(
  {
    candidateId: { type: Schema.Types.ObjectId, ref: 'Candidate', required: true, unique: true },
    status: {
      type: String,
      enum: ['active_looking', 'not_looking', 'pending', 'unknown'],
      default: 'unknown',
    },
    confirmedAt: Date,
    validUntil: Date,
    lastPromptedAt: Date,
    lastPromptMessage: String,
    lastOutboxKey: String,
  },
  { timestamps: true }
);

export const AvailabilityConfirmation = mongoose.model<IAvailabilityConfirmation>(
  'AvailabilityConfirmation',
  AvailabilityConfirmationSchema
);

export interface INotificationOutbox extends Document {
  eventKey: string;
  candidateId: mongoose.Types.ObjectId;
  channel: 'in_app' | 'email';
  message: string;
  status: 'queued' | 'delivered' | 'suppressed';
  createdAt: Date;
}

const NotificationOutboxSchema = new Schema<INotificationOutbox>(
  {
    eventKey: { type: String, required: true, unique: true },
    candidateId: { type: Schema.Types.ObjectId, ref: 'Candidate', required: true, index: true },
    channel: { type: String, enum: ['in_app', 'email'], default: 'in_app' },
    message: { type: String, required: true },
    status: { type: String, enum: ['queued', 'delivered', 'suppressed'], default: 'queued' },
  },
  { timestamps: true }
);

export const NotificationOutbox = mongoose.model<INotificationOutbox>(
  'NotificationOutbox',
  NotificationOutboxSchema
);
