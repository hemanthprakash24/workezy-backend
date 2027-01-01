import crypto from 'crypto';
import mongoose from 'mongoose';
import {
  GLOBAL_DEFAULT_STATUSES,
  RecruitmentStatusDefinition,
  PipelineTemplate,
  CandidatePipelineState,
  OutcomeEvent,
  type SemanticCategory,
} from '../models/RecruitmentPipeline.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { JobApplication } from '../models/JobApplication.js';
import { PrivateAgencyCandidate } from '../models/PrivateAgencyCandidate.js';
import { ResultGrant } from '../services/screeningResults.js';
import { FeeAgreement, AgencyInvoice } from '../models/AgencyIntelligence.js';
import { triggerShortlistConfirmation } from './candidateConfirmationService.js';
import { runWithOptionalTransaction } from '../utils/mongoTransaction.js';

export async function ensureGlobalDefaultStatuses(): Promise<void> {
  const count = await RecruitmentStatusDefinition.countDocuments({ scope: 'global', agencyId: null });
  if (count === 0) {
    await RecruitmentStatusDefinition.insertMany(
      GLOBAL_DEFAULT_STATUSES.map((s) => ({
        scope: 'global',
        agencyId: null,
        code: s.code,
        displayName: s.displayName,
        semanticCategory: s.semanticCategory,
        color: s.color,
        sortOrder: s.sortOrder,
        isActive: true,
        showOnDashboard: true,
        requiresReason: Boolean(s.requiresReason),
        requiredFields: [],
        triggerCandidateConfirmation: Boolean(s.triggerCandidateConfirmation),
        allowedNextCodes: [],
        version: 1,
      }))
    ).catch(() => {});
  }
}

export async function getEffectiveStatusesForAgency(agencyId: string) {
  await ensureGlobalDefaultStatuses();
  const [globals, orgCustoms] = await Promise.all([
    RecruitmentStatusDefinition.find({ scope: 'global', agencyId: null }).sort({ sortOrder: 1 }).lean<any[]>(),
    RecruitmentStatusDefinition.find({ scope: 'organization', agencyId }).sort({ sortOrder: 1 }).lean<any[]>(),
  ]);

  const byCode = new Map<string, any>();
  for (const g of globals) byCode.set(g.code, g);
  for (const c of orgCustoms) byCode.set(c.code, c);

  return Array.from(byCode.values()).sort((a, b) => (a.sortOrder ?? 100) - (b.sortOrder ?? 100));
}

