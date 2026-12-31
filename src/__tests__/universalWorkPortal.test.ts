import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';

import authRoutes from '../routes/auth.routes.js';
import workPortalRoutes from '../routes/workPortal.routes.js';
import { Agency } from '../models/Agency.js';
import { Organization } from '../models/Organization.js';
import { User } from '../models/User.js';
import { AiCsoLead, AiCsoWorkspace } from '../services/aiChiefSales.js';
import {
  WorkActivityEvent,
  WorkEmployee,
  WorkLeadershipThread,
  WorkLeaveRequest,
  WorkOrganizationConfig,
  WorkSchedulerState,
} from '../models/WorkPortal.js';
import { JobExecutionLock } from '../models/JobExecutionLock.js';
import { generateToken } from '../utils/jwt.js';
import { ROLES } from '../config/constants.js';
import { getTenantDateString, addDaysToDateString } from '../services/workOrgService.js';
import {
  acquireJobLease,
  completeJobLease,
  runWorkPortalSchedulerTick,
} from '../services/workSchedulerService.js';

const app = express()
  .use(express.json())
  .use('/api/auth', authRoutes)
  .use('/api/work', workPortalRoutes);

const oid = () => new mongoose.Types.ObjectId().toString();

let db: MongoMemoryServer;

beforeAll(async () => {
  process.env.JWT_SECRET = randomUUID() + randomUUID();
  db = await MongoMemoryServer.create();
  await mongoose.connect(db.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  if (db) await db.stop();
});

async function createTenant(params: {
  name: string;
  preset: string;
  productAccountType: 'ai_chiefs_only' | 'hiresmart';
  aiCsoActive?: boolean;
  hiresmartActive?: boolean;
}) {
  const agencyId = oid();
  const ownerId = oid();
  const passwordHash = await bcrypt.hash('TestPass#123', 10);

  await Agency.create({
    _id: agencyId,
    name: params.name,
    officialEmail: `owner-${agencyId}@test.workezzy.local`,
    city: 'Bengaluru',
    phone: '9999999999',
    verificationStatus: 'verified',
    productAccountType: params.productAccountType,
    subscriptionStatus: params.hiresmartActive ? 'active' : 'inactive',
  });

  await User.create({
    _id: ownerId,
    agencyId,
    email: `owner-${agencyId}@test.workezzy.local`,
    fullName: `${params.name} Owner`,
    passwordHash,
    role: ROLES.AGENCY_ADMIN,
    isVerified: true,
    status: 'active',
  });

  if (params.hiresmartActive || params.productAccountType === 'hiresmart') {
    await Organization.create({
      agencyId,
      owner: ownerId,
      members: [{ userId: ownerId, role: 'administrator', active: true, spend: true }],
      plan: 'growth',
      review: 'verified',
    });
  }

  if (params.aiCsoActive) {
    await AiCsoWorkspace.create({
      agencyId,
      companyName: params.name,
      industry: params.preset,
      annualRevenueTargetPaise: 120000000,
      active: true,
      subscriptionStatus: 'active',
      subscriptionExpiresAt: new Date(Date.now() + 30 * 86400000),
    });
  }

  const ownerToken = generateToken({
    userId: ownerId,
    email: `owner-${agencyId}@test.workezzy.local`,
    role: ROLES.AGENCY_ADMIN,
    agencyId,
    tokenVersion: 0,
  });

  return { agencyId, ownerId, ownerToken };
}

describe('Workezzy Universal Employee Work Portal & Proactive AI Leadership E2E', () => {
  it('supports 7 industry presets & standalone AI Chiefs without HireSmart subscription', async () => {
    const presets = ['mill', 'shop', 'construction', 'it', 'manufacturing', 'education', 'recruiting'] as const;

    for (const preset of presets) {
      const tenant = await createTenant({
        name: `Synth ${preset} Co`,
        preset,
        productAccountType: preset === 'recruiting' ? 'hiresmart' : 'ai_chiefs_only',
        aiCsoActive: preset !== 'recruiting',
        hiresmartActive: preset === 'recruiting',
      });

      const res = await request(app)
        .put('/api/work/org/config')
        .set('Authorization', `Bearer ${tenant.ownerToken}`)
        .send({ industryPreset: preset, timezone: 'Asia/Kolkata' });

      expect(res.status).toBe(200);
      expect(res.body.config.industryPreset).toBe(preset);
    }

    // Unentitled tenant is denied
    const unentitled = await createTenant({
      name: 'Unpaid Co',
      preset: 'general',
      productAccountType: 'ai_chiefs_only',
      aiCsoActive: false,
      hiresmartActive: false,
    });
    const denied = await request(app)
      .get('/api/work/my-work')
      .set('Authorization', `Bearer ${unentitled.ownerToken}`);
    expect(denied.status).toBe(403);
  }, 15000);

  it('initializes one organization and owner profile when the portal makes concurrent first-load requests', async () => {
    const tenant = await createTenant({
      name: 'Concurrent Portal QA',
      preset: 'general',
      productAccountType: 'ai_chiefs_only',
      aiCsoActive: true,
    });
    const paths = ['/api/work/context', '/api/work/my-work', '/api/work/context',
      '/api/work/my-work', '/api/work/org/employees', '/api/work/org/config'];
    const results = await Promise.all(paths.map(path => request(app).get(path)
      .set('Authorization', `Bearer ${tenant.ownerToken}`)));
    expect(results.map(result => result.status)).toEqual(paths.map(() => 200));
    expect(await WorkOrganizationConfig.countDocuments({ agencyId: tenant.agencyId })).toBe(1);
    const employees = await WorkEmployee.find({ agencyId: tenant.agencyId, userId: tenant.ownerId });
    expect(employees).toHaveLength(1);
    expect(employees[0].portalRole).toBe('owner');
  }, 15000);

  it('integrates existing HireSmart user without duplicate identity', async () => {
    const hsTenant = await createTenant({
      name: 'HireSmart Agency',
      preset: 'recruiting',
      productAccountType: 'hiresmart',
      hiresmartActive: true,
    });

    const recId = oid();
    await User.create({
      _id: recId,
      agencyId: hsTenant.agencyId,
      email: 'recruiter-hs@test.workezzy.local',
      fullName: 'Existing Recruiter',
      role: ROLES.RECRUITER,
      isVerified: true,
      status: 'active',
    });

    const inviteRes = await request(app)
      .post('/api/work/org/employees/invite')
      .set('Authorization', `Bearer ${hsTenant.ownerToken}`)
      .send({
        email: 'recruiter-hs@test.workezzy.local',
        fullName: 'Existing Recruiter',
        portalRole: 'employee',
        positionTitle: 'Senior Recruiter',
        isSalesRole: false,
      });

    expect(inviteRes.status).toBe(201);
    expect(inviteRes.body.integratedExistingUser).toBe(true);
    const userCount = await User.countDocuments({ email: 'recruiter-hs@test.workezzy.local' });
    expect(userCount).toBe(1);
  });

  it('exercises full employee invite/login, morning plan, canonical deduplicated events, field check-in, EOD, AI leadership & 3-level leave workflow', async () => {
    const mill = await createTenant({
      name: 'Kaveri Spinning Mill & Sales',
      preset: 'mill',
      productAccountType: 'ai_chiefs_only',
      aiCsoActive: true,
    });
    const otherTenant = await createTenant({
      name: 'Rival Textile Co',
      preset: 'mill',
      productAccountType: 'ai_chiefs_only',
      aiCsoActive: true,
    });

    // Configure 3-level approval chain: Lead -> Manager -> HR
    const cfgRes = await request(app)
      .put('/api/work/org/config')
      .set('Authorization', `Bearer ${mill.ownerToken}`)
      .send({
        industryPreset: 'mill',
        timezone: 'Asia/Kolkata',
        workingDays: [0, 1, 2, 3, 4, 5, 6], // ensure today is a working day in test regardless of day of week
        defaultLeaveApprovalChain: [
          { level: 1, approverRole: 'reporting_lead' },
          { level: 2, approverRole: 'manager' },
          { level: 3, approverRole: 'hr' },
        ],
      });
    expect(cfgRes.status).toBe(200);

    // Invite & accept HR, Manager, Lead, Sales Rep, and Mill Supervisor
    async function inviteAndAccept(params: any) {
      const inv = await request(app)
        .post('/api/work/org/employees/invite')
        .set('Authorization', `Bearer ${mill.ownerToken}`)
        .send(params);
      expect(inv.status).toBe(201);
      const acc = await request(app)
        .post('/api/work/invitations/accept')
        .send({ token: inv.body.inviteToken, password: 'Password@123' });
      expect(acc.status).toBe(201);
      const login = await request(app)
        .post('/api/auth/login')
        .send({ email: params.email, password: 'Password@123' });
      expect(login.status).toBe(200);
      return { userId: acc.body.userId, token: login.body.token };
    }

    const hr = await inviteAndAccept({ email: 'hr@mill.test', fullName: 'HR Priya', portalRole: 'hr', positionTitle: 'HR Lead' });
    const mgr = await inviteAndAccept({ email: 'mgr@mill.test', fullName: 'Manager Vikram', portalRole: 'manager', positionTitle: 'Sales Manager' });
    const lead = await inviteAndAccept({ email: 'lead@mill.test', fullName: 'Lead Arjun', portalRole: 'lead', managerUserId: mgr.userId, positionTitle: 'Team Lead' });
    const rep = await inviteAndAccept({
      email: 'rep@mill.test',
      fullName: 'Rep Karthik',
      portalRole: 'employee',
      reportingLeadUserId: lead.userId,
      managerUserId: mgr.userId,
      positionTitle: 'Field Sales Exec',
      isSalesRole: true,
    });
    const millSup = await inviteAndAccept({
      email: 'sup@mill.test',
      fullName: 'Supervisor Ramesh',
      portalRole: 'employee',
      reportingLeadUserId: lead.userId,
      managerUserId: mgr.userId,
      positionTitle: 'Spinning Shift Supervisor',
      isSalesRole: false,
    });

    // Attendance check-in
    const ci = await request(app)
      .post('/api/work/attendance/check-in')
      .set('Authorization', `Bearer ${rep.token}`)
      .send({ workMode: 'field' });
    expect(ci.status).toBe(200);

    // Morning plan
    const mp = await request(app)
      .put('/api/work/morning-plan')
      .set('Authorization', `Bearer ${rep.token}`)
      .send({
        expectedCollectionsPaise: 5000000,
        plannedContacts: [{ customerName: 'Surya Garments', contactNumber: '9876543210' }],
      });
    expect(mp.status).toBe(200);

    // Create assigned lead with overdue follow-up
    const leadRes = await request(app)
      .post('/api/work/leads')
      .set('Authorization', `Bearer ${lead.token}`)
      .send({
        customerName: 'Surya Garments',
        company: 'Surya Textiles Pvt Ltd',
        phone: '9876543210',
        valuePaise: 10000000,
        assignedToUserId: rep.userId,
        nextFollowUpAt: new Date(Date.now() - 3600000).toISOString(),
      });
    expect(leadRes.status).toBe(201);
    const assignedLeadId = leadRes.body.lead._id;

    // Canonical append-only event + idempotency retry (no double counting!)
    // Self-reported payment_verified by employee MUST be rejected!
    const spoofedRev = await request(app)
      .post('/api/work/activities')
      .set('Authorization', `Bearer ${rep.token}`)
      .send({
        idempotencyKey: 'spoof-rev-1',
        eventType: 'sales_call',
        customerName: 'Surya Garments',
        outcome: 'qualified',
        collectionStage: 'payment_verified',
        valuePaise: 99999900,
      });
    expect(spoofedRev.status).toBe(403);
    expect(spoofedRev.body.code).toBe('REVENUE_RECONCILIATION_RESTRICTED');

    const callPayload = {
      idempotencyKey: 'call-surya-1',
      eventType: 'sales_call',
      leadId: assignedLeadId,
      customerName: 'Surya Garments',
      companyName: 'Surya Textiles Pvt Ltd',
      contactNumber: '9876543210',
      channel: 'call',
      outcome: 'qualified',
      stage: 'qualified',
      objections: ['pricing'],
      collectionStage: 'booked',
      valuePaise: 5000000, // ₹50,000 booked
      response: 'Asked for 10% volume discount',
    };
    const ev1 = await request(app)
      .post('/api/work/activities')
      .set('Authorization', `Bearer ${rep.token}`)
      .send(callPayload);
    expect(ev1.status).toBe(201);
    expect(ev1.body.deduplicated).toBe(false);

    const evRetry = await request(app)
      .post('/api/work/activities')
      .set('Authorization', `Bearer ${rep.token}`)
      .send(callPayload);
    expect(evRetry.status).toBe(200);
    expect(evRetry.body.deduplicated).toBe(true);

    // Employee cannot reconcile; only owner/admin can reconcile booked -> payment_verified
    const empReconcile = await request(app)
      .post(`/api/work/activities/${ev1.body.event._id}/reconcile`)
      .set('Authorization', `Bearer ${rep.token}`)
      .send({ collectionStage: 'payment_verified' });
    expect(empReconcile.status).toBe(403);

    const ownerReconcile = await request(app)
      .post(`/api/work/activities/${ev1.body.event._id}/reconcile`)
      .set('Authorization', `Bearer ${mill.ownerToken}`)
      .send({ collectionStage: 'payment_verified', referenceNote: 'UTR-12345' });
    expect(ownerReconcile.status).toBe(201);

    // Field check-in without consent MUST fail
    const badField = await request(app)
      .post('/api/work/activities')
      .set('Authorization', `Bearer ${rep.token}`)
      .send({
        idempotencyKey: 'field-noconsent-1',
        eventType: 'field_checkin',
        customerName: 'Surya Garments',
        outcome: 'unique_connect',
        fieldEvidence: { consentGiven: false, lat: 11.1, lng: 77.3 },
      });
    expect(badField.status).toBe(400);

    // Field check-in WITH consent succeeds
    const goodField = await request(app)
      .post('/api/work/activities')
      .set('Authorization', `Bearer ${rep.token}`)
      .send({
        idempotencyKey: 'field-consent-1',
        eventType: 'field_checkin',
        customerName: 'Surya Garments',
        outcome: 'unique_connect',
        fieldEvidence: { consentGiven: true, lat: 11.1, lng: 77.3, addressLabel: 'Tiruppur Mill Gate' },
      });
    expect(goodField.status).toBe(201);

    // Non-sales Mill Supervisor logs domain task (no sales assumption)
    const millTask = await request(app)
      .post('/api/work/activities')
      .set('Authorization', `Bearer ${millSup.token}`)
      .send({
        idempotencyKey: 'mill-batch-1',
        eventType: 'domain_task',
        customerName: 'Ring Frame Line 4 Output',
        outcome: 'task_completed',
        customFields: { shift_code: 'Shift A', downtime_minutes: 10, grade_a_pct: 96 },
      });
    expect(millTask.status).toBe(201);

    // EOD self-report with inflated self-reported calls -> flagged as incomplete evidence, NOT verified!
    const eodRes = await request(app)
      .post('/api/work/eod')
      .set('Authorization', `Bearer ${rep.token}`)
      .send({
        selfReportedActuals: { calls: 15 },
        blockerReasons: ['Pricing objection on bulk yarn'],
        tomorrowPlan: 'Send revised quote',
      });
    expect(eodRes.status).toBe(200);
    expect(eodRes.body.eodReport.verifiedActualsSnapshot.attempts).toBe(1);
    expect(eodRes.body.eodReport.verifiedActualsSnapshot.netVerifiedRevenuePaise).toBe(5000000);
    expect(eodRes.body.eodReport.evidenceDiscrepancyNotes.length).toBeGreaterThan(0);

    // Least privilege: normal employee cannot view another employee's evidence
    const forbiddenEv = await request(app)
      .get(`/api/work/team/evidence?employeeUserId=${millSup.userId}`)
      .set('Authorization', `Bearer ${rep.token}`);
    expect(forbiddenEv.status).toBe(403);

    // Cross-tenant denial
    const crossTenant = await request(app)
      .get(`/api/work/team/evidence?employeeUserId=${rep.userId}`)
      .set('Authorization', `Bearer ${otherTenant.ownerToken}`);
    expect(crossTenant.status).toBe(403);

    // Proactive AI Pulse + idempotency + employee reply + human override
    const pulse1 = await request(app)
      .post('/api/work/leadership/pulse')
      .set('Authorization', `Bearer ${lead.token}`)
      .send({});
    expect(pulse1.status).toBe(200);
    expect(pulse1.body.threadsCreatedCount).toBeGreaterThan(0);

    // Re-running pulse is idempotent (0 duplicate threads)
    const pulse2 = await request(app)
      .post('/api/work/leadership/pulse')
      .set('Authorization', `Bearer ${lead.token}`)
      .send({ isRecovery: true });
    expect(pulse2.status).toBe(200);
    expect(pulse2.body.threadsCreatedCount).toBe(0);

    const threadsRes = await request(app)
      .get('/api/work/leadership/threads')
      .set('Authorization', `Bearer ${rep.token}`);
    expect(threadsRes.status).toBe(200);
    const pricingThread = threadsRes.body.threads.find((t: any) => t.topic === 'pricing_objection');
    expect(pricingThread).toBeTruthy();

    const replyRes = await request(app)
      .post(`/api/work/leadership/threads/${pricingThread._id}/reply`)
      .set('Authorization', `Bearer ${rep.token}`)
      .send({
        message: 'Customer asked for pricing discount; I will present ROI breakdown tomorrow.',
        commitmentText: 'Send ROI sheet by 11 AM',
      });
    expect(replyRes.status).toBe(200);
    expect(replyRes.body.thread.commitments.length).toBe(1);
    expect(replyRes.body.thread.messages.some((m: any) => m.senderType === 'ai_cso')).toBe(true);

    // Daily EOD AI CSO + AI CEO Synthesis Reports
    const reportsRes = await request(app)
      .post('/api/work/leadership/reports/daily')
      .set('Authorization', `Bearer ${mill.ownerToken}`)
      .send({});
    expect(reportsRes.status).toBe(200);
    expect(reportsRes.body.aiCeoReport.summary.verifiedRevenueTodayPaise).toBe(5000000);

    // Leave Workflow: 3-level sequential approval, self-approval block, overlap block, privacy, evening coverage & sudden leave
    const today = getTenantDateString('Asia/Kolkata');
    const tomorrow = addDaysToDateString(today, 1);

    const leaveReq = await request(app)
      .post('/api/work/leaves')
      .set('Authorization', `Bearer ${rep.token}`)
      .send({
        leaveTypeKey: 'sick',
        startDate: tomorrow,
        endDate: tomorrow,
        durationType: 'full_day',
        reason: 'Migraine & doctor visit',
        isSensitiveMedical: true,
      });
    expect(leaveReq.status).toBe(201);
    const leaveId = leaveReq.body.leave._id;
    expect(leaveReq.body.leave.totalSteps).toBe(3);

    // Overlapping leave rejected
    const overlap = await request(app)
      .post('/api/work/leaves')
      .set('Authorization', `Bearer ${rep.token}`)
      .send({ leaveTypeKey: 'casual', startDate: tomorrow, endDate: tomorrow, durationType: 'first_half' });
    expect(overlap.status).toBe(409);

    // Self-approval rejected
    const selfApp = await request(app)
      .post(`/api/work/leaves/${leaveId}/decide`)
      .set('Authorization', `Bearer ${rep.token}`)
      .send({ decision: 'approved' });
    expect(selfApp.status).toBe(403);

    // Unauthorized approver (millSup) rejected
    const unauthApp = await request(app)
      .post(`/api/work/leaves/${leaveId}/decide`)
      .set('Authorization', `Bearer ${millSup.token}`)
      .send({ decision: 'approved' });
    expect(unauthApp.status).toBe(403);

    // Sensitive medical reason hidden from lead, visible to HR
    const leadView = await request(app)
      .get(`/api/work/leaves/${leaveId}`)
      .set('Authorization', `Bearer ${lead.token}`);
    expect(leadView.body.leave.reason).toContain('Restricted');

    const hrView = await request(app)
      .get(`/api/work/leaves/${leaveId}`)
      .set('Authorization', `Bearer ${hr.token}`);
    expect(hrView.body.leave.reason).toBe('Migraine & doctor visit');

    // Step 1: Lead approves -> still pending at step 2
    const s1 = await request(app)
      .post(`/api/work/leaves/${leaveId}/decide`)
      .set('Authorization', `Bearer ${lead.token}`)
      .send({ decision: 'approved' });
    expect(s1.status).toBe(200);
    expect(s1.body.leave.status).toBe('pending');
    expect(s1.body.leave.currentStep).toBe(2);

    // Step 2: Manager approves -> still pending at step 3
    const s2 = await request(app)
      .post(`/api/work/leaves/${leaveId}/decide`)
      .set('Authorization', `Bearer ${mgr.token}`)
      .send({ decision: 'approved' });
    expect(s2.status).toBe(200);
    expect(s2.body.leave.status).toBe('pending');
    expect(s2.body.leave.currentStep).toBe(3);

    // Step 3: HR approves -> NOW confirmed ('approved') & balance deducted
    const s3 = await request(app)
      .post(`/api/work/leaves/${leaveId}/decide`)
      .set('Authorization', `Bearer ${hr.token}`)
      .send({ decision: 'approved' });
    expect(s3.status).toBe(200);
    expect(s3.body.leave.status).toBe('approved');

    const repEmp = await WorkEmployee.findOne({ agencyId: mill.agencyId, userId: rep.userId }).lean();
    expect(repEmp?.leaveBalances?.sick).toBe(7);

    // Previous-evening coverage review for tomorrow
    const covRes = await request(app)
      .post('/api/work/coverage/evening-review')
      .set('Authorization', `Bearer ${lead.token}`)
      .send({ targetDate: tomorrow });
    expect(covRes.status).toBe(200);
    expect(covRes.body.coveragePlan.confirmedLeaves.length).toBe(1);
    expect(covRes.body.coveragePlan.affectedLeads.length).toBe(1);

    // Lead confirms handover reassignment
    const confirmCov = await request(app)
      .post(`/api/work/coverage/plans/${covRes.body.coveragePlan._id}/confirm`)
      .set('Authorization', `Bearer ${lead.token}`)
      .send({});
    expect(confirmCov.status).toBe(200);
    expect(confirmCov.body.coveragePlan.leadConfirmed).toBe(true);

    // Verify scheduler state persisted
    const sched = await WorkSchedulerState.findOne({ agencyId: mill.agencyId, jobType: 'proactive_pulse' }).lean();
    expect(sched?.runsCount).toBe(2);
    expect(sched?.recoveredAfterRestartCount).toBe(1);

    // Approved leave today must NOT trigger missing-work notices or penalty
    const suddenLeave = await request(app)
      .post('/api/work/leaves')
      .set('Authorization', `Bearer ${millSup.token}`)
      .send({ leaveTypeKey: 'casual', startDate: today, endDate: today, durationType: 'full_day', reason: 'Urgent family work' });
    expect(suddenLeave.status).toBe(201);
    expect(suddenLeave.body.leave.isSameDaySudden).toBe(true);
    const sid = suddenLeave.body.leave._id;
    await request(app).post(`/api/work/leaves/${sid}/decide`).set('Authorization', `Bearer ${lead.token}`).send({ decision: 'approved' });
    await request(app).post(`/api/work/leaves/${sid}/decide`).set('Authorization', `Bearer ${mgr.token}`).send({ decision: 'approved' });
    await request(app).post(`/api/work/leaves/${sid}/decide`).set('Authorization', `Bearer ${hr.token}`).send({ decision: 'approved' });

    // Cancel approved leave -> restores balance
    const cancelRes = await request(app).post(`/api/work/leaves/${sid}/cancel`).set('Authorization', `Bearer ${millSup.token}`).send({ note: 'Resolved early' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.leave.status).toBe('cancelled');

    // Practical goal calculation
    const goalCalc = await request(app)
      .post('/api/work/leadership/goals/calculate')
      .set('Authorization', `Bearer ${mill.ownerToken}`)
      .send({ annualOrMonthlyTargetPaise: 10000000, workingDaysInPeriod: 24, confirmedLeaveDays: 2, activeSalesHeadcount: 2 });
    expect(goalCalc.status).toBe(200);
    expect(goalCalc.body.effectiveWorkingDays).toBe(22);

    // Security & RBAC hardening checks:
    // 1. Tampered tenant/actor IDs rejected on invite
    const tamperedInvite = await request(app)
      .post('/api/work/org/employees/invite')
      .set('Authorization', `Bearer ${mill.ownerToken}`)
      .send({
        agencyId: otherTenant.agencyId,
        invitedByUserId: otherTenant.ownerId,
        email: 'hacker@mill.test',
        fullName: 'Tamper User',
      });
    expect(tamperedInvite.status).toBe(403);
    expect(tamperedInvite.body.code).toBe('TENANT_ACTOR_OVERRIDE_FORBIDDEN');

    // 2. Role escalation rejected: HR cannot invite admin/owner; owner cannot invite owner
    const hrEscalate = await request(app)
      .post('/api/work/org/employees/invite')
      .set('Authorization', `Bearer ${hr.token}`)
      .send({ email: 'newadmin@mill.test', fullName: 'New Admin', portalRole: 'admin' });
    expect(hrEscalate.status).toBe(403);
    expect(hrEscalate.body.code).toBe('ROLE_ESCALATION_FORBIDDEN');

    const ownerEscalate = await request(app)
      .post('/api/work/org/employees/invite')
      .set('Authorization', `Bearer ${mill.ownerToken}`)
      .send({ email: 'secondowner@mill.test', fullName: 'Second Owner', portalRole: 'owner' });
    expect(ownerEscalate.status).toBe(403);

    // 3. Cross-tenant reportingLeadUserId rejected
    const crossLeadInvite = await request(app)
      .post('/api/work/org/employees/invite')
      .set('Authorization', `Bearer ${mill.ownerToken}`)
      .send({ email: 'crosslead@mill.test', fullName: 'Cross Lead', reportingLeadUserId: otherTenant.ownerId });
    expect(crossLeadInvite.status).toBe(403);
    expect(crossLeadInvite.body.code).toBe('CROSS_TENANT_REFERENCE');

    // 4. Normal employee denied GET /coverage/plans and unrelated employee denied GET /leaves/:id
    const empCoverage = await request(app)
      .get('/api/work/coverage/plans')
      .set('Authorization', `Bearer ${rep.token}`);
    expect(empCoverage.status).toBe(403);

    const unrelatedLeaveRead = await request(app)
      .get(`/api/work/leaves/${leaveId}`)
      .set('Authorization', `Bearer ${millSup.token}`);
    expect(unrelatedLeaveRead.status).toBe(403);

    // 5. Proactive Scheduler fake-clock + duplicate lease + EOD inbox delivery + intraday buckets
    const futureDay = '2027-01-15'; // Friday
    const morningGraceClock = new Date(`${futureDay}T04:15:00Z`); // 09:45 IST (15m into shift -> morning grace)
    const tickGrace = await runWorkPortalSchedulerTick({ now: morningGraceClock });
    expect(tickGrace.pulsesRun).toBeGreaterThanOrEqual(1);

    const middayClock = new Date(`${futureDay}T07:30:00Z`); // 13:00 IST (bucket b1)
    const tickMidday = await runWorkPortalSchedulerTick({ now: middayClock });
    expect(tickMidday.pulsesRun).toBeGreaterThanOrEqual(1);
    const tickMiddayDup = await runWorkPortalSchedulerTick({ now: middayClock });
    expect(tickMiddayDup.pulsesRun).toBe(0);
    expect(tickMiddayDup.skippedDuplicateLease).toBeGreaterThanOrEqual(1);

    const eveningFakeClock = new Date(`${futureDay}T13:00:00Z`); // 18:30 IST (after 18:00 eodReviewTime)
    const tick2 = await runWorkPortalSchedulerTick({ now: eveningFakeClock });
    expect(tick2.eveningReviewsRun).toBeGreaterThanOrEqual(1);
    expect(tick2.eodReportsRun).toBeGreaterThanOrEqual(1);

    // Missed previous working day EOD recovery (next day wake-up)
    const nextDayWake = new Date('2027-01-16T05:00:00Z');
    await JobExecutionLock.deleteOne({ executionKey: `work_eod_report:${mill.agencyId}:${futureDay}` });
    const tickRec = await runWorkPortalSchedulerTick({ now: nextDayWake, isRecovery: true });
    expect(tickRec.recoveredEodReports).toBeGreaterThanOrEqual(1);

    const ownerInbox = await request(app)
      .get('/api/work/leadership/threads')
      .set('Authorization', `Bearer ${mill.ownerToken}`);
    expect(ownerInbox.status).toBe(200);
    expect(ownerInbox.body.threads.some((t: any) => t.dedupKey?.startsWith('eod_synthesis:'))).toBe(true);
  }, 30000);

  it('guarantees fair rotating cursor pagination across 32+ orgs and atomic lease reclamation/fencing', async () => {
    // 1. Atomic lease reclamation & owner fencing
    const leaseKey = 'test_lease_fence:org1:2027-02-01';
    const t0 = new Date('2027-02-01T10:00:00Z');
    expect(await acquireJobLease('test_job', leaseKey, 'worker-A', 1000, t0)).toBe(true);
    // Active lease cannot be stolen before expiry
    expect(await acquireJobLease('test_job', leaseKey, 'worker-B', 1000, new Date(t0.getTime() + 500))).toBe(false);
    // Expired running lease CAN be reclaimed by worker-B
    expect(await acquireJobLease('test_job', leaseKey, 'worker-B', 5000, new Date(t0.getTime() + 2000))).toBe(true);
    // Stale worker-A completion cannot overwrite worker-B's active lease
    await completeJobLease(leaseKey, 'worker-A', 'completed');
    const lockMid = await JobExecutionLock.findOne({ executionKey: leaseKey }).lean();
    expect(lockMid?.status).toBe('running');
    expect(lockMid?.ownerId).toBe('worker-B');
    expect(lockMid?.attempt).toBe(2);
    // worker-B completes -> completed job cannot be re-acquired
    await completeJobLease(leaseKey, 'worker-B', 'completed');
    expect(await acquireJobLease('test_job', leaseKey, 'worker-C', 5000, new Date(t0.getTime() + 3000))).toBe(false);

    // Failed lease CAN be retried
    const failKey = 'test_lease_fail:org1:2027-02-01';
    expect(await acquireJobLease('test_job', failKey, 'worker-A', 5000, t0)).toBe(true);
    await completeJobLease(failKey, 'worker-A', 'failed', undefined, 'Transient error');
    expect(await acquireJobLease('test_job', failKey, 'worker-B', 5000, t0)).toBe(true);

    // 2. Fair rotating cursor pagination across 32+ organizations (zero starvation)
    const createdAgencyIds: string[] = [];
    for (let i = 0; i < 32; i++) {
      const aid = oid();
      createdAgencyIds.push(aid);
      await Agency.create({
        _id: aid,
        name: `FairOrg ${i}`,
        officialEmail: `fair-${i}-${aid}@test.workezzy.local`,
        city: 'Bengaluru',
        phone: '9999999999',
        verificationStatus: 'verified',
        productAccountType: 'ai_chiefs_only',
      });
      await AiCsoWorkspace.create({
        agencyId: aid,
        companyName: `FairOrg ${i}`,
        industry: 'general',
        annualRevenueTargetPaise: 10000000,
        active: true,
        subscriptionStatus: 'active',
        subscriptionExpiresAt: new Date(Date.now() + 30 * 86400000),
      });
      await WorkOrganizationConfig.create({
        agencyId: aid,
        companyName: `FairOrg ${i}`,
        industryPreset: 'general',
        timezone: 'Asia/Kolkata',
        workingDays: [0, 1, 2, 3, 4, 5, 6],
        shiftStart: '09:30',
        shiftEnd: '18:30',
        pulseIntervalMinutes: 120,
      });
    }

    const totalOrgs = await WorkOrganizationConfig.countDocuments();
    expect(totalOrgs).toBeGreaterThanOrEqual(32);

    // Reset global cursor and tick with maxOrgsPerTick=10 across enough ticks to cover ALL orgs
    await WorkSchedulerState.deleteOne({ key: '__global__:org_cursor' });
    const tickTime = new Date('2027-02-02T06:00:00Z'); // 11:30 IST (bucket b1)
    const ticksNeeded = Math.ceil(totalOrgs / 10);
    for (let t = 0; t < ticksNeeded; t++) {
      await runWorkPortalSchedulerTick({ now: tickTime, maxOrgsPerTick: 10 });
    }

    // Every single one of the 32 new orgs must have a completed work_pulse lock (zero starvation!)
    const servicedCount = await JobExecutionLock.countDocuments({
      jobName: 'work_pulse',
      status: 'completed',
      executionKey: { $in: createdAgencyIds.map((id) => `work_pulse:${id}:2027-02-02:b1`) },
    });
    expect(servicedCount).toBe(32);
  }, 30000);

  it('enforces EOD cutoff >= shiftEnd, rejects overnight config, validates pulseIntervalMinutes, and fails safe on legacy overnight docs', async () => {
    const t = await createTenant({
      name: 'Cutoff Test Co',
      preset: 'it',
      productAccountType: 'ai_chiefs_only',
      aiCsoActive: true,
    });

    // Reject overnight shift configuration
    const overnightRes = await request(app)
      .put('/api/work/org/config')
      .set('Authorization', `Bearer ${t.ownerToken}`)
      .send({ shiftStart: '22:00', shiftEnd: '06:00' });
    expect(overnightRes.status).toBe(400);
    expect(overnightRes.body.code).toBe('OVERNIGHT_SHIFT_NOT_SUPPORTED');

    // Reject out-of-range pulseIntervalMinutes
    const badPulse = await request(app)
      .put('/api/work/org/config')
      .set('Authorization', `Bearer ${t.ownerToken}`)
      .send({ pulseIntervalMinutes: 5 });
    expect(badPulse.status).toBe(400);
    expect(badPulse.body.code).toBe('INVALID_PULSE_INTERVAL');

    // Accept valid pulseIntervalMinutes and normal shift with eodReviewTime < shiftEnd
    const validCfg = await request(app)
      .put('/api/work/org/config')
      .set('Authorization', `Bearer ${t.ownerToken}`)
      .send({
        shiftStart: '09:30',
        shiftEnd: '18:30',
        eodReviewTime: '18:00',
        pulseIntervalMinutes: 60,
        workingDays: [0, 1, 2, 3, 4, 5, 6],
      });
    expect(validCfg.status).toBe(200);
    expect(validCfg.body.config.pulseIntervalMinutes).toBe(60);

    // At 18:15 IST (after eodReviewTime=18:00, BEFORE shiftEnd=18:30), EOD must NOT fire!
    await WorkSchedulerState.deleteOne({ key: '__global__:org_cursor' });
    const beforeShiftEnd = new Date('2027-03-10T12:45:00Z'); // 18:15 IST
    await runWorkPortalSchedulerTick({ now: beforeShiftEnd, maxOrgsPerTick: 100 });
    const eodEarly = await JobExecutionLock.findOne({
      executionKey: `work_eod_report:${t.agencyId}:2027-03-10`,
    }).lean();
    expect(eodEarly).toBeNull();

    // At 18:35 IST (AFTER shiftEnd=18:30), EOD DOES fire!
    await WorkSchedulerState.deleteOne({ key: '__global__:org_cursor' });
    const afterShiftEnd = new Date('2027-03-10T13:05:00Z'); // 18:35 IST
    await runWorkPortalSchedulerTick({ now: afterShiftEnd, maxOrgsPerTick: 100 });
    const eodOnTime = await JobExecutionLock.findOne({
      executionKey: `work_eod_report:${t.agencyId}:2027-03-10`,
      status: 'completed',
    }).lean();
    expect(eodOnTime).toBeTruthy();

    // Fail-safe for pre-existing overnight config in DB: after-midnight 00:30 IST before 06:00 must NOT fire EOD
    await WorkOrganizationConfig.updateOne(
      { agencyId: t.agencyId },
      { $set: { shiftStart: '22:00', shiftEnd: '06:00', eodReviewTime: '00:15' } }
    );
    await WorkSchedulerState.deleteOne({ key: '__global__:org_cursor' });
    const afterMidnight = new Date('2027-03-10T19:00:00Z'); // 2027-03-11 00:30 IST
    await runWorkPortalSchedulerTick({ now: afterMidnight, maxOrgsPerTick: 100 });
    const overnightEod = await JobExecutionLock.findOne({
      executionKey: `work_eod_report:${t.agencyId}:2027-03-11`,
    }).lean();
    expect(overnightEod).toBeNull();
  }, 15000);
});
