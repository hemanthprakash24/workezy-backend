import { Router } from 'express';
import mongoose from 'mongoose';
import {getAiCeoPricing,setAiCeoPricing} from '../services/aiCeoBilling.js';
import {AiCsoError,AiCsoPricingConfig} from '../services/aiChiefSales.js';
import {SystemSettings} from '../models/SystemSettings.js';
import {executiveInsights} from '../services/executiveInsights.js';
import { AuthenticatedRequest, requireAuth } from '../middleware/auth.js';
import { ROLES } from '../config/constants.js';
import { AiCeoError, AiCeoService } from '../services/aiCeoService.js';

import {User} from '../models/User.js';
import { Agency } from '../models/Agency.js';
import {AiCeoEmployeeProfile,AiCeoManagerAssignment,AiCeoDailyStandup} from '../models/AiCeo.js';
import {todayIST,checkIn,dailyTeam} from '../services/teamGoals.js';

import {track,ensureDays,history,openRequirements,fields} from '../services/companyDay.js';
import {
  acceptAiChiefsInvite,
  inviteAiChiefsMember,
  listAiChiefsTeam,
} from '../services/aiChiefsTeamService.js';
const router = Router();

function handleError(res: any, err: unknown, next: any) {
  if (err instanceof AiCeoError || err instanceof AiCsoError) {
    return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
  }
  return next(err);
}


function isLeadership(req: AuthenticatedRequest): boolean {
  return !!req.user?.agencyId && (
    req.user.role === ROLES.SUPER_ADMIN ||
    ['owner','administrator'].includes(req.organization?.role || '')
  );
}
async function actorProfile(req: AuthenticatedRequest) {
  const u=req.user;
  if (!u?.agencyId || !u.userId) return null;
  const dbUser=await User.findOne({_id:u.userId,agencyId:u.agencyId,status:'active'}).select('email fullName').lean();
  if(!dbUser) return null;
  const profile=await AiCeoEmployeeProfile.findOne({agencyId:u.agencyId,email:dbUser.email.toLowerCase(),active:true}).lean();
  return {user:dbUser,profile};
}
async function subordinateIds(agencyId:string, employeeId:string):Promise<Set<string>> {
  const members=await AiCeoEmployeeProfile.find({agencyId,active:true}).select('_id managerId').lean();
  const ids=new Set<string>();
  const pending=[employeeId];
  while(pending.length) {
    const current=pending.pop()!;
    for(const member of members) {
      const id=String(member._id);
      if(String(member.managerId)===current && id!==employeeId && !ids.has(id)) {
        ids.add(id);pending.push(id);
      }
    }
  }
  return ids;
}
function redactPrivateReportHistory<T extends {report?: any;brief:string;state:string}>(rows:T[], ownId?:string):T[] {
  return rows.map(row => row.report && row.report.visibleToSuperior!==true && String(row.report.employeeId)!==ownId
    ? {...row,report:null,brief:'Employee report is private.',state:'report private'} : row);
}
async function scopedTeamDashboard(req: AuthenticatedRequest) {
  const agencyId=req.user!.agencyId!;
  const actor=await actorProfile(req);
  const ownId=actor?.profile ? String(actor.profile._id):undefined;
  const children=ownId ? await subordinateIds(agencyId,ownId) : new Set<string>();
  const ids=ownId ? [ownId,...children] : [];
  const [employees,requirements]=await Promise.all([
    AiCeoEmployeeProfile.find({agencyId,active:true,_id:{$in:ids}})
      .select('_id fullName department roleTitle managerId reportingManagerName contributorType isTeamHandling dailyTargetMetric dailyTargetCount').lean(),
    children.size>0 && req.organization?.permissions.includes('assign') ? openRequirements(agencyId) : Promise.resolve([]),
  ]);
  return {employees,requirements,companyPulse:{totalMonthlyPayrollRupees:null},
    roster:[],dailyTasks:[],revenueRescue:[],joiningRisks:[],outreachDrafts:[],history:[],
    assignments:[],standups:[],announcements:[],promotionRules:[],goalPlan:null,progress:null};
}
router.get('/public-catalog',async(_req,res,next)=>{
  try {
    const [ceo,cso,settings]=await Promise.all([getAiCeoPricing(),
      AiCsoPricingConfig.findOne({key:'default'}).select('monthlyPricePaise annualPricePaise').lean(),
      SystemSettings.findOne().select('workezzy3.aiCeoEnabled').lean()]);
    return res.json({success:true,products:[
      {sku:'ai-ceo',...ceo,available:settings?.workezzy3?.aiCeoEnabled!==false},
      {sku:'ai-cso',monthlyPricePaise:cso?.monthlyPricePaise??399900,annualPricePaise:cso?.annualPricePaise??3839000,available:true}
    ]});
  }catch(e){next(e);}
});

