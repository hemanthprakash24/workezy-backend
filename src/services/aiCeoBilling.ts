import mongoose from 'mongoose';
import { Agency } from '../models/Agency.js';
import { SystemSettings } from '../models/SystemSettings.js';
import type { IPayment } from '../models/Payment.js';
import { financialSession } from './financialTransaction.js';
import { AiCsoError } from './aiChiefSales.js';

type Period='monthly'|'annual';
export const DEFAULT_AI_CEO_PRICING={monthlyPricePaise:499900,annualPricePaise:4799000,maxEmployees:50};
export const AiCeoPricingConfig=mongoose.models.AiCeoPricingConfig || mongoose.model('AiCeoPricingConfig',new mongoose.Schema({
  key:{type:String,required:true,unique:true}, monthlyPricePaise:{type:Number,required:true,min:0},
  annualPricePaise:{type:Number,required:true,min:0},maxEmployees:{type:Number,required:true,min:1,max:1000},
},{timestamps:true}));
export const AiCeoPaidTerm=mongoose.models.AiCeoPaidTerm || mongoose.model('AiCeoPaidTerm',new mongoose.Schema({
  agencyId:{type:mongoose.Schema.Types.ObjectId,required:true,index:true},orderId:{type:String,required:true,unique:true},
  paymentId:{type:String,required:true,unique:true},startsAt:{type:Date,required:true},expiresAt:{type:Date,required:true},
  maxEmployees:{type:Number,required:true},refundedAt:{type:Date,default:null},
},{timestamps:true}));

export async function getAiCeoPricing(){
  const row=await AiCeoPricingConfig.findOne({key:'default'}).lean<any>();
  return row ? {monthlyPricePaise:row.monthlyPricePaise,annualPricePaise:row.annualPricePaise,maxEmployees:row.maxEmployees} : {...DEFAULT_AI_CEO_PRICING};
}
export async function setAiCeoPricing(input:any){
  const next={monthlyPricePaise:input?.monthlyPricePaise,annualPricePaise:input?.annualPricePaise,maxEmployees:input?.maxEmployees};
  if(!Number.isSafeInteger(next.monthlyPricePaise)||next.monthlyPricePaise<100||
     !Number.isSafeInteger(next.annualPricePaise)||next.annualPricePaise<100||
     !Number.isSafeInteger(next.maxEmployees)||next.maxEmployees<1||next.maxEmployees>1000)
    throw new AiCsoError('Valid integer price in paise and 1-1000 employee limit required.',400,'INVALID_PRICE');
  await AiCeoPricingConfig.findOneAndUpdate({key:'default'},{$set:next},{upsert:true,runValidators:true});
  return next;
}

