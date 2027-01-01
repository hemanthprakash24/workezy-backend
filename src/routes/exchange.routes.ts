import { Router } from 'express';
import mongoose from 'mongoose';
import { AuthenticatedRequest, requireAuth, requireRole } from '../middleware/auth.js';
import { ROLES } from '../config/constants.js';
import { ExchangeService, ExchangeError, DEFAULT_EXCHANGE_PLANS } from '../services/exchangeService.js';
import {
  ExchangeCollaborationWorkspace,
  ExchangeMessage,
  ExchangePlanId,
  ExchangeRequest,
  ExchangeRequirement,
  ExchangeRevenueSplit,
  ExchangeSubmission,
  ExchangeSubscription,
} from '../models/Exchange.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { AuditLog } from '../models/AuditLog.js';

const router = Router();

function handleError(res: any, err: unknown, next: any) {
  if (err instanceof ExchangeError) {
    return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
  }
  return next(err);
}

// Public / agency-visible static catalog (no teaser counts, no Exchange results for non-members)
router.get('/catalog', requireAuth, async (_req: AuthenticatedRequest, res, next) => {
  try {
    const cfg = await ExchangeService.getWorkezzy3Config();
    const plans = (Object.keys(DEFAULT_EXCHANGE_PLANS) as ExchangePlanId[]).map((id) => ({
      id,
      ...cfg.plans[id],
    }));
    return res.json({
      success: true,
      exchangeEnabled: cfg.flags.exchangeEnabled,
      plans,
      benefits: [
        'Verified agency-to-agency mandate & candidate collaboration',
        'Permanent client anonymity — client names & domains stripped',
        'Unlimited free incoming requests (consume zero allowance)',
        'Versioned split negotiation & paise-accurate revenue tracking',
      ],
    });
  } catch (err) {
    return next(err);
  }
});

// Current subscription & allowance status
router.get('/subscription', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const cfg = await ExchangeService.getWorkezzy3Config();
    const now = new Date();
    const sub = await ExchangeSubscription.findOne({
      agencyId: new mongoose.Types.ObjectId(agencyId),
      status: 'active',
      billingPeriodEnd: { $gt: now },
    })
      .sort({ billingPeriodEnd: -1 })
      .lean();
    return res.json({
      success: true,
      exchangeEnabled: cfg.flags.exchangeEnabled,
      subscription: sub || null,
    });
  } catch (err) {
    return next(err);
  }
});

