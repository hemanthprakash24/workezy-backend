import mongoose from 'mongoose';
import { AiCsoLead } from './aiChiefSales.js';
import {
  IApprovalStepConfig,
  WorkCoveragePlan,
  WorkEmployee,
  WorkLeadershipThread,
  WorkLeaveRequest,
  WorkMorningPlan,
  WorkSchedulerState,
} from '../models/WorkPortal.js';
import {
  addDaysToDateString,
  assertSameTenantUser,
  getOrCreateOrgConfig,
  getSubordinateUserIds,
  getTenantDateString,
  WorkPortalError,
} from './workOrgService.js';

function datesOverlap(
  aStart: string,
  aEnd: string,
  aDur: string,
  bStart: string,
  bEnd: string,
  bDur: string
): boolean {
  if (aEnd < bStart || bEnd < aStart) return false;
  if (aStart === aEnd && bStart === bEnd && aStart === bStart) {
    if (aDur === 'first_half' && bDur === 'second_half') return false;
    if (aDur === 'second_half' && bDur === 'first_half') return false;
  }
  return true;
}

function calculateDaysCount(startDate: string, endDate: string, durationType: string): number {
  if (durationType === 'first_half' || durationType === 'second_half') {
    if (startDate !== endDate) {
      throw new WorkPortalError('Half-day leave must have matching startDate and endDate.', 400, 'INVALID_HALF_DAY');
    }
    return 0.5;
  }
  const s = new Date(`${startDate}T00:00:00Z`);
  const e = new Date(`${endDate}T00:00:00Z`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e < s) {
    throw new WorkPortalError('Invalid leave date range.', 400, 'INVALID_DATE_RANGE');
  }
  const diffDays = Math.round((e.getTime() - s.getTime()) / 86400000) + 1;
  return diffDays;
}

async function resolveApproverUserId(
  agencyId: string,
  employee: any,
  step: IApprovalStepConfig
): Promise<mongoose.Types.ObjectId | null> {
  const empUid = String(employee.userId);
  let candidate: string | null = null;

  if (step.approverRole === 'specific_user' && step.specificUserId) {
    candidate = String(step.specificUserId);
  } else if (step.approverRole === 'reporting_lead') {
    candidate = employee.reportingLeadUserId
      ? String(employee.reportingLeadUserId)
      : employee.managerUserId
        ? String(employee.managerUserId)
        : null;
  } else if (step.approverRole === 'manager') {
    candidate = employee.managerUserId ? String(employee.managerUserId) : null;
  } else if (step.approverRole === 'hr') {
    const hrEmp = await WorkEmployee.findOne({ agencyId, portalRole: 'hr', status: 'active' }).select('userId').lean();
    candidate = hrEmp ? String(hrEmp.userId) : null;
  } else if (step.approverRole === 'owner') {
    const ownerEmp = await WorkEmployee.findOne({ agencyId, portalRole: 'owner', status: 'active' }).select('userId').lean();
    candidate = ownerEmp ? String(ownerEmp.userId) : null;
  }

  // Fallback to owner/admin if not found or if candidate is self
  if (!candidate || candidate === empUid) {
    const fallback = await WorkEmployee.findOne({
      agencyId,
      portalRole: { $in: ['hr', 'admin', 'owner'] },
      userId: { $ne: employee.userId },
      status: 'active',
    })
      .select('userId')
      .lean();
    candidate = fallback ? String(fallback.userId) : null;
  }

  return candidate && candidate !== empUid ? new mongoose.Types.ObjectId(candidate) : null;
}

