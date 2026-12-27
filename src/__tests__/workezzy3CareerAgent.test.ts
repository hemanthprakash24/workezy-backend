import {JobApplication} from '../models/JobApplication.js';
import {practise,weekly,safeLink} from '../services/careerCoach.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { SystemSettings } from '../models/SystemSettings.js';
import {
  CareerAgentActivity,
  CareerAgentApplication,
  CareerAgentProfile,
  CareerAgentReverseInvite,
} from '../models/CareerAgent.js';
import { CareerAgentService } from '../services/careerAgentService.js';

let mongoServer: MongoMemoryServer;

describe('Workezzy 3.0 Phase 4 — AI Career Agent for Candidates', () => {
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
      Candidate.deleteMany({}),
      JobRequirement.deleteMany({}),
      SystemSettings.deleteMany({}),
      CareerAgentProfile.deleteMany({}),
      CareerAgentActivity.deleteMany({}),
      CareerAgentApplication.deleteMany({}),
      CareerAgentReverseInvite.deleteMany({}),
    ]);
  });

  async function seedCandidateAndJob() {
    const userId = new mongoose.Types.ObjectId();
    const cand = await Candidate.create({
      userId,
      fullName: 'Asha Dev',
      email: `asha.${Date.now()}@example.com`,
      phone: '+919876543211',
      skills: ['TypeScript', 'Node.js'],
      totalExperienceYears: 5,
    });
    const reqDoc = await JobRequirement.create({
      agencyId: new mongoose.Types.ObjectId(),
      createdById: new mongoose.Types.ObjectId(),
      title: 'Staff Node.js Engineer',
      description: 'Staff backend engineering role requiring Node.js and Kubernetes.',
      mandatorySkills: ['Node.js', 'Kubernetes'],
      status: 'active',
    });
    await CandidateSkill.create({candidateId:cand._id,skillName:'Node.js',normalizedSkillName:'node.js',category:'current_project'});
    await JobRequirementSkill.create({requirementId:reqDoc._id,skillName:'Node.js',normalizedSkillName:'node.js',matchRule:'mandatory_current_or_previous'});
    return { userId: userId.toString(), cand, reqDoc };
  }

  it('delivers an explicitly authorized matching job once and preserves the candidate',async()=>{
    await SystemSettings.create({workezzy3:{careerAgentEnabled:true,careerAgentAutoApplyEnabled:true}});
    const {userId,cand,reqDoc}=await seedCandidateAndJob();
    const cid=String(cand._id),job=String(reqDoc._id);
    await Candidate.updateOne({_id:cid},{$set:{hasActiveJobAssist:true,jobAssistExpiresAt:new Date(Date.now()+86400000),isProfileConfirmed:true,'consent.allowInternalAutoApply':true}});
    await CandidateSkill.updateOne({candidateId:cid},{$set:{evidenceStrength:'strong',yearsExperience:5,responsibilityEvidence:['Implemented Node.js APIs.']}});
    await CareerAgentService.updateProfile(cid,userId,{targetRole:'Node.js',consents:{autoApplyEnabled:true,allowInterviewPrep:true}});
    const before=await Candidate.findById(cid).lean();
    const answer='My team needed a service. I chose Node.js because of performance and improved response times.';
    expect((await practise(cid,{requirementId:job,question:'Describe your project',answer})).score).toBe(100);
    expect(safeLink('javascript:alert(1)')).toBe('');
    const app=await CareerAgentService.queueApplication(cid,userId,job,'auto_apply');
    expect(app.mode).toBe('auto_apply');
    await expect(CareerAgentService.queueApplication(cid,userId,job,'auto_apply')).rejects.toThrow();
    expect(await JobApplication.countDocuments({candidateId:cid})).toBe(1);
    expect((await weekly(cid)).count).toBe(1);
    expect(await Candidate.findById(cid).lean()).toEqual(before);
  });

  it('enforces review_first when autoApply consent is off or revoked, and deduplicates applications', async () => {
    await SystemSettings.create({
      workezzy3: {
        careerAgentEnabled: true,
        careerAgentAutoApplyEnabled: true,
        careerAgentReverseRecruitmentEnabled: true,
      },
    });
    const { userId, cand, reqDoc } = await seedCandidateAndJob();

    // Default consent is false -> even if auto_apply requested, queues as review_first (pending_review)
    const app1 = await CareerAgentService.queueApplication(cand._id.toString(), userId, reqDoc._id.toString(), 'auto_apply');
    expect(app1.mode).toBe('review_first');
    expect(app1.status).toBe('pending_review');
    // Truthful resume summary cites only verified skill Node.js, never unverified Kubernetes
    expect(app1.tailoredSummary).toContain('Node.js');
    expect(app1.tailoredSummary).not.toContain('Kubernetes');

    // Duplicate application rejected
    await expect(
      CareerAgentService.queueApplication(cand._id.toString(), userId, reqDoc._id.toString(), 'review_first')
    ).rejects.toMatchObject({ statusCode: 409, code: 'DUPLICATE_APPLICATION' });
  });

  it('blocks reverse recruitment invites when candidate opted out or revoked consent', async () => {
    await SystemSettings.create({
      workezzy3: {
        careerAgentEnabled: true,
        careerAgentReverseRecruitmentEnabled: true,
      },
    });
    const { userId, cand } = await seedCandidateAndJob();
    const agencyId = new mongoose.Types.ObjectId().toString();

    await CareerAgentService.updateProfile(cand._id.toString(), userId, {
      consents: { reverseRecruitmentOptIn: false },
    });
    await expect(
      CareerAgentService.sendReverseInvite(cand._id.toString(), agencyId, 'Interested in your profile')
    ).rejects.toMatchObject({ statusCode: 403, code: 'REVERSE_OPT_IN_REQUIRED' });

    await CareerAgentService.updateProfile(cand._id.toString(), userId, {
      consents: { reverseRecruitmentOptIn: true },
    });
    const invite = await CareerAgentService.sendReverseInvite(cand._id.toString(), agencyId, 'Great Node.js fit');
    expect(invite.status).toBe('pending');
  });

  it('generates JD-specific interview questions and truthful skill-gap prep without altering candidate skills', async () => {
    await SystemSettings.create({ workezzy3: { careerAgentEnabled: true } });
    const { cand, reqDoc } = await seedCandidateAndJob();
    const prep = CareerAgentService.buildJdInterviewPrep(
      reqDoc.title,
      ['Node.js', 'Kubernetes'],
      cand.skills || ['TypeScript', 'Node.js']
    );
    expect(prep.interviewQuestions.length).toBeGreaterThanOrEqual(3);
    expect(prep.skillGaps).toEqual(['Kubernetes']);
    expect(prep.interviewQuestions.join(' ')).toContain('do not claim hands-on production experience');
  });
});
