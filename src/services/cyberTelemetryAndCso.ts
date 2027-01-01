import { createHash } from 'node:crypto';
import mongoose, { Schema } from 'mongoose';
import { z } from 'zod';
import { CyberCustomerAccount } from './cyberCustomer.js';
import { CyberCheckoutError } from './cyberCustomerBilling.js';

export const SECURITY_EVENT_TYPES = [
  'malware_defender_assisted',
  'ransomware_behavior',
  'remote_access_detected',
  'usb_storage_inserted',
  'startup_task_changed',
  'network_unknown_device',
  'wifi_weak_security',
  'cctv_port_risk',
  'scam_call_screened',
  'phishing_domain_blocked',
  'upi_risk_warned',
  'dns_hijack_risk',
  'browser_extension_risk',
  'network_anomaly',
  'trojan_suspicious_process',
  'cryptojacking_risk',
  'botnet_outbound_risk',
  'backup_completed',
  'backup_failed',
  'agent_heartbeat',
  'agent_tamper_alert',
] as const;

export const DETECTION_SOURCES = [
  'CYBER_THAD_NATIVE',
  'WINDOWS_DEFENDER_ASSISTED',
  'CYBER_THAD_HEURISTIC',
  'OS_TELEMETRY',
  'THIRD_PARTY_INTEL',
] as const;

export const deviceEventSchema = z.strictObject({
  eventType: z.enum(SECURITY_EVENT_TYPES),
  severity: z.enum(['low', 'medium', 'high', 'critical']),
  detectionSource: z.enum(DETECTION_SOURCES),
  title: z.string().trim().min(2).max(160),
  detail: z.string().trim().max(500).default(''),
  processName: z.string().trim().max(120).optional(),
  filePathHash: z.string().trim().max(128).optional(),
  recommendedAction: z.string().trim().max(300).optional(),
});

export interface ICyberSecurityEvent {
  customerId: string;
  deviceId: string;
  eventType: (typeof SECURITY_EVENT_TYPES)[number];
  severity: 'low' | 'medium' | 'high' | 'critical';
  detectionSource: (typeof DETECTION_SOURCES)[number];
  title: string;
  detail: string;
  summaryHash: string;
  processName?: string;
  recommendedAction?: string;
  correlatedIncident?: string;
  occurrences: number;
  resolved: boolean;
  resolvedAt?: Date;
  falsePositiveReported: boolean;
  lastSeenAt: Date;
}

const cyberSecurityEventSchema = new Schema<ICyberSecurityEvent>(
  {
    customerId: { type: String, required: true, index: true },
    deviceId: { type: String, required: true, index: true },
    eventType: { type: String, enum: SECURITY_EVENT_TYPES, required: true },
    severity: { type: String, enum: ['low', 'medium', 'high', 'critical'], required: true },
    detectionSource: { type: String, enum: DETECTION_SOURCES, required: true },
    title: { type: String, required: true },
    detail: { type: String, default: '' },
    summaryHash: { type: String, required: true, index: true },
    processName: { type: String },
    recommendedAction: { type: String },
    correlatedIncident: { type: String },
    occurrences: { type: Number, default: 1 },
    resolved: { type: Boolean, default: false, index: true },
    resolvedAt: { type: Date },
    falsePositiveReported: { type: Boolean, default: false },
    lastSeenAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true },
);

export const CyberSecurityEvent =
  mongoose.models.CyberSecurityEvent ||
  mongoose.model<ICyberSecurityEvent>('CyberSecurityEvent', cyberSecurityEventSchema);

