import { Router } from 'express';
import { AuthenticatedRequest, requireAuth } from '../middleware/auth.js';
import { ROLES } from '../config/constants.js';
import { AiCeoError, AiCeoService } from '../services/aiCeoService.js';

const router = Router();

function handleError(res: any, err: unknown, next: any) {
  if (err instanceof AiCeoError) {
    return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
  }
  return next(err);
}

router.get('/dashboard', requireAuth, async (req: AuthenticatedRequest, res, next) => {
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

router.post('/goals', requireAuth, async (req: AuthenticatedRequest, res, next) => {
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

router.post('/tasks/:taskId/complete', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const task = await AiCeoService.completeTask(req.user.agencyId, String(req.params.taskId), req.body?.outcomeNotes);
    return res.json({ success: true, task });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/outreach/:draftId/approve', requireAuth, async (req: AuthenticatedRequest, res, next) => {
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

export default router;
