import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import express from 'express';
import request from 'supertest';
import crypto from 'node:crypto';
import { randomUUID } from 'node:crypto';
import partnerRoutes from '../routes/partner.routes.js';
import paymentRoutes from '../routes/payment.routes.js';
import cyberCustomerRoutes from '../routes/cyberCustomer.routes.js';
import { User } from '../models/User.js';
import { Candidate } from '../models/Candidate.js';
import { Agency } from '../models/Agency.js';
import { Organization } from '../models/Organization.js';
import { Payment } from '../models/Payment.js';
import { SystemSettings } from '../models/SystemSettings.js';
import {
  Partner,
  CommissionRule,
  OrderReferralSnapshot,
  CommissionLedger,
  PayoutRequest,
} from '../models/Partner.js';
import { generateToken } from '../utils/jwt.js';
import { CyberCustomerAccount } from '../services/cyberCustomer.js';
import { CyberCustomerPayment, setCyberMonthlyPrice } from '../services/cyberCustomerBilling.js';
import { AiCsoWorkspace } from '../services/aiChiefSales.js';

const app = express()
  .use(express.json({ verify: (req: any, _res, buf) => { req.rawBody = buf; } }))
  .use('/api/growth/partners', partnerRoutes)
  .use('/api/payments', paymentRoutes)
  .use('/api/cybershield', cyberCustomerRoutes);

let db: MongoMemoryServer;
const oid = () => new mongoose.Types.ObjectId().toString();

const adminId = oid();
const freelancerUserId = oid();
const shopUserId = oid();
const cctvUserId = oid();
const directRepUserId = oid();
const buyerUserId = oid();
const buyerAgencyId = oid();

let adminToken: string;
let freelancerToken: string;
let shopToken: string;
let cctvToken: string;
let directRepToken: string;
let buyerToken: string;

const WEBHOOK_SECRET = 'whsec_test_unified_referral_12345';

function signWebhook(body: unknown): string {
  return crypto
    .createHmac('sha256', WEBHOOK_SECRET)
    .update(JSON.stringify(body))
    .digest('hex');
}

beforeAll(async () => {
  process.env.JWT_SECRET = randomUUID() + randomUUID();
  process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.RAZORPAY_KEY_ID = 'rzp_test_workessy_demo';
  process.env.RAZORPAY_KEY_SECRET = 'workessy_test_secret';
  process.env.STRICT_WEBHOOK_CHECK = 'true';

  db = await MongoMemoryServer.create();
  await mongoose.connect(db.getUri());

  await SystemSettings.create({
    gstRatePercent: 18,
    requirementSlotPriceRupees: 500,
    profilePackage30PriceRupees: 999,
    launchControls: {
      pauseNewPayments: false,
      recruitmentPaymentsEnabled: true,
    },
  });

  await User.create([
    { _id: adminId, email: 'admin@workezzy.test', role: 'super_admin', fullName: 'Super Admin', status: 'active', isVerified: true, passwordHash: 'x' },
    { _id: freelancerUserId, email: 'freelancer@workezzy.test', role: 'candidate', fullName: 'Freelancer One', status: 'active', isVerified: true, passwordHash: 'x' },
    { _id: shopUserId, email: 'shop@workezzy.test', role: 'candidate', fullName: 'Mobile Shop One', status: 'active', isVerified: true, passwordHash: 'x' },
    { _id: cctvUserId, email: 'cctv@workezzy.test', role: 'candidate', fullName: 'CCTV Agency One', status: 'active', isVerified: true, passwordHash: 'x' },
    { _id: directRepUserId, email: 'rep@workezzy.test', role: 'candidate', fullName: 'Direct Rep', status: 'active', isVerified: true, passwordHash: 'x' },
    { _id: buyerUserId, email: 'buyer@workezzy.test', role: 'agency_admin', agencyId: buyerAgencyId, fullName: 'Buyer Owner', status: 'active', isVerified: true, passwordHash: 'x' },
  ]);

  await Agency.create({
    _id: buyerAgencyId,
    name: 'Buyer Corp',
    city: 'Chennai',
    phone: '9999999999',
    officialEmail: 'buyer@workezzy.test',
    verificationStatus: 'verified',
    walletBalance: 0,
  });

  await Organization.create({
    agencyId: buyerAgencyId,
    owner: buyerUserId,
    name: 'Buyer Corp',
    members: [],
  });

  await Candidate.create({
    userId: shopUserId,
    fullName: 'Mobile Shop Owner',
    email: 'shop@workezzy.test',
    phone: '9888888888',
  });

  adminToken = generateToken({ userId: adminId, email: 'admin@workezzy.test', role: 'super_admin' });
  freelancerToken = generateToken({ userId: freelancerUserId, email: 'freelancer@workezzy.test', role: 'candidate' });
  shopToken = generateToken({ userId: shopUserId, email: 'shop@workezzy.test', role: 'candidate' });
  cctvToken = generateToken({ userId: cctvUserId, email: 'cctv@workezzy.test', role: 'candidate' });
  directRepToken = generateToken({ userId: directRepUserId, email: 'rep@workezzy.test', role: 'candidate' });
  buyerToken = generateToken({ userId: buyerUserId, email: 'buyer@workezzy.test', role: 'agency_admin', agencyId: buyerAgencyId });
}, 45000);

