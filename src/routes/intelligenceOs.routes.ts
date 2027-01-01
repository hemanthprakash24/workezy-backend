import { Router } from 'express';
import { requireAuth, requireRole, enforceAgencyIsolation, type AuthenticatedRequest } from '../middleware/auth.js';
import { ROLES } from '../config/constants.js';
import { Candidate } from '../models/Candidate.js';
import { AuditLog } from '../models/AuditLog.js';
import { InboundMessage } from '../models/SourcingAndFeasibility.js';
import {
  RecruitmentStatusDefinition,
  PipelineTemplate,
  OutcomeEvent,
} from '../models/RecruitmentPipeline.js';
import { FeeAgreement } from '../models/AgencyIntelligence.js';
import {
  generateForwardingReference,
  ingestForwardedEmail,
} from '../services/mailerIntelligenceService.js';
import { analyzeRequirementFeasibility } from '../services/feasibilityService.js';
import {
  ensureGlobalDefaultStatuses,
  getEffectiveStatusesForAgency,
  transitionCandidateStatus,
  getPipelineDashboard,
  getSanitizedCandidateStatuses,
} from '../services/recruitmentPipelineService.js';
import {
  computeHiringOutcomes,
  computeClientHiringDna,
  reviewClientDnaRule,
  getAgencyRevenueSummary,
  recordAgencyCollection,
  getOwnerCommandCentre,
  upsertRevenueTarget,
  createOrFinalizeAgencyInvoice,
  markAgencyInvoiceSent,
} from '../services/hiringAndRevenueIntelligenceService.js';

const router = Router();

function hasOrgPermission(req: AuthenticatedRequest, perm: string): boolean {
  if (req.user?.role === ROLES.SUPER_ADMIN) return true;
  if (!req.organization) return req.user?.role === ROLES.AGENCY_ADMIN;
  return req.organization.permissions.includes(perm);
}

// --- Candidate-facing sanitized pipeline status ---
router.get('/pipeline/candidate-status', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId }).select('_id').lean<any>();
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });
    const statuses = await getSanitizedCandidateStatuses(String(candidate._id));
    res.json({ success: true, statuses });
  } catch (err) {
    next(err);
  }
});

// --- Super Admin Global Recruitment Status Master ---
router.get('/admin/statuses', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (_req, res, next) => {
  try {
    await ensureGlobalDefaultStatuses();
    const statuses = await RecruitmentStatusDefinition.find({ scope: 'global', agencyId: null }).sort({ sortOrder: 1 }).lean();
    res.json({ success: true, statuses });
  } catch (err) {
    next(err);
  }
});

router.post('/admin/statuses', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req: AuthenticatedRequest, res, next) => {
  try {
    const { code, displayName, semanticCategory, color, sortOrder, requiresReason, showOnDashboard, triggerCandidateConfirmation } = req.body;
    if (!code || !displayName || !semanticCategory) {
      return res.status(400).json({ success: false, message: 'code, displayName, and semanticCategory are required.' });
    }
    const created = await RecruitmentStatusDefinition.create({
      scope: 'global',
      agencyId: null,
      code: String(code).toLowerCase().trim(),
      displayName: String(displayName).trim(),
      semanticCategory,
      color: color || '#4F46E5',
      sortOrder: Number(sortOrder ?? 100),
      requiresReason: Boolean(requiresReason),
      showOnDashboard: showOnDashboard !== false,
      triggerCandidateConfirmation: Boolean(triggerCandidateConfirmation),
      isActive: true,
      version: 1,
    });
    await AuditLog.create({
      userId: req.user!.userId,
      userRole: req.user!.role,
      action: 'GLOBAL_STATUS_CREATED',
      entityType: 'RecruitmentStatusDefinition',
      entityId: String(created._id),
      details: { code: created.code, semanticCategory },
    });
    res.status(201).json({ success: true, status: created });
  } catch (err) {
    next(err);
  }
});

