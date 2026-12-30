import {describe,it,expect,beforeAll,afterAll,vi} from 'vitest';
import express from 'express';
import request from 'supertest';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import {isolatedDatabase} from './isolatedDatabase.js';
import {Agency} from '../models/Agency.js';
import {User} from '../models/User.js';
import {Organization,MembershipPeriod} from '../models/Organization.js';
import {SystemSettings} from '../models/SystemSettings.js';
import {Payment} from '../models/Payment.js';
import {EntitlementLedger} from '../models/EntitlementLedger.js';
import {JobRequirement} from '../models/JobRequirement.js';
import {JobRequirementSkill} from '../models/JobRequirementSkill.js';
import {Candidate} from '../models/Candidate.js';
import {CandidateSkill} from '../models/CandidateSkill.js';
import {CandidateMatch} from '../models/CandidateMatch.js';
import {ProfilePackage} from '../models/ProfilePackage.js';
import {ProfileReveal} from '../models/ProfileReveal.js';
import {UsageCounter} from '../services/premiumAccess.js';
import {RazorpayService} from '../services/razorpayService.js';
import {BillingService} from '../services/billingService.js';
import {UpstashRedisService} from '../services/upstashRedisService.js';
import {generateToken} from '../utils/jwt.js';
import {MATCH_RULES,SKILL_CATEGORIES,EVIDENCE_STRENGTH} from '../config/constants.js';
import payments from '../routes/payment.routes.js';
import requirements from '../routes/requirements.routes.js';
import organization from '../routes/organization.routes.js';
import growth from '../routes/growth.routes.js';

const app=express();
app.use(express.json({verify:(req,_res,buf)=>{(req as any).rawBody=Buffer.from(buf)}}));
app.use('/api/payments',payments);
app.use('/api/requirements',requirements);
app.use('/api/organization',organization);
app.use('/api/growth',growth);
app.use((err:any,_req:any,res:any,_next:any)=>res.status(err.statusCode??500).json({message:err.message}));
let agencyId:string,ownerId:string,ownerAuth:string,recruiterAuth:string,recruiterId:string,otherAuth:string;
let seq=0;
const demoCheckoutSecret='synthetic-demo-seat-signature-key-only';
const demoWebhookSecret='synthetic-demo-webhook-key-only';
const policy={policyAccepted:true,policyVersion:'v1.0-2026-12-15'};
async function newAgency(label:string){
  const email=label+'@example.invalid';
  const a=await Agency.create({name:'Synthetic '+label,officialEmail:email,city:'Test',phone:'0000000000',address:'Test'});
  const u=await User.create({agencyId:a._id,fullName:'Synthetic '+label,role:'agency_admin',email,status:'active',isVerified:true});
  await Organization.create({agencyId:a._id,owner:u._id,review:'verified'});
  return {agency:a,user:u,auth:'Bearer '+generateToken({agencyId:String(a._id),userId:String(u._id),role:u.role,email})};
}
function webhook(payload:Record<string,unknown>){
  const raw=JSON.stringify(payload);
  const sig=crypto.createHmac('sha256',demoWebhookSecret).update(raw).digest('hex');
  return request(app).post('/api/payments/webhook').set('Content-Type','application/json')
    .set('x-razorpay-signature',sig).send(raw);
}
async function seatOrder(auth=ownerAuth){
  return request(app).post('/api/payments/create-order').set('Authorization',auth)
    .send({itemType:'seat_membership',quantity:2,...policy});
}
function capture(orderId:string,paymentId:string,amount=52982){
  return webhook({event:'payment.captured',payload:{payment:{entity:{id:paymentId,order_id:orderId,status:'captured',currency:'INR',amount}}}});
}
beforeAll(async()=>{
  vi.stubEnv('NODE_ENV','test');vi.stubEnv('APP_ENV','test');vi.stubEnv('ORGANIZATION_TEAMS_ENABLED','true');
  vi.stubEnv('RAZORPAY_KEY_SECRET',demoCheckoutSecret);vi.stubEnv('RAZORPAY_KEY_ID','rzp_test_synthetic_only');
  vi.stubEnv('RAZORPAY_WEBHOOK_SECRET',demoWebhookSecret);vi.stubEnv('STRICT_WEBHOOK_CHECK','true');
  vi.spyOn(RazorpayService,'createGatewayOrder').mockImplementation(async params=>({
    id:'order_synthetic_hs_'+(++seq),amount:params.amountPaise,currency:'INR',receipt:params.receipt,status:'created',mode:'razorpay_test_mode'
  }));
  vi.spyOn(RazorpayService,'isLiveGatewayConfigured').mockReturnValue(true);
  vi.spyOn(UpstashRedisService,'get').mockResolvedValue(null);
  vi.spyOn(UpstashRedisService,'set').mockResolvedValue(true);
  vi.spyOn(UpstashRedisService,'bumpNamespaceVersion').mockResolvedValue(undefined);
  await mongoose.connect(isolatedDatabase('hiresmart_signed_acceptance'));
  await Promise.all([Agency.init(),User.init(),Organization.init(),Payment.init(),MembershipPeriod.init(),EntitlementLedger.init(),
    JobRequirement.init(),JobRequirementSkill.init(),Candidate.init(),CandidateSkill.init(),CandidateMatch.init(),ProfilePackage.init(),ProfileReveal.init(),UsageCounter.init()]);
  await SystemSettings.create({launchControls:{recruitmentPaymentsEnabled:true,pauseNewPayments:false}});
  const fixture=await newAgency('owner-a');
  agencyId=String(fixture.agency._id);ownerId=String(fixture.user._id);ownerAuth=fixture.auth;
  otherAuth=(await newAgency('owner-b')).auth;
},30000);
afterAll(async()=>{await mongoose.disconnect();vi.restoreAllMocks();vi.unstubAllEnvs()});

