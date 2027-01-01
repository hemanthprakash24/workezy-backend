import mongoose from 'mongoose';
import { Agency } from '../models/Agency.js';
import type { IPayment } from '../models/Payment.js';
import { AiCsoError, AiCsoWorkspace, getPricingConfig } from './aiChiefSales.js';
import { financialSession } from './financialTransaction.js';
import {quoteAiCeoPurchase,fulfillAiCeoPurchase,revokeAiCeoPurchaseAfterRefund} from './aiCeoBilling.js';

export type AiChiefPeriod = 'monthly' | 'annual';
export type AiChiefQuote = { amountRupees: number; sku: 'ai-cso' | 'ai-ceo'; period: AiChiefPeriod; months: 1 | 12; maxEmployees?:number };

function validPeriod(period: unknown): period is AiChiefPeriod {
  return period === 'monthly' || period === 'annual';
}
function rupeesAsPaise(amount: unknown): number {
  const n = Number(amount);
  const paise = Math.round(n * 100);
  if (!Number.isFinite(n) || !Number.isSafeInteger(paise) || paise < 100 ||
      Math.abs(n * 100 - paise) > 0.000001) throw new AiCsoError('Invalid AI Boardroom price.', 400, 'INVALID_PRICE');
  return paise;
}

// Calendar-month extension, preserving end-of-month semantics.
export function paidTermExpiry(previous: Date | null | undefined, months: 1 | 12, now = new Date()): Date {
  const first = previous && previous.getTime() > now.getTime() ? previous : now;
  const end = new Date(first);
  const originalDay = end.getUTCDate();
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
  end.setUTCDate(Math.min(originalDay, lastDay));
  return end;
}

function assertSku(sku:string): asserts sku is 'ai-cso'|'ai-ceo' {
  if(sku!=='ai-cso' && sku!=='ai-ceo')throw new AiCsoError('Unknown AI Boardroom product.',400,'INVALID_PRODUCT');
}
export async function quoteAiChiefsPurchase(agencyId: string, sku: string, period: AiChiefPeriod): Promise<AiChiefQuote> {
  assertSku(sku);
  if (!validPeriod(period) || !mongoose.Types.ObjectId.isValid(agencyId)) throw new AiCsoError('Invalid billing period or business account.', 400, 'INVALID_ORDER');
  if(sku==='ai-ceo')return quoteAiCeoPurchase(agencyId,period);
  const agency = await Agency.findById(agencyId).select('verificationStatus').lean();
  if (!agency || agency.verificationStatus === 'rejected') throw new AiCsoError('Business account is not eligible.', 403, 'AGENCY_NOT_ELIGIBLE');
  const workspace = await AiCsoWorkspace.findOne({ agencyId }).lean();
  if (workspace?.subscriptionStatus === 'active' && !workspace.subscriptionExpiresAt) {
    throw new AiCsoError('Your account has a legacy/manual active subscription. Contact support before purchasing another term.', 409, 'MANUAL_SUBSCRIPTION_ACTIVE');
  }
  const pricing = await getPricingConfig();
  const amountPaise = period === 'annual' ? pricing.annualPricePaise : (workspace?.pricePaise ?? pricing.monthlyPricePaise);
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 100) throw new AiCsoError('This AI Boardroom plan is not currently purchasable.', 503, 'PRICE_NOT_CONFIGURED');
  return { sku, period, months: period === 'annual' ? 12 : 1, amountRupees: amountPaise / 100 };
}

