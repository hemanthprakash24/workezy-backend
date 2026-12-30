import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import {MongoMemoryReplSet} from 'mongodb-memory-server';
import {beforeAll,afterAll,describe,it,expect,vi} from 'vitest';
import {createHmac,randomUUID} from 'node:crypto';
vi.setConfig({testTimeout:60000,hookTimeout:120000});
import {Agency} from '../models/Agency.js';
import {Organization} from '../models/Organization.js';
import {Payment} from '../models/Payment.js';
import {SystemSettings} from '../models/SystemSettings.js';
import {RefundPosting} from '../services/collectionJournal.js';
import {AiCeoPaidTerm} from '../services/aiCeoBilling.js';
import {requireAuth} from '../middleware/auth.js';
import paymentRoutes from '../routes/payment.routes.js';
import agencyRoutes from '../routes/agency.routes.js';
import aiCeoRoutes from '../routes/aiCeo.routes.js';
import aiCsoRoutes from '../routes/aiChiefSales.routes.js';
import packageRoutes from '../routes/workezzyPackages.routes.js';

const app=express();
app.use(express.json({verify:(req,_res,buf)=>{(req as any).rawBody=buf;}}));
app.use('/api/agency',agencyRoutes).use('/api/payments',paymentRoutes).use('/api/ai-ceo',aiCeoRoutes).use('/api/ai-cso',aiCsoRoutes).use('/api/packages',packageRoutes);
app.get('/api/requirements/probe',requireAuth,(_req,res)=>res.json({success:true}));
app.use((err:any,_req:any,res:any,_next:any)=>res.status(err.statusCode||500).json({message:err.message}));
let mongo:MongoMemoryReplSet;
let token:string,otherToken:string,agencyId:string,otherAgencyId:string;
const gatewayOrders:any[]=[];
let mismatchNextGatewayOrder=false;
const checkoutSecret='isolated_checkout_'+randomUUID();
const webhookSecret='isolated_webhook_'+randomUUID();
const body={itemType:'ai_chiefs_subscription',sku:'ai-ceo',period:'monthly',policyAccepted:true,policyVersion:'v1.0-2026-12-15'};
async function register(name:string){
 const r=await request(app).post('/api/agency/register-ai-chiefs').send({name,officialEmail:`${name}@example.test`,phone:'0000000000',city:'Test',adminFullName:name,password:'SyntheticOnly123!',policyAccepted:true}).expect(201);
 return {token:'Bearer '+r.body.token,agencyId:String(r.body.user.agencyId)};
}
function webhook(event:string,entity:Record<string,any>,eventId=randomUUID(),signature?:string){
 const payload=event==='refund.processed'?{refund:{entity}}:{payment:{entity}};
 const raw=JSON.stringify({event,payload});
 const sig=signature??createHmac('sha256',webhookSecret).update(raw).digest('hex');
 return request(app).post('/api/payments/webhook').set('Content-Type','application/json').set('X-Razorpay-Signature',sig).set('X-Razorpay-Event-Id',eventId).send(raw);
}
function capture(orderId:string,paymentId:string,amount:number,status='captured'){return {id:paymentId,order_id:orderId,amount,status,currency:'INR'};}
function confirmation(orderId:string,paymentId:string){return {orderId,paymentId,signature:createHmac('sha256',checkoutSecret).update(orderId+'|'+paymentId).digest('hex')};}
beforeAll(async()=>{
 vi.stubEnv('APP_ENV','test');vi.stubEnv('NODE_ENV','test');vi.stubEnv('JWT_SECRET',randomUUID()+randomUUID());
 vi.stubEnv('RAZORPAY_KEY_ID','rzp_test_isolated_synthetic');vi.stubEnv('RAZORPAY_KEY_SECRET',checkoutSecret);vi.stubEnv('RAZORPAY_WEBHOOK_SECRET',webhookSecret);
 vi.stubEnv('AI_CEO_CHECKOUT_MODE','test');vi.stubEnv('AI_CHIEFS_CHECKOUT_MODE','disabled');vi.stubEnv('STRICT_WEBHOOK_CHECK','true');
 // The actual production RazorpayService executes its HTTP order adapter against a strictly intercepted synthetic endpoint.
 vi.stubGlobal('fetch',vi.fn(async(input:any,init:any)=>{
   if(String(input)!=='https://api.razorpay.com/v1/orders'||init?.method!=='POST')throw Error('Forbidden outbound request in checkout acceptance');
   const sent=JSON.parse(init.body);expect(sent.currency).toBe('INR');expect(Number.isSafeInteger(sent.amount)).toBe(true);
   const order={...sent,id:'order_synthetic_'+gatewayOrders.length,status:'created'};gatewayOrders.push(order);
   if(mismatchNextGatewayOrder){mismatchNextGatewayOrder=false;order.amount-=1;}
   return new Response(JSON.stringify(order),{status:200,headers:{'Content-Type':'application/json'}});
 }));
 mongo=await MongoMemoryReplSet.create({replSet:{count:1,storageEngine:'wiredTiger'}});await mongoose.connect(mongo.getUri());
 await Promise.all([Payment.init(),AiCeoPaidTerm.init(),RefundPosting.init()]);
 await SystemSettings.create({workezzy3:{aiCeoEnabled:true},launchControls:{pauseNewPayments:false,recruitmentPaymentsEnabled:false}});
 const a=await register('ceo-owner'),b=await register('other-owner'); token=a.token;agencyId=a.agencyId;otherToken=b.token;otherAgencyId=b.agencyId;
},120000);
afterAll(async()=>{await mongoose.disconnect();await mongo?.stop();vi.unstubAllGlobals();vi.unstubAllEnvs();});

