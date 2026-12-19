import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import app from '../index.js';
import { ROLES } from '../config/constants.js';
import { User } from '../models/User.js';
import { Agency } from '../models/Agency.js';
import { Organization } from '../models/Organization.js';
import { Client } from '../models/Client.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { AvailabilityConfirmation } from '../models/CandidatePassport.js';
import { FeeAgreement, AgencyInvoice } from '../models/AgencyIntelligence.js';
import { CandidatePipelineState } from '../models/RecruitmentPipeline.js';
import { ensureGlobalDefaultStatuses as seedStatuses } from '../services/recruitmentPipelineService.js';

async function main() {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = replSet.getUri('workezzy_connected_acceptance');
  process.env.MONGODB_URI = uri;
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  await mongoose.connect(uri);
  await seedStatuses();

  const hash = (pw: string) => bcrypt.hash(pw, 6);

  // 1. Super Admin
  await User.create({
    fullName: 'Super Admin',
    email: 'superadmin@workezzy.test',
    passwordHash: await hash('AdminPass123!'),
    role: ROLES.SUPER_ADMIN,
    status: 'active',
    isVerified: true,
  });

  // 2. Agency A (Business 5-seat plan)
  const ownerA = await User.create({
    fullName: 'Alpha Owner',
    email: 'ownerA@alpha.test',
    passwordHash: await hash('OwnerPass123!'),
    role: ROLES.AGENCY_ADMIN,
    status: 'active',
    isVerified: true,
  });
  const recruiterA = await User.create({
    fullName: 'Alpha Recruiter',
    email: 'recruiterA@alpha.test',
    passwordHash: await hash('RecruitPass123!'),
    role: ROLES.RECRUITER,
    status: 'active',
    isVerified: true,
  });
  const agencyA = await Agency.create({
    name: 'Alpha Recruiters',
    city: 'Bengaluru',
    officialEmail: 'ownerA@alpha.test',
    phone: '9876543210',
    availableSlots: 0,
    walletBalanceRupees: 2499,
    status: 'active',
  });
  ownerA.agencyId = agencyA._id;
  recruiterA.agencyId = agencyA._id;
  await Promise.all([ownerA.save(), recruiterA.save()]);

  await Organization.create({
    agencyId: agencyA._id,
    owner: ownerA._id,
    plan: 'business',
    seats: 5,
    expiresAt: new Date(Date.now() + 30 * 86400000),
    review: 'verified',
    members: [{ userId: recruiterA._id, role: 'recruiter', spend: false, active: true }],
  });

  // 3. Agency B (Unrelated second tenant)
  const ownerB = await User.create({
    fullName: 'Beta Owner',
    email: 'ownerB@beta.test',
    passwordHash: await hash('BetaPass123!'),
    role: ROLES.AGENCY_ADMIN,
    status: 'active',
    isVerified: true,
  });
  const agencyB = await Agency.create({
    name: 'Beta Recruiters',
    city: 'Mumbai',
    officialEmail: 'ownerB@beta.test',
    phone: '9123456780',
    availableSlots: 0,
    walletBalanceRupees: 0,
    status: 'active',
  });
  ownerB.agencyId = agencyB._id;
  await ownerB.save();
  await Organization.create({
    agencyId: agencyB._id,
    owner: ownerB._id,
    plan: 'solo',
    seats: 1,
    review: 'verified',
    members: [],
  });

  // 4. Candidate with Skill Passport, Intent & Pending Confirmation
  const candUser = await User.create({
    fullName: 'Aarav Candidate',
    email: 'candidate@workezzy.test',
    passwordHash: await hash('CandPass123!'),
    role: ROLES.CANDIDATE,
    status: 'active',
    isVerified: true,
  });
  const candidate = await Candidate.create({
    userId: candUser._id,
    fullName: 'Aarav Candidate',
    email: 'candidate@workezzy.test',
    phone: '9000000001',
    currentTitle: 'Senior Java Engineer',
    totalExperienceYears: 5,
    currentCity: 'Bengaluru',
    isProfileConfirmed: true,
    confirmedAt: new Date(),
  });
  await CandidateSkill.create({
    candidateId: candidate._id,
    skillName: 'Java',
    normalizedSkillName: 'java',
    category: 'current_project',
    evidenceStrength: 'strong',
    yearsExperience: 5,
    candidateConfirmed: true,
  });
  await CandidateProject.create({
    candidateId: candidate._id,
    projectName: 'Core Banking API',
    clientOrCompany: 'FinTech Corp',
    startDate: new Date('2022-01-01'),
    endDate: new Date('2025-12-01'),
    technologiesUsed: ['Java', 'Spring Boot'],
    responsibilities: ['Designed distributed microservices'],
  });
  await AvailabilityConfirmation.create({
    candidateId: candidate._id,
    status: 'pending',
    lastPromptedAt: new Date(),
    validUntil: new Date(Date.now() + 7 * 86400000),
    lastPromptMessage: 'Your profile has been shortlisted for a relevant job opportunity. Are you actively looking for a job?',
  });

  // 5. Client, Requirement, FeeAgreement & Pipeline States for Agency A
  const clientA = await Client.create({ agencyId: agencyA._id, clientName: 'Acme Corp' });
  const reqA = await JobRequirement.create({
    agencyId: agencyA._id,
    clientId: clientA._id,
    createdById: ownerA._id,
    title: 'Senior Java Engineer',
    description: 'Core Java, Spring Boot, Microservices',
    location: 'Bengaluru',
    minExperienceYears: 3,
    maxExperienceYears: 8,
    status: 'active',
  });
  await FeeAgreement.create({
    agencyId: agencyA._id,
    clientId: clientA._id,
    feeType: 'percentage',
    percentageRate: 8.33,
    billingMilestone: 'onboarded',
    isActive: true,
  });
  const m1 = await CandidateMatch.create({
    requirementId: reqA._id,
    candidateId: candidate._id,
    overallScore: 92,
    mandatoryPassed: true,
    scoreCategory: '80_plus',
    matchingExplanation: 'Strong Java microservices evidence',
    isRevealed: true,
  });
  await CandidatePipelineState.create({
    agencyId: agencyA._id,
    requirementId: reqA._id,
    clientId: clientA._id,
    candidateAssociationId: String(m1._id),
    candidateId: candidate._id,
    sourceType: 'talent_search',
    currentStatusCode: 'offer_released',
    semanticCategory: 'offered',
    assignedRecruiterId: recruiterA._id,
    offeredCtcRupees: 1200000,
    updatedBy: ownerA._id,
  });
  await AgencyInvoice.create({
    agencyId: agencyA._id,
    clientId: clientA._id,
    requirementId: reqA._id,
    candidateAssociationId: String(m1._id),
    invoiceNumber: 'AGY-ACC-001',
    offeredCtcRupees: 1200000,
    potentialFeeRupees: 99960,
    earnedFeeRupees: 0,
    invoicedAmountRupees: 0,
    collectedAmountRupees: 0,
    status: 'potential',
  });

  const port = 5055;
  app.listen(port, () => {
    console.log(`ISOLATED_ACCEPTANCE_SERVER_READY port=${port}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
