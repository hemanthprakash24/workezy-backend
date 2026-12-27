import {AgencyCollection,AgencyInvoice} from '../models/AgencyIntelligence.js';
import {validateTeam,roster,dailyTeam,todayIST,remainingDays} from './teamGoals.js';
import mongoose from 'mongoose';
import { SystemSettings } from '../models/SystemSettings.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { CandidatePipelineState } from '../models/RecruitmentPipeline.js';
import {
  AiCeoDailyStandup,
  AiCeoDailyTask,
  AiCeoDepartment,
  AiCeoEmployeeProfile,
  AiCeoGoalPlan,
  AiCeoManagerAssignment,
  AiCeoOutreachDraft,
} from '../models/AiCeo.js';

export class AiCeoError extends Error {
  statusCode: number;
  code: string;
  constructor(message: string, statusCode = 400, code = 'AI_CEO_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function calculateBackwardGoalPlan(input: {
  annualRevenueTargetRupees: number;
  achievedRevenueRupees: number;
  averageFeePerPlacementRupees: number;
  offerToPlacementRatePercent: number;
  interviewToOfferRatePercent: number;
}) {
  const remainingRevenueRupees = Math.max(0, input.annualRevenueTargetRupees - input.achievedRevenueRupees);
  const avgFee = Math.max(1, input.averageFeePerPlacementRupees);
  const offerToPlacement = Math.min(100, Math.max(1, input.offerToPlacementRatePercent)) / 100;
  const interviewToOffer = Math.min(100, Math.max(1, input.interviewToOfferRatePercent)) / 100;

  const requiredPlacements = Math.ceil(remainingRevenueRupees / avgFee);
  const requiredOffers = Math.ceil(requiredPlacements / offerToPlacement);
  const requiredInterviews = Math.ceil(requiredOffers / interviewToOffer);

  const formulaSummary =
    `Remaining ₹${remainingRevenueRupees.toLocaleString('en-IN')} / ₹${avgFee.toLocaleString('en-IN')} avg fee = ${requiredPlacements} placements; ` +
    `at ${input.offerToPlacementRatePercent}% offer-to-placement = ${requiredOffers} offers; ` +
    `at ${input.interviewToOfferRatePercent}% interview-to-offer = ${requiredInterviews} interviews.`;

  return {
    remainingRevenueRupees,
    requiredPlacements,
    requiredOffers,
    requiredInterviews,
    formulaSummary,
  };
}

export class AiCeoService {
  static async assertEnabled() {
    const settings = await SystemSettings.findOne().lean<any>();
    const enabled = Boolean(settings?.workezzy3?.aiCeoEnabled);
    if (!enabled) {
      throw new AiCeoError('AI CEO is currently disabled by platform administration.', 503, 'AI_CEO_DISABLED');
    }
    return settings?.workezzy3 || {};
  }

  static async upsertGoalPlan(
    agencyId: string,
    input: {
      annualRevenueTargetRupees: number;
      achievedRevenueRupees?: number;
      averageFeePerPlacementRupees: number;
      offerToPlacementRatePercent: number;
      interviewToOfferRatePercent: number;
      workdays?:number; team?:Array<{id:string;role:string;contacts:number}>; approve?: boolean;
    }
  ) {
    await this.assertEnabled();
    const achieved = Number(input.achievedRevenueRupees || 0);
    const workdays=Number(input.workdays??250);
    const team=await validateTeam(agencyId,input.team??[],workdays);
    if(![input.annualRevenueTargetRupees,input.averageFeePerPlacementRupees].every(v=>Number.isSafeInteger(v)&&v>0)
      || !Number.isSafeInteger(achieved)||achieved<0
      || ![input.offerToPlacementRatePercent,input.interviewToOfferRatePercent].every(v=>Number.isFinite(v)&&v>=1&&v<=100))
      throw new AiCeoError('Check revenue, average fee and conversion rates (1-100%).');
    const calc = calculateBackwardGoalPlan({
      annualRevenueTargetRupees: Number(input.annualRevenueTargetRupees),
      achievedRevenueRupees: achieved,
      averageFeePerPlacementRupees: Number(input.averageFeePerPlacementRupees),
      offerToPlacementRatePercent: Number(input.offerToPlacementRatePercent),
      interviewToOfferRatePercent: Number(input.interviewToOfferRatePercent),
    });

    if(input.approve!==true) return {...calc,team,workdays,approvedByOwner:false};
    return AiCeoGoalPlan.findOneAndUpdate(
      { agencyId: new mongoose.Types.ObjectId(agencyId) },
      {
        $set: {
          annualRevenueTargetRupees: Number(input.annualRevenueTargetRupees),
          achievedRevenueRupees: achieved,
          averageFeePerPlacementRupees: Number(input.averageFeePerPlacementRupees),
          offerToPlacementRatePercent: Number(input.offerToPlacementRatePercent),
          interviewToOfferRatePercent: Number(input.interviewToOfferRatePercent),
          ...calc, team, workdays,
          approvedByOwner: Boolean(input.approve),
          ...(input.approve ? { approvedAt: new Date() } : {}),
        },
      },
      { upsert: true, new: true }
    );
  }

