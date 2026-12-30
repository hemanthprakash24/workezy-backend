import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IPayment } from '../models/Payment.js';
import { paidTermExpiry, quoteAiChiefsPurchase, fulfillAiChiefsPurchase, revokeAiChiefsPurchaseAfterRefund } from '../services/aiChiefsBilling.js';

const agency = vi.hoisted(() => ({ findById: vi.fn() }));
const cso = vi.hoisted(() => ({ findOne: vi.fn(), findOneAndUpdate: vi.fn(), updateOne: vi.fn(), getPricingConfig: vi.fn() }));
vi.mock('../models/Agency.js', () => ({ Agency: agency }));
vi.mock('../services/aiChiefSales.js', () => ({
  AiCsoWorkspace: cso,
  getPricingConfig: cso.getPricingConfig,
  AiCsoError: class extends Error {
    constructor(message: string, public statusCode = 400, public code = 'AI_CSO_ERROR') { super(message); }
  },
}));
vi.mock('../services/financialTransaction.js', () => ({ financialSession: () => undefined }));
const agencyId = '5cbf78fa1caf45bb38a34c69';
function q(value: any) { const chain = { select: vi.fn(), session: vi.fn(), lean: vi.fn(async () => value) }; chain.select.mockReturnValue(chain); chain.session.mockReturnValue(chain); return chain; }
function payment(override: Partial<IPayment> = {}): IPayment {
  return {
    itemType: 'ai_chiefs_subscription', itemId: 'ai-cso',
    agencyId, currency: 'INR', status: 'paid', paymentMethod: 'razorpay',
    orderId: 'order_verified', paymentId: 'pay_verified',
    amountRupees: 3999, gstAmountRupees: 719.82, totalAmountRupees: 4718.82,
    metadata: { sku: 'ai-cso', period: 'monthly', months: 1 },
    ...override,
  } as unknown as IPayment;
}
beforeEach(() => {
  vi.clearAllMocks();
  agency.findById.mockReturnValue(q({ name: 'Demo business', verificationStatus: 'verified' }));
  cso.findOne.mockReturnValue(q(null));
  cso.findOneAndUpdate.mockResolvedValue({});
  cso.updateOne.mockResolvedValue({modifiedCount:1});
  cso.getPricingConfig.mockResolvedValue({ monthlyPricePaise: 399900, annualPricePaise: 3839000 });
});
describe('AI Chiefs paid subscription domain', () => {
  it('quotes configured paise prices rather than accepting a client amount', async () => {
    expect(await quoteAiChiefsPurchase(agencyId, 'ai-cso', 'annual')).toEqual({ sku: 'ai-cso', period: 'annual', months: 12, amountRupees: 38390 });
    cso.findOne.mockReturnValue(q({ subscriptionStatus: 'inactive', pricePaise: 449900 }));
    expect((await quoteAiChiefsPurchase(agencyId, 'ai-cso', 'monthly')).amountRupees).toBe(4499);
  });
  it('rejects CEO while its paid access controls remain unsafe, unknown SKU, and unreconciled manual subscription', async () => {
    await expect(quoteAiChiefsPurchase(agencyId, 'ai-ceo','monthly')).rejects.toMatchObject({ code: 'AI_CEO_CHECKOUT_NOT_READY' });
    await expect(quoteAiChiefsPurchase(agencyId, 'wrong','monthly')).rejects.toMatchObject({ code: 'INVALID_PRODUCT' });
    cso.findOne.mockReturnValue(q({ subscriptionStatus: 'active' }));
    await expect(quoteAiChiefsPurchase(agencyId, 'ai-cso','monthly')).rejects.toMatchObject({ code: 'MANUAL_SUBSCRIPTION_ACTIVE' });
  });
  it('never fulfills an authorized, wrong-product, mismatched-amount or mismatched-term payment', async () => {
    await expect(fulfillAiChiefsPurchase(payment({ status: 'authorized' }))).rejects.toThrow();
    await expect(fulfillAiChiefsPurchase(payment({ itemId: 'ai-ceo' }))).rejects.toThrow();
    await expect(fulfillAiChiefsPurchase(payment({ totalAmountRupees: 1 }))).rejects.toThrow();
    await expect(fulfillAiChiefsPurchase(payment({ metadata: {sku:'ai-cso',period:'monthly',months:12} }))).rejects.toThrow();
    expect(cso.findOneAndUpdate).not.toHaveBeenCalled();
  });
  it('fulfills only the captured stored SKU, renews an active term and records order id', async () => {
    const prior = new Date(Date.now()+60*86400000);
    cso.findOne.mockReturnValue(q({ subscriptionStatus:'active', subscriptionExpiresAt: prior, subscriptionOrderIds: [] }));
    const grant = await fulfillAiChiefsPurchase(payment());
    expect(grant.expiresAt!.getTime()).toBe(paidTermExpiry(prior, 1).getTime());
    expect(cso.findOneAndUpdate).toHaveBeenCalledWith({agencyId}, expect.objectContaining({
      $set: expect.objectContaining({subscriptionStatus:'active',subscriptionExpiresAt:grant.expiresAt}),
      $addToSet:{subscriptionOrderIds:'order_verified'}
    }),expect.any(Object));
  });
  it('is replay-safe', async () => {
    const expiresAt = new Date(Date.now()+30*86400000);
    cso.findOne.mockReturnValue(q({subscriptionStatus:'active',subscriptionExpiresAt:expiresAt,subscriptionOrderIds:['order_verified']}));
    expect(await fulfillAiChiefsPurchase(payment())).toMatchObject({alreadyFulfilled:true,expiresAt});
    expect(cso.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('fully refunds latest term only, preserving a previous paid unexpired term', async () => {
    const priorEnd = new Date(Date.now()+10*86400000);
    const now = new Date();
    const end = paidTermExpiry(priorEnd,1);
    cso.findOne.mockReturnValue(q({ subscriptionStatus:'active', subscriptionLatestOrderId:'order_verified',
      subscriptionPaidTerms:[
        {orderId:'previous',startsAt:now,expiresAt:priorEnd},
        {orderId:'order_verified',startsAt:priorEnd,expiresAt:end}
      ] }));
    const refund = payment({status:'refunded',refundedAmountRupees:4718.82});
    expect(await revokeAiChiefsPurchaseAfterRefund(refund)).toMatchObject({revoked:true,remainingExpiresAt:priorEnd});
    expect(cso.updateOne).toHaveBeenCalledWith(expect.objectContaining({agencyId,subscriptionLatestOrderId:'order_verified'}),
      {$set:expect.objectContaining({subscriptionLatestOrderId:'previous',subscriptionStatus:'active',subscriptionExpiresAt:priorEnd})},expect.any(Object));
  });
  it('does not revoke a later renewal or manual grant when an older order is refunded', async () => {
    const refund = payment({status:'refunded',refundedAmountRupees:4718.82});
    for (const latest of ['later',null]) {
      cso.findOne.mockReturnValue(q({ subscriptionLatestOrderId:latest,subscriptionPaidTerms:[
        {orderId:'order_verified',startsAt:new Date(),expiresAt:new Date(Date.now()+86400000)}
      ] }));
      expect(await revokeAiChiefsPurchaseAfterRefund(refund)).toMatchObject({revoked:false,preservedLaterTerm:true});
    }
    expect(cso.updateOne.mock.calls).toHaveLength(2);
    for (const call of cso.updateOne.mock.calls) expect(Object.keys(call[1].$set)).toEqual(['subscriptionPaidTerms.$.refundedAt']);
    await expect(revokeAiChiefsPurchaseAfterRefund(payment({status:'refunded',refundedAmountRupees:100}))).rejects.toMatchObject({code:'INVALID_REFUND'});
  });
  it('clamps end-of-month and leap-day renewal', () => {
    expect(paidTermExpiry(null,1,new Date('2027-01-31T03:00:00Z')).toISOString()).toBe('2027-02-28T03:00:00.000Z');
    expect(paidTermExpiry(null,12,new Date('2028-02-29T03:00:00Z')).toISOString()).toBe('2029-02-28T03:00:00.000Z');
  });
});