export async function ingestDeviceSecurityEvent(
  customerId: string,
  deviceId: string,
  input: z.input<typeof deviceEventSchema>,
) {
  const v = deviceEventSchema.parse(input);
  const now = new Date();
  const summaryHash = createHash('sha256')
    .update(`${v.eventType}:${v.title.toLowerCase()}:${v.processName || ''}`)
    .digest('hex');

  // Deduplicate identical unresolved events within 15 minutes
  const windowStart = new Date(now.getTime() - 15 * 60_000);
  const existing = await CyberSecurityEvent.findOneAndUpdate(
    {
      customerId,
      deviceId,
      summaryHash,
      resolved: false,
      lastSeenAt: { $gte: windowStart },
    },
    { $inc: { occurrences: 1 }, $set: { lastSeenAt: now } },
    { returnDocument: 'after' },
  );
  if (existing) {
    return { deduplicated: true, event: existing };
  }

  // Correlate remote access + financial/UPI warning within last 30 minutes
  let correlatedIncident: string | undefined;
  let effectiveSeverity = v.severity;
  if (v.eventType === 'upi_risk_warned' || v.eventType === 'remote_access_detected') {
    const partnerType =
      v.eventType === 'upi_risk_warned' ? 'remote_access_detected' : 'upi_risk_warned';
    const recentPartner = await CyberSecurityEvent.findOne({
      customerId,
      eventType: partnerType,
      resolved: false,
      lastSeenAt: { $gte: new Date(now.getTime() - 30 * 60_000) },
    }).lean();
    if (recentPartner) {
      correlatedIncident = 'remote_access_financial_fraud_risk';
      effectiveSeverity = 'critical';
    }
  }

  const created = await CyberSecurityEvent.create({
    customerId,
    deviceId,
    eventType: v.eventType,
    severity: effectiveSeverity,
    detectionSource: v.detectionSource,
    title: v.title,
    detail: v.detail,
    summaryHash,
    processName: v.processName,
    recommendedAction:
      v.recommendedAction ||
      (effectiveSeverity === 'critical'
        ? 'Disconnect remote access immediately and do not approve any payment.'
        : 'Review this security alert on the enrolled device.'),
    correlatedIncident,
    occurrences: 1,
    resolved: false,
    falsePositiveReported: false,
    lastSeenAt: now,
  });

  return { deduplicated: false, event: created };
}

export async function getCustomerIncidents(customerId: string) {
  return CyberSecurityEvent.find({ customerId })
    .sort({ resolved: 1, lastSeenAt: -1 })
    .limit(50)
    .lean();
}

export async function resolveCustomerIncident(
  customerId: string,
  incidentId: string,
  falsePositive = false,
) {
  if (!mongoose.Types.ObjectId.isValid(incidentId)) {
    throw new CyberCheckoutError(400, 'Invalid incident ID.');
  }
  const updated = await CyberSecurityEvent.findOneAndUpdate(
    { _id: incidentId, customerId },
    {
      $set: {
        resolved: true,
        resolvedAt: new Date(),
        falsePositiveReported: falsePositive,
      },
    },
    { returnDocument: 'after' },
  );
  if (!updated) throw new CyberCheckoutError(404, 'Incident not found.');
  return updated;
}

export async function buildAutomatedCsoDigest(customerId: string) {
  const account = await CyberCustomerAccount.findById(customerId).lean();
  if (!account) throw new CyberCheckoutError(404, 'Customer account not found.');

  const now = Date.now();
  const devices = account.devices || [];
  const offlineDevices = devices.filter(
    (d: any) => d.connectedAt && (!d.lastSeenAt || now - new Date(d.lastSeenAt).getTime() > 24 * 3600_000),
  );
  const openEvents = await CyberSecurityEvent.find({ customerId, resolved: false })
    .sort({ lastSeenAt: -1 })
    .limit(20)
    .lean();

  const criticalCount = openEvents.filter((e: any) => e.severity === 'critical').length;
  const highCount = openEvents.filter((e: any) => e.severity === 'high').length;

  return {
    openIncidentCount: openEvents.length,
    criticalCount,
    highCount,
    offlineDeviceCount: offlineDevices.length,
    enrolledDevicesCount: devices.length,
    openEvents,
    summaryText:
      openEvents.length > 0
        ? `${openEvents.length} unresolved security event(s) (${criticalCount} critical, ${highCount} high) require attention.`
        : offlineDevices.length > 0
        ? `${offlineDevices.length} enrolled device(s) have not sent a heartbeat in 24+ hours.`
        : devices.length === 0
        ? 'No enrolled devices yet. Enroll and pair a Windows PC or Android mobile for background monitoring.'
        : 'All enrolled devices are reporting cleanly with zero unresolved incidents.',
    generatedAt: new Date().toISOString(),
  };
}