  static async getDashboard(agencyId: string) {
    await this.assertEnabled();
    const agencyObjId = new mongoose.Types.ObjectId(agencyId);
    const today = todayIST();

    const [goalPlan, activeReqs, pipelineItems, tasks, outreachDrafts, employees, assignments, standups] = await Promise.all([
      AiCeoGoalPlan.findOne({ agencyId: agencyObjId }).lean(),
      JobRequirement.find({ agencyId: agencyObjId, status: 'active' }).lean<any[]>(),
      CandidatePipelineState.find({ agencyId: agencyObjId }).lean<any[]>(),
      AiCeoDailyTask.find({ agencyId: agencyObjId, scheduledForDate: today }).sort({ priority: 1 }).lean(),
      AiCeoOutreachDraft.find({ agencyId: agencyObjId }).sort({ createdAt: -1 }).limit(20).lean(),
      AiCeoEmployeeProfile.find({ agencyId: agencyObjId, active: true }).sort({ department: 1, fullName: 1 }).lean(),
      AiCeoManagerAssignment.find({ agencyId: agencyObjId, assignedDate: today }).sort({ createdAt: -1 }).lean(),
      AiCeoDailyStandup.find({ agencyId: agencyObjId, standupDate: today }).sort({ updatedAt: -1 }).lean(),
    ]);

    // Deduplicated Revenue Rescue items by requirement/pipeline ID
    const seenRescueKeys = new Set<string>();
    const revenueRescue: Array<{ id: string; type: string; title: string; evidence: string }> = [];
    const staleCutoff = Date.now() - 14 * 86400000;
    for (const req of activeReqs) {
      const key = `req:${req._id.toString()}`;
      if (seenRescueKeys.has(key)) continue;
      if (new Date(req.updatedAt || req.createdAt).getTime() < staleCutoff) {
        seenRescueKeys.add(key);
        revenueRescue.push({
          id: key,
          type: 'aging_requirement',
          title: req.title || 'Active Requirement',
          evidence: 'Requirement unchanged in 14+ days — prioritize candidate submissions or client check-in.',
        });
      }
    }

    // Supportive joining-risk insights (never auto-rejects candidates)
    const joiningRisks: Array<{ pipelineId: string; stage: string; guidance: string; autoRejected: false }> = [];
    for (const item of pipelineItems) {
      const stage = String(item.semanticCategory || item.currentStatusCode || item.currentStage || item.stage || '').toLowerCase();
      if (['offer','offer_released','offered','offer_accepted','onboarding_pending','onboarding'].includes(stage) && !item.actualJoiningDate) {
        joiningRisks.push({
          pipelineId: item._id.toString(),
          stage: item.currentStatusCode || stage,
          guidance: 'Schedule supportive pre-joining check-in to confirm notice buyout / start date readiness.',
          autoRejected: false,
        });
      }
    }

    // Idempotent daily check-in task creation (Render-safe)
    if (tasks.length === 0) {
      const seedTasks = [
        {
          agencyId: agencyObjId,
          idempotencyKey: `${agencyId}:${today}:pipeline_checkin`,
          scheduledForDate: today,
          title: 'Review active offer & interview pipeline conversion',
          category: 'pipeline_checkin' as const,
          priority: 'high' as const,
        },
        ...(revenueRescue.length > 0
          ? [
              {
                agencyId: agencyObjId,
                idempotencyKey: `${agencyId}:${today}:revenue_rescue`,
                scheduledForDate: today,
                title: `Follow up on ${revenueRescue.length} aging mandate(s)`,
                category: 'revenue_rescue' as const,
                priority: 'high' as const,
              },
            ]
          : []),
      ];
      for (const t of seedTasks) {
        await AiCeoDailyTask.updateOne({ idempotencyKey: t.idempotencyKey }, { $setOnInsert: t }, { upsert: true });
      }
    }

    let progress=null;
    if(goalPlan?.approvedByOwner && goalPlan.approvedAt){
      const now=new Date();
      const invoices=await AgencyInvoice.distinct('_id',{agencyId:agencyObjId,status:{$ne:'reversed'}});
      const receipts=await AgencyCollection.find({agencyId:agencyObjId,invoiceId:{$in:invoices},
        collectedAt:{$gt:goalPlan.approvedAt,$lte:now}}).select('amountRupees').lean();
      const received=receipts.reduce((sum,r)=>sum+r.amountRupees,0);
      const gap=Math.max(0,goalPlan.annualRevenueTargetRupees-goalPlan.achievedRevenueRupees-received);
      const remaining=remainingDays(goalPlan.approvedAt,goalPlan.workdays||250);
      progress={received,gap,remaining,daily:remaining?Math.ceil(gap/remaining):null};
    }
    const refreshedTasks = await AiCeoDailyTask.find({ agencyId: agencyObjId, scheduledForDate: today }).lean();
    const totalMonthlyPayrollRupees = employees.reduce((sum, e) => sum + Number(e.monthlySalaryRupees || 0), 0);
    const totalLeadsBroughtToday = standups.reduce((sum, s) => sum + Number(s.leadsBroughtCount || 0), 0);
    const totalSubmissionsToday = standups.reduce((sum, s) => sum + Number(s.submissionsCount || 0), 0);
    const missingStandupEmployees = employees.filter(
      (emp) => !standups.some((s) => s.employeeId.toString() === emp._id.toString())
    );

    return {
      progress, roster:await roster(agencyId), dailyTeam:await dailyTeam(agencyId), goalPlan: goalPlan || null,
      dailyTasks: refreshedTasks,
      revenueRescue,
      joiningRisks: joiningRisks.slice(0, 15),
      outreachDrafts,
      companyPulse: {
        headcount: employees.length,
        totalMonthlyPayrollRupees,
        totalLeadsBroughtToday,
        totalSubmissionsToday,
        standupsSubmittedToday: standups.length,
        missingStandupsCount: missingStandupEmployees.length,
        missingStandupEmployees: missingStandupEmployees.map((e) => ({
          _id: e._id,
          fullName: e.fullName,
          department: e.department,
          roleTitle: e.roleTitle,
          dailyTargetMetric: e.dailyTargetMetric,
          dailyTargetCount: e.dailyTargetCount,
        })),
      },
      employees,
      assignments,
      standups,
    };
  }