export async function requestLeave(
  agencyId: string,
  employeeUserId: string,
  input: {
    leaveTypeKey: string;
    startDate: string;
    endDate: string;
    durationType?: 'full_day' | 'first_half' | 'second_half';
    reason?: string;
    isSensitiveMedical?: boolean;
  }
) {
  const cfg = await getOrCreateOrgConfig(agencyId);
  const employee = await WorkEmployee.findOne({ agencyId, userId: employeeUserId, status: 'active' });
  if (!employee) {
    throw new WorkPortalError('Employee profile not found.', 404, 'EMPLOYEE_NOT_FOUND');
  }

  const leaveType = cfg.leaveTypes.find((lt) => lt.key === input.leaveTypeKey);
  if (!leaveType) {
    throw new WorkPortalError('Invalid leave type.', 400, 'INVALID_LEAVE_TYPE');
  }

  const durationType = input.durationType || 'full_day';
  if ((durationType === 'first_half' || durationType === 'second_half') && !leaveType.allowHalfDay) {
    throw new WorkPortalError(`${leaveType.name} does not allow half-day requests.`, 400, 'HALF_DAY_NOT_ALLOWED');
  }

  const daysCount = calculateDaysCount(input.startDate, input.endDate, durationType);

  // Balance check (including pending requests of same leaveTypeKey)
  const pendingSameType = await WorkLeaveRequest.find({
    agencyId,
    employeeUserId,
    leaveTypeKey: input.leaveTypeKey,
    status: 'pending',
  })
    .select('daysCount')
    .lean();
  const pendingDays = pendingSameType.reduce((sum, r) => sum + (r.daysCount || 0), 0);
  const currentBalance = Number(employee.leaveBalances?.[input.leaveTypeKey] ?? leaveType.annualQuota);
  if (leaveType.paid && currentBalance - pendingDays < daysCount) {
    throw new WorkPortalError(
      `Insufficient ${leaveType.name} balance. Available: ${Math.max(0, currentBalance - pendingDays)} days.`,
      400,
      'INSUFFICIENT_LEAVE_BALANCE'
    );
  }

  // Overlap check against pending or approved leaves
  const existingLeaves = await WorkLeaveRequest.find({
    agencyId,
    employeeUserId,
    status: { $in: ['pending', 'approved'] },
    startDate: { $lte: input.endDate },
    endDate: { $gte: input.startDate },
  }).lean();

  for (const ex of existingLeaves) {
    if (datesOverlap(input.startDate, input.endDate, durationType, ex.startDate, ex.endDate, ex.durationType)) {
      throw new WorkPortalError(
        `Leave overlaps with an existing ${ex.status} leave (${ex.startDate} to ${ex.endDate}).`,
        409,
        'OVERLAPPING_LEAVE'
      );
    }
  }

  // Resolve sequential 1-, 2-, or 3-level approval chain
  const deptChain = cfg.departmentApprovalChains?.find((d) => d.departmentId === employee.departmentId)?.chain;
  const rawChain = (deptChain && deptChain.length > 0 ? deptChain : cfg.defaultLeaveApprovalChain) || [
    { level: 1, approverRole: 'reporting_lead' },
  ];

  const resolvedChain: any[] = [];
  for (let i = 0; i < Math.min(3, rawChain.length); i++) {
    const stepCfg = rawChain[i];
    const approverId = await resolveApproverUserId(agencyId, employee, stepCfg);
    if (!approverId) continue;
    const approverEmp = await WorkEmployee.findOne({ agencyId, userId: approverId })
      .select('delegateApproverUserId')
      .lean();
    resolvedChain.push({
      level: (resolvedChain.length + 1) as 1 | 2 | 3,
      assignedApproverUserId: approverId,
      delegateApproverUserId: stepCfg.delegateUserId || approverEmp?.delegateApproverUserId || undefined,
      status: 'pending',
    });
  }

  if (resolvedChain.length === 0) {
    throw new WorkPortalError(
      'No non-self approver is configured for your leave request. Self-approval is not permitted.',
      400,
      'NO_APPROVER_CONFIGURED'
    );
  }

  const today = getTenantDateString(cfg.timezone);
  const isSameDaySudden = input.startDate === today;

  const created = await WorkLeaveRequest.create({
    agencyId,
    employeeUserId,
    leaveTypeKey: input.leaveTypeKey,
    startDate: input.startDate,
    endDate: input.endDate,
    durationType,
    daysCount,
    reason: (input.reason || '').trim(),
    isSensitiveMedical: Boolean(input.isSensitiveMedical),
    status: 'pending',
    currentStep: 1,
    totalSteps: resolvedChain.length,
    approvalChain: resolvedChain,
    history: [
      {
        action: 'submitted',
        actorUserId: new mongoose.Types.ObjectId(employeeUserId),
        timestamp: new Date(),
        note: isSameDaySudden ? 'Same-day leave request submitted' : 'Leave request submitted',
      },
    ],
    isSameDaySudden,
    version: 0,
  });

  if (isSameDaySudden) {
    await generateCoveragePlan(agencyId, today, 'sudden_leave_replan').catch(() => undefined);
  }

  return created;
}

