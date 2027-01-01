import mongoose from 'mongoose';
import { AiCsoLead } from './aiChiefSales.js';
import {
  WorkActivityEvent,
  WorkAttendance,
  WorkEmployee,
  WorkEodReport,
  WorkLeaveRequest,
  WorkMorningPlan,
} from '../models/WorkPortal.js';
import {
  getOrCreateOrgConfig,
  getSubordinateUserIds,
  getTenantDateString,
  WorkPortalError,
} from './workOrgService.js';

const ALLOWED_PHOTO_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

export async function checkInAttendance(
  agencyId: string,
  userId: string,
  input: { workMode?: 'office' | 'field' | 'remote' | 'shift'; notes?: string }
) {
  const cfg = await getOrCreateOrgConfig(agencyId);
  const date = getTenantDateString(cfg.timezone);
  const now = new Date();
  const doc = await WorkAttendance.findOneAndUpdate(
    { agencyId, userId, date },
    {
      $setOnInsert: { checkInAt: now },
      $set: {
        workMode: input.workMode || 'office',
        status: 'checked_in',
        ...(input.notes ? { notes: input.notes } : {}),
      },
    },
    { upsert: true, returnDocument: 'after' }
  );
  return doc;
}

export async function checkOutAttendance(
  agencyId: string,
  userId: string,
  input: { notes?: string }
) {
  const cfg = await getOrCreateOrgConfig(agencyId);
  const date = getTenantDateString(cfg.timezone);
  const existing = await WorkAttendance.findOne({ agencyId, userId, date });
  if (!existing || !existing.checkInAt) {
    throw new WorkPortalError('Cannot check out before checking in today.', 400, 'NOT_CHECKED_IN');
  }
  const now = new Date();
  const totalMinutes = Math.max(0, Math.round((now.getTime() - existing.checkInAt.getTime()) / 60000));
  existing.checkOutAt = now;
  existing.status = 'checked_out';
  existing.totalMinutes = totalMinutes;
  if (input.notes) existing.notes = input.notes;
  await existing.save();
  return existing;
}

export async function upsertMorningPlan(
  agencyId: string,
  userId: string,
  input: {
    date?: string;
    plannedTargets?: Record<string, number>;
    plannedContacts?: any[];
    plannedAppointments?: any[];
    expectedCollectionsPaise?: number;
    plannedFieldVisits?: any[];
    domainTasks?: any[];
    notes?: string;
  }
) {
  const cfg = await getOrCreateOrgConfig(agencyId);
  const date = input.date || getTenantDateString(cfg.timezone);
  return WorkMorningPlan.findOneAndUpdate(
    { agencyId, userId, date },
    {
      $set: {
        plannedTargets: input.plannedTargets || {},
        plannedContacts: Array.isArray(input.plannedContacts) ? input.plannedContacts : [],
        plannedAppointments: Array.isArray(input.plannedAppointments) ? input.plannedAppointments : [],
        expectedCollectionsPaise: Math.max(0, Number(input.expectedCollectionsPaise || 0)),
        plannedFieldVisits: Array.isArray(input.plannedFieldVisits) ? input.plannedFieldVisits : [],
        domainTasks: Array.isArray(input.domainTasks) ? input.domainTasks : [],
        notes: input.notes || '',
        submittedAt: new Date(),
      },
    },
    { upsert: true, returnDocument: 'after' }
  );
}

