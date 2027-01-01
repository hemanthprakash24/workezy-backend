import mongoose from 'mongoose';
import { AiCsoLead, AiCsoWorkspace } from './aiChiefSales.js';
import {
  WorkActivityEvent,
  WorkCoveragePlan,
  WorkDailyLeadershipReport,
  WorkEmployee,
  WorkEodReport,
  WorkLeadershipThread,
  WorkLeaveRequest,
  WorkMorningPlan,
  WorkSchedulerState,
} from '../models/WorkPortal.js';
import {
  computeTeamVerifiedRevenue,
  computeVerifiedMetrics,
} from './workActivityService.js';
import {
  getOrCreateOrgConfig,
  getSubordinateUserIds,
  getTenantDateString,
  WorkPortalError,
} from './workOrgService.js';

export function computePracticalWorkGoals(params: {
  annualOrMonthlyTargetPaise: number;
  workingDaysInPeriod: number;
  confirmedLeaveDays: number;
  activeSalesHeadcount: number;
  avgDealSizePaise?: number;
}) {
  const effectiveWorkingDays = Math.max(1, params.workingDaysInPeriod - params.confirmedLeaveDays);
  const headcount = Math.max(1, params.activeSalesHeadcount);
  const dailyTeamTargetPaise = Math.round(params.annualOrMonthlyTargetPaise / effectiveWorkingDays);
  const dailyPerRepTargetPaise = Math.round(dailyTeamTargetPaise / headcount);
  const avgDeal = Math.max(10000, params.avgDealSizePaise || 2500000); // default ₹25,000
  const requiredMonthlyDeals = Math.ceil(params.annualOrMonthlyTargetPaise / avgDeal);
  const dailyConnectsPerRep = Math.max(5, Math.ceil((requiredMonthlyDeals * 8) / (effectiveWorkingDays * headcount)));
  return {
    effectiveWorkingDays,
    headcount,
    dailyTeamTargetPaise,
    dailyPerRepTargetPaise,
    dailyConnectsPerRep,
  };
}

async function upsertLeadershipThread(params: {
  agencyId: string;
  employeeUserId: string;
  date: string;
  topic: any;
  sourceChef: 'ai_cso' | 'ai_ceo' | 'human_lead';
  dedupKey: string;
  question: string;
  escalatedTo?: Array<'lead' | 'manager' | 'ai_ceo' | 'owner'>;
  recommendation?: any;
}) {
  const existing = await WorkLeadershipThread.findOne({
    agencyId: params.agencyId,
    dedupKey: params.dedupKey,
  });
  if (existing) return { thread: existing, created: false };

  const created = await WorkLeadershipThread.create({
    agencyId: params.agencyId,
    employeeUserId: params.employeeUserId,
    date: params.date,
    topic: params.topic,
    sourceChef: params.sourceChef,
    dedupKey: params.dedupKey,
    status: params.escalatedTo?.length ? 'escalated' : 'awaiting_employee',
    escalatedTo: params.escalatedTo || [],
    recommendation: params.recommendation,
    commitments: [],
    messages: [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        senderType: params.sourceChef,
        content: params.question,
        createdAt: new Date(),
      },
    ],
  });
  return { thread: created, created: true };
}

