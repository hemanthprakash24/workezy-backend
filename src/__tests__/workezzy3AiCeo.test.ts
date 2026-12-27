import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { SystemSettings } from '../models/SystemSettings.js';
import { AiCeoDailyTask, AiCeoGoalPlan, AiCeoOutreachDraft } from '../models/AiCeo.js';
import { AiCeoService, calculateBackwardGoalPlan } from '../services/aiCeoService.js';

import {User} from '../models/User.js';
import {OutcomeEvent} from '../models/RecruitmentPipeline.js';
import {ensureDays,history,track,WorkDay} from '../services/companyDay.js';
import {todayIST} from '../services/teamGoals.js';
let mongoServer: MongoMemoryServer;

describe('Workezzy 3.0 Phase 3 — AI CEO for Agency Owners', () => {
  it('asks about discrepancies and counts repeated submissions once',async()=>{
    await SystemSettings.create({workezzy3:{aiCeoEnabled:true}});
    const agencyId=new mongoose.Types.ObjectId(),changedBy=new mongoose.Types.ObjectId();
    const email='member@example.com';
    await User.collection.insertOne({_id:changedBy,agencyId,email,status:'active',isVerified:true} as any);
    const employee=await AiCeoService.upsertEmployee(String(agencyId),{email,fullName:'Team member',department:'recruitment',roleTitle:'Consultant',dailyTargetMetric:'CVs submitted',dailyTargetCount:1});
    const event={agencyId,changedBy,semanticCategory:'submitted',candidateAssociationId:'one',requirementId:new mongoose.Types.ObjectId(),occurredAt:new Date()};
    await OutcomeEvent.collection.insertMany([{...event,eventKey:'evt-1'},{...event,eventKey:'evt-2'}] as any);
    const submit=(achievedCount:number)=>AiCeoService.submitEmployeeStandup(String(agencyId),{employeeId:String(employee._id),completedSummary:'Submitted',achievedCount});
    const check=await submit(2);
    expect(check.ceoFeedbackType).toBe('question');
    expect(check.closedAt).toBeFalsy();
    const verified=await submit(1);
    expect(verified.evidence).toContain('Counts agree');
    expect(verified.ceoFeedbackType).toBe('appreciation');
  });

  it('tracks switches and keeps the prior review separate across midnight',async()=>{
    await SystemSettings.create({workezzy3:{aiCeoEnabled:true}});
    const agency=String(new mongoose.Types.ObjectId());
    const member=(name:string,managerId?:string)=>AiCeoService.upsertEmployee(agency,{fullName:name,email:name+'@example.com',roleTitle:'Consultant',department:'recruitment',managerId,dailyTargetCount:5});
    const head=await member('head');
    const senior=await member('senior',String(head._id));
    const junior=await member('junior',String(senior._id));
    const employeeId=String(junior._id);
    await expect(member('head',employeeId)).rejects.toThrow();
    const tasks=await Promise.all(['A','B','C','D'].map(assignmentTitle=>AiCeoService.createManagerAssignment(agency,{managerName:'senior',assigneeEmployeeId:employeeId,assignmentTitle})));
    await ensureDays(agency);
    for(const task of tasks)await track(junior,{taskId:task._id,kind:'start'});
    const day=new Date(Date.now()+19800000-86400000).toISOString().slice(0,10);
    await WorkDay.create({agencyId:agency,employeeId,day,target:5,reviewAt:new Date()});
    const late=await AiCeoService.submitEmployeeStandup(agency,{employeeId,day,completedSummary:'Yesterday',achievedCount:2});
    const current=await AiCeoService.submitEmployeeStandup(agency,{employeeId,completedSummary:'Today',achievedCount:1});
    await AiCeoService.replyToCeoStandup(agency,String(late._id),'Client delayed feedback');
    const rows=await history(agency,[employeeId]);
    expect(rows[0].day).toBe(todayIST());
    expect(rows[0].events.map(e=>e.title)).toEqual(['A','B','C','D']);
    expect(rows[0].work.filter(w=>w.status==='in_progress')).toHaveLength(1);
    expect(rows[0].state).toBe('reply due');
    expect(rows[1].state).toBe('closed');
    await AiCeoService.replyToCeoStandup(agency,String(current._id),'Waiting for interviews');
    expect((await history(agency,[employeeId]))[0].state).toBe('closed');
  });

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
    await SystemSettings.create({ workezzy3: { aiCeoEnabled: false } });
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

  it('auto-notifies complete team under a tagged Team Lead and hides payroll from non-admin recruiters', async () => {
    await SystemSettings.create({ workezzy3: { aiCeoEnabled: true } });
    const agencyId = new mongoose.Types.ObjectId().toString();

    const lead = await AiCeoService.upsertEmployee(agencyId, {
      fullName: 'Meera Lead',
      email: 'meera.lead@example.com',
      department: 'recruitment',
      roleTitle: 'Recruitment Lead',
      contributorType: 'team_lead',
      isTeamHandling: true,
      monthlySalaryRupees: 90000,
    });
    const member = await AiCeoService.upsertEmployee(agencyId, {
      fullName: 'Arjun Recruiter',
      email: 'arjun.rec@example.com',
      department: 'recruitment',
      roleTitle: 'Recruiter',
      managerId: lead._id.toString(),
      reportingManagerName: 'Meera Lead',
      monthlySalaryRupees: 35000,
    });

    const assignment = await AiCeoService.createManagerAssignment(agencyId, {
      managerName: 'Director',
      taggedTeamLeadIds: [lead._id.toString()],
      assignmentTitle: 'Deliver Java Backend Mandate',
      targetCount: 3,
      teamTargetCount: 10,
    });
    expect(assignment.taggedEmployeeNames).toContain('Meera Lead');
    expect(assignment.taggedEmployeeNames).toContain('Arjun Recruiter');
    expect(assignment.taggedEmployeeIds.map(String)).toContain(member._id.toString());

    const recruiterDash = await AiCeoService.getDashboard(agencyId, 'recruiter');
    expect(recruiterDash.companyPulse.totalMonthlyPayrollRupees).toBeNull();
    expect(recruiterDash.employees.every((e: any) => e.monthlySalaryRupees === undefined)).toBe(true);
  });
});