router.put('/admin/statuses/:code', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req: AuthenticatedRequest, res, next) => {
  try {
    const code = String(req.params.code).toLowerCase().trim();
    const updated = await RecruitmentStatusDefinition.findOneAndUpdate(
      { scope: 'global', agencyId: null, code },
      {
        $set: {
          ...(req.body.displayName !== undefined ? { displayName: req.body.displayName } : {}),
          ...(req.body.color !== undefined ? { color: req.body.color } : {}),
          ...(req.body.sortOrder !== undefined ? { sortOrder: Number(req.body.sortOrder) } : {}),
          ...(req.body.isActive !== undefined ? { isActive: Boolean(req.body.isActive) } : {}),
          ...(req.body.showOnDashboard !== undefined ? { showOnDashboard: Boolean(req.body.showOnDashboard) } : {}),
          ...(req.body.requiresReason !== undefined ? { requiresReason: Boolean(req.body.requiresReason) } : {}),
        },
        $inc: { version: 1 },
      },
      { returnDocument: 'after' }
    );
    if (!updated) return res.status(404).json({ success: false, message: 'Global status not found.' });
    await AuditLog.create({
      userId: req.user!.userId,
      userRole: req.user!.role,
      action: 'GLOBAL_STATUS_UPDATED',
      entityType: 'RecruitmentStatusDefinition',
      entityId: String(updated._id),
      details: { code, version: updated.version },
    });
    res.json({ success: true, status: updated });
  } catch (err) {
    next(err);
  }
});

// --- Agency / Organization Scoped Routes ---
router.use(requireAuth, enforceAgencyIsolation);

// 0. Consolidated Owner & Role-Aware Business Command Centre
router.get('/command-centre', async (req: AuthenticatedRequest, res, next) => {
  try {
    const perms = req.organization?.permissions || (req.user?.role === ROLES.AGENCY_ADMIN ? ['recruit', 'assign', 'manage', 'finance', 'spend', 'transfer'] : ['recruit']);
    const data = await getOwnerCommandCentre(
      req.user!.agencyId!,
      req.user!.userId,
      perms,
      req.query as any
    );
    res.json({ success: true, ...data });
  } catch (err) {
    next(err);
  }
});

// 1. Mailer Intelligence
router.get('/mailer/forwarding/:requirementId', async (req: AuthenticatedRequest, res) => {
  const ref = generateForwardingReference(req.user!.agencyId!, String(req.params.requirementId));
  res.json({ success: true, ...ref });
});

router.get('/mailer/messages/:requirementId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const messages = await InboundMessage.find({
      agencyId: req.user!.agencyId!,
      requirementId: req.params.requirementId,
    })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    res.json({ success: true, messages });
  } catch (err) {
    next(err);
  }
});

router.post('/mailer/ingest', async (req: AuthenticatedRequest, res, next) => {
  try {
    const result = await ingestForwardedEmail({
      providerDeliveryId: String(req.body.providerDeliveryId || ''),
      senderEmail: String(req.body.senderEmail || ''),
      forwardingToken: String(req.body.forwardingToken || ''),
      subject: req.body.subject,
      attachments: [],
    });
    res.json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
});

// 2. Requirement Feasibility Intelligence
router.post('/feasibility/:requirementId/analyze', async (req: AuthenticatedRequest, res, next) => {
  try {
    const snapshot = await analyzeRequirementFeasibility(String(req.params.requirementId), req.user!.agencyId!);
    res.json({ success: true, snapshot });
  } catch (err) {
    next(err);
  }
});

// 3. Customizable Recruitment Pipeline
router.get('/pipeline/statuses', async (req: AuthenticatedRequest, res, next) => {
  try {
    const statuses = await getEffectiveStatusesForAgency(req.user!.agencyId!);
    res.json({ success: true, statuses });
  } catch (err) {
    next(err);
  }
});

router.post('/pipeline/statuses', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!hasOrgPermission(req, 'manage')) {
      return res.status(403).json({ success: false, message: 'Organization management permission required.' });
    }
    const { code, displayName, semanticCategory, color, sortOrder, requiresReason, showOnDashboard } = req.body;
    if (!code || !displayName || !semanticCategory) {
      return res.status(400).json({ success: false, message: 'code, displayName, and semanticCategory are required.' });
    }
    const created = await RecruitmentStatusDefinition.create({
      scope: 'organization',
      agencyId: req.user!.agencyId!,
      code: String(code).toLowerCase().trim(),
      displayName: String(displayName).trim(),
      semanticCategory,
      color: color || '#4F46E5',
      sortOrder: Number(sortOrder ?? 100),
      requiresReason: Boolean(requiresReason),
      showOnDashboard: showOnDashboard !== false,
      isActive: true,
      version: 1,
    });
    res.status(201).json({ success: true, status: created });
  } catch (err) {
    next(err);
  }
});

