import { randomUUID } from 'node:crypto';
import mongoose, { Schema, model } from 'mongoose';
import { getTargetEnvironment, getRazorpayKeyId } from '../config/secrets.js';
import { BillingService } from './billingService.js';
import { RazorpayService } from './razorpayService.js';
import { financialTransaction } from './financialTransaction.js';
import { CyberCustomerAccount } from './cyberCustomer.js';
import { getCyberCustomerPlanCatalog, loadCyberMonthlyPrices, sameCyberPlanTier, type CyberMonthlyPrices } from './cyberCustomerPricing.js';
import {
  ReferralError,
  normalizeReferralCode,
  reverseOrderCommissions,
  settleOrderCommissions,
  snapshotOrderReferral,
  validateReferralCodeForCheckout,
} from './referralCommissionService.js';

export class CyberCheckoutError extends Error {
  constructor(public statusCode: number, message: string) { super(message); }
}
export type CyberCheckoutMode = 'disabled' | 'test' | 'live';
export function cyberCheckoutMode(env = process.env): CyberCheckoutMode {
  const desired = env.CYBER_THAD_CHECKOUT_MODE;
  const key = env.RAZORPAY_KEY_ID?.trim() || '';
  // Test credentials and demo orders must never activate real subscription access.
  if (!env.RAZORPAY_KEY_SECRET?.trim() || !env.RAZORPAY_WEBHOOK_SECRET?.trim()) return 'disabled';
  const runtime = (env.APP_ENV || env.NODE_ENV || '').toLowerCase();
  if (desired === 'live' && runtime === 'production' && key.startsWith('rzp_live_')) return 'live';
  if (desired === 'test' && runtime !== 'production' && key.startsWith('rzp_test_') && key !== 'rzp_test_workessy_demo') return 'test';
  return 'disabled';
}

const checkoutSchema = new Schema({
  customerId: { type: Schema.Types.ObjectId, ref: 'CyberCustomerAccount', required: true, index: true },
  requestId: { type: String, required: true },
  orderId: { type: String, unique: true, sparse: true },
  paymentId: { type: String, unique: true, sparse: true },
  planCode: { type: String, required: true },
  accountType: { type: String, required: true },
  months: { type: Number, required: true },
  devices: { type: Number, required: true },
  members: { type: Number, required: true },
  basePaise: { type: Number, required: true },
  gstPaise: { type: Number, required: true },
  totalPaise: { type: Number, required: true },
  currency: { type: String, default: 'INR' },
  invoiceNumber: { type: String, required: true, unique: true },
  mode: { type: String, enum: ['test','live'], required: true },
  status: { type: String, enum: ['creating','created','paid','failed','refunded'], default: 'creating' },
  policyVersion: { type: String, required: true },
  acceptedPoliciesAt: { type: Date, required: true },
  referralCode: { type: String, trim: true, uppercase: true },
  expiresAt: Date,
  fulfilledAt: Date,
  subscriptionStartsAt: Date,
  subscriptionExpiresAt: Date,
  refundedPaise: { type: Number, default: 0 },
  refundIds: { type: [String], default: [] },
}, { timestamps: true });
checkoutSchema.index({ customerId: 1, requestId: 1 }, { unique: true });
export const CyberCustomerPayment = mongoose.models.CyberCustomerPayment || model('CyberCustomerPayment', checkoutSchema);

