import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { beforeAll,afterAll,describe,it,expect,vi } from 'vitest';
import { createHmac,randomUUID } from 'node:crypto';
import { Agency } from '../models/Agency.js';
import { Payment } from '../models/Payment.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { AiCsoWorkspace } from '../services/aiChiefSales.js';
import { AiCeoPaidTerm } from '../services/aiCeoBilling.js';
import { RefundPosting } from '../services/collectionJournal.js';
import { quoteAiChiefsPurchase } from '../services/aiChiefsBilling.js';
import { WorkezzyPackage,WorkezzyPackageSubscription,type IPackageItem } from '../services/workezzyPackages.js';
import paymentRoutes from '../routes/payment.routes.js';
import agencyRoutes from '../routes/agency.routes.js';
import packageRoutes from '../routes/workezzyPackages.routes.js';

const app=express().use(express.json({verify:(req,_res,buf)=>{(req as any).rawBody=buf;}}))
 .use('/api/agency',agencyRoutes).use('/api/payments',paymentRoutes).use('/api/packages',packageRoutes);
app.use((err:any,_req:any,res:any,_next:any)=>res.status(err.statusCode||500).json({message:err.message}));
let repl:MongoMemoryReplSet;
let owner:{token:string;agencyId:string},other:{token:string;agencyId:string};
const checkoutSecret='isolated_bundle_checkout_'+randomUUID(),webhookSecret='isolated_bundle_webhook_'+randomUUID();
const gatewayOrders:any[]=[];
let mismatchNext=false;
async function register(name:string){
 const unique=name+'-'+randomUUID().slice(0,8);
 const r=await request(app).post('/api/agency/register-ai-chiefs').send({name:unique,officialEmail:unique+'@example.test',phone:'0000000000',city:'Test',adminFullName:unique,password:'SyntheticOnly123!',policyAccepted:true}).expect(201);
 return {token:'Bearer '+r.body.token,agencyId:String(r.body.user.agencyId)};
}
async function packageFor(agencyId:string,mixed=false){
 const ceo=await quoteAiChiefsPurchase(agencyId,'ai-ceo','annual'),cso=await quoteAiChiefsPurchase(agencyId,'ai-cso','annual');
 const items:IPackageItem[]=[
 {division:'ai_chiefs',serviceCode:'ac-ceo',label:'AI CEO',quantity:1,regularPricePaise:Math.round(ceo.amountRupees*100)},
 {division:'ai_chiefs',serviceCode:'ac-cso',label:'AI CSO',quantity:1,regularPricePaise:Math.round(cso.amountRupees*100)}];
 if(mixed)items.push({division:'cybershield',serviceCode:'cs-personal',label:'Cyber THaD',quantity:1,regularPricePaise:99900});
 const regular=items.reduce((n,x)=>n+x.regularPricePaise,0), sale=Math.round(regular*0.8);
 const p=await WorkezzyPackage.create({packageName:'Synthetic bundle',status:'published',commercialApproved:true,items,billingPeriod:'annual',totalRegularPricePaise:regular,discountedSellingPricePaise:sale,discountAmountPaise:regular-sale,discountPct:20,gstPct:18,renewalPricePaise:sale});
 return String(p._id);
}
async function quote(token:string,id:string){const r=await request(app).get('/api/payments/bundle/quote').query({packageId:id}).set('Authorization',token).expect(200);return r.body;}
const orderBody=(id:string,q:any)=>({itemType:'workezzy_bundle',bundleId:id,bundleVersion:q.packageVersion,quotedTotalPaise:q.totalPaise,bundleReviewToken:q.reviewToken,policyAccepted:true,policyVersion:'v1.0-2026-12-15'});
function webhook(event:string,entity:any,eventId=randomUUID(),signature?:string){
 const raw=JSON.stringify({event,payload:event==='refund.processed'?{refund:{entity}}:{payment:{entity}}});
 const sig=signature??createHmac('sha256',webhookSecret).update(raw).digest('hex');
 return request(app).post('/api/payments/webhook').set('Content-Type','application/json').set('X-Razorpay-Signature',sig).set('X-Razorpay-Event-Id',eventId).send(raw);
}
const entity=(orderId:string,paymentId:string,amount:number,status='captured')=>({id:paymentId,order_id:orderId,amount,status,currency:'INR'});
const verify=(orderId:string,paymentId:string)=>({orderId,paymentId,signature:createHmac('sha256',checkoutSecret).update(orderId+'|'+paymentId).digest('hex'),itemType:'workezzy_bundle'});
beforeAll(async()=>{
 vi.stubEnv('APP_ENV','test');vi.stubEnv('NODE_ENV','test');vi.stubEnv('JWT_SECRET',randomUUID()+randomUUID());
 vi.stubEnv('RAZORPAY_KEY_ID','rzp_test_isolated_bundle');vi.stubEnv('RAZORPAY_KEY_SECRET',checkoutSecret);vi.stubEnv('RAZORPAY_WEBHOOK_SECRET',webhookSecret);
 vi.stubEnv('AI_CEO_CHECKOUT_MODE','test');vi.stubEnv('AI_CHIEFS_CHECKOUT_MODE','test');vi.stubEnv('WORKEZZY_BUNDLE_CHECKOUT_MODE','test');vi.stubEnv('STRICT_WEBHOOK_CHECK','true');
 vi.stubGlobal('fetch',vi.fn(async(input:any,init:any)=>{
   if(String(input)!=='https://api.razorpay.com/v1/orders'||init?.method!=='POST')throw Error('Forbidden outbound request in bundle acceptance');
   const body=JSON.parse(init.body);const mismatch=mismatchNext;mismatchNext=false;
   const result={id:'order_bundle_'+randomUUID(),amount:mismatch?body.amount+1:body.amount,currency:'INR',receipt:body.receipt,status:'created'};
   gatewayOrders.push({body,result});return new Response(JSON.stringify(result),{status:200,headers:{'Content-Type':'application/json'}});
 }));
 repl=await MongoMemoryReplSet.create({replSet:{count:1}});await mongoose.connect(repl.getUri());
 await SystemSettings.create({gstRatePercent:18,workezzy3:{aiCeoEnabled:true},launchControls:{recruitmentPaymentsEnabled:false,pauseNewPayments:false}});
 owner=await register('bundle-owner');other=await register('bundle-other');
},60000);
afterAll(async()=>{await mongoose.disconnect();if(repl)await repl.stop();vi.unstubAllGlobals();vi.unstubAllEnvs();},60000);