describe('Standalone AI CEO Razorpay checkout acceptance (isolated transactional DB and adapter)',()=>{
 it('fails closed with disabled checkout, requires policy, and quotes authoritative price without HireSmart',async()=>{
   await request(app).get('/api/ai-ceo/dashboard').set('Authorization',token).expect(402);
   vi.stubEnv('AI_CEO_CHECKOUT_MODE','disabled');
   await request(app).post('/api/payments/create-order').set('Authorization',token).send(body).expect(503);
   expect(gatewayOrders).toHaveLength(0);vi.stubEnv('AI_CEO_CHECKOUT_MODE','test');
   await request(app).post('/api/payments/create-order').set('Authorization',token).send({...body,policyAccepted:false}).expect(400);
   const q=await request(app).get('/api/payments/ai-chiefs/quote?sku=ai-ceo&period=monthly').set('Authorization',token).expect(200);
   expect(q.body).toMatchObject({amountRupees:4999,maxEmployees:50,months:1,checkoutEnabled:true});
   expect((await Organization.findOne({agencyId}))?.paidSeats).toBe(0);
 });
 it('creates a server-priced Razorpay order, accepts only signed exact capture, isolates product, and refunds replay-safely',async()=>{
   const o=await request(app).post('/api/payments/create-order').set('Authorization',token).send({...body,amountRupees:1,months:99,maxEmployees:999}).expect(200);
   const orderId=o.body.order.id,amount=o.body.order.amount,paymentId='pay_synthetic_ceo';
   expect(gatewayOrders[0].amount).toBe(amount); expect(o.body.order.bill.basePriceRupees).toBe(4999);
   expect(amount).toBe(Math.round(o.body.order.bill.totalAmountRupees*100));
   const stored=await Payment.findOne({orderId});expect(stored?.metadata).toMatchObject({sku:'ai-ceo',months:1,maxEmployees:50,gatewayMode:'razorpay_test_mode'});
   expect(stored?.status).toBe('created');expect(stored?.acceptedPolicyVersion).toBe(body.policyVersion);
   await request(app).post('/api/payments/verify').set('Authorization',otherToken).send(confirmation(orderId,paymentId)).expect(403);
   await request(app).post('/api/payments/verify').set('Authorization',token).send({...confirmation(orderId,paymentId),signature:'forged'}).expect(400);
   await request(app).post('/api/payments/verify').set('Authorization',token).send(confirmation(orderId,paymentId)).expect(202);
   await webhook('payment.captured',capture(orderId,paymentId,amount),undefined,'forged').expect(400);
   await webhook('payment.authorized',capture(orderId,paymentId,amount,'authorized')).expect(200);
   expect((await Payment.findOne({orderId}))?.status).toBe('authorized');
   await request(app).get('/api/ai-ceo/dashboard').set('Authorization',token).expect(402);
   await webhook('payment.captured',capture(orderId,paymentId,amount-1)).expect(400);
   await webhook('payment.captured',{...capture(orderId,paymentId,amount),currency:'USD'}).expect(400);
   expect(await AiCeoPaidTerm.countDocuments({agencyId})).toBe(0);
   const eventId=randomUUID();await webhook('payment.captured',capture(orderId,paymentId,amount),eventId).expect(200);
   const paid=await Payment.findOne({orderId});expect(paid).toMatchObject({status:'paid',fulfillmentStatus:'fulfilled',paymentId});
   const term=await AiCeoPaidTerm.findOne({agencyId,orderId});expect(term?.maxEmployees).toBe(50);expect(term?.expiresAt.getTime()).toBeGreaterThan(Date.now());
   await webhook('payment.captured',capture(orderId,paymentId,amount),eventId).expect(200);
   await webhook('order.paid',capture(orderId,paymentId,amount)).expect(200);
   expect(await AiCeoPaidTerm.countDocuments({agencyId})).toBe(1);
   const foreignOrder=await request(app).post('/api/payments/create-order').set('Authorization',otherToken).send(body).expect(200);
   await webhook('payment.captured',capture(foreignOrder.body.order.id,paymentId,foreignOrder.body.order.amount)).expect(409);
   expect(await AiCeoPaidTerm.countDocuments({agencyId:otherAgencyId})).toBe(0);
   expect((await AiCeoPaidTerm.findOne({agencyId,orderId}))?.expiresAt).toEqual(term?.expiresAt);
   const verify=await request(app).post('/api/payments/verify').set('Authorization',token).send(confirmation(orderId,paymentId)).expect(200);expect(verify.body.alreadyFulfilled).toBe(true);
   await request(app).get('/api/ai-ceo/dashboard').set('Authorization',token).expect(200);
   await request(app).get('/api/ai-ceo/dashboard').set('Authorization',otherToken).expect(402);
   await request(app).put('/api/ai-cso/config').set('Authorization',token).send({companyName:'Not purchased'}).expect(404);
   const employee=await request(app).post('/api/ai-ceo/employees').set('Authorization',token).send({email:'staff@example.test',fullName:'Synthetic Staff',department:'operations',roleTitle:'Employee',monthlySalaryRupees:30000}).expect(201);
   expect(employee.body.employee.email).toBe('staff@example.test');
   await request(app).get('/api/requirements/probe').set('Authorization',token).expect(403);
   const prods=await request(app).get('/api/packages/my-products').set('Authorization',token).expect(200);expect(prods.body.activeProducts.map((p:any)=>p.productCode)).toEqual(['ai-ceo']);
   expect((await Agency.findById(agencyId))?.walletBalanceRupees).toBe(0);expect((await Agency.findById(otherAgencyId))?.aiCeoRental?.enabled).toBe(false);
   const refund={id:'rfnd_synthetic_partial',payment_id:paymentId,amount:100,currency:'INR'};
   await webhook('refund.processed',refund).expect(200);await request(app).get('/api/ai-ceo/dashboard').set('Authorization',token).expect(200);
   const full={...refund,id:'rfnd_synthetic_balance',amount:amount-100};
   await webhook('refund.processed',full).expect(200);await webhook('refund.processed',full).expect(200);
   expect(await RefundPosting.countDocuments({orderId})).toBe(2);expect((await Payment.findOne({orderId}))?.status).toBe('refunded');
   await webhook('payment.captured',capture(orderId,paymentId,amount)).expect(200);
   await request(app).post('/api/payments/verify').set('Authorization',token).send(confirmation(orderId,paymentId)).expect(409);
   await request(app).get('/api/ai-ceo/dashboard').set('Authorization',token).expect(402);
   const after=await request(app).get('/api/packages/my-products').set('Authorization',token).expect(200);expect(after.body.activeProducts).toEqual([]);
 });
 it('reconciles a signed capture after a process crash without duplicating the entitlement',async()=>{
   const {token:crashToken}=await register('crash-owner');
   const o=await request(app).post('/api/payments/create-order').set('Authorization',crashToken).send({...body,period:'annual'}).expect(200);
   const orderId=o.body.order.id,amount=o.body.order.amount,paymentId='pay_synthetic_retry',eventId=randomUUID();
   // Emulate the crash between persisted capture claim and financial-transaction grant.
   await Payment.updateOne({orderId},{$set:{status:'paid',paymentMethod:'razorpay',paymentId,fulfillmentStatus:'pending',processedWebhookEvents:[eventId]}});
   await request(app).get('/api/ai-ceo/dashboard').set('Authorization',crashToken).expect(402);
   await webhook('payment.captured',capture(orderId,'pay_different',amount),eventId).expect(400);
   await webhook('payment.captured',capture(orderId,paymentId,amount-1),eventId).expect(400);
   expect(await AiCeoPaidTerm.countDocuments({orderId})).toBe(0);
   await webhook('payment.captured',capture(orderId,paymentId,amount),eventId).expect(200);
   expect((await Payment.findOne({orderId}))?.fulfillmentStatus).toBe('fulfilled');
   expect(await AiCeoPaidTerm.countDocuments({orderId})).toBe(1);
   await webhook('payment.captured',capture(orderId,paymentId,amount),eventId).expect(200);
   expect(await AiCeoPaidTerm.countDocuments({orderId})).toBe(1);
   const term=await AiCeoPaidTerm.findOne({orderId});expect(term?.expiresAt.getTime()).toBeGreaterThan(Date.now()+360*86400000);
   await request(app).get('/api/ai-ceo/dashboard').set('Authorization',crashToken).expect(200);
 }); it('rejects inconsistent Razorpay order response without creating a payable local record',async()=>{
   mismatchNextGatewayOrder=true;
   const before=await Payment.countDocuments();
   const r=await request(app).post('/api/payments/create-order').set('Authorization',otherToken).send(body).expect(503);
   expect(r.body.message).toContain('amount or currency mismatch');
   expect(r.body.order_id).toBeUndefined();expect(await Payment.countDocuments()).toBe(before);
 });
});
