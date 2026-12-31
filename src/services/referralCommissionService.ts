import crypto from 'crypto';
import mongoose from 'mongoose';
import {
  Partner,
  CommissionRule,
  OrderReferralSnapshot,
  CommissionLedger,
  PayoutRequest,
  UnifiedPartnerType,
  UnifiedProduct,
  ICommissionRule,
  IAppliedRuleSnapshot,
} from '../models/Partner.js';
import { User } from '../models/User.js';
import { AuditLog } from '../models/AuditLog.js';
import { financialSession } from './financialTransaction.js';

function getOptionalSession() {
  try {
    return financialSession() || undefined;
  } catch {
    return undefined;
  }
}

const RESERVED_CODES = new Set([
  'ADMIN',
  'SUPERADMIN',
  'WORKEZZY',
  'WORKESSY',
  'CYBERTHAD',
  'HIRESMART',
  'AICHEIFS',
  'AICHIEFS',
  'SYSTEM',
  'TEST',
  'NULL',
  'UNDEFINED',
]);

export class ReferralError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string
  ) {
    super(message);
    this.name = 'ReferralError';
  }
}

export function normalizeReferralCode(code: unknown): string {
  return typeof code === 'string' ? code.trim().toUpperCase() : '';
}

export function validateCustomAliasFormat(alias: string): string {
  const normalized = normalizeReferralCode(alias);
  if (!/^[A-Z0-9][A-Z0-9_-]{3,23}$/.test(normalized)) {
    throw new ReferralError(
      400,
      'INVALID_ALIAS_FORMAT',
      'Referral code must be 4-24 characters using A-Z, 0-9, hyphen, or underscore, starting with a letter or digit.'
    );
  }
  if (RESERVED_CODES.has(normalized)) {
    throw new ReferralError(400, 'RESERVED_ALIAS', 'This referral code alias is reserved.');
  }
  return normalized;
}

