import {beforeAll,afterAll,it,expect,vi} from 'vitest';
import mongoose from 'mongoose';
import {isolatedDatabase} from './isolatedDatabase.js';
import {BillingService as billing} from '../services/billingService.js';
import {ScreeningCreditService as screen} from '../services/screeningCreditService.js';
import {ScreeningCreditLot, ScreeningCreditReservation} from '../models/ScreeningCredit.js';
import {Agency} from '../models/Agency.js';
import {JobRequirement} from '../models/JobRequirement.js';
import {CandidateMatch} from '../models/CandidateMatch.js';
import {Candidate} from '../models/Candidate.js';
import {WalletTransaction} from '../models/WalletTransaction.js';
import {ProfilePackage} from '../models/ProfilePackage.js';
import {ProfileReveal} from '../models/ProfileReveal.js';
import {Payment} from '../models/Payment.js';
import {attributeFirstSale,Commission,postRefund,RefundPosting} from '../services/collectionJournal.js';
import {ProcessingRun} from '../services/screeningResults.js';
import {ResultAddon,addonQuote,grantResultAddon} from '../services/resultAddon.js';

const id=()=>new mongoose.Types.ObjectId();
const agencyId=String(id()), requirementId=String(id()), userId=String(id());
beforeAll(async()=>{
  await mongoose.connect(isolatedDatabase('billing'));
  await Promise.all([WalletTransaction.init(), ScreeningCreditReservation.init(),ProfileReveal.init()]);
  vi.spyOn(billing,'getPricingSettings').mockResolvedValue({walletExpiryDays:60,gstRatePercent:18} as any);
  await Agency.create({_id:agencyId,name:'test',officialEmail:'billing@example.invalid',city:'test',phone:'123',address:'test'});
  await JobRequirement.collection.insertOne({_id:new mongoose.Types.ObjectId(requirementId),agencyId:new mongoose.Types.ObjectId(agencyId),intelligenceVersion:2,status: 'active'});
});
afterAll(async()=>{vi.restoreAllMocks();await mongoose.disconnect();});

it('projects legacy defaults onto future orders and clamps stale switches',()=>{
  const settings=billing.applyCommercialPolicy({profilePackage50PriceRupees:1260, screeningTrialCredits:10,
    launchControls:{recruitmentPaymentsEnabled:true, requireSlotForRequirement:true}} as any);
  expect(settings.profilePackage50PriceRupees).toBe(1249);
  expect(settings.screeningTrialCredits).toBe(0);
  expect(settings.launchControls?.recruitmentPaymentsEnabled).toBe(true);
  expect(settings.launchControls?.requireSlotForRequirement).toBe(false);
});

it('commissions the base once and posts partial and full reversals exactly once',async()=>{
  await Promise.all([Commission.init(),RefundPosting.init()]);
  const orderId='first', agencyId=id(), freelancerId=String(id());
  await Payment.create({agencyId,userId,orderId,paymentId:'payment',invoiceNumber:'invoice',paymentMethod:'razorpay',
    itemType:'membership',amountRupees:2499,gstAmountRupees:449.82,totalAmountRupees:2948.82,
    status:'paid',fulfillmentStatus:'fulfilled'});
  const credit=await attributeFirstSale(orderId,freelancerId,userId);
  expect(credit.amountPaise).toBe(62475);
  await expect(attributeFirstSale(orderId,freelancerId,userId)).rejects.toThrow();
  await postRefund(orderId,'partial',147441,userId);
  await postRefund(orderId,'partial',147441,userId);
  expect((await Commission.findOne({orderId}))?.amountPaise).toBe(31238);
  await postRefund(orderId,'final',147441,userId);
  expect(await Commission.findOne({orderId})).toMatchObject({amountPaise:0,status:'reversed'});
  expect(await RefundPosting.countDocuments({orderId})).toBe(2);
});

it('serializes competing debits and rolls back if only expired value remains',async()=>{
  await billing.creditWallet(agencyId,100,'test','fund');
  const results=await Promise.allSettled([1,2].map(()=>billing.debitWallet(agencyId,80,'spend')));
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  await WalletTransaction.updateOne({agencyId,type:'credit'},{expiryDate:new Date(0)});
  await expect(billing.debitWallet(agencyId,10,'expired')).rejects.toThrow(/unexpired/);
  expect((await Agency.findById(agencyId))?.walletBalanceRupees).toBe(20);
  expect(await WalletTransaction.countDocuments({agencyId,type:'debit'})).toBe(1);
});