export async function quoteAiCeoPurchase(agencyId:string,period:Period){
  const settings=await SystemSettings.findOne().select('workezzy3.aiCeoEnabled').lean();
  if(settings?.workezzy3?.aiCeoEnabled===false)throw new AiCsoError('AI CEO is disabled.',503,'AI_CEO_DISABLED');
  const agency=await Agency.findById(agencyId).select('verificationStatus aiCeoRental productAccountType').lean();
  if(!agency||agency.verificationStatus==='rejected')throw new AiCsoError('Business account is not eligible.',403,'AGENCY_NOT_ELIGIBLE');
  const rental=agency.aiCeoRental;
  if(rental?.enabled&&!rental.paymentManaged&&(!rental.expiresAt||new Date(rental.expiresAt).getTime()>Date.now()))
    throw new AiCsoError('Your account already has a manually activated AI CEO term. Contact support before purchase.',409,'MANUAL_SUBSCRIPTION_ACTIVE');
  const pricing=await getAiCeoPricing();
  const override=typeof rental?.monthlyPriceRupees==='number'&&rental.monthlyPriceRupees>0;
  const paise=period==='monthly'?(override?Math.round(rental!.monthlyPriceRupees!*100):pricing.monthlyPricePaise):pricing.annualPricePaise;
  const maxEmployees=override?(rental?.maxEmployees||pricing.maxEmployees):pricing.maxEmployees;
  if(!Number.isSafeInteger(paise)||paise<100||!Number.isSafeInteger(maxEmployees)||maxEmployees<1||maxEmployees>1000)
    throw new AiCsoError('AI CEO price or plan is not configured.',503,'PRICE_NOT_CONFIGURED');
  return {sku:'ai-ceo' as const,period,months:period==='annual'?12 as const:1 as const,amountRupees:paise/100,maxEmployees};
}
function termDate(start:Date,months:1|12):Date{
  const date=new Date(start); const day=date.getUTCDate();date.setUTCDate(1);date.setUTCMonth(date.getUTCMonth()+months);
  date.setUTCDate(Math.min(day,new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate()));return date;
}
export async function fulfillAiCeoPurchase(payment:IPayment){
  const agencyId=String(payment.agencyId||'');
  const metadata=payment.metadata||{};
  const months=metadata.months as 1|12;
  const maxEmployees=metadata.maxEmployees;
  if(!Number.isSafeInteger(maxEmployees)||maxEmployees<1||maxEmployees>1000)throw new AiCsoError('Captured AI CEO order is missing its quoted employee limit.',400,'INVALID_ORDER');
  const session=financialSession();
  const prior=await AiCeoPaidTerm.findOne({orderId:payment.orderId}).session(session||null).lean<any>();
  if(prior){
    if(String(prior.agencyId)!==agencyId || prior.paymentId!==payment.paymentId)throw new AiCsoError('Order replay scope mismatch.',409,'INVALID_PAYMENT');
    const active=await Agency.findById(agencyId).select('aiCeoRental').session(session||null).lean();
    return {alreadyFulfilled:true,sku:'ai-ceo',expiresAt:active?.aiCeoRental?.expiresAt};
  }
  const agency=await Agency.findById(agencyId).select('verificationStatus aiCeoRental productAccountType').session(session||null).lean();
  if(!agency||agency.verificationStatus==='rejected')throw new AiCsoError('Business account is not eligible.',403,'AGENCY_NOT_ELIGIBLE');
  const rental=agency.aiCeoRental;
  if(rental?.enabled&&!rental.paymentManaged&&(!rental.expiresAt||new Date(rental.expiresAt).getTime()>Date.now()))
    throw new AiCsoError('Manually activated AI CEO term requires review.',409,'MANUAL_SUBSCRIPTION_ACTIVE');
  const now=new Date();
  const previous=rental?.enabled&&rental.expiresAt?new Date(rental.expiresAt):null;
  const startsAt=previous&&previous>now?previous:now;
  const expiresAt=termDate(startsAt,months);
  await AiCeoPaidTerm.create([{agencyId,orderId:payment.orderId,paymentId:payment.paymentId,startsAt,expiresAt,maxEmployees}],{session});
  await Agency.updateOne({_id:agencyId},{
    $set:{'aiCeoRental.enabled':true,'aiCeoRental.paymentManaged':true,
      'aiCeoRental.standaloneOnly':agency.productAccountType==='ai_chiefs_only'||!!rental?.standaloneOnly,
      'aiCeoRental.planName':'AI CEO Standalone','aiCeoRental.expiresAt':expiresAt,
      'aiCeoRental.maxEmployees':maxEmployees,'aiCeoRental.latestOrderId':payment.orderId,'aiCeoRental.updatedAt':now}
  },{session,runValidators:true});
  return {sku:'ai-ceo',expiresAt,subscriptionStatus:'active'};
}
export async function revokeAiCeoPurchaseAfterRefund(payment:IPayment){
  const agencyId=String(payment.agencyId||'');
  const session=financialSession();
  const term=await AiCeoPaidTerm.findOne({agencyId,orderId:payment.orderId,paymentId:payment.paymentId}).session(session||null).lean<any>();
  if(!term||term.refundedAt)return {revoked:false,alreadyProcessed:true};
  const now=new Date();
  const agency=await Agency.findById(agencyId).select('aiCeoRental.enabled aiCeoRental.expiresAt aiCeoRental.paymentManaged +aiCeoRental.latestOrderId').session(session||null).lean();
  const rental=agency?.aiCeoRental;
  await AiCeoPaidTerm.updateOne({_id:term._id,refundedAt:null},{$set:{refundedAt:now}},{session});
  if(!rental?.paymentManaged||rental.latestOrderId!==payment.orderId)return {revoked:false,preservedLaterTerm:true};
  const prior=await AiCeoPaidTerm.findOne({agencyId,refundedAt:null,orderId:{$ne:payment.orderId},
    expiresAt:{$gt:now,$lte:term.startsAt}}).sort({expiresAt:-1}).session(session||null).lean<any>();
  await Agency.updateOne({_id:agencyId,'aiCeoRental.latestOrderId':payment.orderId,'aiCeoRental.paymentManaged':true},{
    $set:{'aiCeoRental.enabled':!!prior&&rental.enabled,
      'aiCeoRental.expiresAt':prior?.expiresAt??null,'aiCeoRental.latestOrderId':prior?.orderId??null,
      ...(prior?{'aiCeoRental.maxEmployees':prior.maxEmployees}:{}),'aiCeoRental.updatedAt':now}
  },{session});
  return {revoked:true,remainingExpiresAt:prior?.expiresAt??null};
}
