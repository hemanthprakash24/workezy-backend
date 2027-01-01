import { Router } from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { requireAuth, requireRole, AuthenticatedRequest } from '../middleware/auth.js';
import { BillingService } from '../services/billingService.js';
import { ScreeningCreditService } from '../services/screeningCreditService.js';
import { JobAssistService } from '../services/jobAssistService.js';
import {
  RazorpayService,
  RazorpayIntegrationError,
  RazorpayBadRequestError,
  RazorpayUnavailableError,
} from '../services/razorpayService.js';
import { Payment, IPayment } from '../models/Payment.js';
import { Candidate } from '../models/Candidate.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { AcademyCourse, AcademyEnrollment, AcademyProgress, AcademyCertificate } from '../models/Academy.js';
import { RefundRequest } from '../models/RefundRequest.js';
import { User } from '../models/User.js';
import { NotificationDeliveryService } from '../services/notificationDeliveryService.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { AuditLog } from '../models/AuditLog.js';
import { ROLES } from '../config/constants.js';
import { getRazorpayKeyId, getTargetEnvironment } from '../config/secrets.js';
import { v4 as uuidv4 } from 'uuid';
import { financialSession, financialTransaction } from '../services/financialTransaction.js';
import { postRefund } from '../services/collectionJournal.js';
import { grantResultAddon } from '../services/resultAddon.js';
import {
  activateMembership,
  buildSeatMembershipTerms,
  assertSeatMembershipPurchaseAllowed,
  fulfillSeatMembershipPayment,
  revokeSeatMembershipAfterRefund,
  calculateSeatMembershipPricing,
  getSeatMembershipConfig,
  membershipPlans,
} from '../services/organizationService.js';
import { CandidateMonetizationService } from '../services/candidateMonetizationService.js';
import { ExchangeService } from '../services/exchangeService.js';
import { ExchangePlanId } from '../models/Exchange.js';
import { CyberCustomerPayment, cyberCheckoutMode, handleCyberPaymentWebhook } from '../services/cyberCustomerBilling.js';
import { quoteAiChiefsPurchase, fulfillAiChiefsPurchase, revokeAiChiefsPurchaseAfterRefund } from '../services/aiChiefsBilling.js';
import { AiCsoError } from '../services/aiChiefSales.js';
import { PackageValidationError } from '../services/workezzyPackages.js';
import { fulfillChiefBundleCapture, refundChiefBundleCapture, type ChiefBundleQuote } from '../services/chiefBundleBilling.js';
import { quoteEligibleChiefBundle, checkBundleQuoteConsent, acquireBundleCheckoutLock, releaseBundleCheckoutLock, findExistingBundleOrder } from '../services/bundleCheckout.js';
import { ReferralError, normalizeReferralCode, reverseOrderCommissions, settleOrderCommissions, snapshotOrderReferral, validateReferralCodeForCheckout } from '../services/referralCommissionService.js';
import { ReferralAttribution, UnifiedProduct } from '../models/Partner.js';

function resolveUnifiedProduct(itemType: string): UnifiedProduct {
  if (itemType === 'ai_chiefs_subscription' || itemType === 'workezzy_bundle') return 'ai_chiefs';
  return 'hiresmart';
}

const router = Router();
const inFlightOrders = new Set<string>();
const seatOrderInFlight = new Set<string>();
const ORDER_TTL_MS = 30 * 60 * 1000;
const MAX_PACKAGES = 100;
function itemTypeOrSeatError(itemType:unknown,err:any):boolean{return itemType==='seat_membership'&&[400,409].includes(err?.statusCode);}
function scopedNativeOwner(req:AuthenticatedRequest,payment:{itemType:string;userId?:unknown;agencyId?:unknown}){return !['ai_chiefs_subscription','workezzy_bundle'].includes(payment.itemType)||req.user?.role===ROLES.SUPER_ADMIN||(String(payment.userId)===req.user?.userId&&String(payment.agencyId)===req.user?.agencyId&&req.organization?.role==='owner');}
function chiefsCheckoutMode(sku?: string) {return cyberCheckoutMode({...process.env,CYBER_THAD_CHECKOUT_MODE:sku==='ai-ceo'?process.env.AI_CEO_CHECKOUT_MODE:process.env.AI_CHIEFS_CHECKOUT_MODE});}
async function postRefundAndEntitlements(orderId:string,refundId:string,amountPaise:number,actor:string){
  return financialTransaction(async()=>{
    const result=await postRefund(orderId,refundId,amountPaise,actor);
    if(result?.itemType==='ai_chiefs_subscription'&&result.status==='refunded')await revokeAiChiefsPurchaseAfterRefund(result);
    if(result?.itemType==='workezzy_bundle'&&result.status==='refunded'&&result.fulfillmentStatus==='fulfilled')await refundChiefBundleCapture(result);
    if(result&&['job_assist','resume_pro','career_intelligence_apply','resume_pro_upgrade'].includes(result.itemType)&&result.status==='refunded')await CandidateMonetizationService.revokePurchaseAfterRefund(result,financialSession());
    if(result?.itemType==='seat_membership'&&result.status==='refunded')await revokeSeatMembershipAfterRefund(result,financialSession());
    if (result) {
      await reverseOrderCommissions({
        orderId,
        refundedPaise: Math.round((result.refundedAmountRupees || 0) * 100) || amountPaise,
        totalPaidPaise: Math.round((result.totalAmountRupees || 0) * 100),
        reason: `Razorpay refund (${actor})`,
        eventId: refundId,
      });
    }
    return result;
  });
}

export async function deliverPackages(...args: Parameters<typeof deliverPaidOrder>) {
  const [order] = args;
  // Legacy package orders stored a quantity even though they only charged for one.
  const count = order.metadata?.paidPackageCount ?? 1;
  if (count === 1 || !['profile_package', 'screening_package'].includes(order.itemType)) {
    return deliverPaidOrder(...args);
  }
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_PACKAGES) {
    throw new Error('Invalid stored package count.');
  }
  const packageIds = [];
  for (let i = 0; i < count; i++) {
    const result = await deliverPaidOrder(...args);
    packageIds.push((result.profilePackage ?? result.lot)._id);
  }
  return { packageIds, count, quantity: count };
}