router.put('/pipeline/statuses/:code', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!hasOrgPermission(req, 'manage')) {
      return res.status(403).json({ success: false, message: 'Organization management permission required.' });
    }
    const code = String(req.params.code).toLowerCase().trim();
    const agencyId = req.user!.agencyId!;
    const existingOrg = await RecruitmentStatusDefinition.findOne({ scope: 'organization', agencyId, code });
    if (!existingOrg) {
      const globalDef = await RecruitmentStatusDefinition.findOne({ scope: 'global', agencyId: null, code }).lean<any>();
      if (!globalDef) return res.status(404).json({ success: false, message: 'Status not found.' });
      const override = await RecruitmentStatusDefinition.create({
        scope: 'organization',
        agencyId,
        code,
        displayName: req.body.displayName ?? globalDef.displayName,
        semanticCategory: globalDef.semanticCategory,
        color: req.body.color ?? globalDef.color,
        sortOrder: req.body.sortOrder !== undefined ? Number(req.body.sortOrder) : globalDef.sortOrder,
        isActive: req.body.isActive !== undefined ? Boolean(req.body.isActive) : globalDef.isActive,
        showOnDashboard: req.body.showOnDashboard !== undefined ? Boolean(req.body.showOnDashboard) : globalDef.showOnDashboard,
        requiresReason: req.body.requiresReason !== undefined ? Boolean(req.body.requiresReason) : globalDef.requiresReason,
        triggerCandidateConfirmation: globalDef.triggerCandidateConfirmation,
        version: 1,
      });
      return res.json({ success: true, status: override });
    }

    if (req.body.displayName !== undefined) existingOrg.displayName = req.body.displayName;
    if (req.body.color !== undefined) existingOrg.color = req.body.color;
    if (req.body.sortOrder !== undefined) existingOrg.sortOrder = Number(req.body.sortOrder);
    if (req.body.isActive !== undefined) existingOrg.isActive = Boolean(req.body.isActive);
    if (req.body.showOnDashboard !== undefined) existingOrg.showOnDashboard = Boolean(req.body.showOnDashboard);
    if (req.body.requiresReason !== undefined) existingOrg.requiresReason = Boolean(req.body.requiresReason);
    existingOrg.version += 1;
    await existingOrg.save();
    res.json({ success: true, status: existingOrg });
  } catch (err) {
    next(err);
  }
});

router.get('/pipeline/templates', async (req: AuthenticatedRequest, res, next) => {
  try {
    const templates = await PipelineTemplate.find({
      $or: [{ scope: 'global', agencyId: null }, { scope: 'organization', agencyId: req.user!.agencyId! }],
    }).lean();
    res.json({ success: true, templates });
  } catch (err) {
    next(err);
  }
});

router.post('/pipeline/templates', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!hasOrgPermission(req, 'manage')) {
      return res.status(403).json({ success: false, message: 'Organization management permission required.' });
    }
    const { name, clientId, statusCodes, isDefault } = req.body;
    if (!name || !Array.isArray(statusCodes) || statusCodes.length === 0) {
      return res.status(400).json({ success: false, message: 'Template name and statusCodes are required.' });
    }
    const tpl = await PipelineTemplate.create({
      scope: 'organization',
      agencyId: req.user!.agencyId!,
      clientId: clientId || null,
      name: String(name).trim(),
      statusCodes,
      isDefault: Boolean(isDefault),
      version: 1,
    });
    res.status(201).json({ success: true, template: tpl });
  } catch (err) {
    next(err);
  }
});

