import {staffCoach} from './staffCoach.js';
import {monthsFrom,monthlyPlan,localMonth} from './revenuePlan.js';
import {AgencyCollection,AgencyInvoice} from '../models/AgencyIntelligence.js';
import {validateParent,history,ensureDays,openRequirements,WorkDay,dayKey} from './companyDay.js';
import {validateTeam,roster,dailyTeam,todayIST,remainingDays} from './teamGoals.js';
import mongoose from 'mongoose';
import { SystemSettings } from '../models/SystemSettings.js';
import { Agency } from '../models/Agency.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { CandidatePipelineState } from '../models/RecruitmentPipeline.js';
import {
  AiCeoAnnouncement,
  AiCeoDailyStandup,
  AiCeoDailyTask,
  AiCeoDepartment,
  AiCeoEmployeeProfile,
  AiCeoGoalPlan,
  AiCeoManagerAssignment,
  AiCeoOutreachDraft,
  AiCeoPromotionRule,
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
  static async assertEnabled(agencyId?: string) {
    const settings = await SystemSettings.findOne().lean<any>();
    const enabled = settings?.workezzy3?.aiCeoEnabled !== false;
    if (!enabled) {
      throw new AiCeoError('AI CEO is currently disabled by platform administration.', 503, 'AI_CEO_DISABLED');
    }
    if (agencyId) {
      const agency = await Agency.findById(agencyId).select('aiCeoRental productAccountType').lean<any>();
      const rental = agency?.aiCeoRental;
      if ((agency?.productAccountType === 'ai_chiefs_only' || rental?.standaloneOnly || rental?.paymentManaged) && (!rental?.enabled || (rental?.paymentManaged && !rental.expiresAt))) {
        throw new AiCeoError('AI CEO standalone rental is paused for this company.', 402, 'AI_CEO_RENTAL_REQUIRED');
      }
      if (rental?.enabled && rental.expiresAt && new Date(rental.expiresAt).getTime() <= Date.now()) {
        throw new AiCeoError('AI CEO rental period has expired. Please renew your AI CEO subscription.', 402, 'AI_CEO_RENTAL_EXPIRED');
      }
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
      endMonth?:string; workdays?:number; team?:Array<{id:string;role:string;contacts:number}>; approve?: boolean;
    }
  ) {
    await this.assertEnabled(agencyId);
    const achieved = Number(input.achievedRevenueRupees || 0);
    const workdays=Number(input.workdays??250);
    const team=await validateTeam(agencyId,input.team??[],workdays);
    if(![input.annualRevenueTargetRupees,input.averageFeePerPlacementRupees].every(v=>Number.isSafeInteger(v)&&v>0)
      || !Number.isSafeInteger(achieved)||achieved<0
      || ![input.offerToPlacementRatePercent,input.interviewToOfferRatePercent].every(v=>Number.isFinite(v)&&v>=1&&v<=100))
      throw new AiCeoError('Check revenue, average fee and conversion rates (1-100%).');
    const previous=await AiCeoGoalPlan.findOne({agencyId}).lean();
    const now=new Date();
    const priorEnd=previous?.approvedAt?(previous.endMonth||monthsFrom(previous.approvedAt)[11]):'';
    const continuing=!!previous?.approvedAt && localMonth(now)<=priorEnd;
    const approvedAt=continuing?previous!.approvedAt!:now;
    const choices=monthsFrom(approvedAt);
    const endMonth=input.endMonth||(continuing?priorEnd:choices[11]);
    if(!choices.includes(endMonth)||endMonth<localMonth(now))throw new AiCeoError('Choose an end month within the plan year.');
    const calc = calculateBackwardGoalPlan({
      annualRevenueTargetRupees: Number(input.annualRevenueTargetRupees),
      achievedRevenueRupees: achieved,
      averageFeePerPlacementRupees: Number(input.averageFeePerPlacementRupees),
      offerToPlacementRatePercent: Number(input.offerToPlacementRatePercent),
      interviewToOfferRatePercent: Number(input.interviewToOfferRatePercent),
    });

    if(input.approve!==true) return {...calc,team,workdays,approvedByOwner:false};
    let archive;
    if(previous?.approvedAt&&!continuing){
      const ids=await AgencyInvoice.distinct('_id',{agencyId,status:{$ne:'reversed'}});
      const receipts=await AgencyCollection.find({agencyId,invoiceId:{$in:ids},collectedAt:{$gt:previous.approvedAt}}).select('amountRupees collectedAt').lean();
      archive=monthlyPlan(previous.approvedAt,priorEnd,previous.annualRevenueTargetRupees,previous.achievedRevenueRupees,receipts,now);
    }
    return AiCeoGoalPlan.findOneAndUpdate(
      { agencyId: new mongoose.Types.ObjectId(agencyId) },
      {
        ...(archive?{$push:{pastPlans:archive}}:{}),
        $set: {
          annualRevenueTargetRupees: Number(input.annualRevenueTargetRupees),
          achievedRevenueRupees: achieved,
          averageFeePerPlacementRupees: Number(input.averageFeePerPlacementRupees),
          offerToPlacementRatePercent: Number(input.offerToPlacementRatePercent),
          interviewToOfferRatePercent: Number(input.interviewToOfferRatePercent),
          ...calc, team, workdays,
          approvedByOwner: Boolean(input.approve),
          approvedAt,endMonth,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
  }

  static async getDashboard(agencyId: string, viewerRole?: string) {
    await this.assertEnabled(agencyId);
    const agencyObjId = new mongoose.Types.ObjectId(agencyId);
    const today = todayIST();
    await ensureDays(agencyId);

    const [goalPlan, activeReqs, pipelineItems, tasks, outreachDrafts, employees, assignments, standups, promotionRules, announcements] = await Promise.all([
      AiCeoGoalPlan.findOne({ agencyId: agencyObjId }).lean(),
      JobRequirement.find({ agencyId: agencyObjId, status: 'active' }).lean<any[]>(),
      CandidatePipelineState.find({ agencyId: agencyObjId }).lean<any[]>(),
      AiCeoDailyTask.find({ agencyId: agencyObjId, scheduledForDate: today }).sort({ priority: 1 }).lean(),
      AiCeoOutreachDraft.find({ agencyId: agencyObjId }).sort({ createdAt: -1 }).limit(20).lean(),
      AiCeoEmployeeProfile.find({ agencyId: agencyObjId, active: true }).sort({ department: 1, fullName: 1 }).lean(),
      AiCeoManagerAssignment.find({ agencyId: agencyObjId, assignedDate: today }).sort({ createdAt: -1 }).lean(),
      AiCeoDailyStandup.find({ agencyId: agencyObjId, standupDate: today }).sort({ updatedAt: -1 }).lean(),
      AiCeoPromotionRule.find({ agencyId: agencyObjId }).sort({ minBillingRupees: 1 }).lean(),
      AiCeoAnnouncement.find({ agencyId: agencyObjId }).sort({ createdAt: -1 }).limit(20).lean(),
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
        collectedAt:{$gt:goalPlan.approvedAt,$lte:now}}).select('amountRupees collectedAt').lean();
      const monthly=monthlyPlan(goalPlan.approvedAt,goalPlan.endMonth||monthsFrom(goalPlan.approvedAt)[11],goalPlan.annualRevenueTargetRupees,goalPlan.achievedRevenueRupees,receipts,now);
      const {received,gap}=monthly;
      const remaining=monthly.closed?0:remainingDays(goalPlan.approvedAt,goalPlan.workdays||250);
      const elapsed=(goalPlan.workdays||250)-remaining;
      const forecast=elapsed?Math.round(goalPlan.achievedRevenueRupees+received+received*remaining/elapsed):null;
      const placements=Math.ceil(gap/goalPlan.averageFeePerPlacementRupees);
      const guidance=!gap?'Revenue goal reached. Reconcile receipts and review retention.':
        !remaining?'Plan period ended. Review unpaid invoices and set the next goal.':
        forecast===null?'Forecast begins after one working day. Confirm opening revenue and fee assumptions.':
        'Projected revenue at the current collection pace: INR '+forecast.toLocaleString('en-IN')+'. '+
        (forecast<goalPlan.annualRevenueTargetRupees?'Below plan. Review overdue invoices and joining risks. Remaining revenue equals about '+placements+' average placement fees.':'On pace. Confirm joining dates and invoice due dates.');
      progress={monthly,received,gap,remaining,forecast,guidance,daily:remaining?Math.ceil(gap/remaining):null};
    }
    const refreshedTasks = await AiCeoDailyTask.find({ agencyId: agencyObjId, scheduledForDate: today }).lean();
    const totalMonthlyPayrollRupees = employees.reduce((sum, e) => sum + Number(e.monthlySalaryRupees || 0), 0);
    const totalLeadsBroughtToday = standups.reduce((sum, s) => sum + Number(s.leadsBroughtCount || 0), 0);
    const totalSubmissionsToday = standups.reduce((sum, s) => sum + Number(s.submissionsCount || 0), 0);
    const missingStandupEmployees = employees.filter(
      (emp) => !standups.some((s) => s.employeeId.toString() === emp._id.toString())
    );

    const isOwnerOrAdmin = !viewerRole || ['agency_admin', 'super_admin'].includes(viewerRole);
    const sanitizedEmployees = isOwnerOrAdmin
      ? employees
      : employees.map((e: any) => ({ ...e, monthlySalaryRupees: undefined }));

    return {
      progress, roster:await roster(agencyId), dailyTeam:await dailyTeam(agencyId), goalPlan: goalPlan || null,
      dailyTasks: refreshedTasks,
      revenueRescue,
      joiningRisks: joiningRisks.slice(0, 15),
      outreachDrafts,
      history:await history(agencyId),requirements:await openRequirements(agencyId),
      companyPulse: {
        headcount: employees.length,
        teamHandlingCount: employees.filter((e: any) => e.isTeamHandling || e.contributorType === 'team_lead').length,
        icCount: employees.filter((e: any) => !e.isTeamHandling && e.contributorType !== 'team_lead').length,
        clientsHandled: Array.from(new Set(employees.flatMap((e: any) => Array.isArray(e.clientsHandled) ? e.clientsHandled : []))),
        totalMonthlyPayrollRupees: isOwnerOrAdmin ? totalMonthlyPayrollRupees : null,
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
      employees: sanitizedEmployees,
      assignments,
      standups,
      promotionRules,
      announcements,
    };
  }

  static async runDailyCeoPulse(agencyId: string) {
    await this.assertEnabled(agencyId);
    const agencyObjId = new mongoose.Types.ObjectId(agencyId);
    const today = todayIST();
    const [employees, standups] = await Promise.all([
      AiCeoEmployeeProfile.find({ agencyId: agencyObjId, active: true }).lean(),
      AiCeoDailyStandup.find({ agencyId: agencyObjId, standupDate: today }).lean(),
    ]);
    const submittedIds = new Set(standups.map((s) => s.employeeId.toString()));
    const missing = employees.filter((e) => !submittedIds.has(e._id.toString()));

    const generatedQuestions: Array<{ employeeName: string; department: string; question: string }> = [];
    for (const emp of missing) {
      const q = `AI CEO Check-In for ${emp.fullName} (${emp.roleTitle}, ${emp.department}): No EOD status logged yet today against your target of ${emp.dailyTargetCount} ${emp.dailyTargetMetric}. What is your current progress and any blockers?`;
      await AiCeoDailyTask.updateOne(
        { idempotencyKey: `${agencyId}:${today}:missing_eod:${emp._id}` },
        {
          $setOnInsert: {
            agencyId: agencyObjId,
            idempotencyKey: `${agencyId}:${today}:missing_eod:${emp._id}`,
            scheduledForDate: today,
            title: q,
            category: 'pipeline_checkin',
            priority: 'high',
          },
        },
        { upsert: true }
      );
      generatedQuestions.push({ employeeName: emp.fullName, department: emp.department, question: q });
    }

    const appreciationsCount = standups.filter((s) => s.ceoFeedbackType === 'appreciation').length;
    const openQuestionsCount = standups.filter((s) => s.ceoFeedbackType === 'question' && !s.employeeReply).length;
    return {
      date: today,
      totalEmployees: employees.length,
      standupsSubmitted: standups.length,
      missingStandupsCount: missing.length,
      appreciationsCount,
      openQuestionsCount,
      generatedQuestions,
    };
  }

  static async updateAgencyAiCeoRental(
    agencyId: string,
    input: {
      enabled: boolean;
      standaloneOnly?: boolean;
      planName?: string;
      monthlyPriceRupees?: number;
      maxEmployees?: number;
      durationDays?: number | null;
    }
  ) {
    const expiresAt =
      input.durationDays && Number(input.durationDays) > 0
        ? new Date(Date.now() + Number(input.durationDays) * 86400000)
        : null;
    const updated = await Agency.findByIdAndUpdate(
      agencyId,
      {
        $set: {
          aiCeoRental: {
            enabled: Boolean(input.enabled),
            standaloneOnly: Boolean(input.standaloneOnly),
            planName: String(input.planName || 'AI CEO Standalone').trim(),
            monthlyPriceRupees: Math.max(0, Number(input.monthlyPriceRupees || 0)),
            maxEmployees: Math.max(1, Number(input.maxEmployees || 50)),
            expiresAt,
            updatedAt: new Date(),
          },
        },
      },
      { returnDocument: 'after' }
    )
      .select('name officialEmail aiCeoRental')
      .lean();
    if (!updated) throw new AiCeoError('Agency not found.', 404, 'AGENCY_NOT_FOUND');
    return updated;
  }

  static async upsertEmployee(
    agencyId: string,
    input: {
      fullName: string;
      email: string;
      department: AiCeoDepartment;
      roleTitle: string;
      responsibilities?: string;
      managerId?:string;
      reportingManagerName?: string;
      contributorType?: 'ic' | 'team_lead';
      isTeamHandling?: boolean;
      clientsHandled?: string[];
      monthlySalaryRupees?: number;
      dailyTargetMetric?: string;
      dailyTargetCount?: number;
      teamDailyTargetCount?: number;
    }
  ) {
    await this.assertEnabled(agencyId);
    if(!Number.isFinite(input.monthlySalaryRupees??0)||(input.monthlySalaryRupees??0)<0 ||
      !Number.isSafeInteger(input.dailyTargetCount??1)||(input.dailyTargetCount??1)<0) throw new AiCeoError('Check salary and target.');
    const cleanEmail = String(input.email || '').trim().toLowerCase();
    if (!cleanEmail || !input.fullName?.trim() || !input.roleTitle?.trim()) {
      throw new AiCeoError('Employee fullName, email, and roleTitle are required.', 400, 'INVALID_EMPLOYEE');
    }
    const rows=await AiCeoEmployeeProfile.find({agencyId,active:true}).select('email fullName managerId').lean();
    const self=rows.find(r=>r.email===cleanEmail);
    if (!self) {
      const agency = await Agency.findById(agencyId).select('aiCeoRental productAccountType').lean<any>();
      const maxEmp = agency?.aiCeoRental?.enabled ? Number(agency.aiCeoRental.maxEmployees || 0) : 0;
      if (maxEmp > 0 && rows.length >= maxEmp) {
        throw new AiCeoError(`Employee limit (${maxEmp}) reached for this AI CEO rental plan.`, 402, 'AI_CEO_EMPLOYEE_LIMIT');
      }
    }
    const managerId=input.managerId===undefined?self?.managerId?.toString():String(input.managerId||'');
    validateParent(rows,String(self?._id),managerId);
    const manager=rows.find(r=>String(r._id)===managerId) || rows.find(r=>r.fullName.toLowerCase()===String(input.reportingManagerName||'').trim().toLowerCase());
    const contributorType = input.contributorType === 'team_lead' ? 'team_lead' : 'ic';
    const isTeamHandling = Boolean(input.isTeamHandling ?? contributorType === 'team_lead');
    const clientsHandled = Array.isArray(input.clientsHandled)
      ? input.clientsHandled.map((c) => String(c).trim()).filter(Boolean)
      : [];
    return AiCeoEmployeeProfile.findOneAndUpdate(
      { agencyId: new mongoose.Types.ObjectId(agencyId), email: cleanEmail },
      {
        $set: {
          fullName: input.fullName.trim(),
          department: input.department,
          roleTitle: input.roleTitle.trim(),
          responsibilities: String(input.responsibilities || '').trim(),
          managerId:manager?._id||null,reportingManagerName:manager?.fullName||String(input.reportingManagerName||'Director').trim(),
          contributorType,
          isTeamHandling,
          clientsHandled,
          monthlySalaryRupees: Math.max(0, Number(input.monthlySalaryRupees || 0)),
          dailyTargetMetric: String(input.dailyTargetMetric || 'CVs Submitted').trim(),
          dailyTargetCount: Math.max(0, Number(input.dailyTargetCount ?? 1)),
          teamDailyTargetCount: Math.max(0, Number(input.teamDailyTargetCount || 0)),
          active: true,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
  }

  static async createManagerAssignment(
    agencyId: string,
    input: {
      managerName: string;
      assigneeEmployeeId?: string;
      taggedEmployeeIds?: string[];
      taggedTeamLeadIds?: string[];
      requirementId?: string;
      assignmentTitle: string;
      targetCount?: number;
      teamTargetCount?: number;
    }
  ) {
    await this.assertEnabled(agencyId);
    const agencyObjId = new mongoose.Types.ObjectId(agencyId);
    const allActive = await AiCeoEmployeeProfile.find({ agencyId: agencyObjId, active: true }).lean();
    const leadIds = Array.isArray(input.taggedTeamLeadIds) ? input.taggedTeamLeadIds : [];
    const leadDocs = allActive.filter((e) => leadIds.includes(e._id.toString()));

    // Auto-include all team members reporting to any selected Team Lead
    const teamMembersUnderLeads = allActive.filter(
      (e) =>
        (e.managerId && leadIds.includes(e.managerId.toString()))
    );

    const directTagIds = Array.isArray(input.taggedEmployeeIds) ? input.taggedEmployeeIds : [];
    const expandedIds = Array.from(
      new Set([
        ...(input.assigneeEmployeeId ? [input.assigneeEmployeeId] : []),
        ...directTagIds,
        ...leadIds,
        ...teamMembersUnderLeads.map((m) => m._id.toString()),
      ])
    );

    const taggedEmps = allActive.filter((e) => expandedIds.includes(e._id.toString()));
    const primaryEmp = taggedEmps[0];
    if (!primaryEmp) throw new AiCeoError('Select at least one employee or team lead.', 404, 'EMPLOYEE_NOT_FOUND');

    const today = todayIST();
    let reqTitle = '';
    let reqDesc = '';
    let reqSkills: string[] = [];
    if (input.requirementId) {
      const reqDoc = await JobRequirement.findOne({ _id: input.requirementId, agencyId, status: 'active' })
        .select('title description mandatorySkills')
        .lean<any>();
      if (!reqDoc) throw new AiCeoError('Select an active agency requirement.');
      reqTitle = reqDoc.title || '';
      reqDesc = String(reqDoc.description || '').slice(0, 600);
      reqSkills = Array.isArray(reqDoc.mandatorySkills) ? reqDoc.mandatorySkills.slice(0, 10) : [];
    }
    if (!input.assignmentTitle?.trim()) throw new AiCeoError('Enter the assignment.');

    return AiCeoManagerAssignment.create({
      agencyId: agencyObjId,
      assignedDate: today,
      managerName: String(input.managerName || primaryEmp.reportingManagerName || 'Manager').trim(),
      assigneeEmployeeId: primaryEmp._id,
      assigneeName: primaryEmp.fullName,
      taggedEmployeeIds: taggedEmps.map((t) => t._id),
      taggedEmployeeNames: taggedEmps.map((t) => t.fullName),
      taggedTeamLeadIds: leadDocs.map((l) => l._id),
      taggedTeamLeadNames: leadDocs.map((l) => l.fullName),
      ...(input.requirementId
        ? {
            requirementId: new mongoose.Types.ObjectId(input.requirementId),
            requirementTitle: reqTitle,
            requirementDescription: reqDesc,
            requirementSkills: reqSkills,
          }
        : {}),
      assignmentTitle: String(input.assignmentTitle || '').trim(),
      targetCount: Math.max(0, Number(input.targetCount ?? primaryEmp.dailyTargetCount ?? 1)),
      teamTargetCount: Math.max(0, Number(input.teamTargetCount || 0)),
      status: 'assigned',
    });
  }

  static async submitEmployeeStandup(
    agencyId: string,
    input: {
      employeeId: string;
      day?:string;
      completedSummary: string;
      achievedCount: number;
      leadsBroughtCount?: number;
      submissionsCount?: number;
      atsDiscrepancyReason?: string;
      visibleToSuperior?: boolean;
      blockers?: string;
    }
  ) {
    await this.assertEnabled(agencyId);
    const emp = await AiCeoEmployeeProfile.findOne({
      _id: input.employeeId,
      agencyId: new mongoose.Types.ObjectId(agencyId),
      active: true,
    }).lean();
    if (!emp) throw new AiCeoError('Employee not found.', 404, 'EMPLOYEE_NOT_FOUND');

    if(!String(input.completedSummary||'').trim() || ![input.achievedCount,input.leadsBroughtCount??0,input.submissionsCount??0].every(n=>Number.isSafeInteger(n)&&n>=0))
      throw new AiCeoError('Enter a summary and non-negative whole counts.');
    const achieved = Math.max(0, Number(input.achievedCount || 0));
    const today=String(input.day||todayIST());
    const previous=today!==todayIST();
    const saved=await WorkDay.findOne(dayKey(emp,today)).lean();
    if(previous && (!saved || today>todayIST() || await AiCeoDailyStandup.exists({agencyId,employeeId:emp._id,standupDate:today})))
      throw new AiCeoError('This reporting date is unavailable.');
    const target=saved?.target??emp.dailyTargetCount;
    const metric=saved?.metric||emp.dailyTargetMetric;

    let ceoEvaluation: 'exceeded' | 'met' | 'missed' | 'review' = 'met';
    let ceoFeedbackType: 'appreciation' | 'question' | 'on_track' = 'on_track';
    let ceoMessage = '';

    if (achieved > target) {
      ceoEvaluation = 'exceeded';
      ceoFeedbackType = 'appreciation';
      ceoMessage = `Excellent work, ${emp.fullName}! You delivered ${achieved}/${target} ${metric} today in ${emp.department.toUpperCase()}, exceeding your target.`;
    } else if (achieved === target) {
      ceoEvaluation = 'met';
      ceoFeedbackType = 'appreciation';
      ceoMessage = `Well done, ${emp.fullName}. Target met (${achieved}/${target} ${metric}). Keep up the consistency!`;
    } else {
      ceoEvaluation = 'missed';
      ceoFeedbackType = 'question';
      ceoMessage = `AI CEO Follow-Up for ${emp.fullName} (${emp.roleTitle}): You logged ${achieved}/${target} ${metric} today. What blocked the remaining ${target - achieved}, and what support do you need from ${emp.reportingManagerName} tomorrow?`;
    }

    const {evidence,mismatch,tip}=await staffCoach(emp,today,metric,achieved,target);
    if(mismatch){
      ceoEvaluation='review';
      ceoFeedbackType='question';
      ceoMessage='ATS Discrepancy Detected: Please explain the difference between your EOD count and Workezzy ATS records so your reporting lead can review.';
    }
    const claimedSubs = Math.max(0, Number(input.submissionsCount || 0));
    const atsVerified = Number((evidence as any)?.atsCount ?? (evidence as any)?.submissions ?? 0);
    const atsDiscrepancyCount = mismatch ? claimedSubs - atsVerified : 0;
    return AiCeoDailyStandup.findOneAndUpdate(
      { agencyId: new mongoose.Types.ObjectId(agencyId), standupDate: today, employeeId: emp._id },
      {
        $set: {
          employeeName: emp.fullName,
          department: emp.department,
          reportingManagerName: emp.reportingManagerName,
          visibleToSuperior: Boolean(input.visibleToSuperior),
          completedSummary: String(input.completedSummary || '').trim(),
          achievedCount: achieved,
          leadsBroughtCount: Math.max(0, Number(input.leadsBroughtCount || 0)),
          submissionsCount: claimedSubs,
          atsVerifiedSubmissionsCount: atsVerified,
          atsDiscrepancyCount,
          atsDiscrepancyReason: input.atsDiscrepancyReason ? String(input.atsDiscrepancyReason).trim() : undefined,
          blockers: input.blockers ? String(input.blockers).trim() : undefined,
          ceoEvaluation,
          ceoFeedbackType,
          ceoMessage,evidence,tip,employeeReply:'',closedAt:mismatch||ceoEvaluation==='missed'?null:new Date(),
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
  }

  static async replyToCeoStandup(agencyId: string, standupId: string, employeeReply: string) {
    await this.assertEnabled(agencyId);
    if(!employeeReply?.trim())throw new AiCeoError('Enter a reply.');
    const updated = await AiCeoDailyStandup.findOneAndUpdate(
      { _id: standupId, agencyId: new mongoose.Types.ObjectId(agencyId) },
      { $set: { closedAt:new Date(),employeeReply: String(employeeReply || '').trim().slice(0, 1500) } },
      { returnDocument: 'after' }
    );
    if (!updated) throw new AiCeoError('Standup entry not found.', 404, 'STANDUP_NOT_FOUND');
    return updated;
  }

  static async completeTask(agencyId: string, taskId: string, outcomeNotes?: string) {
    await this.assertEnabled(agencyId);
    const updated = await AiCeoDailyTask.findOneAndUpdate(
      { _id: taskId, agencyId: new mongoose.Types.ObjectId(agencyId) },
      { $set: { status: 'completed', outcomeNotes, completedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (!updated) throw new AiCeoError('Task not found.', 404, 'TASK_NOT_FOUND');
    return updated;
  }

  static async approveOutreachDraft(agencyId: string, draftId: string, userId: string) {
    await this.assertEnabled(agencyId);
    const updated = await AiCeoOutreachDraft.findOneAndUpdate(
      { _id: draftId, agencyId: new mongoose.Types.ObjectId(agencyId) },
      { $set: { status: 'approved', approvedByUserId: new mongoose.Types.ObjectId(userId), approvedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (!updated) throw new AiCeoError('Outreach draft not found.', 404, 'DRAFT_NOT_FOUND');
    return updated;
  }

  static async upsertPromotionRule(
    agencyId: string,
    input: {
      fromRole: string;
      nextLevelTitle: string;
      minPositionsClosed: number;
      minBillingRupees: number;
      criteriaSummary: string;
      createdByName?: string;
    }
  ) {
    await this.assertEnabled(agencyId);
    if (!input.fromRole?.trim() || !input.nextLevelTitle?.trim() || !input.criteriaSummary?.trim()) {
      throw new AiCeoError('fromRole, nextLevelTitle, and criteriaSummary are required.', 400, 'INVALID_RULE');
    }
    return AiCeoPromotionRule.findOneAndUpdate(
      { agencyId: new mongoose.Types.ObjectId(agencyId), fromRole: input.fromRole.trim() },
      {
        $set: {
          nextLevelTitle: input.nextLevelTitle.trim(),
          minPositionsClosed: Math.max(0, Number(input.minPositionsClosed || 0)),
          minBillingRupees: Math.max(0, Number(input.minBillingRupees || 0)),
          criteriaSummary: input.criteriaSummary.trim(),
          createdByName: String(input.createdByName || 'Company Head').trim(),
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
  }

  static async createAnnouncement(
    agencyId: string,
    input: {
      authorName: string;
      authorRole?: string;
      targetScope?: 'all' | 'team_lead' | 'department';
      targetDepartment?: string;
      targetTeamLeadId?: string;
      title: string;
      message: string;
    }
  ) {
    await this.assertEnabled(agencyId);
    if (!input.title?.trim() || !input.message?.trim()) {
      throw new AiCeoError('Announcement title and message are required.', 400, 'INVALID_ANNOUNCEMENT');
    }
    return AiCeoAnnouncement.create({
      agencyId: new mongoose.Types.ObjectId(agencyId),
      authorName: String(input.authorName || 'Leadership').trim(),
      authorRole: String(input.authorRole || 'Leadership').trim(),
      targetScope: input.targetScope || 'all',
      targetDepartment: input.targetDepartment,
      ...(input.targetTeamLeadId ? { targetTeamLeadId: new mongoose.Types.ObjectId(input.targetTeamLeadId) } : {}),
      title: input.title.trim(),
      message: input.message.trim(),
    });
  }

  static async updateEmployeePerformance(
    agencyId: string,
    employeeId: string,
    input: {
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
    }
  ) {
    await this.assertEnabled(agencyId);
    const safePerformance: Record<string, number | string> = {};
    const allowed = ['yearlyPositionsTarget','quarterlyPositionsTarget','monthlyPositionsTarget','positionsClosedCount',
      'yearlyBillingTargetRupees','quarterlyBillingTargetRupees','monthlyBillingTargetRupees','billingAchievedRupees','incentivesEarnedRupees','currentLevel'];
    for (const [key,value] of Object.entries(input || {})) {
      if (!allowed.includes(key)) throw new AiCeoError('Unexpected performance field.',400,'INVALID_PERFORMANCE_FIELD');
      if (key === 'currentLevel') {
        if (typeof value !== 'string' || !value.trim() || value.length>100) throw new AiCeoError('Invalid level.');
        safePerformance[key]=value.trim();
      } else {
        if (typeof value !== 'number' || !Number.isFinite(value) || value<0) throw new AiCeoError('Invalid performance metric.');
        safePerformance[key]=value;
      }
    }
    if (!Object.keys(safePerformance).length) throw new AiCeoError('No performance fields provided.');
    const updated = await AiCeoEmployeeProfile.findOneAndUpdate(
      { _id: employeeId, agencyId: new mongoose.Types.ObjectId(agencyId), active: true },
      { $set: safePerformance },
      { returnDocument: 'after' }
    );
    if (!updated) throw new AiCeoError('Employee not found.', 404, 'EMPLOYEE_NOT_FOUND');
    return updated;
  }

  static async getMyGrowthDashboard(agencyId: string, userEmail?: string, employeeId?: string, allowCompanySelection = false) {
    await this.assertEnabled(agencyId);
    const agencyObjId = new mongoose.Types.ObjectId(agencyId);
    const today = todayIST();
    const employees = await AiCeoEmployeeProfile.find({ agencyId: agencyObjId, active: true }).lean();
    const own = userEmail ? employees.find(e => e.email.toLowerCase() === userEmail.toLowerCase()) : undefined;
    if (!allowCompanySelection && employeeId && (!own || String(own._id) !== employeeId)) {
      throw new AiCeoError('Your growth profile is private to your account.', 403, 'AI_CEO_EMPLOYEE_SCOPE');
    }
    const me = allowCompanySelection
      ? (employeeId ? employees.find(e => String(e._id) === employeeId) : own || employees[0]) || null
      : own || null;
    if (employeeId && !me) throw new AiCeoError('Employee not found.',404,'EMPLOYEE_NOT_FOUND');
    const [assignments, standups, rules, announcements] = await Promise.all([
      me
        ? AiCeoManagerAssignment.find({
            agencyId: agencyObjId,
            $or: [{ assigneeEmployeeId: me._id }, { taggedEmployeeIds: me._id }],
          })
            .sort({ createdAt: -1 })
            .limit(20)
            .lean()
        : [],
      me
        ? AiCeoDailyStandup.find({ agencyId: agencyObjId, employeeId: me._id, standupDate: today }).lean()
        : [],
      AiCeoPromotionRule.find({ agencyId: agencyObjId }).lean(),
      AiCeoAnnouncement.find({ agencyId: agencyObjId }).sort({ createdAt: -1 }).limit(20).lean(),
    ]);

    const visibleAnnouncements = announcements.filter((a: any) => {
      if (a.targetScope === 'all') return true;
      if (!me) return false;
      if (a.targetScope === 'department') return a.targetDepartment === me.department;
      if (a.targetScope === 'team_lead') {
        return String(a.targetTeamLeadId) === String(me._id) || String(a.targetTeamLeadId) === String(me.managerId);
      }
      return true;
    });

    const matchingRule = me
      ? rules.find((r: any) => r.fromRole.toLowerCase() === me.roleTitle.toLowerCase()) || rules[0] || null
      : null;

    let nextLevelProgress: any = null;
    if (me && matchingRule) {
      const posPct = matchingRule.minPositionsClosed > 0
        ? Math.min(100, Math.round(((me.positionsClosedCount || 0) / matchingRule.minPositionsClosed) * 100))
        : 100;
      const billPct = matchingRule.minBillingRupees > 0
        ? Math.min(100, Math.round(((me.billingAchievedRupees || 0) / matchingRule.minBillingRupees) * 100))
        : 100;
      nextLevelProgress = {
        nextLevelTitle: matchingRule.nextLevelTitle,
        criteriaSummary: matchingRule.criteriaSummary,
        minPositionsClosed: matchingRule.minPositionsClosed,
        minBillingRupees: matchingRule.minBillingRupees,
        positionsProgressPercent: posPct,
        billingProgressPercent: billPct,
        overallProgressPercent: Math.round((posPct + billPct) / 2),
      };
    }

    return {
      employee: me,
      employeesList: (allowCompanySelection ? employees : (me ? [me] : [])).map((e) => ({ _id: e._id, fullName: e.fullName, roleTitle: e.roleTitle })),
      allottedRequirements: assignments,
      todayStandup: (own && me && String(own._id) === String(me._id)) || !allowCompanySelection ? standups[0] || null : (standups[0]?.visibleToSuperior ? standups[0] : null),
      nextLevelProgress,
      announcements: visibleAnnouncements,
    };
  }

  static async getSidebarPermissions(agencyId: string, role?: string, userId?: string) {
    const agency = await Agency.findById(agencyId).select('sidebarFeaturePermissions').lean<any>();
    const perms = agency?.sidebarFeaturePermissions || {};
    const defaultRecruiter = ['dashboard', 'my_growth', 'requirements', 'pipeline', 'team_ops'];
    const defaultLead = ['dashboard', 'my_growth', 'requirements', 'pipeline', 'outcomes', 'team_ops'];
    const recruiterFeatures = Array.isArray(perms.recruiterFeatures) ? perms.recruiterFeatures : defaultRecruiter;
    const teamLeadFeatures = Array.isArray(perms.teamLeadFeatures) ? perms.teamLeadFeatures : defaultLead;
    const userOverrides = perms.userOverrides || {};

    let effectiveFeatures: string[] | null = null; // null = unrestricted (agency_admin / super_admin)
    if (role === 'recruiter') {
      effectiveFeatures = (userId && Array.isArray(userOverrides[userId])) ? userOverrides[userId] : recruiterFeatures;
    }
    return {
      recruiterFeatures,
      teamLeadFeatures,
      userOverrides,
      effectiveFeatures,
    };
  }

  static async updateSidebarPermissions(
    agencyId: string,
    input: { recruiterFeatures?: string[]; teamLeadFeatures?: string[]; userOverrides?: Record<string, string[]> }
  ) {
    const updated = await Agency.findByIdAndUpdate(
      agencyId,
      { $set: { sidebarFeaturePermissions: input } },
      { returnDocument: 'after' }
    ).select('sidebarFeaturePermissions').lean<any>();
    return updated?.sidebarFeaturePermissions || input;
  }
}
