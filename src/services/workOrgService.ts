import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { Agency } from '../models/Agency.js';
import { Organization } from '../models/Organization.js';
import { User } from '../models/User.js';
import { AuditLog } from '../models/AuditLog.js';
import { ROLES } from '../config/constants.js';
import { AiCsoWorkspace, AiCsoEmployeeTarget, AiCsoError } from './aiChiefSales.js';
import { AiCeoService } from './aiCeoService.js';
import { AiCeoEmployeeProfile } from '../models/AiCeo.js';
import { NotificationDeliveryService } from './notificationDeliveryService.js';
import { financialTransaction } from './financialTransaction.js';
import {
  IKpiTemplateDef,
  IndustryPreset,
  IWorkEmployee,
  PortalRole,
  WorkEmployee,
  WorkInvitation,
  WorkOrganizationConfig,
} from '../models/WorkPortal.js';

export class WorkPortalError extends Error {
  statusCode: number;
  code: string;
  constructor(message: string, statusCode = 400, code = 'WORK_PORTAL_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const INDUSTRY_KPI_TEMPLATES: Record<IndustryPreset, IKpiTemplateDef> = {
  it: {
    key: 'it_delivery',
    name: 'IT & Software Delivery',
    industryPreset: 'it',
    isSalesRole: false,
    metrics: [
      { key: 'tasks_completed', label: 'Tickets / Tasks Closed', unit: 'tickets', defaultDailyTarget: 4 },
      { key: 'prs_reviewed', label: 'PRs Reviewed / Merged', unit: 'prs', defaultDailyTarget: 2 },
      { key: 'deployments', label: 'Builds / Deployments', unit: 'runs', defaultDailyTarget: 1 },
    ],
    customFields: [
      { key: 'sprint_id', label: 'Sprint / Module', type: 'text', required: false },
      { key: 'severity_p1_resolved', label: 'P1 Incidents Resolved', type: 'number', required: false },
    ],
  },
  mill: {
    key: 'mill_operations',
    name: 'Paper / Textile / Spinning Mill',
    industryPreset: 'mill',
    isSalesRole: false,
    metrics: [
      { key: 'production_kg', label: 'Production Output', unit: 'kg', defaultDailyTarget: 500 },
      { key: 'machine_uptime_pct', label: 'Machine / Loom Uptime', unit: '%', defaultDailyTarget: 92 },
      { key: 'quality_checks', label: 'Quality Batch Checks', unit: 'batches', defaultDailyTarget: 6 },
    ],
    customFields: [
      { key: 'shift_code', label: 'Shift (A/B/C)', type: 'select', options: ['Shift A', 'Shift B', 'Shift C'] },
      { key: 'downtime_minutes', label: 'Unplanned Downtime (mins)', type: 'number' },
      { key: 'grade_a_pct', label: 'Grade-A Output %', type: 'number' },
    ],
  },
  shop: {
    key: 'shop_retail',
    name: 'Retail & Shop Floor',
    industryPreset: 'shop',
    isSalesRole: true,
    metrics: [
      { key: 'walkin_customers', label: 'Walk-in Customers Assisted', unit: 'customers', defaultDailyTarget: 20 },
      { key: 'bills_closed', label: 'Invoices / Bills Closed', unit: 'bills', defaultDailyTarget: 10 },
      { key: 'stock_audits', label: 'Shelf / Stock Checks', unit: 'checks', defaultDailyTarget: 2 },
    ],
    customFields: [
      { key: 'counter_name', label: 'Counter / Section', type: 'text' },
      { key: 'stock_shortage_flagged', label: 'Stock Shortage Flagged', type: 'boolean' },
    ],
  },
  construction: {
    key: 'construction_site',
    name: 'Construction & Site Engineering',
    industryPreset: 'construction',
    isSalesRole: false,
    metrics: [
      { key: 'site_inspections', label: 'Site Inspections Completed', unit: 'inspections', defaultDailyTarget: 3 },
      { key: 'safety_briefings', label: 'Safety Toolbox Talks', unit: 'sessions', defaultDailyTarget: 1 },
      { key: 'work_packages_done', label: 'Work Packages Verified', unit: 'packages', defaultDailyTarget: 4 },
    ],
    customFields: [
      { key: 'site_name', label: 'Site / Block Name', type: 'text' },
      { key: 'material_delay', label: 'Material Delay Reported', type: 'boolean' },
    ],
  },
  manufacturing: {
    key: 'manufacturing_plant',
    name: 'Manufacturing & Plant Floor',
    industryPreset: 'manufacturing',
    isSalesRole: false,
    metrics: [
      { key: 'units_produced', label: 'Units Produced', unit: 'units', defaultDailyTarget: 200 },
      { key: 'qa_pass_count', label: 'QA Passed Units', unit: 'units', defaultDailyTarget: 195 },
      { key: 'line_checks', label: 'Line Safety & Calibration', unit: 'checks', defaultDailyTarget: 3 },
    ],
    customFields: [
      { key: 'line_number', label: 'Production Line', type: 'text' },
      { key: 'scrap_units', label: 'Scrap / Rework Units', type: 'number' },
    ],
  },
  recruiting: {
    key: 'recruiting_agency',
    name: 'Recruiting & Staffing Agency',
    industryPreset: 'recruiting',
    isSalesRole: false,
    metrics: [
      { key: 'profiles_screened', label: 'Profiles Screened', unit: 'profiles', defaultDailyTarget: 15 },
      { key: 'client_submissions', label: 'Client Submissions', unit: 'submissions', defaultDailyTarget: 5 },
      { key: 'interviews_coordinated', label: 'Interviews Coordinated', unit: 'interviews', defaultDailyTarget: 3 },
    ],
    customFields: [
      { key: 'requirement_code', label: 'Requirement / Role Code', type: 'text' },
    ],
  },
  field_sales: {
    key: 'field_sales',
    name: 'Field Sales & Territory',
    industryPreset: 'field_sales',
    isSalesRole: true,
    metrics: [
      { key: 'field_visits', label: 'Client Field Visits', unit: 'visits', defaultDailyTarget: 6 },
      { key: 'calls_made', label: 'Follow-up Calls', unit: 'calls', defaultDailyTarget: 12 },
      { key: 'demos_completed', label: 'Demos / Proposals', unit: 'demos', defaultDailyTarget: 2 },
    ],
    customFields: [
      { key: 'territory_zone', label: 'Territory / Route', type: 'text' },
    ],
  },
  tele_sales: {
    key: 'tele_sales',
    name: 'Tele-Sales & Inside Sales',
    industryPreset: 'tele_sales',
    isSalesRole: true,
    metrics: [
      { key: 'calls_made', label: 'Outbound Call Attempts', unit: 'calls', defaultDailyTarget: 35 },
      { key: 'unique_connects', label: 'Unique Connects', unit: 'connects', defaultDailyTarget: 12 },
      { key: 'demos_booked', label: 'Demos Booked', unit: 'demos', defaultDailyTarget: 3 },
    ],
    customFields: [
      { key: 'campaign_name', label: 'Campaign / List', type: 'text' },
    ],
  },
  education: {
    key: 'education_counselling',
    name: 'Education & Student Counselling',
    industryPreset: 'education',
    isSalesRole: true,
    metrics: [
      { key: 'student_calls', label: 'Student / Parent Calls', unit: 'calls', defaultDailyTarget: 25 },
      { key: 'counselling_sessions', label: 'Counselling Sessions', unit: 'sessions', defaultDailyTarget: 6 },
      { key: 'enrollments', label: 'Confirmed Enrollments', unit: 'enrollments', defaultDailyTarget: 2 },
    ],
    customFields: [
      { key: 'course_program', label: 'Program / Intake', type: 'text' },
    ],
  },
  general: {
    key: 'general_ops',
    name: 'General Operations',
    industryPreset: 'general',
    isSalesRole: false,
    metrics: [
      { key: 'tasks_completed', label: 'Tasks Completed', unit: 'tasks', defaultDailyTarget: 5 },
      { key: 'checklists_done', label: 'Checklists Verified', unit: 'checklists', defaultDailyTarget: 2 },
    ],
    customFields: [],
  },
};

export function getTenantDateString(timezone = 'Asia/Kolkata', date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const y = parts.find((p) => p.type === 'year')?.value || '2026';
    const m = parts.find((p) => p.type === 'month')?.value || '01';
    const d = parts.find((p) => p.type === 'day')?.value || '01';
    return `${y}-${m}-${d}`;
  } catch {
    return new Date(date.getTime() + 19800000).toISOString().slice(0, 10);
  }
}

