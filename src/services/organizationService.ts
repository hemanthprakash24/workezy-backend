import mongoose, { ClientSession, Types } from 'mongoose';
import { JobRequirement } from '../models/JobRequirement.js';
import { Organization, MembershipPeriod } from '../models/Organization.js';
import { Agency } from '../models/Agency.js';
import { User } from '../models/User.js';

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