export async function generateUniqueReferralCode(prefix = 'WZK'): Promise<string> {
  const cleanPrefix = prefix.replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 4) || 'WZK';
  for (let i = 0; i < 10; i++) {
    const candidate = `${cleanPrefix}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const exists = await Partner.exists({ referralCode: candidate });
    if (!exists) return candidate;
  }
  return `${cleanPrefix}${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}

export function buildProductReferralUrls(referralCode: string, origin = 'https://www.workezzy.co.in') {
  const encoded = encodeURIComponent(referralCode);
  return {
    general: `${origin}/?ref=${encoded}`,
    cyber_thad: `${origin}/cybershield?ref=${encoded}`,
    hiresmart: `${origin}/hiresmart?ref=${encoded}`,
    ai_chiefs: `${origin}/ai-chiefs?ref=${encoded}`,
  };
}

export interface ValidateReferralInput {
  referralCode?: string;
  product: UnifiedProduct;
  skuOrPlan?: string;
  buyerUserId?: string;
  buyerEmail?: string;
  buyerAgencyId?: string;
}

export interface ValidatedReferralResult {
  valid: true;
  partnerId: string;
  referralCode: string;
  partnerType: UnifiedPartnerType;
  channelType: 'partner_referral' | 'direct_salesperson';
  parentPartnerId?: string;
  displayLabel: string;
}

export async function validateReferralCodeForCheckout(
  input: ValidateReferralInput
): Promise<ValidatedReferralResult> {
  const code = normalizeReferralCode(input.referralCode);
  if (!code) {
    throw new ReferralError(400, 'REFERRAL_CODE_REQUIRED', 'Referral code is required.');
  }

  const partner = await Partner.findOne({ referralCode: code }).lean<any>();
  if (!partner) {
    throw new ReferralError(404, 'REFERRAL_CODE_NOT_FOUND', 'Referral code not found.');
  }
  if (partner.status !== 'approved') {
    throw new ReferralError(403, 'PARTNER_NOT_ACTIVE', 'This referral partner is not currently active.');
  }

  // Prevent self-referral by userId, email, or agency ownership
  if (input.buyerUserId && String(partner.userId) === String(input.buyerUserId)) {
    throw new ReferralError(400, 'SELF_REFERRAL_BLOCKED', 'Self-referrals are not permitted.');
  }

  const partnerUser = await User.findById(partner.userId).select('email agencyId').lean<any>();
  if (
    input.buyerEmail &&
    partnerUser?.email &&
    partnerUser.email.toLowerCase() === input.buyerEmail.trim().toLowerCase()
  ) {
    throw new ReferralError(400, 'SELF_REFERRAL_BLOCKED', 'Self-referrals are not permitted.');
  }
  if (
    input.buyerAgencyId &&
    partnerUser?.agencyId &&
    String(partnerUser.agencyId) === String(input.buyerAgencyId)
  ) {
    throw new ReferralError(400, 'SELF_REFERRAL_BLOCKED', 'Self-referrals within the same organization are not permitted.');
  }

  let approvedParentId: string | undefined;
  if (partner.parentPartnerId && partner.parentAssignmentStatus === 'approved') {
    const parent = await Partner.findById(partner.parentPartnerId).select('status').lean<any>();
    if (parent && parent.status === 'approved') {
      approvedParentId = String(parent._id);
    }
  }

  const channelType: 'partner_referral' | 'direct_salesperson' =
    partner.partnerType === 'direct_salesperson' ? 'direct_salesperson' : 'partner_referral';

  return {
    valid: true,
    partnerId: String(partner._id),
    referralCode: partner.referralCode,
    partnerType: partner.partnerType,
    channelType,
    parentPartnerId: approvedParentId,
    displayLabel: partner.organizationName || partner.referralCode,
  };
}

function selectBestRule(
  rules: ICommissionRule[],
  product: UnifiedProduct,
  skuOrPlan: string,
  partnerType: UnifiedPartnerType,
  channelType: 'partner_referral' | 'direct_salesperson',
  beneficiaryRole: 'primary' | 'parent_freelancer',
  isRenewal: boolean,
  now: Date
): ICommissionRule | null {
  const candidates = rules.filter((r) => {
    if (!r.isActive || !r.approved) return false;
    if (r.channelType !== channelType) return false;
    if (r.partnerType !== partnerType) return false;
    if (r.beneficiaryRole !== beneficiaryRole) return false;
    if (r.product !== product && r.product !== '*') return false;
    if (r.skuOrPlan !== skuOrPlan && r.skuOrPlan !== '*') return false;
    if (r.isRenewal !== null && r.isRenewal !== undefined && r.isRenewal !== isRenewal) return false;
    if (r.effectiveFrom && new Date(r.effectiveFrom).getTime() > now.getTime()) return false;
    if (r.effectiveTo && new Date(r.effectiveTo).getTime() < now.getTime()) return false;
    return true;
  });

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    const score = (r: ICommissionRule) =>
      (r.product === product ? 8 : 0) +
      (r.skuOrPlan === skuOrPlan ? 4 : 0) +
      (r.isRenewal === isRenewal ? 2 : 0);
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return b.version - a.version;
  });

  return candidates[0];
}

function computeRulePaise(rule: ICommissionRule, eligibleAmountPaise: number): number {
  if (eligibleAmountPaise <= 0) return 0;
  if (rule.calculationType === 'flat_paise') {
    return Math.max(0, Math.round(rule.flatAmountPaise));
  }
  return Math.max(0, Math.round((eligibleAmountPaise * rule.percentBps) / 10000));
}

export interface SnapshotOrderInput {
  orderId: string;
  product: UnifiedProduct;
  skuOrPlan: string;
  buyerAccountRef: string;
  referralCode: string;
  buyerUserId?: string;
  buyerEmail?: string;
  buyerAgencyId?: string;
  isRenewal?: boolean;
  eligibleAmountPaise: number;
  gstAmountPaise: number;
  discountAmountPaise?: number;
  totalPaidPaise: number;
}