export function addDaysToDateString(dateStr: string, days: number): string {
  const dt = new Date(`${dateStr}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export async function getTenantEntitlements(agencyId: string) {
  if (!mongoose.Types.ObjectId.isValid(agencyId)) {
    throw new WorkPortalError('Invalid organization identifier.', 400, 'INVALID_AGENCY');
  }
  const [agency, csoWorkspace, org] = await Promise.all([
    Agency.findById(agencyId).select('name productAccountType aiCeoRental verificationStatus subscriptionStatus').lean<any>(),
    AiCsoWorkspace.findOne({ agencyId }).select('active subscriptionStatus subscriptionExpiresAt').lean<any>(),
    Organization.findOne({ agencyId }).select('plan expiresAt graceExpiresAt').lean<any>(),
  ]);
  if (!agency) {
    throw new WorkPortalError('Organization not found.', 404, 'AGENCY_NOT_FOUND');
  }

  const now = Date.now();
  const aiCsoActive = Boolean(
    csoWorkspace &&
      csoWorkspace.active &&
      csoWorkspace.subscriptionStatus === 'active' &&
      (!csoWorkspace.subscriptionExpiresAt || new Date(csoWorkspace.subscriptionExpiresAt).getTime() > now)
  );
  const aiCeoActive = Boolean(
    agency.aiCeoRental?.enabled &&
      (!agency.aiCeoRental?.expiresAt || new Date(agency.aiCeoRental.expiresAt).getTime() > now)
  );
  const hiresmartActive = Boolean(
    agency.productAccountType !== 'ai_chiefs_only' &&
      (org || agency.subscriptionStatus === 'active')
  );

  return {
    agencyName: agency.name,
    productAccountType: agency.productAccountType || 'full',
    aiCsoActive,
    aiCeoActive,
    hiresmartActive,
    workPortalActive: aiCsoActive || aiCeoActive || hiresmartActive,
  };
}

export async function assertWorkPortalEntitled(
  agencyId: string,
  opts?: { requireAiCso?: boolean; requireAiCeo?: boolean }
) {
  const ent = await getTenantEntitlements(agencyId);
  if (opts?.requireAiCso && !ent.aiCsoActive) {
    throw new AiCsoError('Active paid AI Chief Sales Officer subscription required.', 403, 'AI_CSO_SUBSCRIPTION_REQUIRED');
  }
  if (opts?.requireAiCeo) {
    await AiCeoService.assertEnabled(agencyId);
  }
  if (!ent.workPortalActive) {
    throw new WorkPortalError(
      'An active AI Boardroom or Workezzy workspace subscription is required.',
      403,
      'WORK_PORTAL_ENTITLEMENT_REQUIRED'
    );
  }
  return ent;
}

export async function getOrCreateOrgConfig(agencyId: string) {
  const existing = await WorkOrganizationConfig.findOne({ agencyId });
  if (existing) return existing;
  const agency = await Agency.findById(agencyId).select('name').lean();
  // The portal loads several API routes in parallel on first access.
  // Insert once without overwriting a concurrent setup or existing config.
  try {
    const cfg = await WorkOrganizationConfig.findOneAndUpdate(
      { agencyId },
      { $setOnInsert: { agencyId, companyName: agency?.name || 'Workezzy Organization',
        industryPreset: 'general', kpiTemplates: Object.values(INDUSTRY_KPI_TEMPLATES) } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true, runValidators: true }
    );
    if (cfg) return cfg;
  } catch (error: any) {
    if (error?.code !== 11000) throw error;
  }
  const cfg = await WorkOrganizationConfig.findOne({ agencyId });
  if (!cfg) throw new Error('Unable to initialize work organization');
  return cfg;
}

export async function assertSameTenantUser(agencyId: string, userId: string, label = 'User'): Promise<mongoose.Types.ObjectId> {
  if (!mongoose.Types.ObjectId.isValid(userId)) {
    throw new WorkPortalError(`Invalid ${label} identifier.`, 400, 'INVALID_REFERENCE_ID');
  }
  const user = await User.findOne({ _id: userId, agencyId, status: 'active' }).select('_id').lean();
  if (!user) {
    throw new WorkPortalError(`${label} does not belong to this organization or is inactive.`, 403, 'CROSS_TENANT_REFERENCE');
  }
  return new mongoose.Types.ObjectId(userId);
}

export function assertCanGrantPortalRole(inviterRole: PortalRole, targetRole: PortalRole) {
  if (targetRole === 'owner') {
    throw new WorkPortalError('Cannot invite or grant owner role.', 403, 'ROLE_ESCALATION_FORBIDDEN');
  }
  const allowedByRole: Record<PortalRole, PortalRole[]> = {
    owner: ['admin', 'hr', 'manager', 'lead', 'employee'],
    admin: ['hr', 'manager', 'lead', 'employee'],
    hr: ['manager', 'lead', 'employee'],
    manager: [],
    lead: [],
    employee: [],
  };
  if (!allowedByRole[inviterRole]?.includes(targetRole)) {
    throw new WorkPortalError(
      `Role ${inviterRole} is not permitted to grant ${targetRole}.`,
      403,
      'ROLE_ESCALATION_FORBIDDEN'
    );
  }
}

export async function ensureWorkEmployeeForUser(agencyId: string, userId: string): Promise<IWorkEmployee | null> {
  const user = await User.findOne({ _id: userId, agencyId, status: 'active' }).lean();
  if (!user) return null;

  const existing = await WorkEmployee.findOne({ agencyId, userId });
  if (existing) {
    return existing.status === 'active' ? existing : null;
  }

  const org = await Organization.findOne({ agencyId }).lean();
  const isOwner =
    user.role === ROLES.AGENCY_ADMIN ||
    (org && String(org.owner) === String(user._id));
  const orgMember = org?.members.find((m) => String(m.userId) === String(user._id) && m.active);

  let portalRole: PortalRole = 'employee';
  if (isOwner) portalRole = 'owner';
  else if (orgMember?.role === 'administrator') portalRole = 'admin';
  else if (orgMember?.role === 'manager') portalRole = 'manager';

  const cfg = await getOrCreateOrgConfig(agencyId);
  const template =
    cfg.kpiTemplates.find((t) => t.industryPreset === cfg.industryPreset) ||
    INDUSTRY_KPI_TEMPLATES[cfg.industryPreset] ||
    INDUSTRY_KPI_TEMPLATES.general;

  const defaultTargets: Record<string, number> = {};
  for (const m of template.metrics) {
    defaultTargets[m.key] = m.defaultDailyTarget;
  }

  const leaveBalances: Record<string, number> = {};
  for (const lt of cfg.leaveTypes) {
    leaveBalances[lt.key] = lt.annualQuota;
  }

  const initialEmployee = {
    agencyId,
    userId: user._id,
    email: user.email.toLowerCase(),
    fullName: user.fullName,
    portalRole,
    positionTitle: isOwner ? 'Owner / Founder' : portalRole === 'manager' ? 'Manager' : 'Team Member',
    kpiTemplateKey: template.key,
    isSalesRole: template.isSalesRole,
    dailyTargets: defaultTargets,
    leaveBalances,
    status: 'active',
    hiresmartIntegrated: user.role === ROLES.RECRUITER || user.role === ROLES.AGENCY_ADMIN,
  };
  try {
    const employee = await WorkEmployee.findOneAndUpdate(
      { agencyId, userId: user._id },
      { $setOnInsert: initialEmployee },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true, runValidators: true }
    );
    if (employee) return employee.status === 'active' ? employee : null;
  } catch (error: any) {
    if (error?.code !== 11000) throw error;
    const employee = await WorkEmployee.findOne({ agencyId, userId: user._id });
    if (!employee) throw error; // Never silently link another identity's email.
    return employee.status === 'active' ? employee : null;
  }
  return null;
}

export async function upsertOrgConfig(
  agencyId: string,
  actorUserId: string,
  input: Partial<{
    companyName: string;
    industryPreset: IndustryPreset;
    timezone: string;
    workingDays: number[];
    shiftStart: string;
    shiftEnd: string;
    eodReviewTime: string;
    pulseIntervalMinutes: number;
    holidays: Array<{ date: string; name: string }>;
    departments: any[];
    teams: any[];
    positions: any[];
    kpiTemplates: IKpiTemplateDef[];
    leaveTypes: any[];
    defaultLeaveApprovalChain: any[];
    departmentApprovalChains: any[];
  }>
) {
  const cfg = await getOrCreateOrgConfig(agencyId);
  if (input.companyName) cfg.companyName = input.companyName.trim();
  if (input.industryPreset && INDUSTRY_KPI_TEMPLATES[input.industryPreset]) {
    cfg.industryPreset = input.industryPreset;
    // Ensure preset template exists in kpiTemplates
    const presetTpl = INDUSTRY_KPI_TEMPLATES[input.industryPreset];
    if (!cfg.kpiTemplates.some((t) => t.key === presetTpl.key)) {
      cfg.kpiTemplates.push(presetTpl);
    }
  }
  if (input.timezone) cfg.timezone = input.timezone;
  if (Array.isArray(input.workingDays)) {
    cfg.workingDays = input.workingDays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  }
  if (input.shiftStart !== undefined) {
    if (!/^\d{1,2}:\d{2}$/.test(String(input.shiftStart))) {
      throw new WorkPortalError('Invalid shiftStart format (expected HH:MM).', 400, 'INVALID_SHIFT_TIME');
    }
    cfg.shiftStart = input.shiftStart;
  }
  if (input.shiftEnd !== undefined) {
    if (!/^\d{1,2}:\d{2}$/.test(String(input.shiftEnd))) {
      throw new WorkPortalError('Invalid shiftEnd format (expected HH:MM).', 400, 'INVALID_SHIFT_TIME');
    }
    cfg.shiftEnd = input.shiftEnd;
  }
  const toMins = (v: string) => {
    const [h, m] = v.split(':').map(Number);
    return h * 60 + m;
  };
  if (toMins(cfg.shiftEnd) <= toMins(cfg.shiftStart)) {
    throw new WorkPortalError(
      'Overnight shifts (shiftEnd <= shiftStart) are not supported yet; configure same-day shift hours.',
      400,
      'OVERNIGHT_SHIFT_NOT_SUPPORTED'
    );
  }
  if (input.eodReviewTime !== undefined) {
    if (!/^\d{1,2}:\d{2}$/.test(String(input.eodReviewTime))) {
      throw new WorkPortalError('Invalid eodReviewTime format (expected HH:MM).', 400, 'INVALID_SHIFT_TIME');
    }
    cfg.eodReviewTime = input.eodReviewTime;
  }
  if (input.pulseIntervalMinutes !== undefined) {
    const pim = Number(input.pulseIntervalMinutes);
    if (!Number.isInteger(pim) || pim < 15 || pim > 480) {
      throw new WorkPortalError('pulseIntervalMinutes must be an integer between 15 and 480.', 400, 'INVALID_PULSE_INTERVAL');
    }
    cfg.pulseIntervalMinutes = pim;
  }
  if (Array.isArray(input.holidays)) cfg.holidays = input.holidays;
  if (Array.isArray(input.departments)) {
    for (const d of input.departments) {
      if (d?.headUserId) await assertSameTenantUser(agencyId, String(d.headUserId), 'Department head');
    }
    cfg.departments = input.departments;
  }
  if (Array.isArray(input.teams)) {
    for (const t of input.teams) {
      if (t?.leadUserId) await assertSameTenantUser(agencyId, String(t.leadUserId), 'Team lead');
      if (t?.managerUserId) await assertSameTenantUser(agencyId, String(t.managerUserId), 'Team manager');
    }
    cfg.teams = input.teams;
  }
  if (Array.isArray(input.positions)) cfg.positions = input.positions;
  if (Array.isArray(input.kpiTemplates)) cfg.kpiTemplates = input.kpiTemplates;
  if (Array.isArray(input.leaveTypes)) cfg.leaveTypes = input.leaveTypes;
  if (Array.isArray(input.defaultLeaveApprovalChain)) {
    if (input.defaultLeaveApprovalChain.length < 1 || input.defaultLeaveApprovalChain.length > 3) {
      throw new WorkPortalError('Approval chain must have 1 to 3 levels.', 400, 'INVALID_APPROVAL_CHAIN');
    }
    for (const step of input.defaultLeaveApprovalChain) {
      if (step?.specificUserId) await assertSameTenantUser(agencyId, String(step.specificUserId), 'Approval step user');
      if (step?.delegateUserId) await assertSameTenantUser(agencyId, String(step.delegateUserId), 'Approval delegate user');
    }
    cfg.defaultLeaveApprovalChain = input.defaultLeaveApprovalChain;
  }
  if (Array.isArray(input.departmentApprovalChains)) {
    for (const dc of input.departmentApprovalChains) {
      for (const step of dc?.chain || []) {
        if (step?.specificUserId) await assertSameTenantUser(agencyId, String(step.specificUserId), 'Department approval user');
        if (step?.delegateUserId) await assertSameTenantUser(agencyId, String(step.delegateUserId), 'Department approval delegate');
      }
    }
    cfg.departmentApprovalChains = input.departmentApprovalChains;
  }

  await cfg.save();
  await AuditLog.create({
    agencyId,
    userId: actorUserId,
    entityType: 'WorkOrganizationConfig',
    entityId: String(cfg._id),
    action: 'work_org.config_updated',
  });
  return cfg;
}

function digestToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function inviteWorkEmployee(params: {
  agencyId: string;
  invitedByUserId: string;
  inviterPortalRole?: PortalRole;
  email: string;
  fullName: string;
  portalRole?: PortalRole;
  departmentId?: string;
  teamId?: string;
  positionId?: string;
  positionTitle?: string;
  reportingLeadUserId?: string;
  managerUserId?: string;
  delegateApproverUserId?: string;
  kpiTemplateKey?: string;
  isSalesRole?: boolean;
  monthlyRevenueTargetPaise?: number;
  dailyTargets?: Record<string, number>;
}) {
  const email = params.email.toLowerCase().trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new WorkPortalError('Valid work email is required.', 400, 'INVALID_EMAIL');
  }

  const targetRole: PortalRole = params.portalRole || 'employee';
  if (params.inviterPortalRole) {
    assertCanGrantPortalRole(params.inviterPortalRole, targetRole);
  } else if (targetRole === 'owner') {
    throw new WorkPortalError('Cannot invite or grant owner role.', 403, 'ROLE_ESCALATION_FORBIDDEN');
  }

  // Validate all referenced users belong to the SAME tenant
  const validatedLeadId = params.reportingLeadUserId
    ? await assertSameTenantUser(params.agencyId, params.reportingLeadUserId, 'Reporting lead')
    : null;
  const validatedManagerId = params.managerUserId
    ? await assertSameTenantUser(params.agencyId, params.managerUserId, 'Manager')
    : null;
  const validatedDelegateId = params.delegateApproverUserId
    ? await assertSameTenantUser(params.agencyId, params.delegateApproverUserId, 'Delegate approver')
    : null;

  const cfgForValidation = await getOrCreateOrgConfig(params.agencyId);
  if (params.departmentId && cfgForValidation.departments.length > 0 && !cfgForValidation.departments.some((d) => d.id === params.departmentId)) {
    throw new WorkPortalError('Department does not exist in this organization.', 400, 'INVALID_DEPARTMENT');
  }
  if (params.teamId && cfgForValidation.teams.length > 0 && !cfgForValidation.teams.some((t) => t.id === params.teamId)) {
    throw new WorkPortalError('Team does not exist in this organization.', 400, 'INVALID_TEAM');
  }
  if (params.positionId && cfgForValidation.positions.length > 0 && !cfgForValidation.positions.some((p) => p.id === params.positionId)) {
    throw new WorkPortalError('Position does not exist in this organization.', 400, 'INVALID_POSITION');
  }

  // Check if user already exists in THIS agency -> integrate seamlessly without duplicate identity!
  const existingUser = await User.findOne({ email }).lean();
  if (existingUser) {
    if (String(existingUser.agencyId || '') !== String(params.agencyId)) {
      throw new WorkPortalError('A user with this email belongs to another organization.', 409, 'EMAIL_CONFLICT');
    }
    const existingEmployee = await WorkEmployee.findOne({ agencyId: params.agencyId, userId: existingUser._id });
    if (existingEmployee) {
      throw new WorkPortalError('This employee is already in the Work Portal.', 409, 'ALREADY_MEMBER');
    }
    const cfg = cfgForValidation;
    const tpl =
      cfg.kpiTemplates.find((t) => t.key === params.kpiTemplateKey) ||
      INDUSTRY_KPI_TEMPLATES[cfg.industryPreset] ||
      INDUSTRY_KPI_TEMPLATES.general;
    const leaveBalances: Record<string, number> = {};
    for (const lt of cfg.leaveTypes) leaveBalances[lt.key] = lt.annualQuota;

    const emp = await WorkEmployee.create({
      agencyId: params.agencyId,
      userId: existingUser._id,
      email,
      fullName: params.fullName.trim() || existingUser.fullName,
      portalRole: targetRole,
      departmentId: params.departmentId,
      teamId: params.teamId,
      positionId: params.positionId,
      positionTitle: params.positionTitle || 'Team Member',
      reportingLeadUserId: validatedLeadId,
      managerUserId: validatedManagerId,
      delegateApproverUserId: validatedDelegateId,
      kpiTemplateKey: tpl.key,
      isSalesRole: params.isSalesRole ?? tpl.isSalesRole,
      monthlyRevenueTargetPaise: params.monthlyRevenueTargetPaise ?? 0,
      dailyTargets: params.dailyTargets || {},
      leaveBalances,
      status: 'active',
      hiresmartIntegrated: true,
    });
    return { integratedExistingUser: true, employee: emp };
  }

  const pendingInvite = await WorkInvitation.findOne({
    agencyId: params.agencyId,
    email,
    used: false,
    expiresAt: { $gt: new Date() },
  }).lean();
  if (pendingInvite) {
    throw new WorkPortalError('An active invitation for this email already exists.', 409, 'INVITE_EXISTS');
  }

  const rawToken = randomBytes(32).toString('hex');
  const invite = await WorkInvitation.create({
    agencyId: params.agencyId,
    email,
    fullName: params.fullName.trim(),
    portalRole: targetRole,
    departmentId: params.departmentId,
    teamId: params.teamId,
    positionId: params.positionId,
    positionTitle: (params.positionTitle || 'Team Member').trim(),
    reportingLeadUserId: validatedLeadId,
    managerUserId: validatedManagerId,
    kpiTemplateKey: params.kpiTemplateKey,
    isSalesRole: Boolean(params.isSalesRole),
    monthlyRevenueTargetPaise: params.monthlyRevenueTargetPaise || 0,
    dailyTargets: params.dailyTargets || {},
    tokenDigest: digestToken(rawToken),
    invitedBy: params.invitedByUserId,
    used: false,
    expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000),
  });

  await NotificationDeliveryService.sendEmail({
    to: email,
    subject: 'Workezzy Employee Work Portal Invitation',
    text: `You have been invited to join your company's Workezzy Work Portal. Invitation token: ${rawToken}`,
  }).catch(() => undefined);

  return {
    integratedExistingUser: false,
    invitationId: String(invite._id),
    email: invite.email,
    fullName: invite.fullName,
    portalRole: invite.portalRole,
    expiresAt: invite.expiresAt,
    inviteToken: process.env.NODE_ENV !== 'production' ? rawToken : undefined,
  };
}

