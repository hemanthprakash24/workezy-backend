import { Router } from 'express';
import mongoose from 'mongoose';
import { AuthenticatedRequest, requireAuth } from '../middleware/auth.js';
import { ROLES } from '../config/constants.js';
import {
  AiCsoApprovalRequest,
  AiCsoEmployeeTarget,
  AiCsoError,
  AiCsoLead,
  AiCsoPartner,
  AiCsoPricingConfig,
  AiCsoPulseQuestion,
  AiCsoSchedulerState,
  AiCsoWorkspace,
  ApprovalActionType,
  assertAiCsoEntitled,
  buildRecoveryPlan,
  computeSalesForecast,
  DEFAULT_HUMAN_APPROVAL_ACTIONS,
  getPricingConfig,
  isAiCeoActiveForAgency,
  runPersistentSalesPulse,
} from '../services/aiChiefSales.js';

const router = Router();

function handleError(res: any, err: unknown, next: any) {
  if (err instanceof AiCsoError) {
    return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
  }
  return next(err);
}

async function isOwnerOrManager(req: AuthenticatedRequest): Promise<boolean> {
  const u = req.user;
  if (!u) return false;
  if (u.role === ROLES.SUPER_ADMIN || u.role === ROLES.AGENCY_ADMIN) return true;
  if (!u.agencyId || !u.userId) return false;
  const target = await AiCsoEmployeeTarget.findOne({
    agencyId: new mongoose.Types.ObjectId(u.agencyId),
    employeeUserId: new mongoose.Types.ObjectId(u.userId),
    role: { $in: ['manager', 'partner_mgr'] },
    status: 'active',
  }).lean();
  return Boolean(target);
}

function getAgencyId(req: AuthenticatedRequest): string | null {
  if (req.user?.agencyId) return String(req.user.agencyId);
  if (req.user?.role === ROLES.SUPER_ADMIN && (req.query?.agencyId || req.body?.agencyId)) {
    return String(req.query?.agencyId || req.body?.agencyId);
  }
  return null;
}

router.use(requireAuth);