router.post('/pipeline/transition', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!hasOrgPermission(req, 'recruit')) {
      return res.status(403).json({ success: false, message: 'Recruiting permission required.' });
    }
    const result = await transitionCandidateStatus({
      ...req.body,
      agencyId: req.user!.agencyId!,
      actorUserId: req.user!.userId,
    });
    res.json({ success: true, state: result.state, event: result.event });
  } catch (err) {
    next(err);
  }
});

router.post('/pipeline/bulk-transition', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!hasOrgPermission(req, 'recruit')) {
      return res.status(403).json({ success: false, message: 'Recruiting permission required.' });
    }
    const { items, newStatusCode, reason, notes } = req.body;
    if (!Array.isArray(items) || items.length === 0 || !newStatusCode) {
      return res.status(400).json({ success: false, message: 'items array and newStatusCode are required.' });
    }
    const results: any[] = [];
    for (const item of items.slice(0, 100)) {
      try {
        const r = await transitionCandidateStatus({
          agencyId: req.user!.agencyId!,
          actorUserId: req.user!.userId,
          requirementId: item.requirementId,
          candidateAssociationId: item.candidateAssociationId,
          sourceType: item.sourceType,
          newStatusCode,
          reason,
          notes,
        });
        results.push({ candidateAssociationId: item.candidateAssociationId, success: true, state: r.state });
      } catch (e: any) {
        results.push({ candidateAssociationId: item.candidateAssociationId, success: false, error: e.message });
      }
    }
    res.json({ success: true, results });
  } catch (err) {
    next(err);
  }
});

router.get('/pipeline/dashboard', async (req: AuthenticatedRequest, res, next) => {
  try {
    const dashboard = await getPipelineDashboard(req.user!.agencyId!, req.query as any);
    res.json({ success: true, ...dashboard });
  } catch (err) {
    next(err);
  }
});

router.get('/pipeline/history/:requirementId/:candidateAssociationId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const events = await OutcomeEvent.find({
      agencyId: req.user!.agencyId!,
      requirementId: req.params.requirementId,
      candidateAssociationId: req.params.candidateAssociationId,
    })
      .sort({ occurredAt: -1 })
      .lean();
    res.json({ success: true, events });
  } catch (err) {
    next(err);
  }
});

// 4. Hiring Outcome Intelligence
router.get('/outcomes', async (req: AuthenticatedRequest, res, next) => {
  try {
    const report = await computeHiringOutcomes(req.user!.agencyId!, req.query as any);
    res.json({ success: true, ...report });
  } catch (err) {
    next(err);
  }
});

// 5. Client Hiring DNA
router.get('/client-dna/:clientId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const dna = await computeClientHiringDna(req.user!.agencyId!, String(req.params.clientId));
    res.json({ success: true, dna });
  } catch (err) {
    next(err);
  }
});

router.patch('/client-dna/:clientId/rules/:ruleId', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!hasOrgPermission(req, 'manage') && !hasOrgPermission(req, 'assign')) {
      return res.status(403).json({ success: false, message: 'Manager or owner permission required.' });
    }
    const { status } = req.body;
    if (!['approved', 'rejected'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Status must be approved or rejected.' });
    }
    const dna = await reviewClientDnaRule(
      req.user!.agencyId!,
      String(req.params.clientId),
      String(req.params.ruleId),
      status,
      req.user!.userId
    );
    res.json({ success: true, dna });
  } catch (err) {
    next(err);
  }
});

// 6. Agency Revenue Intelligence (Finance permission required)
router.get('/revenue/summary', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!hasOrgPermission(req, 'finance')) {
      return res.status(403).json({ success: false, message: 'Finance permission required for agency revenue intelligence.' });
    }
    const summary = await getAgencyRevenueSummary(req.user!.agencyId!);
    res.json({ success: true, ...summary });
  } catch (err) {
    next(err);
  }
});

