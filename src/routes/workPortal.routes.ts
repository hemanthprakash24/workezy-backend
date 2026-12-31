import { Router } from 'express';
import mongoose from 'mongoose';
import { AuthenticatedRequest, requireAuth } from '../middleware/auth.js';
import { ROLES } from '../config/constants.js';
import { AiCsoError, AiCsoLead } from '../services/aiChiefSales.js';
import {
  WorkCoveragePlan,
  WorkDailyLeadershipReport,
  WorkEmployee,
  WorkLeaveRequest,
  WorkSchedulerState,
} from '../models/WorkPortal.js';
import {
  acceptWorkInvitation,
  addDaysToDateString,
  assertSameTenantUser,
  assertWorkPortalEntitled,
  ensureWorkEmployeeForUser,
  getOrCreateOrgConfig,
  getSubordinateUserIds,
  getTenantDateString,
  getTenantEntitlements,
  INDUSTRY_KPI_TEMPLATES,
  inviteWorkEmployee,
  upsertOrgConfig,
  WorkPortalError,
} from '../services/workOrgService.js';
import {
  checkInAttendance,
  checkOutAttendance,
  getMyWorkDashboard,
  getTeamEvidenceDrilldown,
  reconcileCollectionEvent,
  recordActivityEvent,
  submitEodReport,
  upsertMorningPlan,
} from '../services/workActivityService.js';
import {
  cancelLeaveRequest,
  confirmOrEditCoveragePlan,
  decideLeaveRequest,
  generateCoveragePlan,
  getMorningLeaveBrief,
  requestLeave,
  sanitizeLeaveForViewer,
} from '../services/workLeaveService.js';
import {
  computePracticalWorkGoals,
  generateDailyLeadershipReports,
  listLeadershipThreads,
  replyToLeadershipThread,
  runProactiveSalesLeadershipPulse,
} from '../services/workLeadershipService.js';
import { runWorkPortalSchedulerTick } from '../services/workSchedulerService.js';

const router = Router();

function handleError(res: any, err: unknown, next: any) {
  if (err instanceof WorkPortalError || err instanceof AiCsoError) {
    return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
  }
  return next(err);
}

function getAgencyId(req: AuthenticatedRequest): string | null {
  if (req.user?.agencyId) return String(req.user.agencyId);
  if (req.user?.role === ROLES.SUPER_ADMIN && (req.query?.agencyId || req.body?.agencyId)) {
    return String(req.query?.agencyId || req.body?.agencyId);
  }
  return null;
}

async function resolveActorEmployee(req: AuthenticatedRequest, agencyId: string) {
  if (!req.user?.userId) return null;
  let emp: any = await WorkEmployee.findOne({ agencyId, userId: req.user.userId, status: 'active' });
  if (!emp) {
    emp = await ensureWorkEmployeeForUser(agencyId, req.user.userId);
  }
  return emp;
}