export async function recordActivityEvent(
  agencyId: string,
  userId: string,
  input: {
    idempotencyKey?: string;
    date?: string;
    eventType: 'sales_call' | 'field_checkin' | 'domain_task' | 'collection_event';
    leadId?: string;
    customerName: string;
    companyName?: string;
    contactNumber?: string;
    occurredAt?: string | Date;
    channel?: 'call' | 'whatsapp' | 'email' | 'in_person' | 'field_visit' | 'video' | 'internal';
    response?: string;
    stage?: 'new' | 'contacted' | 'qualified' | 'demo_booked' | 'demo_completed' | 'proposal' | 'won' | 'lost' | 'task_done';
    nextAction?: string;
    nextActionDate?: string | Date;
    objections?: string[];
    outcome:
      | 'attempt'
      | 'unique_connect'
      | 'qualified'
      | 'demo_booked'
      | 'demo_completed'
      | 'converted'
      | 'booked'
      | 'enrolled'
      | 'no_answer'
      | 'not_interested'
      | 'follow_up'
      | 'task_completed'
      | 'task_blocked';
    conversionType?: 'none' | 'booking' | 'enrollment' | 'order' | 'deal_won';
    collectionStage?: 'none' | 'booked' | 'invoiced' | 'payment_verified' | 'refunded';
    valuePaise?: number;
    notes?: string;
    customFields?: Record<string, any>;
    fieldEvidence?: {
      consentGiven: boolean;
      lat?: number;
      lng?: number;
      accuracyMeters?: number;
      addressLabel?: string;
      photoEvidenceUrl?: string;
      photoMimeType?: string;
      photoSizeBytes?: number;
    };
  },
  options?: { allowVerifiedCollection?: boolean }
) {
  if (
    !options?.allowVerifiedCollection &&
    (input.collectionStage === 'payment_verified' || input.collectionStage === 'refunded')
  ) {
    throw new WorkPortalError(
      'Payment-verified collections and refunds cannot be self-reported. Use owner/finance reconciliation.',
      403,
      'REVENUE_RECONCILIATION_RESTRICTED'
    );
  }
  const cfg = await getOrCreateOrgConfig(agencyId);
  const date = input.date || getTenantDateString(cfg.timezone);
  const idempotencyKey = (input.idempotencyKey || '').trim();
  if (!idempotencyKey) {
    throw new WorkPortalError('idempotencyKey is required for canonical append-only activity events.', 400, 'IDEMPOTENCY_KEY_REQUIRED');
  }

  // Deduplicate on (agencyId, idempotencyKey)
  const existing = await WorkActivityEvent.findOne({ agencyId, idempotencyKey }).lean();
  if (existing) {
    return { event: existing, deduplicated: true };
  }

  if (!input.customerName || !input.customerName.trim()) {
    throw new WorkPortalError('customerName or task subject is required.', 400, 'CUSTOMER_NAME_REQUIRED');
  }

  // Validate field check-in consent & evidence
  let validatedFieldEvidence: any = undefined;
  if (input.eventType === 'field_checkin' || input.fieldEvidence) {
    if (!input.fieldEvidence?.consentGiven) {
      throw new WorkPortalError(
        'Explicit user consent is required for field visit location or photo check-in.',
        400,
        'FIELD_CONSENT_REQUIRED'
      );
    }
    const { lat, lng, accuracyMeters, addressLabel, photoEvidenceUrl, photoMimeType, photoSizeBytes } =
      input.fieldEvidence;
    if (lat !== undefined && (typeof lat !== 'number' || lat < -90 || lat > 90)) {
      throw new WorkPortalError('Invalid latitude.', 400, 'INVALID_LOCATION');
    }
    if (lng !== undefined && (typeof lng !== 'number' || lng < -180 || lng > 180)) {
      throw new WorkPortalError('Invalid longitude.', 400, 'INVALID_LOCATION');
    }
    if (photoEvidenceUrl) {
      if (photoMimeType && !ALLOWED_PHOTO_MIMES.has(photoMimeType)) {
        throw new WorkPortalError('Unsupported photo mime type.', 400, 'INVALID_PHOTO_TYPE');
      }
      if (photoSizeBytes !== undefined && photoSizeBytes > MAX_PHOTO_BYTES) {
        throw new WorkPortalError('Photo evidence exceeds 5MB limit.', 400, 'PHOTO_TOO_LARGE');
      }
      if (!/^https?:\/\/|^\/uploads\//i.test(photoEvidenceUrl)) {
        throw new WorkPortalError('Photo evidence must use an authorized storage URL.', 400, 'INVALID_PHOTO_URL');
      }
    }
    validatedFieldEvidence = {
      consentGiven: true,
      consentTimestamp: new Date(),
      lat,
      lng,
      accuracyMeters,
      addressLabel: addressLabel?.trim(),
      photoEvidenceUrl,
      photoMimeType,
      photoSizeBytes,
      retentionExpiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
    };
  }

  // Validate lead ownership/tenant isolation if leadId is provided
  let leadObjId: mongoose.Types.ObjectId | undefined;
  if (input.leadId) {
    if (!mongoose.Types.ObjectId.isValid(input.leadId)) {
      throw new WorkPortalError('Invalid leadId.', 400, 'INVALID_LEAD');
    }
    const lead = await AiCsoLead.findOne({ _id: input.leadId, agencyId });
    if (!lead) {
      throw new WorkPortalError('Lead not found in this organization.', 404, 'LEAD_NOT_FOUND');
    }
    leadObjId = lead._id as mongoose.Types.ObjectId;
    lead.lastFollowUpAt = new Date();
    lead.missedFollowUpCount = 0;
    if (input.nextActionDate) {
      lead.nextFollowUpAt = new Date(input.nextActionDate);
    }
    if (input.stage && ['new', 'contacted', 'qualified', 'proposal', 'won', 'lost'].includes(input.stage)) {
      lead.stage = input.stage as any;
    } else if (input.outcome === 'qualified') {
      lead.stage = 'qualified';
    } else if (input.outcome === 'converted' || input.outcome === 'booked' || input.outcome === 'enrolled') {
      lead.stage = 'won';
    }
    await lead.save();
  }

  const valuePaise = Math.max(0, Math.round(Number(input.valuePaise || 0)));

  const created = await WorkActivityEvent.create({
    agencyId,
    employeeUserId: userId,
    date,
    idempotencyKey,
    eventType: input.eventType,
    leadId: leadObjId,
    customerName: input.customerName.trim(),
    companyName: input.companyName?.trim() || '',
    contactNumber: input.contactNumber?.trim() || '',
    occurredAt: input.occurredAt ? new Date(input.occurredAt) : new Date(),
    channel: input.channel || (input.eventType === 'field_checkin' ? 'field_visit' : input.eventType === 'domain_task' ? 'internal' : 'call'),
    response: input.response?.trim() || '',
    stage: input.stage || (input.eventType === 'domain_task' ? 'task_done' : 'contacted'),
    nextAction: input.nextAction?.trim(),
    nextActionDate: input.nextActionDate ? new Date(input.nextActionDate) : undefined,
    objections: Array.isArray(input.objections) ? input.objections : [],
    outcome: input.outcome,
    conversionType: input.conversionType || 'none',
    collectionStage: input.collectionStage || 'none',
    valuePaise,
    notes: input.notes?.trim(),
    customFields: input.customFields || {},
    fieldEvidence: validatedFieldEvidence,
  });

  return { event: created.toObject(), deduplicated: false };
}