// Super Admin configurable pricing
router.get('/admin/pricing', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (req.user?.role !== ROLES.SUPER_ADMIN) {
      return res.status(403).json({ success: false, message: 'Super Admin access required.' });
    }
    const pricing = await getPricingConfig();
    return res.json({ success: true, pricing });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.put('/admin/pricing', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (req.user?.role !== ROLES.SUPER_ADMIN) {
      return res.status(403).json({ success: false, message: 'Super Admin access required.' });
    }
    const { monthlyPricePaise, annualPricePaise, agencyId, agencyPricePaise, subscriptionStatus } = req.body || {};
    const update: Record<string, any> = { updatedByUserId: req.user.userId };
    if (typeof monthlyPricePaise === 'number' && monthlyPricePaise >= 0) {
      update.monthlyPricePaise = monthlyPricePaise;
    }
    if (typeof annualPricePaise === 'number' && annualPricePaise >= 0) {
      update.annualPricePaise = annualPricePaise;
    }
    const pricing = await AiCsoPricingConfig.findOneAndUpdate(
      { key: 'default' },
      { $set: update },
      { upsert: true, returnDocument: 'after' }
    ).lean();

    let updatedWorkspace = null;
    if (agencyId && mongoose.Types.ObjectId.isValid(String(agencyId))) {
      const wsUpdate: Record<string, any> = {};
      if (typeof agencyPricePaise === 'number' && agencyPricePaise >= 0) {
        wsUpdate.pricePaise = agencyPricePaise;
      }
      if (subscriptionStatus === 'active' || subscriptionStatus === 'inactive') {
        wsUpdate.subscriptionStatus = subscriptionStatus;
      }
      if (Object.keys(wsUpdate).length > 0) {
        updatedWorkspace = await AiCsoWorkspace.findOneAndUpdate(
          { agencyId: new mongoose.Types.ObjectId(String(agencyId)) },
          { $set: wsUpdate },
          { returnDocument: 'after' }
        ).lean();
      }
    }

    return res.json({ success: true, pricing, updatedWorkspace });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Workspace config
router.get('/config', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId) {
      return res.status(403).json({ success: false, message: 'Agency access required.' });
    }
    const [workspace, pricing] = await Promise.all([
      AiCsoWorkspace.findOne({ agencyId: new mongoose.Types.ObjectId(agencyId) }).lean(),
      getPricingConfig(),
    ]);
    return res.json({ success: true, workspace, pricing });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.put('/config', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || ![ROLES.AGENCY_ADMIN, ROLES.SUPER_ADMIN].includes(req.user!.role as any)) {
      return res.status(403).json({ success: false, message: 'Agency Owner or Admin access required.' });
    }
    await assertAiCsoEntitled(agencyId);
    const { companyName, industry, annualRevenueTargetPaise, salesStrategy, active, humanApprovalRequiredFor } =
      req.body || {};
    const update: Record<string, any> = {};
    if (typeof companyName === 'string' && companyName.trim()) update.companyName = companyName.trim();
    if (typeof industry === 'string') update.industry = industry.trim();
    if (typeof annualRevenueTargetPaise === 'number' && annualRevenueTargetPaise >= 0) {
      update.annualRevenueTargetPaise = annualRevenueTargetPaise;
    }
    if (typeof salesStrategy === 'string') update.salesStrategy = salesStrategy;
    if (typeof active === 'boolean') update.active = active;
    if (Array.isArray(humanApprovalRequiredFor)) {
      update.humanApprovalRequiredFor = humanApprovalRequiredFor;
    }

    const workspace = await AiCsoWorkspace.findOneAndUpdate(
      { agencyId: new mongoose.Types.ObjectId(agencyId) },
      { $set: update },
      { returnDocument: 'after' }
    ).lean();
    return res.json({ success: true, workspace });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Onboarding
router.post('/onboard', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || ![ROLES.AGENCY_ADMIN, ROLES.SUPER_ADMIN].includes(req.user!.role as any)) {
      return res.status(403).json({ success: false, message: 'Agency Owner or Admin access required to onboard AI CSO.' });
    }
    const {
      companyName,
      industry,
      annualRevenueTargetPaise,
      salesStrategy,
      humanApprovalRequiredFor,
      activateSubscription,
    } = req.body || {};

    if (!companyName || typeof annualRevenueTargetPaise !== 'number' || annualRevenueTargetPaise < 0) {
      return res.status(400).json({
        success: false,
        message: 'companyName and non-negative annualRevenueTargetPaise are required.',
      });
    }

    const pricing = await getPricingConfig();
    const existing = await AiCsoWorkspace.findOne({ agencyId: new mongoose.Types.ObjectId(agencyId) }).lean();

    // Paid-only enforcement: subscriptionStatus stays 'inactive' unless activated via Super Admin or explicit payment activation
    const subscriptionStatus =
      req.user!.role === ROLES.SUPER_ADMIN && activateSubscription === true
        ? 'active'
        : existing?.subscriptionStatus || 'inactive';

    const workspace = await AiCsoWorkspace.findOneAndUpdate(
      { agencyId: new mongoose.Types.ObjectId(agencyId) },
      {
        $set: {
          companyName: String(companyName).trim(),
          industry: typeof industry === 'string' && industry.trim() ? industry.trim() : 'General',
          annualRevenueTargetPaise,
          salesStrategy: typeof salesStrategy === 'string' ? salesStrategy : '',
          active: true,
          humanApprovalRequiredFor: Array.isArray(humanApprovalRequiredFor)
            ? humanApprovalRequiredFor
            : existing?.humanApprovalRequiredFor || [...DEFAULT_HUMAN_APPROVAL_ACTIONS],
          subscriptionStatus,
          ...(req.user!.role === ROLES.SUPER_ADMIN && activateSubscription === true ? { subscriptionLatestOrderId: null, subscriptionExpiresAt: null } : {}),
          pricePaise: existing?.pricePaise ?? pricing.monthlyPricePaise,
        },
      },
      { upsert: true, returnDocument: 'after' }
    ).lean();

    return res.status(existing ? 200 : 201).json({ success: true, workspace });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Manual activation is restricted to Super Admin; customers activate via verified captured payment.
router.post('/activate', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || req.user?.role !== ROLES.SUPER_ADMIN) {
      return res.status(403).json({ success: false, code: 'VERIFIED_PAYMENT_REQUIRED',
        message: 'AI CSO activates only after verified captured payment or Super Admin activation.' });
    }
    const workspace = await AiCsoWorkspace.findOneAndUpdate(
      { agencyId: new mongoose.Types.ObjectId(agencyId) },
      { $set: { subscriptionStatus: 'active', active: true, subscriptionExpiresAt: null, subscriptionLatestOrderId: null } },
      { returnDocument: 'after' }
    ).lean();
    if (!workspace) {
      return res.status(404).json({ success: false, message: 'Onboard AI CSO workspace before activating.' });
    }
    return res.json({ success: true, workspace });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Targets (decomposition)
router.get('/targets', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    await assertAiCsoEntitled(agencyId);

    const managerOrOwner = await isOwnerOrManager(req);
    const query: Record<string, any> = { agencyId: new mongoose.Types.ObjectId(agencyId) };
    if (!managerOrOwner) {
      query.employeeUserId = new mongoose.Types.ObjectId(req.user!.userId);
    }

    const targets = await AiCsoEmployeeTarget.find(query).sort({ createdAt: -1 }).lean();
    return res.json({ success: true, targets });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/targets', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !(await isOwnerOrManager(req))) {
      return res.status(403).json({ success: false, message: 'Owner or Sales Manager access required.' });
    }
    await assertAiCsoEntitled(agencyId);

    const {
      employeeUserId,
      managerUserId,
      name,
      role,
      monthlyTargetPaise,
      dailyCallTarget,
      dailyMeetingTarget,
      status,
    } = req.body || {};

    if (!employeeUserId || !mongoose.Types.ObjectId.isValid(String(employeeUserId)) || !name) {
      return res.status(400).json({ success: false, message: 'Valid employeeUserId and name are required.' });
    }
    if (typeof monthlyTargetPaise !== 'number' || monthlyTargetPaise < 0) {
      return res.status(400).json({ success: false, message: 'Valid monthlyTargetPaise is required.' });
    }

    const target = await AiCsoEmployeeTarget.findOneAndUpdate(
      {
        agencyId: new mongoose.Types.ObjectId(agencyId),
        employeeUserId: new mongoose.Types.ObjectId(String(employeeUserId)),
      },
      {
        $set: {
          managerUserId:
            managerUserId && mongoose.Types.ObjectId.isValid(String(managerUserId))
              ? new mongoose.Types.ObjectId(String(managerUserId))
              : undefined,
          name: String(name).trim(),
          role: ['rep', 'manager', 'partner_mgr'].includes(role) ? role : 'rep',
          monthlyTargetPaise,
          dailyCallTarget: typeof dailyCallTarget === 'number' ? dailyCallTarget : 15,
          dailyMeetingTarget: typeof dailyMeetingTarget === 'number' ? dailyMeetingTarget : 3,
          status: ['active', 'paused', 'warning'].includes(status) ? status : 'active',
        },
      },
      { upsert: true, returnDocument: 'after' }
    ).lean();

    return res.status(201).json({ success: true, target });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Leads CRM
router.get('/leads', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    await assertAiCsoEntitled(agencyId);

    const managerOrOwner = await isOwnerOrManager(req);
    const query: Record<string, any> = { agencyId: new mongoose.Types.ObjectId(agencyId) };
    if (!managerOrOwner) {
      query.assignedToUserId = new mongoose.Types.ObjectId(req.user!.userId);
    }
    const leads = await AiCsoLead.find(query).sort({ nextFollowUpAt: 1, updatedAt: -1 }).lean();
    return res.json({ success: true, leads });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/leads', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    await assertAiCsoEntitled(agencyId);

    const { assignedToUserId, customerName, company, phone, stage, valuePaise, nextFollowUpAt, notes } =
      req.body || {};

    if (!customerName || !company) {
      return res.status(400).json({ success: false, message: 'customerName and company are required.' });
    }

    const managerOrOwner = await isOwnerOrManager(req);
    const assigneeId =
      managerOrOwner && assignedToUserId && mongoose.Types.ObjectId.isValid(String(assignedToUserId))
        ? String(assignedToUserId)
        : req.user!.userId;

    const lead = await AiCsoLead.create({
      agencyId: new mongoose.Types.ObjectId(agencyId),
      assignedToUserId: new mongoose.Types.ObjectId(assigneeId),
      customerName: String(customerName).trim(),
      company: String(company).trim(),
      phone: typeof phone === 'string' ? phone.trim() : '',
      stage: ['new', 'contacted', 'qualified', 'proposal', 'won', 'lost'].includes(stage) ? stage : 'new',
      valuePaise: typeof valuePaise === 'number' && valuePaise >= 0 ? valuePaise : 0,
      nextFollowUpAt: nextFollowUpAt ? new Date(nextFollowUpAt) : new Date(Date.now() + 24 * 60 * 60 * 1000),
      notes: typeof notes === 'string' ? notes : '',
    });

    return res.status(201).json({ success: true, lead });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/leads/:id/followup', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const workspace = await assertAiCsoEntitled(agencyId);

    const leadId = String(req.params.id);
    if (!mongoose.Types.ObjectId.isValid(leadId)) {
      return res.status(400).json({ success: false, message: 'Invalid lead ID.' });
    }

    const lead = await AiCsoLead.findOne({
      _id: new mongoose.Types.ObjectId(leadId),
      agencyId: new mongoose.Types.ObjectId(agencyId),
    });
    if (!lead) {
      return res.status(404).json({ success: false, message: 'Lead not found in this agency.' });
    }

    const managerOrOwner = await isOwnerOrManager(req);
    if (!managerOrOwner && String(lead.assignedToUserId) !== req.user!.userId) {
      return res.status(403).json({ success: false, message: 'You can only update follow-ups for your assigned leads.' });
    }

    const { stage, nextFollowUpAt, notes, valuePaise, discountPct, contractChangeRequested, callsLogged, meetingsLogged } =
      req.body || {};

    // Human-approval gate for discount > 15% or contract change
    const requiredGates = workspace.humanApprovalRequiredFor || DEFAULT_HUMAN_APPROVAL_ACTIONS;
    if (typeof discountPct === 'number' && discountPct > 15 && requiredGates.includes('discount_above_15pct')) {
      const approvalRequest = await AiCsoApprovalRequest.create({
        agencyId: new mongoose.Types.ObjectId(agencyId),
        requestedByUserId: new mongoose.Types.ObjectId(req.user!.userId),
        leadId: lead._id,
        actionType: 'discount_above_15pct',
        summary: `Discount of ${discountPct}% requested for ${lead.customerName} (${lead.company})`,
        details: { discountPct, requestedStage: stage },
        status: 'pending',
      });
      return res.status(202).json({
        success: true,
        approvalRequired: true,
        code: 'HUMAN_APPROVAL_REQUIRED',
        message: 'Discounts above 15% require human owner/admin approval before applying.',
        approvalRequest,
      });
    }

    if (contractChangeRequested && requiredGates.includes('contract_change')) {
      const approvalRequest = await AiCsoApprovalRequest.create({
        agencyId: new mongoose.Types.ObjectId(agencyId),
        requestedByUserId: new mongoose.Types.ObjectId(req.user!.userId),
        leadId: lead._id,
        actionType: 'contract_change',
        summary: `Contract change requested for ${lead.customerName} (${lead.company})`,
        details: { notes },
        status: 'pending',
      });
      return res.status(202).json({
        success: true,
        approvalRequired: true,
        code: 'HUMAN_APPROVAL_REQUIRED',
        message: 'Contract changes require human owner/admin approval before applying.',
        approvalRequest,
      });
    }

    const prevStage = lead.stage;
    lead.lastFollowUpAt = new Date();
    if (nextFollowUpAt) lead.nextFollowUpAt = new Date(nextFollowUpAt);
    if (typeof notes === 'string') lead.notes = notes;
    if (typeof valuePaise === 'number' && valuePaise >= 0) lead.valuePaise = valuePaise;
    if (['new', 'contacted', 'qualified', 'proposal', 'won', 'lost'].includes(stage)) {
      lead.stage = stage;
    }
    await lead.save();

    // Update employee activity / achieved revenue if won
    const inc: Record<string, number> = {};
    if (typeof callsLogged === 'number' && callsLogged > 0) inc.callsToday = callsLogged;
    if (typeof meetingsLogged === 'number' && meetingsLogged > 0) inc.meetingsToday = meetingsLogged;
    if (prevStage !== 'won' && lead.stage === 'won' && lead.valuePaise > 0) {
      inc.achievedRevenuePaise = lead.valuePaise;
    }
    if (Object.keys(inc).length > 0) {
      await AiCsoEmployeeTarget.updateOne(
        { agencyId: new mongoose.Types.ObjectId(agencyId), employeeUserId: lead.assignedToUserId },
        { $inc: inc }
      );
    }

    return res.json({ success: true, lead });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Pulse & automatic questioning
router.post('/pulse/run', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !(await isOwnerOrManager(req))) {
      return res.status(403).json({ success: false, message: 'Owner or Sales Manager access required.' });
    }
    await assertAiCsoEntitled(agencyId);
    const summary = await runPersistentSalesPulse(agencyId, {
      isRestartRecovery: Boolean(req.body?.isRestartRecovery),
    });
    return res.json({ success: true, ...summary });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/pulse/respond', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    await assertAiCsoEntitled(agencyId);

    const { questionId, employeeResponse, correctiveAction, commitmentDueAt, markKept } = req.body || {};
    if (!questionId || !mongoose.Types.ObjectId.isValid(String(questionId)) || !employeeResponse) {
      return res.status(400).json({ success: false, message: 'Valid questionId and employeeResponse are required.' });
    }

    const question = await AiCsoPulseQuestion.findOne({
      _id: new mongoose.Types.ObjectId(String(questionId)),
      agencyId: new mongoose.Types.ObjectId(agencyId),
    });
    if (!question) {
      return res.status(404).json({ success: false, message: 'Pulse question not found in this agency.' });
    }

    const managerOrOwner = await isOwnerOrManager(req);
    if (!managerOrOwner && String(question.employeeUserId) !== req.user!.userId) {
      return res.status(403).json({ success: false, message: 'You can only respond to your own pulse questions.' });
    }

    question.employeeResponse = String(employeeResponse).trim();
    if (typeof correctiveAction === 'string') question.correctiveAction = correctiveAction.trim();
    if (commitmentDueAt) question.commitmentDueAt = new Date(commitmentDueAt);
    if (markKept === true) {
      question.commitmentStatus = 'kept';
    }
    await question.save();

    return res.json({ success: true, question });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Forecast & Recovery plan
router.get('/forecast', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const forecast = await computeSalesForecast(agencyId);
    return res.json({ success: true, forecast });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.get('/recovery-plan', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !(await isOwnerOrManager(req))) {
      return res.status(403).json({ success: false, message: 'Owner or Sales Manager access required.' });
    }
    const recoveryPlan = await buildRecoveryPlan(agencyId);
    return res.json({ success: true, recoveryPlan });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Partners
router.get('/partners', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    await assertAiCsoEntitled(agencyId);
    const partners = await AiCsoPartner.find({ agencyId: new mongoose.Types.ObjectId(agencyId) })
      .sort({ createdAt: -1 })
      .lean();
    return res.json({ success: true, partners });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/partners', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !(await isOwnerOrManager(req))) {
      return res.status(403).json({ success: false, message: 'Owner or Sales Manager access required.' });
    }
    await assertAiCsoEntitled(agencyId);
    const { partnerName, channelType, contactEmail, commissionPct } = req.body || {};
    if (!partnerName || !contactEmail) {
      return res.status(400).json({ success: false, message: 'partnerName and contactEmail are required.' });
    }
    const partner = await AiCsoPartner.create({
      agencyId: new mongoose.Types.ObjectId(agencyId),
      partnerName: String(partnerName).trim(),
      channelType: ['reseller', 'referral', 'oem', 'consultant'].includes(channelType) ? channelType : 'referral',
      contactEmail: String(contactEmail).trim().toLowerCase(),
      commissionPct: typeof commissionPct === 'number' ? commissionPct : 10,
    });
    return res.status(201).json({ success: true, partner });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Human Approval Gate
router.get('/approvals', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !(await isOwnerOrManager(req))) {
      return res.status(403).json({ success: false, message: 'Owner or Manager access required.' });
    }
    await assertAiCsoEntitled(agencyId);
    const approvals = await AiCsoApprovalRequest.find({ agencyId: new mongoose.Types.ObjectId(agencyId) })
      .sort({ createdAt: -1 })
      .lean();
    return res.json({ success: true, approvals });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/approvals', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const workspace = await assertAiCsoEntitled(agencyId);

    const { actionType, summary, targetEmployeeUserId, leadId, details, executeAutonomous } = req.body || {};
    if (!['termination', 'discount_above_15pct', 'contract_change'].includes(actionType) || !summary) {
      return res.status(400).json({ success: false, message: 'Valid actionType and summary are required.' });
    }

    const gatedActions = workspace.humanApprovalRequiredFor || DEFAULT_HUMAN_APPROVAL_ACTIONS;
    if (executeAutonomous === true && gatedActions.includes(actionType as ApprovalActionType)) {
      return res.status(403).json({
        success: false,
        code: 'HUMAN_APPROVAL_REQUIRED',
        message: `Action '${actionType}' cannot be executed autonomously without human owner approval.`,
      });
    }

    const approval = await AiCsoApprovalRequest.create({
      agencyId: new mongoose.Types.ObjectId(agencyId),
      requestedByUserId: new mongoose.Types.ObjectId(req.user!.userId),
      targetEmployeeUserId:
        targetEmployeeUserId && mongoose.Types.ObjectId.isValid(String(targetEmployeeUserId))
          ? new mongoose.Types.ObjectId(String(targetEmployeeUserId))
          : undefined,
      leadId:
        leadId && mongoose.Types.ObjectId.isValid(String(leadId))
          ? new mongoose.Types.ObjectId(String(leadId))
          : undefined,
      actionType,
      summary: String(summary).trim(),
      details,
      status: 'pending',
    });
    return res.status(201).json({ success: true, approval });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/approvals/:id/decide', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || ![ROLES.AGENCY_ADMIN, ROLES.SUPER_ADMIN].includes(req.user!.role as any)) {
      return res.status(403).json({ success: false, message: 'Only Agency Owner or Super Admin can approve gated actions.' });
    }
    await assertAiCsoEntitled(agencyId);

    const approvalId = String(req.params.id);
    if (!mongoose.Types.ObjectId.isValid(approvalId)) {
      return res.status(400).json({ success: false, message: 'Invalid approval ID.' });
    }
    const { decision, decisionNote } = req.body || {};
    if (decision !== 'approved' && decision !== 'rejected') {
      return res.status(400).json({ success: false, message: "decision must be 'approved' or 'rejected'." });
    }

    const approval = await AiCsoApprovalRequest.findOneAndUpdate(
      { _id: new mongoose.Types.ObjectId(approvalId), agencyId: new mongoose.Types.ObjectId(agencyId) },
      {
        $set: {
          status: decision,
          decidedByUserId: new mongoose.Types.ObjectId(req.user!.userId),
          decidedAt: new Date(),
          decisionNote: typeof decisionNote === 'string' ? decisionNote : '',
        },
      },
      { returnDocument: 'after' }
    ).lean();

    if (!approval) {
      return res.status(404).json({ success: false, message: 'Approval request not found in this agency.' });
    }
    return res.json({ success: true, approval });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Dashboards (strict role separation)
router.get('/dashboard/owner', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !(await isOwnerOrManager(req))) {
      return res.status(403).json({ success: false, message: 'Owner or Sales Manager access required.' });
    }
    const workspace = await assertAiCsoEntitled(agencyId);
    const oid = new mongoose.Types.ObjectId(agencyId);

    const [targets, leads, questions, approvals, partners, forecast, recoveryPlan, schedulerState, aiCeoActive] =
      await Promise.all([
        AiCsoEmployeeTarget.find({ agencyId: oid }).sort({ createdAt: -1 }).lean(),
        AiCsoLead.find({ agencyId: oid }).sort({ nextFollowUpAt: 1 }).lean(),
        AiCsoPulseQuestion.find({ agencyId: oid }).sort({ createdAt: -1 }).limit(50).lean(),
        AiCsoApprovalRequest.find({ agencyId: oid }).sort({ createdAt: -1 }).limit(20).lean(),
        AiCsoPartner.find({ agencyId: oid }).sort({ createdAt: -1 }).lean(),
        computeSalesForecast(agencyId),
        buildRecoveryPlan(agencyId),
        AiCsoSchedulerState.findOne({ key: `agency:${agencyId}` }).lean(),
        isAiCeoActiveForAgency(oid),
      ]);

    return res.json({
      success: true,
      workspace,
      targets,
      leads,
      questions,
      approvals,
      partners,
      forecast,
      recoveryPlan,
      schedulerState,
      aiCeoActive,
    });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.get('/dashboard/employee', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId) return res.status(403).json({ success: false, message: 'Agency access required.' });
    const workspace = await assertAiCsoEntitled(agencyId);
    const oid = new mongoose.Types.ObjectId(agencyId);
    const userOid = new mongoose.Types.ObjectId(req.user!.userId);

    const [myTarget, myLeads, myQuestions] = await Promise.all([
      AiCsoEmployeeTarget.findOne({ agencyId: oid, employeeUserId: userOid }).lean(),
      AiCsoLead.find({ agencyId: oid, assignedToUserId: userOid }).sort({ nextFollowUpAt: 1 }).lean(),
      AiCsoPulseQuestion.find({ agencyId: oid, employeeUserId: userOid }).sort({ createdAt: -1 }).limit(30).lean(),
    ]);

    return res.json({
      success: true,
      workspace: {
        companyName: workspace.companyName,
        industry: workspace.industry,
        salesStrategy: workspace.salesStrategy,
        subscriptionStatus: workspace.subscriptionStatus,
      },
      myTarget,
      myLeads,
      myQuestions,
    });
  } catch (err) {
    return handleError(res, err, next);
  }
});

export default router;