export async function decideLeaveRequest(
  agencyId: string,
  actorUserId: string,
  leaveRequestId: string,
  decision: 'approved' | 'rejected',
  comment?: string
) {
  if (!mongoose.Types.ObjectId.isValid(leaveRequestId)) {
    throw new WorkPortalError('Invalid leaveRequestId.', 400, 'INVALID_LEAVE_ID');
  }

  const reqDoc = await WorkLeaveRequest.findOne({ _id: leaveRequestId, agencyId });
  if (!reqDoc) {
    throw new WorkPortalError('Leave request not found.', 404, 'LEAVE_NOT_FOUND');
  }
  if (reqDoc.status !== 'pending') {
    throw new WorkPortalError(`Cannot ${decision} a leave request that is already ${reqDoc.status}.`, 409, 'INVALID_STATE_TRANSITION');
  }

  // Self-approval prohibition
  if (String(reqDoc.employeeUserId) === String(actorUserId)) {
    throw new WorkPortalError('Self-approval is strictly prohibited.', 403, 'SELF_APPROVAL_FORBIDDEN');
  }

  const stepIdx = reqDoc.currentStep - 1;
  const step = reqDoc.approvalChain[stepIdx];
  if (!step || step.status !== 'pending') {
    throw new WorkPortalError('Approval step is not pending.', 409, 'INVALID_STEP_STATE');
  }

  const actorEmp = await WorkEmployee.findOne({ agencyId, userId: actorUserId, status: 'active' }).lean();
  const isAssignedApprover = String(step.assignedApproverUserId) === String(actorUserId);
  const isDelegate = step.delegateApproverUserId && String(step.delegateApproverUserId) === String(actorUserId);
  const isHrOrOwner = actorEmp && ['hr', 'owner', 'admin'].includes(actorEmp.portalRole);

  if (!isAssignedApprover && !isDelegate && !isHrOrOwner) {
    throw new WorkPortalError(
      'Forbidden: You are not the assigned approver or delegate for this approval level.',
      403,
      'UNAUTHORIZED_APPROVER'
    );
  }

  const updatedChain = reqDoc.approvalChain.map((s, idx) =>
    idx === stepIdx
      ? {
          ...s,
          status: decision,
          actedByUserId: new mongoose.Types.ObjectId(actorUserId),
          actedAt: new Date(),
          comment: comment || '',
        }
      : s
  );

  const isFinalApproval = decision === 'approved' && reqDoc.currentStep >= reqDoc.totalSteps;
  const nextStatus = decision === 'rejected' ? 'rejected' : isFinalApproval ? 'approved' : 'pending';
  const nextStep = decision === 'approved' && !isFinalApproval ? reqDoc.currentStep + 1 : reqDoc.currentStep;

  const historyEntry = {
    action: decision === 'rejected' ? 'rejected' : isFinalApproval ? 'final_approved' : `level_${reqDoc.currentStep}_approved`,
    actorUserId: new mongoose.Types.ObjectId(actorUserId),
    timestamp: new Date(),
    note: comment || '',
    level: reqDoc.currentStep,
  };

  // Optimistic concurrency guard
  const updated = await WorkLeaveRequest.findOneAndUpdate(
    {
      _id: leaveRequestId,
      agencyId,
      status: 'pending',
      currentStep: reqDoc.currentStep,
      version: reqDoc.version,
    },
    {
      $set: {
        status: nextStatus,
        currentStep: nextStep,
        approvalChain: updatedChain,
      },
      $push: { history: historyEntry },
      $inc: { version: 1 },
    },
    { returnDocument: 'after' }
  );

  if (!updated) {
    throw new WorkPortalError('Leave request was modified concurrently. Please refresh and retry.', 409, 'CONCURRENT_MODIFICATION');
  }

  // Deduct leave balance ONLY on final approval
  if (nextStatus === 'approved') {
    const emp = await WorkEmployee.findOne({ agencyId, userId: updated.employeeUserId });
    if (emp) {
      const bal = Number(emp.leaveBalances?.[updated.leaveTypeKey] ?? 0);
      emp.leaveBalances = {
        ...(emp.leaveBalances || {}),
        [updated.leaveTypeKey]: Math.max(0, bal - updated.daysCount),
      };
      emp.markModified('leaveBalances');
      await emp.save();
    }
    const cfg = await getOrCreateOrgConfig(agencyId);
    const today = getTenantDateString(cfg.timezone);
    if (updated.startDate === today) {
      await generateCoveragePlan(agencyId, today, 'sudden_leave_replan').catch(() => undefined);
    }
  }

  return updated;
}