export async function runProactiveSalesLeadershipPulse(
  agencyId: string,
  requestedDate?: string,
  isRecovery = false,
  options?: { elapsedRatio?: number; isMorningGrace?: boolean; bucket?: number }
) {
  const cfg = await getOrCreateOrgConfig(agencyId);
  const date = requestedDate || getTenantDateString(cfg.timezone);

  const isHoliday = cfg.holidays.some((h) => h.date === date);
  const dayOfWeek = new Date(`${date}T00:00:00Z`).getUTCDay();
  const isWorkingDay = cfg.workingDays.includes(dayOfWeek) && !isHoliday;

  await WorkSchedulerState.findOneAndUpdate(
    { key: `${agencyId}:proactive_pulse:${date}` },
    {
      $setOnInsert: { agencyId, jobType: 'proactive_pulse', targetDate: date, status: 'completed' },
      $set: { lastRunAt: new Date() },
      $inc: { runsCount: 1, recoveredAfterRestartCount: isRecovery ? 1 : 0 },
    },
    { upsert: true, returnDocument: 'after' }
  );

  if (!isWorkingDay) {
    return { date, isWorkingDay: false, skippedReason: isHoliday ? 'Holiday' : 'Non-working day', threadsCreated: 0 };
  }

  const [employees, approvedLeavesToday] = await Promise.all([
    WorkEmployee.find({ agencyId, status: 'active' }).lean(),
    WorkLeaveRequest.find({
      agencyId,
      status: 'approved',
      startDate: { $lte: date },
      endDate: { $gte: date },
    }).lean(),
  ]);

  const onLeaveUserIds = new Set(approvedLeavesToday.map((l) => String(l.employeeUserId)));
  const threadsCreated: any[] = [];

  for (const emp of employees) {
    const uid = String(emp.userId);

    // Fairness guard: approved leave must NEVER trigger missing-work notices or performance penalties
    if (onLeaveUserIds.has(uid)) {
      continue;
    }

    const [morningPlan, events, eod, verified, overdueLeads, priorOpenThreads] = await Promise.all([
      WorkMorningPlan.findOne({ agencyId, userId: uid, date }).lean(),
      WorkActivityEvent.find({ agencyId, employeeUserId: uid, date }).lean(),
      WorkEodReport.findOne({ agencyId, userId: uid, date }).lean(),
      computeVerifiedMetrics(agencyId, uid, date),
      AiCsoLead.find({
        agencyId,
        assignedToUserId: uid,
        stage: { $nin: ['won', 'lost'] },
        nextFollowUpAt: { $lt: new Date() },
      })
        .sort({ nextFollowUpAt: 1 })
        .limit(3)
        .lean(),
      WorkLeadershipThread.countDocuments({
        agencyId,
        employeeUserId: uid,
        date: { $lt: date },
        status: { $in: ['awaiting_employee', 'escalated'] },
      }),
    ]);

    const sourceChef = emp.isSalesRole ? 'ai_cso' : 'ai_ceo';

    // 1. Incomplete evidence vs poor performance check
    if (eod && eod.evidenceDiscrepancyNotes?.length > 0) {
      const res = await upsertLeadershipThread({
        agencyId,
        employeeUserId: uid,
        date,
        topic: 'evidence_mismatch',
        sourceChef,
        dedupKey: `evidence_mismatch:${uid}:${date}`,
        question:
          `Hi ${emp.fullName}, your EOD self-report lists higher activity than your logged Workezzy events (${eod.evidenceDiscrepancyNotes[0]}). ` +
          `This is flagged as incomplete evidence—please log the individual customer calls/tasks so your verified record is accurate.`,
      });
      if (res.created) threadsCreated.push(res.thread);
    }

    // 2. Pricing objection coaching
    const pricingEvent = events.find((ev) =>
      (ev.objections || []).some((o) => /pric|budget|cost|discount/i.test(o))
    );
    if (pricingEvent) {
      const res = await upsertLeadershipThread({
        agencyId,
        employeeUserId: uid,
        date,
        topic: 'pricing_objection',
        sourceChef: 'ai_cso',
        dedupKey: `pricing_objection:${uid}:${date}:${pricingEvent.customerName}`,
        question:
          `${emp.fullName}, you logged a pricing/budget objection with ${pricingEvent.customerName} (${pricingEvent.companyName || 'prospect'}). ` +
          `What specific ROI or phased payment option can we propose? Remember any discount above 15% requires human approval.`,
      });
      if (res.created) threadsCreated.push(res.thread);
    }

    // 3. Overdue lead follow-ups
    if (overdueLeads.length > 0) {
      const topLead = overdueLeads[0];
      const res = await upsertLeadershipThread({
        agencyId,
        employeeUserId: uid,
        date,
        topic: 'overdue_followup',
        sourceChef: 'ai_cso',
        dedupKey: `overdue_followup:${uid}:${date}:${String(topLead._id)}`,
        question:
          `${emp.fullName}, follow-up for ${topLead.customerName} (${topLead.company}) is overdue. ` +
          `What is blocking the next step, and by what time today will you complete the follow-up?`,
      });
      if (res.created) threadsCreated.push(res.thread);
    }

    // 4. Morning plan check / Time-proportional Target gap & objective escalation
    const elapsedRatio = Math.min(1, Math.max(0.1, options?.elapsedRatio ?? 1));
    const isMorningGrace = Boolean(options?.isMorningGrace);
    const primaryTarget = emp.isSalesRole
      ? emp.dailyTargets?.calls_made || emp.dailyTargets?.student_calls || emp.dailyTargets?.field_visits || 10
      : emp.dailyTargets?.tasks_completed || emp.dailyTargets?.production_kg || 3;
    const expectedByNow = Math.max(1, Math.floor(primaryTarget * elapsedRatio));
    const primaryActual = emp.isSalesRole
      ? verified.attempts + verified.fieldCheckIns
      : verified.domainTasksCompleted;

    if (primaryActual >= primaryTarget && primaryTarget > 0) {
      const res = await upsertLeadershipThread({
        agencyId,
        employeeUserId: uid,
        date,
        topic: 'appreciation',
        sourceChef,
        dedupKey: `appreciation:${uid}:${date}`,
        question:
          `Great momentum today, ${emp.fullName}! You achieved ${primaryActual}/${primaryTarget} verified activities` +
          (verified.uniqueConnects > 0 ? ` with ${verified.uniqueConnects} unique connects` : '') +
          `. Keep sharing what worked with your team!`,
      });
      if (res.created) threadsCreated.push(res.thread);
    } else if (!isMorningGrace && !morningPlan && emp.portalRole !== 'owner') {
      const res = await upsertLeadershipThread({
        agencyId,
        employeeUserId: uid,
        date,
        topic: 'morning_plan',
        sourceChef,
        dedupKey: `morning_plan:${uid}:${date}`,
        question:
          `Good morning ${emp.fullName}. Your morning plan for ${date} is not submitted yet. ` +
          `What are your top 3 priorities and expected outcomes today?`,
      });
      if (res.created) threadsCreated.push(res.thread);
    } else if (!isMorningGrace && elapsedRatio >= 0.5 && priorOpenThreads >= 2 && primaryActual < Math.ceil(expectedByNow * 0.5)) {
      // Objective repeated gap -> escalate to Lead, AI CEO, and Owner with constructive suggestion (NO firing/trait scoring)
      const res = await upsertLeadershipThread({
        agencyId,
        employeeUserId: uid,
        date,
        topic: 'target_gap',
        sourceChef: 'ai_cso',
        dedupKey: `escalation_gap:${uid}:${date}`,
        escalatedTo: ['lead', 'ai_ceo', 'owner'],
        recommendation: {
          type: 'coaching',
          summary: `Repeated objective activity gap for ${emp.fullName} (${primaryActual}/${primaryTarget} today, ${priorOpenThreads} prior unresolved threads). Recommend 1:1 coaching, lead quality review, or territory/workload redistribution.`,
          suggestedHeadcount: 1,
          suggestedRole: emp.isSalesRole ? 'Inside Sales / SDR Support' : 'Operations Associate',
          suggestedBudgetRangePaise: { min: 2500000, max: 4000000 },
        },
        question:
          `${emp.fullName}, we noticed a repeated gap against your daily goal (${primaryActual}/${primaryTarget}). ` +
          `Why did the gap occur (lead quality, territory, tooling, or workload), what support do you need from your lead, and what is your revised action & deadline?`,
      });
      if (res.created) threadsCreated.push(res.thread);
    }
  }

  return { date, isWorkingDay: true, threadsCreatedCount: threadsCreated.length, threads: threadsCreated };
}

