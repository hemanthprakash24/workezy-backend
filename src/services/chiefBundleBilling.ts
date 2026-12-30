import mongoose from 'mongoose';
import type { IPayment } from '../models/Payment.js';
import { quoteAiChiefsPurchase, fulfillAiChiefsPurchase, revokeAiChiefsPurchaseAfterRefund, type AiChiefPeriod } from './aiChiefsBilling.js';
import { financialTransaction, financialSession } from './financialTransaction.js';
import { WorkezzyPackage, WorkezzyPackageSubscription, PackageValidationError, type IPackageItem, type IChildEntitlement } from './workezzyPackages.js';
import { buildBundleQuote } from './bundleCatalog.js';

type Sku='ai-ceo'|'ai-cso';
type Line={item:IPackageItem;sku:Sku;months:1|12;maxEmployees?:number;basePaise:number;taxPaise:number};
export type ChiefBundleQuote={agencyId:string;packageId:string;packageVersion:number;period:AiChiefPeriod;basePaise:number;taxPaise:number;totalPaise:number;lines:Line[]};
const skuMap:Record<string,Sku>={'ac-ceo':'ai-ceo','ac-cso':'ai-cso'};
function assertReadyItems(items:IPackageItem[],period:string):asserts period is AiChiefPeriod{
  if(!['monthly','annual'].includes(period)||!items.length||items.some(i=>i.division!=='ai_chiefs'||!Object.hasOwn(skuMap,i.serviceCode)||i.quantity!==1))
    throw new PackageValidationError('This bundle requires activation adapters not yet verified. No order can be created.',503);
}
function split(total:number,weights:number[]):number[]{
  if(!Number.isSafeInteger(total)||total<0||weights.some(w=>!Number.isSafeInteger(w)||w<1))throw new PackageValidationError('Invalid package allocation.');
  const divisor=weights.reduce((n,w)=>n+BigInt(w),0n);
  const rows=weights.map((w,i)=>{const product=BigInt(total)*BigInt(w);return {i,amount:Number(product/divisor),remainder:product%divisor};});
  let left=total-rows.reduce((n,r)=>n+r.amount,0);
  for(const row of [...rows].sort((a,b)=>a.remainder===b.remainder?a.i-b.i:a.remainder>b.remainder?-1:1)){if(left--<=0)break;row.amount++;}
  return rows.map(r=>r.amount);
}
/** Internal quote only. The public bundle checkout gate remains off until a real order
 * and signed Razorpay webhook integration is explicitly enabled and tested. */
export async function quoteChiefBundle(agencyId:string,packageId:string):Promise<ChiefBundleQuote>{
  if(!mongoose.Types.ObjectId.isValid(agencyId)||!mongoose.Types.ObjectId.isValid(packageId))throw new PackageValidationError('Invalid account or package.');
  const pkg=await WorkezzyPackage.findById(packageId);
  if(!pkg)throw new PackageValidationError('Package not found.',404);
  const q=buildBundleQuote(pkg);const period=q.billingPeriod;
  assertReadyItems(q.items,period);
  const quoted=await Promise.all(q.items.map(async item=>{
    const native=await quoteAiChiefsPurchase(agencyId,skuMap[item.serviceCode],period);
    const reference=Math.round(native.amountRupees*100);
    if(reference!==item.regularPricePaise)throw new PackageValidationError('A standalone product price changed. Ask the administrator to refresh this offer.',409);
    return {item,sku:native.sku,months:native.months,maxEmployees:native.maxEmployees,reference};
  }));
  const base=split(q.discountedSellingPricePaise,quoted.map(x=>x.reference));
  if(base.some(x=>x<100))throw new PackageValidationError('Each native paid product must retain a positive charge of at least INR 1.');
  const tax=split(q.taxPaise,base);
  return {agencyId,packageId,packageVersion:q.version,period,basePaise:q.discountedSellingPricePaise,taxPaise:q.taxPaise,totalPaise:q.totalPayablePaise,
    lines:quoted.map((x,i)=>({item:x.item,sku:x.sku,months:x.months,maxEmployees:x.maxEmployees,basePaise:base[i],taxPaise:tax[i]}))};
}
function paise(n:unknown):number{const v=Number(n),p=Math.round(v*100);if(!Number.isSafeInteger(p)||Math.abs(v*100-p)>1e-5||p<0)throw new PackageValidationError('Invalid captured payment amount.');return p;}
/** The only intended caller is a future signed webhook for a persisted workezzy_bundle
 * order. Payment.metadata.chiefBundleQuote must be the trusted server quote saved at
 * order creation, never a client parameter. */
