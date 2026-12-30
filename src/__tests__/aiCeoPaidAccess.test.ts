import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import {MongoMemoryServer} from 'mongodb-memory-server';
import {beforeAll,afterAll,describe,it,expect,vi} from 'vitest';
vi.setConfig({testTimeout:60000,hookTimeout:120000});
import {randomUUID} from 'node:crypto';
import {Agency} from '../models/Agency.js';
import {User} from '../models/User.js';
import {Organization} from '../models/Organization.js';
import {AiCeoEmployeeProfile,AiCeoDailyStandup} from '../models/AiCeo.js';
import {SystemSettings} from '../models/SystemSettings.js';
import aiCeoRoutes from '../routes/aiCeo.routes.js';
import agencyRoutes from '../routes/agency.routes.js';
import packageRoutes from '../routes/workezzyPackages.routes.js';
import {requireAuth} from '../middleware/auth.js';
import {generateToken} from '../utils/jwt.js';
import {quoteAiChiefsPurchase,fulfillAiChiefsPurchase,revokeAiChiefsPurchaseAfterRefund} from '../services/aiChiefsBilling.js';
import {financialTransaction} from '../services/financialTransaction.js';
import {AiCeoService} from '../services/aiCeoService.js';
import type {IPayment} from '../models/Payment.js';

const app=express().use(express.json())
  .use('/api/agency',agencyRoutes).use('/api/ai-ceo',aiCeoRoutes).use('/api/packages',packageRoutes);
