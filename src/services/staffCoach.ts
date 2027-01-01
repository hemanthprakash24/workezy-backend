import {OutcomeEvent,type SemanticCategory} from '../models/RecruitmentPipeline.js';
import {User} from '../models/User.js';
import {AiCeoDailyStandup as Report,AiCeoManagerAssignment as Task} from '../models/AiCeo.js';

const stages:Record<string,SemanticCategory>={
  'cvs submitted':'submitted','cv submissions':'submitted','submissions':'submitted',
  'interviews scheduled':'interview_scheduled','offers':'offered','placements':'joined','joinings':'joined'
};
const actions:Record<string,string>={
  recruitment:'Pick one role and confirm its three mandatory skills with your lead before the next shortlist.',
  bd_sales:'Choose two promising leads. Try a different opening and compare the responses with your mentor.',
  marketing:'Compare the channels that brought qualified enquiries and test one small change.',
  finance_cfo:'Review one overdue item and agree on a follow-up date with its owner.',
  tech_cto:'Break the largest blocker into a small testable step and ask for a peer review.',
  leadership:'Ask each direct report which decision would unblock them first.',
  operations:'Identify a repeated handoff delay and suggest one process improvement.'
};
export async function staffCoach(emp:any,day:string,metric:string,count:number,target:number){
  const agencyId=emp.agencyId, employeeId=emp._id;
  const stage=stages[metric.trim().toLowerCase()];
  const [person,recent,unfinished]=await Promise.all([
    User.findOne({agencyId,email:emp.email,status:'active',isVerified:true}).select('_id').lean(),
    Report.find({agencyId,employeeId,standupDate:{$lt:day}}).sort({standupDate:-1}).limit(3).lean(),
    Task.countDocuments({agencyId,assigneeEmployeeId:employeeId,assignedDate:day,status:{$ne:'completed'}})
  ]);
  let evidence='Self-reported. No matching activity counter is available.',mismatch=false;
  if(person&&stage){
    const start=new Date(day+'T00:00:00+05:30');
    const rows=await OutcomeEvent.find({agencyId,changedBy:person._id,semanticCategory:stage,
      occurredAt:{$gte:start,$lt:new Date(Math.min(Date.now()+1,start.getTime()+86400000))}}).select('candidateAssociationId requirementId').lean();
    const recorded=new Set(rows.map(r=>String(r.requirementId)+'/'+r.candidateAssociationId)).size;
    mismatch=count!==recorded;
    evidence='Recorded in Workezzy: '+recorded+' distinct candidate and role pairs. Reported: '+count+'. '+(mismatch?'Please reconcile any offline or unlogged work with your lead.':'Counts agree.');
  }
  const tip=count>=target?'Write down one technique that helped and share it with a teammate.':
    recent.length>=2&&recent.slice(0,2).every(r=>r.ceoEvaluation==='missed')?'Ask your manager for a coaching session to review workload, tools and priorities together.':
    unfinished>=3?'Ask your lead to rank the '+unfinished+' open assignments. Focus on the first one before switching.':
    actions[emp.department]||actions.operations;
  return {evidence,mismatch,tip};
}
