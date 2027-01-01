import mongoose, { Schema } from 'mongoose';
import { z } from 'zod';
import { CyberCustomerAccount } from './cyberCustomer.js';
import { CyberCheckoutError } from './cyberCustomerBilling.js';
import { CyberSecurityEvent } from './cyberTelemetryAndCso.js';
import { CyberLearningState } from './cyberLearning.js';
import { NotificationDeliveryService } from './notificationDeliveryService.js';

export const HYBRID_STATUS_LABELS = [
  'Protected',
  'Threat blocked',
  'Scan scheduled',
  'Scan pending',
  'Scan result not verified',
  'Customer action required',
  'Device offline',
  'Protection inactive',
  'Integration required',
  'Native protection coming soon',
] as const;

export type HybridStatusLabel = (typeof HYBRID_STATUS_LABELS)[number];

export const REPAIR_CLASSIFICATIONS = [
  'automatically_blocked_by_browser_guard',
  'remediated_by_defender',
  'customer_action_required',
  'native_agent_required',
  'external_integration_required',
] as const;

export type RepairClassification = (typeof REPAIR_CLASSIFICATIONS)[number];

const RESOLVABLE_CLASSIFICATIONS = new Set<RepairClassification>([
  'customer_action_required',
  'remediated_by_defender',
  'automatically_blocked_by_browser_guard',
]);

export interface IHybridRunEntry {
  idempotencyKey: string;
  localDate: string;
  status: 'completed' | 'skipped' | 'failed';
  source: 'scheduled' | 'missed_recovery' | 'manual_sync';
  timestamp: Date;
  summary: string;
}

export interface IPushSubscriptionEntry {
  endpoint: string;
  keys?: {
    p256dh?: string;
    auth?: string;
  };
  deviceLabel?: string;
  userAgent?: string;
  subscribedAt: Date;
}

export interface ICyberHybridProtectionState {
  customerId: string;
  timezone: string;
  dailyScanTime: string;
  missedScanRecovery: boolean;
  onlineSyncEnabled: boolean;
  dailySummaryEnabled: boolean;
  notificationPreferences: {
    inApp: boolean;
    browserPush: boolean;
    email: boolean;
    criticalAlerts: boolean;
  };
  lastRunDateLocal: string;
  lastSuccessAt?: Date;
  nextScheduledAt?: Date;
  pendingMissedRun: boolean;
  lastIdempotencyKey: string;
  runHistory: IHybridRunEntry[];
  defenderConfirmation: {
    customerConfirmedAt?: Date;
    customerScanStatus: 'scheduled' | 'completed' | 'pending';
    independentlyVerified: boolean;
    notes?: string;
  };
  pushSubscriptions: IPushSubscriptionEntry[];
  resolvedIssueIds: string[];
  lastThreatIntelSyncAt?: Date;
}

const hybridProtectionStateSchema = new Schema<ICyberHybridProtectionState>(
  {
    customerId: { type: String, required: true, unique: true, index: true },
    timezone: { type: String, default: 'Asia/Kolkata' },
    dailyScanTime: { type: String, default: '20:00' },
    missedScanRecovery: { type: Boolean, default: true },
    onlineSyncEnabled: { type: Boolean, default: true },
    dailySummaryEnabled: { type: Boolean, default: true },
    notificationPreferences: {
      inApp: { type: Boolean, default: true },
      browserPush: { type: Boolean, default: true },
      email: { type: Boolean, default: true },
      criticalAlerts: { type: Boolean, default: true },
    },
    lastRunDateLocal: { type: String, default: '' },
    lastSuccessAt: { type: Date },
    nextScheduledAt: { type: Date, index: true },
    pendingMissedRun: { type: Boolean, default: false },
    lastIdempotencyKey: { type: String, default: '' },
    runHistory: [
      {
        idempotencyKey: { type: String, required: true },
        localDate: { type: String, required: true },
        status: { type: String, enum: ['completed', 'skipped', 'failed'], required: true },
        source: { type: String, enum: ['scheduled', 'missed_recovery', 'manual_sync'], required: true },
        timestamp: { type: Date, required: true },
        summary: { type: String, required: true },
      },
    ],
    defenderConfirmation: {
      customerConfirmedAt: { type: Date },
      customerScanStatus: { type: String, enum: ['scheduled', 'completed', 'pending'], default: 'pending' },
      independentlyVerified: { type: Boolean, default: false },
      notes: { type: String, default: '' },
    },
    pushSubscriptions: [
      {
        endpoint: { type: String, required: true },
        keys: {
          p256dh: { type: String },
          auth: { type: String },
        },
        deviceLabel: { type: String },
        userAgent: { type: String },
        subscribedAt: { type: Date, default: () => new Date() },
      },
    ],
    resolvedIssueIds: { type: [String], default: [] },
    lastThreatIntelSyncAt: { type: Date },
  },
  { timestamps: true },
);

