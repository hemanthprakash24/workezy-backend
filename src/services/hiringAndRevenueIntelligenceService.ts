import crypto from 'crypto';
import {
  OutcomeEvent,
  CandidatePipelineState,
} from '../models/RecruitmentPipeline.js';
import {
  ClientHiringDna,
  FeeAgreement,
  AgencyInvoice,
  AgencyCollection,
  AgencyRevenueTarget,
} from '../models/AgencyIntelligence.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { Client } from '../models/Client.js';
import { User } from '../models/User.js';
import { Agency } from '../models/Agency.js';
import { AuditLog } from '../models/AuditLog.js';
import { Organization } from '../models/Organization.js';
import { WalletTransaction } from '../models/WalletTransaction.js';
import { ScreeningCreditLot } from '../models/ScreeningCredit.js';
import { getEffectiveStatusesForAgency } from './recruitmentPipelineService.js';

function pctOrNull(num: number, den: number): number | null {
  return den > 0 ? Math.round((num / den) * 100) : null;
}

function resolvePeriodRange(filters: {
  period?: string;
  startDate?: string;
  endDate?: string;
}) {
  const now = new Date();
  if (filters.startDate || filters.endDate) {
    return {
      periodType: 'monthly' as const,
      periodKey: now.toISOString().slice(0, 7),
      start: filters.startDate ? new Date(filters.startDate) : new Date(now.getFullYear(), now.getMonth(), 1),
      end: filters.endDate ? new Date(filters.endDate) : now,
    };
  }
  const p = filters.period || 'monthly';
  if (p === 'yearly') {
    return {
      periodType: 'annual' as const,
      periodKey: String(now.getFullYear()),
      start: new Date(now.getFullYear(), 0, 1),
      end: now,
    };
  }
  if (p === 'quarterly') {
    const q = Math.floor(now.getMonth() / 3);
    return {
      periodType: 'quarterly' as const,
      periodKey: `${now.getFullYear()}-Q${q + 1}`,
      start: new Date(now.getFullYear(), q * 3, 1),
      end: now,
    };
  }
  return {
    periodType: 'monthly' as const,
    periodKey: now.toISOString().slice(0, 7),
    start: new Date(now.getFullYear(), now.getMonth(), 1),
    end: now,
  };
}

export const PIPELINE_GROUP_ORDER = [
  'Screening',
  'Client Submission',
  'Interviews',
  'Offer Management',
  'Onboarding',
  'Closed and Other Outcomes',
] as const;

export function groupPipelineStage(semanticCategory: string, code?: string): string {
  const normalizedCode = String(code || '').toLowerCase();
  if (normalizedCode === 'client_shortlisted') return 'Client Submission';
  if (normalizedCode === 'offer_declined' || semanticCategory === 'offer_declined') {
    return 'Closed and Other Outcomes';
  }
  if (['new', 'screening', 'shortlisted'].includes(semanticCategory)) return 'Screening';
  if (['submitted'].includes(semanticCategory)) return 'Client Submission';
  if (['interview_pending', 'interview_scheduled', 'interview_in_progress', 'interview_passed'].includes(semanticCategory)) {
    return 'Interviews';
  }
  if (['final_selected', 'offered', 'offer_accepted'].includes(semanticCategory)) {
    return 'Offer Management';
  }
  if (['onboarding_pending', 'joined'].includes(semanticCategory)) return 'Onboarding';
  return 'Closed and Other Outcomes';
}