describe('HireSmart signed HTTP synthetic release acceptance',()=>{
  it('requires capture, rejects wrong amount or tenant, renews exactly once, reverses latest refund',async()=>{
    const order=await seatOrder().then(r=>{expect(r.status).toBe(200);return r.body.order});
    expect(order.amount).toBe(52982);
    const paymentId='pay_synthetic_hs_first';
    const signature=crypto.createHmac('sha256',demoCheckoutSecret).update(order.id+'|'+paymentId).digest('hex');
    await request(app).post('/api/payments/verify').set('Authorization',otherAuth)
      .send({orderId:order.id,paymentId,signature}).expect(403);
    await request(app).post('/api/payments/verify').set('Authorization',ownerAuth)
      .send({orderId:order.id,paymentId,signature}).expect(202);
    expect((await Organization.findOne({agencyId}))?.seats).toBe(1);
    await capture(order.id,paymentId,1).expect(400);
    await capture(order.id,paymentId).expect(200);
    expect(await Payment.findOne({orderId:order.id}).lean()).toMatchObject({status:'paid',fulfillmentStatus:'fulfilled'});
    const first=await MembershipPeriod.findOne({paymentId}).orFail();
    expect((await Organization.findOne({agencyId}))?.seats).toBe(2);
    await capture(order.id,paymentId).expect(200);
    expect(await MembershipPeriod.countDocuments({agencyId})).toBe(1);
    const renewal=await seatOrder().then(r=>{expect(r.status).toBe(200);return r.body.order});
    const renewalId='pay_synthetic_hs_renewal';
    // Simulate a process crash after a valid capture claim but before entitlement delivery.
    await Payment.updateOne({orderId:renewal.id},{$set:{status:'paid',paymentId:renewalId,paymentMethod:'razorpay',
      fulfillmentStatus:'failed',fulfillmentError:'synthetic interrupted capture',
      processedWebhookEvents:['payment.captured:'+renewal.id+':'+renewalId]}});
    await capture(renewal.id,renewalId).expect(200);
    expect(await MembershipPeriod.findOne({paymentId:renewalId}).lean()).toMatchObject({startsAt:first.expiresAt});
    const refund={event:'refund.processed',payload:{refund:{entity:{id:'rfnd_synthetic_hs_renewal',payment_id:renewalId,amount:52982,currency:'INR'}}}};
    await webhook(refund).expect(200);
    await webhook(refund).expect(200);
    expect((await Organization.findOne({agencyId}))?.expiresAt).toEqual(first.expiresAt);
    expect((await EntitlementLedger.findOne({purchaseRef:renewalId}))?.status).toBe('reversed');
    expect((await Payment.findOne({orderId:renewal.id}))?.status).toBe('refunded');
    const recruiter=await User.create({agencyId,fullName:'Synthetic Recruiter',role:'recruiter',email:'employee@example.invalid',status:'active',isVerified:true});
    recruiterId=String(recruiter._id);
    recruiterAuth='Bearer '+generateToken({agencyId,userId:recruiterId,email:recruiter.email,role:recruiter.role});
    await Organization.updateOne({agencyId},{$push:{members:{userId:recruiter._id,role:'recruiter',active:true,spend:false}}});
    await seatOrder(recruiterAuth).then(r=>expect([401,403]).toContain(r.status));
    await request(app).get('/api/payments/history').set('Authorization',recruiterAuth).expect(403);
  },30000);
  it('creates reviewed JD, redeems paid benefit, matches skills, protects PII and scopes employee access',async()=>{
    const jd=await request(app).post('/api/requirements').set('Authorization',ownerAuth).send({
      title:'Synthetic Java Engineer',description:'Build Java services; Java mandatory current project evidence.',
      isConfidential:true,isPublic:false,minExperienceYears:3,maxExperienceYears:10,location:'Bengaluru',
      skills:[{skillName:'Java',matchRule:MATCH_RULES.MANDATORY_CURRENT_PROJECT,minYearsExperience:3,weight:10}]
    }).expect(201);
    const requirementId=String(jd.body.requirement._id);
    await request(app).get('/api/requirements/'+requirementId).set('Authorization',otherAuth).expect(404);
    await request(app).get('/api/requirements/'+requirementId).set('Authorization',recruiterAuth).expect(200);
    await request(app).get('/api/requirements/'+requirementId+'/matches').set('Authorization',ownerAuth).expect(402);
    const benefit={packageType:'profile_pkg_10',requirementId,idempotencyKey:'synthetic-hs-benefit'};
    await request(app).post('/api/growth/membership/redeem-benefit').set('Authorization',otherAuth).send(benefit).then(r=>expect([402,403,404]).toContain(r.status));
    await request(app).post('/api/growth/membership/redeem-benefit').set('Authorization',recruiterAuth).send(benefit).expect(403);
    await request(app).post('/api/growth/membership/redeem-benefit').set('Authorization',ownerAuth).send(benefit).expect(200);
    await request(app).post('/api/growth/membership/redeem-benefit').set('Authorization',ownerAuth).send(benefit).expect(200);
    expect(await ProfilePackage.countDocuments({agencyId,requirementId})).toBe(1);

    const syntheticCandidate=async(label:string,visibility:'public_to_agencies'|'private',allowResumeSharing:boolean)=>{
      const c=await Candidate.create({userId:new mongoose.Types.ObjectId(),fullName:'Synthetic '+label,email:label+'@example.invalid',
        phone:'0000000000',currentTitle:'Java Engineer',totalExperienceYears:5,currentCity:'Bengaluru',isProfileConfirmed:true,
        consent:{profileVisibility:visibility,allowResumeSharing,allowInternalAutoApply:false,consentTimestamp:new Date()},
        preferences:{targetLocations:['Bengaluru'],targetJobTitles:['Java Engineer'],openToRemote:true}});
      await CandidateSkill.create({candidateId:c._id,skillName:'Java',normalizedSkillName:'java',category:SKILL_CATEGORIES.CURRENT_PROJECT,
        yearsExperience:5,evidenceStrength:EVIDENCE_STRENGTH.STRONG,responsibilityEvidence:['Implemented synthetic Java services'],candidateConfirmed:true});
      return c;
    };
    const publicCandidate=await syntheticCandidate('consenting-java','public_to_agencies',true);
    const privateCandidate=await syntheticCandidate('private-java','private',false);
    await request(app).post('/api/requirements/'+requirementId+'/match').set('Authorization',otherAuth).send({}).expect(404);
    await request(app).post('/api/requirements/'+requirementId+'/match').set('Authorization',recruiterAuth).send({}).expect(403);
    await request(app).post('/api/requirements/'+requirementId+'/match').set('Authorization',ownerAuth).send({}).expect(200);
    const row=await CandidateMatch.findOne({requirementId,candidateId:publicCandidate._id}).orFail();
    expect(row.mandatoryPassed).toBe(true);
    expect(await CandidateMatch.exists({requirementId,candidateId:privateCandidate._id})).toBeNull();
    const masked=await request(app).get('/api/requirements/'+requirementId+'/matches').set('Authorization',ownerAuth).expect(200);
    expect(masked.body.matches).toHaveLength(1);
    expect(masked.body.matches[0]).toMatchObject({isRevealed:false,candidateName:expect.stringContaining('Candidate #')});
    expect(JSON.stringify(masked.body)).not.toContain(publicCandidate.email);
    expect(JSON.stringify(masked.body)).not.toContain(String(publicCandidate._id));
    const reveal={scoreCategory:row.scoreCategory,count:1};
    await request(app).post('/api/requirements/'+requirementId+'/reveal-profiles').set('Authorization',otherAuth).send(reveal).expect(404);
    await request(app).post('/api/requirements/'+requirementId+'/reveal-profiles').set('Authorization',recruiterAuth).send(reveal).expect(403);
    await request(app).post('/api/requirements/'+requirementId+'/reveal-profiles').set('Authorization',ownerAuth).send(reveal).expect(200);
    const revealed=await request(app).get('/api/requirements/'+requirementId+'/matches').set('Authorization',ownerAuth).expect(200);
    expect(revealed.body.matches[0]).toMatchObject({isRevealed:true,email:publicCandidate.email});
    const pkg=await ProfilePackage.findOne({agencyId,requirementId}).orFail();
    expect(pkg.profilesRevealedCount).toBe(1);
    await request(app).post('/api/requirements/'+requirementId+'/reveal-profiles').set('Authorization',ownerAuth).send(reveal).expect(409);
    expect((await ProfilePackage.findById(pkg._id))?.profilesRevealedCount).toBe(1);
    await Candidate.updateOne({_id:publicCandidate._id},{$set:{'consent.allowResumeSharing':false}});
    const revoked=await request(app).get('/api/requirements/'+requirementId+'/matches').set('Authorization',ownerAuth).expect(200);
    expect(JSON.stringify(revoked.body)).not.toContain(publicCandidate.email);
    expect(revoked.body.total).toBe(0);
    await expect(BillingService.revealCandidateProfiles(agencyId,requirementId,[String(row._id)],ownerId))
      .rejects.toThrow('no longer authorized');
    expect((await ProfilePackage.findById(pkg._id))?.profilesRevealedCount).toBe(1);
  },30000);
});
