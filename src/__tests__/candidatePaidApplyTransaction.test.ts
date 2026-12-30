import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import mongoose from 'mongoose';
import express from 'express';
import request from 'supertest';
import { isolatedDatabase } from './isolatedDatabase.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { JobApplication } from '../models/JobApplication.js';
import { OptimizedResumeVersion } from '../models/OptimizedResumeVersion.js';
import { EntitlementLedger } from '../models/EntitlementLedger.js';
import { EntitlementLedgerService } from '../services/entitlementLedgerService.js';
vi.mock('../middleware/auth.js', () => ({
  requireAuth: (req: any, res: any, next: any) => {
    req.user = { userId: req.headers['x-qa-user'], role: req.headers['x-qa-role'] || 'candidate' };
    next();
  },
}));
import routes from '../routes/candidateGrowth.routes.js';
const app = express();
app.use(express.json());
app.use('/growth', routes);
app.use((err: any, req: any, res: any, next: any) => res.status(500).json({ error: err.message }));
beforeAll(async () => {
  await mongoose.connect(isolatedDatabase('candidate_apply_isolated'));
  for (const model of [Candidate, CandidateSkill, CandidateProject, JobRequirement, JobRequirementSkill, JobApplication, OptimizedResumeVersion, EntitlementLedger]) await model.init();
}, 60000);
afterAll(async () => { await mongoose.disconnect(); }, 60000);
const userId = new mongoose.Types.ObjectId();
const oid = () => new mongoose.Types.ObjectId();
describe('synthetic paid candidate application transaction', () => {
  it('rolls back incomplete credits and failed delivery, then submits exactly once with valid schema', async () => {
    const c = await Candidate.create({ userId, fullName: 'Synthetic QA Candidate', email: 'qa@example.test',
      isProfileConfirmed: true, totalExperienceYears: 2, currentCity:'Coimbatore',
      resumeIntelligence: { entries: [{employment: true, role:'Test Engineer', company:'Synthetic Labs', start:'2022', end:'2024', current:false, source:[{text:'Managed test automation'}]}] },
    });
    expect(c.consent.profileVisibility).toBe('private'); expect(c.consent.allowResumeSharing).toBe(false);
    const job = await JobRequirement.create({ agencyId:oid(), createdById:oid(), title:'Quality Engineer', description:'QA test only', status:'active', isPublic:true, openingsCount:1 });
    const apply = () => request(app).post('/growth/customize-and-apply').set('x-qa-user',String(userId)).send({requirementId:String(job._id),idempotencyKey:'arbitrary-client-key'});
    const grant = (type:string) => EntitlementLedgerService.grantEntitlement({ ownerType:'candidate', ownerId:String(c._id), candidateId:String(c._id), productCode:'resume_pro_199', category:'candidate_resume_pro', grantIdempotencyKey:'qa-'+type, entitlementType:type, quantity:1 });
    await grant('jd_resume_customization');
    expect((await apply()).status).toBe(402);
    expect((await EntitlementLedger.findOne({ownerId:c._id,entitlementType:'jd_resume_customization'}))?.remainingQuantity).toBe(1);
    expect(await JobApplication.countDocuments({candidateId:c._id})).toBe(0);
    await grant('intelligent_application');
    const failure = vi.spyOn(OptimizedResumeVersion, 'create').mockRejectedValueOnce(new Error('Synthetic delivery failure'));
    expect((await apply()).status).toBe(500);
    failure.mockRestore();
    expect((await EntitlementLedger.find({ownerId:c._id})).map(e=>e.remainingQuantity)).toEqual([1,1]);
    expect(await JobApplication.countDocuments({candidateId:c._id})).toBe(0);
    const result = await apply();
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    const application = await JobApplication.findById(result.body.application._id);
    expect(application?.source).toBe('candidate_manual'); expect(application?.status).toBe('submitted');
    expect(application?.matchExplanation).toBeTruthy(); expect(application?.screeningStatus).toBe('pending_screening');
    const version = await OptimizedResumeVersion.findById(result.body.resumeVersionId);
    expect(String(version?.associatedApplicationId)).toBe(String(application?._id));
    expect(version?.structuredContent.experience[0].title).toBe('Test Engineer');
    expect(version?.structuredContent.location).toBe('Coimbatore');
    expect(version?.structuredContent.summary).not.toContain('Quality Engineer');
    expect((await EntitlementLedger.find({ownerId:c._id})).map(e=>e.remainingQuantity)).toEqual([0,0]);
    expect((await apply()).status).toBe(409);
    expect(await JobApplication.countDocuments({candidateId:c._id})).toBe(1);
    expect(await OptimizedResumeVersion.countDocuments({candidateId:c._id})).toBe(1);
    const privateJob = await JobRequirement.create({ agencyId:oid(),createdById:oid(),title:'Private test',description:'Private',status:'active',isPublic:false,openingsCount:1 });
    expect((await request(app).post('/growth/customize-and-apply').set('x-qa-user',String(userId)).send({requirementId:String(privateJob._id)})).status).toBe(404);
    await Candidate.updateOne({_id:c._id},{$set:{isProfileConfirmed:false}});
    expect((await apply()).status).toBe(409);
  },30000);
});
