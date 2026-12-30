import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import aiChiefSalesRoutes from '../routes/aiChiefSales.routes.js';
import { User } from '../models/User.js';
import { Agency } from '../models/Agency.js';
import type { IPayment } from '../models/Payment.js';
import { quoteAiChiefsPurchase, fulfillAiChiefsPurchase, revokeAiChiefsPurchaseAfterRefund } from '../services/aiChiefsBilling.js';
import { financialTransaction } from '../services/financialTransaction.js';
import { Organization } from '../models/Organization.js';
import { AiCeoGoalPlan } from '../models/AiCeo.js';
import { generateToken } from '../utils/jwt.js';
import {
  AiCsoApprovalRequest,
  AiCsoEmployeeTarget,
  AiCsoLead,
  AiCsoPartner,
  AiCsoPricingConfig,
  AiCsoPulseQuestion,
  AiCsoSchedulerState,
  AiCsoWorkspace,
  runPersistentSalesPulse,
  assertAiCsoEntitled,
} from '../services/aiChiefSales.js';

const app = express().use(express.json()).use('/api/ai-cso', aiChiefSalesRoutes);

const oid = () => new mongoose.Types.ObjectId().toString();

let db: MongoMemoryServer;
let superAdminId: string;
let agencyAId: string;
let agencyBId: string;
let ownerAId: string;
let repAId: string;
let ownerBId: string;

let superAdminToken: string;
let ownerAToken: string;
let repAToken: string;
let ownerBToken: string;

beforeAll(async () => {
  process.env.JWT_SECRET = randomUUID() + randomUUID();
  db = await MongoMemoryServer.create();
  await mongoose.connect(db.getUri());

  superAdminId = oid();
  agencyAId = oid();
  agencyBId = oid();
  ownerAId = oid();
  repAId = oid();
  ownerBId = oid();

  await User.insertMany([
    {
      _id: superAdminId,
      email: 'super@workezzy.test',
      role: 'super_admin',
      fullName: 'Super Admin',
      status: 'active',
      isVerified: true,
      passwordHash: randomUUID(),
    },
    {
      _id: ownerAId,
      agencyId: agencyAId,
      email: 'owner-a@agency.test',
      role: 'agency_admin',
      fullName: 'Owner A',
      status: 'active',
      isVerified: true,
      passwordHash: randomUUID(),
    },
    {
      _id: repAId,
      agencyId: agencyAId,
      email: 'rep-a@agency.test',
      role: 'recruiter',
      fullName: 'Rep A',
      status: 'active',
      isVerified: true,
      passwordHash: randomUUID(),
    },
    {
      _id: ownerBId,
      agencyId: agencyBId,
      email: 'owner-b@agency.test',
      role: 'agency_admin',
      fullName: 'Owner B',
      status: 'active',
      isVerified: true,
      passwordHash: randomUUID(),
    },
  ]);

  await Organization.insertMany([
    {
      agencyId: agencyAId,
      owner: ownerAId,
      seats: 5,
      expiresAt: new Date(Date.now() + 86400000),
      members: [{ userId: repAId, role: 'recruiter', active: true }],
    },
    {
      agencyId: agencyBId,
      owner: ownerBId,
      seats: 5,
      expiresAt: new Date(Date.now() + 86400000),
      members: [],
    },
  ]);

  superAdminToken = generateToken({ userId: superAdminId, email: 'super@workezzy.test', role: 'super_admin' });
  ownerAToken = generateToken({
    userId: ownerAId,
    agencyId: agencyAId,
    email: 'owner-a@agency.test',
    role: 'agency_admin',
  });
  repAToken = generateToken({
    userId: repAId,
    agencyId: agencyAId,
    email: 'rep-a@agency.test',
    role: 'recruiter',
  });
  ownerBToken = generateToken({
    userId: ownerBId,
    agencyId: agencyBId,
    email: 'owner-b@agency.test',
    role: 'agency_admin',
  });
}, 45000);

afterAll(async () => {
  await mongoose.disconnect();
  await db?.stop();
});