router.post('/revenue/agreements', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!hasOrgPermission(req, 'finance') && !hasOrgPermission(req, 'manage')) {
      return res.status(403).json({ success: false, message: 'Finance or management permission required.' });
    }
    const {
      clientId,
      requirementId,
      feeType,
      percentageRate,
      fixedAmountRupees,
      billingMilestone,
      replacementDays,
      paymentTermsDays,
      gstApplicable,
      validFrom,
      validUntil,
    } = req.body;
    const created = await FeeAgreement.create({
      agencyId: req.user!.agencyId!,
      clientId,
      requirementId: requirementId || undefined,
      feeType,
      percentageRate,
      fixedAmountRupees,
      billingMilestone: billingMilestone || 'onboarded',
      replacementDays: Number(replacementDays ?? 90),
      paymentTermsDays: Number(paymentTermsDays ?? 30),
      gstApplicable: gstApplicable !== false,
      validFrom: validFrom ? new Date(validFrom) : undefined,
      validUntil: validUntil ? new Date(validUntil) : undefined,
      version: 1,
      isActive: true,
    });
    res.status(201).json({ success: true, agreement: created });
  } catch (err) {
    next(err);
  }
});

router.post('/revenue/collections', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!hasOrgPermission(req, 'finance')) {
      return res.status(403).json({ success: false, message: 'Finance permission required.' });
    }
    const { invoiceId, paymentReference, amountRupees } = req.body;
    const inv = await recordAgencyCollection({
      agencyId: req.user!.agencyId!,
      invoiceId,
      paymentReference,
      amountRupees: Number(amountRupees || 0),
      recordedBy: req.user!.userId,
    });
    res.json({ success: true, invoice: inv });
  } catch (err) {
    next(err);
  }
});

router.put('/revenue/targets', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!hasOrgPermission(req, 'finance') && !hasOrgPermission(req, 'manage')) {
      return res.status(403).json({ success: false, message: 'Finance or management permission required.' });
    }
    const { periodType, periodKey, earnedTargetRupees, collectionTargetRupees } = req.body;
    if (!['monthly', 'quarterly', 'annual'].includes(periodType) || !periodKey) {
      return res.status(400).json({ success: false, message: 'Valid periodType and periodKey are required.' });
    }
    const target = await upsertRevenueTarget({
      agencyId: req.user!.agencyId!,
      periodType,
      periodKey: String(periodKey),
      earnedTargetRupees: Number(earnedTargetRupees || 0),
      collectionTargetRupees: Number(collectionTargetRupees || 0),
      updatedBy: req.user!.userId,
    });
    res.json({ success: true, target });
  } catch (err) {
    next(err);
  }
});

router.post('/revenue/invoices', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!hasOrgPermission(req, 'finance')) {
      return res.status(403).json({ success: false, message: 'Finance permission required.' });
    }
    const {
      invoiceId,
      clientId,
      requirementId,
      candidateAssociationId,
      invoiceNumber,
      invoiceDate,
      dueDate,
      baseAmountRupees,
      gstAmountRupees,
      gstRatePercent,
      applyGst,
      adjustmentRupees,
      notes,
    } = req.body;
    if (!invoiceNumber || !requirementId) {
      return res.status(400).json({ success: false, message: 'invoiceNumber and requirementId are required.' });
    }
    const invoice = await createOrFinalizeAgencyInvoice({
      agencyId: req.user!.agencyId!,
      actorUserId: req.user!.userId,
      invoiceId,
      clientId,
      requirementId,
      candidateAssociationId,
      invoiceNumber,
      invoiceDate,
      dueDate,
      baseAmountRupees: Number(baseAmountRupees || 0),
      gstAmountRupees: gstAmountRupees !== undefined ? Number(gstAmountRupees) : undefined,
      gstRatePercent: gstRatePercent !== undefined ? Number(gstRatePercent) : undefined,
      applyGst: typeof applyGst === 'boolean' ? applyGst : undefined,
      adjustmentRupees: Number(adjustmentRupees || 0),
      notes,
    });
    res.status(201).json({ success: true, invoice });
  } catch (err) {
    next(err);
  }
});

router.patch('/revenue/invoices/:id/send', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!hasOrgPermission(req, 'finance')) {
      return res.status(403).json({ success: false, message: 'Finance permission required.' });
    }
    const invoice = await markAgencyInvoiceSent(req.user!.agencyId!, String(req.params.id));
    res.json({ success: true, invoice });
  } catch (err) {
    next(err);
  }
});

export default router;
