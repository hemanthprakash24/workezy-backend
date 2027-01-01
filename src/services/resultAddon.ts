import mongoose, {Schema} from 'mongoose';
import {JobRequirement} from '../models/JobRequirement.js';
import {Payment} from '../models/Payment.js';
import {ScreeningCreditLot} from '../models/ScreeningCredit.js';
import {ProcessingRun} from './screeningResults.js';
import {financialTransaction} from './financialTransaction.js';
import {BillingService} from './billingService.js';

const ref={type:Schema.Types.ObjectId,required:true,immutable:true};
export const ResultAddon = mongoose.model('ResultAddon',new Schema({
  orderId:{type:String,unique:true,required:true,immutable:true},
  paymentId:{type:String,unique:true,required:true,immutable:true},
  agencyId:ref,runId:ref,lotId:ref,requirementId:ref,source:String,
  requirementVersion:Number,quantity:Number,expiresAt:Date,catalogVersion:Number
},{timestamps:true}));

export function addonQuote(quantity:number,settings:{additionalResultPrices?:number[],raasCatalogVersion?:number,gstRatePercent:number}) {
  const i=[5,10,15,25].indexOf(quantity);
  const price=(settings.additionalResultPrices??[149,249,349,499])[i];
  if (!Number.isSafeInteger(price)||price<=0) throw new Error('Invalid result add-on.');
  return {quantity,catalogVersion:settings.raasCatalogVersion??2,...BillingService.calculateGST(price,settings.gstRatePercent)};
}

// Internal delivery only. The order must already be captured by the verified payment handler.
export function grantResultAddon(orderId:string) {
  return financialTransaction(async()=>{
    const order=await Payment.findOne({orderId,status:'paid',itemType:'result_addon',paymentMethod:'razorpay'});
    if (!order?.agencyId || !order.paymentId || !order.itemId || order.refundedAmountRupees)
      throw new Error('Captured result add-on required.');
    const {agencyId,itemId:runId,paymentId}=order;
    const {quantity,catalogVersion,source,requirementId,requirementVersion,gstRatePercent,basePriceRupees}=order.metadata??{};
    if (![5,10,15,25].includes(quantity)||!Number.isSafeInteger(catalogVersion)||catalogVersion<2 ||
        !Number.isSafeInteger(requirementVersion)||!source||!requirementId||!Number.isFinite(gstRatePercent)||
        gstRatePercent<0||!Number.isSafeInteger(basePriceRupees)||basePriceRupees<=0||
        basePriceRupees!==order.amountRupees || order.currency!=='INR')
      throw new Error('Invalid add-on snapshot.');
    const bill=BillingService.calculateGST(basePriceRupees,gstRatePercent);
    if (order.totalAmountRupees!==bill.totalAmountRupees||order.gstAmountRupees!==bill.gstAmountRupees)
      throw new Error('Add-on tax mismatch.');
    const key={orderId,paymentId,runId,agencyId,source,requirementId,requirementVersion,quantity,catalogVersion};
    const prior=await ResultAddon.findOne(key);
    if (prior) return prior;
    const run=await ProcessingRun.findOne({_id:runId,agencyId,source,requirementId,requirementVersion});
    if (!run || !await JobRequirement.exists({_id:requirementId,agencyId,intelligenceVersion:requirementVersion}))
      throw new Error('Invalid run scope.');
    const lot=await ScreeningCreditLot.findOneAndUpdate({
      _id:run.lotId,agencyId,scopeSource:source,requirementId,requirementVersion,
      resultExpiresAt:{$gt:new Date()},status:{$ne:'expired'},remainingResults:{$gte:0}
    },{$inc:{remainingResults:quantity,resultAllowance:quantity}},{returnDocument:'after'});
    if (!lot) throw new Error('Missing or expired result lot.');
    return ResultAddon.create({...key,lotId:lot._id,expiresAt:lot.resultExpiresAt});
  });
}
