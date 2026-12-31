import mongoose, { Schema, Document } from 'mongoose';

export type IndustryPreset =
  | 'it'
  | 'mill'
  | 'shop'
  | 'construction'
  | 'manufacturing'
  | 'recruiting'
  | 'field_sales'
  | 'tele_sales'
  | 'education'
  | 'general';

export type PortalRole = 'owner' | 'admin' | 'hr' | 'manager' | 'lead' | 'employee';

export interface IKpiMetricDef {
  key: string;
  label: string;
  unit: string;
  defaultDailyTarget: number;
}

export interface ICustomFieldDef {
  key: string;
  label: string;
  type: 'text' | 'number' | 'select' | 'boolean';
  options?: string[];
  required?: boolean;
}

export interface IKpiTemplateDef {
  key: string;
  name: string;
  industryPreset: IndustryPreset;
  isSalesRole: boolean;
  metrics: IKpiMetricDef[];
  customFields: ICustomFieldDef[];
}

export interface IApprovalStepConfig {
  level: 1 | 2 | 3;
  approverRole: 'reporting_lead' | 'manager' | 'hr' | 'owner' | 'specific_user';
  specificUserId?: mongoose.Types.ObjectId;
  delegateUserId?: mongoose.Types.ObjectId;
}

export interface IWorkOrganizationConfig extends Document {
  agencyId: mongoose.Types.ObjectId;
  companyName: string;
  industryPreset: IndustryPreset;
  timezone: string;
  workingDays: number[]; // 0=Sun..6=Sat
  shiftStart: string;
  shiftEnd: string;
  eodReviewTime: string;
  pulseIntervalMinutes?: number;
  holidays: Array<{ date: string; name: string }>;
  departments: Array<{
    id: string;
    name: string;
    code?: string;
    headUserId?: mongoose.Types.ObjectId;
    kpiTemplateKey?: string;
  }>;
  teams: Array<{
    id: string;
    name: string;
    departmentId: string;
    leadUserId?: mongoose.Types.ObjectId;
    managerUserId?: mongoose.Types.ObjectId;
  }>;
  positions: Array<{
    id: string;
    title: string;
    departmentId?: string;
    portalRole: PortalRole;
    kpiTemplateKey?: string;
  }>;
  kpiTemplates: IKpiTemplateDef[];
  leaveTypes: Array<{
    key: string;
    name: string;
    annualQuota: number;
    allowHalfDay: boolean;
    paid: boolean;
  }>;
  defaultLeaveApprovalChain: IApprovalStepConfig[];
  departmentApprovalChains: Array<{
    departmentId: string;
    chain: IApprovalStepConfig[];
  }>;
  createdAt: Date;
  updatedAt: Date;
}