export async function reconcileCollectionEvent(
  agencyId: string,
  actorUserId: string,
  sourceEventId: string,
  input: {
    collectionStage: 'payment_verified' | 'refunded';
    valuePaise?: number;
    referenceNote?: string;
    idempotencyKey?: string;
  }
) {
  if (!mongoose.Types.ObjectId.isValid(sourceEventId)) {
    throw new WorkPortalError('Invalid source eventId.', 400, 'INVALID_EVENT_ID');
  }
  const source = await WorkActivityEvent.findOne({ _id: sourceEventId, agencyId }).lean();
  if (!source) {
    throw new WorkPortalError('Activity event not found in this organization.', 404, 'EVENT_NOT_FOUND');
  }
  const idemKey =
    (input.idempotencyKey || '').trim() || `reconcile:${sourceEventId}:${input.collectionStage}`;
  const existing = await WorkActivityEvent.findOne({ agencyId, idempotencyKey: idemKey }).lean();
  if (existing) return { event: existing, deduplicated: true };

  const cfg = await getOrCreateOrgConfig(agencyId);
  const date = source.date || getTenantDateString(cfg.timezone);
  const valuePaise = Math.max(
    0,
    Math.round(Number(input.valuePaise !== undefined ? input.valuePaise : source.valuePaise || 0))
  );

  const created = await WorkActivityEvent.create({
    agencyId,
    employeeUserId: source.employeeUserId,
    date,
    idempotencyKey: idemKey,
    eventType: 'collection_event',
    leadId: source.leadId,
    customerName: source.customerName,
    companyName: source.companyName,
    contactNumber: source.contactNumber,
    occurredAt: new Date(),
    channel: 'internal',
    response: input.referenceNote || `Reconciled by owner/admin from ${sourceEventId}`,
    stage: source.stage,
    outcome: source.outcome,
    conversionType: source.conversionType,
    collectionStage: input.collectionStage,
    valuePaise,
    notes: `Reconciled by ${actorUserId}: ${input.referenceNote || ''}`.trim(),
  });
  return { event: created.toObject(), deduplicated: false };
}