export function isCyberCustomerActive(customer: { subscriptionStatus?: string; annualExpiresAt?: Date | string | null }, now = new Date()): boolean {
  return customer.subscriptionStatus === 'active' && !!customer.annualExpiresAt && new Date(customer.annualExpiresAt).getTime() > now.getTime();
}
export function getCyberPurchasePlan(accountType: string, planCode: string, prices?:CyberMonthlyPrices) {
  const plan = getCyberCustomerPlanCatalog(prices).find(p => p.code === planCode);
  if (!plan || !(plan.accountTypes as readonly string[]).includes(accountType)) {
    throw new CyberCheckoutError(400, 'Choose a plan compatible with your account type.');
  }
  if(!plan.configured || plan.pricePaise===null)throw new CyberCheckoutError(409,'Monthly price is not configured for this plan.');
  return {...plan,pricePaise:plan.pricePaise};
}
type DisplayBill = { basePriceRupees: number; gstRatePercent: number; gstAmountRupees: number; totalAmountRupees: number };
export async function quoteCyberPurchase(customerId: string, planCode: string, referralCode?: string) {
  if (!mongoose.isValidObjectId(customerId)) throw new CyberCheckoutError(401, 'Authentication required.');
  const customer = await CyberCustomerAccount.findById(customerId).select('accountType subscriptionStatus annualExpiresAt planCode email partnerReferralCode').lean();
  if (!customer) throw new CyberCheckoutError(404, 'Customer not found.');
  const plan = getCyberPurchasePlan(customer.accountType, planCode,await loadCyberMonthlyPrices());
  if (isCyberCustomerActive(customer) && !sameCyberPlanTier(customer.planCode,plan.code)) {
    throw new CyberCheckoutError(409, 'Contact support to change an active subscription plan.');
  }
  const pricing = await BillingService.getPricingSettings();
  const bill: DisplayBill = BillingService.calculateGST(plan.pricePaise / 100, pricing.gstRatePercent);
  const enabled = cyberCheckoutMode() !== 'disabled' && !pricing.launchControls?.pauseNewPayments;
  let appliedReferral: { valid: boolean; referralCode?: string; partnerType?: string; displayLabel?: string; error?: string } | null = null;
  const codeToCheck = normalizeReferralCode(referralCode || customer.partnerReferralCode);
  if (codeToCheck) {
    try {
      const validated = await validateReferralCodeForCheckout({
        referralCode: codeToCheck,
        product: 'cyber_thad',
        skuOrPlan: plan.code,
        buyerEmail: customer.email,
      });
      appliedReferral = {
        valid: true,
        referralCode: validated.referralCode,
        partnerType: validated.partnerType,
        displayLabel: validated.displayLabel,
      };
    } catch (err) {
      if (err instanceof ReferralError) {
        appliedReferral = { valid: false, referralCode: codeToCheck, error: err.message };
      }
    }
  }
  return { plan, bill, appliedReferral, checkoutEnabled: enabled, mode: cyberCheckoutMode(), renewalType:'manual', checkoutReason: enabled?null:pricing.launchControls?.pauseNewPayments?'New payments are paused.':'Online payment is unavailable until release verification is complete.' };
}
function receipt(order: any) {
  return {
    orderId: order.orderId, invoiceNumber: order.invoiceNumber, planCode: order.planCode,
    status: order.status, mode: order.mode, currency: 'INR',
    referralCode: order.referralCode || null,
    bill: { basePriceRupees: order.basePaise / 100, gstAmountRupees: order.gstPaise / 100, totalAmountRupees: order.totalPaise / 100 },
    subscriptionExpiresAt: order.subscriptionExpiresAt || null, fulfilledAt: order.fulfilledAt || null,
  };
}
export async function createCyberOrder(customerId: string, planCode: string, requestId: string, policyVersion: string, referralCode?: string) {
  const quote = await quoteCyberPurchase(customerId, planCode, referralCode);
  if (!quote.checkoutEnabled || quote.mode === 'disabled' || !RazorpayService.isLiveGatewayConfigured()) {
    throw new CyberCheckoutError(503, 'Cyber THaD checkout is not yet enabled.');
  }
  const customerDoc = await CyberCustomerAccount.findById(customerId).select('email partnerReferralCode').lean();
  const effectiveCode = normalizeReferralCode(referralCode || customerDoc?.partnerReferralCode);
  if (referralCode && quote.appliedReferral && !quote.appliedReferral.valid) {
    throw new CyberCheckoutError(400, quote.appliedReferral.error || 'Invalid referral code.');
  }
  // The client request ID is bound to this customer and chosen plan, not an amount supplied by the client.
  const invoiceNumber = 'CT-' + randomUUID().replace(/-/g,'').slice(0,24);
  const basePaise = Math.round(quote.bill.basePriceRupees * 100);
  const gstPaise = Math.round(quote.bill.gstAmountRupees * 100);
  const totalPaise = Math.round(quote.bill.totalAmountRupees * 100);
  if (!Number.isSafeInteger(totalPaise) || totalPaise < 100) throw new CyberCheckoutError(503, 'Invalid plan pricing.');
  const existing = await CyberCustomerPayment.findOne({ customerId, requestId });
  if (existing) {
    if (existing.planCode !== planCode || existing.mode !== quote.mode) throw new CyberCheckoutError(409, 'Request already belongs to a different plan.');
    if (!existing.orderId || existing.status !== 'created' || new Date(existing.expiresAt).getTime() <= Date.now()) {
      throw new CyberCheckoutError(409, 'Order already processed or unavailable. Check order status before retrying.');
    }
    return { ...receipt(existing), id: existing.orderId, amount: existing.totalPaise, keyId: getRazorpayKeyId(), gatewayMode: existing.mode === 'live' ? 'razorpay_live_mode' : 'razorpay_test_mode' };
  }
  const record = await CyberCustomerPayment.create({
    customerId, requestId, invoiceNumber, planCode: quote.plan.code, accountType: quote.plan.accountTypes[0],
    months: quote.plan.months, devices: quote.plan.devices, members: quote.plan.employees,
    basePaise, gstPaise, totalPaise, mode: quote.mode, policyVersion, acceptedPoliciesAt: new Date(),
    referralCode: effectiveCode && quote.appliedReferral?.valid ? quote.appliedReferral.referralCode : undefined,
    expiresAt: new Date(Date.now() + 30*60*1000), status: 'creating',
  });
  const gateway = await RazorpayService.createGatewayOrder({
    amountPaise: totalPaise, currency: 'INR', receipt: invoiceNumber,
    notes: { itemType: 'cyber_thad_subscription', customerId, planCode },
  });
  const expected = quote.mode === 'live' ? 'razorpay_live_mode' : 'razorpay_test_mode';
  if (gateway.mode !== expected || gateway.amount !== totalPaise || gateway.currency !== 'INR' || !gateway.id) {
    throw new CyberCheckoutError(502, 'Payment gateway returned inconsistent order details.');
  }
  record.orderId = gateway.id; record.status = 'created'; await record.save();
  if (record.referralCode) {
    const priorPaidCount = await CyberCustomerPayment.countDocuments({ customerId, status: { $in: ['paid', 'refunded'] } });
    await snapshotOrderReferral({
      orderId: gateway.id,
      product: 'cyber_thad',
      skuOrPlan: quote.plan.code,
      buyerAccountRef: `cyber:${customerId}`,
      referralCode: record.referralCode,
      buyerEmail: customerDoc?.email,
      isRenewal: priorPaidCount > 0,
      eligibleAmountPaise: basePaise,
      gstAmountPaise: gstPaise,
      totalPaidPaise: totalPaise,
    });
  }
  return { ...receipt(record), id: gateway.id, amount: totalPaise, keyId: getRazorpayKeyId(), gatewayMode: gateway.mode };
}
export function assertCyberCapture(order: any, entity: any) {
  if (!entity?.id || entity.status !== 'captured' || entity.order_id !== order.orderId ||
      entity.currency !== 'INR' || !Number.isSafeInteger(entity.amount) || entity.amount !== order.totalPaise) {
    throw new CyberCheckoutError(400, 'Payment capture, order, currency or amount does not match.');
  }
}
export function addCalendarMonths(date: Date, months: number): Date {
  const target = new Date(date);
  const day = target.getUTCDate();
  target.setUTCDate(1); target.setUTCMonth(target.getUTCMonth() + months);
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth()+1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day,last));
  return target;
}
/** Keep accepted family members aligned with the sponsor's purchased term; pending invitations never gain access. */
export async function syncCyberFamilySubscription(account:any){
  if(account.accountType!=='family_admin'||!account.familyGroupId)return;
  const active=isCyberCustomerActive(account);
  await CyberCustomerAccount.updateMany({accountType:'family_member',familyGroupId:account.familyGroupId,invitedByCustomerId:String(account._id)},{$set:{
    subscriptionStatus:active?'active':'inactive',planCode:account.planCode,deviceLimit:active?2:0,annualExpiresAt:account.annualExpiresAt,
  }});
}
// Called only after cryptographic webhook verification or signed checkout callback plus provider lookup.
export async function settleCyberCapture(orderId: string, entity: any) {
  const order = await CyberCustomerPayment.findOne({orderId});
  if (!order) return null;
  assertCyberCapture(order, entity);
  if (order.status === 'refunded') throw new CyberCheckoutError(409,'Refunded order cannot be activated.');
  if (order.status === 'paid') {
    if (order.paymentId !== entity.id) throw new CyberCheckoutError(409,'Payment ID mismatch.');
    return receipt(order);
  }
  if (!['test','live'].includes(order.mode)) throw new CyberCheckoutError(409,'Invalid stored checkout mode.');
  // Test orders are never allowed to fulfill a real production subscription, even if an environment changes later.
  if ((order.mode === 'test' && getTargetEnvironment() === 'production') || (order.mode === 'live' && getTargetEnvironment() !== 'production')) {
    throw new CyberCheckoutError(409,'Order environment mismatch.');
  }
  return financialTransaction(async () => {
    const current = await CyberCustomerPayment.findOne({orderId});
    if (!current) throw new CyberCheckoutError(404,'Order unavailable.');
    assertCyberCapture(current,entity);
    if (current.status === 'paid') {
      if (current.paymentId !== entity.id) throw new CyberCheckoutError(409,'Payment ID mismatch.');
      return receipt(current);
    }
    if (current.status !== 'created') throw new CyberCheckoutError(409,'Order not available for fulfillment.');
    const account = await CyberCustomerAccount.findById(current.customerId);
    if (!account || account.accountType !== current.accountType) throw new CyberCheckoutError(409,'Customer account is incompatible with this order.');
    if (isCyberCustomerActive(account) && !sameCyberPlanTier(account.planCode,current.planCode)) throw new CyberCheckoutError(409,'Active plan differs; manual reconciliation required.');
    const now = new Date();
    const base = isCyberCustomerActive(account, now) ? account.annualExpiresAt! : now;
    const expires = addCalendarMonths(new Date(base), current.months);
    // Transaction commits both the payment fulfillment marker and customer entitlement atomically.
    current.status = 'paid'; current.paymentId = entity.id; current.fulfilledAt = now; current.subscriptionStartsAt = new Date(base); current.subscriptionExpiresAt = expires;
    await current.save();
    account.subscriptionStatus = 'active'; account.planCode = current.planCode;
    account.deviceLimit = current.devices; account.memberLimit = current.members; account.annualExpiresAt = expires;
    await account.save();
    await syncCyberFamilySubscription(account);
    await settleOrderCommissions(orderId);
    return receipt(current);
  });
}
export async function verifyCyberOrder(customerId: string, orderId: string, paymentId: string, signature: string) {
  const order = await CyberCustomerPayment.findOne({customerId,orderId});
  if (!order) throw new CyberCheckoutError(404,'Payment order not found.');
  if (!RazorpayService.verifyCheckoutSignature(orderId,paymentId,signature)) throw new CyberCheckoutError(400,'Invalid Razorpay payment signature.');
  const payments = await RazorpayService.fetchOrderPayments(orderId);
  const captured = payments.find(p => p.id === paymentId && p.status === 'captured');
  if (!captured) return {pending:true, message:'Payment capture is pending. Do not pay again.'};
  return {pending:false, receipt:await settleCyberCapture(orderId,captured)};
}
export async function getCyberOrderStatus(customerId:string,orderId:string) {
  const order = await CyberCustomerPayment.findOne({customerId,orderId});
  if (!order) throw new CyberCheckoutError(404,'Payment order not found.');
  if (order.status === 'created') {
    const payments = await RazorpayService.fetchOrderPayments(orderId);
    const captured = payments.find(p=>p.status==='captured' && p.order_id===orderId);
    if (captured) return settleCyberCapture(orderId,captured);
  }
  return receipt(order);
}
// Reuse the existing signed Razorpay webhook, without accepting an unsigned customer-supplied payment.
export async function handleCyberPaymentWebhook(event:string, orderId:string|undefined, paymentEntity:any, refundEntity:any) {
  const order = orderId ? await CyberCustomerPayment.findOne({orderId}) : refundEntity?.payment_id ? await CyberCustomerPayment.findOne({paymentId:refundEntity.payment_id}) : null;
  if (!order) return false;
  if (['payment.captured','order.paid'].includes(event)) {
    if (paymentEntity?.status === 'captured') await settleCyberCapture(order.orderId,paymentEntity);
    else {
      const payments = await RazorpayService.fetchOrderPayments(order.orderId);
      const captured = payments.find(p=>p.status==='captured' && p.order_id===order.orderId);
      if (!captured) throw new CyberCheckoutError(409,'Capture is pending.');
      await settleCyberCapture(order.orderId,captured);
    }
  } else if (event === 'refund.processed') {
    if (!refundEntity?.id || refundEntity.payment_id !== order.paymentId || refundEntity.currency !== 'INR' ||
        !Number.isSafeInteger(refundEntity.amount) || refundEntity.amount <= 0) throw new CyberCheckoutError(400,'Invalid refund details.');
    await financialTransaction(async () => {
      const current = await CyberCustomerPayment.findOne({orderId:order.orderId});
      if (!current || current.refundIds.includes(refundEntity.id)) return;
      if (current.refundedPaise + refundEntity.amount > current.totalPaise) throw new CyberCheckoutError(400,'Refund exceeds captured amount.');
      current.refundedPaise += refundEntity.amount; current.refundIds.push(refundEntity.id);
      await reverseOrderCommissions({
        orderId: order.orderId,
        refundedPaise: current.refundedPaise,
        totalPaidPaise: current.totalPaise,
        reason: 'Cyber THaD Razorpay refund',
        eventId: refundEntity.id,
      });
      if (current.refundedPaise === current.totalPaise) {
        current.status='refunded';
        // Revoke automatically only when the current entitlement is exactly the entitlement from the refunded order.
        // A later renewal/partner activation is left untouched for manual reconciliation.
        const account=await CyberCustomerAccount.findById(current.customerId);
        if (account && account.planCode===current.planCode && account.annualExpiresAt?.getTime()===current.subscriptionExpiresAt?.getTime()) {
          const prior = current.subscriptionStartsAt && await CyberCustomerPayment.findOne({customerId:current.customerId,status:'paid',subscriptionExpiresAt:current.subscriptionStartsAt,orderId:{$ne:current.orderId}});
          if(prior && prior.subscriptionExpiresAt && sameCyberPlanTier(prior.planCode,current.planCode) && prior.subscriptionExpiresAt.getTime()>Date.now()){
            account.subscriptionStatus='active';account.planCode=prior.planCode;account.annualExpiresAt=prior.subscriptionExpiresAt;account.deviceLimit=prior.devices;account.memberLimit=prior.members;
          }else{account.subscriptionStatus='inactive';account.deviceLimit=0;account.annualExpiresAt=new Date();}
          await account.save();
          await syncCyberFamilySubscription(account);
        }
      }
      await current.save();
    });
  } else if (['payment.dispute.created', 'payment.dispute.lost'].includes(event)) {
    const disputeId = String((paymentEntity as any)?.id || `${event}:${order.orderId}`);
    await reverseOrderCommissions({
      orderId: order.orderId,
      refundedPaise: order.totalPaise,
      totalPaidPaise: order.totalPaise,
      reason: `Cyber THaD chargeback (${event})`,
      isChargeback: true,
      eventId: disputeId,
    });
  }
  return true;
}
