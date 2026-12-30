import { describe, it, expect, beforeAll,afterAll,vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { isolatedDatabase } from './isolatedDatabase.js';
import { Organization,Invitation,MembershipPeriod } from '../models/Organization.js';
import { Agency } from '../models/Agency.js';
import { User } from '../models/User.js';
import { AuditLog } from '../models/AuditLog.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { activateMembership,createWithinCapacity } from '../services/organizationService.js';
import { NotificationDeliveryService } from '../services/notificationDeliveryService.js';
import { UpstashRedisService } from '../services/upstashRedisService.js';
import organization from '../routes/organization.routes.js';
import {generateToken} from '../utils/jwt.js';
import {inventoryOrganization} from '../scripts/organizationDryRun.js';

const app=express();
app.use(express.json(),organization);
let ownerToken:string, agencyId:string, ownerId:string;
const agencyData={name:'Synthetic Team',officialEmail:'owner@example.test',city:'Test',phone:'0000000000',address:'Test'};
beforeAll(async()=>{
  vi.stubEnv('ORGANIZATION_TEAMS_ENABLED','true');
  vi.stubEnv('ACTIVE_REQUIREMENT_LIMIT_STARTER','1');
  vi.spyOn(UpstashRedisService,'get').mockResolvedValue(null);
  vi.spyOn(UpstashRedisService,'set').mockResolvedValue(true);
  await mongoose.connect(isolatedDatabase('workezzy_rehearsal_org'));
  await Promise.all([Agency.init(),User.init(),Organization.init(),MembershipPeriod.init(),Invitation.init(),AuditLog.init(),JobRequirement.init()]);
  const agency=await Agency.create(agencyData);
  agencyId=String(agency._id);
  const owner=await User.create({agencyId,fullName:'Owner',role:'agency_admin',email:agencyData.officialEmail,status:'active',isVerified:true});
  ownerId=String(owner._id);
  ownerToken=generateToken({agencyId,userId:ownerId,email:owner.email,role:owner.role});
  await Organization.create({agencyId,owner:ownerId,review:'verified'});
  await mongoose.connection.transaction(session=>activateMembership(agencyId,'starter','synthetic-payment',session));
},30000);
afterAll(async()=>{await mongoose.disconnect();vi.unstubAllEnvs();vi.restoreAllMocks()});

describe('isolated organization replica',()=>{
  it('rehearses inventory without changing ownership or balances',async()=>{
    const report=await inventoryOrganization();
    expect(report).toMatchObject({existing:1,orphanedUsers:0,balanceConflicts:0,ownershipConflicts:0,replicaPresent:true});
    expect(await Organization.countDocuments()).toBe(1);
    expect((await Agency.findById(agencyId))?.walletBalanceRupees).toBe(0);
  },25000);
  it('quotes current configured price for the owner and observes payment pause',async()=>{
    await SystemSettings.create({});
    const review=()=>request(app).get('/membership/quote?seats=2').set('Authorization','Bearer '+ownerToken);
    const quote=await review().expect(200);
    expect(quote.body).toMatchObject({checkoutEnabled:true,quote:{totalSeats:2,paidSeats:1,basePriceRupees:449,totalPayableRupees:529.82}});
    const mismatch=await request(app).get('/membership/quote?seats=3').set('Authorization','Bearer '+ownerToken).expect(200);
    expect(mismatch.body).toMatchObject({checkoutEnabled:false,blockedReason:expect.stringContaining('current paid period')});
    await SystemSettings.updateOne({},{$set:{'launchControls.pauseNewPayments':true}});
    expect((await review().expect(200)).body).toMatchObject({checkoutEnabled:false,blockedReason:expect.stringContaining('paused')});
    await SystemSettings.updateOne({},{$set:{'launchControls.pauseNewPayments':false}});
    await request(app).get('/membership/quote?seats=2.5').set('Authorization','Bearer '+ownerToken).expect(400);
  });
  it('does not extend seats twice on payment replay',async()=>{
    const replay=await mongoose.connection.transaction(session=>activateMembership(agencyId,'starter','synthetic-payment',session));
    expect(replay).toBe(false);
    expect(await MembershipPeriod.countDocuments()).toBe(1);
  });
  it('limits concurrent job admissions and releases capacity after closure',async()=>{
    const create=()=>createWithinCapacity(agencyId,'requirement',{agencyId,createdById:ownerId,title:'Test',description:'Test',status:'active'});
    const outcomes=await Promise.allSettled([create(),create()]);
    expect(outcomes.filter(o=>o.status==='fulfilled')).toHaveLength(1);
    expect(await JobRequirement.countDocuments({agencyId})).toBe(1);
    await JobRequirement.updateOne({agencyId},{$set:{status:'closed'}});
    await expect(create()).resolves.toBeDefined();
  });
  it('reserves only one remaining seat, accepts once, rejects stale suspended token',async()=>{
    let token='';
    vi.spyOn(NotificationDeliveryService,'sendEmail').mockImplementation(async({text})=>{
      token=text.match(/[0-9a-f]{64}/)![0];
      return {delivered:true,provider:'staging_sandbox'};
    });
    const responses=await Promise.all([1,2].map(i=>request(app).post('/invitations')
      .set('Authorization','Bearer '+ownerToken).send({role:'recruiter',email:'person'+i+'@example.test'})));
    expect(responses.map(r=>r.status).sort()).toEqual([200,409]);
    expect(await Invitation.countDocuments({used:false})).toBe(1);
    const accept=()=>request(app).post('/accept').send({token,password:'test-credential-123!',fullName:'Team user'});
    await accept().expect(201);
    await accept().expect(409);
    const user=await User.findOne({role:'recruiter'}).orFail();
    const memberToken=generateToken({userId:String(user._id),role:user.role,email:user.email,agencyId});
    await request(app).get('/').set('Authorization','Bearer '+memberToken).expect(200);
    await request(app).patch('/members/'+user._id).set('Authorization','Bearer '+ownerToken).send({active:false}).expect(200);
    await request(app).get('/').set('Authorization','Bearer '+memberToken).expect(401);
  },20000);
});
