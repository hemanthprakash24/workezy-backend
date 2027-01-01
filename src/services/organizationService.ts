import mongoose, { ClientSession, Types } from 'mongoose';
import { JobRequirement } from '../models/JobRequirement.js';
import { Organization, MembershipPeriod } from '../models/Organization.js';
import { Agency } from '../models/Agency.js';
import { WorkEmployee } from '../models/WorkPortal.js';
import { User } from '../models/User.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { EntitlementLedgerService } from './entitlementLedgerService.js';

export const membershipPlans = {
  solo:{seats:1,basePrice:0}, starter:{seats:2,basePrice:999},
  business:{seats:5,basePrice:2499}, growth:{seats:10,basePrice:4999}
} as const;
type Plan = keyof typeof membershipPlans;
export const normalizeClaim = (value:string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
export const teamsEnabled = () => process.env.ORGANIZATION_TEAMS_ENABLED === 'true';
const activeLimits = {
  solo:{requirement:10,posting:5}, starter:{requirement:25,posting:10},
  business:{requirement:50,posting:25}, growth:{requirement:100,posting:50}
};

// Serialize concurrent admissions on the tenant document. Closing a job frees capacity immediately.
export async function createWithinCapacity(agencyId:string | undefined, kind:'posting'|'requirement', data:Record<string,unknown>) {
  if (process.env.NODE_ENV==='test' && mongoose.connection.readyState!==1) return JobRequirement.create(data);
  if (!agencyId || String(data.agencyId)!==String(agencyId)) throw new Error('Organization required');
  return mongoose.connection.transaction(async session=>{
    const lock=await Agency.updateOne({_id:agencyId},{$inc:{admissionRevision:1}},{session});
    if(!lock.matchedCount) throw new Error('Organization unavailable');
    const org=await Organization.findOne({agencyId}).session(session);
    const limit=activeCapacityLimit(kind, org);
    const postingType=kind==='posting'?'free_job_posting':{$ne:'free_job_posting' as const};
    const count=await JobRequirement.countDocuments({agencyId,status:'active',postingType}).session(session);
    if(!Number.isSafeInteger(limit) || count>=limit)
      throw Object.assign(new Error('Active capacity reached. Close an existing job before creating another.'),{statusCode:429});
    const [job]=await JobRequirement.create([{...data,agencyId,postingType:kind==='posting'?'free_job_posting':'requirement'}],{session});
    return job;
  });
}
export type Workspace = InstanceType<typeof Organization>;

type SeatWorkspace = Pick<Workspace,'seats'|'expiresAt'|'graceExpiresAt'|'cancelledAt'|'plan'|'version'|'seatAccessHoldFrom'|'seatAccessHoldUntil'>;
export function hasSeatRefundHold(org:SeatWorkspace, now=new Date()) {
  return !!(org.seatAccessHoldFrom && org.seatAccessHoldUntil && org.seatAccessHoldFrom<=now && org.seatAccessHoldUntil>now);
}
export function hasActivePaidSeatPeriod(org:SeatWorkspace, now=new Date()) {
  return !org.cancelledAt && !hasSeatRefundHold(org,now) && !!(org.expiresAt && org.expiresAt>now && org.seats>1);
}

export function effectiveSeats(org: SeatWorkspace, now = new Date()) {
  if(hasSeatRefundHold(org,now)) return 1;
  const active = !org.cancelledAt && ((org.expiresAt && org.expiresAt > now) ||
    (org.version === 2 && org.graceExpiresAt && org.graceExpiresAt > now));
  return active && Number.isSafeInteger(org.seats) && org.seats > 0 ? org.seats : 1;
}

export function capacityTierFromSeats(seats: number): Plan {
  return seats >= 10 ? 'growth' : seats >= 5 ? 'business' : seats >= 2 ? 'starter' : 'solo';
}

export function activeCapacityLimit(kind: 'posting'|'requirement', org?: SeatWorkspace|null, now=new Date()): number {
  const seats = org ? effectiveSeats(org, now) : 1;
  const tier = capacityTierFromSeats(seats);
  const prefix = 'ACTIVE_'+kind.toUpperCase()+'_LIMIT_';
  const override = org?.plan === 'seats_'+seats && seats > 1 ? process.env[prefix+'SEATS_'+seats] : undefined;
  return Number(override ?? process.env[prefix+tier.toUpperCase()] ?? activeLimits[tier][kind]);
}

export function accessFor(org: Workspace, userId: string, now = new Date(), unlimitedMembers = false) {
  if (String(org.owner) === userId) return {role:'owner',permissions:['recruit','assign','manage','finance','spend','transfer']};
  const activeMembers = org.members.filter(m=>m.active);
  const eligible = unlimitedMembers ? activeMembers : activeMembers.slice(0,effectiveSeats(org,now)-1);
  const member = eligible.find(m=>String(m.userId)===userId);
  if (!member) return null;
  const permissions: string[] = {
    administrator:['manage','assign','recruit','finance'], manager:['assign','recruit'],
    recruiter:['recruit'], finance:['finance']
  }[member.role];
  if (member.spend) permissions.push('spend');
  return {role:member.role,permissions};
}

export async function resolveOrganizationAccess(agencyId:string,userId:string) {
  if (![agencyId,userId].every(id=>Types.ObjectId.isValid(id))) return null;
  const user = await User.findOne({_id:userId,agencyId,status:'active',role:{$in:['agency_admin','recruiter']}}).select('role email').lean();
  if (!user) return null;
  const [org, agency] = await Promise.all([
    Organization.findOne({agencyId}),
    Agency.findById(agencyId).select('officialEmail productAccountType').lean(),
  ]);
  if (org) return accessFor(org, userId, new Date(), agency?.productAccountType === 'ai_chiefs_only');
  // Existing organizations retain their original primary administrator pending migration.
  const owner = user.role==='agency_admin' && agency?.officialEmail === user.email;
  if (owner) return {role:'owner',permissions:['manage','assign','finance','recruit','spend','transfer']};
  if (agency?.productAccountType === 'ai_chiefs_only') {
    const workEmp = await WorkEmployee.findOne({ agencyId, userId, status: 'active' }).select('portalRole').lean();
    if (workEmp) {
      const r = ['owner', 'admin', 'hr'].includes(workEmp.portalRole) ? 'administrator' : ['manager', 'lead'].includes(workEmp.portalRole) ? 'manager' : 'recruiter';
      return { role: r, permissions: [] };
    }
  }
  return null;
}

export function canAddSeat(org:Workspace, pending:number, now = new Date()){
  return org.members.filter(m=>m.active).length + 1 + pending < (org.expiresAt && org.expiresAt > now ? effectiveSeats(org,now) : 1);
}

// Caller must verify the immutable order and issue the base-only wallet lot in this same transaction.
export async function activateMembership(agencyId:string,plan:Plan,paymentId:string,session:ClientSession) {
  if (!session.inTransaction() || !paymentId || !Object.hasOwn(membershipPlans,plan) || plan==='solo')
    throw new Error('Valid paid plan and payment transaction required');
  const prior = await MembershipPeriod.findOne({paymentId}).session(session);
  if (prior) {
    if (String(prior.agencyId)!==agencyId || prior.plan!==plan) throw new Error('Membership payment scope mismatch');
    return false;
  }
  const org = await Organization.findOne({agencyId}).session(session);
  if (!org || org.review!=='verified') throw new Error('Verified workspace required');
  const now = new Date();
  const active = org.expiresAt && org.expiresAt > now;
  if (active && org.plan!==plan) throw new Error('Mid-period plan changes disabled');
  if (org.nextPlan && org.nextPlan!==plan) throw new Error('Scheduled renewal plan differs');
  const startsAt = active ? org.expiresAt! : now;
  const expiresAt = new Date(startsAt.getTime()+30*86400000);
  const terms = membershipPlans[plan];
  await MembershipPeriod.create([{agencyId,paymentId,plan,version:1,...terms,startsAt,expiresAt}],{session});
  Object.assign(org,{plan,version:1,seats:terms.seats,expiresAt,nextPlan:undefined});
  for(const member of org.members.filter(m=>m.active).slice(terms.seats-1)) member.active=false;
  await org.save({session});
  return true;
}

export interface SeatMembershipConfig {
  freeSeatsPerOrg: number;
  pricePerAdditionalSeatRupees: number;
  includedServicesPerPaidSeat: number;
  eligiblePackageTypes: string[];
  benefitValidityDays: number;
  benefitRollover: boolean;
  maxOrganizationSeats: number;
  billingIntervalDays: number;
  gracePeriodDays: number;
}

export async function getSeatMembershipConfig(): Promise<{ config: SeatMembershipConfig; gstRatePercent: number; enabled: boolean; paymentsPaused: boolean }> {
  const settings = await SystemSettings.findOne().select('gstRatePercent growthConfig.membership launchControls').lean<any>();
  const m = settings?.growthConfig?.membership;
  return {
    enabled: Boolean(m?.enabled),
    paymentsPaused: settings?.launchControls?.pauseNewPayments===true || settings?.launchControls?.recruitmentPaymentsEnabled===false,
    gstRatePercent: Number(settings?.gstRatePercent ?? 18),
    config: {
      freeSeatsPerOrg: Number(m?.freeSeatsPerOrg ?? 1),
      pricePerAdditionalSeatRupees: Number(m?.pricePerAdditionalSeatRupees ?? 449),
      includedServicesPerPaidSeat: Number(m?.includedServicesPerPaidSeat ?? 1),
      eligiblePackageTypes: Array.isArray(m?.eligiblePackageTypes) && m.eligiblePackageTypes.length > 0
        ? m.eligiblePackageTypes
        : ['profile_pkg_10', 'screening_50'],
      benefitValidityDays: Number(m?.benefitValidityDays ?? 30),
      benefitRollover: Boolean(m?.benefitRollover ?? false),
      maxOrganizationSeats: Number(m?.maxOrganizationSeats ?? 50),
      billingIntervalDays: Number(m?.billingIntervalDays ?? 30),
      gracePeriodDays: Number(m?.gracePeriodDays ?? 3),
    },
  };
}

export function calculateSeatMembershipPricing(
  totalSeats: number,
  config: SeatMembershipConfig,
  gstRatePercent = 18
) {
  const normalizedSeats = Math.max(1, Math.min(config.maxOrganizationSeats, Math.floor(totalSeats)));
  const paidSeats = Math.max(0, normalizedSeats - config.freeSeatsPerOrg);
  const includedServices = paidSeats * config.includedServicesPerPaidSeat;
  const basePriceRupees = paidSeats * config.pricePerAdditionalSeatRupees;
  const gstAmountRupees = Math.round(basePriceRupees * (gstRatePercent / 100) * 100) / 100;
  const totalPayableRupees = Math.round((basePriceRupees + gstAmountRupees) * 100) / 100;
  return {
    totalSeats: normalizedSeats,
    freeSeats: Math.min(normalizedSeats, config.freeSeatsPerOrg),
    paidSeats,
    includedServices,
    pricePerSeatRupees: config.pricePerAdditionalSeatRupees,
    basePriceRupees,
    gstRatePercent,
    gstAmountRupees,
    totalPayableRupees,
  };
}

export type SeatMembershipTerms = {
  version: 2;
  config: SeatMembershipConfig;
  gstRatePercent: number;
  totalSeats: number;
};

function validInteger(value: number, min: number, max: number) {
  return Number.isSafeInteger(value) && value>=min && value<=max;
}

// The order stores this snapshot so later pricing changes cannot modify a captured purchase.
export function buildSeatMembershipTerms(totalSeats:number, config:SeatMembershipConfig, gstRatePercent:number):SeatMembershipTerms {
  if (!validInteger(config.freeSeatsPerOrg,1,50) ||
      !validInteger(config.maxOrganizationSeats,config.freeSeatsPerOrg+1,1000) ||
      !validInteger(totalSeats,config.freeSeatsPerOrg+1,config.maxOrganizationSeats) ||
      !Number.isFinite(config.pricePerAdditionalSeatRupees) || config.pricePerAdditionalSeatRupees<=0 ||
      !validInteger(config.includedServicesPerPaidSeat,0,100) ||
      !validInteger(config.billingIntervalDays,1,366) ||
      !validInteger(config.benefitValidityDays,1,366) ||
      !validInteger(config.gracePeriodDays,0,30) ||
      typeof config.benefitRollover!=='boolean' || !Array.isArray(config.eligiblePackageTypes) ||
      config.eligiblePackageTypes.some(type=>!['profile_pkg_10','screening_50'].includes(type)) ||
      (config.includedServicesPerPaidSeat>0 && config.eligiblePackageTypes.length===0) ||
      !Number.isFinite(gstRatePercent) || gstRatePercent<0 || gstRatePercent>100) {
    throw Object.assign(new Error('Valid seat membership terms required.'),{statusCode:400});
  }
  return {version:2,totalSeats,gstRatePercent,config:{...config,eligiblePackageTypes:[...config.eligiblePackageTypes]}};
}

export function seatCountFromPlan(plan?: string) {
  if (!plan) return undefined;
  if (Object.hasOwn(membershipPlans,plan)) return membershipPlans[plan as Plan].seats;
  const match=/^seats_(\d+)$/.exec(plan);
  return match ? Number(match[1]) : undefined;
}

export function seatPurchaseBlockedReason(org:Workspace|null, totalSeats:number, now=new Date()):string|undefined {
  if (!teamsEnabled()) return 'Team membership is currently disabled.';
  if (!org || org.review!=='verified') return 'A verified organization is required before purchasing seats.';
  if(org.seatAccessHoldUntil && org.seatAccessHoldUntil>now) return 'A refunded membership period requires reconciliation. Contact support before purchasing additional seats.';
  if (org.expiresAt && org.expiresAt>now && !org.cancelledAt && org.seats!==totalSeats) {
    return 'Seat count changes are available after your current paid period ends. You may renew the current seat count now.';
  }
  if (org.nextPlan && seatCountFromPlan(org.nextPlan)!==totalSeats) {
    return 'Your scheduled seat count differs. Update the renewal selection first.';
  }
  return undefined;
}

export async function assertSeatMembershipPurchaseAllowed(agencyId:string,totalSeats:number) {
  const org=await Organization.findOne({agencyId});
  const reason=seatPurchaseBlockedReason(org,totalSeats);
  if (reason) throw Object.assign(new Error(reason),{statusCode:409});
}
/**
 * One verified payment purchases one full term. Early renewal grants a new
 * benefit allocation valid from the next term, not immediately or only on seat increments.
 */
export async function activateSeatMembership(
  agencyId:string,totalSeats:number,paymentId:string,session:ClientSession,terms:SeatMembershipTerms
) {
  if (!session.inTransaction() || !paymentId || !terms || terms.version!==2 || terms.totalSeats!==totalSeats) {
    throw new Error('Valid immutable payment transaction required');
  }
  const {config,gstRatePercent}=buildSeatMembershipTerms(totalSeats,terms.config,terms.gstRatePercent);
  const pricing=calculateSeatMembershipPricing(totalSeats,config,gstRatePercent);
  const prior=await MembershipPeriod.findOne({paymentId}).session(session);
  if(prior){
    if(String(prior.agencyId)!==agencyId || prior.plan!=='seats_'+totalSeats || prior.seats!==totalSeats)
      throw new Error('Membership payment scope mismatch');
    return {alreadyFulfilled:true,pricing};
  }
  const org=await Organization.findOne({agencyId}).session(session);
  if(!org || org.review!=='verified') throw new Error('Verified organization workspace required');
  const now=new Date();
  const activePeriod=!!(org.expiresAt && org.expiresAt>now && !org.cancelledAt);
  if(activePeriod && org.seats!==totalSeats) throw new Error('Paid seat count changed while order was pending; reconciliation required');
  if(org.nextPlan && seatCountFromPlan(org.nextPlan)!==totalSeats) throw new Error('Scheduled seat plan differs; reconciliation required');
  const startsAt=activePeriod ? org.expiresAt! : now;
  const expiresAt=new Date(startsAt.getTime()+config.billingIntervalDays*86400000);
  const graceExpiresAt=new Date(expiresAt.getTime()+config.gracePeriodDays*86400000);
  // A non-rollover grant never outlives the paid term. Even if rollover is configured,
  // future consumption still requires a current paid subscription (growth route).
  const benefitEnd=startsAt.getTime()+config.benefitValidityDays*86400000;
  const benefitExpiresAt=new Date(config.benefitRollover? benefitEnd : Math.min(benefitEnd,expiresAt.getTime()));
  const benefitsToIssue=pricing.includedServices;

  await MembershipPeriod.create([{agencyId,paymentId,plan:'seats_'+totalSeats,version:2,
    seats:totalSeats,paidSeats:pricing.paidSeats,maxPaidSeatsIssuedInPeriod:pricing.paidSeats,
    basePrice:pricing.basePriceRupees,startsAt,expiresAt,graceExpiresAt}],{session});
  Object.assign(org,{plan:'seats_'+totalSeats,version:2,seats:totalSeats,paidSeats:pricing.paidSeats,
    expiresAt,graceExpiresAt,cancelledAt:undefined,nextPlan:undefined});
  // Expired or downgraded seats remain disabled until explicitly restored by the owner.
  for(const member of org.members.filter(m=>m.active).slice(totalSeats-1)) member.active=false;
  await org.save({session});

  if(benefitsToIssue>0) await EntitlementLedgerService.grantEntitlement({
    productCode:'recruiter_membership_monthly_benefit',category:'membership_benefit',
    ownerType:'organization',ownerId:agencyId,organizationId:agencyId,
    purchaseRef:paymentId,grantIdempotencyKey:'membership_benefit:'+agencyId+':'+paymentId,
    entitlementType:'monthly_eligible_intelligence_service',quantity:benefitsToIssue,
    validFrom:startsAt,expiresAt:benefitExpiresAt,rolloverAllowed:config.benefitRollover,
    metadata:{totalSeats,paidSeats:pricing.paidSeats,eligiblePackageTypes:config.eligiblePackageTypes}
  },session);
  return {alreadyFulfilled:false,pricing,benefitsIssued:benefitsToIssue,startsAt,expiresAt};
}

export async function fulfillSeatMembershipPayment(payment: any, session:ClientSession) {
  const terms=payment.metadata?.seatMembershipTerms as SeatMembershipTerms|undefined;
  if(!terms || terms.version!==2 || !payment.agencyId || !payment.paymentId ||
      payment.status!=='paid' || payment.paymentMethod!=='razorpay' || payment.currency!=='INR' ||
      payment.metadata?.totalSeats!==terms.totalSeats) throw new Error('Valid immutable captured seat membership order required');
  const checked=buildSeatMembershipTerms(terms.totalSeats,terms.config,terms.gstRatePercent);
  const pricing=calculateSeatMembershipPricing(checked.totalSeats,checked.config,checked.gstRatePercent);
  if(payment.amountRupees!==pricing.basePriceRupees || payment.gstAmountRupees!==pricing.gstAmountRupees ||
      payment.totalAmountRupees!==pricing.totalPayableRupees) throw new Error('Captured seat membership pricing mismatch');
  return activateSeatMembership(String(payment.agencyId),checked.totalSeats,String(payment.paymentId),session,checked);
}

/** Reverse only a confirmed full seat subscription refund in the same financial transaction.
 * Reconcile a refunded latest term by restoring its previous paid term. A non-latest
 * refunded term creates a bounded access hold rather than accidentally granting unpaid seats.
 */
export async function revokeSeatMembershipAfterRefund(payment:any,session:ClientSession) {
  if(!session.inTransaction()||payment.itemType!=='seat_membership'||payment.status!=='refunded'||
    !payment.agencyId||!payment.paymentId||payment.paymentMethod!=='razorpay'||
    payment.currency!=='INR'||!Number.isFinite(payment.totalAmountRupees)||payment.totalAmountRupees<=0||
    Math.round(Number(payment.refundedAmountRupees)*100)!==Math.round(payment.totalAmountRupees*100))
    throw new Error('Verified full seat membership refund transaction required');
  const agencyId=String(payment.agencyId);
  const paymentId=String(payment.paymentId);
  const period=await MembershipPeriod.findOne({paymentId}).session(session);
  if(!period) return {reversed:false,reason:'No fulfilled seat membership period'};
  if(String(period.agencyId)!==agencyId||period.version!==2) throw new Error('Refund membership scope mismatch');
  if(period.cancelledAt) return {reversed:true,alreadyReversed:true};

  const now=new Date();
  const org=await Organization.findOne({agencyId}).session(session);
  if(!org) throw new Error('Organization not found for seat refund');
  const latest=await MembershipPeriod.findOne({agencyId,cancelledAt:null})
    .sort({expiresAt:-1,createdAt:-1}).session(session);
  period.cancelledAt=now;
  await period.save({session});
  await EntitlementLedgerService.reverseByPurchaseRef(paymentId,'Verified full seat membership refund','refunded',session);

  const matchedLatest=latest?._id.equals(period._id) && org.expiresAt?.getTime()===period.expiresAt?.getTime();
  if(matchedLatest){
    const prior=await MembershipPeriod.findOne({agencyId,cancelledAt:null,expiresAt:{$lte:period.startsAt}})
      .sort({expiresAt:-1}).session(session);
    if(prior){
      Object.assign(org,{plan:prior.plan??'solo',version:prior.version??1,seats:prior.seats??1,
        paidSeats:prior.paidSeats??Math.max(0,(prior.seats??1)-1),expiresAt:prior.expiresAt,
        graceExpiresAt:prior.graceExpiresAt,cancelledAt:undefined,nextPlan:undefined});
      for(const member of org.members.filter(m=>m.active).slice(Math.max(0,org.seats-1))) member.active=false;
    }else{
      Object.assign(org,{plan:'solo',version:2,seats:1,paidSeats:0,expiresAt:undefined,
        graceExpiresAt:undefined,cancelledAt:now,nextPlan:undefined});
    }
    await org.save({session});
    return {reversed:true,restoredPaymentId:prior?.paymentId};
  }

  if(period.expiresAt && period.expiresAt>now){
    // Keep other paid terms, but suspend extra seats only across the canceled
    // interval (plus any overlapping previously unresolved refund interval).
    const from=period.startsAt && period.startsAt>now ? period.startsAt : now;
    org.seatAccessHoldFrom=org.seatAccessHoldFrom && org.seatAccessHoldFrom<from ? org.seatAccessHoldFrom : from;
    org.seatAccessHoldUntil=org.seatAccessHoldUntil && org.seatAccessHoldUntil>period.expiresAt ? org.seatAccessHoldUntil : period.expiresAt;
    org.seatAccessHoldReason='Refunded non-latest membership period; verify period schedule';
    await org.save({session});
    return {reversed:true,manualReconciliationRequired:true};
  }
  return {reversed:true,historicalPeriod:true};
}