async function fulfillPaymentOrder(...args: Parameters<typeof deliverPaidOrder>) {
  if (mongoose.connection.readyState === 0 && (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true')) return deliverPackages(...args);
  return financialTransaction(async () => {
    // The paid claim may already exist after a worker crash. Commit delivery and
    // the fulfillment marker together so a retry can never grant the order twice.
    const order = await Payment.findOneAndUpdate(
      { orderId: args[0].orderId, status:'paid', fulfillmentStatus:{$ne:'fulfilled'} },
      { $set:{ fulfillmentStatus:'fulfilled', fulfilledAt:new Date() }, $unset:{fulfillmentError:1} },
      { returnDocument:'after' }
    );
    if (!order) {
      if (await Payment.exists({orderId:args[0].orderId, status:'paid', fulfillmentStatus:'fulfilled'}))
        return {alreadyFulfilled:true};
      throw new Error('Paid order required.');
    }
    const res = await deliverPackages(order);
    await settleOrderCommissions(order.orderId);
    return res;
  });
}

export async function deliverPaidOrder(
  paymentRecord: IPayment,
  actorUserId?: string,
  overrides?: {
    itemType?: string;
    quantity?: number;
    packageType?: 'pkg_30' | 'pkg_50';
    requirementId?: string;
    amountRupees?: number;
    agencyId?: string;
    walletSource?: string;
    walletDescription?: string;
  }
): Promise<any> {
  const itemType = paymentRecord.itemType || overrides?.itemType;
  const quantity = paymentRecord.metadata?.quantity ?? overrides?.quantity ?? 1;
  const packageType = (paymentRecord.metadata?.packageType || overrides?.packageType || 'pkg_30') as 'pkg_10' | 'pkg_30' | 'pkg_50' | 'pkg_100';
  const requirementId = paymentRecord.itemId || paymentRecord.metadata?.requirementId;
  const effectiveUserId = (paymentRecord.userId || actorUserId || '').toString();
  if (itemType === 'result_addon') return grantResultAddon(paymentRecord.orderId);
  if (itemType === 'ai_chiefs_subscription') {
    if (getTargetEnvironment() !== 'test' && paymentRecord.metadata?.gatewayMode !==
      (getTargetEnvironment()==='production'?'razorpay_live_mode':'razorpay_test_mode')) throw new Error('AI Chiefs payment environment mismatch.');
    return fulfillAiChiefsPurchase(paymentRecord);
  }
  if (itemType === 'workezzy_bundle') {
    if (getTargetEnvironment() !== 'test' && paymentRecord.metadata?.gatewayMode !==
      (getTargetEnvironment()==='production'?'razorpay_live_mode':'razorpay_test_mode')) throw new Error('Bundle payment environment mismatch.');
    return fulfillChiefBundleCapture(paymentRecord);
  }
  if (itemType === 'membership') {
    const plan = paymentRecord.metadata?.plan as keyof typeof membershipPlans;
    if (!Object.hasOwn(membershipPlans,plan) || plan === 'solo' || !paymentRecord.paymentId ||
      !paymentRecord.agencyId || paymentRecord.metadata?.version !== 1 ||
      paymentRecord.amountRupees !== membershipPlans[plan].basePrice ||
      paymentRecord.status !== 'paid' || paymentRecord.paymentMethod !== 'razorpay')
      throw new Error('Invalid paid membership terms.');
    const id = paymentRecord.agencyId.toString();
    if (!await activateMembership(id,plan,paymentRecord.paymentId,financialSession())) return {alreadyFulfilled:true};
    return BillingService.creditWallet(id,paymentRecord.amountRupees,'membership','Membership '+paymentRecord.orderId);
  }
  if (itemType === 'seat_membership') {
    return fulfillSeatMembershipPayment(paymentRecord, financialSession());
  }
  if (itemType === 'exchange_subscription') {
    const plan = String(paymentRecord.metadata?.packageType || overrides?.packageType || '') as ExchangePlanId;
    if (!paymentRecord.paymentId || !paymentRecord.agencyId || !['exchange_starter', 'exchange_pro', 'exchange_business'].includes(plan)) {
      throw new Error('Invalid Exchange subscription terms.');
    }
    return ExchangeService.activateSubscription(
      paymentRecord.agencyId.toString(),
      plan,
      paymentRecord.paymentId,
      paymentRecord.orderId,
      financialSession()
    );
  }

  if (itemType === 'requirement_slots') {
    const targetAgencyId = paymentRecord.agencyId?.toString() || overrides?.agencyId;
    if (!targetAgencyId) throw new Error('Agency ID required for slot purchase.');
    return BillingService.purchaseRequirementSlots(
      targetAgencyId,
      quantity,
      effectiveUserId,
      { paymentMethod: 'razorpay', skipLedger: true }
    );
  }
  if (itemType === 'profile_package') {
    const targetAgencyId = paymentRecord.agencyId?.toString() || overrides?.agencyId;
    if (!targetAgencyId) throw new Error('Agency ID required.');
    const pkgResult = await BillingService.purchaseProfilePackage(
      targetAgencyId,
      requirementId,
      packageType,
      effectiveUserId,
      { paymentMethod: 'razorpay', skipLedger: true }
    );
    if (requirementId) {
      await JobRequirement.findByIdAndUpdate(requirementId, {
        activePackageId: pkgResult.profilePackage._id,
      });
    }
    return pkgResult;
  }
  if (itemType === 'screening_package') {
    const targetAgencyId = paymentRecord.agencyId?.toString() || overrides?.agencyId;
    const screeningPkg = (paymentRecord.metadata?.packageType || overrides?.packageType || 'screen_50') as
      | 'screen_50'
      | 'screen_100'
      | 'screen_250'
      | 'screen_500'
      | 'screen_1000';
    if (!targetAgencyId) throw new Error('Agency ID required for screening package fulfillment.');
    return ScreeningCreditService.purchaseScreeningPackage(targetAgencyId, screeningPkg, effectiveUserId,
      { requirementId, pendingAssignment: !requirementId, scopeSource: paymentRecord.metadata?.scopeSource });
  }
  if (itemType === 'job_assist') {
    const cand = await Candidate.findOne({ userId: paymentRecord.userId || actorUserId });
    if (!cand) throw new Error('Candidate profile not found.');
    return JobAssistService.subscribeJobAssist(cand._id.toString(), (paymentRecord.userId || actorUserId || '').toString(), {
      paymentId: paymentRecord.paymentId,
      orderId: paymentRecord.orderId,
    });
  }
  if (itemType === 'resume_pro') {
    const cand = await Candidate.findOne({ userId: paymentRecord.userId || actorUserId });
    if (!cand) throw new Error('Candidate profile not found.');
    return CandidateMonetizationService.fulfillResumePro(
      cand._id.toString(),
      effectiveUserId,
      paymentRecord.paymentId || paymentRecord.orderId,
      financialSession()
    );
  }
  if (itemType === 'career_intelligence_apply' || itemType === 'resume_pro_upgrade') {
    const cand = await Candidate.findOne({ userId: paymentRecord.userId || actorUserId });
    if (!cand) throw new Error('Candidate profile not found.');
    return CandidateMonetizationService.fulfillCareerIntelligenceApply(
      cand._id.toString(),
      effectiveUserId,
      paymentRecord.paymentId || paymentRecord.orderId,
      paymentRecord.orderId,
      paymentRecord.amountRupees,
      paymentRecord.gstAmountRupees || 0,
      financialSession()
    );
  }
  if (itemType === 'wallet_topup') {
    const targetAgencyId = paymentRecord.agencyId?.toString() || overrides?.agencyId;
    if (!targetAgencyId) throw new Error('Agency ID required for wallet recharge.');
    const amount = Number(paymentRecord.amountRupees);
    return BillingService.creditWallet(
      targetAgencyId,
      amount,
      overrides?.walletSource || 'razorpay_topup',
      overrides?.walletDescription || `Online wallet recharge via Razorpay (${paymentRecord.paymentId || paymentRecord.orderId})`
    );
  }
  if (itemType === 'academy_course_purchase') {
    const targetCourseId = paymentRecord.itemId || paymentRecord.metadata?.courseId;
    if (!targetCourseId) throw new Error('Course ID required for Academy purchase fulfillment.');
    const course = await AcademyCourse.findById(targetCourseId).lean<any>();
    const validityDays = course?.accessValidityDays || 365;
    const enrollment = await AcademyEnrollment.findOneAndUpdate(
      { userId: paymentRecord.userId || actorUserId, courseId: targetCourseId },
      {
        $set: {
          paymentId: paymentRecord.paymentId,
          orderId: paymentRecord.orderId,
          enrollmentType: 'paid',
          status: 'active',
          enrolledAt: new Date(),
          expiresAt: new Date(Date.now() + validityDays * 86400000),
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
    await AcademyProgress.findOneAndUpdate(
      { userId: paymentRecord.userId || actorUserId, courseId: targetCourseId },
      { $setOnInsert: { completedLessonIds: [], progressPercent: 0, assessmentPassed: false, assessmentAttempts: 0 } },
      { upsert: true }
    );
    return enrollment;
  }
  throw new Error(`Unsupported itemType for fulfillment: ${itemType}`);
}

// 1. Create Razorpay Payment Order with GST calculation
router.get('/ai-chiefs/public-readiness',async(_req,res,next)=>{
  try{
    const pricing=await BillingService.getPricingSettings();
    const mode=chiefsCheckoutMode();
    return res.json({success:true,checkoutMode:mode,products:{'ai-cso':mode!=='disabled'&&!pricing.launchControls?.pauseNewPayments,'ai-ceo':chiefsCheckoutMode('ai-ceo')!=='disabled'&&!pricing.launchControls?.pauseNewPayments}});
  }catch(e){next(e);}
});
router.get('/ai-chiefs/quote',requireAuth,async(req:AuthenticatedRequest,res,next)=>{
  try{
    if(!req.user?.agencyId||req.user.role!==ROLES.AGENCY_ADMIN||req.organization?.role!=='owner')return res.status(403).json({success:false,message:'Business owner account required.'});
    const period=req.query.period;
    if(period!=='monthly'&&period!=='annual')return res.status(400).json({success:false,message:'Invalid billing period.'});
    const quote=await quoteAiChiefsPurchase(req.user.agencyId,String(req.query.sku||''),period);
    const pricing=await BillingService.getPricingSettings();
    const bill=BillingService.calculateGST(quote.amountRupees,pricing.gstRatePercent);
    return res.json({success:true,...quote,bill,checkoutEnabled:chiefsCheckoutMode(quote.sku)!=='disabled'&&!pricing.launchControls?.pauseNewPayments,mode:chiefsCheckoutMode(quote.sku)});
  }catch(e){if(e instanceof AiCsoError)return res.status(e.statusCode).json({success:false,message:e.message,code:e.code});next(e);}
});
router.get('/bundle/quote',requireAuth,async(req:AuthenticatedRequest,res,next)=>{
  try{
    if(!req.user?.agencyId||req.user.role!==ROLES.AGENCY_ADMIN||req.organization?.role!=='owner')return res.status(403).json({success:false,message:'Business owner account required.'});
    const pricing=await BillingService.getPricingSettings();
    const q=await quoteEligibleChiefBundle(req.user.agencyId,String(req.query.packageId||''),pricing);
    return res.json({success:true,...q});
  }catch(err){if(err instanceof PackageValidationError||err instanceof AiCsoError)return res.status(err.statusCode).json({success:false,message:err.message});next(err);}
});
router.post('/create-order', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  let seatOrderLock: string|undefined;
  let bundleOrderLock: Awaited<ReturnType<typeof acquireBundleCheckoutLock>>|undefined;
  try {
    const {
      itemType,
      quantity = 1,
      packageType = 'pkg_30',
      requirementId,
      amountRupees,
      courseId,
      acceptedPolicyVersion,
    } = req.body;

    if(itemType==='workezzy_bundle'){
      if(!req.user?.agencyId||req.user.role!==ROLES.AGENCY_ADMIN||req.organization?.role!=='owner')return res.status(403).json({success:false,message:'Business owner account required.'});
      if(req.body.policyAccepted!==true||req.body.policyVersion!=='v1.0-2026-12-15')return res.status(400).json({success:false,message:'Accept the current purchase policies.'});
      if(quantity!==1||amountRupees!==undefined||req.body.chiefBundleQuote!==undefined)return res.status(400).json({success:false,message:'Bundle order terms are server-controlled.'});
    } else if(itemType==='ai_chiefs_subscription'){
      if(!req.user?.agencyId||req.user.role!==ROLES.AGENCY_ADMIN||req.organization?.role!=='owner')return res.status(403).json({success:false,message:'Business owner account required.'});
      if(!['ai-ceo','ai-cso'].includes(String(req.body.sku||'')))return res.status(400).json({success:false,message:'Invalid AI Boardroom product.'});
      if(chiefsCheckoutMode(String(req.body.sku))==='disabled'||!RazorpayService.isLiveGatewayConfigured())return res.status(503).json({success:false,message:'Standalone AI Boardroom checkout is not enabled.'});
      if(req.body.policyAccepted!==true||req.body.policyVersion!=='v1.0-2026-12-15')return res.status(400).json({success:false,message:'Accept the current purchase policies.'});
    } else if (['requirement_slots', 'profile_package', 'screening_package', 'wallet_topup', 'seat_membership', 'exchange_subscription'].includes(itemType)) {
      const allowedRoles =
        ['seat_membership', 'exchange_subscription'].includes(itemType)
          ? [ROLES.AGENCY_ADMIN, ROLES.SUPER_ADMIN]
          : [ROLES.AGENCY_ADMIN, ROLES.RECRUITER, ROLES.SUPER_ADMIN];
      if (!req.user?.agencyId || !allowedRoles.includes(req.user.role as any)) {
        return res.status(403).json({ success: false, message: 'Forbidden: Agency authorization required for this order type.' });
      }
    } else if (['job_assist','resume_pro','career_intelligence_apply','resume_pro_upgrade'].includes(itemType)) {
      if(req.user?.role!==ROLES.CANDIDATE)return res.status(403).json({success:false,message:'Candidate account required for this product.'});
      if(itemType!=='job_assist'&&(req.body.policyAccepted!==true||req.body.policyVersion!=='v1.0-2026-12-15'))return res.status(400).json({success:false,message:'Accept the current purchase policies.'});
      const eligibility=await CandidateMonetizationService.validatePurchaseEligibility(req.user.userId,itemType);
      if(!eligibility.eligible)return res.status(409).json({success:false,code:eligibility.code,message:eligibility.message});
      if(itemType!=='job_assist'){
        bundleOrderLock=await acquireBundleCheckoutLock('candidate:'+req.user.userId);
        const pendingCandidateOrder=await Payment.exists({userId:req.user.userId,itemType:{$in:['resume_pro','career_intelligence_apply','resume_pro_upgrade']},$or:[
          {status:'created',expiresAt:{$gt:new Date()}},{status:'authorized'},{status:'paid',fulfillmentStatus:{$ne:'fulfilled'}}
        ]});
        if(pendingCandidateOrder)return res.status(409).json({success:false,message:'A candidate payment is already awaiting capture or delivery. Complete or reconcile it before paying again.'});
      }
    }

    const launchSettings =
      mongoose.connection.readyState === 1
        ? await SystemSettings.findOne().select('launchControls lastUpdatedBy').lean<any>()
        : null;
    if (launchSettings?.launchControls?.pauseNewPayments) {
      return res.status(503).json({ success: false, message: 'Payments are temporarily paused for maintenance.' });
    }
    const pricing = await BillingService.getPricingSettings();
    if (itemType && itemType !== 'academy_course_purchase' && itemType !== 'ai_chiefs_subscription' && itemType !== 'workezzy_bundle') {
      const recruitmentEnabled = pricing.launchControls?.recruitmentPaymentsEnabled ?? launchSettings?.launchControls?.recruitmentPaymentsEnabled;
      if (recruitmentEnabled === false) {
        return res.status(503).json({
          success: false,
          message: 'Recruitment payments are currently disabled by Super Admin.',
        });
      }
    }

    // pricing loaded above

    let baseAmount = 0;
    let effectiveGstRate = pricing.gstRatePercent;
    const isPackage = itemType === 'screening_package' || itemType === 'profile_package';
    if (isPackage && (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_PACKAGES)) {
      return res.status(400).json({ success: false, message: 'Choose between 1 and 100 whole packages.' });
    }
    const scopeSource = itemType === 'screening_package' ? req.body.scopeSource ?? 'external_app' : undefined;
    if (itemType === 'screening_package' &&
        !['external_app', 'private_cv', 'inbound_email'].includes(scopeSource)) {
      return res.status(400).json({ success: false, message: 'Choose a valid screening source.' });
    }
    if (['profile_package', 'screening_package'].includes(itemType) && requirementId != null) {
      if (typeof requirementId !== 'string' || !mongoose.isValidObjectId(requirementId)) {
        return res.status(400).json({ success: false, message: 'Invalid requirement.' });
      }
      if (!await JobRequirement.exists({ _id: requirementId, agencyId: req.user?.agencyId })) {
        return res.status(403).json({ success: false, message: 'Requirement unavailable for this agency.' });
      }
    }
    let resolvedItemId: string | undefined = requirementId;
    let resolvedTotalSeats: number | undefined;
    let seatMembershipTerms: ReturnType<typeof buildSeatMembershipTerms>|undefined;
    let chiefsQuote: Awaited<ReturnType<typeof quoteAiChiefsPurchase>> | undefined;
    let bundleQuote:ChiefBundleQuote|undefined;
    let bundleGatewayMode:string|undefined;
    if (itemType === 'requirement_slots') {
      const qty = Math.floor(Number(quantity));
      if (!Number.isFinite(qty) || qty < 1 || qty > 100) {
        return res.status(400).json({ success: false, message: 'Slot quantity must be an integer between 1 and 100.' });
      }
      baseAmount = pricing.requirementSlotPriceRupees * qty;
    } else if (itemType === 'profile_package') {
      if (!['pkg_10', 'pkg_30', 'pkg_50', 'pkg_100'].includes(packageType)) {
        return res.status(400).json({ success: false, message: 'Invalid packageType. Must be pkg_10, pkg_30, pkg_50, or pkg_100.' });
      }
      baseAmount = BillingService.resolveProfilePackageSpec(packageType, pricing).basePrice * quantity;
    } else if (itemType === 'screening_package') {
      if (!pricing.launchControls?.paidScreeningEnabled) {
        return res.status(503).json({
          success: false,
          message: 'Paid screening packages are not yet enabled.',
        });
      }
      if (!['screen_50', 'screen_100', 'screen_250', 'screen_500', 'screen_1000'].includes(packageType)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid screening packageType. Must be screen_50, screen_100, screen_250, screen_500, or screen_1000.',
        });
      }
      baseAmount = ScreeningCreditService.resolveScreeningPackageSpec(packageType, pricing).basePrice * quantity;
    } else if (itemType === 'seat_membership') {
      if (!req.user?.agencyId || req.organization?.role !== 'owner') return res.status(403).json({success:false,message:'Organization owner required.'});
      if(req.body.policyAccepted!==true||req.body.policyVersion!=='v1.0-2026-12-15')return res.status(400).json({success:false,message:'Accept the current purchase policies.'});
      const { config, gstRatePercent, enabled } = await getSeatMembershipConfig();
      if (!enabled) return res.status(503).json({success:false,message:'Seat membership is not yet enabled.'});
      const seats = Number(req.body?.seats ?? quantity ?? 0);
      if (!Number.isSafeInteger(seats) || seats <= config.freeSeatsPerOrg || seats > config.maxOrganizationSeats) return res.status(400).json({success:false,message:'Choose a valid whole paid seat count.'});
      const lockKey = req.user.agencyId;
      if(seatOrderInFlight.has(lockKey))return res.status(409).json({success:false,message:'Another seat checkout is in progress.'});
      seatOrderInFlight.add(lockKey); seatOrderLock=lockKey;
      if(await Payment.exists({agencyId:lockKey,itemType:'seat_membership',status:{$in:['created','authorized']},expiresAt:{$gt:new Date()}}))return res.status(409).json({success:false,message:'A pending seat checkout already exists. Wait until it expires or complete verification.'});
      await assertSeatMembershipPurchaseAllowed(lockKey,seats);
      seatMembershipTerms=buildSeatMembershipTerms(seats,config,gstRatePercent);
      const quote=calculateSeatMembershipPricing(seats,seatMembershipTerms.config,gstRatePercent);
      baseAmount=quote.basePriceRupees;
      effectiveGstRate=gstRatePercent;
      resolvedTotalSeats=quote.totalSeats;
    } else if (itemType === 'exchange_subscription') {
      const cfg = await ExchangeService.getWorkezzy3Config();
      if (!cfg.flags.exchangeEnabled) {
        return res.status(503).json({ success: false, message: 'Workezzy Exchange is currently disabled.' });
      }
      const planId = String(packageType || '') as ExchangePlanId;
      if (!['exchange_starter', 'exchange_pro', 'exchange_business'].includes(planId)) {
        return res.status(400).json({ success: false, message: 'Invalid Exchange plan. Must be exchange_starter, exchange_pro, or exchange_business.' });
      }
      const planSpec = cfg.plans[planId];
      if (!planSpec.enabled) {
        return res.status(503).json({ success: false, message: `${planSpec.name} is currently disabled.` });
      }
      baseAmount = planSpec.monthlyPriceRupees;
    } else if (itemType === 'job_assist') {
      baseAmount = pricing.jobAssistPriceRupees;
    } else if (itemType === 'resume_pro') {
      const cfg = await CandidateMonetizationService.getCandidateProductConfig();
      baseAmount = cfg.resumeProPriceRupees;
    } else if (itemType === 'career_intelligence_apply') {
      const cfg = await CandidateMonetizationService.getCandidateProductConfig();
      baseAmount = cfg.careerIntelligencePriceRupees;
    } else if (itemType === 'resume_pro_upgrade') {
      const quote = await CandidateMonetizationService.evaluateUpgradeEligibility(req.user!.userId);
      if (!quote.eligible) {
        return res.status(400).json({ success: false, code: quote.reason, message: 'Not eligible for Resume Pro upgrade.' });
      }
      baseAmount = quote.upgradePriceRupees;
    } else if(itemType==='ai_chiefs_subscription'){
      const period=req.body.period;
      if(period!=='monthly'&&period!=='annual')return res.status(400).json({success:false,message:'Invalid billing period.'});
      chiefsQuote=await quoteAiChiefsPurchase(req.user!.agencyId!,String(req.body.sku||''),period);
      baseAmount=chiefsQuote.amountRupees;resolvedItemId=chiefsQuote.sku;
    } else if(itemType==='workezzy_bundle'){
      const result=await quoteEligibleChiefBundle(req.user!.agencyId!,String(req.body.bundleId||''),pricing);
      if(!result.checkoutAvailable)return res.status(503).json({success:false,message:result.checkoutReason});
      bundleQuote=result.quote;checkBundleQuoteConsent(bundleQuote,req.body.bundleVersion,req.body.quotedTotalPaise,req.body.bundleReviewToken);
      baseAmount=bundleQuote.basePaise/100;resolvedItemId=bundleQuote.packageId;
      bundleGatewayMode=result.mode==='live'?'razorpay_live_mode':'razorpay_test_mode';
      bundleOrderLock=await acquireBundleCheckoutLock(req.user!.agencyId!);
      const existing=await findExistingBundleOrder(bundleQuote,req.user!.userId,bundleGatewayMode);
      if(existing){
        const bill=BillingService.calculateGST(existing.amountRupees,effectiveGstRate);
        return res.json({success:true,order_id:existing.orderId,amount:Math.round(existing.totalAmountRupees*100),currency:'INR',key_id:getRazorpayKeyId(),reused:true,order:{
          id:existing.orderId,amount:Math.round(existing.totalAmountRupees*100),currency:'INR',bill,
          paymentRecordId:existing._id,invoiceNumber:existing.invoiceNumber,keyId:getRazorpayKeyId(),mode:bundleGatewayMode,expiresAt:existing.expiresAt}});
      }
    } else if (itemType === 'wallet_topup') {
      const topup = Number(amountRupees);
      if (!Number.isFinite(topup) || topup < 100 || topup > 500_000) {
        return res.status(400).json({ success: false, message: 'Wallet top-up amount must be between ₹100 and ₹500,000.' });
      }
      baseAmount = topup;
    } else if (itemType === 'academy_course_purchase') {
      if (launchSettings?.launchControls?.academyPurchasesEnabled === false) {
        return res.status(503).json({ success: false, message: 'Academy purchases are temporarily paused.' });
      }
      if (!courseId || !mongoose.isValidObjectId(courseId)) {
        return res.status(400).json({ success: false, message: 'Valid courseId is required for Academy purchase.' });
      }
      const course = await AcademyCourse.findOne({ _id: courseId, isPublished: true }).lean<any>();
      if (!course) {
        return res.status(404).json({ success: false, message: 'Course not found or unpublished.' });
      }
      const existingEnrollment = await AcademyEnrollment.findOne({
        userId: req.user?.userId,
        courseId: course._id,
        status: 'active',
        $or: [{ expiresAt: { $exists: false } }, { expiresAt: { $gt: new Date() } }],
      }).lean();
      if (existingEnrollment) {
        return res.status(409).json({ success: false, message: 'You are already enrolled in this course.' });
      }
      baseAmount = course.priceRupees;
      effectiveGstRate = course.gstRatePercent ?? pricing.gstRatePercent;
      resolvedItemId = course._id.toString();
    } else {
      return res.status(400).json({ success: false, message: 'Invalid itemType specified.' });
    }

    const bill = BillingService.calculateGST(baseAmount, effectiveGstRate);
    if(bundleQuote&&(Math.round(bill.gstAmountRupees*100)!==bundleQuote.taxPaise||Math.round(bill.totalAmountRupees*100)!==bundleQuote.totalPaise))return res.status(409).json({success:false,message:'Bundle tax or price changed. Refresh quote.'});
    const explicitRefCode = normalizeReferralCode(req.body?.referralCode);
    const unifiedProduct = resolveUnifiedProduct(itemType);
    const skuOrPlan = String(chiefsQuote?.sku || resolvedItemId || packageType || itemType);
    let resolvedReferralCode = '';
    if (explicitRefCode) {
      const validated = await validateReferralCodeForCheckout({
        referralCode: explicitRefCode,
        product: unifiedProduct,
        skuOrPlan,
        buyerUserId: req.user?.userId,
        buyerEmail: req.user?.email,
        buyerAgencyId: req.user?.agencyId,
      });
      resolvedReferralCode = validated.referralCode;
    } else if (mongoose.connection.readyState === 1 && req.user?.userId) {
      const attr = await ReferralAttribution.findOne({ referredUserId: req.user.userId, expiresAt: { $gt: new Date() } }).lean<any>();
      if (attr?.referralCode) {
        try {
          const validated = await validateReferralCodeForCheckout({
            referralCode: attr.referralCode,
            product: unifiedProduct,
            skuOrPlan,
            buyerUserId: req.user.userId,
            buyerEmail: req.user.email,
            buyerAgencyId: req.user.agencyId,
          });
          resolvedReferralCode = validated.referralCode;
        } catch {
          // Ignore stale/ineligible background attribution
        }
      }
    }
    const invoiceNumber = `INV-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;
    const gatewayOrder = await RazorpayService.createGatewayOrder({
      amountPaise: Math.round(bill.totalAmountRupees * 100),
      currency: 'INR',
      receipt: invoiceNumber,
      notes: { itemType, userId: String(req.user?.userId || '') },
    });
    if((chiefsQuote||bundleQuote)&&(gatewayOrder.amount!==Math.round(bill.totalAmountRupees*100)||gatewayOrder.currency!=='INR'))return res.status(503).json({success:false,message:'Payment provider amount or currency mismatch.'});
    if(bundleQuote&&gatewayOrder.mode!==bundleGatewayMode)return res.status(503).json({success:false,message:'Bundle gateway mode mismatch.'});
    if(chiefsQuote&&gatewayOrder.mode!==(chiefsCheckoutMode(chiefsQuote.sku)==='live'?'razorpay_live_mode':'razorpay_test_mode'))return res.status(503).json({success:false,message:'AI Chiefs gateway mode mismatch.'});
    const orderId = gatewayOrder.id;
    const expiresAt = new Date(Date.now() + ORDER_TTL_MS);

    // Create preliminary payment order record
    const payment = await Payment.create({
      orderId,
      userId: req.user?.userId,
      agencyId: req.user?.agencyId,
      itemType,
      itemId: resolvedItemId,
      amountRupees: bill.basePriceRupees,
      gstAmountRupees: bill.gstAmountRupees,
      totalAmountRupees: bill.totalAmountRupees,
      currency: 'INR',
      status: 'created',
      fulfillmentStatus: 'pending',
      expiresAt,
      invoiceNumber,
      ...((acceptedPolicyVersion || ((chiefsQuote||bundleQuote||seatMembershipTerms) && req.body.policyVersion))
        ? { acceptedPolicyVersion: String(acceptedPolicyVersion || req.body.policyVersion).slice(0, 60), acceptedPoliciesAt: new Date() }
        : {}),
      metadata: {
        quantity,
        ...(isPackage ? { paidPackageCount: quantity } : {}),
        ...(resolvedTotalSeats ? { totalSeats: resolvedTotalSeats, seatMembershipTerms } : {}),
        packageType,
        requirementId,
        scopeSource,
        gatewayMode: gatewayOrder.mode,
        ...(bundleQuote?{chiefBundleQuote:bundleQuote}:{}),
        ...(chiefsQuote?{sku:chiefsQuote.sku,period:chiefsQuote.period,months:chiefsQuote.months,maxEmployees:chiefsQuote.maxEmployees}:{}),
        ...(resolvedReferralCode ? { referralCode: resolvedReferralCode } : {}),
      },
    });
    if (resolvedReferralCode && mongoose.connection.readyState === 1) {
      const priorPaid = await Payment.exists({
        userId: req.user?.userId,
        itemType,
        status: { $in: ['paid', 'refunded'] },
        orderId: { $ne: orderId },
      });
      await snapshotOrderReferral({
        orderId,
        product: unifiedProduct,
        skuOrPlan,
        buyerAccountRef: `user:${String(req.user?.userId || '')}`,
        referralCode: resolvedReferralCode,
        buyerUserId: req.user?.userId,
        buyerEmail: req.user?.email,
        buyerAgencyId: req.user?.agencyId,
        isRenewal: Boolean(priorPaid),
        eligibleAmountPaise: Math.round(bill.basePriceRupees * 100),
        gstAmountPaise: Math.round(bill.gstAmountRupees * 100),
        totalPaidPaise: Math.round(bill.totalAmountRupees * 100),
      });
    }
 res.json({
      success: true,
      order_id: orderId,
      ...(resolvedReferralCode ? { referralCode: resolvedReferralCode } : {}),
      amount: gatewayOrder.amount,
      currency: 'INR',
      key_id: getRazorpayKeyId(),
      order: {
        id: orderId,
        amount: gatewayOrder.amount, // in paise for Razorpay
        currency: 'INR',
        bill,
        paymentRecordId: payment._id,
        invoiceNumber,
        keyId: getRazorpayKeyId(),
        mode: gatewayOrder.mode,
        expiresAt,
      },
    });
  } catch (err: any) {
    if (err instanceof ReferralError) return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
if(err instanceof PackageValidationError)return res.status(err.statusCode).json({success:false,message:err.message});
    if(err instanceof AiCsoError)return res.status(err.statusCode).json({success:false,message:err.message,code:err.code});
    if (err instanceof RazorpayBadRequestError) {
      return res.status(400).json({ success: false, error: err.message, message: err.message });
    }
    if (err instanceof RazorpayIntegrationError) {
      return res.status(err.statusCode).json({ success: false, error: err.message, message: err.message });
    }
    if (err instanceof RazorpayUnavailableError) {
      return res.status(503).json({ success: false, error: err.message, message: err.message });
    }
    if(itemTypeOrSeatError(req.body?.itemType,err))return res.status(err.statusCode).json({success:false,message:err.message});
    next(err);
  } finally { if(seatOrderLock)seatOrderInFlight.delete(seatOrderLock); if(bundleOrderLock)await releaseBundleCheckoutLock(bundleOrderLock).catch(()=>{}); }
});

// 2. Verify Razorpay Payment Signature and Fulfill Service
router.post(['/verify', '/verify-payment'], requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.userId) {
      return res.status(401).json({ success: false, message: 'Authentication required.' });
    }

    const {
      orderId: camelOrderId,
      paymentId: camelPaymentId,
      signature: camelSignature,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      itemType: bodyItemType,
      quantity: bodyQuantity,
      packageType: bodyPackageType,
      requirementId: bodyRequirementId,
      amountRupees: bodyAmountRupees,
      currency: bodyCurrency,
    } = req.body;

    const orderId = camelOrderId || razorpay_order_id;
    const paymentId = camelPaymentId || razorpay_payment_id;
    const signature = camelSignature || razorpay_signature;

    if (!orderId || !paymentId || !signature) {
      return res.status(400).json({ success: false, message: 'Order ID, Payment ID, and signature are required.' });
    }

    if (bodyCurrency && String(bodyCurrency).toUpperCase() !== 'INR') {
      return res.status(400).json({ success: false, message: 'Unsupported payment currency. Only INR is accepted.' });
    }

    const existingPayment = await Payment.findOne({ orderId });
    if (!existingPayment) {
      return res.status(404).json({ success: false, message: 'Payment order record not found.' });
    }

    if(['ai_chiefs_subscription','workezzy_bundle'].includes(existingPayment.itemType)&&req.user.role!==ROLES.SUPER_ADMIN&&(String(existingPayment.userId)!==req.user.userId||String(existingPayment.agencyId)!==req.user.agencyId||req.organization?.role!=='owner'))return res.status(403).json({success:false,message:'Purchasing owner required.'});
    const signedCaptureOnly=['ai_chiefs_subscription','workezzy_bundle'].includes(existingPayment.itemType);
    if(signedCaptureOnly&&existingPayment.paymentId&&existingPayment.paymentId!==paymentId)return res.status(400).json({success:false,message:'Payment ID does not match the recorded gateway order.'});
    // Verify caller owns this payment order (if ownership fields are present on the record)
    const ownerUserId = existingPayment.userId?.toString();
    const ownerAgencyId = existingPayment.agencyId?.toString();
    if (
      req.user.role !== ROLES.SUPER_ADMIN &&
      ownerUserId &&
      ownerUserId !== req.user.userId &&
      (!ownerAgencyId || ownerAgencyId !== req.user.agencyId)
    ) {
      return res.status(403).json({ success: false, message: 'Forbidden: You do not own this payment order.' });
    }

    // Validate cryptographic signature BEFORE any already-paid short-circuit
    const isValidSignature = RazorpayService.verifyCheckoutSignature(orderId, paymentId, signature);
    if (!isValidSignature) {
      return res.status(400).json({ success: false, message: 'Invalid Razorpay payment signature.' });
    }

    // Idempotency Protection: If already marked paid and fulfilled, return without repeating fulfillment
    if (existingPayment.status === 'refunded') {
      return res.status(409).json({success:false,message:'A refunded order cannot be fulfilled again.'});
    }
    if (existingPayment.status === 'paid' && existingPayment.fulfillmentStatus === 'pending') {
      return res.status(202).json({success:false,pending:true,message:'Payment received. Fulfillment is pending reconciliation.'});
    }
    if (existingPayment.status === 'paid' && existingPayment.fulfillmentStatus !== 'failed') {
      return res.json({
        success: true,
        message: 'Payment was already verified and fulfilled.',
        alreadyFulfilled: true,
        invoiceNumber: existingPayment.invoiceNumber,
      });
    }

    // Reject expired unfulfilled orders
    if (
      existingPayment.status === 'created' &&
      existingPayment.expiresAt &&
      new Date(existingPayment.expiresAt).getTime() < Date.now()
    ) {
      return res.status(410).json({
        success: false,
        message: 'Payment order has expired. Please create a new order.',
      });
    }

    // Prevent paymentId replay across different orders, users, or agencies
    if (mongoose.connection.readyState === 1) {
      const replayedPayment = await Payment.findOne({
        paymentId,
        status: 'paid',
        orderId: { $ne: orderId },
      }).lean();
      if (replayedPayment) {
        return res.status(409).json({
          success: false,
          message: 'This Razorpay paymentId has already been applied to another order.',
        });
      }
    }

    // Reject client-tampered amount if explicitly passed
    if (
      bodyAmountRupees !== undefined &&
      existingPayment.amountRupees !== undefined &&
      Number(bodyAmountRupees) !== Number(existingPayment.amountRupees) &&
      Number(bodyAmountRupees) !== Number(existingPayment.totalAmountRupees)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Payment amount mismatch against server-side order record.',
      });
    }

    // Signature already verified above before any idempotent short-circuit

    if ((signedCaptureOnly||RazorpayService.isLiveGatewayConfigured()) && existingPayment.status !== 'paid') {
      // Checkout authenticates the order/payment pair. Only a signed capture confirms settlement.
      return res.status(202).json({ success:false, pending:true, message:'Waiting for verified payment capture.' });
    }

    if (inFlightOrders.has(orderId)) {
      if(signedCaptureOnly)return res.status(202).json({success:false,pending:true,message:'Verified payment processing is in progress.'});
      return res.json({
        success: true,
        message: 'Payment was already verified and fulfilled.',
        alreadyFulfilled: true,
        invoiceNumber: existingPayment.invoiceNumber,
      });
    }
    inFlightOrders.add(orderId);

    try {
      const isRetryAfterFailure =
        existingPayment.status === 'paid' && existingPayment.fulfillmentStatus === 'failed';

      if (!isRetryAfterFailure) {
        // Atomically claim the order before executing fulfillment
        const claimed = await Payment.findOneAndUpdate(
          { orderId, status: { $nin: ['paid','refunded'] } },
          {
            paymentId,
            signature,
            status: 'paid',
            paymentMethod: 'razorpay',
          }
        );

        if (!claimed) {
          if(signedCaptureOnly)return res.status(202).json({success:false,pending:true,message:'Verified payment processing is pending.'});
          return res.json({
            success: true,
            message: 'Payment was already verified and fulfilled.',
            alreadyFulfilled: true,
            invoiceNumber: existingPayment.invoiceNumber,
          });
        }
      }

      existingPayment.paymentId = paymentId;
      existingPayment.signature = signature;
      existingPayment.status = 'paid';
      existingPayment.paymentMethod = 'razorpay';

      let fulfillmentResult: any = {};
      try {
        fulfillmentResult = await fulfillPaymentOrder(existingPayment, req.user.userId, {
          itemType: bodyItemType,
          quantity: bodyQuantity,
          packageType: bodyPackageType,
          requirementId: bodyRequirementId,
          amountRupees: bodyAmountRupees !== undefined ? Number(bodyAmountRupees) : undefined,
          agencyId: req.user?.agencyId,
        });
        if (mongoose.connection.readyState === 1) {
          await Payment.updateOne(
            { orderId },
            { $set: { fulfillmentStatus: 'fulfilled', fulfilledAt: new Date(), fulfillmentError: null } }
          );
        } else {
          existingPayment.fulfillmentStatus = 'fulfilled';
          existingPayment.fulfilledAt = new Date();
        }
      } catch (fulfillErr: any) {
        if (mongoose.connection.readyState === 1) {
          await Payment.updateOne(
            { orderId, fulfillmentStatus:{$ne:'fulfilled'} },
            { $set: { fulfillmentStatus: 'failed', fulfillmentError: fulfillErr?.message || 'Fulfillment failed' } }
          );
        } else {
          existingPayment.fulfillmentStatus = 'failed';
          existingPayment.fulfillmentError = fulfillErr?.message || 'Fulfillment failed';
        }
        throw fulfillErr;
      } res.json({
        success: true,
        message: 'Payment verified and service successfully activated.',
        fulfillment: fulfillmentResult,
      });
    } finally {
      inFlightOrders.delete(orderId);
    }
  } catch (err) {
    next(err);
  }
});

// 3. Razorpay Webhook Handler with Idempotent Delivery Protection
router.post('/webhook', async (req, res, next) => {
  try {
    const enforceSignature = process.env.NODE_ENV !== 'test' || process.env.STRICT_WEBHOOK_CHECK === 'true' ||
      RazorpayService.isLiveGatewayConfigured() || Boolean(req.headers['x-razorpay-signature']);
    const signature = req.headers['x-razorpay-signature'] as string | undefined;

    if (enforceSignature) {
      if (!signature) {
        return res.status(401).json({ success: false, message: 'Missing Razorpay webhook signature.' });
      }

      const rawPayload: Buffer | string = (req as any).rawBody instanceof Buffer
        ? (req as any).rawBody
        : Buffer.isBuffer(req.body) ? req.body : JSON.stringify(req.body);

      if (!RazorpayService.verifyWebhookSignature(rawPayload, signature)) {
        return res.status(400).json({ success: false, message: 'Invalid webhook signature.' });
      }
    }

    if (Buffer.isBuffer(req.body)) req.body=JSON.parse(req.body.toString('utf8'));
    const event = req.body.event;
    const payload = req.body.payload || {};
    const paymentEntity = payload.payment?.entity || {};
    const orderEntity = payload.order?.entity || {};

    const paymentId = paymentEntity.id || payload.refund?.entity?.payment_id || payload.dispute?.entity?.payment_id || req.body.paymentId;
    const orderId = paymentEntity.order_id || orderEntity.id || req.body.orderId ||
      (['refund.processed', 'payment.dispute.created', 'payment.dispute.lost'].includes(event) && paymentId ? (await Payment.findOne({ paymentId }))?.orderId || (await CyberCustomerPayment.findOne({ paymentId }))?.orderId : undefined);
    const eventId = (req.headers['x-razorpay-event-id'] as string) || `${event || 'unknown'}:${orderId || ''}:${paymentId || ''}`;

    console.log(`[Razorpay Webhook] Processing event: ${event} for order: ${orderId}, payment: ${paymentId}`);

    if (orderId) {
      const paymentRecord = await Payment.findOne({ orderId });
      if (!paymentRecord && mongoose.connection.readyState === 1 && await handleCyberPaymentWebhook(event, orderId, paymentEntity, payload.refund?.entity)) {
        return res.json({status:'ok',received:true});
      }

      if (paymentRecord) {
        const secureNativeCapture=['ai_chiefs_subscription','workezzy_bundle','seat_membership'].includes(paymentRecord.itemType);
        const captureEvent=['payment.captured','order.paid'].includes(event);
        const retryNativeCapture=secureNativeCapture&&captureEvent&&paymentRecord.status==='paid'&&paymentRecord.fulfillmentStatus!=='fulfilled';
        // Paid native orders may be retried after a crash between the durable claim and
        // transaction. A replay is accepted only for the exact signed captured payment.
        if(secureNativeCapture&&(captureEvent||event==='payment.authorized')){
          if(!signature)return res.status(401).json({success:false,message:'Missing Razorpay webhook signature.'});
          if(!paymentId||paymentEntity.id!==paymentId||paymentEntity.order_id!==orderId||paymentEntity.currency!=='INR'||
             paymentEntity.amount!==Math.round(paymentRecord.totalAmountRupees*100)||
             (captureEvent&&paymentEntity.status!=='captured')||
             (paymentRecord.paymentId&&paymentRecord.paymentId!==paymentId))
            return res.status(400).json({success:false,message:'Incomplete or inconsistent capture data.'});
          if(['paid','refunded'].includes(paymentRecord.status)&&(!paymentRecord.paymentId||paymentRecord.paymentId!==paymentId))
            return res.status(400).json({success:false,message:'Captured payment identity mismatch.'});
        }
        if (!retryNativeCapture && Array.isArray(paymentRecord.processedWebhookEvents) && paymentRecord.processedWebhookEvents.includes(eventId)) {
          console.log(`[Razorpay Webhook] Duplicate event ${eventId} ignored for order ${orderId}.`);
          return res.json({ status: 'ok', message: 'Webhook event already processed (idempotent).' });
        }

        // Payment authorized (not captured): record state only, NEVER fulfill entitlements
        if (event === 'payment.authorized') {
          if (paymentRecord.status === 'created') {
            paymentRecord.status = 'authorized';
            paymentRecord.paymentId = paymentId || paymentRecord.paymentId;
            paymentRecord.processedWebhookEvents = [...(paymentRecord.processedWebhookEvents || []), eventId];
            await paymentRecord.save();
          }
          return res.json({ status: 'ok', message: 'Payment authorized recorded (awaiting capture).' });
        }

        // IDEMPOTENCY CHECK: If already marked paid and webhook repeats 'order.paid' or 'payment.captured'
        if (['payment.captured', 'order.paid'].includes(event)) {
          if ((!retryNativeCapture&&paymentRecord.status === 'paid') || paymentRecord.status === 'refunded' || inFlightOrders.has(orderId)) {
            console.log(`[Razorpay Webhook] Duplicate delivery ignored for order ${orderId} (already fulfilled).`);
            return res.json({ status: 'ok', message: 'Webhook event already processed (idempotent).' });
          }

          if ((secureNativeCapture||RazorpayService.isLiveGatewayConfigured()) && (!paymentId || paymentEntity.status !== 'captured' ||
              paymentEntity.order_id !== orderId || paymentEntity.currency !== 'INR' ||
              paymentEntity.amount !== Math.round(paymentRecord.totalAmountRupees * 100))) {
            return res.status(400).json({ success:false, message:'Incomplete or inconsistent capture data.' });
          }
          // Validate server-side amount, currency, and gateway status when provided in Razorpay payload
          if (paymentEntity.currency && String(paymentEntity.currency).toUpperCase() !== 'INR') {
            return res.status(400).json({ success: false, message: 'Webhook payment currency mismatch.' });
          }
          const expectedRupees = paymentRecord.totalAmountRupees ?? paymentRecord.amountRupees;
          if (typeof paymentEntity.amount === 'number' && typeof expectedRupees === 'number') {
            if (Math.round(expectedRupees * 100) !== paymentEntity.amount) {
              return res.status(400).json({ success: false, message: 'Webhook payment amount mismatch.' });
            }
          }
          if (event === 'payment.captured' && paymentEntity.status && paymentEntity.status !== 'captured') {
            return res.status(400).json({ success: false, message: 'Webhook payment is not in captured status.' });
          }

          // Cross-order paymentId replay check
          if (paymentId && mongoose.connection.readyState === 1) {
            const replayed = await Payment.findOne({ paymentId, orderId: { $ne: orderId } }).lean();
            if (replayed) {
              return res.status(409).json({ success: false, message: 'Webhook paymentId already applied to another order.' });
            }
          }

          inFlightOrders.add(orderId);
          try {
            if (mongoose.connection.readyState === 1) {
              if(!retryNativeCapture){
                const claimed = await Payment.findOneAndUpdate(
                  { orderId, status: { $nin: ['paid','refunded'] }, processedWebhookEvents: { $ne: eventId } },
                  {
                    $set: { status: 'paid', paymentMethod: 'razorpay', paymentId: paymentId || paymentRecord.paymentId },
                    $addToSet: { processedWebhookEvents: eventId },
                  },{returnDocument:'after'}
                );
                if (!claimed) {
                  const current=secureNativeCapture?await Payment.findOne({orderId,status:'paid',paymentId,fulfillmentStatus:{$ne:'fulfilled'}}):null;
                  if(!current)return res.json({status:'ok',message:'Webhook event already processed (idempotent).'});
                }
              }
            } else {
              paymentRecord.status = 'paid';
              paymentRecord.paymentMethod = 'razorpay';
              paymentRecord.paymentId = paymentId || paymentRecord.paymentId;
              paymentRecord.processedWebhookEvents = [...(paymentRecord.processedWebhookEvents || []), eventId];
            }

            paymentRecord.paymentId = paymentId || paymentRecord.paymentId;
            let fulfillmentResult: any = {};
            try {
              fulfillmentResult = await fulfillPaymentOrder(paymentRecord, undefined, {
                walletSource: 'razorpay_webhook',
                walletDescription: `Wallet recharge confirmed via webhook (${paymentId})`,
              });
              if (mongoose.connection.readyState !== 1) {
                paymentRecord.fulfillmentStatus = 'fulfilled';
                paymentRecord.fulfilledAt = new Date();
                paymentRecord.metadata = { ...paymentRecord.metadata, webhookFulfillment: fulfillmentResult };
                await paymentRecord.save();
              } else {
                await Payment.updateOne(
                  { orderId },
                  {
                    $set: {
                      fulfillmentStatus: 'fulfilled',
                      fulfilledAt: new Date(),
                      fulfillmentError: null,
                      'metadata.webhookFulfillment': fulfillmentResult,
                    },
                  }
                );
              }
            } catch (fulfillErr: any) {
              if (mongoose.connection.readyState !== 1) {
                paymentRecord.fulfillmentStatus = 'failed';
                paymentRecord.fulfillmentError = fulfillErr?.message || 'Webhook fulfillment failed';
                await paymentRecord.save();
              } else {
                await Payment.updateOne(
                  { orderId, fulfillmentStatus:{$ne:'fulfilled'} },
                  { $set: { fulfillmentStatus: 'failed', fulfillmentError: fulfillErr?.message || 'Webhook fulfillment failed' } }
                );
              }
              throw fulfillErr;
            }
          } finally {
            inFlightOrders.delete(orderId);
          }
        } else if (event === 'payment.failed' && ['created','authorized'].includes(paymentRecord.status)) {
          paymentRecord.status = 'failed';
          paymentRecord.metadata = {
            ...paymentRecord.metadata,
            failureReason: paymentEntity.error_description || 'Payment failed at gateway.',
          };
          await paymentRecord.save();
        } else if (event === 'refund.processed') {
          const refund = payload.refund?.entity;
          if (!refund?.payment_id || refund.payment_id !== paymentRecord.paymentId || refund.currency !== 'INR') {
            return res.status(400).json({success:false,message:'Refund scope mismatch.'});
          }
          await postRefundAndEntitlements(orderId, refund.id, refund.amount, 'webhook');

          await AuditLog.create({
            userRole: 'system',
            action: 'PAYMENT_REFUND_PROCESSED',
            entityType: 'Payment',
            entityId: paymentRecord._id.toString(),
            details: { orderId, paymentId, refundId:refund.id, amountPaise:refund.amount },
          });
        } else if (['payment.dispute.created', 'payment.dispute.lost'].includes(event)) {
          const dispute = payload.dispute?.entity || {};
          const totalPaise = Math.round((paymentRecord.totalAmountRupees || 0) * 100);
          await reverseOrderCommissions({
            orderId,
            refundedPaise: Number(dispute.amount || totalPaise),
            totalPaidPaise: totalPaise,
            reason: 'Razorpay chargeback (' + event + ')',
            isChargeback: true,
            eventId,
          });
        }
      }
    }

    if (orderId && ['payment.dispute.created', 'payment.dispute.lost'].includes(event) && mongoose.connection.readyState === 1) {
      const cyberOrder = await CyberCustomerPayment.findOne({ orderId }).lean<any>();
      if (cyberOrder) {
        await reverseOrderCommissions({
          orderId,
          refundedPaise: Number(payload.dispute?.entity?.amount || cyberOrder.totalPaise),
          totalPaidPaise: cyberOrder.totalPaise,
          reason: 'Cyber THaD chargeback (' + event + ')',
          isChargeback: true,
          eventId,
        });
      }
    }
    if (!orderId && event === 'refund.processed' && mongoose.connection.readyState === 1 &&
        await handleCyberPaymentWebhook(event, undefined, paymentEntity, payload.refund?.entity)) {
      return res.json({status:'ok',received:true});
    } res.json({ status: 'ok', received: true, event });
  } catch (err) {
    next(err);
  }
});

// 4. Payment Refund and Reconciliation (Super Admin Only)
router.post('/refund', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req: AuthenticatedRequest, res, next) => {
  try {
    const { orderId, reason } = req.body;
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'orderId is required for refund processing.' });
    }

    const payment = await Payment.findOne({ orderId });
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Payment record not found.' });
    }

    if (payment.status !== 'paid') {
      return res.status(400).json({
        success: false,
        message: `Cannot refund payment with current status: ${payment.status}`,
      });
    }

    const refundAmount = Number(payment.totalAmountRupees || 0);
    const alreadyRefunded = Number(payment.refundedAmountRupees || 0);
    if (alreadyRefunded >= refundAmount) {
      return res.status(409).json({ success: false, message: 'This payment has already been fully refunded.' });
    }

    if (payment.paymentMethod === 'razorpay' || payment.paymentMethod === 'wallet') {
      return res.status(409).json({success:false,message:'Use the reviewed refund workflow for collected payments.'});
    }
    payment.status = 'refunded';
    payment.refundedAmountRupees = refundAmount;
    payment.metadata = {
      ...payment.metadata,
      refundReason: reason || 'Administrative refund initiated by Super Admin',
      refundedAt: new Date(),
      refundedBy: req.user?.userId,
    };
    await payment.save();

    await AuditLog.create({
      userId: req.user?.userId,
      userRole: req.user?.role,
      action: 'ADMIN_INITIATED_PAYMENT_REFUND',
      entityType: 'Payment',
      entityId: payment._id.toString(),
      details: { orderId, amountRupees: payment.totalAmountRupees, reason },
    }); res.json({
      success: true,
      message: `Payment order ${orderId} refunded successfully.`,
      payment,
    });
  } catch (err) {
    next(err);
  }
});

// 4. Payment History and Invoices
router.get('/history', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const query: any = {};
    if (req.user?.agencyId) {
      query.agencyId = req.user.agencyId;
    } else {
      query.userId = req.user?.userId;
    }

    if(req.user?.agencyId&&req.user.role!==ROLES.SUPER_ADMIN)query.$or=[{itemType:{ $nin:['ai_chiefs_subscription','workezzy_bundle']}},...(req.organization?.role==='owner'?[{userId:req.user.userId}]:[])];
    const payments = await Payment.find(query).sort({ createdAt: -1 }).limit(50); res.json({ success: true, payments });
  } catch (err) {
    next(err);
  }
});

// 5. Payment Reconciliation Report (Super Admin Only)
router.get('/cyber-thad/reconcile',requireAuth,requireRole(ROLES.SUPER_ADMIN),async(_req,res,next)=>{
  try{
    const orders=await CyberCustomerPayment.find({}).select('orderId invoiceNumber planCode status basePaise gstPaise totalPaise refundedPaise mode fulfilledAt createdAt updatedAt').sort({createdAt:-1}).limit(100).lean();
    return res.json({success:true,orders});
  }catch(e){next(e);}
});
router.get('/reconcile', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (_req: AuthenticatedRequest, res, next) => {
  try {
    const staleThreshold = new Date(Date.now() - ORDER_TTL_MS);

    const [paidWithoutFulfillment, stuckPendingOrders, failedPayments, duplicatePaymentIds] = await Promise.all([
      Payment.find({ status: 'paid', fulfillmentStatus: { $in: ['failed', 'pending'] } })
        .sort({ updatedAt: -1 })
        .limit(100)
        .lean(),
      Payment.find({ status: { $in: ['created', 'authorized'] }, createdAt: { $lt: staleThreshold } })
        .sort({ createdAt: -1 })
        .limit(100)
        .lean(),
      Payment.find({ status: 'failed' })
        .sort({ updatedAt: -1 })
        .limit(100)
        .lean(),
      mongoose.connection.readyState === 1
        ? Payment.aggregate([
            { $match: { paymentId: { $exists: true, $ne: null } } },
            { $group: { _id: '$paymentId', count: { $sum: 1 }, orderIds: { $push: '$orderId' } } },
            { $match: { count: { $gt: 1 } } },
          ])
        : Promise.resolve([]),
    ]); res.json({
      success: true,
      summary: {
        paidWithoutFulfillmentCount: paidWithoutFulfillment.length,
        stuckPendingOrdersCount: stuckPendingOrders.length,
        failedPaymentsCount: failedPayments.length,
        duplicatePaymentIdsCount: duplicatePaymentIds.length,
      },
      paidWithoutFulfillment,
      stuckPendingOrders,
      failedPayments,
      duplicatePaymentIds,
    });
  } catch (err) {
    next(err);
  }
});

// 6. Manual Safe Retry of Paid-but-Unfulfilled Order (Super Admin Only)
router.post('/reconcile/:orderId/retry', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req: AuthenticatedRequest, res, next) => {
  try {
    const orderId = req.params.orderId as string;
    const payment = await Payment.findOne({ orderId });
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Payment order not found.' });
    }
    if (payment.status !== 'paid') {
      return res.status(400).json({ success: false, message: `Cannot retry fulfillment for payment status: ${payment.status}` });
    }
    if (payment.fulfillmentStatus === 'fulfilled') {
      return res.json({ success: true, message: 'Order is already fulfilled.', alreadyFulfilled: true });
    }

    const fulfillmentResult = await fulfillPaymentOrder(payment, req.user?.userId);
    payment.fulfillmentStatus = 'fulfilled';
    payment.fulfilledAt = new Date();
    payment.fulfillmentError = undefined;
    await payment.save();

    await AuditLog.create({
      userId: req.user?.userId,
      userRole: req.user?.role,
      action: 'ADMIN_PAYMENT_FULFILLMENT_RETRY',
      entityType: 'Payment',
      entityId: payment._id.toString(),
      details: { orderId, itemType: payment.itemType },
    }); res.json({
      success: true,
      message: `Successfully retried fulfillment for order ${orderId}.`,
      fulfillment: fulfillmentResult,
    });
  } catch (err) {
    next(err);
  }
});

// 7. Customer Receipt / Invoice Details (Owner or Super Admin)
router.get('/:orderId/receipt', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const payment = await Payment.findOne({ orderId: req.params.orderId }).lean<any>();
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Payment order not found.' });
    }
    if(!scopedNativeOwner(req,payment))return res.status(403).json({success:false,message:'Purchasing owner required.'});
    const isOwner =
      payment.userId?.toString() === req.user?.userId ||
      (req.user?.agencyId && payment.agencyId?.toString() === req.user.agencyId);
    if (!isOwner && req.user?.role !== ROLES.SUPER_ADMIN) {
      return res.status(403).json({ success: false, message: 'Forbidden: You cannot access this receipt.' });
    }

    let productTitle: string = payment.itemType;
    if(payment.itemType==='workezzy_bundle')productTitle='Workezzy AI Boardroom Bundle - '+(payment.metadata?.chiefBundleQuote?.lines||[]).map((line:any)=>line.item.label).join(' + ');
    if (payment.itemType === 'academy_course_purchase' && payment.itemId) {
      const course = await AcademyCourse.findById(payment.itemId).select('title').lean<any>();
      if (course?.title) productTitle = `Workezzy Academy — ${course.title}`;
    } else if (payment.itemType === 'job_assist') {
      productTitle = 'Workezzy Job Assist (6 Months)';
    } else if (payment.itemType === 'requirement_slots') {
      productTitle = `Agency Requirement Slot(s) x${payment.metadata?.quantity || 1}`;
    } else if (payment.itemType === 'profile_package') {
      productTitle = `Profile Package (${payment.metadata?.packageType || 'pkg_30'}) × ${payment.metadata?.paidPackageCount ?? 1}`;
    } else if (payment.itemType === 'screening_package') {
      productTitle = `Screening Package (${payment.metadata?.packageType || 'screen_50'}) × ${payment.metadata?.paidPackageCount ?? 1}`;
    } else if (payment.itemType === 'wallet_topup') {
      productTitle = 'Agency Platform Wallet Top-up';
    }

    return res.json({
      success: true,
      receipt: {
        invoiceNumber: payment.invoiceNumber,
        orderId: payment.orderId,
        paymentId: payment.paymentId || null,
        purchaseDate: payment.createdAt,
        fulfilledAt: payment.fulfilledAt || null,
        productName: productTitle,
        itemType: payment.itemType,
        basePriceRupees: payment.amountRupees,
        gstAmountRupees: payment.gstAmountRupees,
        totalAmountRupees: payment.totalAmountRupees,
        refundedAmountRupees: payment.refundedAmountRupees || 0,
        currency: payment.currency || 'INR',
        status: payment.status,
        fulfillmentStatus: payment.fulfillmentStatus,
        acceptedPolicyVersion: payment.acceptedPolicyVersion || null,
        merchant: {
          brandName: 'Workezzy',
          legalEntityName: process.env.LEGAL_BUSINESS_NAME || 'Pending Founder Verification',
          gstin: process.env.BUSINESS_GSTIN || 'Not Applicable / Pending Verification',
          supportEmail: process.env.SUPPORT_EMAIL || 'Pending Founder Verification',
          website: process.env.PUBLIC_SITE_URL || 'https://workezzy.co.in',
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

// 8. Customer Refund Request Submission
router.post('/refund-requests', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const { orderId, reason, requestedAmountRupees } = req.body || {};
    if (!orderId || !reason || String(reason).trim().length < 8) {
      return res.status(400).json({
        success: false,
        message: 'orderId and a clear refund reason (minimum 8 characters) are required.',
      });
    }

    const payment = await Payment.findOne({ orderId });
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Payment order not found.' });
    }

    if(!scopedNativeOwner(req,payment))return res.status(403).json({success:false,message:'Purchasing owner required.'});
    const isOwner =
      payment.userId?.toString() === req.user?.userId ||
      (req.user?.agencyId && payment.agencyId?.toString() === req.user.agencyId);
    if (!isOwner && req.user?.role !== ROLES.SUPER_ADMIN) {
      return res.status(403).json({ success: false, message: 'Forbidden: You do not own this payment order.' });
    }

    if (payment.status !== 'paid') {
      return res.status(400).json({
        success: false,
        message: `Only captured/paid orders can be requested for refund (current status: ${payment.status}).`,
      });
    }

    const alreadyRefunded = Number(payment.refundedAmountRupees || 0);
    const maxRefundable = Math.max(0, Number(payment.totalAmountRupees) - alreadyRefunded);
    if (maxRefundable <= 0) {
      return res.status(409).json({ success: false, message: 'This payment order has already been fully refunded.' });
    }

    const existingActive = await RefundRequest.findOne({
      orderId,
      status: { $in: ['pending_review', 'approved', 'refund_initiated'] },
    }).lean();
    if (existingActive) {
      return res.status(409).json({
        success: false,
        message: `A refund request (${existingActive.referenceNumber}) is already active for this order.`,
      });
    }

    const reqAmount =
      requestedAmountRupees !== undefined
        ? Math.round(Number(requestedAmountRupees) * 100) / 100
        : maxRefundable;
    if (!Number.isFinite(reqAmount) || reqAmount <= 0 || reqAmount > maxRefundable) {
      return res.status(400).json({
        success: false,
        message: `Requested refund amount must be between ₹1 and ₹${maxRefundable}.`,
      });
    }

    if(payment.itemType==='workezzy_bundle'&&Math.round(reqAmount*100)!==Math.round(maxRefundable*100))return res.status(400).json({success:false,message:'Bundles require a full remaining refund; partial refunds cannot revoke a subset of products.'});
    // Advisory eligibility evaluation
    const daysSincePurchase = Math.floor((Date.now() - new Date(payment.createdAt).getTime()) / (24 * 60 * 60 * 1000));
    let advisoryEligible = false;
    let ruleNotes = 'Requires Super Admin review against approved refund policy.';

    if (payment.itemType === 'academy_course_purchase' && payment.itemId) {
      const [progress, cert] = await Promise.all([
        AcademyProgress.findOne({ userId: payment.userId, courseId: payment.itemId }).lean<any>(),
        AcademyCertificate.findOne({ userId: payment.userId, courseId: payment.itemId }).lean<any>(),
      ]);
      const pct = progress?.progressPercent ?? 0;
      if (daysSincePurchase <= 7 && pct < 20 && !cert) {
        advisoryEligible = true;
        ruleNotes = `Eligible under proposed 7-day / <20% progress rule (${pct}% completed, no certificate issued, ${daysSincePurchase}d old).`;
      } else {
        ruleNotes = `Outside standard Academy window (${daysSincePurchase}d old, ${pct}% completed, certificate: ${cert ? 'issued' : 'none'}). Eligible only if defective/undelivered/duplicate.`;
      }
    } else if (payment.itemType === 'job_assist') {
      if (daysSincePurchase <= 7) {
        advisoryEligible = true;
        ruleNotes = `Within 7-day Job Assist review window (${daysSincePurchase}d old); verify no paid auto-apply benefit was consumed.`;
      } else {
        ruleNotes = `Past 7-day Job Assist window (${daysSincePurchase}d old); eligible only for non-delivery or duplicate charge.`;
      }
    } else {
      ruleNotes = `Recruitment service (${payment.itemType}); verify unused entitlement or service defect before approval.`;
    }

    const user = await User.findById(req.user?.userId).select('fullName email').lean<any>();
    const referenceNumber = `REF-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;

    const refundReq = await RefundRequest.create({
      referenceNumber,
      paymentRecordId: payment._id,
      orderId: payment.orderId,
      paymentId: payment.paymentId,
      userId: payment.userId,
      customerName: user?.fullName || 'Workezzy Customer',
      customerEmail: user?.email || '',
      itemType: payment.itemType,
      capturedAmountRupees: payment.totalAmountRupees,
      requestedAmountRupees: reqAmount,
      reason: String(reason).trim(),
      eligibilitySummary: {
        advisoryEligible,
        ruleNotes,
        daysSincePurchase,
      },
      status: 'pending_review',
      auditTrail: [
        {
          action: 'REFUND_REQUEST_SUBMITTED',
          actorId: req.user?.userId,
          actorRole: req.user?.role,
          note: `Requested ₹${reqAmount}`,
          at: new Date(),
        },
      ],
    });

    return res.status(201).json({ success: true, refundRequest: refundReq });
  } catch (err) {
    next(err);
  }
});

// 9. List Refund Requests (Customer sees own; Super Admin sees all)
router.get('/refund-requests', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const query: any = req.user?.role === ROLES.SUPER_ADMIN ? {} : { userId: req.user?.userId };
    if (req.query.status && req.user?.role === ROLES.SUPER_ADMIN) {
      query.status = req.query.status;
    }
    const refundRequests = await RefundRequest.find(query).sort({ createdAt: -1 }).limit(100).lean();
    return res.json({ success: true, refundRequests });
  } catch (err) {
    next(err);
  }
});

