import { beforeAll,afterAll,expect,it,describe } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Agency } from '../models/Agency.js';
import type { IPayment } from '../models/Payment.js';
import { AiCsoWorkspace } from '../services/aiChiefSales.js';
import { AiCeoPaidTerm } from '../services/aiCeoBilling.js';
import { quoteAiChiefsPurchase } from '../services/aiChiefsBilling.js';
import { WorkezzyPackage, WorkezzyPackageSubscription, type IPackageItem } from '../services/workezzyPackages.js';
import { quoteChiefBundle,fulfillChiefBundleCapture,refundChiefBundleCapture } from '../services/chiefBundleBilling.js';
let repl:MongoMemoryReplSet;
beforeAll(async()=>{repl=await MongoMemoryReplSet.create({replSet:{count:1}});await mongoose.connect(repl.getUri());},60000);
afterAll(async()=>{await mongoose.disconnect();if(repl)await repl.stop();},60000);
async function setup(mixed=false){
  const id=String(new mongoose.Types.ObjectId());
  const agency=await Agency.create({name:'Synthetic Chief Bundle',officialEmail:id+'@example.test',phone:'0000000000',city:'Test',productAccountType:'ai_chiefs_only'});
  const agencyId=String(agency._id);
  const cso=await quoteAiChiefsPurchase(agencyId,'ai-cso','annual');
  const ceo=await quoteAiChiefsPurchase(agencyId,'ai-ceo','annual');
  const items:IPackageItem[]=[
    {division:'ai_chiefs',serviceCode:'ac-cso',label:'CSO',quantity:1,regularPricePaise:Math.round(cso.amountRupees*100)},
    {division:'ai_chiefs',serviceCode:'ac-ceo',label:'CEO',quantity:1,regularPricePaise:Math.round(ceo.amountRupees*100)},
  ];
  if(mixed)items.push({division:'cybershield',serviceCode:'cs-personal',label:'Cyber THaD',quantity:1,regularPricePaise:99900});
  const regular=items.reduce((n,x)=>n+x.regularPricePaise,0), discounted=Math.round(regular*0.8);
  const pkg=await WorkezzyPackage.create({packageName:'Synthetic Chief Bundle',status:'published',commercialApproved:true,items,billingPeriod:'annual',totalRegularPricePaise:regular,discountedSellingPricePaise:discounted,discountAmountPaise:regular-discounted,discountPct:20,gstPct:18,renewalPricePaise:discounted});
  return {agency,agencyId,pkg};
}
async function captured(agencyId:string,packageId:string){
 const q=await quoteChiefBundle(agencyId,packageId);
 const unique=String(new mongoose.Types.ObjectId());
 return {itemType:'workezzy_bundle',itemId:packageId,agencyId,userId:new mongoose.Types.ObjectId(),
   orderId:'order_test_'+unique,paymentId:'pay_test_'+unique,currency:'INR',paymentMethod:'razorpay',status:'paid',
   amountRupees:q.basePaise/100,gstAmountRupees:q.taxPaise/100,totalAmountRupees:q.totalPaise/100,metadata:{chiefBundleQuote:q}} as unknown as IPayment;
}
describe('Isolated Chief-only captured bundle adapter (not mounted)',()=>{
 it('quotes native reference prices, grants both exact products transactionally, handles replay and verified full refund',async()=>{
   const {agencyId,pkg}=await setup();
   const order=await captured(agencyId,String(pkg._id));
   await expect(fulfillChiefBundleCapture({...order,status:'authorized'} as IPayment)).rejects.toThrow();
   await expect(fulfillChiefBundleCapture({...order,totalAmountRupees:1} as IPayment)).rejects.toThrow();
   expect(await AiCsoWorkspace.exists({agencyId})).toBeNull();
   const first=await fulfillChiefBundleCapture(order);
   expect(first.idempotent).toBe(false);
   expect(first.subscription.childEntitlements.map(x=>x.serviceCode)).toEqual(['ac-cso','ac-ceo']);
   expect(first.subscription.activationSource).toBe('verified_payment');
   expect((await Agency.findById(agencyId).lean())?.aiCeoRental?.enabled).toBe(true);
   expect((await AiCsoWorkspace.findOne({agencyId}).lean())?.subscriptionStatus).toBe('active');
   expect(await AiCeoPaidTerm.countDocuments({agencyId})).toBe(1);
   expect((await fulfillChiefBundleCapture(order)).idempotent).toBe(true);
   expect(await WorkezzyPackageSubscription.countDocuments({paymentOrderId:order.orderId})).toBe(1);
   await expect(refundChiefBundleCapture({...order,status:'refunded',refundedAmountRupees:1} as IPayment)).rejects.toThrow();
   const refund={...order,status:'refunded',refundedAmountRupees:order.totalAmountRupees} as IPayment;
   expect((await refundChiefBundleCapture(refund)).idempotent).toBe(false);
   expect((await Agency.findById(agencyId).lean())?.aiCeoRental?.enabled).toBe(false);
   expect((await AiCsoWorkspace.findOne({agencyId}).lean())?.subscriptionStatus).toBe('inactive');
   expect((await refundChiefBundleCapture(refund)).idempotent).toBe(true);
 },60000);
 it('fails unsupported cross-business SKU before creating a charge or any entitlement',async()=>{
   const {agencyId,pkg}=await setup(true);
   await expect(quoteChiefBundle(agencyId,String(pkg._id))).rejects.toMatchObject({statusCode:503});
   expect(await WorkezzyPackageSubscription.countDocuments({subscriberId:agencyId})).toBe(0);
 });
 it('rolls back both product changes if one native activation becomes invalid after quote',async()=>{
   const {agencyId,pkg}=await setup();
   const order=await captured(agencyId,String(pkg._id));
   await Agency.updateOne({_id:agencyId},{$set:{'aiCeoRental.enabled':true,'aiCeoRental.paymentManaged':false}});
   await expect(fulfillChiefBundleCapture(order)).rejects.toThrow();
   expect(await AiCsoWorkspace.exists({agencyId})).toBeNull();
   expect(await WorkezzyPackageSubscription.countDocuments({subscriberId:agencyId})).toBe(0);
   expect(await AiCeoPaidTerm.countDocuments({agencyId})).toBe(0);
 },60000);
});
