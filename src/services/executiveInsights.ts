import {AgencyCollection,AgencyInvoice,FeeAgreement} from '../models/AgencyIntelligence.js';
import {AiCeoEmployeeProfile,AiCeoGoalPlan,AiCeoManagerAssignment,AiCeoDailyStandup} from '../models/AiCeo.js';
import {CandidatePipelineState} from '../models/RecruitmentPipeline.js';
import {JobRequirement} from '../models/JobRequirement.js';
import {Client} from '../models/Client.js';
import {User} from '../models/User.js';

const iso=(v:Date)=>new Date(v.getTime()+19800000).toISOString().slice(0,10);
const amount=(n:number)=>Math.round(n*100)/100;
const key=(x:any)=>String(x.requirementId)+'/'+x.candidateAssociationId;
export async function executiveInsights(agencyId:string,now=new Date()){
  const today=iso(now),local=new Date(now.getTime()+19800000);
  const first=(offset:number)=>new Date(Date.UTC(local.getUTCFullYear(),local.getUTCMonth()+offset,1)-19800000);
  const start=first(0),prev=first(-1),next=first(1),end=first(2);
  const cutoff=new Date(Math.min(+start,+prev+(+now- +start)));
  const [staff,users,jobs,clients,items,invoices,receipts,agreements,plan,tasks,reports]=await Promise.all([
    AiCeoEmployeeProfile.find({agencyId,active:true}).select('userId email fullName managerId department monthlySalaryRupees').lean(),
    User.find({agencyId}).select('email').lean(),
    JobRequirement.find({agencyId}).select('title status clientId openingsCount').lean(),
    Client.find({agencyId}).select('clientName').lean(),
    CandidatePipelineState.find({agencyId}).select('requirementId candidateAssociationId assignedRecruiterId semanticCategory updatedAt').lean(),
    AgencyInvoice.find({agencyId,status:{$ne:'reversed'}}).select('candidateAssociationId requirementId clientId invoiceNumber invoicedAmountRupees collectedAmountRupees status dueDate expectedPaymentDate').lean(),
    AgencyCollection.find({agencyId,collectedAt:{$gte:first(-3),$lte:now}}).select('invoiceId collectedAt amountRupees').lean(),
    FeeAgreement.find({agencyId,isActive:true}).select('clientId requirementId feeType fixedAmountRupees').sort({_id:-1}).lean(),
    AiCeoGoalPlan.findOne({agencyId,approvedByOwner:true}).lean(),
    AiCeoManagerAssignment.find({agencyId,assignedDate:{$gte:iso(prev),$lt:iso(start)}}).select('requirementId assigneeEmployeeId').lean(),
    AiCeoDailyStandup.find({agencyId,standupDate:today}).select('employeeId ceoEvaluation closedAt').lean()
  ]);
  const byJob=new Map(jobs.map(j=>[String(j._id),j]));
  const byInvoice=new Map(invoices.map(i=>[String(i._id),i]));
  const clientNames=new Map(clients.map(c=>[String(c._id),c.clientName]));
  const byPair=new Map(items.map(p=>[key(p),p]));
  const emails=new Map(users.map(u=>[u.email.toLowerCase(),String(u._id)]));
  const people=staff.map(e=>({id:String(e._id),name:e.fullName,team:e.department,manager:String(e.managerId||''),salary:e.monthlySalaryRupees||0,received:0}));
  const byEmployee=new Map(people.map(p=>[p.id,p]));
  const byUser=new Map(staff.map((s,i)=>[s.userId?String(s.userId):emails.get(s.email.toLowerCase()),people[i]]));
  const accounts=new Map<string,{name:string,received:number,current:number,prior:number,effort:number,cost:number}>();
  function account(id:unknown){
    const k=String(id||'');
    if(!accounts.has(k))accounts.set(k,{name:clientNames.get(k)||'Unassigned client',received:0,current:0,prior:0,effort:0,cost:0});
    return accounts.get(k)!;
  }
  const periods=[0,0,0];let current=0,prior=0,unattributed=0;
  for(const r of receipts){
    const inv=byInvoice.get(String(r.invoiceId));if(!inv)continue;
    const a=account(inv.clientId||byJob.get(String(inv.requirementId))?.clientId);
    const n=r.amountRupees;
    if(r.collectedAt>=start){a.current+=n;current+=n;continue;}
    periods[r.collectedAt>=prev?2:r.collectedAt>=first(-2)?1:0]+=n;
    if(r.collectedAt<prev)continue;
    if(r.collectedAt<cutoff){a.prior+=n;prior+=n;}
    a.received+=n;
    const owner=byPair.get(key(inv))?.assignedRecruiterId;
    const person=owner&&byUser.get(String(owner));
    if(person)person.received+=n;else unattributed+=n;
  }
  const counts=new Map<string,number>();
  for(const t of tasks){const id=String(t.assigneeEmployeeId);counts.set(id,(counts.get(id)||0)+1);}
  let uncosted=0;
  for(const t of tasks){
    const person=byEmployee.get(String(t.assigneeEmployeeId));
    const a=account(byJob.get(String(t.requirementId))?.clientId);
    a.effort++;
    if(person?.salary)a.cost+=person.salary/counts.get(person.id)!;else uncosted++;
  }
  const teams=new Map<string,{name:string,received:number,salary:number,headcount:number}>();
  for(const p of people){
    const lead=byEmployee.get(p.manager);
    const id=lead?.id||p.team;
    const t=teams.get(id)||{name:lead?lead.name+' · direct reports':p.team+' · direct to director',received:0,salary:0,headcount:0};
    t.received+=p.received;t.salary+=p.salary;t.headcount++;teams.set(id,t);
  }
  const rank=(rows:{name:string,received:number,salary:number}[])=>rows.map(p=>({name:p.name,received:amount(p.received),salary:p.salary,net:amount(p.received-p.salary)})).sort((a,b)=>b.net-a.net);
  const payroll=people.reduce((v,p)=>v+p.salary,0);
  const outstanding=invoices.flatMap(inv=>{
    const balance=amount(inv.invoicedAmountRupees-inv.collectedAmountRupees);
    if(balance<=0||!['invoiced','partially_collected'].includes(inv.status))return [];
    const due=inv.dueDate&&iso(inv.dueDate);
    const expected=inv.expectedPaymentDate||inv.dueDate;
    return [{number:inv.invoiceNumber,client:account(inv.clientId||byJob.get(String(inv.requirementId))?.clientId).name,
      balance,due,days:due?Math.floor((Date.parse(today)-Date.parse(due))/86400000):0,
      nextMonth:!!expected&&expected>=next&&expected<end}];
  });
  const overdue=outstanding.filter(o=>o.days>0).sort((a,b)=>b.days-a.days||b.balance-a.balance);
  const expected=amount(outstanding.filter(o=>o.nextMonth).reduce((n,o)=>n+o.balance,0));
  const forecast=periods.some(n=>n>0)?amount(periods.reduce((a,b)=>a+b,0)/3):null;
  const losses=new Map<string,number>(),pool=new Map<string,{joined:number,active:number}>();
  for(const item of items){
    const stage=item.semanticCategory,id=String(item.requirementId);
    const group=pool.get(id)||{joined:0,active:0};
    if(stage==='joined')group.joined++;
    else if(['withdrawn','offer_declined','rejected'].includes(stage)){
      const bucket=(byJob.get(id)?.title||'Unknown role')+' · '+stage.replace('_',' ');
      losses.set(bucket,(losses.get(bucket)||0)+1);
    }else if(stage!=='on_hold')group.active++;
    pool.set(id,group);
  }
  const priority=jobs.filter(j=>j.status==='active').map(j=>{
    const group=pool.get(String(j._id))||{joined:0,active:0};
    const slots=Math.max(0,(j.openingsCount||1)-group.joined);
    const deal=agreements.find(a=>String(a.requirementId)===String(j._id))||
      agreements.find(a=>!a.requirementId&&j.clientId&&String(a.clientId)===String(j.clientId));
    const fixed=deal?.feeType==='fixed'?deal.fixedAmountRupees:undefined;
    const fee=fixed||plan?.averageFeePerPlacementRupees||null;
    return {title:j.title,slots,active:group.active,fee,basis:fixed?'Fixed fee':fee?'Plan average':'No fee',potential:fee?amount(slots*fee):null};
  }).filter(j=>j.slots>0).sort((a,b)=>(b.potential||0)-(a.potential||0)||b.active-a.active);
  const accountsList=[...accounts.values()];
  const missing=people.filter(p=>!reports.some(r=>String(r.employeeId)===p.id)).length;
  return {today,period:iso(prev).slice(0,7),nextMonth:iso(next).slice(0,7),current:amount(current),prior:amount(prior),
    changes:accountsList.map(a=>({name:a.name,delta:amount(a.current-a.prior)})).filter(x=>x.delta).sort((a,b)=>a.delta-b.delta),
    people:rank(people),teams:rank([...teams.values()]),unattributed:amount(unattributed),uncosted,missingSalaries:people.filter(p=>!p.salary).length,
    clients:accountsList.filter(a=>a.effort||a.received).map(a=>({name:a.name,received:amount(a.received),cost:amount(a.cost),effort:a.effort,net:amount(a.received-a.cost)})).sort((a,b)=>a.net-b.net),
    payroll,expected,forecast,periods,overdue,priority,losses:[...losses].map(([name,count])=>({name,count})).sort((a,b)=>b.count-a.count),
    missing,questions:reports.filter(r=>!r.closedAt&&['missed','review'].includes(r.ceoEvaluation)).length,
    averageFee:plan?.averageFeePerPlacementRupees||0};
}
