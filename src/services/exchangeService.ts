import mongoose from 'mongoose';
import { Agency } from '../models/Agency.js';
import { Client } from '../models/Client.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { SystemSettings } from '../models/SystemSettings.js';
import {
  ExchangeCollaborationWorkspace,
  ExchangeDispute,
  ExchangeMessage,
  ExchangePlanId,
  ExchangeRequest,
  ExchangeRequirement,
  ExchangeRevenueSplit,
  ExchangeSubmission,
  ExchangeSubscription,
} from '../models/Exchange.js';
import { BillingService } from './billingService.js';

export class ExchangeError extends Error {
  statusCode: number;
  code: string;
  constructor(message: string, statusCode = 400, code = 'EXCHANGE_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const DEFAULT_EXCHANGE_PLANS: Record<
  ExchangePlanId,
  { name: string; monthlyPriceRupees: number; outgoingRequestsLimit: number; gstRatePercent: number; enabled: boolean }
> = {
  exchange_starter: {
    name: 'Exchange Starter',
    monthlyPriceRupees: 499,
    outgoingRequestsLimit: 5,
    gstRatePercent: 18,
    enabled: true,
  },
  exchange_pro: {
    name: 'Exchange Pro',
    monthlyPriceRupees: 999,
    outgoingRequestsLimit: 25,
    gstRatePercent: 18,
    enabled: true,
  },
  exchange_business: {
    name: 'Exchange Business',
    monthlyPriceRupees: 2499,
    outgoingRequestsLimit: 100,
    gstRatePercent: 18,
    enabled: true,
  },
};

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const PHONE_RE = /(\+?\d[\d\s\-()]{7,}\d)/g;
const URL_RE = /(https?:\/\/[^\s]+|www\.[^\s]+|\b[a-z0-9-]+\.(com|in|co\.in|io|org|net|ai)\b)/gi;
const CONFIDENTIAL_MARKER_RE = /\b(confidential\s+client|strictly\s+confidential|nda\s+protected|stealth\s+startup)\b/i;

export function sanitizeForExchange(
  rawText: string,
  clientNames: string[] = []
): { sanitized: string; strippedCount: number; hasConfidentialMarker: boolean } {
  let text = String(rawText || '').trim();
  let strippedCount = 0;

  const replaceWithCount = (re: RegExp, replacement: string) => {
    text = text.replace(re, () => {
      strippedCount += 1;
      return replacement;
    });
  };

  replaceWithCount(EMAIL_RE, '[redacted-email]');
  replaceWithCount(PHONE_RE, '[redacted-phone]');
  replaceWithCount(URL_RE, '[redacted-domain]');

  for (const name of clientNames) {
    const clean = name.trim();
    if (clean.length < 2) continue;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${escaped}\\b`, 'gi');
    replaceWithCount(re, '[Confidential Client]');
  }

  const hasConfidentialMarker = CONFIDENTIAL_MARKER_RE.test(rawText || '');
  return { sanitized: text, strippedCount, hasConfidentialMarker };
}

export class ExchangeService {
  static async getWorkezzy3Config() {
    const settings = await SystemSettings.findOne().lean<any>();
    const w3 = settings?.workezzy3 || {};
    const plans = {
      exchange_starter: { ...DEFAULT_EXCHANGE_PLANS.exchange_starter, ...(w3.exchangePlans?.exchange_starter || {}) },
      exchange_pro: { ...DEFAULT_EXCHANGE_PLANS.exchange_pro, ...(w3.exchangePlans?.exchange_pro || {}) },
      exchange_business: { ...DEFAULT_EXCHANGE_PLANS.exchange_business, ...(w3.exchangePlans?.exchange_business || {}) },
    };
    return {
      flags: {
        exchangeEnabled: Boolean(w3.exchangeEnabled),
        exchangeDiscoveryEnabled: Boolean(w3.exchangeDiscoveryEnabled),
        exchangeRequestsEnabled: Boolean(w3.exchangeRequestsEnabled),
        exchangeMessagingEnabled: Boolean(w3.exchangeMessagingEnabled),
        exchangeAutoShareEnabled: Boolean(w3.exchangeAutoShareEnabled),
        exchangeCommissionsEnabled: Boolean(w3.exchangeCommissionsEnabled),
        exchangeSuccessFeesEnabled: Boolean(w3.exchangeSuccessFeesEnabled),
      },
      plans,
      settings: {
        requestExpiryHours: Number(w3.exchangeSettings?.requestExpiryHours || 72),
        billingIntervalDays: Number(w3.exchangeSettings?.billingIntervalDays || 30),
        allowAnonymousClientOnly: w3.exchangeSettings?.allowAnonymousClientOnly !== false,
      },
    };
  }

  static async assertExchangeEnabled() {
    const cfg = await this.getWorkezzy3Config();
    if (!cfg.flags.exchangeEnabled) {
      throw new ExchangeError('Workezzy Exchange is currently disabled by platform administration.', 503, 'EXCHANGE_DISABLED');
    }
    return cfg;
  }

  static async assertActiveVerifiedSubscriber(agencyId: string) {
    const agency = await Agency.findById(agencyId).lean<any>();
    if (!agency) {
      throw new ExchangeError('Agency not found.', 404, 'AGENCY_NOT_FOUND');
    }
    const isVerified = agency.isVerified === true || agency.verificationStatus === 'verified';
    if (!isVerified) {
      throw new ExchangeError('Only verified agencies may participate in Workezzy Exchange.', 403, 'AGENCY_NOT_VERIFIED');
    }
    const now = new Date();
    const sub = await ExchangeSubscription.findOne({
      agencyId: new mongoose.Types.ObjectId(agencyId),
      status: 'active',
      optedIn: true,
      billingPeriodEnd: { $gt: now },
    }).sort({ billingPeriodEnd: -1 });
    if (!sub) {
      throw new ExchangeError(
        'Active Workezzy Exchange subscription is required. Non-subscribers cannot access Exchange discovery or requests.',
        402,
        'EXCHANGE_SUBSCRIPTION_REQUIRED'
      );
    }
    return { agency, subscription: sub };
  }

  static async activateSubscription(
    agencyId: string,
    plan: ExchangePlanId,
    paymentId: string,
    orderId: string,
    session?: mongoose.ClientSession | null
  ) {
    const existingByPayment = paymentId
      ? await ExchangeSubscription.findOne({ paymentId }).session(session || null)
      : null;
    if (existingByPayment) return existingByPayment;

    const cfg = await this.getWorkezzy3Config();
    const spec = cfg.plans[plan];
    if (!spec) throw new ExchangeError(`Invalid Exchange plan: ${plan}`, 400, 'INVALID_EXCHANGE_PLAN');

    const bill = BillingService.calculateGST(spec.monthlyPriceRupees, spec.gstRatePercent);
    const now = new Date();
    const periodEnd = new Date(now.getTime() + cfg.settings.billingIntervalDays * 86400000);

    await ExchangeSubscription.updateMany(
      { agencyId: new mongoose.Types.ObjectId(agencyId), status: 'active' },
      { $set: { status: 'expired' } },
      session ? { session } : undefined
    );

    const [created] = await ExchangeSubscription.create(
      [
        {
          agencyId: new mongoose.Types.ObjectId(agencyId),
          plan,
          status: 'active',
          optedIn: true,
          monthlyPriceRupees: bill.basePriceRupees,
          gstAmountRupees: bill.gstAmountRupees,
          totalAmountRupees: bill.totalAmountRupees,
          outgoingRequestsLimit: spec.outgoingRequestsLimit,
          outgoingRequestsUsed: 0,
          outgoingRequestsReserved: 0,
          billingPeriodStart: now,
          billingPeriodEnd: periodEnd,
          paymentId,
          orderId,
        },
      ],
      session ? { session } : undefined
    );
    return created;
  }

  static async reserveOutgoingAllowance(agencyId: string, session?: mongoose.ClientSession | null) {
    const now = new Date();
    const updated = await ExchangeSubscription.findOneAndUpdate(
      {
        agencyId: new mongoose.Types.ObjectId(agencyId),
        status: 'active',
        optedIn: true,
        billingPeriodEnd: { $gt: now },
        $expr: {
          $lt: [{ $add: ['$outgoingRequestsUsed', '$outgoingRequestsReserved'] }, '$outgoingRequestsLimit'],
        },
      },
      { $inc: { outgoingRequestsReserved: 1 } },
      { returnDocument: 'after', sort: { billingPeriodEnd: -1 }, session: session || undefined }
    );
    if (!updated) {
      throw new ExchangeError(
        'Monthly outgoing Exchange request allowance exhausted or subscription inactive.',
        429,
        'EXCHANGE_ALLOWANCE_EXHAUSTED'
      );
    }
    return updated;
  }

  static async releaseOutgoingAllowance(subscriptionId: mongoose.Types.ObjectId | string, session?: mongoose.ClientSession | null) {
    return ExchangeSubscription.findOneAndUpdate(
      { _id: subscriptionId, outgoingRequestsReserved: { $gt: 0 } },
      { $inc: { outgoingRequestsReserved: -1 } },
      { returnDocument: 'after', session: session || undefined }
    );
  }

  static async consumeReservedAllowance(subscriptionId: mongoose.Types.ObjectId | string, session?: mongoose.ClientSession | null) {
    return ExchangeSubscription.findOneAndUpdate(
      { _id: subscriptionId, outgoingRequestsReserved: { $gt: 0 } },
      { $inc: { outgoingRequestsReserved: -1, outgoingRequestsUsed: 1 } },
      { returnDocument: 'after', session: session || undefined }
    );
  }

  static async publishRequirement(
    agencyId: string,
    sourceRequirementId: string,
    options?: { proposedOwnerSplitPercent?: number; proposedPartnerSplitPercent?: number; compensationBand?: string }
  ) {
    await this.assertExchangeEnabled();
    await this.assertActiveVerifiedSubscriber(agencyId);

    const reqDoc = await JobRequirement.findOne({ _id: sourceRequirementId, agencyId }).lean<any>();
    if (!reqDoc) throw new ExchangeError('Requirement not found for this agency.', 404, 'REQUIREMENT_NOT_FOUND');

    const clientDoc = reqDoc.clientId ? await Client.findById(reqDoc.clientId).lean<any>() : null;
    const rawNames = [
      clientDoc?.clientName,
      clientDoc?.name,
      clientDoc?.companyName,
      reqDoc.clientName,
      reqDoc.companyName,
    ].filter((v): v is string => typeof v === 'string' && v.trim().length > 1);
    const genericTokens = new Set(['corp', 'ltd', 'inc', 'pvt', 'limited', 'solutions', 'technologies', 'services', 'india']);
    const clientNames = Array.from(
      new Set([
        ...rawNames,
        ...rawNames.flatMap((n) =>
          n
            .split(/\s+/)
            .map((t) => t.trim())
            .filter((t) => t.length >= 4 && !genericTokens.has(t.toLowerCase()))
        ),
      ])
    );

    const titleSan = sanitizeForExchange(reqDoc.title || reqDoc.designation || 'Specialist Role', clientNames);
    const summaryRaw = reqDoc.summary || reqDoc.description || `${titleSan.sanitized} hiring mandate`;
    const summarySan = sanitizeForExchange(summaryRaw, clientNames);

    if (summarySan.hasConfidentialMarker && summarySan.strippedCount === 0 && clientNames.length > 0) {
      throw new ExchangeError(
        'Confidential client requirement cannot be auto-published without full client anonymization.',
        422,
        'CONFIDENTIAL_CLIENT_BLOCKED'
      );
    }

    const ownerSplit = Number(options?.proposedOwnerSplitPercent ?? 50);
    const partnerSplit = Number(options?.proposedPartnerSplitPercent ?? 100 - ownerSplit);
    if (ownerSplit + partnerSplit !== 100 || ownerSplit < 10 || partnerSplit < 10) {
      throw new ExchangeError('Split percentages must sum to 100 and each side must be at least 10%.', 400, 'INVALID_SPLIT');
    }

    const requiredSkills: string[] = Array.isArray(reqDoc.mandatorySkills) && reqDoc.mandatorySkills.length > 0
      ? reqDoc.mandatorySkills
      : Array.isArray(reqDoc.skills)
        ? reqDoc.skills.slice(0, 8)
        : [];
    const preferredSkills: string[] = Array.isArray(reqDoc.preferredSkills) ? reqDoc.preferredSkills : [];

    return ExchangeRequirement.findOneAndUpdate(
      { sourceRequirementId: reqDoc._id },
      {
        $set: {
          ownerAgencyId: new mongoose.Types.ObjectId(agencyId),
          sanitizedTitle: titleSan.sanitized,
          requiredSkills,
          preferredSkills,
          experienceMin: Number(reqDoc.minExperienceYears ?? 0),
          experienceMax: Number(reqDoc.maxExperienceYears ?? 15),
          location: reqDoc.location || 'Flexible',
          workMode: reqDoc.workMode || 'hybrid',
          noticePeriodDays: reqDoc.noticePeriodDays,
          compensationBand: options?.compensationBand || reqDoc.salaryBand || 'Market Competitive',
          anonymizedClientSummary: summarySan.sanitized.slice(0, 600),
          proposedOwnerSplitPercent: ownerSplit,
          proposedPartnerSplitPercent: partnerSplit,
          status: 'open',
          confidentialityCheckedAt: new Date(),
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
  }

  static async discoverRequirements(agencyId: string) {
    const cfg = await this.assertExchangeEnabled();
    if (!cfg.flags.exchangeDiscoveryEnabled) {
      throw new ExchangeError('Exchange discovery is currently disabled.', 503, 'EXCHANGE_DISCOVERY_DISABLED');
    }
    await this.assertActiveVerifiedSubscriber(agencyId);

    return ExchangeRequirement.find({
      status: 'open',
      ownerAgencyId: { $ne: new mongoose.Types.ObjectId(agencyId) },
    })
      .select('-__v')
      .sort({ updatedAt: -1 })
      .limit(50)
      .lean();
  }

  static async sendRequest(
    initiatorAgencyId: string,
    exchangeRequirementId: string,
    payload: { ownerSplitPercent?: number; partnerSplitPercent?: number; notes?: string; direction?: 'supply_to_demand' | 'demand_to_supply' }
  ) {
    const cfg = await this.assertExchangeEnabled();
    if (!cfg.flags.exchangeRequestsEnabled) {
      throw new ExchangeError('Exchange requests are currently disabled.', 503, 'EXCHANGE_REQUESTS_DISABLED');
    }

    await this.assertActiveVerifiedSubscriber(initiatorAgencyId);
    const exReq = await ExchangeRequirement.findById(exchangeRequirementId).lean<any>();
    if (!exReq || exReq.status !== 'open') {
      throw new ExchangeError('Exchange requirement not available.', 404, 'EXCHANGE_REQUIREMENT_NOT_FOUND');
    }
    if (exReq.ownerAgencyId.toString() === initiatorAgencyId) {
      throw new ExchangeError('Cannot send an Exchange request to your own agency.', 400, 'SELF_REQUEST_NOT_ALLOWED');
    }

    await this.assertActiveVerifiedSubscriber(exReq.ownerAgencyId.toString());

    const ownerSplit = Number(payload.ownerSplitPercent ?? exReq.proposedOwnerSplitPercent ?? 50);
    const partnerSplit = Number(payload.partnerSplitPercent ?? exReq.proposedPartnerSplitPercent ?? 100 - ownerSplit);
    if (ownerSplit + partnerSplit !== 100 || ownerSplit < 10 || partnerSplit < 10) {
      throw new ExchangeError('Split percentages must sum to 100 and be at least 10% each.', 400, 'INVALID_SPLIT');
    }

    const reservedSub = await this.reserveOutgoingAllowance(initiatorAgencyId);
    try {
      const expiresAt = new Date(Date.now() + cfg.settings.requestExpiryHours * 3600000);
      const reqDoc = await ExchangeRequest.create({
        exchangeRequirementId: exReq._id,
        ownerAgencyId: exReq.ownerAgencyId,
        partnerAgencyId: new mongoose.Types.ObjectId(initiatorAgencyId),
        initiatorAgencyId: new mongoose.Types.ObjectId(initiatorAgencyId),
        direction: payload.direction || 'supply_to_demand',
        status: 'pending',
        reservedFromSubscriptionId: reservedSub._id,
        allowanceReleased: false,
        expiresAt,
        currentVersion: 1,
        negotiationVersions: [
          {
            version: 1,
            proposedByAgencyId: new mongoose.Types.ObjectId(initiatorAgencyId),
            ownerSplitPercent: ownerSplit,
            partnerSplitPercent: partnerSplit,
            notes: payload.notes,
            createdAt: new Date(),
          },
        ],
      });
      return reqDoc;
    } catch (err) {
      await this.releaseOutgoingAllowance(reservedSub._id);
      throw err;
    }
  }

  static async respondToRequest(
    agencyId: string,
    requestId: string,
    action: 'accept' | 'counter' | 'decline',
    payload?: { ownerSplitPercent?: number; partnerSplitPercent?: number; notes?: string }
  ) {
    await this.assertExchangeEnabled();
    await this.assertActiveVerifiedSubscriber(agencyId);

    const reqDoc = await ExchangeRequest.findById(requestId);
    if (!reqDoc) throw new ExchangeError('Exchange request not found.', 404, 'EXCHANGE_REQUEST_NOT_FOUND');

    const isOwner = reqDoc.ownerAgencyId.toString() === agencyId;
    const isPartner = reqDoc.partnerAgencyId.toString() === agencyId;
    if (!isOwner && !isPartner) {
      throw new ExchangeError('Forbidden: not a participant in this Exchange request.', 403, 'FORBIDDEN');
    }

    if (!['pending', 'countered'].includes(reqDoc.status)) {
      throw new ExchangeError(`Cannot ${action} a request with status ${reqDoc.status}.`, 409, 'INVALID_STATE');
    }

    if (reqDoc.expiresAt.getTime() <= Date.now()) {
      reqDoc.status = 'expired';
      if (!reqDoc.allowanceReleased) {
        await this.releaseOutgoingAllowance(reqDoc.reservedFromSubscriptionId);
        reqDoc.allowanceReleased = true;
      }
      await reqDoc.save();
      throw new ExchangeError('Exchange request has expired (>72h); reserved allowance released.', 410, 'REQUEST_EXPIRED');
    }

    if (action === 'decline') {
      reqDoc.status = 'declined';
      if (!reqDoc.allowanceReleased) {
        await this.releaseOutgoingAllowance(reqDoc.reservedFromSubscriptionId);
        reqDoc.allowanceReleased = true;
      }
      await reqDoc.save();
      return { request: reqDoc };
    }

    if (action === 'counter') {
      const ownerSplit = Number(payload?.ownerSplitPercent);
      const partnerSplit = Number(payload?.partnerSplitPercent ?? 100 - ownerSplit);
      if (!Number.isFinite(ownerSplit) || ownerSplit + partnerSplit !== 100 || ownerSplit < 10 || partnerSplit < 10) {
        throw new ExchangeError('Counter-offer splits must sum to 100 and be at least 10% each.', 400, 'INVALID_SPLIT');
      }
      const nextVersion = reqDoc.currentVersion + 1;
      reqDoc.currentVersion = nextVersion;
      reqDoc.status = 'countered';
      reqDoc.negotiationVersions.push({
        version: nextVersion,
        proposedByAgencyId: new mongoose.Types.ObjectId(agencyId),
        ownerSplitPercent: ownerSplit,
        partnerSplitPercent: partnerSplit,
        notes: payload?.notes,
        createdAt: new Date(),
      });
      await reqDoc.save();
      return { request: reqDoc };
    }

    // accept
    const latest = reqDoc.negotiationVersions[reqDoc.negotiationVersions.length - 1];
    await this.consumeReservedAllowance(reqDoc.reservedFromSubscriptionId);
    reqDoc.status = 'accepted';
    reqDoc.acceptedTerms = {
      version: latest.version,
      ownerSplitPercent: latest.ownerSplitPercent,
      partnerSplitPercent: latest.partnerSplitPercent,
      acceptedAt: new Date(),
    };
    await reqDoc.save();

    const workspace = await ExchangeCollaborationWorkspace.findOneAndUpdate(
      { exchangeRequestId: reqDoc._id },
      {
        $setOnInsert: {
          exchangeRequestId: reqDoc._id,
          exchangeRequirementId: reqDoc.exchangeRequirementId,
          ownerAgencyId: reqDoc.ownerAgencyId,
          partnerAgencyId: reqDoc.partnerAgencyId,
          agreedOwnerSplitPercent: latest.ownerSplitPercent,
          agreedPartnerSplitPercent: latest.partnerSplitPercent,
          status: 'active',
        },
      },
      { upsert: true, returnDocument: 'after' }
    );

    return { request: reqDoc, workspace };
  }

  static async expireStaleRequests() {
    const now = new Date();
    const stale = await ExchangeRequest.find({
      status: { $in: ['pending', 'countered'] },
      expiresAt: { $lte: now },
    });
    let releasedCount = 0;
    for (const reqDoc of stale) {
      reqDoc.status = 'expired';
      if (!reqDoc.allowanceReleased) {
        await this.releaseOutgoingAllowance(reqDoc.reservedFromSubscriptionId);
        reqDoc.allowanceReleased = true;
        releasedCount += 1;
      }
      await reqDoc.save();
    }
    return { expiredCount: stale.length, releasedCount };
  }

  static async postMessage(workspaceId: string, agencyId: string, userId: string, body: string) {
    const cfg = await this.assertExchangeEnabled();
    if (!cfg.flags.exchangeMessagingEnabled) {
      throw new ExchangeError('Exchange messaging is currently disabled.', 503, 'EXCHANGE_MESSAGING_DISABLED');
    }
    const ws = await ExchangeCollaborationWorkspace.findById(workspaceId).lean<any>();
    if (!ws || ![ws.ownerAgencyId.toString(), ws.partnerAgencyId.toString()].includes(agencyId)) {
      throw new ExchangeError('Workspace not found or access denied.', 403, 'FORBIDDEN');
    }
    const { sanitized } = sanitizeForExchange(body);
    return ExchangeMessage.create({
      workspaceId: ws._id,
      senderAgencyId: new mongoose.Types.ObjectId(agencyId),
      senderUserId: new mongoose.Types.ObjectId(userId),
      body: sanitized,
    });
  }

  static async recordPlacementAndSplit(
    workspaceId: string,
    agencyId: string,
    submissionId: string,
    grossFeePaise: number
  ) {
    const cfg = await this.assertExchangeEnabled();
    const ws = await ExchangeCollaborationWorkspace.findById(workspaceId).lean<any>();
    if (!ws || ![ws.ownerAgencyId.toString(), ws.partnerAgencyId.toString()].includes(agencyId)) {
      throw new ExchangeError('Workspace not found or access denied.', 403, 'FORBIDDEN');
    }
    if (!Number.isInteger(grossFeePaise) || grossFeePaise <= 0) {
      throw new ExchangeError('grossFeePaise must be a positive integer in paise.', 400, 'INVALID_FEE_PAISE');
    }
    const sub = await ExchangeSubmission.findOneAndUpdate(
      { _id: submissionId, workspaceId: ws._id },
      { $set: { stage: 'placed', placementFeePaise: grossFeePaise, placedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (!sub) throw new ExchangeError('Submission not found in workspace.', 404, 'SUBMISSION_NOT_FOUND');

    const ownerSharePaise = Math.round((grossFeePaise * ws.agreedOwnerSplitPercent) / 100);
    const partnerSharePaise = grossFeePaise - ownerSharePaise;
    const workezzySuccessFeePaise = cfg.flags.exchangeSuccessFeesEnabled ? Math.round(grossFeePaise * 0.05) : 0;

    const split = await ExchangeRevenueSplit.findOneAndUpdate(
      { submissionId: sub._id },
      {
        $setOnInsert: {
          workspaceId: ws._id,
          submissionId: sub._id,
          ownerAgencyId: ws.ownerAgencyId,
          partnerAgencyId: ws.partnerAgencyId,
          grossFeePaise,
          ownerSharePaise,
          partnerSharePaise,
          workezzySuccessFeePaise,
          status: 'recorded',
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
    return { submission: sub, split };
  }

  static async raiseDispute(workspaceId: string, agencyId: string, reason: string) {
    await this.assertExchangeEnabled();
    const ws = await ExchangeCollaborationWorkspace.findById(workspaceId);
    if (!ws || ![ws.ownerAgencyId.toString(), ws.partnerAgencyId.toString()].includes(agencyId)) {
      throw new ExchangeError('Workspace not found or access denied.', 403, 'FORBIDDEN');
    }
    ws.status = 'disputed';
    await ws.save();
    return ExchangeDispute.create({
      workspaceId: ws._id,
      raisedByAgencyId: new mongoose.Types.ObjectId(agencyId),
      reason: reason.trim().slice(0, 2000),
      status: 'open',
    });
  }
}