export const CyberHybridProtectionState =
  mongoose.models.CyberHybridProtectionState ||
  mongoose.model<ICyberHybridProtectionState>('CyberHybridProtectionState', hybridProtectionStateSchema);

export interface ICyberCustomerNotification {
  customerId: string;
  dedupeKey: string;
  type: 'daily_report' | 'missed_scan_recovery' | 'threat_alert' | 'native_upgrade' | 'defender_reminder' | 'system';
  severity: 'info' | 'low' | 'medium' | 'high' | 'critical';
  title: string;
  message: string;
  read: boolean;
  readAt?: Date;
  metadata?: Record<string, unknown>;
}

const cyberCustomerNotificationSchema = new Schema<ICyberCustomerNotification>(
  {
    customerId: { type: String, required: true, index: true },
    dedupeKey: { type: String, required: true },
    type: {
      type: String,
      enum: ['daily_report', 'missed_scan_recovery', 'threat_alert', 'native_upgrade', 'defender_reminder', 'system'],
      required: true,
    },
    severity: { type: String, enum: ['info', 'low', 'medium', 'high', 'critical'], default: 'info' },
    title: { type: String, required: true },
    message: { type: String, required: true },
    read: { type: Boolean, default: false, index: true },
    readAt: { type: Date },
    metadata: { type: Schema.Types.Mixed },
  },
  { timestamps: true },
);
cyberCustomerNotificationSchema.index({ customerId: 1, dedupeKey: 1 }, { unique: true });

export const CyberCustomerNotification =
  mongoose.models.CyberCustomerNotification ||
  mongoose.model<ICyberCustomerNotification>('CyberCustomerNotification', cyberCustomerNotificationSchema);

export interface ICyberReleaseConfig {
  key: string;
  nativeWindowsApproved: boolean;
  nativeAndroidApproved: boolean;
  browserChromeApproved: boolean;
  browserEdgeApproved: boolean;
  browserFirefoxApproved: boolean;
  windowsDownloadUrl: string;
  androidDownloadUrl: string;
  edgeExtensionUrl: string;
  firefoxAddonUrl: string;
  chromeStoreUrl: string;
  releaseNotes: string;
  updatedAt: Date;
  updatedBy: string;
}

const cyberReleaseConfigSchema = new Schema<ICyberReleaseConfig>(
  {
    key: { type: String, default: 'singleton', unique: true },
    nativeWindowsApproved: { type: Boolean, default: false },
    nativeAndroidApproved: { type: Boolean, default: false },
    browserChromeApproved: { type: Boolean, default: false },
    browserEdgeApproved: { type: Boolean, default: false },
    browserFirefoxApproved: { type: Boolean, default: false },
    windowsDownloadUrl: { type: String, default: '' },
    androidDownloadUrl: { type: String, default: '' },
    edgeExtensionUrl: { type: String, default: '' },
    firefoxAddonUrl: { type: String, default: '' },
    chromeStoreUrl: { type: String, default: '' },
    releaseNotes: { type: String, default: '' },
    updatedAt: { type: Date, default: () => new Date() },
    updatedBy: { type: String, default: '' },
  },
  { timestamps: true },
);

export const CyberReleaseConfig =
  mongoose.models.CyberReleaseConfig ||
  mongoose.model<ICyberReleaseConfig>('CyberReleaseConfig', cyberReleaseConfigSchema);

export const hybridConfigUpdateSchema = z.strictObject({
  timezone: z.string().trim().min(1).max(64).optional(),
  dailyScanTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'dailyScanTime must be HH:MM (24-hour)')
    .optional(),
  missedScanRecovery: z.boolean().optional(),
  onlineSyncEnabled: z.boolean().optional(),
  dailySummaryEnabled: z.boolean().optional(),
  notificationPreferences: z
    .strictObject({
      inApp: z.boolean().optional(),
      browserPush: z.boolean().optional(),
      email: z.boolean().optional(),
      criticalAlerts: z.boolean().optional(),
    })
    .optional(),
});

export const defenderConfirmationSchema = z.strictObject({
  status: z.enum(['scheduled', 'completed', 'pending']),
  notes: z.string().trim().max(300).optional(),
});

export const pushSubscriptionSchema = z.strictObject({
  endpoint: z.string().url().max(1024),
  keys: z
    .strictObject({
      p256dh: z.string().max(512).optional(),
      auth: z.string().max(512).optional(),
    })
    .optional(),
  deviceLabel: z.string().trim().max(80).optional(),
  userAgent: z.string().trim().max(256).optional(),
});

