import mongoose, { Schema, Document } from 'mongoose';

export interface IAiCeoGoalPlan extends Document {
  agencyId: mongoose.Types.ObjectId;
  annualRevenueTargetRupees: number;
  achievedRevenueRupees: number;
  remainingRevenueRupees: number;
  averageFeePerPlacementRupees: number;
  offerToPlacementRatePercent: number;
  interviewToOfferRatePercent: number;
  requiredPlacements: number;
  requiredOffers: number;
  requiredInterviews: number;
  formulaSummary: string;
  approvedByOwner: boolean;
  approvedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const AiCeoGoalPlanSchema = new Schema<IAiCeoGoalPlan>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, unique: true },
    annualRevenueTargetRupees: { type: Number, required: true, min: 0 },
    achievedRevenueRupees: { type: Number, default: 0, min: 0 },
    remainingRevenueRupees: { type: Number, required: true, min: 0 },
    averageFeePerPlacementRupees: { type: Number, required: true, min: 1 },
    offerToPlacementRatePercent: { type: Number, required: true, min: 1, max: 100 },
    interviewToOfferRatePercent: { type: Number, required: true, min: 1, max: 100 },
    requiredPlacements: { type: Number, required: true },
    requiredOffers: { type: Number, required: true },
    requiredInterviews: { type: Number, required: true },
    formulaSummary: { type: String, required: true },
    approvedByOwner: { type: Boolean, default: false },
    approvedAt: { type: Date },
  },
  { timestamps: true }
);

export const AiCeoGoalPlan =
  (mongoose.models.AiCeoGoalPlan as mongoose.Model<IAiCeoGoalPlan>) ||
  mongoose.model<IAiCeoGoalPlan>('AiCeoGoalPlan', AiCeoGoalPlanSchema);

export interface IAiCeoDailyTask extends Document {
  agencyId: mongoose.Types.ObjectId;
  idempotencyKey: string;
  scheduledForDate: string; // YYYY-MM-DD
  title: string;
  category: 'revenue_rescue' | 'joining_risk' | 'pipeline_checkin' | 'client_outreach';
  priority: 'high' | 'medium' | 'low';
  status: 'pending' | 'completed' | 'skipped';
  outcomeNotes?: string;
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const AiCeoDailyTaskSchema = new Schema<IAiCeoDailyTask>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    idempotencyKey: { type: String, required: true, unique: true },
    scheduledForDate: { type: String, required: true, index: true },
    title: { type: String, required: true },
    category: {
      type: String,
      enum: ['revenue_rescue', 'joining_risk', 'pipeline_checkin', 'client_outreach'],
      required: true,
    },
    priority: { type: String, enum: ['high', 'medium', 'low'], default: 'medium' },
    status: { type: String, enum: ['pending', 'completed', 'skipped'], default: 'pending' },
    outcomeNotes: { type: String },
    completedAt: { type: Date },
  },
  { timestamps: true }
);

export const AiCeoDailyTask =
  (mongoose.models.AiCeoDailyTask as mongoose.Model<IAiCeoDailyTask>) ||
  mongoose.model<IAiCeoDailyTask>('AiCeoDailyTask', AiCeoDailyTaskSchema);

export interface IAiCeoOutreachDraft extends Document {
  agencyId: mongoose.Types.ObjectId;
  prospectCompany: string;
  recipientEmail: string;
  permissionBasis: 'opt_in_lead' | 'existing_client' | 'inbound_inquiry';
  subject: string;
  body: string;
  status: 'draft' | 'approved' | 'sent';
  approvedByUserId?: mongoose.Types.ObjectId;
  approvedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const AiCeoOutreachDraftSchema = new Schema<IAiCeoOutreachDraft>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    prospectCompany: { type: String, required: true },
    recipientEmail: { type: String, required: true },
    permissionBasis: {
      type: String,
      enum: ['opt_in_lead', 'existing_client', 'inbound_inquiry'],
      required: true,
    },
    subject: { type: String, required: true },
    body: { type: String, required: true },
    status: { type: String, enum: ['draft', 'approved', 'sent'], default: 'draft' },
    approvedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
  },
  { timestamps: true }
);

export const AiCeoOutreachDraft =
  (mongoose.models.AiCeoOutreachDraft as mongoose.Model<IAiCeoOutreachDraft>) ||
  mongoose.model<IAiCeoOutreachDraft>('AiCeoOutreachDraft', AiCeoOutreachDraftSchema);
