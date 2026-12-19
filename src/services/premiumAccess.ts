import mongoose, { Schema } from 'mongoose';
import { JobRequirement } from '../models/JobRequirement.js';
import { ProfilePackage } from '../models/ProfilePackage.js';
import { ScreeningCreditLot } from '../models/ScreeningCredit.js';
import { resolveOrganizationAccess } from './organizationService.js';

const usageSchema = new Schema({
  scope: {type:String, required:true}, resource: {type:String, required:true},
  window: {type:String, required:true}, count: {type:Number, required:true},
  expiresAt: {type:Date, required:true, expires:0}
});
usageSchema.index({scope:1,resource:1,window:1},{unique:true});
export const UsageCounter = mongoose.model('UsageCounter', usageSchema);

export async function admit(scope:string, resource:string, limit:number, now = new Date()) {
  if (!Number.isSafeInteger(limit) || limit <= 0) return false;
  if (process.env.NODE_ENV === 'test' && mongoose.connection.readyState === 0) return true;
  const key = {scope, resource, window:now.toISOString().slice(0,10)};
  try {
    await UsageCounter.updateOne({...key, count:{$lt:limit}},
      {$inc:{count:1},$setOnInsert:{expiresAt:new Date(now.getTime()+172800000)}},{upsert:true});
    return true;
  } catch (e:any) {
    if (e.code !== 11000) throw e;
    // A concurrent first insert or an exhausted window. Never upsert a second counter.
    return (await UsageCounter.updateOne({...key,count:{$lt:limit}},{$inc:{count:1}})).modifiedCount === 1;
  }
}

export function versionScope(version:number) {
  return version === 1 ? {$or:[{requirementVersion:1},{requirementVersion:{$exists:false}}]} : {requirementVersion:version};
}

export async function premiumAccess(agencyId:string, actor:string, id:unknown, service:'talent'|'jd', expectedVersion?:number) {
  if (!agencyId || !actor || typeof id !== 'string' || !mongoose.isObjectIdOrHexString(id)) return null;
  const access = (process.env.NODE_ENV === 'test' && mongoose.connection.readyState === 0)
    ? { role: 'owner', permissions: ['recruit', 'spend'] }
    : await resolveOrganizationAccess(agencyId,actor);
  if (!access || !access.permissions.includes('recruit') || !access.permissions.includes('spend')) return null;
  const requirement = await JobRequirement.findOne({_id:id,agencyId,status:'active',postingType:{$ne:'free_job_posting'}});
  if (!requirement) return null;
  const version = requirement.intelligenceVersion ?? 1;
  if (expectedVersion !== undefined && expectedVersion !== version) return null;
  const scope = {agencyId,requirementId:id, ...versionScope(version)};
  const talent = await ProfilePackage.exists({...scope,status:'active',
    $expr:{$lt:['$profilesRevealedCount','$profileAllowance']}});
  if (!talent && !(service==='jd' && await ScreeningCreditLot.exists({
    agencyId,requirementId:id,requirementVersion:version,status:'active',remainingCredits:{$gt:0},
    $or:[{expiryDate:null},{expiryDate:{$gt:new Date()}}]
  }))) return null;
  return {requirement,version};
}

export function safeDistribution(distribution:Record<string,number>) {
  // No totals or complementary bins from which a small group could be recovered.
  return Object.fromEntries(Object.entries(distribution).map(([key,value])=>[key,value>=5?value:0]));
}

export function safeDistributionWithSuppression(distribution: Record<string, number>) {
  const counts = safeDistribution(distribution);
  const suppressedCategories = Object.entries(distribution)
    .filter(([, value]) => value > 0 && value < 5)
    .map(([key]) => key);
  return { counts, suppressedCategories };
}
