import mongoose, {Schema} from 'mongoose';
import { ScreeningCreditLot, ScreeningCreditReservation } from '../models/ScreeningCredit.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { JobApplication } from '../models/JobApplication.js';
import { Candidate } from '../models/Candidate.js';
import { PrivateAgencyCandidate } from '../models/PrivateAgencyCandidate.js';
import { MatchingEngine } from './matchingEngine.js';
import { financialTransaction } from './financialTransaction.js';

const scope = {
  agencyId:{type:Schema.Types.ObjectId, required:true},
  requirementId:{type:Schema.Types.ObjectId, required:true},
  requirementVersion:{type:Number,required:true},
  source:{type:String,required:true,enum:['private_cv','external_app','inbound_email']},
};
const runSchema = new Schema({
  ...scope,lotId:{type:Schema.Types.ObjectId,required:true,unique:true},
  results:[{_id:false, candidateId:{type:Schema.Types.ObjectId,required:true},overallScore:Number,
    mandatoryPassed:Boolean,scoreCategory:String,skillMatches:Schema.Types.Mixed}],
}, {timestamps:true});
const grantSchema = new Schema({
  ...scope, runId:{type:Schema.Types.ObjectId,required:true}, candidateId:{type:Schema.Types.ObjectId,required:true},
  actor:{type:Schema.Types.ObjectId,required:true},requestId:{type:String,required:true}
},{timestamps:true});
grantSchema.index({agencyId:1,requirementId:1,requirementVersion:1,source:1,candidateId:1},{unique:true});
export const ProcessingRun = mongoose.model('ProcessingRun',runSchema);
export const ResultGrant = mongoose.model('ResultGrant',grantSchema);
const requestSchema = new Schema({...scope,requestId:String,count:Number,actor:Schema.Types.ObjectId},{timestamps:true});
requestSchema.index({agencyId:1,requestId:1},{unique:true});
const UnlockRequest = mongoose.model('UnlockRequest',requestSchema);

// Only a committed processing credit can introduce a subject into a run.
// A run is bound to one paid lot. Repeated reads and add-ons never re-evaluate it.
export async function recordResult(key:string, candidateId:string, evaluation?:any) {
  const receipt = await ScreeningCreditReservation.findOne({idempotencyKey:key,status:'consumed',targetId:candidateId});
  if (!receipt) throw new Error('Missing processing receipt');
  const lot = await ScreeningCreditLot.findOne({_id:receipt.lotId,agencyId:receipt.agencyId});
  if (!lot) throw new Error('Missing processing lot');
  if (!lot.requirementId) return; // Legacy extraction-only lot.
  const {agencyId,requirementId,requirementVersion,scopeSource:source} = lot;
  const job = await JobRequirement.findOne({_id:requirementId,agencyId});
  if (!job || (job.intelligenceVersion ?? 1)!==requirementVersion || source!==receipt.purpose)
    throw new Error('Invalid processing scope');
  if (source !== 'external_app') {
    const person = await PrivateAgencyCandidate.findOne({_id:candidateId,agencyId}).lean();
    if (!person) throw new Error('Missing private record');
    const rules = await JobRequirementSkill.find({requirementId}).lean();
    evaluation = MatchingEngine.evaluateCandidateInMemory(job as any, person as any,rules as any,person.skills as any,person.projects as any);
  }
  const {overallScore,mandatoryPassed,scoreCategory,skillMatches} = evaluation;
  await ProcessingRun.updateOne({lotId:lot._id},
    {$setOnInsert:{agencyId,requirementId,requirementVersion,source}}, {upsert:true});
  await ProcessingRun.updateOne({lotId:lot._id,'results.candidateId':{$ne:candidateId}},
    {$push:{results:{candidateId,overallScore,mandatoryPassed,scoreCategory,skillMatches}}});
}

type Request = {agencyId:string;requirementId:string;requirementVersion:number;source:'private_cv'|'external_app'|'inbound_email';actor:string;requestId:string;count:number};
export async function screeningResults(input:Request) {
  const {actor,count,requestId,...key} = input;
  if (!Number.isSafeInteger(count) || count<0 || count>100 || (count && !/^[a-z0-9-]{16,80}$/i.test(requestId)))
    throw new Error('Invalid result request');
  return financialTransaction(async()=>{
    const runs = await ProcessingRun.find(key).sort({createdAt:1}).lean();
    const granted = new Set((await ResultGrant.find(key).distinct('candidateId')).map(String));
    const lots = await ScreeningCreditLot.find({agencyId:key.agencyId,requirementId:key.requirementId,
      scopeSource:key.source,requirementVersion:key.requirementVersion,_id:{$in:runs.map(r=>r.lotId)},
      resultExpiresAt:{$gt:new Date()},status:{$ne:'expired'}}).sort({createdAt:1});
    const eligible = runs.flatMap(run=>run.results.filter(r=>r.mandatoryPassed).map(result=>({run,result})))
      .sort((a,b)=>(b.result.overallScore??0)-(a.result.overallScore??0));
    const ids = eligible.map(x=>x.result.candidateId);
    let visible:Set<string>;
    if (key.source==='external_app') {
      const applicants = await JobApplication.find({requirementId:key.requirementId,candidateId:{$in:ids},
        applicationConsentScope:{$in:['public_to_agencies','requirement_only']}}).distinct('candidateId');
      visible = new Set((await Candidate.find({_id:{$in:applicants},'consent.allowResumeSharing':true}).distinct('_id')).map(String));
    } else {
      visible = new Set((await PrivateAgencyCandidate.find({agencyId:key.agencyId,_id:{$in:ids}}).distinct('_id')).map(String));
    }
    const unique = new Map<string,typeof eligible[number]>();
    for (const e of eligible) {
      const id = String(e.result.candidateId);
      if (visible.has(id) && !unique.has(id)) unique.set(id,e);
    }
    if (count) {
      const prior = await UnlockRequest.findOne({agencyId:key.agencyId,requestId});
      if (prior && (prior.count!==count || String(prior.actor)!==actor || String(prior.requirementId)!==key.requirementId ||
          prior.source!==key.source || prior.requirementVersion!==key.requirementVersion)) throw new Error('Conflicting request');
      if (!prior) {
        await UnlockRequest.create(input);
        let left = count;
        for (const [id,{run}] of unique) {
          if (!left) break;
          const lot = lots.find(l=>String(l._id)===String(run.lotId));
          if (granted.has(id) || !lot?.remainingResults) continue;
          lot.remainingResults--;
          await ResultGrant.create({...key,actor,requestId,runId:run._id,candidateId:id});
          granted.add(id);
          left--;
        }
        for (const lot of lots) if (lot.isModified('remainingResults')) await lot.save();
      }
    }
    return {
      qualifying: unique.size >= 5 ? unique.size : null,
      suppressed: unique.size > 0 && unique.size < 5,
      remaining: lots.reduce((n, l) => n + (l.remainingResults ?? 0), 0),
      results: [...unique.entries()].filter(([id]) => granted.has(id)).map(([, e]) => e.result),
    };
  });
}