export async function snapshotOrderReferral(input: SnapshotOrderInput) {
  if (mongoose.connection.readyState !== 1) return null;

  const existing = await OrderReferralSnapshot.findOne({ orderId: input.orderId }).lean();
  if (existing) return existing;

  const validated = await validateReferralCodeForCheckout({
    referralCode: input.referralCode,
    product: input.product,
    skuOrPlan: input.skuOrPlan,
    buyerUserId: input.buyerUserId,
    buyerEmail: input.buyerEmail,
    buyerAgencyId: input.buyerAgencyId,
  });

  const now = new Date();
  const isRenewal = Boolean(input.isRenewal);
  const eligibleAmountPaise = Math.max(0, Math.round(input.eligibleAmountPaise));
  const gstAmountPaise = Math.max(0, Math.round(input.gstAmountPaise));
  const discountAmountPaise = Math.max(0, Math.round(input.discountAmountPaise || 0));
  const totalPaidPaise = Math.max(0, Math.round(input.totalPaidPaise));

  const activeRules = await CommissionRule.find({
    isActive: true,
    approved: true,
  }).lean<ICommissionRule[]>();

  const appliedRulesSnapshot: IAppliedRuleSnapshot[] = [];

  const primaryRule = selectBestRule(
    activeRules,
    input.product,
    input.skuOrPlan,
    validated.partnerType,
    validated.channelType,
    'primary',
    isRenewal,
    now
  );

  if (primaryRule) {
    const computed = computeRulePaise(primaryRule, eligibleAmountPaise);
    appliedRulesSnapshot.push({
      ruleId: primaryRule._id,
      ruleVersion: primaryRule.version,
      beneficiaryPartnerId: new mongoose.Types.ObjectId(validated.partnerId),
      beneficiaryRole: 'primary',
      commissionComponent:
        validated.channelType === 'direct_salesperson' ? 'direct_salesperson' : 'primary_partner',
      calculationType: primaryRule.calculationType,
      flatAmountPaise: primaryRule.flatAmountPaise,
      percentBps: primaryRule.percentBps,
      computedCommissionPaise: computed,
      holdingPeriodDays: primaryRule.holdingPeriodDays ?? 14,
    });
  }

  if (validated.parentPartnerId && validated.channelType === 'partner_referral') {
    const parent = await Partner.findById(validated.parentPartnerId).select('partnerType status').lean<any>();
    if (parent && parent.status === 'approved') {
      const parentRule = selectBestRule(
        activeRules,
        input.product,
        input.skuOrPlan,
        parent.partnerType,
        'partner_referral',
        'parent_freelancer',
        isRenewal,
        now
      );
      if (parentRule) {
        const computedParent = computeRulePaise(parentRule, eligibleAmountPaise);
        appliedRulesSnapshot.push({
          ruleId: parentRule._id,
          ruleVersion: parentRule.version,
          beneficiaryPartnerId: new mongoose.Types.ObjectId(validated.parentPartnerId),
          beneficiaryRole: 'parent_freelancer',
          commissionComponent: 'parent_freelancer',
          calculationType: parentRule.calculationType,
          flatAmountPaise: parentRule.flatAmountPaise,
          percentBps: parentRule.percentBps,
          computedCommissionPaise: computedParent,
          holdingPeriodDays: parentRule.holdingPeriodDays ?? 14,
        });
      }
    }
  }

  const snapshot = await OrderReferralSnapshot.create({
    orderId: input.orderId,
    product: input.product,
    skuOrPlan: input.skuOrPlan,
    buyerAccountRef: input.buyerAccountRef,
    referralCode: validated.referralCode,
    primaryPartnerId: validated.partnerId,
    primaryPartnerType: validated.partnerType,
    parentPartnerId: validated.parentPartnerId,
    channelType: validated.channelType,
    isRenewal,
    eligibleAmountPaise,
    gstAmountPaise,
    discountAmountPaise,
    totalPaidPaise,
    currency: 'INR',
    appliedRulesSnapshot,
    status: 'quoted',
  });

  return snapshot;
}