const WorkOrganizationConfigSchema = new Schema<IWorkOrganizationConfig>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, unique: true, index: true },
    companyName: { type: String, required: true, trim: true },
    industryPreset: {
      type: String,
      enum: [
        'it',
        'mill',
        'shop',
        'construction',
        'manufacturing',
        'recruiting',
        'field_sales',
        'tele_sales',
        'education',
        'general',
      ],
      default: 'general',
    },
    timezone: { type: String, default: 'Asia/Kolkata' },
    workingDays: { type: [Number], default: [1, 2, 3, 4, 5, 6] },
    shiftStart: { type: String, default: '09:30' },
    shiftEnd: { type: String, default: '18:30' },
    eodReviewTime: { type: String, default: '18:00' },
    pulseIntervalMinutes: { type: Number, default: 120, min: 15, max: 480 },
    holidays: {
      type: [{ _id: false, date: { type: String, required: true }, name: { type: String, required: true } }],
      default: [],
    },
    departments: {
      type: [
        {
          _id: false,
          id: { type: String, required: true },
          name: { type: String, required: true },
          code: String,
          headUserId: { type: Schema.Types.ObjectId, ref: 'User' },
          kpiTemplateKey: String,
        },
      ],
      default: [],
    },
    teams: {
      type: [
        {
          _id: false,
          id: { type: String, required: true },
          name: { type: String, required: true },
          departmentId: { type: String, required: true },
          leadUserId: { type: Schema.Types.ObjectId, ref: 'User' },
          managerUserId: { type: Schema.Types.ObjectId, ref: 'User' },
        },
      ],
      default: [],
    },
    positions: {
      type: [
        {
          _id: false,
          id: { type: String, required: true },
          title: { type: String, required: true },
          departmentId: String,
          portalRole: {
            type: String,
            enum: ['owner', 'admin', 'hr', 'manager', 'lead', 'employee'],
            default: 'employee',
          },
          kpiTemplateKey: String,
        },
      ],
      default: [],
    },
    kpiTemplates: { type: [Schema.Types.Mixed] as any, default: [] },
    leaveTypes: {
      type: [
        {
          _id: false,
          key: { type: String, required: true },
          name: { type: String, required: true },
          annualQuota: { type: Number, default: 12 },
          allowHalfDay: { type: Boolean, default: true },
          paid: { type: Boolean, default: true },
        },
      ],
      default: [
        { key: 'casual', name: 'Casual Leave', annualQuota: 12, allowHalfDay: true, paid: true },
        { key: 'sick', name: 'Sick Leave', annualQuota: 8, allowHalfDay: true, paid: true },
        { key: 'earned', name: 'Earned Leave', annualQuota: 15, allowHalfDay: false, paid: true },
        { key: 'unpaid', name: 'Unpaid Leave', annualQuota: 30, allowHalfDay: true, paid: false },
      ],
    },
    defaultLeaveApprovalChain: {
      type: [Schema.Types.Mixed] as any,
      default: [{ level: 1, approverRole: 'reporting_lead' }],
    },
    departmentApprovalChains: { type: [Schema.Types.Mixed] as any, default: [] },
  },
  { timestamps: true }
);

export const WorkOrganizationConfig =
  (mongoose.models.WorkOrganizationConfig as mongoose.Model<IWorkOrganizationConfig>) ||
  mongoose.model<IWorkOrganizationConfig>('WorkOrganizationConfig', WorkOrganizationConfigSchema);

export interface IWorkEmployee extends Document {
  agencyId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  email: string;
  fullName: string;
  portalRole: PortalRole;
  departmentId?: string;
  teamId?: string;
  positionId?: string;
  positionTitle: string;
  reportingLeadUserId?: mongoose.Types.ObjectId | null;
  managerUserId?: mongoose.Types.ObjectId | null;
  delegateApproverUserId?: mongoose.Types.ObjectId | null;
  kpiTemplateKey?: string;
  isSalesRole: boolean;
  shiftStart?: string;
  shiftEnd?: string;
  territory?: string;
  monthlyRevenueTargetPaise: number;
  dailyTargets: Record<string, number>;
  leaveBalances: Record<string, number>;
  status: 'active' | 'inactive';
  hiresmartIntegrated: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const WorkEmployeeSchema = new Schema<IWorkEmployee>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    fullName: { type: String, required: true, trim: true },
    portalRole: {
      type: String,
      enum: ['owner', 'admin', 'hr', 'manager', 'lead', 'employee'],
      default: 'employee',
      index: true,
    },
    departmentId: String,
    teamId: String,
    positionId: String,
    positionTitle: { type: String, default: 'Team Member' },
    reportingLeadUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    managerUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    delegateApproverUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    kpiTemplateKey: String,
    isSalesRole: { type: Boolean, default: false },
    shiftStart: String,
    shiftEnd: String,
    territory: String,
    monthlyRevenueTargetPaise: { type: Number, default: 0, min: 0 },
    dailyTargets: { type: Schema.Types.Mixed, default: {} },
    leaveBalances: { type: Schema.Types.Mixed, default: { casual: 12, sick: 8, earned: 15, unpaid: 30 } },
    status: { type: String, enum: ['active', 'inactive'], default: 'active', index: true },
    hiresmartIntegrated: { type: Boolean, default: false },
  },
  { timestamps: true }
);
WorkEmployeeSchema.index({ agencyId: 1, userId: 1 }, { unique: true });
WorkEmployeeSchema.index({ agencyId: 1, email: 1 }, { unique: true });

export const WorkEmployee =
  (mongoose.models.WorkEmployee as mongoose.Model<IWorkEmployee>) ||
  mongoose.model<IWorkEmployee>('WorkEmployee', WorkEmployeeSchema);