export async function acceptWorkInvitation(params: {
  token: string;
  password: string;
  fullName?: string;
}) {
  if (!/^[a-f0-9]{64}$/.test(params.token)) {
    throw new WorkPortalError('Invalid invitation token format.', 400, 'INVALID_TOKEN');
  }
  if (typeof params.password !== 'string' || params.password.length < 8 || params.password.length > 128) {
    throw new WorkPortalError('Password must be 8-128 characters.', 400, 'INVALID_PASSWORD');
  }

  const hash = digestToken(params.token);
  const passwordHash = await bcrypt.hash(params.password, 12);

  return financialTransaction(async () => {
    const invite = await WorkInvitation.findOneAndUpdate(
      { tokenDigest: hash, used: false, expiresAt: { $gt: new Date() } },
      { $set: { used: true } },
      { returnDocument: 'after' }
    );
    if (!invite) {
      throw new WorkPortalError('Invitation is invalid or expired.', 409, 'INVITE_EXPIRED');
    }

    const agency = await Agency.findById(invite.agencyId).select('_id name productAccountType').lean();
    if (!agency) {
      throw new WorkPortalError('Company workspace not found.', 404, 'AGENCY_NOT_FOUND');
    }

    const existingUser = await User.findOne({ email: invite.email }).select('_id').lean();
    if (existingUser) {
      throw new WorkPortalError('Account already registered.', 409, 'ALREADY_REGISTERED');
    }

    const finalName = (params.fullName || invite.fullName).trim();
    const user = await User.create({
      email: invite.email,
      fullName: finalName,
      passwordHash,
      role: ROLES.RECRUITER,
      agencyId: invite.agencyId,
      isVerified: true,
      status: 'active',
    });

    const org = await Organization.findOne({ agencyId: invite.agencyId });
    if (org) {
      const orgRole =
        invite.portalRole === 'admin' || invite.portalRole === 'hr'
          ? 'administrator'
          : invite.portalRole === 'manager' || invite.portalRole === 'lead'
            ? 'manager'
            : 'recruiter';
      org.members.push({ userId: user._id, role: orgRole, active: true, spend: false });
      await org.save();
    }

    const cfg = await getOrCreateOrgConfig(String(invite.agencyId));
    const tpl =
      cfg.kpiTemplates.find((t) => t.key === invite.kpiTemplateKey) ||
      INDUSTRY_KPI_TEMPLATES[cfg.industryPreset] ||
      INDUSTRY_KPI_TEMPLATES.general;

    const defaultTargets: Record<string, number> = { ...(invite.dailyTargets || {}) };
    if (Object.keys(defaultTargets).length === 0) {
      for (const m of tpl.metrics) defaultTargets[m.key] = m.defaultDailyTarget;
    }

    const leaveBalances: Record<string, number> = {};
    for (const lt of cfg.leaveTypes) leaveBalances[lt.key] = lt.annualQuota;

    const employee = await WorkEmployee.create({
      agencyId: invite.agencyId,
      userId: user._id,
      email: invite.email,
      fullName: finalName,
      portalRole: invite.portalRole,
      departmentId: invite.departmentId,
      teamId: invite.teamId,
      positionId: invite.positionId,
      positionTitle: invite.positionTitle,
      reportingLeadUserId: invite.reportingLeadUserId || null,
      managerUserId: invite.managerUserId || null,
      kpiTemplateKey: tpl.key,
      isSalesRole: invite.isSalesRole || tpl.isSalesRole,
      monthlyRevenueTargetPaise: invite.monthlyRevenueTargetPaise || 0,
      dailyTargets: defaultTargets,
      leaveBalances,
      status: 'active',
      hiresmartIntegrated: false,
    });

    // Also keep AiCsoEmployeeTarget / AiCeoEmployeeProfile synced if sales or AI CEO active
    if (employee.isSalesRole) {
      await AiCsoEmployeeTarget.findOneAndUpdate(
        { agencyId: invite.agencyId, employeeUserId: user._id },
        {
          $set: {
            name: finalName,
            role: invite.portalRole === 'manager' || invite.portalRole === 'lead' ? 'manager' : 'rep',
            managerUserId: invite.managerUserId || invite.reportingLeadUserId || undefined,
            monthlyTargetPaise: employee.monthlyRevenueTargetPaise || 0,
            dailyCallTarget: defaultTargets.calls_made ?? defaultTargets.student_calls ?? 15,
            dailyMeetingTarget: defaultTargets.demos_booked ?? defaultTargets.demos_completed ?? 2,
            status: 'active',
          },
        },
        { upsert: true, returnDocument: 'after' }
      );
    }

    await AiCeoEmployeeProfile.findOneAndUpdate(
      { agencyId: invite.agencyId, email: invite.email },
      {
        $set: {
          userId: user._id,
          fullName: finalName,
          roleTitle: invite.positionTitle,
          department: employee.isSalesRole ? 'bd_sales' : 'operations',
          active: true,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );

    await AuditLog.create({
      agencyId: invite.agencyId,
      userId: user._id,
      entityType: 'WorkInvitation',
      action: 'work_portal.invitation_accepted',
    });

    return {
      userId: String(user._id),
      email: user.email,
      fullName: user.fullName,
      agencyId: String(invite.agencyId),
      productAccountType: agency.productAccountType || 'ai_chiefs_only',
      portalRole: employee.portalRole,
    };
  });
}

export async function getSubordinateUserIds(agencyId: string, leadUserId: string): Promise<Set<string>> {
  const employees = await WorkEmployee.find({ agencyId, status: 'active' })
    .select('userId reportingLeadUserId managerUserId')
    .lean();
  const subs = new Set<string>();
  const queue = [String(leadUserId)];
  while (queue.length > 0) {
    const curr = queue.pop()!;
    for (const e of employees) {
      const uid = String(e.userId);
      if (
        uid !== String(leadUserId) &&
        !subs.has(uid) &&
        (String(e.reportingLeadUserId || '') === curr || String(e.managerUserId || '') === curr)
      ) {
        subs.add(uid);
        queue.push(uid);
      }
    }
  }
  return subs;
}