export async function settleOrderCommissions(orderId: string) {
  if (mongoose.connection.readyState !== 1) return { settled: false, count: 0 };

  const session = getOptionalSession();
  const snapshot = await OrderReferralSnapshot.findOne({ orderId }).session(session ?? null);
  if (!snapshot) return { settled: false, count: 0 };
  if (['refunded', 'chargeback'].includes(snapshot.status)) {
    return { settled: false, count: 0, reason: 'Order already reversed.' };
  }

  const now = new Date();
  let createdCount = 0;

  for (const item of snapshot.appliedRulesSnapshot) {
    if (item.computedCommissionPaise <= 0) continue;

    const eligibleForPayoutAt = new Date(now.getTime() + (item.holdingPeriodDays || 0) * 86400000);
    const ratePct =
      item.calculationType === 'percent_bps'
        ? Math.round(item.percentBps) / 100
        : snapshot.eligibleAmountPaise > 0
          ? Math.round((item.computedCommissionPaise / snapshot.eligibleAmountPaise) * 10000) / 100
          : 0;

    const result = await CommissionLedger.findOneAndUpdate(
      {
        paymentOrderId: orderId,
        partnerId: item.beneficiaryPartnerId,
        commissionComponent: item.commissionComponent,
      },
      {
        $setOnInsert: {
          partnerId: item.beneficiaryPartnerId,
          paymentOrderId: orderId,
          commissionComponent: item.commissionComponent,
          productCode: `${snapshot.product}:${snapshot.skuOrPlan}`,
          product: snapshot.product,
          skuOrPlan: snapshot.skuOrPlan,
          beneficiaryRole: item.beneficiaryRole,
          sourcePartnerId:
            item.beneficiaryRole === 'parent_freelancer' ? snapshot.primaryPartnerId : undefined,
          eligibleRevenueRupees: snapshot.eligibleAmountPaise / 100,
          eligibleRevenuePaise: snapshot.eligibleAmountPaise,
          commissionRatePercent: ratePct,
          commissionAmountRupees: item.computedCommissionPaise / 100,
          commissionAmountPaise: item.computedCommissionPaise,
          reversedAmountPaise: 0,
          clawbackAmountPaise: 0,
          ruleId: item.ruleId,
          ruleVersion: item.ruleVersion,
          holdingPeriodDays: item.holdingPeriodDays || 0,
          eligibleForPayoutAt,
          isRenewal: snapshot.isRenewal,
          status: 'pending',
        },
      },
      { upsert: true, new: true, session }
    );
    if (result) createdCount++;
  }

  if (snapshot.status === 'quoted') {
    snapshot.status = 'settled';
    snapshot.settledAt = now;
    await snapshot.save({ session });
  }

  return { settled: true, count: createdCount };
}