export const releaseConfigUpdateSchema = z.strictObject({
  nativeWindowsApproved: z.boolean().optional(),
  nativeAndroidApproved: z.boolean().optional(),
  browserChromeApproved: z.boolean().optional(),
  browserEdgeApproved: z.boolean().optional(),
  browserFirefoxApproved: z.boolean().optional(),
  windowsDownloadUrl: z.string().trim().max(512).optional(),
  androidDownloadUrl: z.string().trim().max(512).optional(),
  edgeExtensionUrl: z.string().trim().max(512).optional(),
  firefoxAddonUrl: z.string().trim().max(512).optional(),
  chromeStoreUrl: z.string().trim().max(512).optional(),
  releaseNotes: z.string().trim().max(2000).optional(),
});

export function isValidIanaTimezone(timezone: string): boolean {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function getLocalDateTimeParts(date: Date, timezone: string) {
  const safeTz = isValidIanaTimezone(timezone) ? timezone : 'Asia/Kolkata';
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const rawHour = Number(map.hour);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(map.minute);
  const localDate = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const localTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return { year, month, day, hour, minute, localDate, localTime, timezone: safeTz };
}

function zonedWallClockToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): Date {
  let guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const targetMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  for (let i = 0; i < 3; i += 1) {
    const actual = getLocalDateTimeParts(new Date(guess), timezone);
    const actualMs = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, 0, 0);
    const diffMs = targetMs - actualMs;
    if (diffMs === 0) break;
    guess += diffMs;
  }
  return new Date(guess);
}

export function computeNextScheduledAt(
  timezone: string,
  dailyScanTime = '20:00',
  now = new Date(),
  lastRunDateLocal = '',
): Date {
  const safeTz = isValidIanaTimezone(timezone) ? timezone : 'Asia/Kolkata';
  const [targetHourStr, targetMinStr] = dailyScanTime.split(':');
  const targetHour = Number(targetHourStr);
  const targetMinute = Number(targetMinStr);
  const localNow = getLocalDateTimeParts(now, safeTz);

  let candidate = zonedWallClockToUtc(
    localNow.year,
    localNow.month,
    localNow.day,
    targetHour,
    targetMinute,
    safeTz,
  );

  if (candidate.getTime() <= now.getTime() || lastRunDateLocal === localNow.localDate) {
    const tomorrowBase = new Date(Date.UTC(localNow.year, localNow.month - 1, localNow.day + 1, 12, 0, 0));
    candidate = zonedWallClockToUtc(
      tomorrowBase.getUTCFullYear(),
      tomorrowBase.getUTCMonth() + 1,
      tomorrowBase.getUTCDate(),
      targetHour,
      targetMinute,
      safeTz,
    );
  }
  return candidate;
}

export function buildHybridIdempotencyKey(customerId: string, localDate: string): string {
  return `${customerId}:${localDate}`;
}

export async function getOrCreateHybridState(customerId: string, now = new Date()) {
  let state = await CyberHybridProtectionState.findOne({ customerId });
  if (!state) {
    const nextScheduledAt = computeNextScheduledAt('Asia/Kolkata', '20:00', now);
    state = await CyberHybridProtectionState.create({
      customerId,
      timezone: 'Asia/Kolkata',
      dailyScanTime: '20:00',
      missedScanRecovery: true,
      onlineSyncEnabled: true,
      dailySummaryEnabled: true,
      notificationPreferences: {
        inApp: true,
        browserPush: true,
        email: true,
        criticalAlerts: true,
      },
      lastRunDateLocal: '',
      nextScheduledAt,
      pendingMissedRun: false,
      lastIdempotencyKey: '',
      runHistory: [],
      defenderConfirmation: {
        customerScanStatus: 'pending',
        independentlyVerified: false,
      },
      pushSubscriptions: [],
      resolvedIssueIds: [],
    });
  }
  return state;
}

export async function updateCustomerHybridConfig(
  customerId: string,
  input: z.input<typeof hybridConfigUpdateSchema>,
  now = new Date(),
) {
  const v = hybridConfigUpdateSchema.parse(input);
  if (v.timezone && !isValidIanaTimezone(v.timezone)) {
    throw new CyberCheckoutError(400, `Invalid IANA timezone: ${v.timezone}`);
  }
  const state = await getOrCreateHybridState(customerId, now);
  if (v.timezone !== undefined) state.timezone = v.timezone;
  if (v.dailyScanTime !== undefined) state.dailyScanTime = v.dailyScanTime;
  if (v.missedScanRecovery !== undefined) state.missedScanRecovery = v.missedScanRecovery;
  if (v.onlineSyncEnabled !== undefined) state.onlineSyncEnabled = v.onlineSyncEnabled;
  if (v.dailySummaryEnabled !== undefined) state.dailySummaryEnabled = v.dailySummaryEnabled;
  if (v.notificationPreferences) {
    state.notificationPreferences = {
      inApp: v.notificationPreferences.inApp ?? state.notificationPreferences.inApp,
      browserPush: v.notificationPreferences.browserPush ?? state.notificationPreferences.browserPush,
      email: v.notificationPreferences.email ?? state.notificationPreferences.email,
      criticalAlerts: v.notificationPreferences.criticalAlerts ?? state.notificationPreferences.criticalAlerts,
    };
  }
  state.nextScheduledAt = computeNextScheduledAt(
    state.timezone,
    state.dailyScanTime,
    now,
    state.lastRunDateLocal,
  );
  await state.save();
  return state;
}