// Public: Branded employee invitation acceptance
router.post('/invitations/accept', async (req, res, next) => {
  try {
    const { token, password, fullName } = req.body || {};
    const result = await acceptWorkInvitation({ token, password, fullName });
    return res.status(201).json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Public: Industry KPI presets catalog
router.get('/presets', (_req, res) => {
  return res.json({ success: true, presets: INDUSTRY_KPI_TEMPLATES });
});

// Authenticated Cron / Super Admin Scheduler Tick (supports Render Cron Jobs without hardcoded secrets)
router.post('/scheduler/tick', async (req: any, res, next) => {
  try {
    const cronSecret = process.env.CRON_SECRET;
    const headerSecret = req.headers['x-cron-secret'];
    if (cronSecret && headerSecret === cronSecret) {
      const summary = await runWorkPortalSchedulerTick({
        now: req.body?.now ? new Date(req.body.now) : undefined,
        maxOrgsPerTick: req.body?.maxOrgsPerTick,
        isRecovery: Boolean(req.body?.isRecovery),
      });
      return res.json({ success: true, summary });
    }
    return requireAuth(req, res, async () => {
      if (req.user?.role !== ROLES.SUPER_ADMIN) {
        return res.status(403).json({ success: false, message: 'Super Admin or valid cron secret required.' });
      }
      const summary = await runWorkPortalSchedulerTick({
        now: req.body?.now ? new Date(req.body.now) : undefined,
        maxOrgsPerTick: req.body?.maxOrgsPerTick,
        isRecovery: Boolean(req.body?.isRecovery),
      });
      return res.json({ success: true, summary });
    });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.use(requireAuth);

// Entitlements & current user context
router.get('/context', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId) return res.status(403).json({ success: false, message: 'Organization access required.' });
    const entitlements = await getTenantEntitlements(agencyId);
    const employee = await resolveActorEmployee(req, agencyId);
    if (!employee) return res.status(403).json({ success: false, message: 'Active employee profile required.' });
    const orgConfig = await getOrCreateOrgConfig(agencyId);
    return res.json({ success: true, entitlements, employee, orgConfig });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Organization configuration (owner/admin/hr only for writes)
router.get('/org/config', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId) return res.status(403).json({ success: false, message: 'Organization access required.' });
    await assertWorkPortalEntitled(agencyId);
    const employee = await resolveActorEmployee(req, agencyId);
    if (!employee) return res.status(403).json({ success: false, message: 'Active employee profile required.' });
    const config = await getOrCreateOrgConfig(agencyId);
    return res.json({ success: true, config });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.put('/org/config', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) {
      return res.status(403).json({ success: false, message: 'Organization access required.' });
    }
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor || !['owner', 'admin', 'hr'].includes(actor.portalRole)) {
      return res.status(403).json({ success: false, message: 'Owner, Admin, or HR access required.' });
    }
    const b = req.body || {};
    const config = await upsertOrgConfig(agencyId, req.user.userId, {
      companyName: b.companyName,
      industryPreset: b.industryPreset,
      timezone: b.timezone,
      workingDays: b.workingDays,
      shiftStart: b.shiftStart,
      shiftEnd: b.shiftEnd,
      eodReviewTime: b.eodReviewTime,
      pulseIntervalMinutes: b.pulseIntervalMinutes,
      holidays: b.holidays,
      departments: b.departments,
      teams: b.teams,
      positions: b.positions,
      kpiTemplates: b.kpiTemplates,
      leaveTypes: b.leaveTypes,
      defaultLeaveApprovalChain: b.defaultLeaveApprovalChain,
      departmentApprovalChains: b.departmentApprovalChains,
    });
    return res.json({ success: true, config });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Employees & Invitations
router.get('/org/employees', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId) return res.status(403).json({ success: false, message: 'Organization access required.' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor) return res.status(403).json({ success: false, message: 'Active employee profile required.' });
    const employees = await WorkEmployee.find({ agencyId, status: 'active' })
      .select(
        ['owner', 'admin', 'hr'].includes(actor.portalRole)
          ? '-leaveBalances'
          : 'userId fullName portalRole departmentId teamId positionTitle reportingLeadUserId managerUserId isSalesRole'
      )
      .lean();
    return res.json({ success: true, employees });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/org/employees/invite', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) {
      return res.status(403).json({ success: false, message: 'Organization access required.' });
    }
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor || !['owner', 'admin', 'hr'].includes(actor.portalRole)) {
      return res.status(403).json({ success: false, message: 'Owner, Admin, or HR access required to invite employees.' });
    }
    const b = req.body || {};
    if (b.agencyId !== undefined || b.invitedByUserId !== undefined || b.userId !== undefined) {
      return res.status(403).json({
        success: false,
        code: 'TENANT_ACTOR_OVERRIDE_FORBIDDEN',
        message: 'Client-supplied agencyId, invitedByUserId, or userId is forbidden.',
      });
    }
    const result = await inviteWorkEmployee({
      agencyId,
      invitedByUserId: req.user.userId,
      inviterPortalRole: actor.portalRole,
      email: b.email,
      fullName: b.fullName,
      portalRole: b.portalRole,
      departmentId: b.departmentId,
      teamId: b.teamId,
      positionId: b.positionId,
      positionTitle: b.positionTitle,
      reportingLeadUserId: b.reportingLeadUserId,
      managerUserId: b.managerUserId,
      delegateApproverUserId: b.delegateApproverUserId,
      kpiTemplateKey: b.kpiTemplateKey,
      isSalesRole: b.isSalesRole,
      monthlyRevenueTargetPaise: b.monthlyRevenueTargetPaise,
      dailyTargets: b.dailyTargets,
    });
    return res.status(201).json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// My Work Portal (Employee daily workspace)
router.get('/my-work', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) {
      return res.status(403).json({ success: false, message: 'Organization access required.' });
    }
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor) return res.status(403).json({ success: false, message: 'Active employee profile required.' });
    const date = typeof req.query.date === 'string' ? req.query.date : undefined;
    const dashboard = await getMyWorkDashboard(agencyId, req.user.userId, date);
    return res.json({ success: true, ...dashboard });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Attendance Check-In / Check-Out
router.post('/attendance/check-in', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor) return res.status(403).json({ success: false, message: 'Active employee profile required.' });
    const attendance = await checkInAttendance(agencyId, req.user.userId, {
      workMode: req.body?.workMode,
      notes: req.body?.notes,
    });
    return res.json({ success: true, attendance });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/attendance/check-out', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const attendance = await checkOutAttendance(agencyId, req.user.userId, { notes: req.body?.notes });
    return res.json({ success: true, attendance });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Morning Plan
router.put('/morning-plan', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor) return res.status(403).json({ success: false, message: 'Active employee profile required.' });
    const b = req.body || {};
    const morningPlan = await upsertMorningPlan(agencyId, req.user.userId, {
      date: b.date,
      plannedTargets: b.plannedTargets,
      plannedContacts: b.plannedContacts,
      plannedAppointments: b.plannedAppointments,
      expectedCollectionsPaise: b.expectedCollectionsPaise,
      plannedFieldVisits: b.plannedFieldVisits,
      domainTasks: b.domainTasks,
      notes: b.notes,
    });
    return res.json({ success: true, morningPlan });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Canonical Append-Only Activity Event (Calls, Field Check-In, Domain Tasks, Booked/Invoiced Collections)
router.post('/activities', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor) return res.status(403).json({ success: false, message: 'Active employee profile required.' });
    const b = req.body || {};
    const result = await recordActivityEvent(
      agencyId,
      req.user.userId,
      {
        idempotencyKey: b.idempotencyKey,
        date: b.date,
        eventType: b.eventType,
        leadId: b.leadId,
        customerName: b.customerName,
        companyName: b.companyName,
        contactNumber: b.contactNumber,
        occurredAt: b.occurredAt,
        channel: b.channel,
        response: b.response,
        stage: b.stage,
        nextAction: b.nextAction,
        nextActionDate: b.nextActionDate,
        objections: b.objections,
        outcome: b.outcome,
        conversionType: b.conversionType,
        collectionStage: b.collectionStage,
        valuePaise: b.valuePaise,
        notes: b.notes,
        customFields: b.customFields,
        fieldEvidence: b.fieldEvidence,
      },
      { allowVerifiedCollection: ['owner', 'admin'].includes(actor.portalRole) }
    );
    return res.status(result.deduplicated ? 200 : 201).json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Authoritative Owner/Admin Revenue Reconciliation (payment_verified / refunded)
router.post('/activities/:id/reconcile', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor || !['owner', 'admin'].includes(actor.portalRole)) {
      return res.status(403).json({
        success: false,
        code: 'REVENUE_RECONCILIATION_RESTRICTED',
        message: 'Only Owner or Admin can reconcile verified payments and refunds.',
      });
    }
    const { collectionStage, valuePaise, referenceNote, idempotencyKey } = req.body || {};
    if (collectionStage !== 'payment_verified' && collectionStage !== 'refunded') {
      return res.status(400).json({ success: false, message: 'collectionStage must be payment_verified or refunded.' });
    }
    const result = await reconcileCollectionEvent(agencyId, req.user.userId, String(req.params.id), {
      collectionStage,
      valuePaise,
      referenceNote,
      idempotencyKey,
    });
    return res.status(result.deduplicated ? 200 : 201).json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Leads assignment / creation inside Work Portal (tenant + scope validated)
router.post('/leads', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor) return res.status(403).json({ success: false, message: 'Active employee profile required.' });
    const { customerName, company, phone, valuePaise, assignedToUserId, nextFollowUpAt, notes } = req.body || {};
    if (!customerName || !company) {
      return res.status(400).json({ success: false, message: 'customerName and company are required.' });
    }
    let targetUid = req.user.userId;
    if (assignedToUserId && String(assignedToUserId) !== String(req.user.userId)) {
      if (!['owner', 'admin', 'hr', 'manager', 'lead'].includes(actor.portalRole)) {
        return res.status(403).json({ success: false, message: 'Cannot assign leads to other employees.' });
      }
      await assertSameTenantUser(agencyId, String(assignedToUserId), 'Assigned employee');
      if (['manager', 'lead'].includes(actor.portalRole)) {
        const subs = await getSubordinateUserIds(agencyId, req.user.userId);
        if (!subs.has(String(assignedToUserId))) {
          return res.status(403).json({
            success: false,
            code: 'OUTSIDE_REPORTING_SCOPE',
            message: 'Cannot assign leads outside your reporting scope.',
          });
        }
      }
      targetUid = String(assignedToUserId);
    }
    const lead = await AiCsoLead.create({
      agencyId,
      assignedToUserId: targetUid,
      customerName: String(customerName).trim(),
      company: String(company).trim(),
      phone: phone ? String(phone).trim() : '',
      valuePaise: Math.max(0, Number(valuePaise || 0)),
      nextFollowUpAt: nextFollowUpAt ? new Date(nextFollowUpAt) : undefined,
      notes: notes || '',
    });
    return res.status(201).json({ success: true, lead });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// EOD Self-Report
router.post('/eod', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const b = req.body || {};
    const eodReport = await submitEodReport(agencyId, req.user.userId, {
      date: b.date,
      selfReportedActuals: b.selfReportedActuals,
      missedCommitments: b.missedCommitments,
      blockerReasons: b.blockerReasons,
      tomorrowPlan: b.tomorrowPlan,
      supportNeeded: b.supportNeeded,
    });
    return res.json({ success: true, eodReport });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Lead / Manager Evidence Drilldown (scoped)
router.get('/team/evidence', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor) return res.status(403).json({ success: false, message: 'Active employee profile required.' });
    const date = typeof req.query.date === 'string' ? req.query.date : undefined;
    const employeeUserId = typeof req.query.employeeUserId === 'string' ? req.query.employeeUserId : undefined;
    const data = await getTeamEvidenceDrilldown(agencyId, req.user.userId, date, employeeUserId);
    return res.json({ success: true, ...data });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Leave Requests & Multi-level Approval
router.get('/leaves/my', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const leaves = await WorkLeaveRequest.find({ agencyId, employeeUserId: req.user.userId })
      .sort({ createdAt: -1 })
      .lean();
    return res.json({ success: true, leaves });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/leaves', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor) return res.status(403).json({ success: false, message: 'Active employee profile required.' });
    const b = req.body || {};
    const leave = await requestLeave(agencyId, req.user.userId, {
      leaveTypeKey: b.leaveTypeKey,
      startDate: b.startDate,
      endDate: b.endDate,
      durationType: b.durationType,
      reason: b.reason,
      isSensitiveMedical: b.isSensitiveMedical,
    });
    return res.status(201).json({ success: true, leave });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/leaves/:id/decide', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor) return res.status(403).json({ success: false, message: 'Active employee profile required.' });
    const { decision, comment } = req.body || {};
    if (decision !== 'approved' && decision !== 'rejected') {
      return res.status(400).json({ success: false, message: 'decision must be approved or rejected.' });
    }
    const leave = await decideLeaveRequest(agencyId, req.user.userId, String(req.params.id), decision, comment);
    return res.json({ success: true, leave });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/leaves/:id/cancel', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const leave = await cancelLeaveRequest(agencyId, req.user.userId, String(req.params.id), req.body?.note);
    return res.json({ success: true, leave });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Morning Leave Brief & Team Calendar (must be registered BEFORE /leaves/:id)
router.get('/leaves/brief/morning', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor) return res.status(403).json({ success: false, message: 'Active employee profile required.' });
    const date = typeof req.query.date === 'string' ? req.query.date : undefined;
    const brief = await getMorningLeaveBrief(agencyId, req.user.userId, date);
    return res.json({ success: true, ...brief });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.get('/leaves/:id', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const paramId = String(req.params.id);
    if (!mongoose.Types.ObjectId.isValid(paramId)) {
      return res.status(400).json({ success: false, message: 'Invalid leave id.' });
    }
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor) return res.status(403).json({ success: false, message: 'Active employee profile required.' });
    const leave = await WorkLeaveRequest.findOne({ _id: paramId, agencyId }).lean();
    if (!leave) return res.status(404).json({ success: false, message: 'Leave request not found.' });

    const isSelf = String(leave.employeeUserId) === String(req.user.userId);
    const isAdminHrOwner = ['owner', 'admin', 'hr'].includes(actor.portalRole);
    const isChainApprover = (leave.approvalChain || []).some(
      (s: any) =>
        String(s.assignedApproverUserId) === String(req.user!.userId) ||
        String(s.delegateApproverUserId || '') === String(req.user!.userId)
    );
    let isReportingLeadOrMgr = false;
    if (!isSelf && !isAdminHrOwner && !isChainApprover && ['lead', 'manager'].includes(actor.portalRole)) {
      const subs = await getSubordinateUserIds(agencyId, req.user.userId);
      isReportingLeadOrMgr = subs.has(String(leave.employeeUserId));
    }

    if (!isSelf && !isAdminHrOwner && !isChainApprover && !isReportingLeadOrMgr) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_LEAVE_ACCESS',
        message: 'Forbidden: You are not authorized to view this leave request.',
      });
    }

    return res.json({
      success: true,
      leave: sanitizeLeaveForViewer(leave, req.user.userId, actor.portalRole),
    });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Previous-Evening Coverage Review & Lead Confirmation (strictly Lead/Manager/HR/Owner, scoped)
router.post('/coverage/evening-review', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor || !['owner', 'admin', 'hr', 'manager', 'lead'].includes(actor.portalRole)) {
      return res.status(403).json({ success: false, message: 'Lead, Manager, HR, or Owner access required.' });
    }
    const cfg = await getOrCreateOrgConfig(agencyId);
    const today = getTenantDateString(cfg.timezone);
    const targetDate = req.body?.targetDate || addDaysToDateString(today, 1);
    const plan = await generateCoveragePlan(agencyId, targetDate, 'evening_preview', Boolean(req.body?.isRecovery));
    return res.json({ success: true, coveragePlan: plan });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.get('/coverage/plans', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor || !['owner', 'admin', 'hr', 'manager', 'lead'].includes(actor.portalRole)) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_COVERAGE_ACCESS',
        message: 'Lead, Manager, HR, or Owner access required to view coverage plans.',
      });
    }
    const plans = await WorkCoveragePlan.find({ agencyId }).sort({ targetDate: -1 }).limit(20).lean();
    if (['owner', 'admin', 'hr'].includes(actor.portalRole)) {
      return res.json({ success: true, plans });
    }
    const subs = await getSubordinateUserIds(agencyId, req.user.userId);
    const scope = new Set([String(req.user.userId), ...Array.from(subs)]);
    const scopedPlans = plans.map((p) => ({
      ...p,
      confirmedLeaves: (p.confirmedLeaves || []).filter((l: any) => scope.has(String(l.employeeUserId))),
      pendingRiskLeaves: (p.pendingRiskLeaves || []).filter((l: any) => scope.has(String(l.employeeUserId))),
      affectedLeads: (p.affectedLeads || []).filter((l: any) => scope.has(String(l.fromUserId))),
      affectedTasks: (p.affectedTasks || []).filter((t: any) => scope.has(String(t.fromUserId))),
    }));
    return res.json({ success: true, plans: scopedPlans });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/coverage/plans/:id/confirm', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor || !['owner', 'admin', 'hr', 'manager', 'lead'].includes(actor.portalRole)) {
      return res.status(403).json({ success: false, message: 'Lead, Manager, HR, or Owner access required.' });
    }
    const plan = await confirmOrEditCoveragePlan(agencyId, req.user.userId, String(req.params.id), {
      leadReassignments: req.body?.leadReassignments,
      revisedTargetNote: req.body?.revisedTargetNote,
    });
    return res.json({ success: true, coveragePlan: plan });
  } catch (err) {
    return handleError(res, err, next);
  }
});