// Called only by the shared Razorpay captured-payment fulfillment transaction.
export async function fulfillAiChiefsPurchase(payment: IPayment) {
  const m = payment.metadata || {};
  const sku = String(m.sku || '');
  assertSku(sku);
  const agencyId = String(payment.agencyId || '');
  const period = m.period;
  const months = period === 'annual' ? 12 : 1;
  if (String(payment.itemType) !== 'ai_chiefs_subscription' || payment.itemId !== sku ||
      !mongoose.Types.ObjectId.isValid(agencyId) || !validPeriod(period) || m.months !== months ||
      payment.status !== 'paid' || payment.paymentMethod !== 'razorpay' || payment.currency !== 'INR' ||
      !payment.paymentId || !payment.orderId || !Number.isFinite(payment.gstAmountRupees) || payment.gstAmountRupees < 0 ||
      rupeesAsPaise(payment.amountRupees) + Math.round(payment.gstAmountRupees * 100) !== rupeesAsPaise(payment.totalAmountRupees)) {
    throw new AiCsoError('Invalid captured AI Boardroom payment.', 400, 'INVALID_PAYMENT');
  }
  if(sku==='ai-ceo')return fulfillAiCeoPurchase(payment);
  const session = financialSession();
  const agency = await Agency.findById(agencyId).select('name verificationStatus').session(session || null).lean();
  if (!agency || agency.verificationStatus === 'rejected') throw new AiCsoError('Business account is not eligible.', 403, 'AGENCY_NOT_ELIGIBLE');
  const existing = await AiCsoWorkspace.findOne({ agencyId }).select('+subscriptionOrderIds +subscriptionPaidTerms +subscriptionLatestOrderId').session(session || null).lean();
  if (existing?.subscriptionOrderIds?.includes(payment.orderId)) return { alreadyFulfilled: true, sku, expiresAt: existing.subscriptionExpiresAt };
  if (existing?.subscriptionStatus === 'active' && !existing.subscriptionExpiresAt) {
    throw new AiCsoError('Existing legacy/manual subscription requires review.', 409, 'MANUAL_SUBSCRIPTION_ACTIVE');
  }
  const now = new Date();
  const previous = existing?.subscriptionStatus === 'active' ? existing.subscriptionExpiresAt : null;
  const startsAt = previous && previous.getTime() > now.getTime() ? previous : now;
  const expiresAt = paidTermExpiry(previous, months, now);
  const monthlyPrice = existing?.pricePaise ?? (await getPricingConfig()).monthlyPricePaise;
  await AiCsoWorkspace.findOneAndUpdate({ agencyId }, {
    $setOnInsert: {
      companyName: agency.name,
      industry: 'General',
      annualRevenueTargetPaise: 0,
      salesStrategy: '',
      pricePaise: monthlyPrice,
    },
    $set: {
      active: true,
      subscriptionStatus: 'active',
      subscriptionExpiresAt: expiresAt,
      subscriptionLatestOrderId: payment.orderId,
    },
    $addToSet: { subscriptionOrderIds: payment.orderId },
    $push: { subscriptionPaidTerms: { orderId: payment.orderId, startsAt, expiresAt } },
  }, { upsert: true, returnDocument: 'after', session, setDefaultsOnInsert: true, runValidators: true });
  return { sku, expiresAt, subscriptionStatus: 'active' };
}

// A full verified Razorpay refund revokes only the current paid term.
// An earlier order cannot revoke a later renewal or a manual administrator grant.
export async function revokeAiChiefsPurchaseAfterRefund(payment: IPayment) {
  const sku = String(payment.metadata?.sku || '');
  assertSku(sku);
  const agencyId = String(payment.agencyId || '');
  if (String(payment.itemType) !== 'ai_chiefs_subscription' || payment.itemId !== sku ||
      !mongoose.Types.ObjectId.isValid(agencyId) || payment.status !== 'refunded' ||
      payment.paymentMethod !== 'razorpay' || !payment.paymentId || !payment.orderId ||
      payment.currency !== 'INR' ||
      rupeesAsPaise(payment.refundedAmountRupees) !== rupeesAsPaise(payment.totalAmountRupees)) {
    throw new AiCsoError('Verified full AI Boardroom refund required.', 400, 'INVALID_REFUND');
  }
  if(sku==='ai-ceo')return revokeAiCeoPurchaseAfterRefund(payment);
  const session = financialSession();
  const workspace = await AiCsoWorkspace.findOne({ agencyId }).select('+subscriptionOrderIds +subscriptionPaidTerms +subscriptionLatestOrderId').session(session || null).lean();
  const term = workspace?.subscriptionPaidTerms?.find(t => t.orderId === payment.orderId);
  if (!workspace || !term || term.refundedAt) return { revoked: false, alreadyProcessed: true };
  const now = new Date();
  const current = workspace.subscriptionLatestOrderId === payment.orderId;
  if (!current) {
    await AiCsoWorkspace.updateOne({ agencyId, 'subscriptionPaidTerms.orderId': payment.orderId },
      { $set: { 'subscriptionPaidTerms.$.refundedAt': now } }, { session });
    return { revoked: false, preservedLaterTerm: true };
  }
  const previous = [...(workspace.subscriptionPaidTerms || [])].reverse().find(t =>
    t.orderId !== payment.orderId && t.expiresAt <= term.startsAt && !t.refundedAt &&
    t.expiresAt.getTime() > now.getTime());
  const update = previous ? {
    subscriptionLatestOrderId: previous.orderId,
    subscriptionExpiresAt: previous.expiresAt,
    subscriptionStatus: workspace.subscriptionStatus === 'active' ? 'active' : 'inactive',
  } : {
    subscriptionLatestOrderId: null,
    subscriptionExpiresAt: null,
    subscriptionStatus: 'inactive',
  };
  await AiCsoWorkspace.updateOne({ agencyId, subscriptionLatestOrderId: payment.orderId, 'subscriptionPaidTerms.orderId': payment.orderId }, {
    $set: { ...update, 'subscriptionPaidTerms.$.refundedAt': now },
  }, { session });
  return { revoked: true, remainingExpiresAt: previous?.expiresAt ?? null };
}