beforeEach(async () => {
  await Promise.all([
    AiCsoWorkspace.deleteMany({}),
    AiCsoEmployeeTarget.deleteMany({}),
    AiCsoLead.deleteMany({}),
    AiCsoPulseQuestion.deleteMany({}),
    AiCsoSchedulerState.deleteMany({}),
    AiCsoApprovalRequest.deleteMany({}),
    AiCsoPartner.deleteMany({}),
    AiCsoPricingConfig.deleteMany({}),
    AiCeoGoalPlan.deleteMany({}),
  ]);
});

async function onboardAndActivateAgencyA(annualRevenueTargetPaise = 100000000) {
  await request(app)
    .post('/api/ai-cso/onboard')
    .set('Authorization', `Bearer ${ownerAToken}`)
    .send({
      companyName: 'Apex Staffing Pvt Ltd',
      industry: 'Staffing & SaaS',
      annualRevenueTargetPaise,
      salesStrategy: 'Outbound + Partner channel expansion',
    })
    .expect(201);

  await request(app)
    .post('/api/ai-cso/activate')
    .set('Authorization', `Bearer ${superAdminToken}`)
    .send({ agencyId: agencyAId })
    .expect(200);
}

describe('AI Chief Sales Officer (AI CSO)', () => {
  it('purchases and renews CSO without a HireSmart membership; expires and refunds safely', async () => {
    const business = await Agency.create({
      name: 'Standalone paid CSO', officialEmail:'paid-cso@example.test',
      phone:'0000000000', city:'Test', verificationStatus:'verified',
    });
    const agencyId = String(business._id);
    const quote = await quoteAiChiefsPurchase(agencyId,'ai-cso','monthly');
    expect(quote.amountRupees).toBe(3999);
    const order = {
      itemType:'ai_chiefs_subscription', itemId:'ai-cso', agencyId,
      status:'paid', paymentMethod:'razorpay', currency:'INR',
      amountRupees:quote.amountRupees, gstAmountRupees:0, totalAmountRupees:quote.amountRupees,
      metadata: {sku:quote.sku,period:quote.period,months:quote.months},
      orderId:'order_test_term1', paymentId:'pay_test_term1'
    } as unknown as IPayment;
    const grant = await financialTransaction(() => fulfillAiChiefsPurchase(order));
    expect(grant.expiresAt).toBeInstanceOf(Date);
    expect(await assertAiCsoEntitled(agencyId)).toMatchObject({subscriptionStatus:'active',companyName:'Standalone paid CSO'});
    const renew = {...order,orderId:'order_test_term2',paymentId:'pay_test_term2'} as IPayment;
    const second = await financialTransaction(()=>fulfillAiChiefsPurchase(renew));
    expect(second.expiresAt!.getTime()).toBeGreaterThan(grant.expiresAt!.getTime());
    const replay = await financialTransaction(()=>fulfillAiChiefsPurchase(renew));
    expect(replay).toMatchObject({alreadyFulfilled:true});
    const refund = {...renew,status:'refunded',refundedAmountRupees:quote.amountRupees} as IPayment;
    expect(await financialTransaction(()=>revokeAiChiefsPurchaseAfterRefund(refund))).toMatchObject({revoked:true,remainingExpiresAt:grant.expiresAt});
    // Historical term expiry must deny normal product access, not only checkout.
    await AiCsoWorkspace.updateOne({agencyId},{$set:{subscriptionExpiresAt:new Date(Date.now()-1000)}});
    await expect(assertAiCsoEntitled(agencyId)).rejects.toMatchObject({code:'AI_CSO_SUBSCRIPTION_REQUIRED'});
    await Agency.deleteOne({_id:business._id});
  });

  it('supports Super Admin configurable pricing, onboarding, and paid-only entitlement gating', async () => {
    // Non-super-admin cannot access admin pricing
    await request(app)
      .get('/api/ai-cso/admin/pricing')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .expect(403);

    // Super Admin configures pricing
    const priceRes = await request(app)
      .put('/api/ai-cso/admin/pricing')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ monthlyPricePaise: 449900, annualPricePaise: 4319000 })
      .expect(200);
    expect(priceRes.body.pricing.monthlyPricePaise).toBe(449900);

    // Owner onboards -> starts inactive
    const onboardRes = await request(app)
      .post('/api/ai-cso/onboard')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({
        companyName: 'Apex Staffing',
        industry: 'IT Services',
        annualRevenueTargetPaise: 120000000,
      })
      .expect(201);
    expect(onboardRes.body.workspace.subscriptionStatus).toBe('inactive');
    expect(onboardRes.body.workspace.pricePaise).toBe(449900);

    // Inactive workspace blocked from operational endpoints
    const blocked = await request(app)
      .get('/api/ai-cso/dashboard/owner')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .expect(403);
    expect(blocked.body.code).toBe('AI_CSO_SUBSCRIPTION_REQUIRED');

    await request(app)
      .post('/api/ai-cso/activate')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({ paymentReference: 'FORGED-PAYMENT' })
      .expect(403);
    // Super Admin manual activation unlocks workspace
    await request(app)
      .post('/api/ai-cso/activate')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ agencyId: agencyAId })
      .expect(200);

    await request(app)
      .get('/api/ai-cso/dashboard/owner')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .expect(200);
  });

  it('decomposes targets, manages CRM leads & follow-ups, and enforces strict role separation', async () => {
    await onboardAndActivateAgencyA(100000000);

    // Rep cannot create targets or view owner dashboard
    await request(app)
      .post('/api/ai-cso/targets')
      .set('Authorization', `Bearer ${repAToken}`)
      .send({ employeeUserId: repAId, name: 'Rep A', monthlyTargetPaise: 10000000 })
      .expect(403);

    await request(app)
      .get('/api/ai-cso/dashboard/owner')
      .set('Authorization', `Bearer ${repAToken}`)
      .expect(403);

    // Owner decomposes target for Rep A
    const targetRes = await request(app)
      .post('/api/ai-cso/targets')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({
        employeeUserId: repAId,
        managerUserId: ownerAId,
        name: 'Rep A',
        role: 'rep',
        monthlyTargetPaise: 20000000,
        dailyCallTarget: 20,
        dailyMeetingTarget: 3,
      })
      .expect(201);
    expect(targetRes.body.target.monthlyTargetPaise).toBe(20000000);

    // Owner creates a lead assigned to Rep A
    const leadRes = await request(app)
      .post('/api/ai-cso/leads')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({
        assignedToUserId: repAId,
        customerName: 'Vikram Mehta',
        company: 'Mehta Tech',
        phone: '+91-9876543210',
        stage: 'qualified',
        valuePaise: 5000000,
      })
      .expect(201);
    const leadId = leadRes.body.lead._id;

    // Rep A logs follow-up and marks deal won
    const followRes = await request(app)
      .post(`/api/ai-cso/leads/${leadId}/followup`)
      .set('Authorization', `Bearer ${repAToken}`)
      .send({
        stage: 'won',
        notes: 'Signed annual contract',
        callsLogged: 5,
        meetingsLogged: 1,
      })
      .expect(200);
    expect(followRes.body.lead.stage).toBe('won');

    // Employee dashboard reflects won revenue & activity
    const empDash = await request(app)
      .get('/api/ai-cso/dashboard/employee')
      .set('Authorization', `Bearer ${repAToken}`)
      .expect(200);
    expect(empDash.body.myTarget.achievedRevenuePaise).toBe(5000000);
    expect(empDash.body.myTarget.callsToday).toBe(5);
  });

  it('runs persistent scheduled questioning when owner is offline, recovers after restart, and escalates missed commitments', async () => {
    await onboardAndActivateAgencyA(100000000);

    await request(app)
      .post('/api/ai-cso/targets')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({
        employeeUserId: repAId,
        name: 'Rep A',
        role: 'rep',
        monthlyTargetPaise: 20000000,
        dailyCallTarget: 20,
      })
      .expect(201);

    // Create overdue lead (nextFollowUpAt in the past)
    const pastDate = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await AiCsoLead.create({
      agencyId: new mongoose.Types.ObjectId(agencyAId),
      assignedToUserId: new mongoose.Types.ObjectId(repAId),
      customerName: 'Neha Kapoor',
      company: 'Kapoor Logistics',
      stage: 'proposal',
      valuePaise: 3000000,
      nextFollowUpAt: pastDate,
    });

    // Simulate service restart recovery (no owner HTTP request needed)
    const pulse1 = await runPersistentSalesPulse(agencyAId, { isRestartRecovery: true });
    expect(pulse1.recoveredAfterRestartCount).toBe(1);
    expect(pulse1.totalRuns).toBe(1);
    expect(pulse1.questionsGenerated).toBeGreaterThanOrEqual(1);

    const stateDoc = await AiCsoSchedulerState.findOne({ key: `agency:${agencyAId}` }).lean();
    expect(stateDoc?.totalRuns).toBe(1);
    expect(stateDoc?.recoveredAfterRestartCount).toBe(1);

    // Employee sees automatic question and responds with a commitment due in the past (to test escalation)
    const empDash = await request(app)
      .get('/api/ai-cso/dashboard/employee')
      .set('Authorization', `Bearer ${repAToken}`)
      .expect(200);
    const missedFollowupQ = empDash.body.myQuestions.find((q: any) => q.triggerReason === 'missed_followup');
    expect(missedFollowupQ).toBeTruthy();

    const expiredDue = new Date(Date.now() - 60 * 1000).toISOString();
    await request(app)
      .post('/api/ai-cso/pulse/respond')
      .set('Authorization', `Bearer ${repAToken}`)
      .send({
        questionId: missedFollowupQ._id,
        employeeResponse: 'Client was travelling, calling at 4 PM',
        correctiveAction: 'Send revised proposal deck',
        commitmentDueAt: expiredDue,
      })
      .expect(200);

    // Next pulse detects missed commitment and escalates to manager
    const pulse2 = await runPersistentSalesPulse(agencyAId);
    expect(pulse2.escalationsTriggered).toBeGreaterThanOrEqual(1);

    const updatedQ = await AiCsoPulseQuestion.findById(missedFollowupQ._id).lean();
    expect(updatedQ?.commitmentStatus).toBe('missed');
    expect(updatedQ?.escalatedToManager).toBe(true);
  });

  it('computes forecast, recovery plan, and partner channels', async () => {
    await onboardAndActivateAgencyA(100000000); // ₹10L target

    await request(app)
      .post('/api/ai-cso/leads')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({
        assignedToUserId: repAId,
        customerName: 'Rohan Das',
        company: 'Das Retail',
        stage: 'proposal', // 75% weight
        valuePaise: 40000000, // ₹4L -> ₹3L weighted
        nextFollowUpAt: new Date(Date.now() - 3600000).toISOString(),
      })
      .expect(201);

    const forecastRes = await request(app)
      .get('/api/ai-cso/forecast')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .expect(200);
    expect(forecastRes.body.forecast.weightedPipelinePaise).toBe(30000000);
    expect(forecastRes.body.forecast.pacingStatus).toBe('behind');

    const recoveryRes = await request(app)
      .get('/api/ai-cso/recovery-plan')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .expect(200);
    expect(recoveryRes.body.recoveryPlan.overdueLeadCount).toBe(1);
    expect(recoveryRes.body.recoveryPlan.recommendedActions.length).toBeGreaterThan(0);

    const partnerRes = await request(app)
      .post('/api/ai-cso/partners')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({
        partnerName: 'Channel Pro India',
        channelType: 'reseller',
        contactEmail: 'sales@channelpro.in',
        commissionPct: 15,
      })
      .expect(201);
    expect(partnerRes.body.partner.partnerName).toBe('Channel Pro India');
  });

  it('enforces human-approval gate on termination, >15% discounts, and contract changes', async () => {
    await onboardAndActivateAgencyA(100000000);

    // Autonomous termination blocked
    const termBlocked = await request(app)
      .post('/api/ai-cso/approvals')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({
        actionType: 'termination',
        targetEmployeeUserId: repAId,
        summary: 'Terminate underperforming rep',
        executeAutonomous: true,
      })
      .expect(403);
    expect(termBlocked.body.code).toBe('HUMAN_APPROVAL_REQUIRED');

    // Discount > 15% on lead follow-up is intercepted and queued for human approval
    const leadRes = await request(app)
      .post('/api/ai-cso/leads')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({
        assignedToUserId: repAId,
        customerName: 'Ananya Roy',
        company: 'Roy FinTech',
        stage: 'proposal',
        valuePaise: 25000000,
      })
      .expect(201);

    const discountGate = await request(app)
      .post(`/api/ai-cso/leads/${leadRes.body.lead._id}/followup`)
      .set('Authorization', `Bearer ${repAToken}`)
      .send({ stage: 'proposal', discountPct: 22 })
      .expect(202);
    expect(discountGate.body.approvalRequired).toBe(true);
    expect(discountGate.body.approvalRequest.status).toBe('pending');

    // Rep cannot approve their own request; Owner can approve
    await request(app)
      .post(`/api/ai-cso/approvals/${discountGate.body.approvalRequest._id}/decide`)
      .set('Authorization', `Bearer ${repAToken}`)
      .send({ decision: 'approved' })
      .expect(403);

    const approved = await request(app)
      .post(`/api/ai-cso/approvals/${discountGate.body.approvalRequest._id}/decide`)
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({ decision: 'approved', decisionNote: 'Strategic enterprise logo' })
      .expect(200);
    expect(approved.body.approval.status).toBe('approved');
  });

  it('deduplicates notifications with AI CEO when both AI CEO and AI CSO are active', async () => {
    await onboardAndActivateAgencyA(100000000);

    // Activate AI CEO for Agency A
    await AiCeoGoalPlan.create({
      agencyId: new mongoose.Types.ObjectId(agencyAId),
      annualRevenueTargetRupees: 10000000,
      achievedRevenueRupees: 1000000,
      remainingRevenueRupees: 9000000,
      averageFeePerPlacementRupees: 100000,
      offerToPlacementRatePercent: 50,
      interviewToOfferRatePercent: 35,
      requiredPlacements: 90,
      requiredOffers: 180,
      requiredInterviews: 515,
      formulaSummary: 'Test plan',
      approvedByOwner: true,
    });

    await request(app)
      .post('/api/ai-cso/targets')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({
        employeeUserId: repAId,
        name: 'Rep A',
        role: 'rep',
        monthlyTargetPaise: 20000000,
        dailyCallTarget: 10,
      })
      .expect(201);

    const pulse = await runPersistentSalesPulse(agencyAId);
    expect(pulse.deduplicatedWithAiCeoCount).toBeGreaterThanOrEqual(1);

    const questions = await AiCsoPulseQuestion.find({ agencyId: new mongoose.Types.ObjectId(agencyAId) }).lean();
    expect(questions.some((q) => q.deduplicatedWithAiCeo === true)).toBe(true);
  });

  it('enforces strict multi-tenant agency isolation', async () => {
    await onboardAndActivateAgencyA(100000000);

    // Onboard & activate Agency B
    await request(app)
      .post('/api/ai-cso/onboard')
      .set('Authorization', `Bearer ${ownerBToken}`)
      .send({ companyName: 'Beta Corp', annualRevenueTargetPaise: 50000000 })
      .expect(201);
    await request(app)
      .post('/api/ai-cso/activate')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ agencyId: agencyBId })
      .expect(200);

    const leadARes = await request(app)
      .post('/api/ai-cso/leads')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({
        assignedToUserId: repAId,
        customerName: 'Secret Client A',
        company: 'Secret Corp',
        valuePaise: 9000000,
      })
      .expect(201);

    // Agency B cannot see Agency A's leads
    const leadsB = await request(app)
      .get('/api/ai-cso/leads')
      .set('Authorization', `Bearer ${ownerBToken}`)
      .expect(200);
    expect(leadsB.body.leads).toHaveLength(0);

    // Agency B cannot mutate Agency A's lead
    await request(app)
      .post(`/api/ai-cso/leads/${leadARes.body.lead._id}/followup`)
      .set('Authorization', `Bearer ${ownerBToken}`)
      .send({ stage: 'won' })
      .expect(404);
  });
});