export async function computeVerifiedMetrics(agencyId: string, userId: string, date: string) {
  const events = await WorkActivityEvent.find({ agencyId, employeeUserId: userId, date }).lean();
  const uniqueConnectKeys = new Set<string>();
  const qualifiedKeys = new Set<string>();

  let attempts = 0;
  let demosBooked = 0;
  let demosCompleted = 0;
  let conversions = 0;
  let fieldCheckIns = 0;
  let domainTasksCompleted = 0;
  let bookedPaise = 0;
  let invoicedPaise = 0;
  let paymentVerifiedPaise = 0;
  let refundedPaise = 0;

  for (const ev of events) {
    const entityKey = String(ev.leadId || ev.contactNumber || ev.customerName).toLowerCase();
    if (ev.eventType === 'sales_call') attempts++;
    if (ev.eventType === 'field_checkin' && ev.fieldEvidence?.consentGiven) fieldCheckIns++;
    if (ev.eventType === 'domain_task' && ev.outcome === 'task_completed') domainTasksCompleted++;

    if (
      [
        'unique_connect',
        'qualified',
        'demo_booked',
        'demo_completed',
        'converted',
        'booked',
        'enrolled',
        'follow_up',
      ].includes(ev.outcome)
    ) {
      uniqueConnectKeys.add(entityKey);
    }
    if (
      ['qualified', 'demo_booked', 'demo_completed', 'converted', 'booked', 'enrolled'].includes(ev.outcome) ||
      ['qualified', 'proposal', 'won'].includes(ev.stage)
    ) {
      qualifiedKeys.add(entityKey);
    }
    if (ev.outcome === 'demo_booked' || ev.stage === 'demo_booked') demosBooked++;
    if (ev.outcome === 'demo_completed' || ev.stage === 'demo_completed') demosCompleted++;
    if (['converted', 'booked', 'enrolled'].includes(ev.outcome) || ev.conversionType !== 'none') {
      conversions++;
    }

    if (ev.collectionStage === 'booked') bookedPaise += ev.valuePaise || 0;
    if (ev.collectionStage === 'invoiced') invoicedPaise += ev.valuePaise || 0;
    if (ev.collectionStage === 'payment_verified') paymentVerifiedPaise += ev.valuePaise || 0;
    if (ev.collectionStage === 'refunded') refundedPaise += ev.valuePaise || 0;
  }

  return {
    totalEvents: events.length,
    attempts,
    uniqueConnects: uniqueConnectKeys.size,
    qualifiedProspects: qualifiedKeys.size,
    demosBooked,
    demosCompleted,
    conversions,
    fieldCheckIns,
    domainTasksCompleted,
    bookedPaise,
    invoicedPaise,
    paymentVerifiedPaise,
    refundedPaise,
    netVerifiedRevenuePaise: Math.max(0, paymentVerifiedPaise - refundedPaise),
  };
}