it('issues one funded package and limits concurrent disclosure to the remaining slot',async()=>{
  await billing.creditWallet(agencyId,471,'test','package');
  const results=await Promise.allSettled([1,2].map(()=>billing.purchaseProfilePackage(agencyId,requirementId,'pkg_10',userId,{paymentMethod:'wallet'})));
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  const pkg=await ProfilePackage.findOneAndUpdate({agencyId},{profilesRevealedCount:9});
  expect(pkg?.requirementVersion).toBe(2);
  const ids=[id(),id()];
  for(const _id of ids) {
    const candidate=await Candidate.create({userId:id(),fullName:'Synthetic consented candidate',
      email:String(_id)+'@example.invalid',phone:'0000000000',
      consent:{profileVisibility:'public_to_agencies',allowResumeSharing:true,allowInternalAutoApply:false,consentTimestamp:new Date()}});
    await CandidateMatch.collection.insertOne({_id,requirementId:new mongoose.Types.ObjectId(requirementId),candidateId:candidate._id,
      overallScore:90,mandatoryPassed:true,matchingExplanation:"test",scoreCategory:"80_plus"});
  }
  await Promise.allSettled(ids.map(x=>billing.revealCandidateProfiles(agencyId,requirementId,[String(x)],userId)));
  expect(await ProfileReveal.countDocuments({agencyId})).toBe(1);
  expect((await ProfilePackage.findById(pkg?._id))?.profilesRevealedCount).toBe(10);
});

it('scopes credit admission, rolls back failures and prevents double settlement',async()=>{
  const scope={requirementId,requirementVersion:2};
  const {lot}=await screen.purchaseScreeningPackage(agencyId,'screen_50',userId,{isAdminGrant:true,requirementId,scopeSource:'private_cv'});
  await expect(screen.reserveCredit(agencyId,'wrong','private_cv')).rejects.toThrow(/Insufficient/);
  const reserve=()=>screen.reserveCredit(agencyId,'same','private_cv','hash',scope);
  const results=await Promise.allSettled([reserve(),reserve()]);
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  await screen.releaseReservation('same');
  await reserve();
  await screen.consumeReservation('same','test');
  await screen.releaseReservation('same');
  expect(await ScreeningCreditLot.findById(lot._id)).toMatchObject({remainingCredits:49,reservedCredits:0,remainingResults:15});
});

it('applies a captured add-on once within the original run, rejecting changed scope and expiry',async()=>{
  await ResultAddon.init();
  const {lot}=await screen.purchaseScreeningPackage(agencyId,'screen_50',userId,{isAdminGrant:true,requirementId,scopeSource:'private_cv'});
  const scope={requirementId,requirementVersion:2,source:'private_cv'};
  const run=await ProcessingRun.create({...scope,agencyId,lotId:lot._id});
  const quote=addonQuote(5,{gstRatePercent:18});
  expect(quote.basePriceRupees).toBe(149);
  const create=(orderId:string,rev=2)=>Payment.create({orderId,agencyId,userId,paymentId:orderId,invoiceNumber:orderId,
    itemType:'result_addon',itemId:String(run._id),paymentMethod:'razorpay',status:'paid',currency:'INR',
    metadata:{...scope,...quote,requirementVersion:rev},amountRupees:quote.basePriceRupees,
    gstAmountRupees:quote.gstAmountRupees,totalAmountRupees:quote.totalAmountRupees});
  await create('add');
  await Promise.all([grantResultAddon('add'),grantResultAddon('add')]);
  expect(await ResultAddon.countDocuments({orderId:'add'})).toBe(1);
  await create('version',3);
  await expect(grantResultAddon('version')).rejects.toThrow(/scope/);
  await ScreeningCreditLot.updateOne({_id:lot._id},{resultExpiresAt:new Date(0)});
  await create('expired');
  await expect(grantResultAddon('expired')).rejects.toThrow(/expired/);
  expect(await ScreeningCreditLot.findById(lot._id)).toMatchObject({remainingCredits:50,remainingResults:20});
});