export interface IWorkInvitation extends Document {
  agencyId: mongoose.Types.ObjectId;
  email: string;
  fullName: string;
  portalRole: PortalRole;
  departmentId?: string;
  teamId?: string;
  positionId?: string;
  positionTitle: string;
  reportingLeadUserId?: mongoose.Types.ObjectId | null;
  managerUserId?: mongoose.Types.ObjectId | null;
  kpiTemplateKey?: string;
  isSalesRole: boolean;
  monthlyRevenueTargetPaise: number;
  dailyTargets: Record<string, number>;
  tokenDigest: string;
  invitedBy: mongoose.Types.ObjectId;
  used: boolean;
  expiresAt: Date;
}

const WorkInvitationSchema = new Schema<IWorkInvitation>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    fullName: { type: String, required: true, trim: true },
    portalRole: {
      type: String,
      enum: ['owner', 'admin', 'hr', 'manager', 'lead', 'employee'],
      default: 'employee',
    },
    departmentId: String,
    teamId: String,
    positionId: String,
    positionTitle: { type: String, default: 'Team Member' },
    reportingLeadUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    managerUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    kpiTemplateKey: String,
    isSalesRole: { type: Boolean, default: false },
    monthlyRevenueTargetPaise: { type: Number, default: 0 },
    dailyTargets: { type: Schema.Types.Mixed, default: {} },
    tokenDigest: { type: String, required: true, unique: true },
    invitedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    used: { type: Boolean, default: false },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

export const WorkInvitation =
  (mongoose.models.WorkInvitation as mongoose.Model<IWorkInvitation>) ||
  mongoose.model<IWorkInvitation>('WorkInvitation', WorkInvitationSchema);

export interface IWorkAttendance extends Document {
  agencyId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  date: string;
  checkInAt?: Date;
  checkOutAt?: Date;
  workMode: 'office' | 'field' | 'remote' | 'shift';
  status: 'checked_in' | 'checked_out' | 'on_leave' | 'half_day_leave' | 'holiday';
  totalMinutes: number;
  notes?: string;
}

const WorkAttendanceSchema = new Schema<IWorkAttendance>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    date: { type: String, required: true, index: true },
    checkInAt: Date,
    checkOutAt: Date,
    workMode: { type: String, enum: ['office', 'field', 'remote', 'shift'], default: 'office' },
    status: {
      type: String,
      enum: ['checked_in', 'checked_out', 'on_leave', 'half_day_leave', 'holiday'],
      default: 'checked_in',
    },
    totalMinutes: { type: Number, default: 0, min: 0 },
    notes: String,
  },
  { timestamps: true }
);
WorkAttendanceSchema.index({ agencyId: 1, userId: 1, date: 1 }, { unique: true });

export const WorkAttendance =
  (mongoose.models.WorkAttendance as mongoose.Model<IWorkAttendance>) ||
  mongoose.model<IWorkAttendance>('WorkAttendance', WorkAttendanceSchema);

export interface IWorkMorningPlan extends Document {
  agencyId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  date: string;
  plannedTargets: Record<string, number>;
  plannedContacts: Array<{
    leadId?: mongoose.Types.ObjectId;
    customerName: string;
    companyName?: string;
    contactNumber?: string;
    purpose?: string;
  }>;
  plannedAppointments: Array<{ time?: string; title: string; customerName?: string; location?: string }>;
  expectedCollectionsPaise: number;
  plannedFieldVisits: Array<{ customerName: string; address?: string; purpose?: string }>;
  domainTasks: Array<{
    id: string;
    title: string;
    category?: string;
    targetQty?: number;
    unit?: string;
    customFields?: Record<string, any>;
    completed?: boolean;
  }>;
  notes?: string;
  submittedAt: Date;
}

const WorkMorningPlanSchema = new Schema<IWorkMorningPlan>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    date: { type: String, required: true, index: true },
    plannedTargets: { type: Schema.Types.Mixed, default: {} },
    plannedContacts: { type: [Schema.Types.Mixed] as any, default: [] },
    plannedAppointments: { type: [Schema.Types.Mixed] as any, default: [] },
    expectedCollectionsPaise: { type: Number, default: 0, min: 0 },
    plannedFieldVisits: { type: [Schema.Types.Mixed] as any, default: [] },
    domainTasks: { type: [Schema.Types.Mixed] as any, default: [] },
    notes: String,
    submittedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);