export async function cancelLeaveRequest(
  agencyId: string,
  actorUserId: string,
  leaveRequestId: string,
  note?: string
) {
  if (!mongoose.Types.ObjectId.isValid(leaveRequestId)) {
    throw new WorkPortalError('Invalid leaveRequestId.', 400, 'INVALID_LEAVE_ID');
  }
  const reqDoc = await WorkLeaveRequest.findOne({ _id: leaveRequestId, agencyId });
  if (!reqDoc) {
    throw new WorkPortalError('Leave request not found.', 404, 'LEAVE_NOT_FOUND');
  }
  const actorEmp = await WorkEmployee.findOne({ agencyId, userId: actorUserId, status: 'active' }).lean();
  const isSelf = String(reqDoc.employeeUserId) === String(actorUserId);
  const isHrOrOwner = actorEmp && ['hr', 'owner', 'admin'].includes(actorEmp.portalRole);
  if (!isSelf && !isHrOrOwner) {
    throw new WorkPortalError('Forbidden: Only the employee or HR/Owner can cancel this leave.', 403, 'FORBIDDEN');
  }
  if (!['pending', 'approved'].includes(reqDoc.status)) {
    throw new WorkPortalError(`Cannot cancel a leave request that is ${reqDoc.status}.`, 409, 'INVALID_STATE_TRANSITION');
  }

  const wasApproved = reqDoc.status === 'approved';
  const updated = await WorkLeaveRequest.findOneAndUpdate(
    { _id: leaveRequestId, agencyId, status: reqDoc.status, version: reqDoc.version },
    {
      $set: {
        status: 'cancelled',
        cancelledAt: new Date(),
        cancelledByUserId: new mongoose.Types.ObjectId(actorUserId),
      },
      $push: {
        history: {
          action: 'cancelled',
          actorUserId: new mongoose.Types.ObjectId(actorUserId),
          timestamp: new Date(),
          note: note || 'Cancelled by user',
        },
      },
      $inc: { version: 1 },
    },
    { returnDocument: 'after' }
  );
  if (!updated) {
    throw new WorkPortalError('Leave request was modified concurrently.', 409, 'CONCURRENT_MODIFICATION');
  }

  if (wasApproved) {
    const emp = await WorkEmployee.findOne({ agencyId, userId: updated.employeeUserId });
    if (emp) {
      const bal = Number(emp.leaveBalances?.[updated.leaveTypeKey] ?? 0);
      emp.leaveBalances = {
        ...(emp.leaveBalances || {}),
        [updated.leaveTypeKey]: bal + updated.daysCount,
      };
      emp.markModified('leaveBalances');
      await emp.save();
    }
  }

  return updated;
}