export async function createDeduplicatedCustomerNotification(
  customerId: string,
  input: {
    dedupeKey: string;
    type: ICyberCustomerNotification['type'];
    severity?: ICyberCustomerNotification['severity'];
    title: string;
    message: string;
    metadata?: Record<string, unknown>;
  },
) {
  const existing = await CyberCustomerNotification.findOne({ customerId, dedupeKey: input.dedupeKey }).lean();
  if (existing) return { created: false, notification: existing };

  const created = await CyberCustomerNotification.create({
    customerId,
    dedupeKey: input.dedupeKey,
    type: input.type,
    severity: input.severity || 'info',
    title: input.title,
    message: input.message,
    read: false,
    metadata: input.metadata,
  });
  return { created: true, notification: created };
}

export async function getCustomerNotifications(customerId: string) {
  return CyberCustomerNotification.find({ customerId })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();
}

export async function markCustomerNotificationRead(customerId: string, notificationId: string) {
  if (!mongoose.Types.ObjectId.isValid(notificationId)) {
    throw new CyberCheckoutError(400, 'Invalid notification ID.');
  }
  const updated = await CyberCustomerNotification.findOneAndUpdate(
    { _id: notificationId, customerId },
    { $set: { read: true, readAt: new Date() } },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) throw new CyberCheckoutError(404, 'Notification not found.');
  return updated;
}

export async function saveCustomerPushSubscription(
  customerId: string,
  input: z.input<typeof pushSubscriptionSchema>,
) {
  const v = pushSubscriptionSchema.parse(input);
  const state = await getOrCreateHybridState(customerId);
  const existingIdx = state.pushSubscriptions.findIndex((s: IPushSubscriptionEntry) => s.endpoint === v.endpoint);
  const entry: IPushSubscriptionEntry = {
    endpoint: v.endpoint,
    keys: v.keys,
    deviceLabel: v.deviceLabel,
    userAgent: v.userAgent,
    subscribedAt: new Date(),
  };
  if (existingIdx >= 0) {
    state.pushSubscriptions[existingIdx] = entry;
  } else {
    state.pushSubscriptions.push(entry);
    if (state.pushSubscriptions.length > 10) {
      state.pushSubscriptions = state.pushSubscriptions.slice(-10);
    }
  }
  await state.save();
  return state.pushSubscriptions;
}

export async function removeCustomerPushSubscription(customerId: string, endpoint: string) {
  const state = await getOrCreateHybridState(customerId);
  state.pushSubscriptions = state.pushSubscriptions.filter((s: IPushSubscriptionEntry) => s.endpoint !== endpoint);
  await state.save();
  return state.pushSubscriptions;
}

export async function recordCustomerDefenderConfirmation(
  customerId: string,
  input: z.input<typeof defenderConfirmationSchema>,
) {
  const v = defenderConfirmationSchema.parse(input);
  const state = await getOrCreateHybridState(customerId);
  state.defenderConfirmation = {
    customerConfirmedAt: new Date(),
    customerScanStatus: v.status,
    independentlyVerified: false, // PWA cannot read Windows Defender directly
    notes: v.notes || '',
  };
  await state.save();
  return state.defenderConfirmation;
}

export interface RepairCentreIssue {
  id: string;
  title: string;
  detail: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  classification: RepairClassification;
  resolvable: boolean;
  resolved: boolean;
  sourceType: 'telemetry_event' | 'posture' | 'platform';
  recommendedAction: string;
  createdAt?: string;
}

