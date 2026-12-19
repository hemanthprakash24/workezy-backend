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
} from '../models/AgencyIntelligence.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { Client } from '../models/Client.js';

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

  const states = await CandidatePipelineState.find(stateQuery).lean<any[]>();
  const eventQuery: any = { agencyId };
  if (filters.clientId) eventQuery.clientId = filters.clientId;
  if (filters.requirementId) eventQuery.requirementId = filters.requirementId;
  if (filters.startDate || filters.endDate) {
    eventQuery.occurredAt = {};
    if (filters.startDate) eventQuery.occurredAt.$gte = new Date(filters.startDate);
    if (filters.endDate) eventQuery.occurredAt.$lte = new Date(filters.endDate);
  }
  const events = await OutcomeEvent.find(eventQuery).lean<any[]>();

  // Deduplicate by distinct (requirementId, candidateAssociationId)
  const distinctKeys = new Map<string, Set<string>>();
  for (const ev of events) {
    const pairKey = `${ev.requirementId}:${ev.candidateAssociationId}`;
    const set = distinctKeys.get(pairKey) || new Set<string>();
    set.add(ev.semanticCategory);
    distinctKeys.set(pairKey, set);
  }

  const totalAssociations = Math.max(distinctKeys.size, states.length);
  let shortlisted = 0;
  let interviewed = 0;
  let offered = 0;
  let joined = 0;
  for (const cats of distinctKeys.values()) {
    if (cats.has('shortlisted') || cats.has('submitted')) shortlisted++;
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
  for (const ev of events) {
    if (ev.semanticCategory === 'rejected' && ev.reason) {
      rejectionReasons[ev.reason] = (rejectionReasons[ev.reason] || 0) + 1;
    }
  }

  return {
    totalDistinctAssociations: totalAssociations,
    funnel: { shortlisted, interviewed, offered, joined },
    conversionRates: {
      screeningToShortlist: totalAssociations > 0 ? Math.round((shortlisted / totalAssociations) * 100) : 0,
      shortlistToInterview: shortlisted > 0 ? Math.round((interviewed / shortlisted) * 100) : 0,
      interviewToOffer: interviewed > 0 ? Math.round((offered / interviewed) * 100) : 0,
      offerToJoining: offered > 0 ? Math.round((joined / offered) * 100) : 0,
    },
    sourceEffectiveness: bySource,
    rejectionReasons,
  };
}

export async function computeClientHiringDna(agencyId: string, clientId: string) {
  const client = await Client.findOne({ _id: clientId, agencyId }).lean<any>();
  if (!client) throw Object.assign(new Error('Client not found.'), { statusCode: 404 });

  const reqs = await JobRequirement.find({ agencyId, clientId }).lean<any[]>();
  const reqIds = reqs.map((r) => r._id);
  const [skills, states] = await Promise.all([
    reqIds.length ? JobRequirementSkill.find({ requirementId: { $in: reqIds } }).lean<any[]>() : Promise.resolve([]),
    CandidatePipelineState.find({ agencyId, clientId }).lean<any[]>(),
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

  const dna = await ClientHiringDna.findOneAndUpdate(
    { agencyId, clientId },
    {
      $set: {
        suggestedRules: suggestions,
        preferredInterviewRounds: rounds,
        statsSnapshot: {
          requirementsCount: reqs.length,
          candidatesTracked: states.length,
          joinedCount: states.filter((s) => s.semanticCategory === 'joined').length,
        },
        lastComputedAt: new Date(),
      },
    },
    { upsert: true, new: true }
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
  const [invoices, agreements] = await Promise.all([
    AgencyInvoice.find({ agencyId }).lean<any[]>(),
    FeeAgreement.find({ agencyId, isActive: true }).lean<any[]>(),
  ]);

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
    agreementsCount: agreements.length,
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