export function sanitizeLeaveForViewer<T extends { employeeUserId: any; isSensitiveMedical?: boolean; reason?: string }>(
  leave: T,
  viewerUserId: string,
  viewerPortalRole: string
): T {
  const isOwnerOrHr = ['owner', 'hr'].includes(viewerPortalRole);
  const isSelf = String(leave.employeeUserId) === String(viewerUserId);
  if (leave.isSensitiveMedical && !isOwnerOrHr && !isSelf) {
    return { ...leave, reason: '[Private Medical Reason - Restricted]' };
  }
  return leave;
}

export async function getMorningLeaveBrief(agencyId: string, viewerUserId: string, requestedDate?: string) {
  const cfg = await getOrCreateOrgConfig(agencyId);
  const today = requestedDate || getTenantDateString(cfg.timezone);
  const futureEnd = addDaysToDateString(today, 14);

  const [viewerEmp, allEmployees, todayApproved, todayPending, futureLeaves, pendingForApprover] = await Promise.all([
    WorkEmployee.findOne({ agencyId, userId: viewerUserId }).lean(),
    WorkEmployee.find({ agencyId, status: 'active' }).lean(),
    WorkLeaveRequest.find({
      agencyId,
      status: 'approved',
      startDate: { $lte: today },
      endDate: { $gte: today },
    }).lean(),
    WorkLeaveRequest.find({
      agencyId,
      status: 'pending',
      startDate: { $lte: today },
      endDate: { $gte: today },
    }).lean(),
    WorkLeaveRequest.find({
      agencyId,
      status: { $in: ['approved', 'pending'] },
      startDate: { $lte: futureEnd },
      endDate: { $gte: today },
    })
      .sort({ startDate: 1 })
      .lean(),
    WorkLeaveRequest.find({ agencyId, status: 'pending' }).sort({ createdAt: -1 }).lean(),
  ]);

  const viewerRole = viewerEmp?.portalRole || 'employee';
  let scopedUserIds: Set<string> | null = null;
  if (!['owner', 'admin', 'hr'].includes(viewerRole)) {
    if (['manager', 'lead'].includes(viewerRole)) {
      const subs = await getSubordinateUserIds(agencyId, viewerUserId);
      scopedUserIds = new Set([String(viewerUserId), ...Array.from(subs)]);
    } else {
      scopedUserIds = new Set([String(viewerUserId)]);
    }
  }

  const scopedEmployees = scopedUserIds
    ? allEmployees.filter((e) => scopedUserIds!.has(String(e.userId)))
    : allEmployees;
  const empNameMap = new Map(allEmployees.map((e) => [String(e.userId), e.fullName]));
  const onLeaveUserIds = new Set(todayApproved.map((l) => String(l.employeeUserId)));
  const availableStaff = scopedEmployees.filter((e) => !onLeaveUserIds.has(String(e.userId)));

  const scopedTodayApproved = scopedUserIds
    ? todayApproved.filter((l) => scopedUserIds!.has(String(l.employeeUserId)))
    : todayApproved;
  const scopedTodayPending = scopedUserIds
    ? todayPending.filter((l) => scopedUserIds!.has(String(l.employeeUserId)))
    : todayPending;
  const scopedFutureLeaves = scopedUserIds
    ? futureLeaves.filter((l) => scopedUserIds!.has(String(l.employeeUserId)))
    : futureLeaves;

  const myPendingApprovals = pendingForApprover
    .filter((req) => {
      if (['owner', 'hr', 'admin'].includes(viewerRole)) return String(req.employeeUserId) !== String(viewerUserId);
      const step = req.approvalChain[req.currentStep - 1];
      return (
        step &&
        step.status === 'pending' &&
        (String(step.assignedApproverUserId) === String(viewerUserId) ||
          String(step.delegateApproverUserId || '') === String(viewerUserId))
      );
    })
    .map((l) => ({
      ...sanitizeLeaveForViewer(l, viewerUserId, viewerRole),
      employeeName: empNameMap.get(String(l.employeeUserId)) || 'Employee',
    }));

  return {
    date: today,
    totalActiveStaff: scopedEmployees.length,
    availableStaffCount: availableStaff.length,
    onLeaveToday: scopedTodayApproved.map((l) => ({
      leaveRequestId: String(l._id),
      employeeUserId: String(l.employeeUserId),
      employeeName: empNameMap.get(String(l.employeeUserId)) || 'Employee',
      durationType: l.durationType,
      leaveTypeKey: l.leaveTypeKey,
      isSensitiveMedical: Boolean(l.isSensitiveMedical),
    })),
    pendingRisksToday: scopedTodayPending.map((l) => ({
      leaveRequestId: String(l._id),
      employeeUserId: String(l.employeeUserId),
      employeeName: empNameMap.get(String(l.employeeUserId)) || 'Employee',
      currentStep: l.currentStep,
      totalSteps: l.totalSteps,
    })),
    availableStaff: availableStaff.map((e) => ({
      userId: String(e.userId),
      fullName: e.fullName,
      portalRole: e.portalRole,
      departmentId: e.departmentId,
    })),
    myPendingApprovals,
    futureCalendar: scopedFutureLeaves.map((l) => ({
      ...sanitizeLeaveForViewer(l, viewerUserId, viewerRole),
      employeeName: empNameMap.get(String(l.employeeUserId)) || 'Employee',
    })),
  };
}

