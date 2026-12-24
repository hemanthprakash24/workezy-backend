import mongoose, { ClientSession, Types } from 'mongoose';
import { JobRequirement } from '../models/JobRequirement.js';
import { Organization, MembershipPeriod } from '../models/Organization.js';
import { Agency } from '../models/Agency.js';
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
    const plan=org && effectiveSeats(org)>1 ? org.plan as Plan : 'solo';
    const key='ACTIVE_'+kind.toUpperCase()+'_LIMIT_'+plan.toUpperCase();
    const limit=Number(process.env[key]??activeLimits[plan][kind]);
    const postingType=kind==='posting'?'free_job_posting':{$ne:'free_job_posting'};
    const count=await JobRequirement.countDocuments({agencyId,status:'active',postingType}).session(session);
    if(!Number.isSafeInteger(limit) || count>=limit)
      throw Object.assign(new Error('Active capacity reached. Close an existing job before creating another.'),{statusCode:429});
    const [job]=await JobRequirement.create([{...data,agencyId,postingType:kind==='posting'?'free_job_posting':'requirement'}],{session});
    return job;
  });
}
export type Workspace = InstanceType<typeof Organization>;

export function effectiveSeats(org: Pick<Workspace,'seats'|'expiresAt'>, now = new Date()) {
  return org.expiresAt && org.expiresAt > now ? org.seats : 1;
}

export function accessFor(org: Workspace, userId: string, now = new Date()) {
  if (String(org.owner) === userId) return {role:'owner',permissions:['recruit','assign','manage','finance','spend','transfer']};
  const member = org.members.filter(m=>m.active).slice(0,effectiveSeats(org,now)-1).find(m=>String(m.userId)===userId);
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
  const org = await Organization.findOne({agencyId});
  if (org) return accessFor(org,userId);
  // Existing organizations retain their original primary administrator pending migration.
  const owner = user.role==='agency_admin' && await Agency.exists({_id:agencyId,officialEmail:user.email});
  return owner ? {role:'owner',permissions:['manage','assign','finance','recruit','spend','transfer']} : null;
}

export function canAddSeat(org:Workspace, pending:number, now = new Date()){
  return org.members.filter(m=>m.active).length + 1 + pending < effectiveSeats(org,now);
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

export async function getSeatMembershipConfig(): Promise<{ config: SeatMembershipConfig; gstRatePercent: number; enabled: boolean }> {
  const settings = await SystemSettings.findOne().select('gstRatePercent growthConfig.membership').lean<any>();
  const m = settings?.growthConfig?.membership;
  return {
    enabled: Boolean(m?.enabled),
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

/**
 * Activate or renew seat-based recruiter membership and atomically issue monthly
 * pooled intelligence benefits into EntitlementLedger (idempotent per paymentId).
 * Removing and re-adding the same paid seat within an active billing period
 * never issues duplicate full monthly benefits because maxPaidSeatsIssuedInPeriod
 * tracks the high-water mark for that period.
 */
export async function activateSeatMembership(
  agencyId: string,
  totalSeats: number,
  paymentId: string,
  session: ClientSession
) {
  if (!session.inTransaction() || !paymentId) {
    throw new Error('Valid payment transaction required');
  }
  const { config } = await getSeatMembershipConfig();
  const pricing = calculateSeatMembershipPricing(totalSeats, config);
  if (pricing.paidSeats < 1) {
    throw new Error('At least 1 paid seat is required for paid membership activation');
  }

  const prior = await MembershipPeriod.findOne({ paymentId }).session(session);
  if (prior) {
    if (String(prior.agencyId) !== agencyId) throw new Error('Membership payment scope mismatch');
    return { alreadyFulfilled: true, pricing };
  }

  const org = await Organization.findOne({ agencyId }).session(session);
  if (!org) throw new Error('Organization workspace not found');

  const now = new Date();
  const activePeriod = org.expiresAt && org.expiresAt > now;
  const startsAt = activePeriod ? org.expiresAt! : now;
  const expiresAt = new Date(startsAt.getTime() + config.billingIntervalDays * 86400000);
  const graceExpiresAt = new Date(expiresAt.getTime() + config.gracePeriodDays * 86400000);
  const benefitExpiresAt = new Date(now.getTime() + config.benefitValidityDays * 86400000);

  // Anti-abuse high-water mark if extending seats inside an active period vs new renewal
  const existingPeriod = activePeriod
    ? await MembershipPeriod.findOne({ agencyId, expiresAt: org.expiresAt }).session(session)
    : null;
  const priorIssued = existingPeriod?.maxPaidSeatsIssuedInPeriod ?? 0;
  const incrementalPaidSeats = activePeriod
    ? Math.max(0, pricing.paidSeats - priorIssued)
    : pricing.paidSeats;
  const benefitsToIssue = incrementalPaidSeats * config.includedServicesPerPaidSeat;

  await MembershipPeriod.create(
    [
      {
        agencyId,
        paymentId,
        plan: `seats_${pricing.totalSeats}`,
        version: 2,
        seats: pricing.totalSeats,
        paidSeats: pricing.paidSeats,
        maxPaidSeatsIssuedInPeriod: Math.max(priorIssued, pricing.paidSeats),
        basePrice: pricing.basePriceRupees,
        startsAt,
        expiresAt,
        graceExpiresAt,
      },
    ],
    { session }
  );

  Object.assign(org, {
    plan: `seats_${pricing.totalSeats}`,
    version: 2,
    seats: pricing.totalSeats,
    paidSeats: pricing.paidSeats,
    expiresAt,
    graceExpiresAt,
    cancelledAt: undefined,
    nextPlan: undefined,
  });
  await org.save({ session });

  if (benefitsToIssue > 0) {
    await EntitlementLedgerService.grantEntitlement(
      {
        productCode: 'recruiter_membership_monthly_benefit',
        category: 'membership_benefit',
        ownerType: 'organization',
        ownerId: agencyId,
        organizationId: agencyId,
        purchaseRef: paymentId,
        grantIdempotencyKey: `membership_benefit:${agencyId}:${paymentId}`,
        entitlementType: 'monthly_eligible_intelligence_service',
        quantity: benefitsToIssue,
        validFrom: now,
        expiresAt: benefitExpiresAt,
        rolloverAllowed: config.benefitRollover,
        metadata: {
          totalSeats: pricing.totalSeats,
          paidSeats: pricing.paidSeats,
          eligiblePackageTypes: config.eligiblePackageTypes,
        },
      },
      session
    );
  }

  return { alreadyFulfilled: false, pricing, benefitsIssued: benefitsToIssue, expiresAt };
}
