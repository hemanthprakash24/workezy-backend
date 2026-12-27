import {Schema,model,Types} from 'mongoose';
import {OutcomeEvent} from '../models/RecruitmentPipeline.js';
import {User} from '../models/User.js';
import {Organization} from '../models/Organization.js';
import {AiCeoGoalPlan} from '../models/AiCeo.js';
import {AgencyInvoice} from '../models/AgencyIntelligence.js';

const reportSchema=new Schema({
  agencyId:{type:Schema.Types.ObjectId,required:true}, userId:{type:Schema.Types.ObjectId,required:true},
  day:{type:String,required:true}, contacts:Number, conversions:Number, blocker:String, response:String,
},{timestamps:true});
reportSchema.index({agencyId:1,userId:1,day:1},{unique:true});
const Report=model('AgencyDailyCheckin',reportSchema);
export const todayIST=()=>new Date(Date.now()+19800000).toISOString().slice(0,10);
const error=(message:string)=>Object.assign(new Error(message),{statusCode:400});
export async function roster(agencyId:string){
  const org=await Organization.findOne({agencyId}).lean();
  const users=await User.find({agencyId,status:'active',role:{$in:['agency_admin','recruiter']}}).select('fullName role').sort({_id:1}).lean();
  return users.flatMap(u=>{
    const id=String(u._id);
    const member=org?.members.find(m=>String(m.userId)===id && m.active);
    if(org && !member && String(org.owner)!==id) return [];
    return [{id,name:u.fullName,role:member?.role || u.role}];
  });
}

export async function validateTeam(agencyId:string,team:any[],days:number){
  if(!Number.isInteger(days)||days<1||days>366) throw error('Enter 1–366 remaining workdays.');
  if(!Array.isArray(team)||new Set(team.map(x=>x?.id)).size!==team.length) throw error('Invalid team assignment.');
  const members=await roster(agencyId);
  return team.map(x=>{
    if(!members.some(m=>m.id===x?.id)||!['recruiter','manager','sales','finance'].includes(x.role))
      throw error('Select an active employee and a valid goal role.');
    if(x.role==='sales' && (!Number.isInteger(x.contacts)||x.contacts<1||x.contacts>10000))
      throw error('Enter a daily contact goal for sales.');
    return {id:x.id,role:x.role,contacts:x.role==='sales'?x.contacts:0};
  });
}

export function remainingDays(approvedAt:Date,workdays:number,day=todayIST()){
  const date=new Date(approvedAt.getTime()+19800000);
  date.setUTCHours(0,0,0,0);
  let left=workdays;
  while(left>0 && date.toISOString().slice(0,10)<day){
    if(date.getUTCDay()%6!==0) left--;
    date.setUTCDate(date.getUTCDate()+1);
  }
  return left;
}

export async function dailyTeam(agencyId:string,onlyUser?:string){
  const plan=await AiCeoGoalPlan.findOne({agencyId,approvedByOwner:true}).lean();
  if(!plan?.team?.length) return [];
  const day=todayIST(), start=new Date(day+'T00:00:00+05:30');
  const members=await roster(agencyId);
  const team=plan.team.filter(x=>members.some(m=>m.id===x.id));
  const [events,logs,invoices]=await Promise.all([
    OutcomeEvent.find({agencyId,occurredAt:{$gte:start,$lte:new Date()},...(onlyUser?{changedBy:onlyUser}:{})})
      .select('changedBy semanticCategory candidateAssociationId requirementId').lean(),
    Report.find({agencyId,day,...(onlyUser?{userId:onlyUser}:{})}).lean(),
    AgencyInvoice.find({agencyId,status:{$ne:'reversed'},dueDate:{$lt:new Date()}}).select('invoicedAmountRupees collectedAmountRupees').lean(),
  ]);
  const overdue=invoices.filter(i=>Number(i.invoicedAmountRupees)>Number(i.collectedAmountRupees||0)).length;
  const workdays=plan.workdays||250;
  const elapsed=workdays-remainingDays(plan.approvedAt||plan.updatedAt,workdays,day);
  const weekday=new Date(day).getUTCDay()%6!==0 && elapsed<workdays;
  return team.filter(x=>!onlyUser||onlyUser===x.id).map(x=>{
    const peers=team.filter(p=>p.role===x.role);
    const position=peers.findIndex(p=>p.id===x.id);
    const share=(count:number)=>Math.floor((count+peers.length-1-position)/peers.length);
    const quota=(total:number)=>weekday?share(Math.ceil(total*(elapsed+1)/workdays))-share(Math.ceil(total*elapsed/workdays)):0;
    const log=logs.find(l=>String(l.userId)===x.id);
    const count=(stages:string[])=>new Set(events.filter(e=>String(e.changedBy)===x.id && stages.includes(e.semanticCategory))
      .map(e=>String(e.requirementId)+':'+e.candidateAssociationId)).size;
    const interviews=count(['interview_scheduled','interview_in_progress','interview_passed']);
    const offers=count(['offered','offer_accepted']);
    const placements=count(['joined']);
    const submissions=count(['submitted']);
    const [metric,target,actual]=x.role==='sales'?['new contacts',weekday?x.contacts:0,log?.contacts??0] as const:
      x.role==='finance'?['overdue invoices (team)',0,overdue] as const:
      x.role==='manager'?['offers',quota(plan.requiredOffers),offers] as const:
      ['interviews',quota(plan.requiredInterviews),interviews] as const;
    const gap=x.role==='finance'?actual:Math.max(0,target-actual);
    const suggestion=gap===0?'No outstanding target for today. Check upcoming follow-ups.':
      x.role==='sales'?'Review leads and record new conversations. Are you waiting for a client response?':
      x.role==='finance'?'Review due dates and record receipts. Is there a billing dispute?':
      x.role==='manager'?'Ask clients for feedback on completed interviews. Which decisions are pending?':
      submissions?'Follow up on submitted profiles. Is client feedback delaying interviews?':
      'Check sourcing and role requirements. Are salary or skill constraints limiting submissions?';
    return {id:x.id,name:members.find(m=>m.id===x.id)?.name,role:x.role,metric,target,actual,gap,suggestion,
      submissions,offers,interviews,placements,conversions:log?.conversions||0,blocker:log?.blocker,response:log?.response,day};
  });
}

export async function checkIn(agencyId:string,userId:string,input:any,ownerReply=false){
  if(!Types.ObjectId.isValid(userId)||!(await dailyTeam(agencyId,userId)).length) throw error('No active assignment.');
  const {contacts=0,conversions=0}=input;
  if(![contacts,conversions].every(n=>Number.isInteger(n)&&n>=0&&n<=10000)) throw error('Invalid activity count.');
  const text=String(input.message||'').trim().slice(0,600);
  if(!text) throw error('Enter a message.');
  await Report.findOneAndUpdate({agencyId,userId,day:todayIST()},
    {$set:ownerReply?{response:text}:{blocker:text,contacts,conversions}},{upsert:true});
}
