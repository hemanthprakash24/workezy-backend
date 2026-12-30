import {Schema,model} from 'mongoose';
import {AiCeoDailyStandup as Report,AiCeoEmployeeProfile as Staff,AiCeoManagerAssignment as Task} from '../models/AiCeo.js';
import {JobRequirement} from '../models/JobRequirement.js';
import {SystemSettings} from '../models/SystemSettings.js';
import {Agency} from '../models/Agency.js';
import {todayIST} from './teamGoals.js';

const id=Schema.Types.ObjectId;
const daySchema=new Schema({
  agencyId:{type:id,required:true},employeeId:{type:id,required:true},day:{type:String,required:true},
  target:Number,metric:String,department:String,managerId:id,
  events:[{taskId:id,title:String,at:Date,action:String,note:String}],
  reviewAt:Date, reminder:String
});
daySchema.index({agencyId:1,employeeId:1,day:1},{unique:true});
export const WorkDay=model('CompanyWorkDay',daySchema);
const fail=(message:string)=>Object.assign(new Error(message),{statusCode:400});
export function validateParent(rows:any[],self:string,parent?:string){
  const seen=new Set([self]);
  let cursor=parent;
  while(cursor){
    const member=rows.find(r=>String(r._id)===cursor);
    if(!member||seen.has(cursor))throw fail('Choose a valid manager outside this reporting chain.');
    seen.add(cursor);
    cursor=member.managerId?String(member.managerId):undefined;
  }
}
export const fields='fullName roleTitle responsibilities department managerId dailyTargetMetric dailyTargetCount';
export function dayKey(emp:any,day=todayIST()){
  return {agencyId:emp.agencyId,employeeId:emp._id,day};
}
function snapshot(emp:any){
  return {target:emp.dailyTargetCount,metric:emp.dailyTargetMetric,department:emp.department,managerId:emp.managerId};
}
export async function track(emp:any,body:any){
  const day=todayIST();
  const task=await Task.findOne({_id:body.taskId,agencyId:emp.agencyId,assigneeEmployeeId:emp._id,assignedDate:day});
  if(!task||!['start','pause','finish','update'].includes(body.kind))throw fail('Select an assignment for today.');
  const note=String(body.note||'').trim().slice(0,500);
  if(body.kind==='update'&&!note)throw fail('Enter a progress update.');
  const event={taskId:task._id,title:task.assignmentTitle,action:body.kind,note,at:new Date()};
  await WorkDay.updateOne(dayKey(emp,day),{$setOnInsert:snapshot(emp),$push:{events:event}},{upsert:true});
  if(body.kind!=='update'){
    if(body.kind==='start')await Task.updateMany({agencyId:emp.agencyId,assignedDate:day,assigneeEmployeeId:emp._id,status:'in_progress',_id:{$ne:task._id}},{$set:{status:'assigned'}});
    task.status=body.kind==='finish'?'completed':body.kind==='start'?'in_progress':'assigned';
    await task.save();
  }
}
export async function ensureDays(agencyId:string,employeeId?:string,now=new Date()){
  const local=new Date(now.getTime()+19800000),today=local.toISOString().slice(0,10);
  const staff=await Staff.find({agencyId,active:true,...(employeeId?{_id:employeeId}:{})}).select(fields+' agencyId createdAt').lean();
  const previous=new Date(local);previous.setUTCDate(previous.getUTCDate()-1);
  while(previous.getUTCDay()%6===0)previous.setUTCDate(previous.getUTCDate()-1);
  const ops:any[]=[];
  for(const emp of staff){
    for(const date of [previous,local]){
      const key=date.toISOString().slice(0,10);
      if((date.getUTCDay()%6===0&&key!==today)||new Date(emp.createdAt.getTime()+19800000).toISOString().slice(0,10)>key)continue;
      const cutoff=new Date(key+'T18:00:00+05:30');
      ops.push({updateOne:{filter:dayKey(emp,key),update:{$setOnInsert:snapshot(emp),...(now>=cutoff?{$set:{reviewAt:cutoff,reminder:'Daily report due. What did you complete and where do you need help?'}}:{})},upsert:true}});
    }
  }
  if(ops.length)await WorkDay.bulkWrite(ops);
}
export async function history(agencyId:string,employeeIds?:string[]){
  const scope=employeeIds?{employeeId:{$in:employeeIds}}:{};
  const since=new Date(Date.now()+19800000-31*86400000).toISOString().slice(0,10);
  const [days,reports,tasks]=await Promise.all([
    WorkDay.find({agencyId,...scope,day:{$gte:since}}).sort({day:-1}).lean(),
    Report.find({agencyId,...scope,standupDate:{$gte:since}}).lean(),
    Task.find({agencyId,...(employeeIds?{assigneeEmployeeId:{$in:employeeIds}}:{}),assignedDate:{$gte:since}}).lean()
  ]);
  const key=(e:any,d:string)=>String(e)+'/'+d;
  const byReport=new Map(reports.map(r=>[key(r.employeeId,r.standupDate),r]));
  const byTask=new Map<string,typeof tasks>();
  for(const task of tasks){
    const k=key(task.assigneeEmployeeId,task.assignedDate);
    if(!byTask.has(k))byTask.set(k,[]);
    byTask.get(k)!.push(task);
  }
  return days.map(d=>{
    const k=key(d.employeeId,d.day),report=byReport.get(k),work=byTask.get(k)||[];
    const activeTasks=work.filter(w=>w.status!=='completed');
    const switched=d.events.filter(e=>e.action==='start').length;
    const next=!report?(d.reviewAt?'Follow up on the missing daily report.':work.length?'Review progress against assigned work.':'Agree on priorities for today.'):
      report.ceoEvaluation==='missed'&&!report.closedAt?'Ask what blocked delivery and what help is needed.':
      report.ceoEvaluation==='missed'?'Review the response and agree on a recovery action.':
      activeTasks.length?'Acknowledge the result and confirm remaining handoffs.':'Acknowledge delivery and agree on tomorrow’s priorities.';
    return {...d,report,work,brief:work.length+' assigned, '+(work.length-activeTasks.length)+' completed, '+switched+' starts. '+next,state:report?(report.closedAt?'closed':'reply due'):d.reviewAt?'report overdue':'in progress'};
  });
}
export async function openRequirements(agencyId:string){
  return JobRequirement.find({agencyId,status:'active'}).select('title').sort({updatedAt:-1}).limit(200).lean();
}
export async function runCompanyClock(){
  if(!await SystemSettings.exists({'workezzy3.aiCeoEnabled':true}))return;
  for(const agencyId of await Staff.distinct('agencyId',{active:true})){
    const agency=await Agency.findById(agencyId).select('productAccountType aiCeoRental').lean();
    const rental=agency?.aiCeoRental;
    if(!agency || ((agency.productAccountType==='ai_chiefs_only'||rental?.standaloneOnly||rental?.paymentManaged)
      && (!rental?.enabled || (rental?.paymentManaged && !rental.expiresAt))) ||
      (rental?.enabled && rental.expiresAt && rental.expiresAt.getTime()<=Date.now()))continue;
    await ensureDays(String(agencyId));
  }
}