router.post('/team/accept', async (req, res, next) => {
  try {
    const { token, password, fullName } = req.body || {};
    const result = await acceptAiChiefsInvite({ token, password, fullName });
    return res.status(201).json({ success: true, ...result });
  } catch (err: any) {
    if (err?.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    return next(err);
  }
});

router.get('/team', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId || !isLeadership(req)) {
      return res.status(403).json({ success: false, message: 'Leadership access required.' });
    }
    const team = await listAiChiefsTeam(req.user.agencyId);
    return res.json({ success: true, ...team });
  } catch (err) {
    return next(err);
  }
});

router.post('/team/invite', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId || !req.user?.userId || !isLeadership(req)) {
      return res.status(403).json({ success: false, message: 'Owner or admin access required to invite team members.' });
    }
    const { email, fullName, roleTitle, department, teamRole } = req.body || {};
    if (!email || !fullName) {
      return res.status(400).json({ success: false, message: 'Email and fullName are required.' });
    }
    const result = await inviteAiChiefsMember({
      agencyId: req.user.agencyId,
      invitedByUserId: req.user.userId,
      email,
      fullName,
      roleTitle,
      department,
      teamRole,
    });
    return res.status(201).json({ success: true, ...result });
  } catch (err: any) {
    if (err?.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    return next(err);
  }
});router.route('/my-checkin').all(requireAuth,async(req:AuthenticatedRequest,res,next)=>{
  try {
    if(!['GET','POST'].includes(req.method))return res.sendStatus(405);
    const u=req.user;
    if(!u?.agencyId || !['agency_admin','recruiter'].includes(u.role)) return res.sendStatus(403);
    await AiCeoService.assertEnabled(req.user!.agencyId!);
    const agencyId=u.agencyId;
    const user=await User.findOne({_id:u.userId,agencyId,status:'active',isVerified:true}).select('email fullName').lean();
    if(!user) return res.sendStatus(403);
    const day=todayIST();
    const employee=await AiCeoEmployeeProfile.findOne({agencyId,email:user.email.toLowerCase(),active:true})
      .select(fields+' agencyId').lean();
    const members=employee?await AiCeoEmployeeProfile.find({agencyId,active:true,managerId:employee._id}).select(fields).lean():[];
    if(employee)await ensureDays(agencyId,String(employee._id));
    const manager=members.length>0;
    if(req.method==='POST'&&req.body.action==='track'){
      if(!employee)return res.sendStatus(403);
      await track(employee,req.body);
    }else
    if(req.method==='POST' && req.body.action==='assign'){
      if(!req.organization?.permissions.includes('assign') || !members.some(m=>String(m._id)===req.body.employeeId)) return res.sendStatus(403);
      await AiCeoService.createManagerAssignment(agencyId,{managerName:user.fullName,assigneeEmployeeId:req.body.employeeId,requirementId:req.body.requirementId,assignmentTitle:req.body.title});
    }else if(req.method==='POST' && req.body.action==='report'){
      if(!employee) return res.sendStatus(403);
      await AiCeoService.submitEmployeeStandup(agencyId,{...req.body,employeeId:String(employee._id)});
    }else if(req.method==='POST' && req.body.action==='reply'){
      const report=employee&&await AiCeoDailyStandup.findOne({agencyId,standupDate:String(req.body.day||day),employeeId:employee._id});
      if(!report)return res.sendStatus(404);
      await AiCeoService.replyToCeoStandup(agencyId,String(report._id),req.body.message);
    }else if(req.method==='POST') await checkIn(u.agencyId,u.userId,req.body);
    return res.json({goal:(await dailyTeam(agencyId,u.userId))[0]||null,employee,
      members,requirements:manager?await openRequirements(agencyId):[],
      history:employee?await history(agencyId,[String(employee._id)]):[],
      team:manager?redactPrivateReportHistory(await history(agencyId,members.map(m=>String(m._id)))):[],
      work:employee?await AiCeoManagerAssignment.find({agencyId,assignedDate:day,assigneeEmployeeId:employee._id}).select('assignmentTitle managerName status').lean():[],
      report:employee?await AiCeoDailyStandup.findOne({agencyId,employeeId:employee._id,standupDate:day}).lean():null});
  } catch(e){return handleError(res,e,next)}
});
const requireOwnerOrAdmin = (req: AuthenticatedRequest, res: any, next: any) => {
  if (!isLeadership(req)) return res.status(403).json({ success:false, message:'Company owner or administrator access required.' });
  next();
};
router.use(requireAuth);
router.use(async (req: AuthenticatedRequest,res,next)=>{
  // Sidebar settings must remain readable for HireSmart users even when CEO is disabled.
  if(req.path.startsWith('/admin/') || req.path==='/sidebar-permissions' || req.path==='/subscription-status') return next();
  if(!req.user?.agencyId || !['agency_admin','recruiter','super_admin'].includes(req.user.role)) return res.sendStatus(403);
  try { await AiCeoService.assertEnabled(req.user.agencyId); next(); } catch(e){return handleError(res,e,next);}
});

