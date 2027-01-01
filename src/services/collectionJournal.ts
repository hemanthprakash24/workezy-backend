import mongoose, { Schema } from 'mongoose';
import { Payment } from '../models/Payment.js';
import { financialTransaction } from './financialTransaction.js';

const money = {type:Number, required:true, min:0};
export const RefundPosting = mongoose.model('RefundPosting', new Schema({
  refundId:{type:String,required:true,unique:true}, orderId:{type:String,index:true,required:true},
  amountPaise:money, actor:{type:String,required:true},
}, {timestamps:true}));

export const Commission = mongoose.model('Commission', new Schema({
  agencyId:{type:Schema.Types.ObjectId, required:true, unique:true},
  orderId:{type:String,required:true,unique:true}, freelancerId:{type:Schema.Types.ObjectId, required:true},
  basePaise:money, rateBps:money, amountPaise:money,
  status:{type:String,enum:['pending','reversed','approved','paid'],default:'pending'},
  history:[{at:Date, actor:String, action:String, amountPaise:Number, reference:String}],
}, {timestamps:true}));

const eligible = {paymentMethod:'razorpay', status:{$in:['paid','refunded'] as const},
  itemType:{$in:['membership','profile_package','screening_package','requirement_slots','wallet_topup'] as const}};

export function commissionPaise(basePaise:number, rateBps:number, grossPaise:number, refundedPaise:number) {
  if (![basePaise,rateBps,grossPaise,refundedPaise].every(n=>Number.isSafeInteger(n) && n>=0) ||
      grossPaise < basePaise || !grossPaise || rateBps>10000 || refundedPaise>grossPaise)
    throw new Error('Invalid commission inputs.');
  return Math.round(basePaise*(rateBps/10000)*((grossPaise-refundedPaise)/grossPaise));
}

// Only an authenticated Super Admin can attribute a verified first sale. No payout executor.
export function attributeFirstSale(orderId:string, freelancerId:string, actor:string, rateBps=2500) {
  return financialTransaction(async()=>{
    const payment = await Payment.findOne({...eligible, orderId, status:'paid', fulfillmentStatus:'fulfilled'});
    if (!payment?.agencyId || !payment.paymentId) throw new Error('Settled collection required.');
    const first = await Payment.findOne({...eligible,agencyId:payment.agencyId}).sort({createdAt:1,_id:1});
    if (first?.orderId!==orderId) throw new Error('Only the first collection is eligible.');
    const basePaise = Math.round(payment.amountRupees*100);
    const amountPaise = commissionPaise(basePaise,rateBps,Math.round(payment.totalAmountRupees*100),
      Math.round((payment.refundedAmountRupees??0)*100));
    // Lock the payment as well as the commission row to serialize concurrent refunds.
    await Payment.updateOne({_id:payment._id},{$set:{'metadata.commissionAttributedAt':new Date()}});
    return Commission.create({agencyId:payment.agencyId,orderId,freelancerId,basePaise,rateBps,amountPaise,
      history:[{at:new Date(),actor,action:'attribution',amountPaise}]});
  });
}

export function postRefund(orderId:string, refundId:string, amountPaise:number, actor:string) {
  return financialTransaction(async()=>{
    if (!refundId || !Number.isSafeInteger(amountPaise) || amountPaise<=0) throw new Error('Invalid refund.');
    const payment=await Payment.findOne({orderId});
    if (!payment) throw new Error('Unknown payment.');
    const prior=await RefundPosting.findOne({refundId});
    if (prior) {
      if (prior.orderId!==orderId || prior.amountPaise!==amountPaise) throw new Error('Refund scope mismatch.');
      return payment;
    }
    const gross=Math.round(payment.totalAmountRupees*100);
    const total=Math.round((payment.refundedAmountRupees??0)*100)+amountPaise;
    if (payment.status!=='paid' || total>gross) throw new Error('Refund exceeds remaining collection.');
    await RefundPosting.create({orderId,refundId,amountPaise,actor});
    payment.refundedAmountRupees=total/100;
    if (total===gross) payment.status='refunded';
    await payment.save();
    const commission=await Commission.findOne({orderId});
    if (commission) {
      commission.amountPaise=commissionPaise(commission.basePaise!,commission.rateBps!,gross,total);
      commission.status=total===gross?'reversed':'pending';
      commission.history.push({at:new Date(),actor,action:total===gross?'reversal':'adjustment',
        reference:refundId,amountPaise:commission.amountPaise});
      await commission.save();
    }
    return payment;
  });
}
