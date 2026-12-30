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
  pastPlans?:any[];
  endMonth?:string;
  workdays:number;
  team:Array<{id:string;role:string;contacts:number}>;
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
    pastPlans:[Schema.Types.Mixed],
    endMonth:String,
    workdays:{type:Number,default:250},
    team:[{_id:false,id:{type:String,required:true},role:{type:String,required:true},contacts:{type:Number,default:0}}],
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

export type AiCeoDepartment =
  | 'recruitment'
  | 'bd_sales'
  | 'marketing'
  | 'finance_cfo'
  | 'tech_cto'
  | 'leadership'
  | 'operations';

export interface IAiCeoEmployeeProfile extends Document {
  agencyId: mongoose.Types.ObjectId;
  userId?: mongoose.Types.ObjectId;
  fullName: string;
  email: string;
  department: AiCeoDepartment;
  roleTitle: string;
  responsibilities: string;
  managerId?: mongoose.Types.ObjectId | null;
  reportingManagerName: string;
  contributorType: 'ic' | 'team_lead';
  isTeamHandling: boolean;
  clientsHandled: string[];
  monthlySalaryRupees: number;
  dailyTargetMetric: string;
  dailyTargetCount: number;
  teamDailyTargetCount?: number;
  yearlyPositionsTarget?: number;
  quarterlyPositionsTarget?: number;
  monthlyPositionsTarget?: number;
  positionsClosedCount?: number;
  yearlyBillingTargetRupees?: number;
  quarterlyBillingTargetRupees?: number;
  monthlyBillingTargetRupees?: number;
  billingAchievedRupees?: number;
  incentivesEarnedRupees?: number;
  currentLevel?: string;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const AiCeoEmployeeProfileSchema = new Schema<IAiCeoEmployeeProfile>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User' },
    fullName: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true },
    department: {
      type: String,
      enum: ['recruitment', 'bd_sales', 'marketing', 'finance_cfo', 'tech_cto', 'leadership', 'operations'],
      required: true,
    },
    roleTitle: { type: String, required: true, trim: true },
    responsibilities: { type: String, default: '' },
    managerId:{type:Schema.Types.ObjectId,ref:'AiCeoEmployeeProfile',default:null},
    reportingManagerName: { type: String, default: 'Founder / CEO' },
    contributorType: { type: String, enum: ['ic', 'team_lead'], default: 'ic' },
    isTeamHandling: { type: Boolean, default: false },
    clientsHandled: { type: [String], default: [] },
    monthlySalaryRupees: { type: Number, default: 0, min: 0 },
    dailyTargetMetric: { type: String, default: 'CVs Submitted' },
    dailyTargetCount: { type: Number, default: 1, min: 0 },
    teamDailyTargetCount: { type: Number, default: 0, min: 0 },
    yearlyPositionsTarget: { type: Number, default: 12, min: 0 },
    quarterlyPositionsTarget: { type: Number, default: 3, min: 0 },
    monthlyPositionsTarget: { type: Number, default: 1, min: 0 },
    positionsClosedCount: { type: Number, default: 0, min: 0 },
    yearlyBillingTargetRupees: { type: Number, default: 1200000, min: 0 },
    quarterlyBillingTargetRupees: { type: Number, default: 300000, min: 0 },
    monthlyBillingTargetRupees: { type: Number, default: 100000, min: 0 },
    billingAchievedRupees: { type: Number, default: 0, min: 0 },
    incentivesEarnedRupees: { type: Number, default: 0, min: 0 },
    currentLevel: { type: String, default: 'Level 1' },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

AiCeoEmployeeProfileSchema.index({ agencyId: 1, email: 1 }, { unique: true });

export const AiCeoEmployeeProfile =
  (mongoose.models.AiCeoEmployeeProfile as mongoose.Model<IAiCeoEmployeeProfile>) ||
  mongoose.model<IAiCeoEmployeeProfile>('AiCeoEmployeeProfile', AiCeoEmployeeProfileSchema);