WorkMorningPlanSchema.index({ agencyId: 1, userId: 1, date: 1 }, { unique: true });

export const WorkMorningPlan =
  (mongoose.models.WorkMorningPlan as mongoose.Model<IWorkMorningPlan>) ||
  mongoose.model<IWorkMorningPlan>('WorkMorningPlan', WorkMorningPlanSchema);

export interface IWorkActivityEvent extends Document {
  agencyId: mongoose.Types.ObjectId;
  employeeUserId: mongoose.Types.ObjectId;
  date: string;
  idempotencyKey: string;
  eventType: 'sales_call' | 'field_checkin' | 'domain_task' | 'collection_event';
  leadId?: mongoose.Types.ObjectId;
  customerName: string;
  companyName?: string;
  contactNumber?: string;
  occurredAt: Date;
  channel: 'call' | 'whatsapp' | 'email' | 'in_person' | 'field_visit' | 'video' | 'internal';
  response?: string;
  stage: 'new' | 'contacted' | 'qualified' | 'demo_booked' | 'demo_completed' | 'proposal' | 'won' | 'lost' | 'task_done';
  nextAction?: string;
  nextActionDate?: Date;
  objections: string[];
  outcome:
    | 'attempt'
    | 'unique_connect'
    | 'qualified'
    | 'demo_booked'
    | 'demo_completed'
    | 'converted'
    | 'booked'
    | 'enrolled'
    | 'no_answer'
    | 'not_interested'
    | 'follow_up'
    | 'task_completed'
    | 'task_blocked';
  conversionType: 'none' | 'booking' | 'enrollment' | 'order' | 'deal_won';
  collectionStage: 'none' | 'booked' | 'invoiced' | 'payment_verified' | 'refunded';
  valuePaise: number;
  notes?: string;
  customFields?: Record<string, any>;
  fieldEvidence?: {
    consentGiven: boolean;
    consentTimestamp?: Date;
    lat?: number;
    lng?: number;
    accuracyMeters?: number;
    addressLabel?: string;
    photoEvidenceUrl?: string;
    photoMimeType?: string;
    photoSizeBytes?: number;
    retentionExpiresAt?: Date;
  };
  createdAt: Date;
}

const WorkActivityEventSchema = new Schema<IWorkActivityEvent>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    employeeUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    date: { type: String, required: true, index: true },
    idempotencyKey: { type: String, required: true },
    eventType: {
      type: String,
      enum: ['sales_call', 'field_checkin', 'domain_task', 'collection_event'],
      required: true,
    },
    leadId: { type: Schema.Types.ObjectId, ref: 'AiCsoLead', index: true },
    customerName: { type: String, required: true, trim: true },
    companyName: { type: String, default: '', trim: true },
    contactNumber: { type: String, default: '', trim: true },
    occurredAt: { type: Date, default: Date.now, index: true },
    channel: {
      type: String,
      enum: ['call', 'whatsapp', 'email', 'in_person', 'field_visit', 'video', 'internal'],
      default: 'call',
    },
    response: { type: String, default: '' },
    stage: {
      type: String,
      enum: ['new', 'contacted', 'qualified', 'demo_booked', 'demo_completed', 'proposal', 'won', 'lost', 'task_done'],
      default: 'contacted',
    },
    nextAction: String,
    nextActionDate: Date,
    objections: { type: [String], default: [] },
    outcome: {
      type: String,
      enum: [
        'attempt',
        'unique_connect',
        'qualified',
        'demo_booked',
        'demo_completed',
        'converted',
        'booked',
        'enrolled',
        'no_answer',
        'not_interested',
        'follow_up',
        'task_completed',
        'task_blocked',
      ],
      required: true,
    },
    conversionType: {
      type: String,
      enum: ['none', 'booking', 'enrollment', 'order', 'deal_won'],
      default: 'none',
    },
    collectionStage: {
      type: String,
      enum: ['none', 'booked', 'invoiced', 'payment_verified', 'refunded'],
      default: 'none',
    },
    valuePaise: { type: Number, default: 0, min: 0 },
    notes: String,
    customFields: { type: Schema.Types.Mixed, default: {} },
    fieldEvidence: { type: Schema.Types.Mixed },
  },
  { timestamps: true }
);
WorkActivityEventSchema.index({ agencyId: 1, idempotencyKey: 1 }, { unique: true });

