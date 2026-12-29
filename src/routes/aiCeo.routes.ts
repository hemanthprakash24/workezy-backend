import { Router } from 'express';
import {executiveInsights} from '../services/executiveInsights.js';
import { AuthenticatedRequest, requireAuth } from '../middleware/auth.js';
import { ROLES } from '../config/constants.js';
import { AiCeoError, AiCeoService } from '../services/aiCeoService.js';

import {User} from '../models/User.js';
import { Agency } from '../models/Agency.js';
import {AiCeoEmployeeProfile,AiCeoManagerAssignment,AiCeoDailyStandup} from '../models/AiCeo.js';
import {todayIST,checkIn,dailyTeam} from '../services/teamGoals.js';
import {Organization} from '../models/Organization.js';
import {track,ensureDays,history,openRequirements,fields} from '../services/companyDay.js';
const router = Router();

function handleError(res: any, err: unknown, next: any) {
  if (err instanceof AiCeoError) {
    return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
  }
  return next(err);
}

router.route('/my-checkin').all(requireAuth,async(req:AuthenticatedRequest,res,next)=>{
  try {
    const u=req.user;
    if(!u?.agencyId || !['agency_admin','recruiter'].includes(u.role)) return res.sendStatus(403);
    await AiCeoService.assertEnabled();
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
      if(!members.some(m=>String(m._id)===req.body.employeeId)) return res.sendStatus(403);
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
      team:manager?await history(agencyId,members.map(m=>String(m._id))):[],
      work:employee?await AiCeoManagerAssignment.find({agencyId,assignedDate:day,assigneeEmployeeId:employee._id}).select('assignmentTitle managerName status').lean():[],
      report:employee?await AiCeoDailyStandup.findOne({agencyId,employeeId:employee._id,standupDate:day}).lean():null});
  } catch(e){return handleError(res,e,next)}
});
const requireOwnerOrAdmin = async (req: AuthenticatedRequest, res: any, next: any) => {
  try {
    const u = req.user;
    if (!u?.agencyId || !['agency_admin', 'super_admin'].includes(u.role)) return res.sendStatus(403);
    const org = await Organization.findOne({ agencyId: u.agencyId }).select('owner').lean();
    if (org && String(org.owner) !== u.userId && u.role !== 'super_admin') return res.sendStatus(403);
    next();
  } catch (e) {
    next(e);
  }
};
router.use(requireAuth);
router.get('/executive-insights', requireOwnerOrAdmin, async (req: AuthenticatedRequest, res, next) => {
  try {
    await AiCeoService.assertEnabled();
    res.set('Cache-Control','private, no-store');
    return res.json(await executiveInsights(req.user!.agencyId!));
  } catch(err){return handleError(res,err,next)}
});
router.post('/team/:userId/reply', requireOwnerOrAdmin, async (req: AuthenticatedRequest, res, next) => {
  try{
    await AiCeoService.assertEnabled();
    await checkIn(req.user!.agencyId!,String(req.params.userId),req.body,true);
    return res.json({success:true});
  }catch(e){return handleError(res,e,next)}
});
router.get('/dashboard', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId || ![ROLES.AGENCY_ADMIN, ROLES.RECRUITER, ROLES.SUPER_ADMIN].includes(req.user.role as any)) {
      return res.status(403).json({ success: false, message: 'Agency access required for AI CEO.' });
    }
    const data = await AiCeoService.getDashboard(req.user.agencyId, req.user.role);
    return res.json({ success: true, ...data });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/goals', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId || ![ROLES.AGENCY_ADMIN, ROLES.SUPER_ADMIN].includes(req.user.role as any)) {
      return res.status(403).json({ success: false, message: 'Agency Owner access required.' });
    }
    const plan = await AiCeoService.upsertGoalPlan(req.user.agencyId, req.body || {});
    return res.json({ success: true, goalPlan: plan });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/tasks/:taskId/complete', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const task = await AiCeoService.completeTask(req.user.agencyId, String(req.params.taskId), req.body?.outcomeNotes);
    return res.json({ success: true, task });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/outreach/:draftId/approve', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId || !req.user?.userId || ![ROLES.AGENCY_ADMIN, ROLES.SUPER_ADMIN].includes(req.user.role as any)) {
      return res.status(403).json({ success: false, message: 'Agency Owner approval required.' });
    }
    const draft = await AiCeoService.approveOutreachDraft(req.user.agencyId, String(req.params.draftId), req.user.userId);
    return res.json({ success: true, draft });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/employees', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId || ![ROLES.AGENCY_ADMIN, ROLES.RECRUITER, ROLES.SUPER_ADMIN].includes(req.user.role as any)) {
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
    const assignment = await AiCeoService.createManagerAssignment(req.user.agencyId, req.body || {});
    return res.status(201).json({ success: true, assignment });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/standups', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const standup = await AiCeoService.submitEmployeeStandup(req.user.agencyId, req.body || {});
    return res.status(201).json({ success: true, standup });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/standups/:standupId/reply', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const standup = await AiCeoService.replyToCeoStandup(
      req.user.agencyId,
      String(req.params.standupId),
      req.body?.employeeReply || ''
    );
    return res.json({ success: true, standup });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/promotion-rules', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId || ![ROLES.AGENCY_ADMIN, ROLES.SUPER_ADMIN].includes(req.user.role as any)) {
      return res.status(403).json({ success: false, message: 'Company Head / Admin access required.' });
    }
    const rule = await AiCeoService.upsertPromotionRule(req.user.agencyId, req.body || {});
    return res.status(201).json({ success: true, rule });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/announcements', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const announcement = await AiCeoService.createAnnouncement(req.user.agencyId, req.body || {});
    return res.status(201).json({ success: true, announcement });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.put('/employees/:employeeId/performance', async (req: AuthenticatedRequest, res, next) => {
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
      req.user.email,
      req.query.employeeId ? String(req.query.employeeId) : undefined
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
    return res.json({ success: true, ...perms });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.put('/sidebar-permissions', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId || ![ROLES.AGENCY_ADMIN, ROLES.SUPER_ADMIN].includes(req.user.role as any)) {
      return res.status(403).json({ success: false, message: 'Agency Admin access required.' });
    }
    const updated = await AiCeoService.updateSidebarPermissions(req.user.agencyId, req.body || {});
    return res.json({ success: true, sidebarFeaturePermissions: updated });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/pulse/run', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const summary = await AiCeoService.runDailyCeoPulse(req.user.agencyId);
    return res.json({ success: true, ...summary });
  } catch (err) {
    return handleError(res, err, next);
  }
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