export interface IAiCeoManagerAssignment extends Document {
  agencyId: mongoose.Types.ObjectId;
  assignedDate: string; // YYYY-MM-DD
  managerName: string;
  assigneeEmployeeId: mongoose.Types.ObjectId;
  assigneeName: string;
  taggedEmployeeIds: mongoose.Types.ObjectId[];
  taggedEmployeeNames: string[];
  taggedTeamLeadIds: mongoose.Types.ObjectId[];
  taggedTeamLeadNames: string[];
  requirementId?: mongoose.Types.ObjectId;
  requirementTitle?: string;
  requirementDescription?: string;
  requirementSkills?: string[];
  assignmentTitle: string;
  targetCount: number;
  teamTargetCount?: number;
  status: 'assigned' | 'in_progress' | 'completed' | 'missed';
  createdAt: Date;
  updatedAt: Date;
}

const AiCeoManagerAssignmentSchema = new Schema<IAiCeoManagerAssignment>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    assignedDate: { type: String, required: true, index: true },
    managerName: { type: String, required: true, trim: true },
    assigneeEmployeeId: { type: Schema.Types.ObjectId, ref: 'AiCeoEmployeeProfile', required: true },
    assigneeName: { type: String, required: true },
    taggedEmployeeIds: { type: [Schema.Types.ObjectId], ref: 'AiCeoEmployeeProfile', default: [] },
    taggedEmployeeNames: { type: [String], default: [] },
    taggedTeamLeadIds: { type: [Schema.Types.ObjectId], ref: 'AiCeoEmployeeProfile', default: [] },
    taggedTeamLeadNames: { type: [String], default: [] },
    requirementId: { type: Schema.Types.ObjectId, ref: 'JobRequirement' },
    requirementTitle: { type: String },
    requirementDescription: { type: String },
    requirementSkills: { type: [String], default: [] },
    assignmentTitle: { type: String, required: true, trim: true },
    targetCount: { type: Number, default: 1, min: 0 },
    teamTargetCount: { type: Number, default: 0, min: 0 },
    status: { type: String, enum: ['assigned', 'in_progress', 'completed', 'missed'], default: 'assigned' },
  },
  { timestamps: true }
);

export const AiCeoManagerAssignment =
  (mongoose.models.AiCeoManagerAssignment as mongoose.Model<IAiCeoManagerAssignment>) ||
  mongoose.model<IAiCeoManagerAssignment>('AiCeoManagerAssignment', AiCeoManagerAssignmentSchema);

export interface IAiCeoDailyStandup extends Document {
  agencyId: mongoose.Types.ObjectId;
  standupDate: string; // YYYY-MM-DD
  employeeId: mongoose.Types.ObjectId;
  employeeName: string;
  department: AiCeoDepartment;
  completedSummary: string;
  achievedCount: number;
  leadsBroughtCount: number;
  submissionsCount: number;
  atsVerifiedSubmissionsCount: number;
  atsDiscrepancyCount: number;
  atsDiscrepancyReason?: string;
  reportingManagerName?: string;
  visibleToSuperior: boolean;
  blockers?: string;
  ceoEvaluation: 'exceeded' | 'met' | 'missed' | 'review';
  ceoFeedbackType: 'appreciation' | 'question' | 'on_track';
  evidence?:string;
  tip?:string;
  ceoMessage: string;
  closedAt?: Date;
  employeeReply?: string;
  leadershipReply?: string;
  leadershipReplyBy?: mongoose.Types.ObjectId;
  leadershipReplyAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const AiCeoDailyStandupSchema = new Schema<IAiCeoDailyStandup>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    standupDate: { type: String, required: true, index: true },
    employeeId: { type: Schema.Types.ObjectId, ref: 'AiCeoEmployeeProfile', required: true },
    employeeName: { type: String, required: true },
    department: {
      type: String,
      enum: ['recruitment', 'bd_sales', 'marketing', 'finance_cfo', 'tech_cto', 'leadership', 'operations'],
      required: true,
    },
    completedSummary: { type: String, required: true },
    achievedCount: { type: Number, default: 0, min: 0 },
    leadsBroughtCount: { type: Number, default: 0, min: 0 },
    submissionsCount: { type: Number, default: 0, min: 0 },
    atsVerifiedSubmissionsCount: { type: Number, default: 0, min: 0 },
    atsDiscrepancyCount: { type: Number, default: 0 },
    atsDiscrepancyReason: { type: String },
    reportingManagerName: { type: String },
    visibleToSuperior: { type: Boolean, default: false },
    blockers: { type: String },
    ceoEvaluation: { type: String, enum: ['exceeded', 'met', 'missed','review'], required: true },
    ceoFeedbackType: { type: String, enum: ['appreciation', 'question', 'on_track'], required: true },
    evidence:String,tip:String,
    ceoMessage: { type: String, required: true },
    closedAt:Date,
          employeeReply: { type: String },
      leadershipReply: {type:String},
      leadershipReplyBy: {type:Schema.Types.ObjectId,ref:'User'},
      leadershipReplyAt: {type:Date},
  },
  { timestamps: true }
);