// Proactive AI Leadership: Pulse, Threads, Replies, Practical Goal Translation, Daily EOD Synthesis
router.post('/leadership/pulse', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor || !['owner', 'admin', 'hr', 'manager', 'lead'].includes(actor.portalRole)) {
      return res.status(403).json({ success: false, message: 'Leadership access required.' });
    }
    const result = await runProactiveSalesLeadershipPulse(
      agencyId,
      req.body?.date,
      Boolean(req.body?.isRecovery)
    );
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.get('/leadership/threads', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor) return res.status(403).json({ success: false, message: 'Active employee profile required.' });
    const threads = await listLeadershipThreads(agencyId, req.user.userId);
    return res.json({ success: true, threads });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/leadership/threads/:id/reply', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor) return res.status(403).json({ success: false, message: 'Active employee profile required.' });
    const thread = await replyToLeadershipThread(agencyId, req.user.userId, String(req.params.id), {
      message: req.body?.message,
      commitmentText: req.body?.commitmentText,
      commitmentDueAt: req.body?.commitmentDueAt,
      isHumanOverride: req.body?.isHumanOverride,
    });
    return res.json({ success: true, thread });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/leadership/goals/calculate', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const result = computePracticalWorkGoals(req.body || {});
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.post('/leadership/reports/daily', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor || !['owner', 'admin', 'hr', 'manager', 'lead'].includes(actor.portalRole)) {
      return res.status(403).json({ success: false, message: 'Leadership access required.' });
    }
    const reports = await generateDailyLeadershipReports(agencyId, req.body?.date);
    return res.json({ success: true, ...reports });
  } catch (err) {
    return handleError(res, err, next);
  }
});