export async function transitionCandidateStatus(params: {
  agencyId: string;
  actorUserId: string;
  requirementId: string;
  candidateAssociationId: string;
  sourceType: 'talent_search' | 'job_application' | 'private_cv' | 'mailer_attachment';
  newStatusCode: string;
  reason?: string;
  notes?: string;
  candidateVisibleNote?: string;
  interviewDate?: string | Date;
  interviewRound?: string;
  interviewFeedback?: string;
  offerDate?: string | Date;
  offeredCtcRupees?: number;
  expectedJoiningDate?: string | Date;
  actualJoiningDate?: string | Date;
  idempotencyKey?: string;
}) {
  const { agencyId, actorUserId, requirementId, candidateAssociationId, sourceType, newStatusCode } = params;

  const requirement = await JobRequirement.findOne({ _id: requirementId, agencyId }).lean<any>();
  if (!requirement) {
    throw Object.assign(new Error('Requirement not found or access denied.'), { statusCode: 404 });
  }

  const statuses = await getEffectiveStatusesForAgency(agencyId);
  const targetDef = statuses.find((s) => s.code === newStatusCode.toLowerCase().trim() && s.isActive);
  if (!targetDef) {
    throw Object.assign(new Error(`Invalid or inactive recruitment status: ${newStatusCode}`), { statusCode: 400 });
  }

  if (targetDef.requiresReason && (!params.reason || !String(params.reason).trim())) {
    throw Object.assign(new Error(`A reason is required when moving to ${targetDef.displayName}.`), { statusCode: 400 });
  }

  // Enforce result unlock entitlement before progressing locked records
  let publicCandidateId: string | undefined;
  if (sourceType === 'talent_search') {
    const match = await CandidateMatch.findOne({
      requirementId,
      $or: [{ _id: mongoose.isValidObjectId(candidateAssociationId) ? candidateAssociationId : undefined }, { candidateId: mongoose.isValidObjectId(candidateAssociationId) ? candidateAssociationId : undefined }],
      isRevealed: true,
    }).lean<any>();
    if (!match) {
      throw Object.assign(new Error('Result must be unlocked before updating recruitment status.'), { statusCode: 402 });
    }
    publicCandidateId = String(match.candidateId);
  } else if (sourceType === 'job_application') {
    const appDoc = await JobApplication.findOne({ _id: candidateAssociationId, requirementId }).lean<any>();
    if (!appDoc) {
      throw Object.assign(new Error('Job application not found under this requirement.'), { statusCode: 404 });
    }
    publicCandidateId = String(appDoc.candidateId);
  } else if (sourceType === 'private_cv' || sourceType === 'mailer_attachment') {
    const priv = await PrivateAgencyCandidate.findOne({ _id: candidateAssociationId, agencyId }).lean<any>();
    if (!priv) {
      throw Object.assign(new Error('Private candidate record not found.'), { statusCode: 404 });
    }
    // Check if an unlocked ResultGrant exists OR legacy direct private pool access
    const hasRunGrants = await ResultGrant.exists({ agencyId, requirementId });
    if (hasRunGrants) {
      const granted = await ResultGrant.exists({ agencyId, requirementId, subjectId: String(priv._id) });
      if (!granted) {
        throw Object.assign(new Error('Result must be unlocked before updating recruitment status.'), { statusCode: 402 });
      }
    }
  }

  const eventKey =
    params.idempotencyKey ||
    crypto
      .createHash('sha256')
      .update(`${agencyId}:${requirementId}:${candidateAssociationId}:${targetDef.code}:${Date.now()}:${crypto.randomUUID()}`)
      .digest('hex');

  const result = await runWithOptionalTransaction(async (session) => {
    const existing = await CandidatePipelineState.findOne({
      agencyId,
      requirementId,
      candidateAssociationId,
    }).session(session || null);

    const previousStatusCode = existing?.currentStatusCode;

    const updateDoc: any = {
      agencyId,
      requirementId,
      clientId: requirement.clientId || undefined,
      candidateAssociationId,
      candidateId: publicCandidateId,
      sourceType,
      currentStatusCode: targetDef.code,
      semanticCategory: targetDef.semanticCategory as SemanticCategory,
      assignedRecruiterId: requirement.createdById || actorUserId,
      updatedBy: actorUserId,
    };

    if (params.reason !== undefined) updateDoc.rejectionReason = params.reason;
    if (params.notes !== undefined) updateDoc.internalNotes = params.notes;
    if (params.candidateVisibleNote !== undefined) updateDoc.candidateVisibleNote = params.candidateVisibleNote;
    if (params.interviewDate) updateDoc.interviewDate = new Date(params.interviewDate);
    if (params.interviewRound !== undefined) updateDoc.interviewRound = params.interviewRound;
    if (params.interviewFeedback !== undefined) updateDoc.interviewFeedback = params.interviewFeedback;
    if (params.offerDate) updateDoc.offerDate = new Date(params.offerDate);
    if (typeof params.offeredCtcRupees === 'number') updateDoc.offeredCtcRupees = params.offeredCtcRupees;
    if (params.expectedJoiningDate) updateDoc.expectedJoiningDate = new Date(params.expectedJoiningDate);
    if (params.actualJoiningDate) updateDoc.actualJoiningDate = new Date(params.actualJoiningDate);

    const state = await CandidatePipelineState.findOneAndUpdate(
      { agencyId, requirementId, candidateAssociationId },
      { $set: updateDoc },
      { upsert: true, returnDocument: 'after', session }
    );

    const event = await OutcomeEvent.create(
      [
        {
          eventKey,
          agencyId,
          requirementId,
          clientId: requirement.clientId || undefined,
          candidateAssociationId,
          candidateId: publicCandidateId,
          sourceType,
          previousStatusCode,
          newStatusCode: targetDef.code,
          semanticCategory: targetDef.semanticCategory,
          changedBy: actorUserId,
          reason: params.reason,
          notes: params.notes,
          metadata: {
            interviewDate: params.interviewDate,
            interviewRound: params.interviewRound,
            offeredCtcRupees: params.offeredCtcRupees,
            actualJoiningDate: params.actualJoiningDate,
          },
          configVersion: targetDef.version || 1,
          occurredAt: new Date(),
        },
      ],
      { session }
    );

    return { state, event: event[0], targetDef };
  });

  // Trigger atomic global confirmation ONLY on genuine shortlist semantic event
  if (
    (targetDef.semanticCategory === 'shortlisted' || targetDef.triggerCandidateConfirmation) &&
    publicCandidateId
  ) {
    await triggerShortlistConfirmation({
      candidateId: publicCandidateId,
      agencyId,
      requirementId,
      sourceType: sourceType === 'job_application' ? 'job_application' : 'talent_search',
    }).catch(() => {});
  }

  // Update agency placement fee tracking (potential on offer, earned only on milestone)
  if (
    ['offered', 'offer_accepted', 'joined'].includes(targetDef.semanticCategory) &&
    requirement.clientId
  ) {
    await syncPlacementInvoiceForPipeline({
      agencyId,
      clientId: String(requirement.clientId),
      requirementId,
      candidateAssociationId,
      semanticCategory: targetDef.semanticCategory,
      offeredCtcRupees: params.offeredCtcRupees ?? result.state.offeredCtcRupees ?? 0,
    }).catch(() => {});
  }

  return result;
}

