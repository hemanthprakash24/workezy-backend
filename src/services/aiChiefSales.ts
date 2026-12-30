import mongoose, { Schema, Document } from 'mongoose';
import { AiCeoDailyStandup, AiCeoEmployeeProfile, AiCeoGoalPlan } from '../models/AiCeo.js';
import { todayIST } from './teamGoals.js';

export class AiCsoError extends Error {
  statusCode: number;
  code: string;
  constructor(message: string, statusCode = 400, code = 'AI_CSO_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export type ApprovalActionType = 'termination' | 'discount_above_15pct' | 'contract_change';
export const DEFAULT_HUMAN_APPROVAL_ACTIONS: ApprovalActionType[] = [
  'termination',
  'discount_above_15pct',
  'contract_change',
];

export interface IAiCsoWorkspace extends Document {
  agencyId: mongoose.Types.ObjectId;
  companyName: string;
  industry: string;
  annualRevenueTargetPaise: number;
  salesStrategy: string;
  active: boolean;
  humanApprovalRequiredFor: ApprovalActionType[];
  subscriptionStatus: 'inactive' | 'active';
  pricePaise: number;
  subscriptionExpiresAt?: Date | null;
  subscriptionOrderIds?: string[];
  subscriptionLatestOrderId?: string | null;
  subscriptionPaidTerms?: { orderId: string; startsAt: Date; expiresAt: Date; refundedAt?: Date | null }[];
  createdAt: Date;
  updatedAt: Date;
}

const AiCsoWorkspaceSchema = new Schema<IAiCsoWorkspace>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, unique: true, index: true },
    companyName: { type: String, required: true, trim: true },
    industry: { type: String, default: 'General', trim: true },
    annualRevenueTargetPaise: { type: Number, required: true, min: 0 },
    salesStrategy: { type: String, default: '' },
    active: { type: Boolean, default: true },
    humanApprovalRequiredFor: {
      type: [String],
      default: () => [...DEFAULT_HUMAN_APPROVAL_ACTIONS],
    },
    subscriptionStatus: { type: String, enum: ['inactive', 'active'], default: 'inactive' },
    pricePaise: { type: Number, default: 399900, min: 0 },
    subscriptionExpiresAt: { type: Date, default: null },
    subscriptionOrderIds: { type: [String], default: [], select: false },
    subscriptionLatestOrderId: { type: String, default: null, select: false },
    subscriptionPaidTerms: { type: [{
      orderId: { type: String, required: true },
      startsAt: { type: Date, required: true },
      expiresAt: { type: Date, required: true },
      refundedAt: { type: Date, default: null },
      _id: false,
    }], default: [], select: false },
  },
  { timestamps: true }
);

export const AiCsoWorkspace =
  (mongoose.models.AiCsoWorkspace as mongoose.Model<IAiCsoWorkspace>) ||
  mongoose.model<IAiCsoWorkspace>('AiCsoWorkspace', AiCsoWorkspaceSchema);

export interface IAiCsoEmployeeTarget extends Document {
  agencyId: mongoose.Types.ObjectId;
  employeeUserId: mongoose.Types.ObjectId;
  managerUserId?: mongoose.Types.ObjectId;
  name: string;
  role: 'rep' | 'manager' | 'partner_mgr';
  monthlyTargetPaise: number;
  dailyCallTarget: number;
  dailyMeetingTarget: number;
  achievedRevenuePaise: number;
  callsToday: number;
  meetingsToday: number;
  status: 'active' | 'paused' | 'warning';
  createdAt: Date;
  updatedAt: Date;
}

