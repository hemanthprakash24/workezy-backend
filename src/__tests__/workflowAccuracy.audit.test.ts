import {it,expect} from 'vitest';
import mongoose from 'mongoose';
import {isolatedDatabase} from './isolatedDatabase.js';
import {AiCeoService} from '../services/aiCeoService.js';
import {CareerAgentService} from '../services/careerAgentService.js';
import {SystemSettings} from '../models/SystemSettings.js';
import {Candidate} from '../models/Candidate.js';
import {JobRequirement} from '../models/JobRequirement.js';
import {JobApplication} from '../models/JobApplication.js';
import {CandidatePipelineState} from '../models/RecruitmentPipeline.js';
import {JDIntelligenceService} from '../services/jdIntelligence.js';
import {ResumeParserService} from '../services/resumeParser.js';
import {MatchingEngine} from '../services/matchingEngine.js';
import {MATCH_RULES,EVIDENCE_STRENGTH} from '../config/constants.js';
import {User} from '../models/User.js';
import {AgencyInvoice,AgencyCollection} from '../models/AgencyIntelligence.js';
import {checkIn,dailyTeam,remainingDays} from '../services/teamGoals.js';
import JSZip from 'jszip';

async function doc(lines:string[]){
 const z=new JSZip();
 z.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+lines.map(t=>'<w:p><w:r><w:t>'+t+'</w:t></w:r></w:p>').join('')+'</w:body></w:document>');
 const bytes=await z.generateAsync({type:'nodebuffer'});
 return ResumeParserService.extractRawText(bytes,'application/vnd.openxmlformats-officedocument.wordprocessingml.document','sample.docx');
}
it('compare goal, pipeline, application, matching and DOCX outputs',async({onTestFinished})=>{
 await mongoose.connect(isolatedDatabase('audit'));
 onTestFinished(async()=>{await mongoose.disconnect()});
 await SystemSettings.create({workezzy3:{aiCeoEnabled:true,careerAgentEnabled:true}});
 const oid=()=>new mongoose.Types.ObjectId();
 const agencyId=oid(),userId=oid(),aid=String(agencyId);
 const job=await JobRequirement.create({agencyId,createdById:oid(),title:'Java Developer',description:'Java Developer with Spring Boot',status:'active'});
 const staff=oid(),id=String(staff);
 await User.collection.insertOne({_id:staff,agencyId,status:'active',role:'recruiter',fullName:'Test Sales'} as any);
 const plan=await AiCeoService.upsertGoalPlan(aid,{team:[{id,role:"sales",contacts:10}],annualRevenueTargetRupees:12000000,achievedRevenueRupees:2000000,averageFeePerPlacementRupees:100000,offerToPlacementRatePercent:50,interviewToOfferRatePercent:35,approve:true});
 await checkIn(aid,id,{message:'Awaiting feedback',contacts:4,conversions:1});
 await checkIn(aid,id,{message:'Follow up tomorrow'},true);
 await AiCeoService.upsertGoalPlan(aid,{annualRevenueTargetRupees:1000,averageFeePerPlacementRupees:100,offerToPlacementRatePercent:50,interviewToOfferRatePercent:35,approve:false});
 expect((await dailyTeam(aid,id))[0]).toMatchObject({actual:4,blocker:'Awaiting feedback',response:'Follow up tomorrow'});
 expect(await dailyTeam(aid,String(oid()))).toEqual([]);
 await expect(checkIn(String(oid()),id,{message:'Other agency'})).rejects.toThrow();
 console.log('AUDIT goals',plan.requiredPlacements,plan.requiredOffers,plan.requiredInterviews);
 await CandidatePipelineState.create({agencyId,requirementId:job._id,candidateAssociationId:'test-1',sourceType:'talent_search',currentStatusCode:'offer_accepted',semanticCategory:'offer_accepted',assignedRecruiterId:oid()});
 const invoiceId=oid();
 await AgencyInvoice.collection.insertOne({_id:invoiceId,agencyId,status:'collected'} as any);
 await AgencyCollection.create({agencyId,invoiceId,recordedBy:staff,paymentReference:'sample',amountRupees:50000});
 expect(remainingDays(new Date('2026-01-02T14:00:00Z'),10,'2026-01-05')).toBe(9);
 const dashboard=await AiCeoService.getDashboard(aid);
 expect(dashboard.progress).toMatchObject({received:50000,gap:9950000});
 expect(dashboard.joiningRisks).toHaveLength(1);
 expect([plan.requiredOffers,plan.requiredInterviews]).toEqual([200,572]);
 console.log('AUDIT offer',dashboard.joiningRisks.length,'tasks',dashboard.dailyTasks.map(x=>x.title));
 const cand=await Candidate.create({userId,email:'sample@example.com',fullName:'Sample Candidate'});
 const cid=String(cand._id);
 await CareerAgentService.updateProfile(cid,String(userId),{targetRole:'Java'});
 expect((await CareerAgentService.getDashboard(cid,String(userId))).recommendations[0].title).toBe(job.title);
 const queued=await CareerAgentService.queueApplication(cid,String(userId),String(job._id));
 await JobRequirement.updateOne({_id:job._id},{isPublic:false});
 await expect(CareerAgentService.approveQueuedApplication(cid,String(queued._id))).rejects.toThrow();
 expect(await JobApplication.countDocuments({candidateId:cid})).toBe(0);
 await JobRequirement.updateOne({_id:job._id},{isPublic:true});
 await expect(CareerAgentService.approveQueuedApplication(cid,String(queued._id))).rejects.toMatchObject({code:'PROFILE_CONFIRMATION_REQUIRED',statusCode:409});
 expect(await JobApplication.countDocuments({candidateId:cid})).toBe(0);
 await Candidate.updateOne({_id:cand._id},{$set:{isProfileConfirmed:true}});
 const approved=await CareerAgentService.approveQueuedApplication(cid,String(queued._id));
 expect(approved.status).toBe('submitted');
 expect(await JobApplication.countDocuments({requirementId:job._id,candidateId:cid})).toBe(1);
 await expect(CareerAgentService.approveQueuedApplication(cid,String(queued._id))).rejects.toThrow();
 console.log('AUDIT application',approved.status,'received',await JobApplication.countDocuments({requirementId:job._id}));
 for(const category of ['current_project','previous_project','absent']){
 const match=MatchingEngine.evaluateCandidateInMemory({title:'Java Developer',minExperienceYears:3,maxExperienceYears:7,location:'Pune'} as any,{totalExperienceYears:5,currentCity:'Pune'} as any,[{skillName:'Java',normalizedSkillName:'java',weight:10,matchRule:MATCH_RULES.MANDATORY_CURRENT_PROJECT}] as any,category==='absent'?[]:[{skillName:'Java',normalizedSkillName:'java',category,yearsExperience:4,evidenceStrength:EVIDENCE_STRENGTH.STRONG,responsibilityEvidence:['Built Java APIs.']}] as any,[]);
 console.log('AUDIT match',category,match.mandatoryPassed,match.scoreCategory);
 expect(match.mandatoryPassed).toBe(category==='current_project');
 }
 const jd=await doc(['Java Developer','Location: Pune','Experience: 4 to 7 years','Mandatory skills: Java, Spring Boot, PostgreSQL','Preferred skills: Docker, Kubernetes']);
 const j=await JDIntelligenceService.analyzeJobDescription('Java Developer',jd,{preserveManualTitle:true});
 expect(j.extractedSkills.filter(s=>s.matchRule.startsWith('mandatory')).map(s=>s.skillName).sort()).toEqual(['Java','PostgreSQL','Spring Boot']);
 console.log('AUDIT JD',JSON.stringify([j.providerUsed,j.location,j.minExperienceYears,j.maxExperienceYears,j.extractedSkills.map((s:any)=>[s.skillName,s.matchRule,s.priority])]));
 const text=await doc(['Priya Rao','priya.rao@example.com','+91 9876543210','Location: Pune','Senior Java Developer','Total experience: 5 years','Skills: Java, Spring Boot, PostgreSQL','Work Experience','Acme Systems | Senior Java Developer | Jan 2020 - Dec 2024','Developed Java APIs using Spring Boot and PostgreSQL.']);
 const r=await ResumeParserService.parseResumeIntelligence(text);
 expect(r.phone.replace(/\D/g,'')).toMatch(/9876543210$/);
 expect(r.totalExperienceYears).toBe(5);
 console.log('AUDIT CV',JSON.stringify([r.fullName,r.email,r.phone,r.currentCity,r.currentTitle,r.totalExperienceYears,r.skills.map((s:any)=>s.skillName||s.name||s)]).slice(0,550));
 expect(plan.requiredPlacements).toBe(100);
 for(const [title,must,preferred,phone] of [
 ['Atlassian Jira Administrator','Jira, Confluence, JQL','Python','9876543210'],
 ['Payroll Specialist','Payroll processing, Excel, TDS','SAP','+91-9876543210'],
 ['Data Analyst','SQL, Power BI, Excel','Tableau','+919876543210']
 ]){
 const j2=await JDIntelligenceService.analyzeJobDescription(title,await doc([title,'Location: Chennai','Experience: 3 to 6 years','Mandatory skills: '+must,'Preferred skills: '+preferred]),{preserveManualTitle:true});
 console.log('AUDIT role',title,JSON.stringify([j2.providerUsed,j2.location,j2.minExperienceYears,j2.maxExperienceYears,j2.extractedSkills.map((s:any)=>[s.skillName,s.matchRule])]));
 const raw=await doc(['Vikram Kumar','vikram@example.com',phone,'Location: Chennai',title,'Total experience: 3 years','Skills: '+must,'Work Experience','Acme Systems | '+title+' | Jan 2021 - Dec 2023','Responsible for '+must+'.']);
 const cv=await ResumeParserService.parseResumeIntelligence(raw);
 expect(cv.phone.replace(/\D/g,'')).toMatch(/9876543210$/);
 expect(cv.totalExperienceYears).toBe(3);
 expect(j2.extractedSkills.filter(s=>s.matchRule.startsWith('mandatory')).map(s=>s.skillName).sort()).toEqual(must.split(', ').sort());
 console.log('AUDIT resume',title,JSON.stringify([cv.fullName,cv.email,cv.phone,cv.currentCity,cv.currentTitle,cv.totalExperienceYears,cv.skills.map((s:any)=>s.skillName||s.name||s)]).slice(0,350));
 }
},60000);
