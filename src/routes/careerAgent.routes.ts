import { Router } from 'express';
import { AuthenticatedRequest, requireAuth } from '../middleware/auth.js';
import { Candidate } from '../models/Candidate.js';
import { ROLES } from '../config/constants.js';
import { CareerAgentError, CareerAgentService } from '../services/careerAgentService.js';

import {Agency} from '../models/Agency.js';
import {CandidateMatch} from '../models/CandidateMatch.js';
import {JobRequirement} from '../models/JobRequirement.js';
import {practise} from '../services/careerCoach.js';
const router = Router();

function handleError(res: any, err: unknown, next: any) {
  if (err instanceof CareerAgentError) {
    return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
  }
  return next(err);
}

async function resolveCandidateId(userId?: string) {
  if (!userId) return null;
  const cand = await Candidate.findOne({ userId }).select('_id').lean<any>();
  return cand?._id?.toString() || null;
}

router.get('/dashboard', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (![ROLES.CANDIDATE, ROLES.SUPER_ADMIN].includes(req.user?.role as any)) {
      return res.status(403).json({ success: false, message: 'Candidate access required.' });
    }
    const candidateId = await resolveCandidateId(req.user?.userId);
    if (!candidateId || !req.user?.userId) {
      return res.status(404).json({ success: false, message: 'Candidate profile not found.' });
    }
    const data = await CareerAgentService.getDashboard(candidateId, req.user.userId);
    return res.json({ success: true, ...data });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.put('/profile', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (![ROLES.CANDIDATE, ROLES.SUPER_ADMIN].includes(req.user?.role as any)) {
      return res.status(403).json({ success: false, message: 'Candidate access required.' });
    }
    const candidateId = await resolveCandidateId(req.user?.userId);
    if (!candidateId || !req.user?.userId) {
      return res.status(404).json({ success: false, message: 'Candidate profile not found.' });
    }
    const profile = await CareerAgentService.updateProfile(candidateId, req.user.userId, req.body || {});
    return res.json({ success: true, profile });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/applications', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidateId = await resolveCandidateId(req.user?.userId);
    if (!candidateId || !req.user?.userId) {
      return res.status(404).json({ success: false, message: 'Candidate profile not found.' });
    }
    const { requirementId, mode } = req.body || {};
    const appDoc = await CareerAgentService.queueApplication(candidateId, req.user.userId, requirementId, mode);
    return res.status(201).json({ success: true, application: appDoc });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/applications/:appId/approve', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidateId = await resolveCandidateId(req.user?.userId);
    if (!candidateId) return res.status(404).json({ success: false, message: 'Candidate profile not found.' });
    const appDoc = await CareerAgentService.approveQueuedApplication(candidateId, String(req.params.appId));
    return res.json({ success: true, application: appDoc });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/invites/:inviteId/respond', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidateId = await resolveCandidateId(req.user?.userId);
    if (!candidateId) return res.status(404).json({ success: false, message: 'Candidate profile not found.' });
    const decision = req.body?.decision;
    if (!['accepted', 'declined'].includes(decision)) {
      return res.status(400).json({ success: false, message: 'Decision must be accepted or declined.' });
    }
    const invite = await CareerAgentService.respondReverseInvite(candidateId, String(req.params.inviteId), decision);
    return res.json({ success: true, invite });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/matches/:id/invite',requireAuth,async(req:AuthenticatedRequest,res,next)=>{
  try{
    const u=req.user;
    if(!u?.agencyId||u.role!==ROLES.AGENCY_ADMIN||!await Agency.exists({_id:u.agencyId,verificationStatus:'verified'}))
      return res.status(403).json({message:'Verified agency administrator required.'});
    const match=await CandidateMatch.findOne({_id:req.params.id,isRevealed:true}).lean();
    const job=match&&await JobRequirement.findOne({_id:match.requirementId,agencyId:u.agencyId,...CareerAgentService.openJobs()}).lean();
    if(!match||!job)return res.status(404).json({message:'Revealed match unavailable.'});
    await CareerAgentService.sendReverseInvite(String(match.candidateId),u.agencyId,'Invitation to discuss '+job.title,String(job._id));
    return res.json({success:true});
  }catch(e){return handleError(res,e,next)}
});

router.post('/practice',requireAuth,async(req:AuthenticatedRequest,res,next)=>{
  try{
    if(req.user?.role!==ROLES.CANDIDATE)return res.sendStatus(403);
    const candidateId=await resolveCandidateId(req.user.userId);
    if(!candidateId)return res.sendStatus(404);
    await CareerAgentService.assertEnabled();
    return res.json({result:await practise(candidateId,req.body)});
  }catch(err){return handleError(res,err,next)}
});
router.get('/interview-prep/:requirementId', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidateId = await resolveCandidateId(req.user?.userId);
    if (!candidateId) return res.status(404).json({ success: false, message: 'Candidate profile not found.' });
    const prep = await CareerAgentService.getInterviewPrep(candidateId, String(req.params.requirementId));
    return res.json({ success: true, ...prep });
  } catch (err) {
    return handleError(res, err, next);
  }
});

export default router;