AiCeoDailyStandupSchema.index({ agencyId: 1, standupDate: 1, employeeId: 1 }, { unique: true });

export const AiCeoDailyStandup =
  (mongoose.models.AiCeoDailyStandup as mongoose.Model<IAiCeoDailyStandup>) ||
  mongoose.model<IAiCeoDailyStandup>('AiCeoDailyStandup', AiCeoDailyStandupSchema);

export interface IAiCeoPromotionRule extends Document {
  agencyId: mongoose.Types.ObjectId;
  fromRole: string;
  nextLevelTitle: string;
  minPositionsClosed: number;
  minBillingRupees: number;
  criteriaSummary: string;
  createdByName: string;
  createdAt: Date;
  updatedAt: Date;
}

const AiCeoPromotionRuleSchema = new Schema<IAiCeoPromotionRule>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    fromRole: { type: String, required: true, trim: true },
    nextLevelTitle: { type: String, required: true, trim: true },
    minPositionsClosed: { type: Number, default: 5, min: 0 },
    minBillingRupees: { type: Number, default: 500000, min: 0 },
    criteriaSummary: { type: String, required: true },
    createdByName: { type: String, default: 'Company Head' },
  },
  { timestamps: true }
);

export const AiCeoPromotionRule =
  (mongoose.models.AiCeoPromotionRule as mongoose.Model<IAiCeoPromotionRule>) ||
  mongoose.model<IAiCeoPromotionRule>('AiCeoPromotionRule', AiCeoPromotionRuleSchema);

export interface IAiCeoAnnouncement extends Document {
  agencyId: mongoose.Types.ObjectId;
  authorName: string;
  authorRole: string;
  targetScope: 'all' | 'team_lead' | 'department';
  targetDepartment?: string;
  targetTeamLeadId?: mongoose.Types.ObjectId;
  title: string;
  message: string;
  createdAt: Date;
  updatedAt: Date;
}

const AiCeoAnnouncementSchema = new Schema<IAiCeoAnnouncement>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    authorName: { type: String, required: true, trim: true },
    authorRole: { type: String, default: 'Leadership' },
    targetScope: { type: String, enum: ['all', 'team_lead', 'department'], default: 'all' },
    targetDepartment: { type: String },
    targetTeamLeadId: { type: Schema.Types.ObjectId, ref: 'AiCeoEmployeeProfile' },
    title: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true },
  },
  { timestamps: true }
);

export const AiCeoAnnouncement =
  (mongoose.models.AiCeoAnnouncement as mongoose.Model<IAiCeoAnnouncement>) ||
  mongoose.model<IAiCeoAnnouncement>('AiCeoAnnouncement', AiCeoAnnouncementSchema);