export async function replyToLeadershipThread(
  agencyId: string,
  actorUserId: string,
  threadId: string,
  input: {
    message: string;
    commitmentText?: string;
    commitmentDueAt?: string;
    isHumanOverride?: boolean;
  }
) {
  if (!mongoose.Types.ObjectId.isValid(threadId)) {
    throw new WorkPortalError('Invalid threadId.', 400, 'INVALID_THREAD');
  }
  const thread = await WorkLeadershipThread.findOne({ _id: threadId, agencyId });
  if (!thread) {
    throw new WorkPortalError('Conversation thread not found.', 404, 'THREAD_NOT_FOUND');
  }

  const actor = await WorkEmployee.findOne({ agencyId, userId: actorUserId, status: 'active' }).lean();
  const isOwnerOrLead = actor && ['owner', 'admin', 'hr', 'manager', 'lead'].includes(actor.portalRole);
  const isThreadOwner = String(thread.employeeUserId) === String(actorUserId);

  if (!isThreadOwner && !isOwnerOrLead) {
    throw new WorkPortalError('Forbidden: You cannot reply to this thread.', 403, 'FORBIDDEN_THREAD_REPLY');
  }

  const content = (input.message || '').trim();
  if (!content) {
    throw new WorkPortalError('Reply message cannot be empty.', 400, 'EMPTY_MESSAGE');
  }

  const senderType =
    isThreadOwner && !input.isHumanOverride
      ? 'employee'
      : actor?.portalRole === 'owner'
        ? 'owner'
        : 'human_lead';

  thread.messages.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    senderType,
    senderUserId: new mongoose.Types.ObjectId(actorUserId),
    content,
    isOverride: Boolean(input.isHumanOverride && isOwnerOrLead),
    createdAt: new Date(),
  });

  if (input.commitmentText && input.commitmentText.trim()) {
    thread.commitments.push({
      id: `cmt-${Date.now()}`,
      text: input.commitmentText.trim(),
      dueAt: input.commitmentDueAt ? new Date(input.commitmentDueAt) : undefined,
      status: 'open',
    });
  }

  // Contextual AI follow-up when employee replies (no generic repetitive prompt!)
  if (senderType === 'employee') {
    const lower = content.toLowerCase();
    let followUp = `Thank you for the update. `;
    if (lower.includes('price') || lower.includes('discount') || lower.includes('budget')) {
      followUp += `I noted the pricing constraint—focus on ROI and phased rollout, and request manager approval if >15% discount is needed.`;
    } else if (lower.includes('lead') || lower.includes('quality') || lower.includes('reach')) {
      followUp += `I have noted the lead quality/reachability feedback for your lead's territory review.`;
    } else if (lower.includes('support') || lower.includes('help') || lower.includes('block')) {
      followUp += `Your support request has been flagged for your reporting lead so you are unblocked.`;
      thread.status = 'awaiting_lead';
    } else {
      followUp += `Your commitment is recorded and will be checked against your logged activity events.`;
      thread.status = 'resolved';
    }
    if (input.commitmentText) {
      followUp += ` Commitment tracked: "${input.commitmentText.trim()}".`;
    }
    thread.messages.push({
      id: `${Date.now()}-ai`,
      senderType: thread.sourceChef === 'ai_ceo' ? 'ai_ceo' : 'ai_cso',
      content: followUp,
      createdAt: new Date(),
    });
  } else if (input.isHumanOverride) {
    thread.status = 'resolved';
  }

  thread.markModified('messages');
  thread.markModified('commitments');
  await thread.save();
  return thread;
}