// Discovery (active verified subscribers only; non-members get 402 EXCHANGE_SUBSCRIPTION_REQUIRED)
router.get('/discover', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const items = await ExchangeService.discoverRequirements(agencyId);
    return res.json({ success: true, requirements: items });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Publish sanitized requirement to Exchange
router.post('/requirements/publish', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const { requirementId, proposedOwnerSplitPercent, proposedPartnerSplitPercent, compensationBand } = req.body || {};
    const published = await ExchangeService.publishRequirement(agencyId, requirementId, {
      proposedOwnerSplitPercent,
      proposedPartnerSplitPercent,
      compensationBand,
    });
    return res.json({ success: true, requirement: published });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// My published requirements
router.get('/requirements/mine', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    await ExchangeService.assertExchangeEnabled();
    await ExchangeService.assertActiveVerifiedSubscriber(agencyId);
    const items = await ExchangeRequirement.find({ ownerAgencyId: agencyId }).sort({ updatedAt: -1 }).lean();
    return res.json({ success: true, requirements: items });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Send outgoing Exchange request (atomically reserves 1 allowance)
router.post('/requests', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const { exchangeRequirementId, ownerSplitPercent, partnerSplitPercent, notes, direction } = req.body || {};
    const created = await ExchangeService.sendRequest(agencyId, exchangeRequirementId, {
      ownerSplitPercent,
      partnerSplitPercent,
      notes,
      direction,
    });
    return res.status(201).json({ success: true, request: created });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// List incoming & outgoing requests
router.get('/requests', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    await ExchangeService.assertExchangeEnabled();
    await ExchangeService.assertActiveVerifiedSubscriber(agencyId);
    const [incoming, outgoing] = await Promise.all([
      ExchangeRequest.find({ ownerAgencyId: agencyId }).sort({ createdAt: -1 }).limit(50).lean(),
      ExchangeRequest.find({ partnerAgencyId: agencyId }).sort({ createdAt: -1 }).limit(50).lean(),
    ]);
    return res.json({ success: true, incoming, outgoing });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Respond (accept / counter / decline)
router.post('/requests/:requestId/respond', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const { action, ownerSplitPercent, partnerSplitPercent, notes } = req.body || {};
    if (!['accept', 'counter', 'decline'].includes(action)) {
      return res.status(400).json({ success: false, message: 'Action must be accept, counter, or decline.' });
    }
    const result = await ExchangeService.respondToRequest(agencyId, String(req.params.requestId), action, {
      ownerSplitPercent,
      partnerSplitPercent,
      notes,
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Collaboration workspaces
router.get('/workspaces', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    await ExchangeService.assertExchangeEnabled();
    await ExchangeService.assertActiveVerifiedSubscriber(agencyId);
    const workspaces = await ExchangeCollaborationWorkspace.find({
      $or: [{ ownerAgencyId: agencyId }, { partnerAgencyId: agencyId }],
    })
      .sort({ updatedAt: -1 })
      .lean();
    return res.json({ success: true, workspaces });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.get('/workspaces/:workspaceId/detail', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    await ExchangeService.assertExchangeEnabled();
    const ws = await ExchangeCollaborationWorkspace.findById(req.params.workspaceId).lean<any>();
    if (!ws || ![ws.ownerAgencyId.toString(), ws.partnerAgencyId.toString()].includes(agencyId)) {
      return res.status(403).json({ success: false, message: 'Workspace access denied.' });
    }
    const [messages, submissions, splits] = await Promise.all([
      ExchangeMessage.find({ workspaceId: ws._id }).sort({ createdAt: 1 }).limit(100).lean(),
      ExchangeSubmission.find({ workspaceId: ws._id }).sort({ createdAt: -1 }).lean(),
      ExchangeRevenueSplit.find({ workspaceId: ws._id }).sort({ createdAt: -1 }).lean(),
    ]);
    return res.json({ success: true, workspace: ws, messages, submissions, splits });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/workspaces/:workspaceId/messages', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const msg = await ExchangeService.postMessage(String(req.params.workspaceId), agencyId, req.user.userId, req.body?.body || '');
    return res.status(201).json({ success: true, message: msg });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/workspaces/:workspaceId/submissions', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    await ExchangeService.assertExchangeEnabled();
    const ws = await ExchangeCollaborationWorkspace.findById(req.params.workspaceId).lean<any>();
    if (!ws || ![ws.ownerAgencyId.toString(), ws.partnerAgencyId.toString()].includes(agencyId)) {
      return res.status(403).json({ success: false, message: 'Workspace access denied.' });
    }
    const { anonymizedCandidateCode, candidateSummary, skillsMatched, experienceYears } = req.body || {};
    const sub = await ExchangeSubmission.create({
      workspaceId: ws._id,
      submittingAgencyId: new mongoose.Types.ObjectId(agencyId),
      ownerAgencyId: ws.ownerAgencyId,
      anonymizedCandidateCode: anonymizedCandidateCode || `CAND-${Date.now().toString(36).toUpperCase()}`,
      candidateSummary: String(candidateSummary || 'Matched candidate'),
      skillsMatched: Array.isArray(skillsMatched) ? skillsMatched : [],
      experienceYears: Number(experienceYears || 0),
    });
    return res.status(201).json({ success: true, submission: sub });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/workspaces/:workspaceId/submissions/:submissionId/place', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const result = await ExchangeService.recordPlacementAndSplit(
      String(req.params.workspaceId),
      agencyId,
      String(req.params.submissionId),
      Number(req.body?.grossFeePaise)
    );
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/workspaces/:workspaceId/disputes', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const dispute = await ExchangeService.raiseDispute(String(req.params.workspaceId), agencyId, req.body?.reason || '');
    return res.status(201).json({ success: true, dispute });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Super Admin: inspect & configure Workezzy 3.0 flags + Exchange plans with AuditLog
router.get('/admin/config', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (_req, res, next) => {
  try {
    const settings = await SystemSettings.findOne().lean<any>();
    return res.json({ success: true, workezzy3: settings?.workezzy3 || {} });
  } catch (err) {
    return next(err);
  }
});

router.put('/admin/config', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req: AuthenticatedRequest, res, next) => {
  try {
    const { workezzy3 } = req.body || {};
    if (!workezzy3 || typeof workezzy3 !== 'object') {
      return res.status(400).json({ success: false, message: 'workezzy3 config object required.' });
    }
    const existing = await SystemSettings.findOne();
    const updated = await SystemSettings.findOneAndUpdate(
      {},
      { $set: { workezzy3, lastUpdatedBy: req.user?.userId ? new mongoose.Types.ObjectId(req.user.userId) : undefined } },
      { upsert: true, returnDocument: 'after' }
    );
    await AuditLog.create({
      userId: req.user?.userId,
      action: 'WORKEZZY3_CONFIG_UPDATED',
      entityType: 'SystemSettings',
      entityId: String(updated._id),
      details: {
        previous: existing?.workezzy3 || null,
        next: workezzy3,
      },
    }).catch(() => null);
    return res.json({ success: true, workezzy3: updated.workezzy3 });
  } catch (err) {
    return next(err);
  }
});

export default router;