async function syncPlacementInvoiceForPipeline(params: {
  agencyId: string;
  clientId: string;
  requirementId: string;
  candidateAssociationId: string;
  semanticCategory: SemanticCategory;
  offeredCtcRupees: number;
}) {
  const agreement = await FeeAgreement.findOne({
    agencyId: params.agencyId,
    clientId: params.clientId,
    isActive: true,
    $or: [{ requirementId: params.requirementId }, { requirementId: null }, { requirementId: { $exists: false } }],
  })
    .sort({ requirementId: -1 })
    .lean<any>();

  if (!agreement) return;

  const potential =
    agreement.feeType === 'percentage'
      ? Math.round(((params.offeredCtcRupees || 0) * Number(agreement.percentageRate || 0)) / 100)
      : Number(agreement.fixedAmountRupees || 0);

  const milestoneReached =
    (agreement.billingMilestone === 'offer_accepted' && ['offer_accepted', 'joined'].includes(params.semanticCategory)) ||
    (agreement.billingMilestone === 'onboarded' && params.semanticCategory === 'joined');

  const invNum = `AGY-${params.requirementId.slice(-6)}-${params.candidateAssociationId.slice(-6)}`.toUpperCase();

  await AgencyInvoice.findOneAndUpdate(
    { agencyId: params.agencyId, invoiceNumber: invNum },
    {
      $set: {
        clientId: params.clientId,
        requirementId: params.requirementId,
        candidateAssociationId: params.candidateAssociationId,
        offeredCtcRupees: params.offeredCtcRupees || 0,
        potentialFeeRupees: potential,
        ...(milestoneReached ? { earnedFeeRupees: potential, status: 'earned' } : {}),
      },
      $setOnInsert: {
        ...(milestoneReached ? {} : { status: 'potential', earnedFeeRupees: 0 }),
        invoicedAmountRupees: 0,
        collectedAmountRupees: 0,
      },
    },
    { upsert: true }
  );
}

export async function getPipelineDashboard(
  agencyId: string,
  filters: {
    clientId?: string;
    requirementId?: string;
    recruiterId?: string;
    sourceType?: string;
    statusCode?: string;
    startDate?: string;
    endDate?: string;
  } = {}
) {
  const statuses = await getEffectiveStatusesForAgency(agencyId);
  const query: any = { agencyId };
  if (filters.clientId) query.clientId = filters.clientId;
  if (filters.requirementId) query.requirementId = filters.requirementId;
  if (filters.recruiterId) query.assignedRecruiterId = filters.recruiterId;
  if (filters.sourceType) query.sourceType = filters.sourceType;
  if (filters.statusCode) query.currentStatusCode = filters.statusCode;
  if (filters.startDate || filters.endDate) {
    query.updatedAt = {};
    if (filters.startDate) query.updatedAt.$gte = new Date(filters.startDate);
    if (filters.endDate) query.updatedAt.$lte = new Date(filters.endDate);
  }

  const states = await CandidatePipelineState.find(query).sort({ updatedAt: -1 }).lean<any[]>();

  const countsByCode: Record<string, number> = {};
  const countsBySemantic: Record<string, number> = {};
  for (const s of states) {
    countsByCode[s.currentStatusCode] = (countsByCode[s.currentStatusCode] || 0) + 1;
    countsBySemantic[s.semanticCategory] = (countsBySemantic[s.semanticCategory] || 0) + 1;
  }

  const eventQuery: any = { agencyId };
  if (filters.clientId) eventQuery.clientId = filters.clientId;
  if (filters.requirementId) eventQuery.requirementId = filters.requirementId;
  if (filters.recruiterId) eventQuery.changedBy = filters.recruiterId;
  if (filters.startDate || filters.endDate) {
    eventQuery.occurredAt = {};
    if (filters.startDate) eventQuery.occurredAt.$gte = new Date(filters.startDate);
    if (filters.endDate) eventQuery.occurredAt.$lte = new Date(filters.endDate);
  }
  const historicalEventsCount = await OutcomeEvent.countDocuments(eventQuery);

  return {
    statuses: statuses.filter((s) => s.showOnDashboard),
    allStatuses: statuses,
    totalCandidates: states.length,
    countsByCode,
    countsBySemantic,
    historicalEventsCount,
    records: states,
  };
}

export async function getSanitizedCandidateStatuses(candidateId: string) {
  const states = await CandidatePipelineState.find({ candidateId })
    .populate('requirementId', 'title location')
    .sort({ updatedAt: -1 })
    .lean<any[]>();

  return states.map((s) => ({
    requirementId: s.requirementId?._id || s.requirementId,
    requirementTitle: s.requirementId?.title || 'Job Opportunity',
    currentStatusCode: s.currentStatusCode,
    semanticCategory: s.semanticCategory,
    candidateVisibleNote: s.candidateVisibleNote || null,
    interviewDate: s.interviewDate || null,
    interviewRound: s.interviewRound || null,
    updatedAt: s.updatedAt,
    // Strictly omit internalNotes and confidential rejectionReason
  }));
}

export { PipelineTemplate };