export async function listLeadershipThreads(agencyId: string, actorUserId: string) {
  const actor = await WorkEmployee.findOne({ agencyId, userId: actorUserId }).lean();
  const role = actor?.portalRole || 'employee';

  let filter: Record<string, any> = { agencyId };
  if (['owner', 'admin', 'hr'].includes(role)) {
    // Full tenant visibility
  } else if (['manager', 'lead'].includes(role)) {
    const subs = await getSubordinateUserIds(agencyId, actorUserId);
    filter.employeeUserId = { $in: [actorUserId, ...Array.from(subs)] };
  } else {
    filter.employeeUserId = actorUserId;
  }

  return WorkLeadershipThread.find(filter).sort({ updatedAt: -1 }).limit(100).lean();
}

export async function generateDailyLeadershipReports(agencyId: string, requestedDate?: string) {
  const cfg = await getOrCreateOrgConfig(agencyId);
  const date = requestedDate || getTenantDateString(cfg.timezone);

  const [employees, revenue, eods, threads, coverage, csoWorkspace] = await Promise.all([
    WorkEmployee.find({ agencyId, status: 'active' }).lean(),
    computeTeamVerifiedRevenue(agencyId, date),
    WorkEodReport.find({ agencyId, date }).lean(),
    WorkLeadershipThread.find({ agencyId, date }).lean(),
    WorkCoveragePlan.findOne({ agencyId, targetDate: date }).lean(),
    AiCsoWorkspace.findOne({ agencyId }).lean(),
  ]);

  const salesEmployees = employees.filter((e) => e.isSalesRole);
  const nonSalesEmployees = employees.filter((e) => !e.isSalesRole);

  const salesMetrics = await Promise.all(
    salesEmployees.map(async (e) => ({
      name: e.fullName,
      userId: String(e.userId),
      metrics: await computeVerifiedMetrics(agencyId, String(e.userId), date),
    }))
  );

  const nonSalesMetrics = await Promise.all(
    nonSalesEmployees.map(async (e) => ({
      name: e.fullName,
      departmentId: e.departmentId,
      userId: String(e.userId),
      metrics: await computeVerifiedMetrics(agencyId, String(e.userId), date),
    }))
  );

  const escalations = threads
    .filter((t) => t.status === 'escalated')
    .map((t) => ({
      threadId: String(t._id),
      employeeUserId: String(t.employeeUserId),
      topic: t.topic,
      recommendation: t.recommendation,
    }));

  const blockers = eods.flatMap((r) => r.blockerReasons || []).filter(Boolean);

  const aiCsoSummary = {
    date,
    companyName: cfg.companyName,
    annualTargetPaise: csoWorkspace?.annualRevenueTargetPaise || 0,
    salesTeamCount: salesEmployees.length,
    totalCalls: salesMetrics.reduce((s, m) => s + m.metrics.attempts, 0),
    totalUniqueConnects: salesMetrics.reduce((s, m) => s + m.metrics.uniqueConnects, 0),
    totalDemosCompleted: salesMetrics.reduce((s, m) => s + m.metrics.demosCompleted, 0),
    totalConversions: salesMetrics.reduce((s, m) => s + m.metrics.conversions, 0),
    revenue, // differentiated: bookedPaise, invoicedPaise, paymentVerifiedPaise, refundedPaise, netVerifiedRevenuePaise
    blockers,
    escalations,
    salesMetrics,
  };

  const aiCsoReport = await WorkDailyLeadershipReport.findOneAndUpdate(
    { agencyId, date, reportType: 'ai_cso_eod' },
    { $set: { summary: aiCsoSummary, generatedAt: new Date() } },
    { upsert: true, returnDocument: 'after' }
  );

  const aiCeoSummary = {
    date,
    companyName: cfg.companyName,
    industryPreset: cfg.industryPreset,
    verifiedRevenueTodayPaise: revenue.netVerifiedRevenuePaise,
    revenueBreakdown: revenue,
    salesSummary: {
      headcount: salesEmployees.length,
      calls: aiCsoSummary.totalCalls,
      uniqueConnects: aiCsoSummary.totalUniqueConnects,
      conversions: aiCsoSummary.totalConversions,
    },
    operationsSummary: {
      headcount: nonSalesEmployees.length,
      domainTasksCompleted: nonSalesMetrics.reduce((s, m) => s + m.metrics.domainTasksCompleted, 0),
      fieldCheckIns: nonSalesMetrics.reduce((s, m) => s + m.metrics.fieldCheckIns, 0),
    },
    blockers,
    escalations,
    nextDayActions: [
      coverage?.revisedTargetNote || 'Review tomorrow morning plans and pending leave approvals.',
      escalations.length > 0 ? `Owner/Lead review needed for ${escalations.length} objective escalation(s).` : 'No critical escalations.',
    ],
  };

  const aiCeoReport = await WorkDailyLeadershipReport.findOneAndUpdate(
    { agencyId, date, reportType: 'ai_ceo_synthesis' },
    { $set: { summary: aiCeoSummary, generatedAt: new Date() } },
    { upsert: true, returnDocument: 'after' }
  );

  // Deliver EOD synthesis to owner/lead inbox (deduplicated per recipient & date)
  const recipients = employees.filter((e) => ['owner', 'admin', 'lead', 'manager'].includes(e.portalRole));
  for (const rec of recipients.slice(0, 5)) {
    const uid = String(rec.userId);
    await upsertLeadershipThread({
      agencyId,
      employeeUserId: uid,
      date,
      topic: 'general',
      sourceChef: 'ai_ceo',
      dedupKey: `eod_synthesis:${uid}:${date}`,
      question:
        `Daily EOD Synthesis (${date}): Verified revenue ₹${(revenue.netVerifiedRevenuePaise / 100).toLocaleString('en-IN')} ` +
        `(Booked ₹${(revenue.bookedPaise / 100).toLocaleString('en-IN')}, Invoiced ₹${(revenue.invoicedPaise / 100).toLocaleString('en-IN')}). ` +
        `Sales: ${aiCsoSummary.totalCalls} calls, ${aiCsoSummary.totalUniqueConnects} unique connects, ${aiCsoSummary.totalConversions} conversions. ` +
        `Ops tasks: ${aiCeoSummary.operationsSummary.domainTasksCompleted}. Escalations: ${escalations.length}.`,
    });
  }

  return { aiCsoReport, aiCeoReport };
}