// 10. Super Admin Review & Execute Refund Request
router.post(
  '/refund-requests/:id/review',
  requireAuth,
  requireRole(ROLES.SUPER_ADMIN),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const { action, approvedAmountRupees, decisionReason } = req.body || {};
      if (!['approve', 'reject', 'initiate'].includes(action)) {
        return res.status(400).json({ success: false, message: 'action must be approve, reject, or initiate.' });
      }
      if (!decisionReason || String(decisionReason).trim().length < 4) {
        return res.status(400).json({ success: false, message: 'A decisionReason is required for audit compliance.' });
      }

      const refundReq = await RefundRequest.findById(req.params.id);
      if (!refundReq) {
        return res.status(404).json({ success: false, message: 'Refund request not found.' });
      }
      if (['refund_completed', 'rejected'].includes(refundReq.status)) {
        return res.status(409).json({
          success: false,
          message: `Refund request is already finalized (${refundReq.status}).`,
        });
      }

      const payment = await Payment.findOne({ orderId: refundReq.orderId });
      if (!payment) {
        return res.status(404).json({ success: false, message: 'Associated payment record not found.' });
      }

      if (action === 'reject') {
        refundReq.status = 'rejected';
        refundReq.decisionReason = String(decisionReason).trim();
        refundReq.reviewedBy = req.user?.userId as any;
        refundReq.reviewedAt = new Date();
        refundReq.auditTrail.push({
          action: 'ADMIN_REFUND_REJECTED',
          actorId: req.user?.userId,
          actorRole: req.user?.role,
          note: refundReq.decisionReason,
          at: new Date(),
        });
        await refundReq.save();

        await AuditLog.create({
          userId: req.user?.userId,
          userRole: req.user?.role,
          action: 'ADMIN_REFUND_REQUEST_REJECTED',
          entityType: 'RefundRequest',
          entityId: refundReq._id.toString(),
          details: { referenceNumber: refundReq.referenceNumber, orderId: refundReq.orderId, decisionReason },
        });

        return res.json({ success: true, refundRequest: refundReq });
      }

      const alreadyRefunded = Number(payment.refundedAmountRupees || 0);
      const maxRefundable = Math.max(0, Number(payment.totalAmountRupees) - alreadyRefunded);
      const amountToApprove =
        approvedAmountRupees !== undefined
          ? Math.round(Number(approvedAmountRupees) * 100) / 100
          : refundReq.requestedAmountRupees;

      if (!Number.isFinite(amountToApprove) || amountToApprove <= 0 || amountToApprove > maxRefundable) {
        return res.status(400).json({
          success: false,
          message: `Refund amount must be positive and cannot exceed remaining captured amount (₹${maxRefundable}).`,
        });
      }

      if(payment.itemType==='workezzy_bundle'&&Math.round(amountToApprove*100)!==Math.round(maxRefundable*100))return res.status(400).json({success:false,message:'Bundles require a full remaining refund.'});
      refundReq.approvedAmountRupees = amountToApprove;
      refundReq.decisionReason = String(decisionReason).trim();
      refundReq.reviewedBy = req.user?.userId as any;
      refundReq.reviewedAt = new Date();

      if (action === 'approve') {
        refundReq.status = 'approved';
        refundReq.auditTrail.push({
          action: 'ADMIN_REFUND_APPROVED',
          actorId: req.user?.userId,
          actorRole: req.user?.role,
          note: `Approved ₹${amountToApprove}: ${refundReq.decisionReason}`,
          at: new Date(),
        });
        await refundReq.save();
        return res.json({ success: true, refundRequest: refundReq });
      }

      // action === 'initiate'
      if (RazorpayService.isLiveGatewayConfigured()) {
        const launch = await SystemSettings.findOne().select('launchControls').lean<any>();
        if (!launch?.launchControls?.liveRefundsEnabled) {
          return res.status(403).json({
            success: false,
            message: 'Live Razorpay refunds are disabled until authorized by the founder in Launch Controls.',
          });
        }
      }

      if (!payment.paymentId) {
        return res.status(400).json({
          success: false,
          message: 'Cannot initiate gateway refund without a captured Razorpay paymentId.',
        });
      }

      refundReq.status = 'refund_initiated';
      try {
        const gwRefund = await RazorpayService.createRefund({
          paymentId: payment.paymentId,
          amountPaise: Math.round(amountToApprove * 100),
          notes: { referenceNumber: refundReq.referenceNumber, orderId: payment.orderId },
        });
        refundReq.razorpayRefundId = gwRefund.id;
        refundReq.razorpayRefundStatus = gwRefund.status;
        refundReq.status = gwRefund.status === 'processed' ? 'refund_completed' : 'refund_initiated';
        refundReq.auditTrail.push({
          action: 'ADMIN_REFUND_INITIATED',
          actorId: req.user?.userId,
          actorRole: req.user?.role,
          note: `Gateway refund ${gwRefund.id} (${gwRefund.status}) for ₹${amountToApprove}`,
          at: new Date(),
        });
        await refundReq.save();

        if (gwRefund.status === 'processed') {
          const updated = await postRefundAndEntitlements(payment.orderId, gwRefund.id, Math.round(amountToApprove*100), String(req.user?.userId));
          payment.status = updated.status;
          payment.refundedAmountRupees = updated.refundedAmountRupees;
        }

        // Revoke academy enrollment only upon completed/initiated full refund
        if (payment.itemType === 'academy_course_purchase' && payment.itemId && payment.status === 'refunded') {
          await AcademyEnrollment.updateOne(
            { userId: payment.userId, courseId: payment.itemId, status: 'active' },
            { $set: { status: 'refunded' } }
          );
        }

        await AuditLog.create({
          userId: req.user?.userId,
          userRole: req.user?.role,
          action: 'ADMIN_REFUND_EXECUTED',
          entityType: 'RefundRequest',
          entityId: refundReq._id.toString(),
          details: {
            referenceNumber: refundReq.referenceNumber,
            orderId: payment.orderId,
            amountToApprove,
            razorpayRefundId: gwRefund.id,
            mode: gwRefund.mode,
          },
        });

        if (refundReq.customerEmail) {
          await NotificationDeliveryService.sendEmail({
            to: refundReq.customerEmail,
            subject: `Workezzy Refund Update — ${refundReq.referenceNumber}`,
            text: [
              `Hello ${refundReq.customerName},`,
              '',
              `Your refund request (${refundReq.referenceNumber}) for order ${refundReq.orderId} has been processed for ₹${amountToApprove}.`,
              `Refund Reference: ${gwRefund.id}`,
              `Status: ${refundReq.status}`,
              '',
              'Bank or payment-provider credit timelines depend on your issuing bank/UPI provider (typically 5–7 business days after initiation).',
            ].join('\n'),
            purpose: 'refund_notification',
          }).catch(() => {});
        }

        return res.json({ success: true, refundRequest: refundReq, payment });
      } catch (gwErr: any) {
        refundReq.status = 'refund_failed';
        refundReq.refundError = gwErr?.message || 'Gateway refund failed';
        refundReq.auditTrail.push({
          action: 'ADMIN_REFUND_FAILED',
          actorId: req.user?.userId,
          actorRole: req.user?.role,
          note: refundReq.refundError,
          at: new Date(),
        });
        await refundReq.save();
        return res.status(502).json({
          success: false,
          message: refundReq.refundError,
          refundRequest: refundReq,
        });
      }
    } catch (err) {
      next(err);
    }
  }
);