export const WorkActivityEvent =
  (mongoose.models.WorkActivityEvent as mongoose.Model<IWorkActivityEvent>) ||
  mongoose.model<IWorkActivityEvent>('WorkActivityEvent', WorkActivityEventSchema);

export interface IWorkEodReport extends Document {
  agencyId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  date: string;
  selfReportedActuals: Record<string, number>;
  verifiedActualsSnapshot: Record<string, number>;
  evidenceDiscrepancyNotes: string[];
  missedCommitments: string[];
  blockerReasons: string[];
  tomorrowPlan: string;
  supportNeeded?: string;
  leadReviewNote?: string;
  reviewedByUserId?: mongoose.Types.ObjectId;
  reviewedAt?: Date;
}

const WorkEodReportSchema = new Schema<IWorkEodReport>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    date: { type: String, required: true, index: true },
    selfReportedActuals: { type: Schema.Types.Mixed, default: {} },
    verifiedActualsSnapshot: { type: Schema.Types.Mixed, default: {} },
    evidenceDiscrepancyNotes: { type: [String], default: [] },
    missedCommitments: { type: [String], default: [] },
    blockerReasons: { type: [String], default: [] },
    tomorrowPlan: { type: String, default: '' },
    supportNeeded: String,
    leadReviewNote: String,
    reviewedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: Date,
  },
  { timestamps: true }
);
WorkEodReportSchema.index({ agencyId: 1, userId: 1, date: 1 }, { unique: true });

export const WorkEodReport =
  (mongoose.models.WorkEodReport as mongoose.Model<IWorkEodReport>) ||
  mongoose.model<IWorkEodReport>('WorkEodReport', WorkEodReportSchema);

export interface IWorkLeaveRequest extends Document {
  agencyId: mongoose.Types.ObjectId;
  employeeUserId: mongoose.Types.ObjectId;
  leaveTypeKey: string;
  startDate: string;
  endDate: string;
  durationType: 'full_day' | 'first_half' | 'second_half';
  daysCount: number;
  reason: string;
  isSensitiveMedical: boolean;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  currentStep: number;
  totalSteps: number;
  approvalChain: Array<{
    level: 1 | 2 | 3;
    assignedApproverUserId: mongoose.Types.ObjectId;
    delegateApproverUserId?: mongoose.Types.ObjectId;
    status: 'pending' | 'approved' | 'rejected' | 'skipped';
    actedByUserId?: mongoose.Types.ObjectId;
    actedAt?: Date;
    comment?: string;
  }>;
  history: Array<{
    action: string;
    actorUserId: mongoose.Types.ObjectId;
    timestamp: Date;
    note?: string;
    level?: number;
  }>;
  cancelledAt?: Date;
  cancelledByUserId?: mongoose.Types.ObjectId;
  isSameDaySudden: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const WorkLeaveRequestSchema = new Schema<IWorkLeaveRequest>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    employeeUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    leaveTypeKey: { type: String, required: true },
    startDate: { type: String, required: true, index: true },
    endDate: { type: String, required: true, index: true },
    durationType: { type: String, enum: ['full_day', 'first_half', 'second_half'], default: 'full_day' },
    daysCount: { type: Number, required: true, min: 0.5 },
    reason: { type: String, default: '' },
    isSensitiveMedical: { type: Boolean, default: false },
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'cancelled'], default: 'pending', index: true },
    currentStep: { type: Number, default: 1 },
    totalSteps: { type: Number, default: 1 },
    approvalChain: { type: [Schema.Types.Mixed] as any, default: [] },
    history: { type: [Schema.Types.Mixed] as any, default: [] },
    cancelledAt: Date,
    cancelledByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    isSameDaySudden: { type: Boolean, default: false },
    version: { type: Number, default: 0 },
  },
  { timestamps: true }
);