export async function getOwnerCommandCentre(
  agencyId: string,
  actorUserId: string,
  permissions: string[],
  filters: { period?: string; startDate?: string; endDate?: string; recruiterId?: string } = {}
) {
  const canViewFinance = permissions.includes('finance');
  const canManage = permissions.includes('manage') || permissions.includes('assign');
  const { periodType, periodKey, start, end } = resolvePeriodRange(filters);
  const now = new Date();

  const [reqs, clients, users, org, statuses, states, events, agency] = await Promise.all([
    JobRequirement.find({ agencyId }).lean<any[]>(),
    Client.find({ agencyId }).lean<any[]>(),
    User.find({ agencyId, status: 'active', role: { $in: ['agency_admin', 'recruiter'] } })
      .select('fullName email role lastLoginAt')
      .lean<any[]>(),
    Organization.findOne({ agencyId }).lean<any>(),
    getEffectiveStatusesForAgency(agencyId),
    CandidatePipelineState.find({ agencyId }).lean<any[]>(),
    OutcomeEvent.find({ agencyId, occurredAt: { $gte: start, $lte: end } }).lean<any[]>(),
    Agency.findById(agencyId).select('walletBalanceRupees').lean<any>(),
  ]);

  const scopedReqs = canManage
    ? reqs
    : reqs.filter((r) => String(r.createdById) === actorUserId || String(r.assignedRecruiterId || '') === actorUserId);
  const scopedReqIds = new Set(scopedReqs.map((r) => String(r._id)));
  const scopedStates = canManage ? states : states.filter((s) => scopedReqIds.has(String(s.requirementId)));

  // A. Business Overview
  const activeReqs = scopedReqs.filter((r) => r.status === 'active');
  const onHoldReqs = scopedReqs.filter((r) => r.status === 'paused' || r.status === 'on_hold');
  const closedReqs = scopedReqs.filter((r) => r.status === 'closed');
  const totalOpenPositions = activeReqs.reduce((acc, r) => acc + Math.max(1, Number(r.openingsCount || 1)), 0);
  const totalPositionsClosed = closedReqs.reduce((acc, r) => acc + Math.max(1, Number(r.openingsCount || 1)), 0);
  const unassignedRequirements = activeReqs.filter((r) => !r.assignedRecruiterId && !r.createdById).length;
  const submittedReqIds = new Set(
    scopedStates
      .filter((s) => ['submitted', 'interview_pending', 'interview_scheduled', 'interview_passed', 'final_selected', 'offered', 'offer_accepted', 'onboarding_pending', 'joined'].includes(s.semanticCategory))
      .map((s) => String(s.requirementId))
  );
  const requirementsWithoutSubmissions = activeReqs.filter((r) => !submittedReqIds.has(String(r._id))).length;
  const totalAgeDays = activeReqs.reduce(
    (acc, r) => acc + Math.max(0, Math.floor((now.getTime() - new Date(r.createdAt).getTime()) / 86400000)),
    0
  );
  const avgRequirementAgeDays = activeReqs.length > 0 ? Math.round(totalAgeDays / activeReqs.length) : 0;
  const newRequirementsReceived = scopedReqs.filter(
    (r) => new Date(r.createdAt) >= start && new Date(r.createdAt) <= end
  ).length;
  const totalTrackedPositions = totalOpenPositions + totalPositionsClosed;

  const businessOverview = {
    totalActiveRequirements: activeReqs.length,
    totalOpenPositions,
    totalPositionsClosed,
    requirementsOnHold: onHoldReqs.length,
    totalActiveClients: clients.length,
    totalActiveRecruiters: users.length,
    unassignedRequirements,
    requirementsWithoutSubmissions,
    avgRequirementAgeDays,
    newRequirementsReceived,
    fulfillmentPercent: pctOrNull(totalPositionsClosed, totalTrackedPositions),
  };

  // D. Pipeline Overview (grouped + clickable, zero double counting)
  const countsByCode: Record<string, number> = {};
  for (const st of scopedStates) {
    countsByCode[st.currentStatusCode] = (countsByCode[st.currentStatusCode] || 0) + 1;
  }
  const pipelineGroupsMap = new Map<string, any[]>();
  for (const title of PIPELINE_GROUP_ORDER) {
    pipelineGroupsMap.set(title, []);
  }
  for (const def of statuses.filter((s) => s.showOnDashboard && s.isActive)) {
    const grp = groupPipelineStage(def.semanticCategory, def.code);
    const arr = pipelineGroupsMap.get(grp) || [];
    arr.push({
      code: def.code,
      displayName: def.displayName,
      semanticCategory: def.semanticCategory,
      color: def.color,
      count: countsByCode[def.code] || 0,
    });
    pipelineGroupsMap.set(grp, arr);
  }
  const pipelineGroups = Array.from(pipelineGroupsMap.entries()).map(([group, items]) => ({
    group,
    total: items.reduce((a, b) => a + b.count, 0),
    isOutcome: group === 'Closed and Other Outcomes',
    items,
  }));

  // B & C. Financial Overview & Targets (strictly restricted to finance permission)
  let financialOverview: any = null;
  let invoicesYetToGenerateCount = 0;
  let invoicesYetToSendCount = 0;
  let overduePaymentsCount = 0;
  if (canViewFinance) {
    const [invoices, targetDoc, agreements] = await Promise.all([
      AgencyInvoice.find({ agencyId }).lean<any[]>(),
      AgencyRevenueTarget.findOne({ agencyId, periodType, periodKey }).lean<any>(),
      FeeAgreement.find({ agencyId, isActive: true }).lean<any[]>(),
    ]);

    const activeInvoices = invoices.filter((i) => i.status !== 'reversed');
    let maxPotentialPlacementRevenue = 0;
    let earnedRevenue = 0;
    let totalInvoicedAmount = 0;
    let totalAmountReceived = 0;
    let creditNotesAdjustments = 0;
    let overduePaymentsAmount = 0;
    let expectedCollections = 0;
    const invoicedAssocKeys = new Set<string>();

    for (const inv of activeInvoices) {
      invoicedAssocKeys.add(`${inv.requirementId}:${inv.candidateAssociationId}`);
      maxPotentialPlacementRevenue += Number(inv.potentialFeeRupees || 0);
      earnedRevenue += Number(inv.earnedFeeRupees || 0);
      totalInvoicedAmount += Number(inv.invoicedAmountRupees || 0);
      totalAmountReceived += Number(inv.collectedAmountRupees || 0);
      creditNotesAdjustments += Number(inv.adjustmentRupees || 0);

      const remaining = Math.max(0, Number(inv.invoicedAmountRupees || 0) - Number(inv.collectedAmountRupees || 0));
      if (inv.status === 'earned' && Number(inv.invoicedAmountRupees || 0) === 0) invoicesYetToGenerateCount++;
      if (Number(inv.invoicedAmountRupees || 0) > 0 && !inv.sentAt) invoicesYetToSendCount++;
      if (remaining > 0) {
        expectedCollections += remaining;
        if (inv.dueDate && new Date(inv.dueDate) < now) {
          overduePaymentsCount++;
          overduePaymentsAmount += remaining;
        }
      }
    }

    // Earned onboarded/accepted placements without invoice records yet
    for (const st of states) {
      if (['joined'].includes(st.semanticCategory)) {
        const key = `${st.requirementId}:${st.candidateAssociationId}`;
        if (!invoicedAssocKeys.has(key)) invoicesYetToGenerateCount++;
      }
    }

    const totalOutstandingAmount = Math.max(0, totalInvoicedAmount - totalAmountReceived);
    const expectedPipelineRevenue = Math.max(0, maxPotentialPlacementRevenue - earnedRevenue);
    const monthlyRevenueTarget = Number(targetDoc?.earnedTargetRupees || 0);
    const collectionTarget = Number(targetDoc?.collectionTargetRupees || 0);

    financialOverview = {
      periodType,
      periodKey,
      agreementsCount: agreements.length,
      maxPotentialPlacementRevenue,
      expectedPipelineRevenue,
      monthlyRevenueTarget,
      earnedRevenue,
      targetAchievementPercent: pctOrNull(earnedRevenue, monthlyRevenueTarget),
      remainingRevenueTarget: Math.max(0, monthlyRevenueTarget - earnedRevenue),
      collectionTarget,
      collectionAchievementPercent: pctOrNull(totalAmountReceived, collectionTarget),
      invoicesYetToGenerate: invoicesYetToGenerateCount,
      invoicesGeneratedNotSent: invoicesYetToSendCount,
      totalInvoicedAmount,
      totalAmountReceived,
      totalOutstandingAmount,
      overduePayments: overduePaymentsAmount,
      overdueInvoicesCount: overduePaymentsCount,
      expectedCollections,
      creditNotesAdjustments,
    };
  }

  // E. Recruiter Performance (single-owner attribution; zero duplicate revenue)
  const invoicesForAttribution = canViewFinance
    ? await AgencyInvoice.find({ agencyId, status: { $ne: 'reversed' } }).lean<any[]>()
    : [];
  const earnedByAssoc = new Map<string, number>();
  for (const inv of invoicesForAttribution) {
    const key = `${inv.requirementId}:${inv.candidateAssociationId}`;
    earnedByAssoc.set(key, (earnedByAssoc.get(key) || 0) + Number(inv.earnedFeeRupees || 0));
  }
  const reqOwnerMap = new Map<string, string>(
    reqs.map((r) => [String(r._id), String(r.assignedRecruiterId || r.createdById)])
  );

  const recruiterPerformance = users.map((u) => {
    const uid = String(u._id);
    const uReqs = reqs.filter((r) => String(r.assignedRecruiterId || r.createdById) === uid);
    const uActiveReqs = uReqs.filter((r) => r.status === 'active');
    const uStates = states.filter((s) => String(s.assignedRecruiterId || reqOwnerMap.get(String(s.requirementId))) === uid);
    const submitted = uStates.filter((s) => ['submitted', 'interview_pending', 'interview_scheduled', 'interview_passed', 'final_selected', 'offered', 'offer_accepted', 'onboarding_pending', 'joined'].includes(s.semanticCategory)).length;
    const shortlisted = uStates.filter((s) => s.semanticCategory === 'shortlisted').length;
    const interviewsScheduled = uStates.filter((s) => s.semanticCategory === 'interview_scheduled').length;
    const interviewsCompleted = uStates.filter((s) => ['interview_passed', 'final_selected', 'offered', 'offer_accepted', 'onboarding_pending', 'joined'].includes(s.semanticCategory)).length;
    const offersReleased = uStates.filter((s) => ['offered', 'offer_accepted'].includes(s.semanticCategory)).length;
    const onboarded = uStates.filter((s) => s.semanticCategory === 'joined').length;
    const pendingActions = uStates.filter((s) => ['interview_pending', 'onboarding_pending'].includes(s.semanticCategory)).length;

    let revenueContribution: number | null = null;
    if (canViewFinance) {
      revenueContribution = 0;
      for (const s of uStates) {
        revenueContribution += earnedByAssoc.get(`${s.requirementId}:${s.candidateAssociationId}`) || 0;
      }
    }

    return {
      recruiterId: uid,
      fullName: u.fullName,
      email: u.email,
      role: u.role,
      assignedRequirements: uActiveReqs.length,
      openPositionsAssigned: uActiveReqs.reduce((acc, r) => acc + Math.max(1, Number(r.openingsCount || 1)), 0),
      candidatesScreened: uStates.length,
      candidatesShortlisted: shortlisted,
      cvsSubmitted: submitted,
      interviewsScheduled,
      interviewsCompleted,
      offersReleased,
      candidatesOnboarded: onboarded,
      requirementsClosed: uReqs.filter((r) => r.status === 'closed').length,
      submissionToInterviewPct: pctOrNull(interviewsScheduled + interviewsCompleted, submitted),
      interviewToOfferPct: pctOrNull(offersReleased + onboarded, interviewsScheduled + interviewsCompleted),
      offerToJoiningPct: pctOrNull(onboarded, offersReleased + onboarded),
      revenueContribution,
      pendingActions,
      lastLoginAt: u.lastLoginAt || null,
    };
  });

  // F. Client Performance
  const clientInvoices = canViewFinance ? invoicesForAttribution : [];
  const clientPerformance = clients.map((c) => {
    const cid = String(c._id);
    const cReqs = reqs.filter((r) => String(r.clientId || '') === cid);
    const cActive = cReqs.filter((r) => r.status === 'active');
    const cStates = states.filter((s) => String(s.clientId || '') === cid);
    const cInvs = clientInvoices.filter((i) => String(i.clientId || '') === cid);
    const avgAge =
      cActive.length > 0
        ? Math.round(
            cActive.reduce((a, r) => a + Math.max(0, Math.floor((now.getTime() - new Date(r.createdAt).getTime()) / 86400000)), 0) /
              cActive.length
          )
        : 0;
    const invoicedAmt = cInvs.reduce((a, i) => a + Number(i.invoicedAmountRupees || 0), 0);
    const collectedAmt = cInvs.reduce((a, i) => a + Number(i.collectedAmountRupees || 0), 0);

    return {
      clientId: cid,
      clientName: c.clientName,
      activeRequirements: cActive.length,
      openPositions: cActive.reduce((a, r) => a + Math.max(1, Number(r.openingsCount || 1)), 0),
      candidatesSubmitted: cStates.filter((s) => ['submitted', 'interview_pending', 'interview_scheduled', 'interview_passed', 'final_selected', 'offered', 'offer_accepted', 'onboarding_pending', 'joined'].includes(s.semanticCategory)).length,
      interviews: cStates.filter((s) => ['interview_scheduled', 'interview_passed'].includes(s.semanticCategory)).length,
      offers: cStates.filter((s) => ['offered', 'offer_accepted'].includes(s.semanticCategory)).length,
      joinings: cStates.filter((s) => s.semanticCategory === 'joined').length,
      potentialRevenue: canViewFinance ? cInvs.reduce((a, i) => a + Number(i.potentialFeeRupees || 0), 0) : null,
      earnedRevenue: canViewFinance ? cInvs.reduce((a, i) => a + Number(i.earnedFeeRupees || 0), 0) : null,
      invoicedAmount: canViewFinance ? invoicedAmt : null,
      amountReceived: canViewFinance ? collectedAmt : null,
      outstandingPayments: canViewFinance ? Math.max(0, invoicedAmt - collectedAmt) : null,
      avgRequirementAgeDays: avgAge,
    };
  });

  // G. Action Centre Alerts
  const [screeningLots, expiringWalletLots] = await Promise.all([
    ScreeningCreditLot.find({ agencyId, status: 'active' }).select('remainingCredits').lean<any[]>(),
    WalletTransaction.countDocuments({
      agencyId,
      type: 'credit',
      remainingAmountRupees: { $gt: 0 },
      expiresAt: { $gt: now, $lte: new Date(now.getTime() + 7 * 86400000) },
    }),
  ]);
  const screeningBalance = screeningLots.reduce((a, l) => a + Number(l.remainingCredits || 0), 0);
  const agingReqs = activeReqs.filter((r) => (now.getTime() - new Date(r.createdAt).getTime()) > 30 * 86400000).length;

  const actionCentre = [
    { key: 'interviewsYetToSchedule', label: 'Interviews yet to schedule', count: scopedStates.filter((s) => s.semanticCategory === 'interview_pending').length, to: '/agency/pipeline?status=interview_yet_to_schedule' },
    { key: 'upcomingInterviews', label: 'Upcoming scheduled interviews', count: scopedStates.filter((s) => s.semanticCategory === 'interview_scheduled' && s.interviewDate && new Date(s.interviewDate) >= now).length, to: '/agency/pipeline?status=interview_scheduled' },
    { key: 'offersAwaitingAcceptance', label: 'Offers awaiting acceptance', count: scopedStates.filter((s) => s.semanticCategory === 'offered').length, to: '/agency/pipeline?status=offer_released' },
    { key: 'candidatesAwaitingJoining', label: 'Candidates awaiting joining', count: scopedStates.filter((s) => ['offer_accepted', 'onboarding_pending'].includes(s.semanticCategory)).length, to: '/agency/pipeline?status=onboarding_pending' },
    { key: 'agingRequirements', label: 'Aging requirements (>30 days)', count: agingReqs, to: '/agency?tab=requirements' },
    { key: 'requirementsWithoutSubmissions', label: 'Requirements without submissions', count: requirementsWithoutSubmissions, to: '/agency?tab=requirements' },
    { key: 'unassignedRequirements', label: 'Unassigned requirements', count: unassignedRequirements, to: '/agency/team' },
    ...(canViewFinance
      ? [
          { key: 'invoicesYetToGenerate', label: 'Invoices yet to generate', count: invoicesYetToGenerateCount, to: '/agency/revenue' },
          { key: 'invoicesYetToSend', label: 'Invoices generated not sent', count: invoicesYetToSendCount, to: '/agency/revenue' },
          { key: 'overdueClientPayments', label: 'Overdue client payments', count: overduePaymentsCount, to: '/agency/revenue' },
          { key: 'lowServiceCreditBalance', label: 'Low Smart Screening credits (<5)', count: screeningBalance < 5 ? 1 : 0, to: '/agency/billing' },
          { key: 'expiringWalletCredits', label: 'Wallet credits expiring in 7 days', count: expiringWalletLots, to: '/agency/billing' },
          { key: 'expiringMembership', label: 'Membership expiring in 7 days', count: org?.expiresAt && new Date(org.expiresAt) > now && new Date(org.expiresAt) <= new Date(now.getTime() + 7 * 86400000) ? 1 : 0, to: '/agency/team' },
        ]
      : []),
  ].filter((a) => a.count > 0);

  return {
    period: { periodType, periodKey, start, end },
    permissions: { canViewFinance, canManage },
    businessOverview,
    financialOverview,
    pipelineGroups,
    recruiterPerformance,
    clientPerformance,
    actionCentre,
    historicalEventsCount: events.length,
    walletBalanceRupees: canViewFinance ? Number(agency?.walletBalanceRupees || 0) : null,
  };
}