export async function computeTeamVerifiedRevenue(agencyId: string, date?: string) {
  const filter: Record<string, any> = { agencyId };
  if (date) filter.date = date;
  const events = await WorkActivityEvent.find(filter)
    .select('collectionStage valuePaise outcome conversionType eventType')
    .lean();

  let bookedPaise = 0;
  let invoicedPaise = 0;
  let paymentVerifiedPaise = 0;
  let refundedPaise = 0;

  for (const ev of events) {
    if (ev.collectionStage === 'booked') bookedPaise += ev.valuePaise || 0;
    if (ev.collectionStage === 'invoiced') invoicedPaise += ev.valuePaise || 0;
    if (ev.collectionStage === 'payment_verified') paymentVerifiedPaise += ev.valuePaise || 0;
    if (ev.collectionStage === 'refunded') refundedPaise += ev.valuePaise || 0;
  }

  return {
    bookedPaise,
    invoicedPaise,
    paymentVerifiedPaise,
    refundedPaise,
    netVerifiedRevenuePaise: Math.max(0, paymentVerifiedPaise - refundedPaise),
  };
}

export async function submitEodReport(
  agencyId: string,
  userId: string,
  input: {
    date?: string;
    selfReportedActuals?: Record<string, number>;
    missedCommitments?: string[];
    blockerReasons?: string[];
    tomorrowPlan?: string;
    supportNeeded?: string;
  }
) {
  const cfg = await getOrCreateOrgConfig(agencyId);
  const date = input.date || getTenantDateString(cfg.timezone);
  const verified = await computeVerifiedMetrics(agencyId, userId, date);
  const selfReported = input.selfReportedActuals || {};
  const discrepancies: string[] = [];

  if (typeof selfReported.calls === 'number' && selfReported.calls > verified.attempts) {
    discrepancies.push(
      `Self-reported calls (${selfReported.calls}) exceed canonical logged call events (${verified.attempts}). Only logged events are verified.`
    );
  }
  if (typeof selfReported.conversions === 'number' && selfReported.conversions > verified.conversions) {
    discrepancies.push(
      `Self-reported conversions (${selfReported.conversions}) exceed canonical logged conversions (${verified.conversions}).`
    );
  }
  if (typeof selfReported.tasks_completed === 'number' && selfReported.tasks_completed > verified.domainTasksCompleted) {
    discrepancies.push(
      `Self-reported tasks (${selfReported.tasks_completed}) exceed logged domain task events (${verified.domainTasksCompleted}).`
    );
  }

  return WorkEodReport.findOneAndUpdate(
    { agencyId, userId, date },
    {
      $set: {
        selfReportedActuals: selfReported,
        verifiedActualsSnapshot: verified,
        evidenceDiscrepancyNotes: discrepancies,
        missedCommitments: Array.isArray(input.missedCommitments) ? input.missedCommitments : [],
        blockerReasons: Array.isArray(input.blockerReasons) ? input.blockerReasons : [],
        tomorrowPlan: input.tomorrowPlan || '',
        supportNeeded: input.supportNeeded || '',
      },
    },
    { upsert: true, returnDocument: 'after' }
  );
}