router.get('/leadership/reports', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = getAgencyId(req);
    if (!agencyId || !req.user?.userId) return res.status(403).json({ success: false, message: 'Unauthorized' });
    await assertWorkPortalEntitled(agencyId);
    const actor = await resolveActorEmployee(req, agencyId);
    if (!actor || !['owner', 'admin', 'hr', 'manager', 'lead'].includes(actor.portalRole)) {
      return res.status(403).json({ success: false, message: 'Leadership access required.' });
    }
    const reports = await WorkDailyLeadershipReport.find({ agencyId }).sort({ date: -1 }).limit(30).lean();
    const schedulerStates = await WorkSchedulerState.find({ agencyId }).sort({ lastRunAt: -1 }).limit(20).lean();
    if (['owner', 'admin', 'hr'].includes(actor.portalRole)) {
      return res.json({ success: true, reports, schedulerStates });
    }
    const subs = await getSubordinateUserIds(agencyId, req.user.userId);
    const scope = new Set([String(req.user.userId), ...Array.from(subs)]);
    const scopedReports = reports.map((r) => ({
      ...r,
      summary: r.summary?.salesMetrics
        ? {
            ...r.summary,
            salesMetrics: r.summary.salesMetrics.filter((m: any) => scope.has(String(m.userId))),
          }
        : r.summary,
    }));
    return res.json({ success: true, reports: scopedReports, schedulerStates });
  } catch (err) {
    return handleError(res, err, next);
  }
});

export default router;