export async function getCustomerRepairCentre(customerId: string) {
  const account = await CyberCustomerAccount.findById(customerId).lean();
  if (!account) throw new CyberCheckoutError(404, 'Customer account not found.');

  const state = await getOrCreateHybridState(customerId);
  const release = await getCyberReleaseConfig();
  const resolvedPostureIds = new Set<string>(state.resolvedIssueIds || []);

  const events = await CyberSecurityEvent.find({ customerId })
    .sort({ resolved: 1, lastSeenAt: -1 })
    .limit(50)
    .lean();

  const issues: RepairCentreIssue[] = [];

  for (const ev of events) {
    let classification: RepairClassification = 'customer_action_required';
    if (ev.eventType === 'phishing_domain_blocked') {
      classification = 'automatically_blocked_by_browser_guard';
    } else if (ev.detectionSource === 'WINDOWS_DEFENDER_ASSISTED' || ev.eventType === 'malware_defender_assisted') {
      classification = 'remediated_by_defender';
    }

    issues.push({
      id: String(ev._id),
      title: ev.title,
      detail: ev.detail || ev.recommendedAction || 'Security event recorded.',
      severity: ev.severity,
      classification,
      resolvable: RESOLVABLE_CLASSIFICATIONS.has(classification),
      resolved: Boolean(ev.resolved),
      sourceType: 'telemetry_event',
      recommendedAction: ev.recommendedAction || 'Review and confirm remediation.',
      createdAt: ev.lastSeenAt ? new Date(ev.lastSeenAt).toISOString() : undefined,
    });
  }

  for (const device of account.devices || []) {
    if (!device.healthReport?.assessedAt) {
      const id = `posture:health:${device.id}`;
      issues.push({
        id,
        title: `OS health check pending for ${device.label}`,
        detail: 'Complete the self-reported OS security checklist (encryption, lock screen, firewall, updates).',
        severity: 'medium',
        classification: 'customer_action_required',
        resolvable: true,
        resolved: resolvedPostureIds.has(id),
        sourceType: 'posture',
        recommendedAction: 'Open Device Health Check and submit current OS settings.',
      });
    } else {
      const s = device.healthReport.settings || {};
      if (s.updates === false || s.firewall === false || s.encrypted === false || s.rootedOrJailbroken === true) {
        const id = `posture:hardening:${device.id}`;
        issues.push({
          id,
          title: `Device hardening needed on ${device.label}`,
          detail: 'One or more critical OS protections (updates, firewall, encryption, or integrity) are disabled.',
          severity: 'high',
          classification: 'customer_action_required',
          resolvable: true,
          resolved: resolvedPostureIds.has(id),
          sourceType: 'posture',
          recommendedAction: 'Enable OS updates, firewall, and disk encryption, then re-run Device Health Check.',
        });
      }
    }
  }

  if (state.defenderConfirmation?.customerScanStatus !== 'completed') {
    const id = 'posture:defender:confirm';
    issues.push({
      id,
      title: 'Windows Defender daily scan confirmation pending',
      detail: 'PWA cannot read Windows Defender directly. Confirm after running your scheduled Windows Defender scan.',
      severity: 'low',
      classification: 'customer_action_required',
      resolvable: true,
      resolved: resolvedPostureIds.has(id),
      sourceType: 'posture',
      recommendedAction: 'Run Windows Defender Quick Scan at 8:00 PM and record confirmation.',
    });
  }

  if (!release.nativeWindowsApproved || !release.nativeAndroidApproved) {
    issues.push({
      id: 'platform:native_agent',
      title: 'Signed native endpoint agent rollout pending',
      detail: 'Full background OS kernel/filesystem enforcement requires the signed native desktop/mobile agent.',
      severity: 'info' as any,
      classification: 'native_agent_required',
      resolvable: false,
      resolved: false,
      sourceType: 'platform',
      recommendedAction: 'Use Browser Guard & Windows Defender-assisted workflow until native agent is approved in Update Centre.',
    });
  }

  issues.push({
    id: 'platform:external_upi_trace',
    title: 'Receiver-side UPI transaction trace & bank reversal',
    detail: 'Live bank-account/NPCI receiver trace requires external banking/NPCI integration.',
    severity: 'low',
    classification: 'external_integration_required',
    resolvable: false,
    resolved: false,
    sourceType: 'platform',
    recommendedAction: 'Use pre-payment UPI Shield checks and contact your bank / 1930 cyber helpline for reversals.',
  });

  return {
    issues,
    counts: {
      total: issues.length,
      open: issues.filter((i) => !i.resolved).length,
      resolved: issues.filter((i) => i.resolved).length,
      customerActionRequired: issues.filter((i) => !i.resolved && i.classification === 'customer_action_required').length,
      automaticallyBlocked: issues.filter((i) => i.classification === 'automatically_blocked_by_browser_guard').length,
      remediatedByDefender: issues.filter((i) => i.classification === 'remediated_by_defender').length,
      nativeAgentRequired: issues.filter((i) => i.classification === 'native_agent_required').length,
      externalIntegrationRequired: issues.filter((i) => i.classification === 'external_integration_required').length,
    },
    generatedAt: new Date().toISOString(),
  };
}

