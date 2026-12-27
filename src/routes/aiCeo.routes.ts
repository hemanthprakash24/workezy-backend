import { Router } from 'express';
import { AuthenticatedRequest, requireAuth } from '../middleware/auth.js';
import { ROLES } from '../config/constants.js';
import { AiCeoError, AiCeoService } from '../services/aiCeoService.js';

import {checkIn,dailyTeam} from '../services/teamGoals.js';
import {Organization} from '../models/Organization.js';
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
    if(req.method==='POST') await checkIn(u.agencyId,u.userId,req.body);
    return res.json({goal:(await dailyTeam(u.agencyId,u.userId))[0]||null});
  } catch(e){return handleError(res,e,next)}
});
router.use(requireAuth,async(req:AuthenticatedRequest,res,next)=>{
  try {
    const u=req.user;
    if(!u?.agencyId || !['agency_admin','super_admin'].includes(u.role)) return res.sendStatus(403);
    const org=await Organization.findOne({agencyId:u.agencyId}).select('owner').lean();
    if(org && String(org.owner)!==u.userId) return res.sendStatus(403);
    next();
  } catch(e){next(e)}
});
router.post('/team/:userId/reply',async(req:AuthenticatedRequest,res,next)=>{
  try{
    await AiCeoService.assertEnabled();
    await checkIn(req.user!.agencyId!,String(req.params.userId),req.body,true);
    return res.json({success:true});
  }catch(e){return handleError(res,e,next)}
});
router.get('/dashboard', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId || ![ROLES.AGENCY_ADMIN, ROLES.SUPER_ADMIN].includes(req.user.role as any)) {
      return res.status(403).json({ success: false, message: 'Agency Owner access required for AI CEO.' });
    }
    const data = await AiCeoService.getDashboard(req.user.agencyId);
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
    if (!req.user?.agencyId || ![ROLES.AGENCY_ADMIN, ROLES.SUPER_ADMIN].includes(req.user.role as any)) {
      return res.status(403).json({ success: false, message: 'Agency Owner access required to manage employees and salaries.' });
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

export default router;