export const WorkLeaveRequest =
  (mongoose.models.WorkLeaveRequest as mongoose.Model<IWorkLeaveRequest>) ||
  mongoose.model<IWorkLeaveRequest>('WorkLeaveRequest', WorkLeaveRequestSchema);

export interface IWorkLeadershipThread extends Document {
  agencyId: mongoose.Types.ObjectId;
  employeeUserId: mongoose.Types.ObjectId;
  date: string;
  topic:
    | 'morning_plan'
    | 'missed_milestone'
    | 'overdue_followup'
    | 'pricing_objection'
    | 'target_gap'
    | 'evidence_mismatch'
    | 'coaching'
    | 'appreciation'
    | 'leave_handover'
    | 'general';
  sourceChef: 'ai_cso' | 'ai_ceo' | 'human_lead';
  dedupKey: string;
  status: 'open' | 'awaiting_employee' | 'awaiting_lead' | 'resolved' | 'escalated';
  escalatedTo: Array<'lead' | 'manager' | 'ai_ceo' | 'owner'>;
  recommendation?: {
    type: 'coaching' | 'resource_redistribution' | 'hiring_suggestion' | 'handover' | 'target_revision' | 'none';
    summary?: string;
    suggestedHeadcount?: number;
    suggestedRole?: string;
    suggestedBudgetRangePaise?: { min: number; max: number };
  };
  commitments: Array<{
    id: string;
    text: string;
    dueAt?: Date;
    status: 'open' | 'kept' | 'missed';
    verifiedByEventId?: mongoose.Types.ObjectId;
  }>;
  messages: Array<{
    id: string;
    senderType: 'ai_cso' | 'ai_ceo' | 'employee' | 'human_lead' | 'owner';
    senderUserId?: mongoose.Types.ObjectId;
    content: string;
    isOverride?: boolean;
    createdAt: Date;
  }>;
  createdAt: Date;
  updatedAt: Date;
}

const WorkLeadershipThreadSchema = new Schema<IWorkLeadershipThread>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    employeeUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    date: { type: String, required: true, index: true },
    topic: {
      type: String,
      enum: [
        'morning_plan',
        'missed_milestone',
        'overdue_followup',
        'pricing_objection',
        'target_gap',
        'evidence_mismatch',
        'coaching',
        'appreciation',
        'leave_handover',
        'general',
      ],
      default: 'general',
    },
    sourceChef: { type: String, enum: ['ai_cso', 'ai_ceo', 'human_lead'], default: 'ai_cso' },
    dedupKey: { type: String, required: true },
    status: {
      type: String,
      enum: ['open', 'awaiting_employee', 'awaiting_lead', 'resolved', 'escalated'],
      default: 'awaiting_employee',
    },
    escalatedTo: { type: [String], default: [] },
    recommendation: { type: Schema.Types.Mixed },
    commitments: { type: [Schema.Types.Mixed] as any, default: [] },
    messages: { type: [Schema.Types.Mixed] as any, default: [] },
  },
  { timestamps: true }
);
WorkLeadershipThreadSchema.index({ agencyId: 1, dedupKey: 1 }, { unique: true });

export const WorkLeadershipThread =
  (mongoose.models.WorkLeadershipThread as mongoose.Model<IWorkLeadershipThread>) ||
  mongoose.model<IWorkLeadershipThread>('WorkLeadershipThread', WorkLeadershipThreadSchema);

export interface IWorkCoveragePlan extends Document {
  agencyId: mongoose.Types.ObjectId;
  planType: 'evening_preview' | 'morning_brief' | 'sudden_leave_replan';
  targetDate: string;
  confirmedLeaves: Array<{
    employeeUserId: mongoose.Types.ObjectId;
    employeeName: string;
    departmentId?: string;
    durationType: string;
    isSensitiveMedical: boolean;
  }>;
  pendingRiskLeaves: Array<{
    employeeUserId: mongoose.Types.ObjectId;
    employeeName: string;
    leaveRequestId: mongoose.Types.ObjectId;
    currentStep: number;
  }>;
  availableStaffCount: number;
  totalStaffCount: number;
  coverageRatioPct: number;
  affectedLeads: Array<{
    leadId: mongoose.Types.ObjectId;
    customerName: string;
    company: string;
    fromUserId: mongoose.Types.ObjectId;
    suggestedToUserId?: mongoose.Types.ObjectId;
    reassignedToUserId?: mongoose.Types.ObjectId;
    status: 'suggested' | 'confirmed' | 'edited';
  }>;
  affectedTasks: Array<{
    title: string;
    fromUserId: mongoose.Types.ObjectId;
    suggestedToUserId?: mongoose.Types.ObjectId;
    reassignedToUserId?: mongoose.Types.ObjectId;
    status: 'suggested' | 'confirmed' | 'edited';
  }>;
  revisedTargetNote: string;
  leadConfirmed: boolean;
  confirmedByUserId?: mongoose.Types.ObjectId;
  confirmedAt?: Date;
}