export async function resolveCustomerRepairIssue(customerId: string, issueId: string) {
  if (mongoose.Types.ObjectId.isValid(issueId)) {
    const ev = await CyberSecurityEvent.findOne({ _id: issueId, customerId });
    if (!ev) throw new CyberCheckoutError(404, 'Repair issue not found.');
    ev.resolved = true;
    ev.resolvedAt = new Date();
    await ev.save();
    return { id: String(ev._id), resolved: true, sourceType: 'telemetry_event' as const };
  }

  const centre = await getCustomerRepairCentre(customerId);
  const target = centre.issues.find((i) => i.id === issueId);
  if (!target) {
    throw new CyberCheckoutError(404, 'Repair issue not found.');
  }
  if (!RESOLVABLE_CLASSIFICATIONS.has(target.classification)) {
    throw new CyberCheckoutError(
      400,
      `Issue classification '${target.classification}' cannot be manually resolved by customer.`,
    );
  }

  const state = await getOrCreateHybridState(customerId);
  if (!state.resolvedIssueIds.includes(issueId)) {
    state.resolvedIssueIds.push(issueId);
  }
  if (issueId === 'posture:defender:confirm') {
    state.defenderConfirmation = {
      customerConfirmedAt: new Date(),
      customerScanStatus: 'completed',
      independentlyVerified: false,
      notes: state.defenderConfirmation?.notes || 'Confirmed via Repair Centre',
    };
  }
  await state.save();
  return { id: issueId, resolved: true, sourceType: target.sourceType };
}

export async function generateCustomerDailyReport(customerId: string, now = new Date()) {
  const account = await CyberCustomerAccount.findById(customerId).lean();
  if (!account) throw new CyberCheckoutError(404, 'Customer account not found.');

  const active =
    account.subscriptionStatus === 'active' &&
    Boolean(account.annualExpiresAt && new Date(account.annualExpiresAt).getTime() > now.getTime());

  const state = await getOrCreateHybridState(customerId, now);
  const repair = await getCustomerRepairCentre(customerId);
  const events = await CyberSecurityEvent.find({ customerId }).lean();
  const learning = await CyberLearningState.findOne({ key: 'default' }).lean();

  const browserThreatsDetected = events.filter((e: any) =>
    ['phishing_domain_blocked', 'browser_extension_risk', 'dns_hijack_risk'].includes(e.eventType),
  ).length;
  const websitesBlocked = events.filter((e: any) => e.eventType === 'phishing_domain_blocked').length;
  const financialScamWarnings = events.filter((e: any) =>
    ['upi_risk_warned', 'scam_call_screened'].includes(e.eventType),
  ).length;
  const accountSecurityRisks = events.filter((e: any) =>
    ['remote_access_detected', 'agent_tamper_alert', 'startup_task_changed'].includes(e.eventType),
  ).length;

  const threatIntelUpdatesAvailable = Array.isArray(learning?.activeDomains) ? learning.activeDomains.length : 0;
  const issuesResolved = repair.counts.resolved;
  const issuesRequiringCustomerAction = repair.counts.customerActionRequired;

  const outstandingRecommendations = repair.issues
    .filter((i) => !i.resolved && i.classification === 'customer_action_required')
    .slice(0, 5)
    .map((i) => i.recommendedAction);

  const defenderScanStatus = state.defenderConfirmation?.customerScanStatus || 'pending';
  const independentlyVerified = Boolean(state.defenderConfirmation?.independentlyVerified);
  const defenderStatus: 'Scan result not verified' | 'Scan scheduled' =
    defenderScanStatus === 'scheduled' ? 'Scan scheduled' : 'Scan result not verified';

  const devices = account.devices || [];
  const allDevicesOffline =
    devices.length > 0 &&
    devices.every((d: any) => !d.lastSeenAt || now.getTime() - new Date(d.lastSeenAt).getTime() > 24 * 3600_000);

  let statusLabel: HybridStatusLabel;
  if (!active) {
    statusLabel = 'Protection inactive';
  } else if (issuesRequiringCustomerAction > 0) {
    statusLabel = 'Customer action required';
  } else if (websitesBlocked > 0 || browserThreatsDetected > 0) {
    statusLabel = 'Threat blocked';
  } else if (allDevicesOffline) {
    statusLabel = 'Device offline';
  } else if (state.pendingMissedRun || defenderScanStatus === 'pending') {
    statusLabel = 'Scan pending';
  } else if (defenderScanStatus === 'scheduled') {
    statusLabel = 'Scan scheduled';
  } else if (!independentlyVerified) {
    statusLabel = 'Scan result not verified';
  } else {
    statusLabel = 'Protected';
  }

  return {
    customerId,
    localDate: getLocalDateTimeParts(now, state.timezone).localDate,
    timezone: state.timezone,
    dailyScanTime: state.dailyScanTime,
    statusLabel,
    independentlyVerified: false,
    browserThreatsDetected,
    websitesBlocked,
    financialScamWarnings,
    accountSecurityRisks,
    threatIntelUpdatesAvailable,
    outstandingRecommendations,
    defenderStatus,
    issuesResolved,
    issuesRequiringCustomerAction,
    nextScheduledAt: state.nextScheduledAt ? new Date(state.nextScheduledAt).toISOString() : null,
    lastSuccessAt: state.lastSuccessAt ? new Date(state.lastSuccessAt).toISOString() : null,
    generatedAt: now.toISOString(),
  };
}