function snapshot(payment:IPayment,refund=false):ChiefBundleQuote{
  const q=payment.metadata?.chiefBundleQuote as ChiefBundleQuote|undefined;
  if(String(payment.itemType)!=='workezzy_bundle'||payment.status!==(refund?'refunded':'paid')||payment.paymentMethod!=='razorpay'||payment.currency!=='INR'||!payment.orderId||!payment.paymentId||!q||
     q.packageId!==payment.itemId||q.agencyId!==String(payment.agencyId)||!mongoose.Types.ObjectId.isValid(q.packageId)||!mongoose.Types.ObjectId.isValid(q.agencyId)||!Number.isSafeInteger(q.packageVersion)||q.packageVersion<1||
     q.basePaise!==paise(payment.amountRupees)||q.taxPaise!==paise(payment.gstAmountRupees)||q.totalPaise!==paise(payment.totalAmountRupees)||q.basePaise+q.taxPaise!==q.totalPaise||
     (refund&&paise(payment.refundedAmountRupees)!==q.totalPaise)||!Array.isArray(q.lines))
    throw new PackageValidationError('Verified captured bundle payment and immutable quote required.');
  assertReadyItems(q.lines.map(x=>x.item),q.period);
  if(new Set(q.lines.map(x=>x.sku)).size!==q.lines.length||q.lines.some(x=>skuMap[x.item.serviceCode]!==x.sku||x.months!==(q.period==='annual'?12:1)||!Number.isSafeInteger(x.basePaise)||x.basePaise<100||!Number.isSafeInteger(x.taxPaise)||x.taxPaise<0||
    (x.sku==='ai-ceo'&&(!Number.isSafeInteger(x.maxEmployees)||x.maxEmployees!<1||x.maxEmployees!>1000)))||
    q.lines.reduce((n,x)=>n+x.basePaise,0)!==q.basePaise||q.lines.reduce((n,x)=>n+x.taxPaise,0)!==q.taxPaise)
    throw new PackageValidationError('Invalid bundle quote line allocation.');
  return q;
}
function nativePayment(payment:IPayment,q:ChiefBundleQuote,line:Line):IPayment{
  return {itemType:'ai_chiefs_subscription',itemId:line.sku,agencyId:payment.agencyId,userId:payment.userId,status:payment.status,paymentMethod:payment.paymentMethod,currency:payment.currency,
    orderId:payment.orderId+':'+line.sku,paymentId:payment.paymentId+':'+line.sku,
    amountRupees:line.basePaise/100,gstAmountRupees:line.taxPaise/100,totalAmountRupees:(line.basePaise+line.taxPaise)/100,
    refundedAmountRupees:payment.status==='refunded'?(line.basePaise+line.taxPaise)/100:undefined,
    metadata:{sku:line.sku,period:q.period,months:line.months,maxEmployees:line.maxEmployees}} as unknown as IPayment;
}


export async function fulfillChiefBundleCapture(payment:IPayment){
  const q=snapshot(payment);
  return financialTransaction(async()=>{
    const session=financialSession();
    const existing=await WorkezzyPackageSubscription.findOne({$or:[{paymentOrderId:payment.orderId},{capturedPaymentId:payment.paymentId}]}).session(session||null);
    if(existing){
      if(existing.subscriberId!==q.agencyId||String(existing.packageId)!==q.packageId||existing.packageVersion!==q.packageVersion||existing.capturedPaymentId!==payment.paymentId||existing.paymentOrderId!==payment.orderId||existing.activationSource!=='verified_payment')throw new PackageValidationError('Captured bundle replay ownership mismatch.',409);
      return {subscription:existing,idempotent:true};
    }
    const childEntitlements:IChildEntitlement[]=[];
    for(const line of q.lines){
      const grant=await fulfillAiChiefsPurchase(nativePayment(payment,q,line));
      if(!grant.expiresAt||!Number.isFinite(new Date(grant.expiresAt).getTime()))throw new PackageValidationError('Native product did not return an activated term.',503);
      childEntitlements.push({division:'ai_chiefs',serviceCode:line.item.serviceCode,status:'active',
        limits:{...line.item.limits,...(line.maxEmployees?{maxEmployees:line.maxEmployees}:{})},expiresAt:new Date(grant.expiresAt)});
    }
    const [sub]=await WorkezzyPackageSubscription.create([{subscriberId:q.agencyId,subscriberKind:'agency',packageId:q.packageId,
      packageVersion:q.packageVersion,purchasedItems:q.lines.map(x=>x.item),parentStatus:'active',activationSource:'verified_payment',
      childEntitlements,upgradeHandling:'separate',paymentOrderId:payment.orderId,capturedPaymentId:payment.paymentId,
      amountPaidPaise:q.totalPaise,taxPaise:q.taxPaise,revenueAllocation:[{division:'ai_chiefs',amountPaise:q.basePaise}]}],{session});
    return {subscription:sub,idempotent:false};
  });
}
export async function refundChiefBundleCapture(payment:IPayment){
  const q=snapshot(payment,true);
  return financialTransaction(async()=>{
    const session=financialSession();
    const sub=await WorkezzyPackageSubscription.findOne({paymentOrderId:payment.orderId,capturedPaymentId:payment.paymentId,
      activationSource:'verified_payment',subscriberId:q.agencyId,packageId:q.packageId,packageVersion:q.packageVersion}).session(session||null);
    if(!sub)throw new PackageValidationError('Verified bundle subscription not found.',404);
    if(sub.parentStatus==='refunded')return {subscription:sub,idempotent:true};
    for(const line of q.lines)await revokeAiChiefsPurchaseAfterRefund(nativePayment(payment,q,line));
    sub.parentStatus='refunded';sub.childEntitlements=sub.childEntitlements.map((e:IChildEntitlement)=>({division:e.division,serviceCode:e.serviceCode,limits:e.limits,expiresAt:e.expiresAt,status:'refunded'}));
    await sub.save({session});return {subscription:sub,idempotent:false};
  });
}