app.get('/api/requirements/probe',requireAuth,(_req,res)=>res.json({success:true}));
app.post('/api/payments/create-order',requireAuth,(_req,res)=>res.json({success:true}));
let mongo:MongoMemoryServer;
let agency:any, otherAgency:any, owner:any, employee:any, sibling:any, manager:any, child:any, outsider:any;
let employeeProfile:any, siblingProfile:any, managerProfile:any, childProfile:any, outsiderProfile:any;
function auth(u:any){return 'Bearer '+generateToken({userId:String(u._id),role:u.role,email:u.email,agencyId:u.agencyId?String(u.agencyId):undefined,tokenVersion:u.tokenVersion??0});}
async function makeAgency(name:string){
 return Agency.create({name,officialEmail:name+'@example.test',phone:'0000000000',city:'Test',verificationStatus:'verified'});
}
async function makeUser(a:any,name:string,role='recruiter'){
 return User.create({agencyId:a._id,email:name+'@example.test',fullName:name,role,status:'active',isVerified:true});
}
async function makeProfile(a:any,u:any,managerId?:string){
 return AiCeoService.upsertEmployee(String(a._id),{email:u.email,fullName:u.fullName,department:'operations',roleTitle:'Worker',
 monthlySalaryRupees:45000,dailyTargetCount:2,managerId});
}
beforeAll(async()=>{
 process.env.JWT_SECRET=randomUUID()+randomUUID();
 mongo=await MongoMemoryServer.create();await mongoose.connect(mongo.getUri());
 await SystemSettings.create({workezzy3:{aiCeoEnabled:true}});
 agency=await makeAgency('legacy');otherAgency=await makeAgency('other');
 owner=await makeUser(agency,'owner','agency_admin');employee=await makeUser(agency,'employee');sibling=await makeUser(agency,'sibling');
 manager=await makeUser(agency,'manager');child=await makeUser(agency,'child');outsider=await makeUser(otherAgency,'outsider','agency_admin');
 await Organization.create({agencyId:agency._id,owner:owner._id,plan:'business',seats:20,paidSeats:19,expiresAt:new Date(Date.now()+86400000),
 members:[{userId:employee._id,role:'recruiter',active:true},{userId:sibling._id,role:'recruiter',active:true},{userId:manager._id,role:'manager',active:true},{userId:child._id,role:'recruiter',active:true}]});
 await Organization.create({agencyId:otherAgency._id,owner:outsider._id});
 employeeProfile=await makeProfile(agency,employee); siblingProfile=await makeProfile(agency,sibling);managerProfile=await makeProfile(agency,manager);
 childProfile=await makeProfile(agency,child,String(managerProfile._id));outsiderProfile=await makeProfile(otherAgency,outsider);
});
afterAll(async()=>{await mongoose.disconnect();await mongo?.stop();});
describe('CEO tenant, role and independent paid access',()=>{
 it('denies colleague and cross-tenant growth reads, returns only caller profile and no company payroll',async()=>{
   const own=await request(app).get('/api/ai-ceo/my-growth').set('Authorization',auth(employee)).expect(200);
   expect(own.body.employee.email).toBe(employee.email);
   expect(own.body.employeesList).toHaveLength(1);
   await request(app).get('/api/ai-ceo/my-growth?employeeId='+siblingProfile._id).set('Authorization',auth(employee)).expect(403);
   await request(app).get('/api/ai-ceo/my-growth?employeeId='+outsiderProfile._id).set('Authorization',auth(employee)).expect(403);
   const dashboard=await request(app).get('/api/ai-ceo/dashboard').set('Authorization',auth(employee)).expect(200);
   expect(dashboard.body.employees.map((e:any)=>e._id)).toEqual([String(employeeProfile._id)]);
   expect(dashboard.body.employees[0].monthlySalaryRupees).toBeUndefined();
   expect(dashboard.body.companyPulse.totalMonthlyPayrollRupees).toBeNull();
   expect(dashboard.body.goalPlan).toBeNull();
   await request(app).post('/api/ai-ceo/employees').set('Authorization',auth(employee)).send({email:'bad@example.test'}).expect(403);
   await request(app).put('/api/ai-ceo/employees/'+siblingProfile._id+'/performance').set('Authorization',auth(employee)).send({monthlySalaryRupees:0}).expect(403);
   await request(app).put('/api/ai-ceo/employees/'+employeeProfile._id+'/performance').set('Authorization',auth(owner)).send({agencyId:otherAgency._id}).expect(400);
   await request(app).put('/api/ai-ceo/employees/'+outsiderProfile._id+'/performance').set('Authorization',auth(owner)).send({positionsClosedCount:1}).expect(404);
   expect((await AiCeoEmployeeProfile.findById(siblingProfile._id))?.monthlySalaryRupees).toBe(45000);
 });
 it('binds employee reports to self and restricts managers to their actual subordinate graph',async()=>{
   await request(app).post('/api/ai-ceo/standups').set('Authorization',auth(employee)).send({employeeId:siblingProfile._id,completedSummary:'Forged',achievedCount:1}).expect(403);
   const r=await request(app).post('/api/ai-ceo/standups').set('Authorization',auth(employee)).send({employeeId:employeeProfile._id,completedSummary:'Private note',achievedCount:1,visibleToSuperior:false}).expect(201);
   await request(app).post('/api/ai-ceo/standups/'+r.body.standup._id+'/reply').set('Authorization',auth(sibling)).send({employeeReply:'Forged'}).expect(403);
   await request(app).post('/api/ai-ceo/standups/'+r.body.standup._id+'/reply').set('Authorization',auth(owner)).send({employeeReply:'Private override'}).expect(403);
   const adminDash=await request(app).get('/api/ai-ceo/dashboard').set('Authorization',auth(owner)).expect(200);
   expect(adminDash.body.standups.some((x:any)=>x._id===r.body.standup._id)).toBe(false);
   expect(JSON.stringify(adminDash.body)).not.toContain('Private note');
   const managerDash=await request(app).get('/api/ai-ceo/dashboard').set('Authorization',auth(manager)).expect(200);
   expect(new Set(managerDash.body.employees.map((e:any)=>e._id))).toEqual(new Set([String(managerProfile._id),String(childProfile._id)]));
   await request(app).post('/api/ai-ceo/assignments').set('Authorization',auth(manager)).send({assigneeEmployeeId:siblingProfile._id,assignmentTitle:'Wrong team'}).expect(403);
   await request(app).post('/api/ai-ceo/assignments').set('Authorization',auth(manager)).send({assigneeEmployeeId:childProfile._id,assignmentTitle:'Own team'}).expect(201);
 });
 it('creates independent account without HireSmart credits/access and gates CEO until a captured order',async()=>{
   const r=await request(app).post('/api/agency/register-ai-chiefs').send({name:'Paid business',officialEmail:'paid@example.test',
     phone:'0000000000',city:'Test',adminFullName:'Paid Owner',password:'SafeSynthetic123!',policyAccepted:true}).expect(201);
   const aid=String(r.body.user.agencyId),token='Bearer '+r.body.token;
   expect(r.body.user.productAccountType).toBe('ai_chiefs_only');
   expect((await Agency.findById(aid))?.walletBalanceRupees).toBe(0);
   const org=await Organization.findOne({agencyId:aid});
   expect(org?.paidSeats).toBe(0);
   await request(app).get('/api/requirements/probe').set('Authorization',token).expect(403);
   await request(app).post('/api/payments/create-order').set('Authorization',token).send({itemType:'wallet_topup'}).expect(403);
   await request(app).post('/api/payments/create-order').set('Authorization',token).send({itemType:'ai_chiefs_subscription'}).expect(200);
   await request(app).post('/api/payments/create-order').set('Authorization',token).send({itemType:'workezzy_bundle'}).expect(200);
   await request(app).post('/api/payments/create-order').set('Authorization',token).send({itemType:'seat_membership'}).expect(403);
   const unpaidProducts=await request(app).get('/api/packages/my-products').set('Authorization',token).expect(200);
   expect(unpaidProducts.body.activeProducts).toEqual([]);
   await request(app).get('/api/ai-ceo/dashboard').set('Authorization',token).expect(402);
   await request(app).post('/api/ai-ceo/employees').set('Authorization',token).send({email:'one@example.test'}).expect(402);
   const quote=await quoteAiChiefsPurchase(aid,'ai-ceo','monthly');
   expect(quote).toMatchObject({amountRupees:4999,months:1,maxEmployees:50});
   const order={agencyId:aid,itemType:'ai_chiefs_subscription',itemId:'ai-ceo',status:'paid',paymentMethod:'razorpay',currency:'INR',
      orderId:'ceo_order_test_1',paymentId:'ceo_pay_test_1',amountRupees:quote.amountRupees,gstAmountRupees:0,totalAmountRupees:quote.amountRupees,
      metadata:{sku:quote.sku,period:quote.period,months:quote.months,maxEmployees:quote.maxEmployees}} as unknown as IPayment;
   await expect(financialTransaction(()=>fulfillAiChiefsPurchase({...order,status:'authorized'} as IPayment))).rejects.toThrow();
   const term1=await financialTransaction(()=>fulfillAiChiefsPurchase(order));
   expect(term1.expiresAt).toBeInstanceOf(Date);
   await request(app).get('/api/ai-ceo/dashboard').set('Authorization',token).expect(200);
   const paidProducts=await request(app).get('/api/packages/my-products').set('Authorization',token).expect(200);
   expect(paidProducts.body.activeProducts.map((p:any)=>p.productCode)).toEqual(['ai-ceo']);
   await request(app).get('/api/requirements/probe').set('Authorization',token).expect(403);
   const renewal={...order,orderId:'ceo_order_test_2',paymentId:'ceo_pay_test_2'} as IPayment;
   const term2=await financialTransaction(()=>fulfillAiChiefsPurchase(renewal));
   expect(term2.expiresAt!.getTime()).toBeGreaterThan(term1.expiresAt!.getTime());
   expect(await financialTransaction(()=>fulfillAiChiefsPurchase(renewal))).toMatchObject({alreadyFulfilled:true});
   const refund={...renewal,status:'refunded',refundedAmountRupees:quote.amountRupees} as IPayment;
   expect(await financialTransaction(()=>revokeAiChiefsPurchaseAfterRefund(refund))).toMatchObject({revoked:true,remainingExpiresAt:term1.expiresAt});
   await Agency.updateOne({_id:aid},{$set:{'aiCeoRental.expiresAt':new Date(Date.now()-1000)}});
   await request(app).get('/api/ai-ceo/dashboard').set('Authorization',token).expect(402);
   await request(app).post('/api/ai-ceo/employees').set('Authorization',token).send({email:'one@example.test'}).expect(402);
 });
});