export async function reverseOrderCommissions(params: {
  orderId: string;
  refundedPaise: number;
  totalPaidPaise: number;
  reason: string;
  isChargeback?: boolean;
  eventId: string;
}) {
  if (mongoose.connection.readyState !== 1) return { reversed: false };
  const session = getOptionalSession();

  const snapshot = await OrderReferralSnapshot.findOneAndUpdate(
    { orderId: params.orderId, processedReversalEvents: { $ne: params.eventId } },
    { $addToSet: { processedReversalEvents: params.eventId } },
    { new: true, session }
  );
  if (!snapshot) return { reversed: false, idempotent: true };

  const totalPaise = Math.max(1, Math.round(params.totalPaidPaise || snapshot.totalPaidPaise));
  const refundedPaise = Math.min(totalPaise, Math.max(0, Math.round(params.refundedPaise)));
  const isFullReversal = Boolean(params.isChargeback) || refundedPaise >= totalPaise;

  const entries = await CommissionLedger.find({ paymentOrderId: params.orderId }).session(session ?? null);
  for (const entry of entries) {
    const grossPaise = entry.commissionAmountPaise;
    const targetReversedPaise = isFullReversal
      ? grossPaise
      : Math.round((grossPaise * refundedPaise) / totalPaise);
    const delta = Math.max(0, targetReversedPaise - (entry.reversedAmountPaise || 0));

    if (delta > 0) {
      if (entry.status === 'paid') {
        entry.clawbackAmountPaise = (entry.clawbackAmountPaise || 0) + delta;
        await Partner.updateOne(
          { _id: entry.partnerId },
          { $inc: { clawbackBalancePaise: delta } },
          { session }
        );
      }
      entry.reversedAmountPaise = targetReversedPaise;
      entry.reversalReason = params.reason;
      if (isFullReversal || targetReversedPaise >= grossPaise) {
        entry.status = 'reversed';
      }
      await entry.save({ session });
    }
  }

  snapshot.status = params.isChargeback
    ? 'chargeback'
    : isFullReversal
      ? 'refunded'
      : 'partially_refunded';
  await snapshot.save({ session });

  await AuditLog.create(
    [
      {
        userRole: 'system',
        action: params.isChargeback ? 'COMMISSION_CHARGEBACK_REVERSED' : 'COMMISSION_REFUND_REVERSED',
        entityType: 'OrderReferralSnapshot',
        entityId: String(snapshot._id),
        details: {
          orderId: params.orderId,
          refundedPaise,
          totalPaise,
          isFullReversal,
          eventId: params.eventId,
          reason: params.reason,
        },
      },
    ],
    { session }
  ).catch(() => undefined);

  return { reversed: true, status: snapshot.status };
}

export async function createPartnerPayoutRequest(partnerId: string) {
  const partner = await Partner.findById(partnerId).lean<any>();
  if (!partner) throw new ReferralError(404, 'PARTNER_NOT_FOUND', 'Partner not found.');
  if (partner.status !== 'approved') {
    throw new ReferralError(403, 'PARTNER_NOT_ACTIVE', 'Only approved active partners can request payouts.');
  }

  const now = new Date();
  const eligibleEntries = await CommissionLedger.find({
    partnerId: partner._id,
    status: { $in: ['pending', 'approved'] },
    payoutRequestId: { $exists: false },
    $or: [{ eligibleForPayoutAt: { $lte: now } }, { eligibleForPayoutAt: { $exists: false } }],
  }).lean<any[]>();

  if (eligibleEntries.length === 0) {
    throw new ReferralError(400, 'NO_ELIGIBLE_COMMISSIONS', 'No commissions have cleared the holding period for payout.');
  }

  const requestedAmountPaise = eligibleEntries.reduce(
    (sum, e) => sum + Math.max(0, (e.commissionAmountPaise || 0) - (e.reversedAmountPaise || 0)),
    0
  );
  if (requestedAmountPaise <= 0) {
    throw new ReferralError(400, 'ZERO_PAYOUT_AMOUNT', 'Eligible payout amount is zero.');
  }

  const clawbackAvailable = Math.max(0, partner.clawbackBalancePaise || 0);
  const clawbackDeductedPaise = Math.min(requestedAmountPaise, clawbackAvailable);
  const netPayablePaise = requestedAmountPaise - clawbackDeductedPaise;
  const entryIds = eligibleEntries.map((e) => e._id);

  const payout = await PayoutRequest.create({
    partnerId: partner._id,
    requestedAmountPaise,
    clawbackDeductedPaise,
    netPayablePaise,
    ledgerEntryIds: entryIds,
    status: 'pending',
  });

  await CommissionLedger.updateMany(
    { _id: { $in: entryIds } },
    { $set: { payoutRequestId: payout._id } }
  );

  return payout;
}