const WorkCoveragePlanSchema = new Schema<IWorkCoveragePlan>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    planType: { type: String, enum: ['evening_preview', 'morning_brief', 'sudden_leave_replan'], required: true },
    targetDate: { type: String, required: true, index: true },
    confirmedLeaves: { type: [Schema.Types.Mixed] as any, default: [] },
    pendingRiskLeaves: { type: [Schema.Types.Mixed] as any, default: [] },
    availableStaffCount: { type: Number, default: 0 },
    totalStaffCount: { type: Number, default: 0 },
    coverageRatioPct: { type: Number, default: 100 },
    affectedLeads: { type: [Schema.Types.Mixed] as any, default: [] },
    affectedTasks: { type: [Schema.Types.Mixed] as any, default: [] },
    revisedTargetNote: { type: String, default: '' },
    leadConfirmed: { type: Boolean, default: false },
    confirmedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    confirmedAt: Date,
  },
  { timestamps: true }
);
WorkCoveragePlanSchema.index({ agencyId: 1, targetDate: 1, planType: 1 }, { unique: true });

export const WorkCoveragePlan =
  (mongoose.models.WorkCoveragePlan as mongoose.Model<IWorkCoveragePlan>) ||
  mongoose.model<IWorkCoveragePlan>('WorkCoveragePlan', WorkCoveragePlanSchema);

export interface IWorkDailyLeadershipReport extends Document {
  agencyId: mongoose.Types.ObjectId;
  date: string;
  reportType: 'ai_cso_eod' | 'ai_ceo_synthesis';
  summary: Record<string, any>;
  generatedAt: Date;
}

const WorkDailyLeadershipReportSchema = new Schema<IWorkDailyLeadershipReport>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    date: { type: String, required: true, index: true },
    reportType: { type: String, enum: ['ai_cso_eod', 'ai_ceo_synthesis'], required: true },
    summary: { type: Schema.Types.Mixed, default: {} },
    generatedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);
WorkDailyLeadershipReportSchema.index({ agencyId: 1, date: 1, reportType: 1 }, { unique: true });

export const WorkDailyLeadershipReport =
  (mongoose.models.WorkDailyLeadershipReport as mongoose.Model<IWorkDailyLeadershipReport>) ||
  mongoose.model<IWorkDailyLeadershipReport>('WorkDailyLeadershipReport', WorkDailyLeadershipReportSchema);

export interface IWorkSchedulerState extends Document {
  key: string;
  agencyId?: mongoose.Types.ObjectId;
  jobType: string;
  targetDate: string;
  cursorId?: string | null;
  status: 'completed' | 'failed';
  runsCount: number;
  lastRunAt: Date;
  recoveredAfterRestartCount: number;
}

const WorkSchedulerStateSchema = new Schema<IWorkSchedulerState>(
  {
    key: { type: String, required: true, unique: true },
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', index: true },
    jobType: { type: String, required: true },
    targetDate: { type: String, required: true },
    cursorId: { type: String, default: null },
    status: { type: String, enum: ['completed', 'failed'], default: 'completed' },
    runsCount: { type: Number, default: 1 },
    lastRunAt: { type: Date, default: Date.now },
    recoveredAfterRestartCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

export const WorkSchedulerState =
  (mongoose.models.WorkSchedulerState as mongoose.Model<IWorkSchedulerState>) ||
  mongoose.model<IWorkSchedulerState>('WorkSchedulerState', WorkSchedulerStateSchema);
