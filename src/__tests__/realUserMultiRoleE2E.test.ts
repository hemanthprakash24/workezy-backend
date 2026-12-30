import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import express from 'express';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Agency } from '../models/Agency.js';
import { Organization } from '../models/Organization.js';
import { User } from '../models/User.js';
import { Candidate } from '../models/Candidate.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { SystemSettings } from '../models/SystemSettings.js';
import aiCeoRoutes from '../routes/aiCeo.routes.js';
import careerAgentRoutes from '../routes/careerAgent.routes.js';
import { getJwtSecret } from '../config/secrets.js';
import { SKILL_CATEGORIES } from '../config/constants.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';

let mongoServer: MongoMemoryServer;
let server: http.Server;
let baseUrl: string;

function signToken(user: { _id: any; email: string; role: string; agencyId?: any }) {
  return jwt.sign(
    {
      userId: user._id.toString(),
      email: user.email,
      role: user.role,
      ...(user.agencyId ? { agencyId: user.agencyId.toString() } : {}),
      tokenVersion: 0,
    },
    getJwtSecret(),
    { expiresIn: '1h' }
  );
}

async function apiFetch(path: string, token: string, method = 'GET', body?: any) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

describe('Real-User Multi-Role E2E (1 Agency Admin + 2 Company Users + 1 Candidate)', () => {
  beforeAll(async () => {
    const uri = process.env.MONGODB_URI || (mongoServer = await MongoMemoryServer.create()).getUri();
    await mongoose.connect(uri);

    const app = express();
    app.use(express.json());
    app.use('/api/ai-ceo', aiCeoRoutes);
    app.use('/api/career-agent', careerAgentRoutes);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as any;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await mongoose.disconnect();
    if (mongoServer) await mongoServer.stop();
  });

  it('executes full Agency (1 Admin + 2 Users) and Candidate workflows over real HTTP + JWT', async () => {
    await SystemSettings.create({
      workezzy3: {
        aiCeoEnabled: true,
        careerAgentEnabled: true,
        careerAgentAutoApplyEnabled: false,
        careerAgentReverseRecruitmentEnabled: true,
      },
    });

    // 1. Create Agency + 1 Admin + 2 Company Users (Team Lead + IC)
    const agency = await Agency.create({
      name: 'Apex Talent Partners',
      officialEmail: 'admin@apextalent.example.com',
      phone: '+919800001111',
      city: 'Bengaluru',
      verificationStatus: 'verified',
    });

    const adminUser = await User.create({
      fullName: 'Apex Admin',
      email: 'admin@apextalent.example.com',
      role: 'agency_admin',
      agencyId: agency._id,
      status: 'active',
      isVerified: true,
    });
    const leadUser = await User.create({
      fullName: 'Meera Lead',
      email: 'lead@apextalent.example.com',
      role: 'recruiter',
      agencyId: agency._id,
      status: 'active',
      isVerified: true,
    });
    const icUser = await User.create({
      fullName: 'Arjun IC',
      email: 'ic@apextalent.example.com',
      role: 'recruiter',
      agencyId: agency._id,
      status: 'active',
      isVerified: true,
    });

    await Organization.create({
      agencyId: agency._id,
      owner: adminUser._id,
      plan: 'starter',
      seats: 3,
      paidSeats: 2,
      expiresAt: new Date(Date.now() + 30 * 86400000),
      members: [
        { userId: leadUser._id, role: 'manager', active: true, spend: false },
        { userId: icUser._id, role: 'recruiter', active: true, spend: false },
      ],
    });

    const adminToken = signToken(adminUser);
    const leadToken = signToken(leadUser);
    const icToken = signToken(icUser);

    // 2. Admin configures Left-Panel visibility, Promotion Rule, Employees & AI CEO Goal Plan
    const permRes = await apiFetch('/api/ai-ceo/sidebar-permissions', adminToken, 'PUT', {
      recruiterFeatures: ['dashboard', 'my_growth', 'requirements', 'pipeline'],
      teamLeadFeatures: ['dashboard', 'my_growth', 'team_ops', 'requirements', 'pipeline'],
    });
    expect(permRes.status).toBe(200);

    const ruleRes = await apiFetch('/api/ai-ceo/promotion-rules', adminToken, 'POST', {
      fromRole: 'Recruiter',
      nextLevelTitle: 'Senior Recruiter',
      minPositionsClosed: 6,
      minBillingRupees: 600000,
      criteriaSummary: 'Close 6 positions and ₹6,00,000 billing.',
    });
    expect(ruleRes.status).toBe(201);

    const leadProfileRes = await apiFetch('/api/ai-ceo/employees', adminToken, 'POST', {
      fullName: 'Meera Lead',
      email: leadUser.email,
      department: 'recruitment',
      roleTitle: 'Recruitment Lead',
      contributorType: 'team_lead',
      isTeamHandling: true,
      clientsHandled: ['FinCorp'],
      monthlySalaryRupees: 85000,
    });
    expect(leadProfileRes.status).toBe(201);

    const icProfileRes = await apiFetch('/api/ai-ceo/employees', adminToken, 'POST', {
      fullName: 'Arjun IC',
      email: icUser.email,
      department: 'recruitment',
      roleTitle: 'Recruiter',
      managerId: leadProfileRes.data.employee._id,
      reportingManagerName: 'Meera Lead',
      contributorType: 'ic',
      clientsHandled: ['FinCorp'],
      monthlySalaryRupees: 40000,
    });
    expect(icProfileRes.status).toBe(201);

    // 3. Create active Job Requirement & have Team Lead allot it (tagging Team Lead -> auto-notifies IC)
    const jobReq = await JobRequirement.create({
      agencyId: agency._id,
      createdById: adminUser._id,
      title: 'Senior Node.js Engineer',
      description: 'Build scalable Node.js and TypeScript microservices.',
      mandatorySkills: ['Node.js', 'TypeScript'],
      status: 'active',
    });
    await JobRequirementSkill.create([
      { requirementId: jobReq._id, skillName: 'Node.js', normalizedSkillName: 'node.js', priority: 'mandatory', isMandatory: true },
      { requirementId: jobReq._id, skillName: 'TypeScript', normalizedSkillName: 'typescript', priority: 'mandatory', isMandatory: true },
    ]);

    const deniedAssignment = await apiFetch('/api/ai-ceo/assignments', icToken, 'POST', {
      taggedTeamLeadIds: [leadProfileRes.data.employee._id],
      requirementId: jobReq._id.toString(),
      assignmentTitle: 'Unauthorized peer assignment',
      targetCount: 1,
    });
    expect(deniedAssignment.status).toBe(403);

    const assignRes = await apiFetch('/api/ai-ceo/assignments', leadToken, 'POST', {
      managerName: 'Meera Lead',
      taggedTeamLeadIds: [leadProfileRes.data.employee._id],
      requirementId: jobReq._id.toString(),
      assignmentTitle: 'Deliver 3 Node.js profiles',
      targetCount: 3,
      teamTargetCount: 8,
    });
    expect(assignRes.status).toBe(201);
    expect(assignRes.data.assignment.taggedEmployeeNames).toContain('Arjun IC');
    expect(assignRes.data.assignment.requirementTitle).toBe('Senior Node.js Engineer');

    // 4. IC checks Sidebar Permissions (no billing/AI CEO), Payroll Hidden, My Growth Hub & submits EOD
    const icPerms = await apiFetch('/api/ai-ceo/sidebar-permissions', icToken);
    expect(icPerms.status).toBe(200);
    expect(icPerms.data.effectiveFeatures).toEqual(['dashboard', 'my_growth', 'requirements', 'pipeline']);

    const icDash = await apiFetch('/api/ai-ceo/dashboard', icToken);
    expect(icDash.data.companyPulse.totalMonthlyPayrollRupees).toBeNull();

    const icGrowth = await apiFetch('/api/ai-ceo/my-growth', icToken);
    expect(icGrowth.status).toBe(200);
    expect(icGrowth.data.allottedRequirements.length).toBe(1);
    expect(icGrowth.data.nextLevelProgress.nextLevelTitle).toBe('Senior Recruiter');

    const eodRes = await apiFetch('/api/ai-ceo/standups', icToken, 'POST', {
      employeeId: icProfileRes.data.employee._id,
      completedSummary: 'Screened 4 candidates and shared 1 directly',
      achievedCount: 3,
      submissionsCount: 3,
      atsDiscrepancyReason: '1 CV emailed directly to client',
      visibleToSuperior: true,
    });
    expect(eodRes.status).toBe(201);

    // 4B. Run AI CEO Daily Pulse -> asks missing EOD check-in question for Meera Lead (who hasn't submitted EOD yet)
    const pulseRes = await apiFetch('/api/ai-ceo/pulse/run', adminToken, 'POST');
    expect(pulseRes.status).toBe(200);
    expect(pulseRes.data.missingStandupsCount).toBe(1);
    expect(pulseRes.data.generatedQuestions[0].employeeName).toBe('Meera Lead');

    // 4C. Super Admin grants & pauses Standalone AI CEO Rental for this company
    const superAdminUser = await User.create({
      fullName: 'Super Admin',
      email: 'super@workezzy.example.com',
      role: 'super_admin',
      status: 'active',
      isVerified: true,
    });
    const superToken = signToken(superAdminUser);
    const rentalOn = await apiFetch(`/api/ai-ceo/admin/rentals/${agency._id}`, superToken, 'PUT', {
      enabled: true,
      standaloneOnly: true,
      monthlyPriceRupees: 2999,
      maxEmployees: 25,
      durationDays: 30,
    });
    expect(rentalOn.status).toBe(200);
    expect(rentalOn.data.agency.aiCeoRental.standaloneOnly).toBe(true);

    const rentalOff = await apiFetch(`/api/ai-ceo/admin/rentals/${agency._id}`, superToken, 'PUT', {
      enabled: false,
      standaloneOnly: true,
    });
    expect(rentalOff.status).toBe(200);
    const blockedDash = await apiFetch('/api/ai-ceo/dashboard', adminToken);
    expect(blockedDash.status).toBe(402);
    expect(blockedDash.data.code).toBe('AI_CEO_RENTAL_REQUIRED');

    // 5. Candidate workflow over real HTTP + JWT
    const candUser = await User.create({
      fullName: 'Asha Candidate',
      email: 'candidate@example.com',
      role: 'candidate',
      status: 'active',
      isVerified: true,
    });
    const candDoc = await Candidate.create({
      userId: candUser._id,
      fullName: 'Asha Candidate',
      email: candUser.email,
      phone: '+919876543219',
      skills: ['Node.js'],
      totalExperienceYears: 5,
      isProfileConfirmed: true,
    });
    await CandidateSkill.create({ candidateId: candDoc._id, skillName: 'Node.js', normalizedSkillName: 'node.js', category: Object.values(SKILL_CATEGORIES)[0], verified: true });

    const candToken = signToken(candUser);
    const profRes = await apiFetch('/api/career-agent/profile', candToken, 'PUT', {
      targetRole: 'Node.js',
      consents: { autoApplyEnabled: false, reverseRecruitmentOptIn: true },
    });
    expect(profRes.status).toBe(200);

    const prepRes = await apiFetch(`/api/career-agent/interview-prep/${jobReq._id}`, candToken);
    expect(prepRes.status).toBe(200);
    expect(prepRes.data.skillGaps).toContain('TypeScript');
    expect(prepRes.data.interviewQuestions.length).toBeGreaterThanOrEqual(3);

    const queueRes = await apiFetch('/api/career-agent/applications', candToken, 'POST', {
      requirementId: jobReq._id.toString(),
      mode: 'review_first',
    });
    expect(queueRes.status).toBe(201);
    expect(queueRes.data.application.status).toBe('pending_review');
  });
});