router.get('/executive-insights', requireOwnerOrAdmin, async (req: AuthenticatedRequest, res, next) => {
  try {
    await AiCeoService.assertEnabled(req.user!.agencyId!);
    res.set('Cache-Control','private, no-store');
    return res.json(await executiveInsights(req.user!.agencyId!));
  } catch(err){return handleError(res,err,next)}
});
router.post('/team/:userId/reply', requireOwnerOrAdmin, async (req: AuthenticatedRequest, res, next) => {
  try{
    await AiCeoService.assertEnabled(req.user!.agencyId!);
    await checkIn(req.user!.agencyId!,String(req.params.userId),req.body,true);
    return res.json({success:true});
  }catch(e){return handleError(res,e,next)}
});
router.get('/dashboard', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId) {
      return res.status(403).json({ success: false, message: 'Agency access required for AI CEO.' });
    }
    if (!isLeadership(req)) return res.json({success:true,...await scopedTeamDashboard(req)});
    const actor=await actorProfile(req);
    const ownId=actor?.profile ? String(actor.profile._id):undefined;
    const data = await AiCeoService.getDashboard(req.user.agencyId, 'agency_admin');
    data.standups=data.standups.filter(s=>s.visibleToSuperior===true || String(s.employeeId)===ownId);
    data.history=redactPrivateReportHistory(data.history,ownId);
    return res.json({ success: true, ...data });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/goals', requireOwnerOrAdmin, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId || !isLeadership(req)) {
      return res.status(403).json({ success: false, message: 'Agency Owner access required.' });
    }
    const plan = await AiCeoService.upsertGoalPlan(req.user.agencyId, req.body || {});
    return res.json({ success: true, goalPlan: plan });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/tasks/:taskId/complete', requireOwnerOrAdmin, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const task = await AiCeoService.completeTask(req.user.agencyId, String(req.params.taskId), req.body?.outcomeNotes);
    return res.json({ success: true, task });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/outreach/:draftId/approve', requireOwnerOrAdmin, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId || !req.user?.userId || !isLeadership(req)) {
      return res.status(403).json({ success: false, message: 'Agency Owner approval required.' });
    }
    const draft = await AiCeoService.approveOutreachDraft(req.user.agencyId, String(req.params.draftId), req.user.userId);
    return res.json({ success: true, draft });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/employees', requireOwnerOrAdmin, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId || !isLeadership(req)) {
      return res.status(403).json({ success: false, message: 'Agency access required to add team members.' });
    }
    const employee = await AiCeoService.upsertEmployee(req.user.agencyId, req.body || {});
    return res.status(201).json({ success: true, employee });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/assignments', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const body=req.body || {};
    const agencyId=req.user.agencyId;
    const actor=await actorProfile(req);
    if (!actor) return res.sendStatus(403);
    const targets=[body.assigneeEmployeeId,...(Array.isArray(body.taggedEmployeeIds)?body.taggedEmployeeIds:[]),...(Array.isArray(body.taggedTeamLeadIds)?body.taggedTeamLeadIds:[])].filter(Boolean).map(String);
    if(!targets.length || targets.some(id=>!mongoose.Types.ObjectId.isValid(id))) return res.status(400).json({success:false,message:'Select valid employees.'});
    if(!isLeadership(req)){
      if(!actor.profile || !req.organization?.permissions.includes('assign'))return res.sendStatus(403);
      const allowed=await subordinateIds(agencyId,String(actor.profile._id));
      // Managers can select themselves as the team lead to assign their own reporting team.
      if(Array.isArray(body.taggedTeamLeadIds)&&body.taggedTeamLeadIds.map(String).includes(String(actor.profile._id)))allowed.add(String(actor.profile._id));
      if(targets.some(id=>!allowed.has(id)))return res.status(403).json({success:false,message:'You can assign only to your own team.'});
    }
    const count=await AiCeoEmployeeProfile.countDocuments({agencyId,active:true,_id:{$in:[...new Set(targets)]}});
    if(count!==new Set(targets).size)return res.status(403).json({success:false,message:'Employee scope mismatch.'});
    const assignment = await AiCeoService.createManagerAssignment(agencyId, {...body,managerName:actor.user.fullName});
    return res.status(201).json({ success: true, assignment });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/standups', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const actor=await actorProfile(req);
    if(!actor?.profile || String(req.body?.employeeId || '')!==String(actor.profile._id)) return res.status(403).json({success:false,message:'You can submit only your own employee report.'});
    const standup = await AiCeoService.submitEmployeeStandup(req.user.agencyId, {...req.body,employeeId:String(actor.profile._id)});
    return res.status(201).json({ success: true, standup });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/standups/:standupId/reply', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const agencyId=req.user.agencyId;
    const actor=await actorProfile(req);
    const id=String(req.params.standupId);
    if(!mongoose.Types.ObjectId.isValid(id))return res.sendStatus(400);
    const report=await AiCeoDailyStandup.findOne({ _id:id,agencyId }).lean();
    if(!report)return res.sendStatus(404);
    const reply=String(req.body?.employeeReply || '').trim().slice(0,1500);
    if(!reply)return res.sendStatus(400);
    let standup;
    if(actor?.profile && String(actor.profile._id)===String(report.employeeId)) {
      standup=await AiCeoService.replyToCeoStandup(agencyId,id,reply);
    } else if(isLeadership(req) && report.visibleToSuperior===true) {
      standup=await AiCeoDailyStandup.findOneAndUpdate({_id:id,agencyId,visibleToSuperior:true},
        {$set:{leadershipReply:reply,leadershipReplyBy:req.user.userId,leadershipReplyAt:new Date()}},{returnDocument:'after'});
    } else return res.status(403).json({success:false,message:'You cannot reply on another employee report.'});
    return res.json({ success: true, standup });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/promotion-rules', requireOwnerOrAdmin, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId || !isLeadership(req)) {
      return res.status(403).json({ success: false, message: 'Company Head / Admin access required.' });
    }
    const rule = await AiCeoService.upsertPromotionRule(req.user.agencyId, req.body || {});
    return res.status(201).json({ success: true, rule });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/announcements', requireOwnerOrAdmin, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const actor=await actorProfile(req);
    const announcement = await AiCeoService.createAnnouncement(req.user.agencyId,{...(req.body || {}),authorName:actor?.user.fullName||'Leadership',authorRole:'Leadership'});
    return res.status(201).json({ success: true, announcement });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.put('/employees/:employeeId/performance', requireOwnerOrAdmin, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const employee = await AiCeoService.updateEmployeePerformance(
      req.user.agencyId,
      String(req.params.employeeId),
      req.body || {}
    );
    return res.json({ success: true, employee });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.get('/my-growth', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const data = await AiCeoService.getMyGrowthDashboard(
      req.user.agencyId,
      (await actorProfile(req))?.user.email,
      req.query.employeeId ? String(req.query.employeeId) : undefined, isLeadership(req)
    );
    return res.json({ success: true, ...data });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.get('/sidebar-permissions', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const perms = await AiCeoService.getSidebarPermissions(req.user.agencyId, req.user.role, req.user.userId);
    return res.json({ success: true, ...(isLeadership(req) ? perms : {effectiveFeatures:perms.effectiveFeatures}) });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.put('/sidebar-permissions', requireOwnerOrAdmin, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId || !isLeadership(req)) {
      return res.status(403).json({ success: false, message: 'Agency Admin access required.' });
    }
    const updated = await AiCeoService.updateSidebarPermissions(req.user.agencyId, req.body || {});
    return res.json({ success: true, sidebarFeaturePermissions: updated });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/pulse/run', requireOwnerOrAdmin, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const summary = await AiCeoService.runDailyCeoPulse(req.user.agencyId);
    return res.json({ success: true, ...summary });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.get('/subscription-status', async(req:AuthenticatedRequest,res,next)=>{
  try {
    if(!req.user?.agencyId || !['agency_admin','recruiter','super_admin'].includes(req.user.role))return res.sendStatus(403);
    const agency=await Agency.findById(req.user.agencyId).select('productAccountType aiCeoRental').lean();
    if(!agency)return res.sendStatus(404);
    const rental=agency.aiCeoRental;
    let active=true;
    try{await AiCeoService.assertEnabled(req.user.agencyId);}catch(e){if(e instanceof AiCeoError)active=false;else throw e;}
    return res.json({success:true,active,paid:active&&rental?.enabled===true,
      expiresAt:rental?.expiresAt??null,planName:rental?.planName??null,
      independentlyPurchasable:true,productAccountType:agency.productAccountType||'hiresmart'});
  }catch(e){return handleError(res,e,next);}
});
router.get('/admin/pricing', async(req:AuthenticatedRequest,res,next)=>{
  if(req.user?.role!==ROLES.SUPER_ADMIN)return res.sendStatus(403);
  try{return res.json({success:true,pricing:await getAiCeoPricing()});}catch(e){return handleError(res,e,next);}
});
router.put('/admin/pricing', async(req:AuthenticatedRequest,res,next)=>{
  if(req.user?.role!==ROLES.SUPER_ADMIN)return res.sendStatus(403);
  try{return res.json({success:true,pricing:await setAiCeoPricing(req.body)});}catch(e){return handleError(res,e,next);}
});
router.get('/admin/rentals', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (req.user?.role !== ROLES.SUPER_ADMIN) {
      return res.status(403).json({ success: false, message: 'Super Admin access required.' });
    }
    const agencies = await Agency.find({})
      .select('name officialEmail city verificationStatus aiCeoRental')
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    return res.json({ success: true, agencies });
  } catch (err) {
    return next(err);
  }
});

router.put('/admin/rentals/:agencyId', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (req.user?.role !== ROLES.SUPER_ADMIN) {
      return res.status(403).json({ success: false, message: 'Super Admin access required.' });
    }
    const targetAgencyId = String(req.params.agencyId);
    const body = req.body || {};
    const updated = await AiCeoService.updateAgencyAiCeoRental(targetAgencyId, body);
    if (body.standaloneOnly) {
      const soloFeatures = ['dashboard', 'ai_ceo', 'team_ops', 'my_growth'];
      await AiCeoService.updateSidebarPermissions(targetAgencyId, {
        recruiterFeatures: ['dashboard', 'my_growth', 'team_ops'],
        teamLeadFeatures: soloFeatures,
      });
    }
    return res.json({ success: true, agency: updated });
  } catch (err) {
    return handleError(res, err, next);
  }
});

export default router;