// 4. Payment Status Fallback (fetches Razorpay payments for an existing order)
router.get('/order-status/:order_id', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const orderId = String(req.params.order_id || '').trim();
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'order_id is required.' });
    }
    const existingPayment = await Payment.findOne({ orderId }).lean();
    if (!existingPayment) {
      return res.status(404).json({ success: false, message: 'Payment order record not found.' });
    }
    if(!scopedNativeOwner(req,existingPayment))return res.status(403).json({success:false,message:'Purchasing owner required.'});
    const ownerUserId = existingPayment.userId?.toString();
    const ownerAgencyId = existingPayment.agencyId?.toString();
    if (
      req.user?.role !== ROLES.SUPER_ADMIN &&
      ownerUserId &&
      ownerUserId !== req.user?.userId &&
      (!ownerAgencyId || ownerAgencyId !== req.user?.agencyId)
    ) {
      return res.status(403).json({ success: false, message: 'Forbidden: You do not own this payment order.' });
    }
    const payments = await RazorpayService.fetchOrderPayments(orderId); res.json({
      success: true,
      order_id: orderId,
      internalStatus: existingPayment.status,
      fulfillmentStatus: existingPayment.fulfillmentStatus,
      payments,
    });
  } catch (err: any) {
    if(err instanceof PackageValidationError)return res.status(err.statusCode).json({success:false,message:err.message});
    if(err instanceof AiCsoError)return res.status(err.statusCode).json({success:false,message:err.message,code:err.code});
    if (err instanceof RazorpayBadRequestError) {
      return res.status(400).json({ success: false, error: err.message, message: err.message });
    }
    if (err instanceof RazorpayIntegrationError) {
      return res.status(err.statusCode).json({ success: false, error: err.message, message: err.message });
    }
    if (err instanceof RazorpayUnavailableError) {
      return res.status(503).json({ success: false, error: err.message, message: err.message });
    }
    next(err);
  }
});

export default router;