export async function generateCoveragePlan(
  agencyId: string,
  targetDate: string,
  planType: 'evening_preview' | 'morning_brief' | 'sudden_leave_replan',
  isRecovery = false
) {
  const schedulerKey = `${agencyId}:${planType}:${targetDate}`;
  await WorkSchedulerState.findOneAndUpdate(
    { key: schedulerKey },
    {
      $setOnInsert: { agencyId, jobType: planType, targetDate, status: 'completed' },
      $set: { lastRunAt: new Date() },
      $inc: { runsCount: 1, recoveredAfterRestartCount: isRecovery ? 1 : 0 },
    },
    { upsert: true, returnDocument: 'after' }
  );

  const [allEmployees, approvedLeaves, pendingLeaves] = await Promise.all([
    WorkEmployee.find({ agencyId, status: 'active' }).lean(),
    WorkLeaveRequest.find({
      agencyId,
      status: 'approved',
      startDate: { $lte: targetDate },
      endDate: { $gte: targetDate },
    }).lean(),
    WorkLeaveRequest.find({
      agencyId,
      status: 'pending',
      startDate: { $lte: targetDate },
      endDate: { $gte: targetDate },
    }).lean(),
  ]);

  const empMap = new Map(allEmployees.map((e) => [String(e.userId), e]));
  const leaveUserIds = approvedLeaves.map((l) => l.employeeUserId);
  const leaveUidSet = new Set(leaveUserIds.map((id) => String(id)));
  const availableStaff = allEmployees.filter((e) => !leaveUidSet.has(String(e.userId)));

  // Find leads and tasks affected by confirmed leaves
  const [leadsOfAbsent, plansOfAbsent] = await Promise.all([
    leaveUserIds.length > 0
      ? AiCsoLead.find({
          agencyId,
          assignedToUserId: { $in: leaveUserIds },
          stage: { $nin: ['won', 'lost'] },
        }).lean()
      : Promise.resolve([]),
    leaveUserIds.length > 0
      ? WorkMorningPlan.find({ agencyId, userId: { $in: leaveUserIds }, date: targetDate }).lean()
      : Promise.resolve([]),
  ]);

  const backupEmployee = availableStaff.find((e) => e.isSalesRole) || availableStaff[0];

  const affectedLeads = leadsOfAbsent.map((lead, idx) => {
    const salesPool = availableStaff.filter((e) => e.isSalesRole);
    const suggested = salesPool.length > 0 ? salesPool[idx % salesPool.length] : backupEmployee;
    return {
      leadId: lead._id,
      customerName: lead.customerName,
      company: lead.company,
      fromUserId: lead.assignedToUserId,
      suggestedToUserId: suggested?.userId,
      status: 'suggested' as const,
    };
  });

  const affectedTasks = plansOfAbsent.flatMap((p) =>
    (p.domainTasks || []).map((t, idx) => ({
      title: t.title,
      fromUserId: p.userId,
      suggestedToUserId: availableStaff[idx % Math.max(1, availableStaff.length)]?.userId,
      status: 'suggested' as const,
    }))
  );

  const totalStaffCount = allEmployees.length;
  const availableStaffCount = availableStaff.length;
  const coverageRatioPct = totalStaffCount > 0 ? Math.round((availableStaffCount / totalStaffCount) * 100) : 100;

  const revisedTargetNote =
    approvedLeaves.length === 0 && pendingLeaves.length === 0
      ? `Full team (${availableStaffCount}/${totalStaffCount}) available for ${targetDate}. Standard targets apply.`
      : `${approvedLeaves.length} confirmed leave(s) and ${pendingLeaves.length} pending leave risk(s) for ${targetDate}. ` +
        `Coverage: ${availableStaffCount}/${totalStaffCount} (${coverageRatioPct}%). ` +
        (coverageRatioPct < 70
          ? 'Insufficient coverage detected: recommend prorating daily team target and prioritizing high-value follow-ups.'
          : 'Recommend reassigning affected leads/tasks to available staff and confirming handover.');

  const plan = await WorkCoveragePlan.findOneAndUpdate(
    { agencyId, targetDate, planType },
    {
      $set: {
        confirmedLeaves: approvedLeaves.map((l) => ({
          employeeUserId: l.employeeUserId,
          employeeName: empMap.get(String(l.employeeUserId))?.fullName || 'Employee',
          departmentId: empMap.get(String(l.employeeUserId))?.departmentId,
          durationType: l.durationType,
          isSensitiveMedical: Boolean(l.isSensitiveMedical),
        })),
        pendingRiskLeaves: pendingLeaves.map((l) => ({
          employeeUserId: l.employeeUserId,
          employeeName: empMap.get(String(l.employeeUserId))?.fullName || 'Employee',
          leaveRequestId: l._id,
          currentStep: l.currentStep,
        })),
        availableStaffCount,
        totalStaffCount,
        coverageRatioPct,
        affectedLeads,
        affectedTasks,
        revisedTargetNote,
      },
    },
    { upsert: true, returnDocument: 'after' }
  );

  // Notify human lead via deduplicated thread if there are confirmed or pending leaves
  if (approvedLeaves.length > 0 || pendingLeaves.length > 0) {
    const leadUser =
      allEmployees.find((e) => e.portalRole === 'lead' || e.portalRole === 'manager') ||
      allEmployees.find((e) => e.portalRole === 'owner');
    if (leadUser) {
      const dedupKey = `coverage:${planType}:${targetDate}:${approvedLeaves.length}:${pendingLeaves.length}`;
      const namesList = approvedLeaves
        .map((l) => empMap.get(String(l.employeeUserId))?.fullName || 'Employee')
        .join(', ');
      const msg =
        planType === 'sudden_leave_replan'
          ? `Sudden same-day leave alert (${targetDate}): ${namesList} unavailable. ${affectedLeads.length} lead(s) need handover. Please confirm or edit reassignment.`
          : `Evening Coverage Review for ${targetDate}: ${approvedLeaves.length} confirmed leave(s)${namesList ? ` (${namesList})` : ''}, ${pendingLeaves.length} pending risk(s). ${revisedTargetNote}`;

      await WorkLeadershipThread.findOneAndUpdate(
        { agencyId, dedupKey },
        {
          $setOnInsert: {
            agencyId,
            employeeUserId: leadUser.userId,
            date: targetDate,
            topic: 'leave_handover',
            sourceChef: 'ai_ceo',
            dedupKey,
            status: 'awaiting_lead',
            escalatedTo: ['lead'],
            recommendation: {
              type: 'handover',
              summary: revisedTargetNote,
            },
            messages: [
              {
                id: `${Date.now()}`,
                senderType: 'ai_ceo',
                content: msg,
                createdAt: new Date(),
              },
            ],
          },
        },
        { upsert: true, returnDocument: 'after' }
      );
    }
  }

  return plan;
}

