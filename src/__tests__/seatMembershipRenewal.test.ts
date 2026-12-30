import {describe,it,expect,beforeAll,afterAll,vi} from 'vitest';
import mongoose from 'mongoose';
import {isolatedDatabase} from './isolatedDatabase.js';
import {Organization,MembershipPeriod} from '../models/Organization.js';
import {EntitlementLedger} from '../models/EntitlementLedger.js';
import {Agency} from '../models/Agency.js';
import {JobRequirement} from '../models/JobRequirement.js';
import {buildSeatMembershipTerms,calculateSeatMembershipPricing,fulfillSeatMembershipPayment,activeCapacityLimit,effectiveSeats,createWithinCapacity,seatPurchaseBlockedReason,canAddSeat,revokeSeatMembershipAfterRefund,hasActivePaidSeatPeriod} from '../services/organizationService.js';
import {EntitlementLedgerService} from '../services/entitlementLedgerService.js';
import {User} from '../models/User.js';

const config={freeSeatsPerOrg:1,pricePerAdditionalSeatRupees:449,includedServicesPerPaidSeat:1,
  eligiblePackageTypes:['profile_pkg_10','screening_50'],benefitValidityDays:30,benefitRollover:false,
  maxOrganizationSeats:50,billingIntervalDays:30,gracePeriodDays:3};
let agencyId:string,ownerId:string;
const terms=buildSeatMembershipTerms(2,config,18);
const payment=(paymentId:string)=>({paymentId,agencyId,status:'paid',paymentMethod:'razorpay',currency:'INR',
  amountRupees:449,gstAmountRupees:80.82,totalAmountRupees:529.82,
  metadata:{totalSeats:2,seatMembershipTerms:terms}});
beforeAll(async()=>{
  vi.stubEnv('ORGANIZATION_TEAMS_ENABLED','true');
  await mongoose.connect(isolatedDatabase('seat_renewals'));
  await Promise.all([Agency.init(),User.init(),Organization.init(),MembershipPeriod.init(),EntitlementLedger.init(),JobRequirement.init()]);
  const agency=await Agency.create({name:'Seat Test',officialEmail:'seat@example.test',city:'Test',phone:'0000000000',address:'Test'});
  agencyId=String(agency._id);ownerId=String(new mongoose.Types.ObjectId());
  await Organization.create({agencyId,owner:ownerId,review:'verified'});
},30000);
afterAll(async()=>{await mongoose.disconnect();vi.unstubAllEnvs()});