export async function executeDailyAssessmentForCustomer(
  customerId: string,
  source: 'scheduled' | 'missed_recovery' | 'manual_sync',
  now = new Date(),
) {
  const state = await getOrCreateHybridState(customerId, now);
  const local = getLocalDateTimeParts(now, state.timezone);
  const idempotencyKey = buildHybridIdempotencyKey(customerId, local.localDate);

  const alreadyRanToday =
    state.lastRunDateLocal === local.localDate ||
    state.runHistory.some((r: IHybridRunEntry) => r.idempotencyKey === idempotencyKey && r.status === 'completed');

  if (alreadyRanToday) {
    state.pendingMissedRun = false;
    state.lastThreatIntelSyncAt = now;
    state.nextScheduledAt = computeNextScheduledAt(state.timezone, state.dailyScanTime, now, local.localDate);
    await state.save();
    return { executed: false, deduplicated: true, idempotencyKey, state };
  }

  const report = await generateCustomerDailyReport(customerId, now);

  state.lastRunDateLocal = local.localDate;
  state.lastSuccessAt = now;
  state.pendingMissedRun = false;
  state.lastIdempotencyKey = idempotencyKey;
  state.lastThreatIntelSyncAt = now;
  state.nextScheduledAt = computeNextScheduledAt(state.timezone, state.dailyScanTime, now, local.localDate);
  state.runHistory.push({
    idempotencyKey,
    localDate: local.localDate,
    status: 'completed',
    source,
    timestamp: now,
    summary: `Status: ${report.statusLabel}; Defender: ${report.defenderStatus}; Action items: ${report.issuesRequiringCustomerAction}`,
  });
  if (state.runHistory.length > 14) {
    state.runHistory = state.runHistory.slice(-14);
  }
  await state.save();

  if (state.dailySummaryEnabled && state.notificationPreferences?.inApp !== false) {
    await createDeduplicatedCustomerNotification(customerId, {
      dedupeKey: `daily_report:${idempotencyKey}`,
      type: source === 'missed_recovery' ? 'missed_scan_recovery' : 'daily_report',
      severity: report.issuesRequiringCustomerAction > 0 ? 'medium' : 'info',
      title:
        source === 'missed_recovery'
          ? `Missed Daily Protection Sync Completed (${local.localDate})`
          : `Daily Security Summary (${local.localDate})`,
      message: `Status: ${report.statusLabel}. Defender status: ${report.defenderStatus}. ${report.issuesRequiringCustomerAction} item(s) require your action.`,
      metadata: {
        idempotencyKey,
        statusLabel: report.statusLabel,
        defenderStatus: report.defenderStatus,
      },
    });
  }

  let emailDelivered = false;
  if (state.dailySummaryEnabled && state.notificationPreferences?.email) {
    try {
      const account = await CyberCustomerAccount.findById(customerId).select('email').lean();
      if (account?.email) {
        const res = await NotificationDeliveryService.sendEmail({
          to: account.email,
          subject: `Cyber THaD Daily Security Summary (${local.localDate})`,
          text: `Status: ${report.statusLabel}\nDefender status: ${report.defenderStatus}\nIssues requiring action: ${report.issuesRequiringCustomerAction}`,
          purpose: 'cyber_daily_summary',
        });
        emailDelivered = Boolean(res.delivered);
      }
    } catch {
      // Fail-safe when email provider credentials are absent in local/test runs
    }
  }

  return { executed: true, deduplicated: false, idempotencyKey, state, report, emailDelivered };
}

export async function syncCustomerHybridProtection(customerId: string, now = new Date()) {
  const account = await CyberCustomerAccount.findById(customerId).lean();
  if (!account) throw new CyberCheckoutError(404, 'Customer account not found.');

  const state = await getOrCreateHybridState(customerId, now);
  const local = getLocalDateTimeParts(now, state.timezone);

  const pastScheduledTime = local.localTime > state.dailyScanTime;
  const missedToday = !state.lastRunDateLocal || state.lastRunDateLocal < local.localDate;

  let recoveryExecuted = false;
  let deduplicated = false;

  if (pastScheduledTime && missedToday) {
    if (state.missedScanRecovery) {
      const res = await executeDailyAssessmentForCustomer(customerId, 'missed_recovery', now);
      recoveryExecuted = res.executed;
      deduplicated = res.deduplicated;
    } else {
      state.pendingMissedRun = true;
      state.lastThreatIntelSyncAt = now;
      await state.save();
    }
  } else {
    state.lastThreatIntelSyncAt = now;
    state.nextScheduledAt = computeNextScheduledAt(state.timezone, state.dailyScanTime, now, state.lastRunDateLocal);
    await state.save();
  }

  const freshState = await getOrCreateHybridState(customerId, now);
  const report = await generateCustomerDailyReport(customerId, now);

  return {
    syncedAt: now.toISOString(),
    recoveryExecuted,
    deduplicated,
    pendingMissedRun: freshState.pendingMissedRun,
    state: freshState,
    report,
  };
}