  static async upsertEmployee(
    agencyId: string,
    input: {
      fullName: string;
      email: string;
      department: AiCeoDepartment;
      roleTitle: string;
      responsibilities?: string;
      reportingManagerName?: string;
      monthlySalaryRupees?: number;
      dailyTargetMetric?: string;
      dailyTargetCount?: number;
    }
  ) {
    await this.assertEnabled();
    const cleanEmail = String(input.email || '').trim().toLowerCase();
    if (!cleanEmail || !input.fullName?.trim() || !input.roleTitle?.trim()) {
      throw new AiCeoError('Employee fullName, email, and roleTitle are required.', 400, 'INVALID_EMPLOYEE');
    }
    return AiCeoEmployeeProfile.findOneAndUpdate(
      { agencyId: new mongoose.Types.ObjectId(agencyId), email: cleanEmail },
      {
        $set: {
          fullName: input.fullName.trim(),
          department: input.department,
          roleTitle: input.roleTitle.trim(),
          responsibilities: String(input.responsibilities || '').trim(),
          reportingManagerName: String(input.reportingManagerName || 'Founder / CEO').trim(),
          monthlySalaryRupees: Math.max(0, Number(input.monthlySalaryRupees || 0)),
          dailyTargetMetric: String(input.dailyTargetMetric || 'Daily Deliverables').trim(),
          dailyTargetCount: Math.max(1, Number(input.dailyTargetCount || 1)),
          active: true,
        },
      },
      { upsert: true, new: true }
    );
  }

  static async createManagerAssignment(
    agencyId: string,
    input: {
      managerName: string;
      assigneeEmployeeId: string;
      requirementId?: string;
      assignmentTitle: string;
      targetCount?: number;
    }
  ) {
    await this.assertEnabled();
    const emp = await AiCeoEmployeeProfile.findOne({
      _id: input.assigneeEmployeeId,
      agencyId: new mongoose.Types.ObjectId(agencyId),
      active: true,
    }).lean();
    if (!emp) throw new AiCeoError('Assigned employee not found.', 404, 'EMPLOYEE_NOT_FOUND');

    const today = todayIST();
    return AiCeoManagerAssignment.create({
      agencyId: new mongoose.Types.ObjectId(agencyId),
      assignedDate: today,
      managerName: String(input.managerName || emp.reportingManagerName || 'Manager').trim(),
      assigneeEmployeeId: emp._id,
      assigneeName: emp.fullName,
      ...(input.requirementId ? { requirementId: new mongoose.Types.ObjectId(input.requirementId) } : {}),
      assignmentTitle: String(input.assignmentTitle || '').trim(),
      targetCount: Math.max(1, Number(input.targetCount || emp.dailyTargetCount || 1)),
      status: 'assigned',
    });
  }