const AiCsoEmployeeTargetSchema = new Schema<IAiCsoEmployeeTarget>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    employeeUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    managerUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    name: { type: String, required: true, trim: true },
    role: { type: String, enum: ['rep', 'manager', 'partner_mgr'], default: 'rep' },
    monthlyTargetPaise: { type: Number, required: true, min: 0 },
    dailyCallTarget: { type: Number, default: 15, min: 0 },
    dailyMeetingTarget: { type: Number, default: 3, min: 0 },
    achievedRevenuePaise: { type: Number, default: 0, min: 0 },
    callsToday: { type: Number, default: 0, min: 0 },
    meetingsToday: { type: Number, default: 0, min: 0 },
    status: { type: String, enum: ['active', 'paused', 'warning'], default: 'active' },
  },
  { timestamps: true }
);
AiCsoEmployeeTargetSchema.index({ agencyId: 1, employeeUserId: 1 }, { unique: true });

export const AiCsoEmployeeTarget =
  (mongoose.models.AiCsoEmployeeTarget as mongoose.Model<IAiCsoEmployeeTarget>) ||
  mongoose.model<IAiCsoEmployeeTarget>('AiCsoEmployeeTarget', AiCsoEmployeeTargetSchema);

export type LeadStage = 'new' | 'contacted' | 'qualified' | 'proposal' | 'won' | 'lost';

export interface IAiCsoLead extends Document {
  agencyId: mongoose.Types.ObjectId;
  assignedToUserId: mongoose.Types.ObjectId;
  customerName: string;
  company: string;
  phone: string;
  stage: LeadStage;
  valuePaise: number;
  nextFollowUpAt?: Date;
  lastFollowUpAt?: Date;
  missedFollowUpCount: number;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const AiCsoLeadSchema = new Schema<IAiCsoLead>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    assignedToUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    customerName: { type: String, required: true, trim: true },
    company: { type: String, required: true, trim: true },
    phone: { type: String, default: '', trim: true },
    stage: {
      type: String,
      enum: ['new', 'contacted', 'qualified', 'proposal', 'won', 'lost'],
      default: 'new',
    },
    valuePaise: { type: Number, default: 0, min: 0 },
    nextFollowUpAt: { type: Date, index: true },
    lastFollowUpAt: { type: Date },
    missedFollowUpCount: { type: Number, default: 0, min: 0 },
    notes: { type: String, default: '' },
  },
  { timestamps: true }
);

export const AiCsoLead =
  (mongoose.models.AiCsoLead as mongoose.Model<IAiCsoLead>) ||
  mongoose.model<IAiCsoLead>('AiCsoLead', AiCsoLeadSchema);

export interface IAiCsoPulseQuestion extends Document {
  agencyId: mongoose.Types.ObjectId;
  employeeUserId: mongoose.Types.ObjectId;
  leadId?: mongoose.Types.ObjectId;
  question: string;
  triggerReason: 'missed_followup' | 'target_gap' | 'daily_pulse';
  employeeResponse?: string;
  correctiveAction?: string;
  commitmentDueAt?: Date;
  commitmentStatus: 'open' | 'kept' | 'missed';
  escalatedToManager: boolean;
  deduplicatedWithAiCeo: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const AiCsoPulseQuestionSchema = new Schema<IAiCsoPulseQuestion>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    employeeUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    leadId: { type: Schema.Types.ObjectId, ref: 'AiCsoLead' },
    question: { type: String, required: true },
    triggerReason: {
      type: String,
      enum: ['missed_followup', 'target_gap', 'daily_pulse'],
      required: true,
    },
    employeeResponse: { type: String },
    correctiveAction: { type: String },
    commitmentDueAt: { type: Date },
    commitmentStatus: { type: String, enum: ['open', 'kept', 'missed'], default: 'open' },
    escalatedToManager: { type: Boolean, default: false },
    deduplicatedWithAiCeo: { type: Boolean, default: false },
  },
  { timestamps: true }
);

export const AiCsoPulseQuestion =
  (mongoose.models.AiCsoPulseQuestion as mongoose.Model<IAiCsoPulseQuestion>) ||
  mongoose.model<IAiCsoPulseQuestion>('AiCsoPulseQuestion', AiCsoPulseQuestionSchema);