export async function getCyberReleaseConfig(): Promise<ICyberReleaseConfig> {
  const existing = await CyberReleaseConfig.findOne({ key: 'singleton' }).lean<ICyberReleaseConfig | null>();
  if (existing) return existing;
  const created = await CyberReleaseConfig.create({ key: 'singleton' });
  return created.toObject() as ICyberReleaseConfig;
}

export async function updateCyberReleaseConfig(
  actorId: string,
  input: z.input<typeof releaseConfigUpdateSchema>,
): Promise<ICyberReleaseConfig> {
  const v = releaseConfigUpdateSchema.parse(input);
  const updated = await CyberReleaseConfig.findOneAndUpdate(
    { key: 'singleton' },
    {
      $set: {
        ...v,
        updatedBy: actorId,
        updatedAt: new Date(),
      },
      $setOnInsert: { key: 'singleton' },
    },
    { upsert: true, returnDocument: 'after' },
  ).lean<ICyberReleaseConfig>();
  return updated!;
}

export async function notifyCustomersOfNativeUpgrade(actorId = 'system') {
  const now = new Date();
  const release = await getCyberReleaseConfig();
  const activeCustomers = await CyberCustomerAccount.find({
    subscriptionStatus: 'active',
    annualExpiresAt: { $gt: now },
  })
    .select('_id planCode email')
    .lean();

  const versionTag = release.updatedAt ? new Date(release.updatedAt).toISOString().slice(0, 10) : now.toISOString().slice(0, 10);
  const dedupeKey = `native_upgrade:${versionTag}`;

  let notifiedCount = 0;
  let emailsSent = 0;
  for (const customer of activeCustomers) {
    const res = await createDeduplicatedCustomerNotification(String(customer._id), {
      dedupeKey,
      type: 'native_upgrade',
      severity: 'info',
      title: 'Cyber THaD Protection Upgrade Available (Included in Your Plan)',
      message:
        'Approved Cyber THaD native/browser protection updates are available in the Update Centre at no additional charge for your active subscription.',
      metadata: {
        planCode: customer.planCode,
        triggeredBy: actorId,
        nativeWindowsApproved: release.nativeWindowsApproved,
        nativeAndroidApproved: release.nativeAndroidApproved,
        browserChromeApproved: release.browserChromeApproved,
        browserEdgeApproved: release.browserEdgeApproved,
        browserFirefoxApproved: release.browserFirefoxApproved,
        noAdditionalCharge: true,
      },
    });
    if (res.created) {
      notifiedCount += 1;
      if (customer.email) {
        try {
          const emailRes = await NotificationDeliveryService.sendEmail({
            to: customer.email,
            subject: 'Cyber THaD Protection Upgrade Available (Included in Your Plan)',
            text: 'Your Cyber THaD subscription now includes newly approved native/browser protection updates at no additional charge. Visit https://www.workezzy.co.in/downloads to activate.',
            purpose: 'cyber_native_upgrade',
          });
          if (emailRes.delivered) emailsSent += 1;
        } catch {
          // Non-blocking when provider is unconfigured
        }
      }
    }
  }

  return {
    notifiedCount,
    emailsSent,
    totalActiveSubscribers: activeCustomers.length,
    dedupeKey,
    noAdditionalCharge: true,
  };
}

export async function runHybridCronTick(now = new Date()) {
  const states = await CyberHybridProtectionState.find({ onlineSyncEnabled: true }).limit(1000);
  let processedCount = 0;
  let executedCount = 0;
  let skippedCount = 0;
  let errorsCount = 0;

  for (const state of states) {
    processedCount += 1;
    try {
      const local = getLocalDateTimeParts(now, state.timezone);
      const isDueByTime = local.localTime >= state.dailyScanTime && state.lastRunDateLocal < local.localDate;
      const isDueByNextAt = state.nextScheduledAt ? new Date(state.nextScheduledAt).getTime() <= now.getTime() : false;

      if ((isDueByTime || isDueByNextAt) && state.lastRunDateLocal !== local.localDate) {
        const res = await executeDailyAssessmentForCustomer(state.customerId, 'scheduled', now);
        if (res.executed) executedCount += 1;
        else skippedCount += 1;
      } else {
        state.lastThreatIntelSyncAt = now;
        await state.save();
        skippedCount += 1;
      }
    } catch {
      errorsCount += 1;
    }
  }

  return {
    processedCount,
    executedCount,
    skippedCount,
    errorsCount,
    timestamp: now.toISOString(),
  };
}

export function startCyberHybridScheduler() {
  const timer = setInterval(() => {
    void runHybridCronTick().catch(() => {
      console.warn('[CyberHybridScheduler] Cron tick will retry next cycle.');
    });
  }, 15 * 60 * 1000);
  timer.unref();
  return timer;
}