export async function confirmOrEditCoveragePlan(
  agencyId: string,
  actorUserId: string,
  planId: string,
  input: {
    leadReassignments?: Array<{ leadId: string; reassignedToUserId: string }>;
    revisedTargetNote?: string;
  }
) {
  const plan = await WorkCoveragePlan.findOne({ _id: planId, agencyId });
  if (!plan) {
    throw new WorkPortalError('Coverage plan not found.', 404, 'COVERAGE_PLAN_NOT_FOUND');
  }

  const actorEmp = await WorkEmployee.findOne({ agencyId, userId: actorUserId, status: 'active' }).lean();
  const actorRole = actorEmp?.portalRole || 'employee';
  const isOrgWide = ['owner', 'admin', 'hr'].includes(actorRole);
  const scopedSubs = isOrgWide ? null : await getSubordinateUserIds(agencyId, actorUserId);

  if (Array.isArray(input.leadReassignments)) {
    for (const r of input.leadReassignments) {
      if (!mongoose.Types.ObjectId.isValid(r.leadId) || !mongoose.Types.ObjectId.isValid(r.reassignedToUserId)) {
        throw new WorkPortalError('Invalid leadId or reassignedToUserId.', 400, 'INVALID_REASSIGNMENT');
      }
      await assertSameTenantUser(agencyId, r.reassignedToUserId, 'Reassigned teammate');
      const item = plan.affectedLeads.find((al) => String(al.leadId) === String(r.leadId));
      if (!item) {
        throw new WorkPortalError('Lead is not part of this coverage plan.', 400, 'LEAD_NOT_IN_PLAN');
      }
      if (!isOrgWide && scopedSubs && !scopedSubs.has(String(item.fromUserId))) {
        throw new WorkPortalError('Forbidden: Lead is outside your reporting scope.', 403, 'OUTSIDE_REPORTING_SCOPE');
      }
      await AiCsoLead.updateOne(
        { _id: r.leadId, agencyId },
        { $set: { assignedToUserId: new mongoose.Types.ObjectId(r.reassignedToUserId) } }
      );
      item.reassignedToUserId = new mongoose.Types.ObjectId(r.reassignedToUserId);
      item.status = 'edited';
    }
  } else {
    // Confirm all suggested reassignments within actor's scope
    for (const item of plan.affectedLeads) {
      if (!isOrgWide && scopedSubs && !scopedSubs.has(String(item.fromUserId))) continue;
      if (item.suggestedToUserId) {
        await AiCsoLead.updateOne(
          { _id: item.leadId, agencyId },
          { $set: { assignedToUserId: item.suggestedToUserId } }
        );
        item.reassignedToUserId = item.suggestedToUserId;
        item.status = 'confirmed';
      }
    }
  }

  if (input.revisedTargetNote) plan.revisedTargetNote = input.revisedTargetNote;
  plan.leadConfirmed = true;
  plan.confirmedByUserId = new mongoose.Types.ObjectId(actorUserId);
  plan.confirmedAt = new Date();
  plan.markModified('affectedLeads');
  await plan.save();

  return plan;
}