export interface IAiCsoSchedulerState extends Document {
  key: string;
  lastRunAt?: Date;
  nextRunAt?: Date;
  totalRuns: number;
  recoveredAfterRestartCount: number;
  createdAt: Date;
  updatedAt: Date;
}

const AiCsoSchedulerStateSchema = new Schema<IAiCsoSchedulerState>(
  {
    key: { type: String, required: true, unique: true },
    lastRunAt: { type: Date },
    nextRunAt: { type: Date },
    totalRuns: { type: Number, default: 0 },
    recoveredAfterRestartCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

export const AiCsoSchedulerState =
  (mongoose.models.AiCsoSchedulerState as mongoose.Model<IAiCsoSchedulerState>) ||
  mongoose.model<IAiCsoSchedulerState>('AiCsoSchedulerState', AiCsoSchedulerStateSchema);

export interface IAiCsoApprovalRequest extends Document {
  agencyId: mongoose.Types.ObjectId;
  requestedByUserId: mongoose.Types.ObjectId;
  targetEmployeeUserId?: mongoose.Types.ObjectId;
  leadId?: mongoose.Types.ObjectId;
  actionType: ApprovalActionType;
  summary: string;
  details?: Record<string, any>;
  status: 'pending' | 'approved' | 'rejected';
  decidedByUserId?: mongoose.Types.ObjectId;
  decidedAt?: Date;
  decisionNote?: string;
  createdAt: Date;
  updatedAt: Date;
}

const AiCsoApprovalRequestSchema = new Schema<IAiCsoApprovalRequest>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    requestedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    targetEmployeeUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    leadId: { type: Schema.Types.ObjectId, ref: 'AiCsoLead' },
    actionType: {
      type: String,
      enum: ['termination', 'discount_above_15pct', 'contract_change'],
      required: true,
    },
    summary: { type: String, required: true },
    details: { type: Schema.Types.Mixed },
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
    decidedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    decidedAt: { type: Date },
    decisionNote: { type: String },
  },
  { timestamps: true }
);

export const AiCsoApprovalRequest =
  (mongoose.models.AiCsoApprovalRequest as mongoose.Model<IAiCsoApprovalRequest>) ||
  mongoose.model<IAiCsoApprovalRequest>('AiCsoApprovalRequest', AiCsoApprovalRequestSchema);

export interface IAiCsoPartner extends Document {
  agencyId: mongoose.Types.ObjectId;
  partnerName: string;
  channelType: 'reseller' | 'referral' | 'oem' | 'consultant';
  contactEmail: string;
  commissionPct: number;
  dealsReferredCount: number;
  revenueGeneratedPaise: number;
  status: 'active' | 'paused';
  createdAt: Date;
  updatedAt: Date;
}

const AiCsoPartnerSchema = new Schema<IAiCsoPartner>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    partnerName: { type: String, required: true, trim: true },
    channelType: { type: String, enum: ['reseller', 'referral', 'oem', 'consultant'], default: 'referral' },
    contactEmail: { type: String, required: true, trim: true, lowercase: true },
    commissionPct: { type: Number, default: 10, min: 0, max: 50 },
    dealsReferredCount: { type: Number, default: 0, min: 0 },
    revenueGeneratedPaise: { type: Number, default: 0, min: 0 },
    status: { type: String, enum: ['active', 'paused'], default: 'active' },
  },
  { timestamps: true }
);

export const AiCsoPartner =
  (mongoose.models.AiCsoPartner as mongoose.Model<IAiCsoPartner>) ||
  mongoose.model<IAiCsoPartner>('AiCsoPartner', AiCsoPartnerSchema);

export interface IAiCsoPricingConfig extends Document {
  key: string;
  monthlyPricePaise: number;
  annualPricePaise: number;
  updatedByUserId?: mongoose.Types.ObjectId;
  updatedAt: Date;
}