describe('independent HireSmart seats and renewal entitlements',()=>{
  it('quotes configured seats and taxable price, rejects invalid seat and price terms',()=>{
    expect(calculateSeatMembershipPricing(2,config,18)).toMatchObject({basePriceRupees:449,totalPayableRupees:529.82,paidSeats:1,includedServices:1});
    expect(()=>buildSeatMembershipTerms(2.5,config,18)).toThrow();
    expect(()=>buildSeatMembershipTerms(2,{...config,pricePerAdditionalSeatRupees:0},18)).toThrow();
  });
  it('grants full paid term once, rejects tampering and schedules renewal allocation',async()=>{
    await expect(mongoose.connection.transaction(s=>fulfillSeatMembershipPayment({...payment('bad'),amountRupees:1},s))).rejects.toThrow('pricing mismatch');
    const first=await mongoose.connection.transaction(s=>fulfillSeatMembershipPayment(payment('seat-test-first'),s));
    expect(first).toMatchObject({benefitsIssued:1,alreadyFulfilled:false});
    const replay=await mongoose.connection.transaction(s=>fulfillSeatMembershipPayment(payment('seat-test-first'),s));
    expect(replay.alreadyFulfilled).toBe(true);
    const renewal=await mongoose.connection.transaction(s=>fulfillSeatMembershipPayment(payment('seat-test-renewal'),s));
    expect(renewal).toMatchObject({benefitsIssued:1,alreadyFulfilled:false,startsAt:first.expiresAt});
    expect(await MembershipPeriod.countDocuments({agencyId})).toBe(2);
    const grants=await EntitlementLedger.find({ownerId:agencyId}).sort({validFrom:1}).lean();
    expect(grants.map(g=>g.grantedQuantity)).toEqual([1,1]);
    expect(grants[1].validFrom).toEqual(first.expiresAt);
    expect((await EntitlementLedgerService.getActiveSummary('organization',agencyId)).activeLedgers).toHaveLength(1);
  });
  it('uses seat capacity for dynamic seats plans and rejects active plan changes before payment',async()=>{
    const org=await Organization.findOne({agencyId}).orFail();
    expect(org.plan).toBe('seats_2');
    expect(activeCapacityLimit('requirement',org)).toBe(25);
    expect(activeCapacityLimit('posting',org)).toBe(10);
    expect(seatPurchaseBlockedReason(org,3)).toMatch(/current paid period/);
    expect(seatPurchaseBlockedReason(org,2)).toBeUndefined();
    await expect(createWithinCapacity(agencyId,'requirement',{agencyId,createdById:ownerId,title:'Synthetic role',description:'Synthetic',status:'active'})).resolves.toBeDefined();
  });
  it('preserves temporary existing seat access during configured grace, not new invitations',async()=>{
    const org=await Organization.findOne({agencyId}).orFail();
    const afterExpiry=new Date(org.expiresAt!.getTime()+1);
    expect(effectiveSeats(org,afterExpiry)).toBe(2);
    expect(canAddSeat(org,0,afterExpiry)).toBe(false);
    expect(effectiveSeats(org,org.graceExpiresAt!)).toBe(1);
  });
  it('scopes benefit redemption to eligible package and idempotent resource',async()=>{
    const base={ownerType:'organization' as const,ownerId:agencyId,category:'membership_benefit' as const,entitlementType:'monthly_eligible_intelligence_service',idempotencyKey:'benefit-redemption-test',action:'redeem',resourceId:'one',quantity:1};
    expect(await EntitlementLedgerService.consumeEntitlement({...base,eligiblePackageType:'not-in-order'})).toMatchObject({consumed:false});
    expect(await EntitlementLedgerService.consumeEntitlement({...base,eligiblePackageType:'profile_pkg_10'})).toMatchObject({consumed:true,idempotentReplay:false});
    expect(await EntitlementLedgerService.consumeEntitlement({...base,eligiblePackageType:'profile_pkg_10'})).toMatchObject({consumed:true,idempotentReplay:true});
    expect(await EntitlementLedgerService.consumeEntitlement({...base,resourceId:'other'})).toMatchObject({consumed:false,reason:'IDEMPOTENCY_SCOPE_MISMATCH'});
    expect((await EntitlementLedgerService.getActiveSummary('organization',agencyId)).activeLedgers).toHaveLength(0);
  });
  it('full refund restores the prior term and leaves partial refunds unchanged',async()=>{
    const renewal=await MembershipPeriod.findOne({paymentId:'seat-test-renewal'}).orFail();
    const first=await MembershipPeriod.findOne({paymentId:'seat-test-first'}).orFail();
    const refunded={...payment('seat-test-renewal'),itemType:'seat_membership',status:'refunded',refundedAmountRupees:529.82};
    await expect(mongoose.connection.transaction(s=>revokeSeatMembershipAfterRefund({...refunded,refundedAmountRupees:1},s))).rejects.toThrow('Verified full');
    expect((await Organization.findOne({agencyId}))?.expiresAt).toEqual(renewal.expiresAt);
    expect(await mongoose.connection.transaction(s=>revokeSeatMembershipAfterRefund(refunded,s))).toMatchObject({reversed:true,restoredPaymentId:'seat-test-first'});
    expect((await Organization.findOne({agencyId}))?.expiresAt).toEqual(first.expiresAt);
    expect((await EntitlementLedger.findOne({purchaseRef:'seat-test-renewal'}))?.status).toBe('reversed');
    expect(await mongoose.connection.transaction(s=>revokeSeatMembershipAfterRefund(refunded,s))).toMatchObject({alreadyReversed:true});
  });
  it('a confirmed non-latest refund disables unpaid seats only for the ambiguous term',async()=>{
    const future=await mongoose.connection.transaction(s=>fulfillSeatMembershipPayment(payment('seat-test-next'),s));
    const first=await MembershipPeriod.findOne({paymentId:'seat-test-first'}).orFail();
    const result=await mongoose.connection.transaction(s=>revokeSeatMembershipAfterRefund({...payment('seat-test-first'),itemType:'seat_membership',status:'refunded',refundedAmountRupees:529.82},s));
    expect(result).toMatchObject({manualReconciliationRequired:true});
    const org=await Organization.findOne({agencyId}).orFail();
    expect(hasActivePaidSeatPeriod(org)).toBe(false);
    expect(effectiveSeats(org)).toBe(1);
    expect(seatPurchaseBlockedReason(org,2)).toMatch(/reconciliation/);
    const nextStart=new Date(first.expiresAt!.getTime()+1);
    expect(effectiveSeats(org,nextStart)).toBe(2);
    expect(org.expiresAt).toEqual(future.expiresAt);
  });
});