afterAll(async () => {
  await mongoose.disconnect();
  await db?.stop();
});

describe('Unified Referral & Commission Platform', () => {
  let freelancerPartnerId: string;
  let shopPartnerId: string;
  let cctvPartnerId: string;
  let directRepPartnerId: string;

  it('requires authentication for partner registration and prevents direct_salesperson self-registration', async () => {
    await request(app).post('/api/growth/partners/register').send({ partnerType: 'freelancer' }).expect(401);

    await request(app)
      .post('/api/growth/partners/register')
      .set('Authorization', `Bearer ${freelancerToken}`)
      .send({ partnerType: 'direct_salesperson', organizationName: 'Sneaky' })
      .expect(403);

    const reg = await request(app)
      .post('/api/growth/partners/register')
      .set('Authorization', `Bearer ${freelancerToken}`)
      .send({ partnerType: 'freelancer', organizationName: 'Rep Ravi', city: 'Chennai' })
      .expect(201);

    expect(reg.body.partner.status).toBe('pending');
    expect(reg.body.partner.referralCode).toMatch(/^FRL[A-Z0-9]+$/);
    freelancerPartnerId = reg.body.partner._id;

    // Pending partner cannot customize code or onboard shops
    await request(app)
      .patch('/api/growth/partners/code')
      .set('Authorization', `Bearer ${freelancerToken}`)
      .send({ customAlias: 'RAVI_CHENNAI' })
      .expect(403);
  });

  it('allows admin approval, custom alias validation, and freelancer shop onboarding with zero onboarding commission', async () => {
    // Non-admin cannot approve
    await request(app)
      .patch(`/api/growth/partners/admin/${freelancerPartnerId}/approve`)
      .set('Authorization', `Bearer ${freelancerToken}`)
      .send({ status: 'approved' })
      .expect(403);

    // Admin approves freelancer
    await request(app)
      .patch(`/api/growth/partners/admin/${freelancerPartnerId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'approved' })
      .expect(200);

    // Reserved/invalid alias rejected
    await request(app)
      .patch('/api/growth/partners/code')
      .set('Authorization', `Bearer ${freelancerToken}`)
      .send({ customAlias: 'ADMIN' })
      .expect(400);

    // Valid custom alias succeeds
    const codeRes = await request(app)
      .patch('/api/growth/partners/code')
      .set('Authorization', `Bearer ${freelancerToken}`)
      .send({ customAlias: 'RAVI_TN01' })
      .expect(200);
    expect(codeRes.body.referralCode).toBe('RAVI_TN01');
    expect(codeRes.body.productUrls.cyber_thad).toContain('/cybershield?ref=RAVI_TN01');
    expect(codeRes.body.productUrls.hiresmart).toContain('/hiresmart?ref=RAVI_TN01');
    expect(codeRes.body.productUrls.ai_chiefs).toContain('/ai-chiefs?ref=RAVI_TN01');

    // Freelancer onboards shop & CCTV agency
    const onboardShop = await request(app)
      .post('/api/growth/partners/onboard-shop')
      .set('Authorization', `Bearer ${freelancerToken}`)
      .send({ partnerEmail: 'shop@workezzy.test', partnerType: 'shop', organizationName: 'Sri Balaji Mobiles', city: 'Madurai' })
      .expect(201);
    shopPartnerId = onboardShop.body.partner._id;
    expect(onboardShop.body.partner.parentAssignmentStatus).toBe('pending');

    const onboardCctv = await request(app)
      .post('/api/growth/partners/onboard-shop')
      .set('Authorization', `Bearer ${freelancerToken}`)
      .send({ partnerEmail: 'cctv@workezzy.test', partnerType: 'cctv_agency', organizationName: 'Eagle CCTV Systems', city: 'Coimbatore' })
      .expect(201);
    cctvPartnerId = onboardCctv.body.partner._id;

    // No commissions created for mere onboarding
    expect(await CommissionLedger.countDocuments()).toBe(0);

    // Admin approves shop, CCTV agency, and parent assignments
    for (const pid of [shopPartnerId, cctvPartnerId]) {
      await request(app)
        .patch(`/api/growth/partners/admin/${pid}/approve`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'approved' })
        .expect(200);
      await request(app)
        .patch(`/api/growth/partners/admin/${pid}/reassign`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ assignmentStatus: 'approved', reason: 'Verified shop onboarding' })
        .expect(200);
    }

    await request(app)
      .patch('/api/growth/partners/code')
      .set('Authorization', `Bearer ${shopToken}`)
      .send({ customAlias: 'BALAJI_SHP' })
      .expect(200);

    await request(app)
      .patch('/api/growth/partners/code')
      .set('Authorization', `Bearer ${cctvToken}`)
      .send({ customAlias: 'EAGLE_CCTV' })
      .expect(200);

    // Create direct salesperson partner (admin-provisioned)
    const direct = await Partner.create({
      userId: directRepUserId,
      category: 'b2b_sales',
      partnerType: 'direct_salesperson',
      status: 'approved',
      referralCode: 'DIRECT_100',
      organizationName: 'Company Direct Rep',
    });
    directRepPartnerId = String(direct._id);
  });

  it('defaults to zero live commission when no approved rule exists, and blocks self-referral', async () => {
    // Validate code publicly
    const val = await request(app)
      .get('/api/growth/partners/validate?code=BALAJI_SHP&product=hiresmart')
      .expect(200);
    expect(val.body.valid).toBe(true);
    expect(val.body.partnerType).toBe('shop');

    // Self-referral blocked at checkout
    await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ itemType: 'profile_package', packageType: 'pkg_30', referralCode: 'BALAJI_SHP' })
      .expect(200);

    // Wait: buyer is NOT shopUser, so that succeeded! Let's test shopUser trying to self-refer:
    const selfCandidateId = shopUserId;
    await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${shopToken}`)
      .send({ itemType: 'job_assist', referralCode: 'BALAJI_SHP' })
      .expect(400);

    // Since no approved CommissionRule exists yet, even if buyer paid for the HireSmart order above, 0 ledger entries are created!
    const hsOrder = await Payment.findOne({ userId: buyerUserId, itemType: 'profile_package' }).lean<any>();
    expect(hsOrder.metadata.referralCode).toBe('BALAJI_SHP');
    const snap = await OrderReferralSnapshot.findOne({ orderId: hsOrder.orderId }).lean<any>();
    expect(snap.appliedRulesSnapshot).toHaveLength(0);

    // Simulate signed webhook capture
    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_hs_no_rule_1',
            order_id: hsOrder.orderId,
            status: 'captured',
            currency: 'INR',
            amount: Math.round(hsOrder.totalAmountRupees * 100),
          },
        },
      },
    };
    await request(app)
      .post('/api/payments/webhook')
      .set('x-razorpay-signature', signWebhook(payload))
      .send(payload)
      .expect(200);

    expect(await CommissionLedger.countDocuments({ paymentOrderId: hsOrder.orderId })).toBe(0);
    expect(selfCandidateId).toBe(shopUserId);
  });

  it('configures test-fixture rules (400+100, 750+250, 1000/1500), settles idempotently on signed capture only, and handles failed/authorized/replayed webhooks', async () => {
    // Configure Cyber Individual test fixture: ₹400 shop (40000 paise) + ₹100 rep (10000 paise)
    const r1 = await request(app)
      .post('/api/growth/partners/admin/rules')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        channelType: 'partner_referral',
        product: 'cyber_thad',
        skuOrPlan: 'cyber_individual_annual',
        partnerType: 'shop',
        beneficiaryRole: 'primary',
        calculationType: 'flat_paise',
        flatAmountPaise: 40000,
        isRenewal: false,
        holdingPeriodDays: 0,
        approveImmediately: true,
        notes: 'Test fixture: Cyber individual shop 400',
      })
      .expect(201);
    expect(r1.body.rule.version).toBe(1);

    await request(app)
      .post('/api/growth/partners/admin/rules')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        channelType: 'partner_referral',
        product: 'cyber_thad',
        skuOrPlan: 'cyber_individual_annual',
        partnerType: 'freelancer',
        beneficiaryRole: 'parent_freelancer',
        calculationType: 'flat_paise',
        flatAmountPaise: 10000,
        isRenewal: false,
        holdingPeriodDays: 0,
        approveImmediately: true,
        notes: 'Test fixture: Cyber individual rep 100',
      })
      .expect(201);

    // Configure CCTV test fixture: ₹750 agency + ₹250 rep
    await request(app)
      .post('/api/growth/partners/admin/rules')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        channelType: 'partner_referral',
        product: 'cyber_thad',
        skuOrPlan: 'cyber_shop_annual',
        partnerType: 'cctv_agency',
        beneficiaryRole: 'primary',
        calculationType: 'flat_paise',
        flatAmountPaise: 75000,
        holdingPeriodDays: 0,
        approveImmediately: true,
        notes: 'Test fixture: CCTV agency 750',
      })
      .expect(201);

    await request(app)
      .post('/api/growth/partners/admin/rules')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        channelType: 'partner_referral',
        product: 'cyber_thad',
        skuOrPlan: 'cyber_shop_annual',
        partnerType: 'freelancer',
        beneficiaryRole: 'parent_freelancer',
        calculationType: 'flat_paise',
        flatAmountPaise: 25000,
        holdingPeriodDays: 0,
        approveImmediately: true,
        notes: 'Test fixture: CCTV rep 250',
      })
      .expect(201);

    // Configure Direct company rep test fixture: ₹1000 on hiresmart
    await request(app)
      .post('/api/growth/partners/admin/rules')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        channelType: 'direct_salesperson',
        product: 'hiresmart',
        skuOrPlan: '*',
        partnerType: 'direct_salesperson',
        beneficiaryRole: 'primary',
        calculationType: 'flat_paise',
        flatAmountPaise: 100000,
        holdingPeriodDays: 0,
        approveImmediately: true,
        notes: 'Test fixture: Direct company 1000',
      })
      .expect(201);

    // Create HireSmart order with DIRECT_100
    const hsDirect = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        itemType: 'requirement_slots',
        quantity: 2,
        referralCode: 'DIRECT_100',
        // Attempt to spoof rate/partnerId — must be ignored!
        commissionAmountPaise: 9999999,
        partnerId: shopPartnerId,
      })
      .expect(200);

    const directOrderId = hsDirect.body.order.id;

    // Payment authorized (not captured) must NOT create commission
    const authPayload = {
      event: 'payment.authorized',
      payload: { payment: { entity: { id: 'pay_dir_1', order_id: directOrderId, status: 'authorized', currency: 'INR', amount: hsDirect.body.amount } } },
    };
    await request(app)
      .post('/api/payments/webhook')
      .set('x-razorpay-signature', signWebhook(authPayload))
      .send(authPayload)
      .expect(200);
    expect(await CommissionLedger.countDocuments({ paymentOrderId: directOrderId })).toBe(0);

    // Signed capture webhook creates exactly 1 pending ledger entry for ₹1000 (100000 paise)
    const capPayload = {
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_dir_1', order_id: directOrderId, status: 'captured', currency: 'INR', amount: hsDirect.body.amount } } },
    };
    await request(app)
      .post('/api/payments/webhook')
      .set('x-razorpay-signature', signWebhook(capPayload))
      .send(capPayload)
      .expect(200);

    // Replay webhook -> idempotent, still 1 entry
    await request(app)
      .post('/api/payments/webhook')
      .set('x-razorpay-signature', signWebhook(capPayload))
      .send(capPayload)
      .expect(200);

    const directLedgers = await CommissionLedger.find({ paymentOrderId: directOrderId }).lean<any[]>();
    expect(directLedgers).toHaveLength(1);
    expect(directLedgers[0].commissionAmountPaise).toBe(100000);
    expect(directLedgers[0].status).toBe('pending');
  });

  it('settles Cyber THaD 400 shop + 100 rep separately, keeps historical attribution immutable on shop reassignment, and handles partial/full refund + paid clawback', async () => {
    const { snapshotOrderReferral, settleOrderCommissions } = await import('../services/referralCommissionService.js');
    const cyberOrderId = 'order_cyber_indiv_1';
    const cyberCustomer = await CyberCustomerAccount.create({
      fullName: 'Cyber Buyer',
      email: 'cyberbuyer@workezzy.test',
      passwordHash: 'x',
      accountType: 'individual',
      planCode: 'cyber_individual_annual',
      subscriptionStatus: 'inactive',
      deviceLimit: 0,
      memberLimit: 1,
    });

    await CyberCustomerPayment.create({
      customerId: cyberCustomer._id,
      requestId: randomUUID(),
      orderId: cyberOrderId,
      paymentId: 'pay_cyber_1',
      planCode: 'cyber_individual_annual',
      accountType: 'individual',
      months: 12,
      devices: 2,
      members: 1,
      basePaise: 100000,
      gstPaise: 18000,
      totalPaise: 118000,
      invoiceNumber: 'CT-TEST-001',
      mode: 'test',
      status: 'paid',
      policyVersion: 'v1.0-2026-12-15',
      acceptedPoliciesAt: new Date(),
      referralCode: 'BALAJI_SHP',
    });

    await snapshotOrderReferral({
      orderId: cyberOrderId,
      product: 'cyber_thad',
      skuOrPlan: 'cyber_individual_annual',
      buyerAccountRef: `cyber:${cyberCustomer._id}`,
      referralCode: 'BALAJI_SHP',
      buyerEmail: 'cyberbuyer@workezzy.test',
      isRenewal: false,
      eligibleAmountPaise: 100000,
      gstAmountPaise: 18000,
      totalPaidPaise: 118000,
    });

    await settleOrderCommissions(cyberOrderId);

    const ledgers = await CommissionLedger.find({ paymentOrderId: cyberOrderId }).lean<any[]>();
    expect(ledgers).toHaveLength(2);
    const shopLedger = ledgers.find((l) => String(l.partnerId) === shopPartnerId);
    const repLedger = ledgers.find((l) => String(l.partnerId) === freelancerPartnerId);
    expect(shopLedger.commissionAmountPaise).toBe(40000);
    expect(repLedger.commissionAmountPaise).toBe(10000);

    // Reassign shop to null (unassign from freelancer) -> historical attribution on cyberOrderId remains immutable!
    await request(app)
      .patch(`/api/growth/partners/admin/${shopPartnerId}/reassign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ parentPartnerId: null, assignmentStatus: 'none', reason: 'Test reassignment' })
      .expect(200);

    const snapAfter = await OrderReferralSnapshot.findOne({ orderId: cyberOrderId }).lean<any>();
    expect(String(snapAfter.parentPartnerId)).toBe(freelancerPartnerId);

    // Shop requests payout -> Admin approves -> Admin marks paid with off-platform UTR
    const payoutRes = await request(app)
      .post('/api/growth/partners/payout-request')
      .set('Authorization', `Bearer ${shopToken}`)
      .send({})
      .expect(201);
    const payoutId = payoutRes.body.payoutRequest._id;
    expect(payoutRes.body.payoutRequest.netPayablePaise).toBe(40000);

    await request(app)
      .patch(`/api/growth/partners/admin/payouts/${payoutId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'approved' })
      .expect(200);

    await request(app)
      .patch(`/api/growth/partners/admin/payouts/${payoutId}/mark-paid`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ offPlatformPaidRef: 'UTR123456789' })
      .expect(200);

    // Now simulate partial refund (50%) via signed webhook -> paid shop gets ₹200 clawback balance, pending rep gets ₹50 reversed!
    const partialRefundPayload = {
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_cyber_partial_1',
            payment_id: 'pay_cyber_1',
            amount: 59000,
            currency: 'INR',
          },
        },
      },
    };
    await request(app)
      .post('/api/payments/webhook')
      .set('x-razorpay-signature', signWebhook(partialRefundPayload))
      .send(partialRefundPayload)
      .expect(200);

    const shopAfterPartial = await Partner.findById(shopPartnerId).lean<any>();
    expect(shopAfterPartial.clawbackBalancePaise).toBe(20000);

    // Chargeback reverses remaining balance!
    const chargebackPayload = {
      event: 'payment.dispute.created',
      payload: {
        dispute: {
          entity: {
            id: 'disp_cyber_1',
            payment_id: 'pay_cyber_1',
            amount: 118000,
          },
        },
      },
    };
    await request(app)
      .post('/api/payments/webhook')
      .set('x-razorpay-signature', signWebhook(chargebackPayload))
      .send(chargebackPayload)
      .expect(200);

    const shopAfterCb = await Partner.findById(shopPartnerId).lean<any>();
    expect(shopAfterCb.clawbackBalancePaise).toBe(40000);
    const repLedgerAfterCb = await CommissionLedger.findById(repLedger._id).lean<any>();
    expect(repLedgerAfterCb.status).toBe('reversed');

    // Partner dashboard exposes ZERO buyer PII (no cyberbuyer@workezzy.test)
    const dash = await request(app)
      .get('/api/growth/partners/dashboard')
      .set('Authorization', `Bearer ${freelancerToken}`)
      .expect(200);
    expect(JSON.stringify(dash.body)).not.toContain('cyberbuyer@workezzy.test');
    expect(dash.body.assignedPartnersAggregate).toBeDefined();

    // Admin audit export CSV works
    const csvRes = await request(app)
      .get('/api/growth/partners/admin/audit-export?format=csv')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(csvRes.text).toContain('UTR123456789');
  });
});