export async function getMyWorkDashboard(agencyId: string, userId: string, requestedDate?: string) {
  const cfg = await getOrCreateOrgConfig(agencyId);
  const date = requestedDate || getTenantDateString(cfg.timezone);

  const [employee, attendance, morningPlan, events, eodReport, verifiedMetrics, assignedLeads, approvedLeaveToday] =
    await Promise.all([
      WorkEmployee.findOne({ agencyId, userId }).lean(),
      WorkAttendance.findOne({ agencyId, userId, date }).lean(),
      WorkMorningPlan.findOne({ agencyId, userId, date }).lean(),
      WorkActivityEvent.find({ agencyId, employeeUserId: userId, date }).sort({ occurredAt: -1 }).lean(),
      WorkEodReport.findOne({ agencyId, userId, date }).lean(),
      computeVerifiedMetrics(agencyId, userId, date),
      AiCsoLead.find({ agencyId, assignedToUserId: userId }).sort({ nextFollowUpAt: 1 }).lean(),
      WorkLeaveRequest.findOne({
        agencyId,
        employeeUserId: userId,
        status: 'approved',
        startDate: { $lte: date },
        endDate: { $gte: date },
      }).lean(),
    ]);

  const template =
    cfg.kpiTemplates.find((t) => t.key === employee?.kpiTemplateKey) ||
    cfg.kpiTemplates.find((t) => t.industryPreset === cfg.industryPreset) ||
    cfg.kpiTemplates[0];

  const isHoliday = cfg.holidays.some((h) => h.date === date);
  const dayOfWeek = new Date(`${date}T00:00:00Z`).getUTCDay();
  const isWorkingDay = cfg.workingDays.includes(dayOfWeek) && !isHoliday;

  return {
    date,
    timezone: cfg.timezone,
    isWorkingDay,
    isHoliday,
    onApprovedLeave: Boolean(approvedLeaveToday),
    approvedLeaveDuration: approvedLeaveToday?.durationType || null,
    orgConfig: {
      companyName: cfg.companyName,
      industryPreset: cfg.industryPreset,
      shiftStart: employee?.shiftStart || cfg.shiftStart,
      shiftEnd: employee?.shiftEnd || cfg.shiftEnd,
      leaveTypes: cfg.leaveTypes,
    },
    employee,
    kpiTemplate: template || null,
    attendance,
    morningPlan,
    events,
    eodReport,
    verifiedMetrics,
    assignedLeads,
  };
}

export async function getTeamEvidenceDrilldown(
  agencyId: string,
  actorUserId: string,
  date?: string,
  targetEmployeeUserId?: string
) {
  const cfg = await getOrCreateOrgConfig(agencyId);
  const targetDate = date || getTenantDateString(cfg.timezone);
  const actor = await WorkEmployee.findOne({ agencyId, userId: actorUserId }).lean();
  const actorRole = actor?.portalRole || 'employee';

  let allowedUserIds: string[] = [String(actorUserId)];
  if (['owner', 'admin', 'hr'].includes(actorRole)) {
    const all = await WorkEmployee.find({ agencyId, status: 'active' }).select('userId').lean();
    allowedUserIds = all.map((e) => String(e.userId));
  } else if (['manager', 'lead'].includes(actorRole)) {
    const subs = await getSubordinateUserIds(agencyId, actorUserId);
    allowedUserIds = [String(actorUserId), ...Array.from(subs)];
  }

  if (targetEmployeeUserId && !allowedUserIds.includes(String(targetEmployeeUserId))) {
    throw new WorkPortalError('Forbidden: You do not have authority to view this employee’s evidence.', 403, 'FORBIDDEN_EVIDENCE_ACCESS');
  }

  const filterUserIds = targetEmployeeUserId ? [targetEmployeeUserId] : allowedUserIds;
  const [employees, plans, events, eods] = await Promise.all([
    WorkEmployee.find({ agencyId, userId: { $in: filterUserIds }, status: 'active' }).lean(),
    WorkMorningPlan.find({ agencyId, userId: { $in: filterUserIds }, date: targetDate }).lean(),
    WorkActivityEvent.find({ agencyId, employeeUserId: { $in: filterUserIds }, date: targetDate })
      .sort({ occurredAt: -1 })
      .lean(),
    WorkEodReport.find({ agencyId, userId: { $in: filterUserIds }, date: targetDate }).lean(),
  ]);

  const rows = await Promise.all(
    employees.map(async (emp) => {
      const uid = String(emp.userId);
      const verified = await computeVerifiedMetrics(agencyId, uid, targetDate);
      return {
        employee: emp,
        morningPlan: plans.find((p) => String(p.userId) === uid) || null,
        eodReport: eods.find((r) => String(r.userId) === uid) || null,
        events: events.filter((ev) => String(ev.employeeUserId) === uid),
        verifiedMetrics: verified,
      };
    })
  );

  return { date: targetDate, rows };
}