export async function upsertRevenueTarget(params: {
  agencyId: string;
  periodType: 'monthly' | 'quarterly' | 'annual';
  periodKey: string;
  earnedTargetRupees: number;
  collectionTargetRupees?: number;
  updatedBy: string;
}) {
  const doc = await AgencyRevenueTarget.findOneAndUpdate(
    { agencyId: params.agencyId, periodType: params.periodType, periodKey: params.periodKey },
    {
      $set: {
        earnedTargetRupees: Math.max(0, Number(params.earnedTargetRupees || 0)),
        collectionTargetRupees: Math.max(0, Number(params.collectionTargetRupees || 0)),
        updatedBy: params.updatedBy,
      },
    },
    { upsert: true, returnDocument: 'after' }
  );
  return doc.toObject();
}

export async function createOrFinalizeAgencyInvoice(params: {
  agencyId: string;
  actorUserId?: string;
  invoiceId?: string;
  clientId?: string;
  requirementId: string;
  candidateAssociationId?: string;
  invoiceNumber: string;
  invoiceDate?: string | Date;
  dueDate?: string | Date;
  baseAmountRupees: number;
  gstAmountRupees?: number;
  gstRatePercent?: number;
  applyGst?: boolean;
  adjustmentRupees?: number;
  notes?: string;
}) {
  const agency = await Agency.findById(params.agencyId).select('name gstNumber').lean();
  const hasGstRegistration = Boolean(agency?.gstNumber && agency.gstNumber.trim().length > 0);

  const base = Math.max(0, Number(params.baseAmountRupees || 0));
  let gst = 0;
  if (params.applyGst === true && !hasGstRegistration) {
    throw Object.assign(
      new Error('Agency GSTIN is not registered. Configure your GST number in profile before charging GST on client invoices.'),
      { statusCode: 400 }
    );
  }
  if (!hasGstRegistration) {
    if (Number(params.gstAmountRupees || 0) > 0) {
      throw Object.assign(
        new Error('Agency GSTIN is not registered. Unregistered agencies cannot charge GST on client invoices.'),
        { statusCode: 400 }
      );
    }
    gst = 0;
  } else if (params.applyGst === false) {
    gst = 0;
  } else if (params.applyGst === true || params.gstRatePercent !== undefined) {
    const rate = params.gstRatePercent !== undefined
      ? Math.max(0, Math.min(28, Number(params.gstRatePercent)))
      : 18;
    gst = Math.round(base * (rate / 100));
  } else if (Number(params.gstAmountRupees || 0) > 0) {
    // Registered agency without explicit rate: enforce 18% server-side rather than trusting arbitrary client amount
    gst = Math.round(base * 0.18);
  }

  const adj = Number(params.adjustmentRupees || 0);
  const total = Math.max(0, base + gst + adj);
  const invDate = params.invoiceDate ? new Date(params.invoiceDate) : new Date();
  const due = params.dueDate ? new Date(params.dueDate) : new Date(invDate.getTime() + 30 * 86400000);
  const assocId = params.candidateAssociationId?.trim() || `general-${params.requirementId}`;

  if (params.invoiceId) {
    const existing = await AgencyInvoice.findOne({ _id: params.invoiceId, agencyId: params.agencyId });
    if (!existing) throw Object.assign(new Error('Invoice not found.'), { statusCode: 404 });
    existing.invoiceNumber = params.invoiceNumber || existing.invoiceNumber;
    existing.invoiceDate = invDate;
    existing.dueDate = due;
    existing.gstAmountRupees = gst;
    existing.adjustmentRupees = adj;
    existing.invoicedAmountRupees = total;
    existing.notes = params.notes;
    if (existing.collectedAmountRupees === 0) existing.status = 'invoiced';
    await existing.save();
    await AuditLog.create({
      agencyId: params.agencyId,
      userId: params.actorUserId,
      entityType: 'AgencyInvoice',
      entityId: String(existing._id),
      action: 'agency_invoice.updated',
      details: { invoiceNumber: existing.invoiceNumber, base, gst, adj, total, gstRegistered: hasGstRegistration },
    });
    return existing.toObject();
  }

  const created = await AgencyInvoice.create({
    agencyId: params.agencyId,
    clientId: params.clientId || undefined,
    requirementId: params.requirementId,
    candidateAssociationId: assocId,
    invoiceNumber: params.invoiceNumber.trim(),
    earnedFeeRupees: base,
    potentialFeeRupees: base,
    gstAmountRupees: gst,
    adjustmentRupees: adj,
    invoicedAmountRupees: total,
    collectedAmountRupees: 0,
    invoiceDate: invDate,
    dueDate: due,
    status: 'invoiced',
    notes: params.notes,
  });
  await AuditLog.create({
    agencyId: params.agencyId,
    userId: params.actorUserId,
    entityType: 'AgencyInvoice',
    entityId: String(created._id),
    action: 'agency_invoice.created',
    details: { invoiceNumber: created.invoiceNumber, base, gst, adj, total, gstRegistered: hasGstRegistration },
  });
  return created.toObject();
}

