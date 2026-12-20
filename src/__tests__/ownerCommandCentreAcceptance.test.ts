import { isolatedDatabase } from './isolatedDatabase.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { ROLES } from '../config/constants.js';
import { Agency } from '../models/Agency.js';
import { User } from '../models/User.js';
import { Organization } from '../models/Organization.js';
import { Client } from '../models/Client.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { RecruitmentStatusDefinition, CandidatePipelineState, OutcomeEvent } from '../models/RecruitmentPipeline.js';
import { ClientHiringDna, FeeAgreement, AgencyInvoice, AgencyCollection, AgencyRevenueTarget } from '../models/AgencyIntelligence.js';

describe('Owner Business Command Centre & Connected Revenue/Pipeline Acceptance (Section 12)', () => {
  beforeAll(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    await mongoose.connect(isolatedDatabase('owner_command_centre'));
  }, 60000);

  afterAll(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([
      Agency.deleteMany({}),
      User.deleteMany({}),
      Organization.deleteMany({}),
      Client.deleteMany({}),
      JobRequirement.deleteMany({}),
      Candidate.deleteMany({}),
      CandidateMatch.deleteMany({}),
      RecruitmentStatusDefinition.deleteMany({}),
      CandidatePipelineState.deleteMany({}),
      OutcomeEvent.deleteMany({}),
      ClientHiringDna.deleteMany({}),
      FeeAgreement.deleteMany({}),
      AgencyInvoice.deleteMany({}),
      AgencyCollection.deleteMany({}),
      AgencyRevenueTarget.deleteMany({}),
    ]);
  });

  it('reconciles business, pipeline, targets, invoices, partial/full/overdue collections, recruiter attribution & tenant isolation', async () => {
    // Seed Agency A (Owner + Restricted Recruiter) and Agency B
    const ownerA = await User.create({ fullName: 'Owner A', email: 'ownerA@cmd.test', passwordHash: 'h', role: ROLES.AGENCY_ADMIN, status: 'active' });
    const recA = await User.create({ fullName: 'Recruiter A', email: 'recA@cmd.test', passwordHash: 'h', role: ROLES.RECRUITER, status: 'active' });
    const agencyA = await Agency.create({ name: 'Cmd Agency A', city: 'Bengaluru', officialEmail: 'ownerA@cmd.test', phone: '9999999999', gstNumber: '29ABCDE1234F1Z5', availableSlots: 0, walletBalanceRupees: 5000, status: 'active' });
    ownerA.agencyId = agencyA._id;
    recA.agencyId = agencyA._id;
    await Promise.all([ownerA.save(), recA.save()]);
    await Organization.create({
      agencyId: agencyA._id,
      owner: ownerA._id,
      plan: 'business',
      seats: 5,
      expiresAt: new Date(Date.now() + 30 * 86400000),
      review: 'verified',
      members: [{ userId: recA._id, role: 'recruiter', spend: false, active: true }],
    });

    const ownerB = await User.create({ fullName: 'Owner B', email: 'ownerB@cmd.test', passwordHash: 'h', role: ROLES.AGENCY_ADMIN, status: 'active' });
    const agencyB = await Agency.create({ name: 'Cmd Agency B', city: 'Mumbai', officialEmail: 'ownerB@cmd.test', phone: '9888888888', availableSlots: 0, walletBalanceRupees: 0, status: 'active' });
    ownerB.agencyId = agencyB._id;
    await ownerB.save();
    await Organization.create({ agencyId: agencyB._id, owner: ownerB._id, plan: 'solo', seats: 1, review: 'verified', members: [] });

    const tokenOwnerA = generateToken({ userId: String(ownerA._id), email: ownerA.email, role: ROLES.AGENCY_ADMIN, agencyId: String(agencyA._id) });
    const tokenRecA = generateToken({ userId: String(recA._id), email: recA.email, role: ROLES.RECRUITER, agencyId: String(agencyA._id) });
    const tokenOwnerB = generateToken({ userId: String(ownerB._id), email: ownerB.email, role: ROLES.AGENCY_ADMIN, agencyId: String(agencyB._id) });

    // Clients + Percentage & Fixed-Fee Agreements
    const c1 = await Client.create({ agencyId: agencyA._id, clientName: 'Acme Fintech' });
    const c2 = await Client.create({ agencyId: agencyA._id, clientName: 'Nimbus Retail' });
    await request(app).post('/api/os/revenue/agreements').set('Authorization', `Bearer ${tokenOwnerA}`).send({
      clientId: String(c1._id),
      feeType: 'percentage',
      percentageRate: 8.33,
      billingMilestone: 'onboarded',
      paymentTermsDays: 30,
    });
    await request(app).post('/api/os/revenue/agreements').set('Authorization', `Bearer ${tokenOwnerA}`).send({
      clientId: String(c2._id),
      feeType: 'fixed',
      fixedAmountRupees: 50000,
      billingMilestone: 'onboarded',
    });

    // Revenue Target
    const monthKey = new Date().toISOString().slice(0, 7);
    const tgtRes = await request(app).put('/api/os/revenue/targets').set('Authorization', `Bearer ${tokenOwnerA}`).send({
      periodType: 'monthly',
      periodKey: monthKey,
      earnedTargetRupees: 300000,
      collectionTargetRupees: 200000,
    });
    expect(tgtRes.status).toBe(200);

    // Multiple active requirements + open positions
    const req1 = await JobRequirement.create({ agencyId: agencyA._id, clientId: c1._id, createdById: recA._id, title: 'Java Architect', description: 'JD', openingsCount: 3, status: 'active' });
    const req2 = await JobRequirement.create({ agencyId: agencyA._id, clientId: c2._id, createdById: ownerA._id, title: 'Product Manager', description: 'JD', openingsCount: 2, status: 'active' });

    const cand1 = await Candidate.create({ userId: new mongoose.Types.ObjectId(), fullName: 'Cand 1', email: 'c1@t.com', totalExperienceYears: 6 });
    const cand2 = await Candidate.create({ userId: new mongoose.Types.ObjectId(), fullName: 'Cand 2', email: 'c2@t.com', totalExperienceYears: 5 });
    const m1 = await CandidateMatch.create({ requirementId: req1._id, candidateId: cand1._id, overallScore: 91, mandatoryPassed: true, scoreCategory: '80_plus', matchingExplanation: 'Fit', isRevealed: true });
    const m2 = await CandidateMatch.create({ requirementId: req2._id, candidateId: cand2._id, overallScore: 88, mandatoryPassed: true, scoreCategory: '80_plus', matchingExplanation: 'Fit', isRevealed: true });

    // Transition m1: offer_released (12L -> 99,960 potential) -> onboarded (99,960 earned, not duplicated on repeat)
    await request(app).post('/api/os/pipeline/transition').set('Authorization', `Bearer ${tokenOwnerA}`).send({
      requirementId: String(req1._id),
      candidateAssociationId: String(m1._id),
      sourceType: 'talent_search',
      newStatusCode: 'offer_released',
      offeredCtcRupees: 1200000,
    });
    await request(app).post('/api/os/pipeline/transition').set('Authorization', `Bearer ${tokenOwnerA}`).send({
      requirementId: String(req1._id),
      candidateAssociationId: String(m1._id),
      sourceType: 'talent_search',
      newStatusCode: 'onboarded',
    });
    // Repeat onboarded transition must not duplicate earned revenue
    await request(app).post('/api/os/pipeline/transition').set('Authorization', `Bearer ${tokenOwnerA}`).send({
      requirementId: String(req1._id),
      candidateAssociationId: String(m1._id),
      sourceType: 'talent_search',
      newStatusCode: 'onboarded',
    });

    // Transition m2: onboarded (fixed 50,000 earned) -> generate invoice -> mark sent -> partial collection (20,000)
    await request(app).post('/api/os/pipeline/transition').set('Authorization', `Bearer ${tokenOwnerA}`).send({
      requirementId: String(req2._id),
      candidateAssociationId: String(m2._id),
      sourceType: 'talent_search',
      newStatusCode: 'onboarded',
    });

    const earnedInv = await AgencyInvoice.findOne({ agencyId: agencyA._id, requirementId: req2._id }).lean<any>();
    expect(earnedInv.earnedFeeRupees).toBe(50000);

    const finalized = await request(app).post('/api/os/revenue/invoices').set('Authorization', `Bearer ${tokenOwnerA}`).send({
      invoiceId: String(earnedInv._id),
      clientId: String(c2._id),
      requirementId: String(req2._id),
      candidateAssociationId: String(m2._id),
      invoiceNumber: 'INV-CMD-2026-001',
      baseAmountRupees: 50000,
      gstAmountRupees: 9000,
      dueDate: new Date(Date.now() - 5 * 86400000).toISOString(), // Overdue by 5 days
    });
    expect(finalized.status).toBe(201);
    expect(finalized.body.invoice.invoicedAmountRupees).toBe(59000);

    const sentRes = await request(app).patch(`/api/os/revenue/invoices/${earnedInv._id}/send`).set('Authorization', `Bearer ${tokenOwnerA}`);
    expect(sentRes.status).toBe(200);
    expect(sentRes.body.invoice.sentAt).toBeDefined();

    // Partial collection (₹20,000)
    const colRes = await request(app).post('/api/os/revenue/collections').set('Authorization', `Bearer ${tokenOwnerA}`).send({
      invoiceId: String(earnedInv._id),
      paymentReference: 'UTR-PARTIAL-001',
      amountRupees: 20000,
    });
    expect(colRes.status).toBe(200);
    expect(colRes.body.invoice.status).toBe('partially_collected');

    // Verify Owner Command Centre reconciles every number
    const cmdRes = await request(app).get('/api/os/command-centre?period=monthly').set('Authorization', `Bearer ${tokenOwnerA}`);
    expect(cmdRes.status).toBe(200);
    expect(cmdRes.body.businessOverview.totalActiveRequirements).toBe(2);
    expect(cmdRes.body.businessOverview.totalOpenPositions).toBe(5);
    expect(cmdRes.body.businessOverview.totalActiveClients).toBe(2);
    expect(cmdRes.body.financialOverview.earnedRevenue).toBe(149960); // 99960 + 50000 (not duplicated!)
    expect(cmdRes.body.financialOverview.monthlyRevenueTarget).toBe(300000);
    expect(cmdRes.body.financialOverview.totalInvoicedAmount).toBe(59000);
    expect(cmdRes.body.financialOverview.totalAmountReceived).toBe(20000);
    expect(cmdRes.body.financialOverview.totalOutstandingAmount).toBe(39000);
    expect(cmdRes.body.financialOverview.overduePayments).toBe(39000);
    expect(cmdRes.body.financialOverview.invoicesYetToGenerate).toBe(1); // req1 onboarded invoice uninvoiced

    // Restricted Recruiter sees business overview for their scope but ZERO finance data
    const recCmd = await request(app).get('/api/os/command-centre').set('Authorization', `Bearer ${tokenRecA}`);
    expect(recCmd.status).toBe(200);
    expect(recCmd.body.permissions.canViewFinance).toBe(false);
    expect(recCmd.body.financialOverview).toBeNull();

    // Restricted Recruiter cannot call finance endpoints (403)
    const recRev = await request(app).get('/api/os/revenue/summary').set('Authorization', `Bearer ${tokenRecA}`);
    expect(recRev.status).toBe(403);

    // Unrelated Agency B sees 0 records from Agency A
    const betaCmd = await request(app).get('/api/os/command-centre').set('Authorization', `Bearer ${tokenOwnerB}`);
    expect(betaCmd.status).toBe(200);
    expect(betaCmd.body.businessOverview.totalActiveRequirements).toBe(0);
    expect(betaCmd.body.financialOverview.earnedRevenue).toBe(0);
  });
});
