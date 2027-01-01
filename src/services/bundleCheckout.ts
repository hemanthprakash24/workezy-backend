import mongoose from 'mongoose';
import { randomUUID,createHash } from 'node:crypto';
import { Payment, type IPayment } from '../models/Payment.js';
import { PackageValidationError } from './workezzyPackages.js';
import { bundleReadiness } from './bundleCatalog.js';
import { quoteChiefBundle, type ChiefBundleQuote } from './chiefBundleBilling.js';
import { RazorpayService } from './razorpayService.js';

const schema=new mongoose.Schema({_id:{type:String,required:true},token:{type:String,required:true},leaseUntil:{type:Date,required:true}});
const BundleCheckoutLock=mongoose.models.BundleCheckoutLock||mongoose.model('BundleCheckoutLock',schema);
export async function acquireBundleCheckoutLock(agencyId:string){
  const token=randomUUID(),now=new Date();
  try{
    // _id is inherently unique. Cross-instance lock does not rely on process memory or TTL index.
    await BundleCheckoutLock.findOneAndUpdate({_id:agencyId,leaseUntil:{$lte:now}},{$set:{token,leaseUntil:new Date(now.getTime()+120000)}},{upsert:true,returnDocument:'after'});
    return {agencyId,token};
  }catch(err:any){if(err?.code===11000)throw new PackageValidationError('Another bundle checkout is in progress. Retry shortly.',409);throw err;}
}
export async function releaseBundleCheckoutLock(lock:{agencyId:string;token:string}){
  await BundleCheckoutLock.deleteOne({_id:lock.agencyId,token:lock.token});
}
export async function quoteEligibleChiefBundle(agencyId:string,packageId:string,pricing:any){
  const nativeQuote=await quoteChiefBundle(agencyId,packageId);
  const quote={...nativeQuote,reviewToken:bundleReviewKey(nativeQuote)};
  const readiness=bundleReadiness(quote.lines.map(l=>l.item),quote.period);
  if(pricing.launchControls?.pauseNewPayments||!RazorpayService.isLiveGatewayConfigured())
    return {quote,mode:'disabled' as const,checkoutAvailable:false,checkoutReason:'New payments are temporarily unavailable. No payment will be taken.'};
  // A posted package cannot silently override current commercial GST policy.
  if(Math.round(quote.basePaise*Number(pricing.gstRatePercent)/100)!==quote.taxPaise)
    return {quote,mode:'disabled' as const,checkoutAvailable:false,checkoutReason:'Current tax policy changed. Ask the administrator to refresh this offer.'};
  return {quote,...readiness};
}
export function bundleReviewKey(q:ChiefBundleQuote){
  return createHash('sha256').update(JSON.stringify([
    q.agencyId,q.packageId,q.packageVersion,q.period,q.basePaise,q.taxPaise,q.totalPaise,
    q.lines.map(x=>[x.sku,x.months,x.maxEmployees??null,x.basePaise,x.taxPaise,x.item.serviceCode,x.item.quantity,x.item.regularPricePaise,
      Object.entries(x.item.limits||{}).sort(([a],[b])=>a.localeCompare(b))])
  ])).digest('hex');
}
export function checkBundleQuoteConsent(q:ChiefBundleQuote,version:unknown,totalPaise:unknown,reviewToken:unknown){
  if(!Number.isSafeInteger(version)||version!==q.packageVersion||!Number.isSafeInteger(totalPaise)||totalPaise!==q.totalPaise||typeof reviewToken!=='string'||reviewToken!==bundleReviewKey(q))
    throw new PackageValidationError('Package terms or price changed. Refresh the quote and review it again before payment.',409);
}
export function sameBundleQuote(a:ChiefBundleQuote,b:ChiefBundleQuote){
  return a.agencyId===b.agencyId&&a.packageId===b.packageId&&a.packageVersion===b.packageVersion&&a.period===b.period&&a.totalPaise===b.totalPaise&&a.basePaise===b.basePaise&&a.taxPaise===b.taxPaise&&
    JSON.stringify(a.lines.map(x=>[x.sku,x.months,x.maxEmployees??null,x.basePaise,x.taxPaise]))===JSON.stringify(b.lines.map(x=>[x.sku,x.months,x.maxEmployees??null,x.basePaise,x.taxPaise]));
}
export async function findExistingBundleOrder(q:ChiefBundleQuote,userId:string,expectedGatewayMode:string):Promise<IPayment|null>{
  const payment=await Payment.findOne({agencyId:q.agencyId,itemType:'workezzy_bundle',$or:[
    {status:'created',expiresAt:{$gt:new Date()}},{status:'authorized'},{status:'paid',fulfillmentStatus:{$ne:'fulfilled'}}
  ]}).sort({createdAt:-1});
  if(!payment)return null;
  if(payment.status!=='created')throw new PackageValidationError('A previous bundle payment is awaiting capture or fulfillment. Reconcile it before paying again.',409);
  if(String(payment.userId)!==userId||payment.metadata?.gatewayMode!==expectedGatewayMode||!payment.metadata?.chiefBundleQuote||!sameBundleQuote(payment.metadata.chiefBundleQuote,q))
    throw new PackageValidationError('A different bundle checkout is already pending. Complete or wait for it to expire.',409);
  return payment;
}
