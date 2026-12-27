import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { SystemSettings } from '../models/SystemSettings.js';
import { AiCeoDailyTask, AiCeoGoalPlan, AiCeoOutreachDraft } from '../models/AiCeo.js';
import { AiCeoService, calculateBackwardGoalPlan } from '../services/aiCeoService.js';

let mongoServer: MongoMemoryServer;

describe('Workezzy 3.0 Phase 3 — AI CEO for Agency Owners', () => {
  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  beforeEach(async () => {
    await Promise.all([
      SystemSettings.deleteMany({}),
      AiCeoGoalPlan.deleteMany({}),
      AiCeoDailyTask.deleteMany({}),
      AiCeoOutreachDraft.deleteMany({}),
    ]);
  });

  it('computes backward goal plan accurately (Rs.1.2Cr - Rs.20L @ Rs.1L = 100 placements / 200 offers @ 50%)', () => {
    const res = calculateBackwardGoalPlan({
      annualRevenueTargetRupees: 12000000,
      achievedRevenueRupees: 2000000,
      averageFeePerPlacementRupees: 100000,
      offerToPlacementRatePercent: 50,
      interviewToOfferRatePercent: 35,
    });
    expect(res.remainingRevenueRupees).toBe(10000000);
    expect(res.requiredPlacements).toBe(100);
    expect(res.requiredOffers).toBe(200);
    expect(res.requiredInterviews).toBe(572);
    expect(res.formulaSummary).toContain('100 placements');
    expect(res.formulaSummary).toContain('200 offers');
  });

  it('blocks AI CEO endpoints when aiCeoEnabled is false', async () => {
    await SystemSettings.create({});
    const agencyId = new mongoose.Types.ObjectId().toString();
    await expect(AiCeoService.getDashboard(agencyId)).rejects.toMatchObject({
      statusCode: 503,
      code: 'AI_CEO_DISABLED',
    });
  });

  it('creates idempotent daily check-in tasks and requires owner approval for outreach drafts', async () => {
    await SystemSettings.create({ workezzy3: { aiCeoEnabled: true } });
    const agencyId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();

    const d1 = await AiCeoService.getDashboard(agencyId);
    const d2 = await AiCeoService.getDashboard(agencyId);
    expect(d1.dailyTasks.length).toBeGreaterThanOrEqual(1);
    expect(d2.dailyTasks.length).toBe(d1.dailyTasks.length);

    const draft = await AiCeoOutreachDraft.create({
      agencyId: new mongoose.Types.ObjectId(agencyId),
      prospectCompany: 'OptIn Co',
      recipientEmail: 'hiring@optin.example.com',
      permissionBasis: 'opt_in_lead',
      subject: 'Hiring partnership',
      body: 'Hello',
      status: 'draft',
    });
    const approved = await AiCeoService.approveOutreachDraft(agencyId, draft._id.toString(), userId);
    expect(approved.status).toBe('approved');
  });

  it('tracks employees across departments, payroll, manager assignments, and AI CEO praise vs accountability questions', async () => {
    await SystemSettings.create({ workezzy3: { aiCeoEnabled: true } });
    const agencyId = new mongoose.Types.ObjectId().toString();

    const bdEmp = await AiCeoService.upsertEmployee(agencyId, {
      fullName: 'Riya BD',
      email: 'riya.bd@example.com',
      department: 'bd_sales',
      roleTitle: 'BD Manager',
      reportingManagerName: 'VP Sales',
      monthlySalaryRupees: 60000,
      dailyTargetMetric: 'Qualified Leads',
      dailyTargetCount: 5,
    });
    const recEmp = await AiCeoService.upsertEmployee(agencyId, {
      fullName: 'Karan Recruiter',
      email: 'karan.rec@example.com',
      department: 'recruitment',
      roleTitle: 'Senior Recruiter',
      reportingManagerName: 'Delivery Lead',
      monthlySalaryRupees: 45000,
      dailyTargetMetric: 'CVs Submitted',
      dailyTargetCount: 4,
    });

    await AiCeoService.createManagerAssignment(agencyId, {
      managerName: 'Delivery Lead',
      assigneeEmployeeId: recEmp._id.toString(),
      assignmentTitle: 'Submit 4 Node.js CVs',
      targetCount: 4,
    });

    const bdStandup = await AiCeoService.submitEmployeeStandup(agencyId, {
      employeeId: bdEmp._id.toString(),
      completedSummary: 'Brought 7 enterprise leads via LinkedIn',
      achievedCount: 7,
      leadsBroughtCount: 7,
    });
    expect(bdStandup.ceoEvaluation).toBe('exceeded');
    expect(bdStandup.ceoFeedbackType).toBe('appreciation');
    expect(bdStandup.ceoMessage).toContain('Excellent work');

    const recStandup = await AiCeoService.submitEmployeeStandup(agencyId, {
      employeeId: recEmp._id.toString(),
      completedSummary: 'Screened 2 profiles',
      achievedCount: 2,
      submissionsCount: 2,
    });
    expect(recStandup.ceoEvaluation).toBe('missed');
    expect(recStandup.ceoFeedbackType).toBe('question');
    expect(recStandup.ceoMessage).toContain('What blocked the remaining 2');

    const dash = await AiCeoService.getDashboard(agencyId);
    expect(dash.companyPulse.headcount).toBe(2);
    expect(dash.companyPulse.totalMonthlyPayrollRupees).toBe(105000);
    expect(dash.companyPulse.totalLeadsBroughtToday).toBe(7);
    expect(dash.companyPulse.totalSubmissionsToday).toBe(2);
    expect(dash.assignments).toHaveLength(1);
  });
});