export async function markAgencyInvoiceSent(agencyId: string, invoiceId: string) {
  const inv = await AgencyInvoice.findOneAndUpdate(
    { _id: invoiceId, agencyId, invoicedAmountRupees: { $gt: 0 } },
    { $set: { sentAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (!inv) throw Object.assign(new Error('Generated invoice not found.'), { statusCode: 404 });
  return inv.toObject();
}

export async function computeHiringOutcomes(
  agencyId: string,
  filters: { clientId?: string; requirementId?: string; startDate?: string; endDate?: string } = {}
) {
  const stateQuery: any = { agencyId };
  if (filters.clientId) stateQuery.clientId = filters.clientId;
  if (filters.requirementId) stateQuery.requirementId = filters.requirementId;
  if (filters.startDate || filters.endDate) {
    stateQuery.createdAt = {};
    if (filters.startDate) stateQuery.createdAt.$gte = new Date(filters.startDate);
    if (filters.endDate) stateQuery.createdAt.$lte = new Date(filters.endDate);
  }

  const [states, events, clients] = await Promise.all([
    CandidatePipelineState.find(stateQuery).lean<any[]>(),
    OutcomeEvent.find({
      agencyId,
      ...(filters.clientId ? { clientId: filters.clientId } : {}),
      ...(filters.requirementId ? { requirementId: filters.requirementId } : {}),
      ...(filters.startDate || filters.endDate
        ? {
            occurredAt: {
              ...(filters.startDate ? { $gte: new Date(filters.startDate) } : {}),
              ...(filters.endDate ? { $lte: new Date(filters.endDate) } : {}),
            },
          }
        : {}),
    }).lean<any[]>(),
    Client.find({ agencyId }).select('clientName').lean<any[]>(),
  ]);

  // Deduplicate by distinct (requirementId, candidateAssociationId)
  const distinctKeys = new Map<string, Set<string>>();
  const assocEvents = new Map<string, any[]>();
  for (const ev of events) {
    const pairKey = `${ev.requirementId}:${ev.candidateAssociationId}`;
    const set = distinctKeys.get(pairKey) || new Set<string>();
    set.add(ev.semanticCategory);
    distinctKeys.set(pairKey, set);
    const evList = assocEvents.get(pairKey) || [];
    evList.push(ev);
    assocEvents.set(pairKey, evList);
  }

  const totalAssociations = Math.max(distinctKeys.size, states.length);
  let shortlisted = 0;
  let submitted = 0;
  let interviewed = 0;
  let offered = 0;
  let joined = 0;
  for (const cats of distinctKeys.values()) {
    if (cats.has('shortlisted') || cats.has('submitted')) shortlisted++;
    if (cats.has('submitted')) submitted++;
    if (cats.has('interview_scheduled') || cats.has('interview_passed') || cats.has('final_selected')) interviewed++;
    if (cats.has('offered') || cats.has('offer_accepted')) offered++;
    if (cats.has('joined')) joined++;
  }

  const bySource: Record<string, { total: number; shortlisted: number; joined: number }> = {};
  for (const s of states) {
    const bucket = bySource[s.sourceType] || { total: 0, shortlisted: 0, joined: 0 };
    bucket.total++;
    if (['shortlisted', 'submitted', 'interview_scheduled', 'interview_passed', 'final_selected', 'offered', 'offer_accepted', 'joined'].includes(s.semanticCategory)) {
      bucket.shortlisted++;
    }
    if (s.semanticCategory === 'joined') bucket.joined++;
    bySource[s.sourceType] = bucket;
  }

  const rejectionReasons: Record<string, number> = {};
  const offerDeclineReasons: Record<string, number> = {};
  for (const ev of events) {
    if (ev.semanticCategory === 'rejected' && ev.reason) {
      rejectionReasons[ev.reason] = (rejectionReasons[ev.reason] || 0) + 1;
    }
    if (ev.semanticCategory === 'offer_declined' && ev.reason) {
      offerDeclineReasons[ev.reason] = (offerDeclineReasons[ev.reason] || 0) + 1;
    }
  }

  const clientNameMap = new Map(clients.map((c) => [String(c._id), c.clientName]));
  const byClient: Record<string, { clientName: string; total: number; offers: number; joined: number }> = {};
  for (const s of states) {
    if (!s.clientId) continue;
    const cid = String(s.clientId);
    const b = byClient[cid] || { clientName: clientNameMap.get(cid) || 'Client', total: 0, offers: 0, joined: 0 };
    b.total++;
    if (['offered', 'offer_accepted', 'joined'].includes(s.semanticCategory)) b.offers++;
    if (s.semanticCategory === 'joined') b.joined++;
    byClient[cid] = b;
  }

  return {
    totalDistinctAssociations: totalAssociations,
    funnel: { shortlisted, submitted, interviewed, offered, joined },
    conversionRates: {
      screeningToShortlist: pctOrNull(shortlisted, totalAssociations),
      submissionToInterview: pctOrNull(interviewed, submitted || shortlisted),
      shortlistToInterview: pctOrNull(interviewed, shortlisted),
      interviewToOffer: pctOrNull(offered, interviewed),
      offerToJoining: pctOrNull(joined, offered),
    },
    sourceEffectiveness: bySource,
    clientPerformance: Object.values(byClient),
    rejectionReasons,
    offerDeclineReasons,
  };
}

export async function computeClientHiringDna(agencyId: string, clientId: string) {
  const client = await Client.findOne({ _id: clientId, agencyId }).lean<any>();
  if (!client) throw Object.assign(new Error('Client not found.'), { statusCode: 404 });

  const reqs = await JobRequirement.find({ agencyId, clientId }).lean<any[]>();
  const reqIds = reqs.map((r) => r._id);
  const [skills, states, events] = await Promise.all([
    reqIds.length ? JobRequirementSkill.find({ requirementId: { $in: reqIds } }).lean<any[]>() : Promise.resolve([]),
    CandidatePipelineState.find({ agencyId, clientId }).lean<any[]>(),
    OutcomeEvent.find({ agencyId, clientId }).lean<any[]>(),
  ]);

  const skillCounts = new Map<string, number>();
  for (const sk of skills) {
    if (String(sk.matchRule).startsWith('mandatory')) {
      const name = String(sk.skillName || '').trim();
      if (name) skillCounts.set(name, (skillCounts.get(name) || 0) + 1);
    }
  }

  const existing = await ClientHiringDna.findOne({ agencyId, clientId }).lean<any>();
  const existingMap = new Map<string, any>(
    (existing?.suggestedRules || []).map((r: any) => [r.ruleId, r])
  );

  const suggestions: any[] = [];
  for (const [skillName, count] of skillCounts.entries()) {
    if (count >= 2) {
      const ruleId = `skill_${skillName.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
      const prev = existingMap.get(ruleId);
      suggestions.push({
        ruleId,
        ruleType: 'mandatory_skill',
        label: `Frequently required mandatory skill: ${skillName}`,
        value: skillName,
        evidenceCount: count,
        status: prev?.status || 'suggested',
        reviewedBy: prev?.reviewedBy,
        reviewedAt: prev?.reviewedAt,
      });
    }
  }

  const rounds = Array.from(
    new Set(states.map((s) => s.interviewRound).filter(Boolean).map(String))
  );

  const interviewedCount = states.filter((s) => ['interview_scheduled', 'interview_passed', 'final_selected', 'offered', 'offer_accepted', 'joined'].includes(s.semanticCategory)).length;
  const offeredCount = states.filter((s) => ['offered', 'offer_accepted', 'joined'].includes(s.semanticCategory)).length;
  const joinedCount = states.filter((s) => s.semanticCategory === 'joined').length;
  const rejectedCount = states.filter((s) => s.semanticCategory === 'rejected').length;
  const noticeValues = reqs.map((r) => r.noticePeriodDaysMax).filter((n) => typeof n === 'number');
  const salaryValues = reqs.map((r) => r.salaryMaxLPA).filter((n) => typeof n === 'number');
  const rejectionReasons = Array.from(
    new Set(events.filter((e) => e.semanticCategory === 'rejected' && e.reason).map((e) => e.reason))
  );

  const dna = await ClientHiringDna.findOneAndUpdate(
    { agencyId, clientId },
    {
      $set: {
        suggestedRules: suggestions,
        preferredInterviewRounds: rounds,
        statsSnapshot: {
          clientName: client.clientName,
          requirementsCount: reqs.length,
          activeRequirementsCount: reqs.filter((r) => r.status === 'active').length,
          candidatesTracked: states.length,
          interviewedCount,
          offeredCount,
          joinedCount,
          rejectedCount,
          interviewToOfferPct: pctOrNull(offeredCount, interviewedCount),
          offerToJoiningPct: pctOrNull(joinedCount, offeredCount),
          avgNoticeMaxDays: noticeValues.length ? Math.round(noticeValues.reduce((a, b) => a + b, 0) / noticeValues.length) : null,
          avgSalaryMaxLPA: salaryValues.length ? Math.round(salaryValues.reduce((a, b) => a + b, 0) / salaryValues.length) : null,
          rejectionReasons,
        },
        lastComputedAt: new Date(),
      },
    },
    { upsert: true, returnDocument: 'after' }
  );

  return dna.toObject();
}

export async function reviewClientDnaRule(
  agencyId: string,
  clientId: string,
  ruleId: string,
  status: 'approved' | 'rejected',
  reviewerId: string
) {
  const dna = await ClientHiringDna.findOne({ agencyId, clientId });
  if (!dna) throw Object.assign(new Error('Client Hiring DNA record not found.'), { statusCode: 404 });

  const rule = dna.suggestedRules.find((r) => r.ruleId === ruleId);
  if (!rule) throw Object.assign(new Error('Suggested rule not found.'), { statusCode: 404 });

  rule.status = status;
  rule.reviewedBy = reviewerId as any;
  rule.reviewedAt = new Date();
  dna.markModified('suggestedRules');
  await dna.save();
  return dna.toObject();
}

export async function getAgencyRevenueSummary(agencyId: string) {
  const [invoices, agreements, targets, agency] = await Promise.all([
    AgencyInvoice.find({ agencyId }).sort({ createdAt: -1 }).lean<any[]>(),
    FeeAgreement.find({ agencyId, isActive: true }).lean<any[]>(),
    AgencyRevenueTarget.find({ agencyId }).sort({ periodKey: -1 }).limit(12).lean<any[]>(),
    Agency.findById(agencyId).select('name gstNumber').lean(),
  ]);
  const gstRegistered = Boolean(agency?.gstNumber && agency.gstNumber.trim().length > 0);

  let potentialPlacementFees = 0;
  let earnedPlacementFees = 0;
  let invoicedRevenue = 0;
  let actualCollectedRevenue = 0;

  for (const inv of invoices) {
    if (inv.status === 'reversed') continue;
    potentialPlacementFees += Number(inv.potentialFeeRupees || 0);
    earnedPlacementFees += Number(inv.earnedFeeRupees || 0);
    invoicedRevenue += Number(inv.invoicedAmountRupees || 0);
    actualCollectedRevenue += Number(inv.collectedAmountRupees || 0);
  }

  const outstandingCollections = Math.max(0, invoicedRevenue - actualCollectedRevenue);
  const expectedRevenuePipeline = Math.max(0, potentialPlacementFees - earnedPlacementFees);
  const closedPlacementsCount = invoices.filter((i) => i.earnedFeeRupees > 0).length;

  return {
    agencyTaxProfile: {
      gstRegistered,
      gstNumber: agency?.gstNumber || null,
      defaultGstRatePercent: gstRegistered ? 18 : 0,
    },
    agreementsCount: agreements.length,
    agreements,
    targets,
    potentialPlacementFees,
    expectedRevenuePipeline,
    earnedPlacementFees,
    invoicedRevenue,
    outstandingCollections,
    actualCollectedRevenue,
    forecastAvailable: closedPlacementsCount >= 5,
    forecastNote:
      closedPlacementsCount >= 5
        ? 'Forecast derived from comparable historical placement milestones.'
        : 'Forecasting unavailable: minimum 5 comparable completed placements required.',
    invoices,
  };
}

export async function recordAgencyCollection(params: {
  agencyId: string;
  invoiceId: string;
  paymentReference: string;
  amountRupees: number;
  recordedBy: string;
}) {
  const inv = await AgencyInvoice.findOne({ _id: params.invoiceId, agencyId: params.agencyId });
  if (!inv) throw Object.assign(new Error('Agency invoice not found.'), { statusCode: 404 });

  await AgencyCollection.create({
    agencyId: params.agencyId,
    invoiceId: inv._id,
    paymentReference: params.paymentReference || `COL-${crypto.randomUUID().slice(0, 8)}`,
    amountRupees: params.amountRupees,
    recordedBy: params.recordedBy,
  });

  inv.collectedAmountRupees = Number(inv.collectedAmountRupees || 0) + Number(params.amountRupees || 0);
  if (inv.invoicedAmountRupees === 0) inv.invoicedAmountRupees = inv.earnedFeeRupees || inv.potentialFeeRupees;
  inv.status = inv.collectedAmountRupees >= inv.invoicedAmountRupees ? 'collected' : 'partially_collected';
  await inv.save();
  return inv.toObject();
}