describe('AI Chiefs bundle HTTP checkout against synthetic signed Razorpay only',()=>{
 it('fails closed for disabled modes, unverified mixed products, stale quote or unaccepted policies without creating a gateway order',async()=>{
   const id=await packageFor(owner.agencyId),mixed=await packageFor(owner.agencyId,true);
   vi.stubEnv('WORKEZZY_BUNDLE_CHECKOUT_MODE','disabled');
   const disabled=await quote(owner.token,id);expect(disabled.checkoutAvailable).toBe(false);
   await request(app).post('/api/payments/create-order').set('Authorization',owner.token).send(orderBody(id,disabled.quote)).expect(503);
   vi.stubEnv('WORKEZZY_BUNDLE_CHECKOUT_MODE','test');
   const mixedPublic=await request(app).get('/api/packages/public/'+mixed+'/quote').expect(200);
   expect(mixedPublic.body.quote.checkoutAvailable).toBe(false);
   await request(app).get('/api/payments/bundle/quote').query({packageId:mixed}).set('Authorization',owner.token).expect(503);
   const q=(await quote(owner.token,id)).quote;
   await request(app).post('/api/payments/create-order').set('Authorization',owner.token).send({...orderBody(id,q),bundleVersion:q.packageVersion+1}).expect(409);
   await request(app).post('/api/payments/create-order').set('Authorization',owner.token).send({...orderBody(id,q),quotedTotalPaise:1}).expect(409);
   await request(app).post('/api/payments/create-order').set('Authorization',owner.token).send({...orderBody(id,q),bundleReviewToken:'stale'}).expect(409);
   await request(app).post('/api/payments/create-order').set('Authorization',owner.token).send({...orderBody(id,q),policyAccepted:false}).expect(400);
   await request(app).post('/api/payments/create-order').set('Authorization',owner.token).send({...orderBody(id,q),amountRupees:1}).expect(400);
   expect(gatewayOrders).toHaveLength(0);
 },60000);
 it('creates one exact reusable gateway order, requires signed capture, activates only native selected products, protects receipts and refunds full terms',async()=>{
   const id=await packageFor(owner.agencyId);
   const result=await quote(owner.token,id);expect(result.checkoutAvailable).toBe(true);const q=result.quote;
   mismatchNext=true;
   await request(app).post('/api/payments/create-order').set('Authorization',owner.token).send(orderBody(id,q)).expect(503);
   expect(await Payment.countDocuments({itemType:'workezzy_bundle'})).toBe(0);
   const first=await request(app).post('/api/payments/create-order').set('Authorization',owner.token).send(orderBody(id,q)).expect(200);
   const second=await request(app).post('/api/payments/create-order').set('Authorization',owner.token).send(orderBody(id,q)).expect(200);
   expect(second.body.reused).toBe(true);expect(second.body.order_id).toBe(first.body.order_id);
   expect(gatewayOrders).toHaveLength(2);
   const orderId=first.body.order_id, pay='pay_bundle_'+randomUUID(), amount=q.totalPaise;
   expect(first.body.amount).toBe(amount);
   const row=await Payment.findOne({orderId}).lean();expect(row?.metadata?.chiefBundleQuote.totalPaise).toBe(amount);
   await request(app).post('/api/payments/verify').set('Authorization',other.token).send(verify(orderId,pay)).expect(403);
   await request(app).post('/api/payments/verify').set('Authorization',owner.token).send(verify(orderId,pay)).expect(202);
   expect(await WorkezzyPackageSubscription.countDocuments({paymentOrderId:orderId})).toBe(0);
   await webhook('payment.authorized',entity(orderId,pay,amount,'authorized')).expect(200);
   expect(await WorkezzyPackageSubscription.countDocuments({paymentOrderId:orderId})).toBe(0);
   await webhook('payment.captured',entity(orderId,pay,amount),randomUUID(),'bad').expect(400);
   await webhook('payment.captured',entity(orderId,pay,amount+1)).expect(400);
   const eventId=randomUUID();await webhook('payment.captured',entity(orderId,pay,amount),eventId).expect(200);
   await webhook('payment.captured',entity(orderId,pay,amount),eventId).expect(200);
   await webhook('payment.captured',entity(orderId,pay,amount+1),eventId).expect(400);
   expect(await WorkezzyPackageSubscription.countDocuments({paymentOrderId:orderId})).toBe(1);
   expect(await AiCeoPaidTerm.countDocuments({agencyId:owner.agencyId})).toBe(1);
   expect((await Agency.findById(owner.agencyId).lean())?.aiCeoRental?.enabled).toBe(true);
   expect((await AiCsoWorkspace.findOne({agencyId:owner.agencyId}).lean())?.subscriptionStatus).toBe('active');
   const products=await request(app).get('/api/packages/my-products').set('Authorization',owner.token).expect(200);
   expect(products.body.activeProducts.map((p:any)=>p.productCode).sort()).toEqual(['ai-ceo','ai-cso']);
   await request(app).get('/api/payments/'+orderId+'/receipt').set('Authorization',other.token).expect(403);
   const receipt=await request(app).get('/api/payments/'+orderId+'/receipt').set('Authorization',owner.token).expect(200);
   expect(receipt.body.receipt.productName).toContain('AI Boardroom Bundle');
   await request(app).post('/api/payments/refund-requests').set('Authorization',owner.token).send({orderId,requestedAmountRupees:1,reason:'Synthetic partial refund'}).expect(400);
   const refundId='rfnd_bundle_'+randomUUID();
   await webhook('refund.processed',{id:refundId,payment_id:pay,amount,currency:'INR',status:'processed'}).expect(200);
   await webhook('refund.processed',{id:refundId,payment_id:pay,amount,currency:'INR',status:'processed'}).expect(200);
   expect(await RefundPosting.countDocuments({refundId})).toBe(1);
   expect((await WorkezzyPackageSubscription.findOne({paymentOrderId:orderId}).lean())?.parentStatus).toBe('refunded');
   expect((await Agency.findById(owner.agencyId).lean())?.aiCeoRental?.enabled).toBe(false);
   expect((await AiCsoWorkspace.findOne({agencyId:owner.agencyId}).lean())?.subscriptionStatus).toBe('inactive');
 },60000);
 it('recovers a durable paid claim despite its already-seen event and rejects cross-order replay',async()=>{
   const id=await packageFor(other.agencyId),q=(await quote(other.token,id)).quote;
   const create=await request(app).post('/api/payments/create-order').set('Authorization',other.token).send(orderBody(id,q)).expect(200);
   const orderId=create.body.order_id,pay='pay_claim_'+randomUUID(),eventId=randomUUID();
   await Payment.updateOne({orderId},{$set:{status:'paid',paymentMethod:'razorpay',paymentId:pay,fulfillmentStatus:'pending'},$addToSet:{processedWebhookEvents:eventId}});
   await webhook('payment.captured',entity(orderId,'wrong',q.totalPaise),eventId).expect(400);
   await webhook('payment.captured',entity(orderId,pay,q.totalPaise),eventId).expect(200);
   await webhook('payment.captured',entity(orderId,pay,q.totalPaise),eventId).expect(200);
   expect(await WorkezzyPackageSubscription.countDocuments({paymentOrderId:orderId})).toBe(1);
   expect((await Payment.findOne({orderId}).lean())?.fulfillmentStatus).toBe('fulfilled');
   const secondId=await packageFor(owner.agencyId),secondQuote=(await quote(owner.token,secondId)).quote;
   const second=await request(app).post('/api/payments/create-order').set('Authorization',owner.token).send(orderBody(secondId,secondQuote)).expect(200);
   await webhook('payment.captured',entity(second.body.order_id,pay,secondQuote.totalPaise)).expect(409);
   expect(await WorkezzyPackageSubscription.countDocuments({paymentOrderId:second.body.order_id})).toBe(0);
 },60000);
});