  static async submitEmployeeStandup(
    agencyId: string,
    input: {
      employeeId: string;
      completedSummary: string;
      achievedCount: number;
      leadsBroughtCount?: number;
      submissionsCount?: number;
      blockers?: string;
    }
  ) {
    await this.assertEnabled();
    const emp = await AiCeoEmployeeProfile.findOne({
      _id: input.employeeId,
      agencyId: new mongoose.Types.ObjectId(agencyId),
      active: true,
    }).lean();
    if (!emp) throw new AiCeoError('Employee not found.', 404, 'EMPLOYEE_NOT_FOUND');

    const achieved = Math.max(0, Number(input.achievedCount || 0));
    const target = Math.max(1, Number(emp.dailyTargetCount || 1));

    let ceoEvaluation: 'exceeded' | 'met' | 'missed' = 'met';
    let ceoFeedbackType: 'appreciation' | 'question' | 'on_track' = 'on_track';
    let ceoMessage = '';

    if (achieved > target) {
      ceoEvaluation = 'exceeded';
      ceoFeedbackType = 'appreciation';
      ceoMessage = `Excellent work, ${emp.fullName}! You delivered ${achieved}/${target} ${emp.dailyTargetMetric} today in ${emp.department.toUpperCase()}, exceeding your target.`;
    } else if (achieved === target) {
      ceoEvaluation = 'met';
      ceoFeedbackType = 'appreciation';
      ceoMessage = `Well done, ${emp.fullName}. Target met (${achieved}/${target} ${emp.dailyTargetMetric}). Keep up the consistency!`;
    } else {
      ceoEvaluation = 'missed';
      ceoFeedbackType = 'question';
      ceoMessage = `AI CEO Follow-Up for ${emp.fullName} (${emp.roleTitle}): You logged ${achieved}/${target} ${emp.dailyTargetMetric} today. What blocked the remaining ${target - achieved}, and what support do you need from ${emp.reportingManagerName} tomorrow?`;
    }

    const today = todayIST();
    return AiCeoDailyStandup.findOneAndUpdate(
      { agencyId: new mongoose.Types.ObjectId(agencyId), standupDate: today, employeeId: emp._id },
      {
        $set: {
          employeeName: emp.fullName,
          department: emp.department,
          completedSummary: String(input.completedSummary || '').trim(),
          achievedCount: achieved,
          leadsBroughtCount: Math.max(0, Number(input.leadsBroughtCount || 0)),
          submissionsCount: Math.max(0, Number(input.submissionsCount || 0)),
          blockers: input.blockers ? String(input.blockers).trim() : undefined,
          ceoEvaluation,
          ceoFeedbackType,
          ceoMessage,
        },
      },
      { upsert: true, new: true }
    );
  }

  static async replyToCeoStandup(agencyId: string, standupId: string, employeeReply: string) {
    await this.assertEnabled();
    const updated = await AiCeoDailyStandup.findOneAndUpdate(
      { _id: standupId, agencyId: new mongoose.Types.ObjectId(agencyId) },
      { $set: { employeeReply: String(employeeReply || '').trim().slice(0, 1500) } },
      { new: true }
    );
    if (!updated) throw new AiCeoError('Standup entry not found.', 404, 'STANDUP_NOT_FOUND');
    return updated;
  }

  static async completeTask(agencyId: string, taskId: string, outcomeNotes?: string) {
    await this.assertEnabled();
    const updated = await AiCeoDailyTask.findOneAndUpdate(
      { _id: taskId, agencyId: new mongoose.Types.ObjectId(agencyId) },
      { $set: { status: 'completed', outcomeNotes, completedAt: new Date() } },
      { new: true }
    );
    if (!updated) throw new AiCeoError('Task not found.', 404, 'TASK_NOT_FOUND');
    return updated;
  }

  static async approveOutreachDraft(agencyId: string, draftId: string, userId: string) {
    await this.assertEnabled();
    const updated = await AiCeoOutreachDraft.findOneAndUpdate(
      { _id: draftId, agencyId: new mongoose.Types.ObjectId(agencyId) },
      { $set: { status: 'approved', approvedByUserId: new mongoose.Types.ObjectId(userId), approvedAt: new Date() } },
      { new: true }
    );
    if (!updated) throw new AiCeoError('Outreach draft not found.', 404, 'DRAFT_NOT_FOUND');
    return updated;
  }
}