const AiCsoPricingConfigSchema = new Schema<IAiCsoPricingConfig>(
  {
    key: { type: String, required: true, unique: true, default: 'default' },
    monthlyPricePaise: { type: Number, default: 399900, min: 0 },
    annualPricePaise: { type: Number, default: 3839000, min: 0 },
    updatedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

export const AiCsoPricingConfig =
  (mongoose.models.AiCsoPricingConfig as mongoose.Model<IAiCsoPricingConfig>) ||
  mongoose.model<IAiCsoPricingConfig>('AiCsoPricingConfig', AiCsoPricingConfigSchema);

const STAGE_WEIGHTS: Record<LeadStage, number> = {
  new: 0.1,
  contacted: 0.25,
  qualified: 0.5,
  proposal: 0.75,
  won: 1.0,
  lost: 0,
};

export async function getPricingConfig() {
  const existing = await AiCsoPricingConfig.findOne({ key: 'default' }).lean();
  if (existing) return existing;
  return AiCsoPricingConfig.create({
    key: 'default',
    monthlyPricePaise: 399900,
    annualPricePaise: 3839000,
  });
}

export async function assertAiCsoEntitled(agencyId: string) {
  const workspace = await AiCsoWorkspace.findOne({ agencyId }).lean();
  if (!workspace) {
    throw new AiCsoError('AI Chief Sales Officer workspace not onboarded for this agency.', 404, 'AI_CSO_NOT_ONBOARDED');
  }
  if (!workspace.active || workspace.subscriptionStatus !== 'active' ||
      (workspace.subscriptionExpiresAt != null && workspace.subscriptionExpiresAt.getTime() <= Date.now())) {
    throw new AiCsoError(
      'Active paid AI Chief Sales Officer subscription required.',
      403,
      'AI_CSO_SUBSCRIPTION_REQUIRED'
    );
  }
  return workspace;
}

export async function isAiCeoActiveForAgency(agencyId: mongoose.Types.ObjectId | string): Promise<boolean> {
  const oid = typeof agencyId === 'string' ? new mongoose.Types.ObjectId(agencyId) : agencyId;
  const [hasGoalPlan, hasStandup, hasProfile] = await Promise.all([
    AiCeoGoalPlan.exists({ agencyId: oid }),
    AiCeoDailyStandup.exists({ agencyId: oid, standupDate: todayIST() }),
    AiCeoEmployeeProfile.exists({ agencyId: oid, active: true }),
  ]);
  return Boolean(hasGoalPlan || hasStandup || hasProfile);
}

export interface SalesPulseRunOptions {
  now?: Date;
  isRestartRecovery?: boolean;
  intervalMs?: number;
}

/**
 * Persistent sales pulse: scans overdue leads & target gaps even when owner is offline,
 * generates automatic employee questions, escalates missed commitments to management,
 * deduplicates against AI CEO notifications when both AI CEO & AI CSO are active,
 * and persists AiCsoSchedulerState so it recovers cleanly after service restart.
 */
export async function runPersistentSalesPulse(agencyId?: string, opts: SalesPulseRunOptions = {}) {
  const now = opts.now ?? new Date();
  const intervalMs = opts.intervalMs ?? 15 * 60 * 1000;
  const stateKey = agencyId ? `agency:${agencyId}` : 'global_sales_pulse';

  let schedulerState = await AiCsoSchedulerState.findOne({ key: stateKey });
  const wasOverdueOnRestart =
    Boolean(opts.isRestartRecovery) ||
    Boolean(schedulerState?.nextRunAt && schedulerState.nextRunAt.getTime() <= now.getTime() && opts.isRestartRecovery !== false);

  if (!schedulerState) {
    schedulerState = await AiCsoSchedulerState.create({
      key: stateKey,
      lastRunAt: now,
      nextRunAt: new Date(now.getTime() + intervalMs),
      totalRuns: 1,
      recoveredAfterRestartCount: opts.isRestartRecovery ? 1 : 0,
    });
  } else {
    schedulerState.lastRunAt = now;
    schedulerState.nextRunAt = new Date(now.getTime() + intervalMs);
    schedulerState.totalRuns += 1;
    if (opts.isRestartRecovery && wasOverdueOnRestart) {
      schedulerState.recoveredAfterRestartCount += 1;
    } else if (opts.isRestartRecovery) {
      schedulerState.recoveredAfterRestartCount += 1;
    }
    await schedulerState.save();
  }

  const workspaceQuery: Record<string, any> = { active: true, subscriptionStatus: 'active', $or: [{ subscriptionExpiresAt: null }, { subscriptionExpiresAt: { $gt: now } }] };
  if (agencyId) workspaceQuery.agencyId = new mongoose.Types.ObjectId(agencyId);

  const workspaces = await AiCsoWorkspace.find(workspaceQuery).lean();
  let questionsGenerated = 0;
  let escalationsTriggered = 0;
  let deduplicatedWithAiCeoCount = 0;

  for (const ws of workspaces) {
    const wsAgencyId = ws.agencyId;
    const aiCeoActive = await isAiCeoActiveForAgency(wsAgencyId);

    // 1. Escalate missed commitments
    const overdueCommitments = await AiCsoPulseQuestion.find({
      agencyId: wsAgencyId,
      commitmentStatus: 'open',
      commitmentDueAt: { $lt: now },
    });
    for (const q of overdueCommitments) {
      q.commitmentStatus = 'missed';
      q.escalatedToManager = true;
      await q.save();
      escalationsTriggered += 1;
    }

    // 2. Scan overdue leads (works even when owner is offline)
    const overdueLeads = await AiCsoLead.find({
      agencyId: wsAgencyId,
      stage: { $nin: ['won', 'lost'] },
      nextFollowUpAt: { $lt: now },
    });

    for (const lead of overdueLeads) {
      const existingOpen = await AiCsoPulseQuestion.exists({
        agencyId: wsAgencyId,
        employeeUserId: lead.assignedToUserId,
        leadId: lead._id,
        triggerReason: 'missed_followup',
        commitmentStatus: 'open',
      });
      if (existingOpen) continue;

      lead.missedFollowUpCount = (lead.missedFollowUpCount || 0) + 1;
      await lead.save();

      await AiCsoPulseQuestion.create({
        agencyId: wsAgencyId,
        employeeUserId: lead.assignedToUserId,
        leadId: lead._id,
        question: `Follow-up overdue for ${lead.customerName} (${lead.company}). What happened and when will you reconnect?`,
        triggerReason: 'missed_followup',
        commitmentDueAt: new Date(now.getTime() + 4 * 60 * 60 * 1000),
        commitmentStatus: 'open',
        escalatedToManager: false,
        deduplicatedWithAiCeo: aiCeoActive,
      });
      questionsGenerated += 1;
      if (aiCeoActive) deduplicatedWithAiCeoCount += 1;
    }

    // 3. Scan employee target gaps & daily pulse
    const targets = await AiCsoEmployeeTarget.find({ agencyId: wsAgencyId, status: 'active' }).lean();
    const startOfDay = new Date(now);
    startOfDay.setUTCHours(0, 0, 0, 0);

    for (const target of targets) {
      const hasRevenueGap = target.monthlyTargetPaise > 0 && target.achievedRevenuePaise < target.monthlyTargetPaise * 0.5;
      const hasActivityGap = target.dailyCallTarget > 0 && target.callsToday < Math.ceil(target.dailyCallTarget * 0.5);

      if (hasRevenueGap || hasActivityGap) {
        const existingGapQ = await AiCsoPulseQuestion.exists({
          agencyId: wsAgencyId,
          employeeUserId: target.employeeUserId,
          triggerReason: 'target_gap',
          createdAt: { $gte: startOfDay },
        });
        if (!existingGapQ) {
          await AiCsoPulseQuestion.create({
            agencyId: wsAgencyId,
            employeeUserId: target.employeeUserId,
            question: `Target gap detected (${target.callsToday}/${target.dailyCallTarget} calls today). What is your recovery plan for the rest of the day?`,
            triggerReason: 'target_gap',
            commitmentDueAt: new Date(now.getTime() + 6 * 60 * 60 * 1000),
            commitmentStatus: 'open',
            escalatedToManager: false,
            deduplicatedWithAiCeo: aiCeoActive,
          });
          questionsGenerated += 1;
          if (aiCeoActive) deduplicatedWithAiCeoCount += 1;
        }
      } else if (!aiCeoActive) {
        // Only emit standalone daily_pulse when AI CEO is NOT already running daily standups
        const existingDaily = await AiCsoPulseQuestion.exists({
          agencyId: wsAgencyId,
          employeeUserId: target.employeeUserId,
          triggerReason: 'daily_pulse',
          createdAt: { $gte: startOfDay },
        });
        if (!existingDaily) {
          await AiCsoPulseQuestion.create({
            agencyId: wsAgencyId,
            employeeUserId: target.employeeUserId,
            question: 'Daily sales pulse: share your top pipeline win and next high-value deal closing this week.',
            triggerReason: 'daily_pulse',
            commitmentDueAt: new Date(now.getTime() + 8 * 60 * 60 * 1000),
            commitmentStatus: 'open',
            escalatedToManager: false,
            deduplicatedWithAiCeo: false,
          });
          questionsGenerated += 1;
        }
      } else {
        // AI CEO is active: daily_pulse is deduplicated with AI CEO standup
        deduplicatedWithAiCeoCount += 1;
      }
    }
  }

  return {
    ok: true,
    ranAt: now,
    nextRunAt: schedulerState.nextRunAt,
    totalRuns: schedulerState.totalRuns,
    recoveredAfterRestartCount: schedulerState.recoveredAfterRestartCount,
    workspacesScanned: workspaces.length,
    questionsGenerated,
    escalationsTriggered,
    deduplicatedWithAiCeoCount,
  };
}

export async function computeSalesForecast(agencyId: string) {
  const workspace = await assertAiCsoEntitled(agencyId);
  const oid = new mongoose.Types.ObjectId(agencyId);
  const [leads, targets] = await Promise.all([
    AiCsoLead.find({ agencyId: oid }).lean(),
    AiCsoEmployeeTarget.find({ agencyId: oid, status: 'active' }).lean(),
  ]);

  let weightedPipelinePaise = 0;
  let wonRevenuePaise = 0;
  let openPipelinePaise = 0;
  const byStage: Record<LeadStage, { count: number; valuePaise: number }> = {
    new: { count: 0, valuePaise: 0 },
    contacted: { count: 0, valuePaise: 0 },
    qualified: { count: 0, valuePaise: 0 },
    proposal: { count: 0, valuePaise: 0 },
    won: { count: 0, valuePaise: 0 },
    lost: { count: 0, valuePaise: 0 },
  };

  for (const lead of leads) {
    const stage = lead.stage as LeadStage;
    byStage[stage].count += 1;
    byStage[stage].valuePaise += lead.valuePaise || 0;
    const weight = STAGE_WEIGHTS[stage] ?? 0;
    if (stage === 'won') {
      wonRevenuePaise += lead.valuePaise || 0;
    } else if (stage !== 'lost') {
      openPipelinePaise += lead.valuePaise || 0;
      weightedPipelinePaise += Math.round((lead.valuePaise || 0) * weight);
    }
  }

  const targetAchievedFromReps = targets.reduce((sum, t) => sum + (t.achievedRevenuePaise || 0), 0);
  const achievedRevenuePaise = Math.max(wonRevenuePaise, targetAchievedFromReps);
  const projectedTotalPaise = achievedRevenuePaise + weightedPipelinePaise;
  const annualTargetPaise = workspace.annualRevenueTargetPaise || 0;
  const gapPaise = Math.max(0, annualTargetPaise - projectedTotalPaise);
  const attainmentPct = annualTargetPaise > 0 ? Math.round((projectedTotalPaise / annualTargetPaise) * 100) : 100;
  const pacingStatus = attainmentPct >= 85 ? 'on_track' : attainmentPct >= 55 ? 'at_risk' : 'behind';

  return {
    annualRevenueTargetPaise: annualTargetPaise,
    achievedRevenuePaise,
    openPipelinePaise,
    weightedPipelinePaise,
    projectedTotalPaise,
    gapPaise,
    attainmentPct,
    pacingStatus,
    byStage,
  };
}

export async function buildRecoveryPlan(agencyId: string) {
  const forecast = await computeSalesForecast(agencyId);
  const oid = new mongoose.Types.ObjectId(agencyId);
  const now = new Date();

  const [overdueLeads, targets, escalatedQuestions] = await Promise.all([
    AiCsoLead.find({
      agencyId: oid,
      stage: { $nin: ['won', 'lost'] },
      nextFollowUpAt: { $lt: now },
    })
      .sort({ valuePaise: -1 })
      .limit(10)
      .lean(),
    AiCsoEmployeeTarget.find({ agencyId: oid, status: 'active' }).lean(),
    AiCsoPulseQuestion.find({ agencyId: oid, escalatedToManager: true, commitmentStatus: 'missed' })
      .sort({ updatedAt: -1 })
      .limit(10)
      .lean(),
  ]);

  const atRiskReps = targets
    .filter((t) => t.monthlyTargetPaise > 0 && t.achievedRevenuePaise < t.monthlyTargetPaise * 0.5)
    .map((t) => ({
      employeeUserId: String(t.employeeUserId),
      name: t.name,
      role: t.role,
      monthlyTargetPaise: t.monthlyTargetPaise,
      achievedRevenuePaise: t.achievedRevenuePaise,
      gapPaise: Math.max(0, t.monthlyTargetPaise - t.achievedRevenuePaise),
    }));

  const actions: string[] = [];
  if (overdueLeads.length > 0) {
    actions.push(`Rescue ${overdueLeads.length} overdue follow-up lead(s) immediately.`);
  }
  if (forecast.gapPaise > 0) {
    actions.push(
      `Close ₹${Math.round(forecast.gapPaise / 100).toLocaleString('en-IN')} projected revenue gap via qualified proposal acceleration.`
    );
  }
  if (atRiskReps.length > 0) {
    actions.push(`Coach ${atRiskReps.length} under-pacing sales rep(s) on daily call & meeting cadence.`);
  }
  if (escalatedQuestions.length > 0) {
    actions.push(`Review ${escalatedQuestions.length} missed commitment escalation(s) with managers.`);
  }
  if (actions.length === 0) {
    actions.push('Pipeline pacing is healthy. Maintain daily follow-up cadence and partner referrals.');
  }

  return {
    pacingStatus: forecast.pacingStatus,
    gapPaise: forecast.gapPaise,
    overdueLeadCount: overdueLeads.length,
    overdueLeads,
    atRiskReps,
    escalatedQuestionsCount: escalatedQuestions.length,
    recommendedActions: actions,
  };
}

let schedulerHandle: ReturnType<typeof setInterval> | null = null;

export function startAiCsoScheduler(intervalMs = 15 * 60 * 1000) {
  if (schedulerHandle) return schedulerHandle;
  // Recover any overdue runs on startup
  void runPersistentSalesPulse(undefined, { isRestartRecovery: true, intervalMs }).catch(() => {});
  schedulerHandle = setInterval(() => {
    void runPersistentSalesPulse(undefined, { intervalMs }).catch(() => {});
  }, intervalMs);
  if (typeof schedulerHandle.unref === 'function') {
    schedulerHandle.unref();
  }
  return schedulerHandle;
}
