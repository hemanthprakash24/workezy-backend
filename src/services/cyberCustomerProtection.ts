import { z } from 'zod';
import { CyberCustomerAccount } from './cyberCustomer.js';
import { CyberCheckoutError } from './cyberCustomerBilling.js';
import { requireActiveCyberCustomer } from './cyberCustomerDevices.js';
import { analyze } from './cyberEngines.js';
import { lookupFinancialIdentifierRisk, parseUpiIntent } from './cyberFinancialIntel.js';

/** Customer-side, user-assisted checks. Never executes payloads, visits URLs, scans files or sends raw text to external systems. */
export const customerScamSchema = z
  .strictObject({
    text: z.string().trim().max(4096).optional(),
    qrPayload: z.string().trim().max(1024).optional(),
    sourceChannel: z
      .enum(['whatsapp', 'sms', 'call_transcript', 'email', 'qr', 'web'])
      .optional(),
    voiceCallbackVerified: z.boolean().optional(),
    language: z.enum(['en', 'ta', 'hi', 'ml', 'te', 'kn', 'auto']).optional(),
  })
  .refine((v) => !!v.text || !!v.qrPayload, 'Enter a message or decoded QR text.');

export const healthSettingsSchema = z
  .strictObject({
    encrypted: z.boolean().optional(),
    locked: z.boolean().optional(),
    updates: z.boolean().optional(),
    firewall: z.boolean().optional(),
    rootedOrJailbroken: z.boolean().optional(),
    unknownSourcesEnabled: z.boolean().optional(),
  })
  .refine(
    (v) => Object.values(v).some((x) => typeof x === 'boolean'),
    'Report at least one setting.',
  );

export const customerHealthSchema = z.strictObject({
  deviceId: z.string().uuid(),
  settings: healthSettingsSchema,
});

export const upiRiskCheckSchema = z
  .strictObject({
    qrOrUri: z.string().trim().max(1024).optional(),
    payeeUpiId: z.string().trim().max(128).optional(),
    expectedPayeeName: z.string().trim().max(120).optional(),
    phoneNumber: z.string().trim().max(24).optional(),
    remoteAccessAppMentioned: z.boolean().optional(),
  })
  .refine(
    (v) => !!v.qrOrUri || !!v.payeeUpiId || !!v.phoneNumber,
    'Enter a UPI QR/URI, UPI ID, or mobile number to check.',
  );

export const networkCctvCheckSchema = z.strictObject({
  authorizedOwnerConsent: z.literal(true),
  wifiSecurity: z.enum(['open', 'wep', 'wpa', 'wpa2', 'wpa3', 'unknown']).optional(),
  openPorts: z.array(z.number().int().min(1).max(65535)).max(32).optional(),
  cameraDefaultCredentials: z.boolean().optional(),
  cameraFirmwareOutdated: z.boolean().optional(),
  unknownDevicesDetected: z.number().int().min(0).max(500).optional(),
});

export const privacyDataCheckSchema = z.strictObject({
  textToCheckForSecrets: z.string().max(4096).optional(),
  backupConfigured: z.boolean().optional(),
  encryptedBackup: z.boolean().optional(),
  offlineBackupCopy: z.boolean().optional(),
  excessiveAppPermissions: z.boolean().optional(),
});

async function activeAccount(customerId: string) {
  const account = await CyberCustomerAccount.findById(customerId).lean();
  await requireActiveCyberCustomer(account);
  return account!;
}

export function compileCustomerScamReport(input: z.input<typeof customerScamSchema>) {
  const v = customerScamSchema.parse(input);
  const text = v.text || 'Decoded QR payload provided for review.';
  const engineLang = v.language === 'ta' ? 'ta' : 'en';
  const report = analyze(1, {
    text,
    sourceChannel: v.sourceChannel,
    qrPayload: v.qrPayload,
    voiceCallbackVerified: v.voiceCallbackVerified,
    language: engineLang,
  });
  const findings = new Set(report.findings);
  const actionSteps: string[] = [];

  const combined = (text + ' ' + (v.qrPayload || ''))
    .normalize('NFKC')
    .replace(/[\u200b-\u200d\ufeff]/g, '');

  if (/\b(digital arrest|cbi|ncb|customs|trai|police|cyber crime)\b/i.test(combined)) {
    findings.add('Possible digital arrest or law-enforcement impersonation scam.');
    actionSteps.push('Disconnect the call immediately. Indian police/CBI never conduct video-call arrests or demand money transfers.');
  }
  if (/\b(anydesk|teamviewer|quicksupport|rustdesk|screen\s*share)\b/i.test(combined)) {
    findings.add('Suspicious remote-access tool request detected.');
    actionSteps.push('Never install screen-sharing apps or share remote codes for banking, KYC, or refund help.');
  }
  if (/\b(part[-\s]?time job|work from home|telegram task|prepaid task|guaranteed return|double money|crypto profit)\b/i.test(combined)) {
    findings.add('Possible fake job, task, or investment scam indicator.');
    actionSteps.push('Do not pay registration, task, or deposit fees to unlock earnings.');
  }
  if (/\b(lottery|won\s*₹|prize winner|claim reward|kyc expired|account blocked)\b/i.test(combined)) {
    findings.add('Possible prize/lottery or fake bank KYC urgency scam.');
    actionSteps.push('Verify directly using your bank’s official app or helpline printed on your card.');
  }
  if (/\bupi:\/\/pay(?:[?\s]|$)/i.test(combined)) {
    findings.add(
      'UPI pay intent can send money. Confirm the payee and amount; scanning is not needed to receive a refund.',
    );
    actionSteps.push('Cancel if someone asked you to scan a QR or enter your UPI PIN to receive money.');
  }
  if (/\b(?:javascript|data|file|intent):/i.test(combined)) {
    findings.add('Unexpected executable or non-web URI scheme; do not open.');
  }
  for (const candidate of combined.match(/https?:\/\/[^\s<>]{1,2048}/gi) || []) {
    try {
      const url = new URL(candidate);
      if (url.protocol === 'http:')
        findings.add('Unencrypted HTTP link; do not submit credentials or payment details.');
      if (['bit.ly', 'tinyurl.com', 't.co', 'rb.gy', 'cutt.ly', 'is.gd'].includes(url.hostname.toLowerCase()))
        findings.add('Shortened link hides the final destination.');
      if (
        url.username ||
        url.password ||
        url.hostname.includes('xn--') ||
        /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)
      )
        findings.add(
          'Link uses credentials, an internationalized label or a numeric host. Confirm the destination',
        );
      if (/\.(apk|zip|scr|exe|bat|cmd)$/i.test(url.pathname))
        findings.add('Link points directly to an installable or executable payload');
    } catch {
      findings.add('Link could not be parsed');
    }
  }

  if (findings.size && actionSteps.length === 0) {
    actionSteps.push('Do not click links, share OTP/PIN, or transfer money. Call 1930 if money was debited.');
  }

  return {
    check: 'scam_link_qr' as const,
    outcome: findings.size ? ('review' as const) : ('inconclusive' as const),
    findings: [...findings],
    actionSteps,
    advice: report.advice,
    tamilAdvice: report.tamilAdvice,
    limitation:
      'Reported text and decoded QR indicators only. No link reputation lookup, malware scan, passive monitoring or safety guarantee.',
    inputStored: false,
  };
}

export async function analyzeCustomerScam(
  customerId: string,
  input: z.input<typeof customerScamSchema>,
) {
  await activeAccount(customerId);
  return compileCustomerScamReport(input);
}

export async function analyzeUpiPaymentRisk(
  customerId: string,
  input: z.input<typeof upiRiskCheckSchema>,
) {
  await activeAccount(customerId);
  const v = upiRiskCheckSchema.parse(input);
  const parsed = v.qrOrUri ? parseUpiIntent(v.qrOrUri) : { isUpiUri: false };
  const targetVpa = (v.payeeUpiId || parsed.payeeVpa || '').trim().toLowerCase();
  const findings: string[] = [];

  if (parsed.isUpiUri && parsed.note && /\b(refund|cashback|receive|prize|kyc|unlock)\b/i.test(parsed.note)) {
    findings.push('UPI pay QR contains refund/receive wording. UPI pay links debit your account; never scan to receive money.');
  }
  if (
    v.expectedPayeeName &&
    parsed.payeeName &&
    !parsed.payeeName.toLowerCase().includes(v.expectedPayeeName.toLowerCase())
  ) {
    findings.push(`Beneficiary name mismatch: QR payee "${parsed.payeeName}" differs from expected "${v.expectedPayeeName}".`);
  }
  if (v.remoteAccessAppMentioned) {
    findings.push('Remote access active/requested during payment is a high-risk financial fraud pattern.');
  }

  let intelMatch: Awaited<ReturnType<typeof lookupFinancialIdentifierRisk>> = null;
  if (targetVpa) {
    intelMatch = await lookupFinancialIdentifierRisk('upi_id', targetVpa);
  }
  if (!intelMatch && v.phoneNumber) {
    intelMatch = await lookupFinancialIdentifierRisk('phone', v.phoneNumber.replace(/\D/g, ''));
  }
  if (intelMatch) {
    findings.push(
      `Identifier flagged (${intelMatch.reviewStatus}, confidence: ${intelMatch.confidenceLevel}, source: ${intelMatch.sourceProvenance}): ${intelMatch.reasonSummary}`,
    );
  }

  return {
    check: 'upi_shield' as const,
    parsedIntent: parsed,
    payeeUpiId: targetVpa || null,
    verificationStatus: intelMatch
      ? intelMatch.reviewStatus
      : ('unverified_external' as const),
    outcome: findings.length > 0 ? ('review' as const) : ('inconclusive' as const),
    findings,
    disclaimer:
      'Unknown beneficiaries are NOT guaranteed safe. External NPCI/I4C/bank real-time verification requires an authorized institutional partnership.',
    inputStored: false,
  };
}

export async function analyzeNetworkCctvRisk(
  customerId: string,
  input: z.input<typeof networkCctvCheckSchema>,
) {
  await activeAccount(customerId);
  const v = networkCctvCheckSchema.parse(input);
  const findings: string[] = [];
  const recommendations: string[] = [];

  if (v.wifiSecurity && ['open', 'wep', 'wpa'].includes(v.wifiSecurity)) {
    findings.push(`Insecure Wi-Fi security mode (${v.wifiSecurity.toUpperCase()}).`);
    recommendations.push('Switch router encryption to WPA2-AES or WPA3.');
  }
  const riskyPorts = (v.openPorts || []).filter((p) => [23, 80, 554, 8000, 37777, 3389].includes(p));
  if (riskyPorts.length > 0) {
    findings.push(`Exposed management/camera/remote ports reported: ${riskyPorts.join(', ')}.`);
    recommendations.push('Disable router UPnP/port forwarding for RTSP (554), Telnet (23), and DVR ports; use VPN for remote viewing.');
  }
  if (v.cameraDefaultCredentials) {
    findings.push('Camera/NVR using default factory password.');
    recommendations.push('Change NVR and IP camera admin passwords immediately.');
  }
  if (v.cameraFirmwareOutdated) {
    findings.push('Outdated camera/router firmware reported.');
    recommendations.push('Update router and camera firmware from the official vendor portal.');
  }
  if ((v.unknownDevicesDetected || 0) > 0) {
    findings.push(`${v.unknownDevicesDetected} unrecognized device(s) reported on authorized LAN.`);
    recommendations.push('Verify MAC addresses in router DHCP list and change Wi-Fi passphrase if unauthorized.');
  }

  return {
    check: 'network_cctv_shield' as const,
    outcome: findings.length > 0 ? ('review' as const) : ('inconclusive' as const),
    findings,
    recommendations,
    limitation:
      'Authorized owner-reported network & camera risk assessment only. Cyber THaD does not access private camera video streams or perform unauthorized network scans.',
  };
}

export async function analyzePrivacyDataRisk(
  customerId: string,
  input: z.input<typeof privacyDataCheckSchema>,
) {
  await activeAccount(customerId);
  const v = privacyDataCheckSchema.parse(input);
  const findings: string[] = [];

  if (v.textToCheckForSecrets) {
    if (/\b(AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|sk_live_[0-9A-Za-z]{20,}|rzp_live_[0-9A-Za-z]{10,})\b/.test(v.textToCheckForSecrets)) {
      findings.push('Possible live API key or cloud credential detected in text. Rotate the secret immediately.');
    }
    if (/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/.test(v.textToCheckForSecrets)) {
      findings.push('12-digit identifier pattern detected; avoid sharing Aadhaar/sensitive IDs over unencrypted channels.');
    }
  }
  if (v.backupConfigured === false) findings.push('Business/personal backup is not configured.');
  if (v.encryptedBackup === false) findings.push('Backup encryption is disabled.');
  if (v.offlineBackupCopy === false) findings.push('No offline/isolated backup copy for ransomware recovery.');
  if (v.excessiveAppPermissions) findings.push('Excessive mobile/browser permissions reported.');

  return {
    check: 'privacy_data_shield' as const,
    outcome: findings.length > 0 ? ('review' as const) : ('inconclusive' as const),
    findings,
    inputStored: false,
    limitation:
      'Privacy checks never store pasted text. Automated continuous file-integrity monitoring requires an enrolled native endpoint agent.',
  };
}

export const CUSTOMER_HEALTH_FIELDS = [
  'encrypted',
  'locked',
  'updates',
  'firewall',
  'rootedOrJailbroken',
  'unknownSourcesEnabled',
] as const;

export function compileCustomerHealthReport(input: z.input<typeof healthSettingsSchema>) {
  const settings = healthSettingsSchema.parse(input);
  const { firewall, ...deviceSettings } = settings;
  const report = Object.values(deviceSettings).some((x) => typeof x === 'boolean')
    ? analyze(5, deviceSettings)
    : null;
  const findings = new Set(report?.findings || []);
  if (firewall === false) findings.add('Firewall reported disabled');
  return {
    check: 'device_health' as const,
    source: 'user_reported' as const,
    settings,
    outcome: findings.size ? ('review' as const) : ('inconclusive' as const),
    findings: [...findings],
    unassessed: CUSTOMER_HEALTH_FIELDS.filter((key) => typeof settings[key] !== 'boolean'),
    advice:
      report?.advice ||
      'Confirm firewall and software update settings using the device operating system.',
    tamilAdvice: report?.tamilAdvice,
    limitation:
      'Self-reported settings only; not a verified OS audit or evidence of malware protection.',
  };
}

export async function saveCustomerHealthReport(
  customerId: string,
  input: z.input<typeof customerHealthSchema>,
) {
  const body = customerHealthSchema.parse(input);
  const account = await activeAccount(customerId);
  if (!account.devices.some((device) => device.id === body.deviceId))
    throw new CyberCheckoutError(404, 'Device not found.');
  const report = compileCustomerHealthReport(body.settings);
  const assessedAt = new Date();
  const updated = await CyberCustomerAccount.updateOne(
    {
      _id: account._id,
      subscriptionStatus: 'active',
      annualExpiresAt: { $gt: assessedAt },
      'devices.id': body.deviceId,
    },
    {
      $set: {
        'devices.$.healthReport': {
          source: 'user_reported',
          assessedAt,
          settings: report.settings,
        },
      },
    },
  );
  if (!updated.matchedCount)
    throw new CyberCheckoutError(403, 'Device or subscription changed.');
  return { ...report, deviceId: body.deviceId, assessedAt };
}

export async function buildCustomerSecuritySummary(customerId: string) {
  const account = await CyberCustomerAccount.findById(customerId).lean();
  if (!account) throw new CyberCheckoutError(404, 'Customer account not found.');
  const active =
    account.subscriptionStatus === 'active' &&
    Boolean(account.annualExpiresAt && new Date(account.annualExpiresAt).getTime() > Date.now());
  const devices = account.devices || [];
  const connectedDevices = devices.filter((d: any) => d.status === 'connected' || Boolean(d.activatedAt && d.lastSeenAt)).length;
  const devicesNeedingHealth = devices.filter((d) => !d.healthReport?.assessedAt).length;
  const prioritizedActions: string[] = [];

  if (!active) {
    prioritizedActions.push('Activate a paid Cyber THaD subscription to unlock customer safety tools.');
  } else {
    if (devices.length === 0) prioritizedActions.push('Enroll your primary mobile or computer to track device posture.');
    if (devicesNeedingHealth > 0)
      prioritizedActions.push(`Complete self-reported OS health check for ${devicesNeedingHealth} enrolled device(s).`);
    if (connectedDevices === 0 && devices.length > 0)
      prioritizedActions.push('Enrolled devices are not yet connected to a signed native agent; web manual checks remain active.');
  }

  return {
    subscriptionActive: active,
    accountType: account.accountType,
    categories: [
      {
        id: 'ai_scam_shield',
        name: 'AI Scam Shield',
        status: active ? 'protected' : 'protection_inactive',
        detail: active ? 'Manual scam, SMS/WhatsApp text, link & decoded-QR analysis ready.' : 'Paid subscription required.',
      },
      {
        id: 'financial_shield',
        name: 'Financial Shield',
        status: active ? 'attention_required' : 'protection_inactive',
        detail: active
          ? 'UPI Shield pre-payment QR/VPA risk analyzer active; receiver-side UPI Transaction Trace requires external NPCI/bank partnership.'
          : 'Paid subscription required.',
      },
      {
        id: 'device_shield',
        name: 'Device Shield',
        status: !active
          ? 'protection_inactive'
          : connectedDevices > 0
          ? 'attention_required'
          : 'device_offline',
        detail:
          connectedDevices > 0
            ? `${connectedDevices} device(s) paired; native Windows/Android signing pending for full continuous background enforcement.`
            : 'No live signed endpoint agent connected; manual OS health check available.',
      },
      {
        id: 'network_cctv_shield',
        name: 'Network & CCTV Shield',
        status: active ? 'attention_required' : 'protection_inactive',
        detail: active
          ? 'Authorized router, Wi-Fi & CCTV port/credential risk assessment ready.'
          : 'Paid subscription required.',
      },
      {
        id: 'privacy_data_shield',
        name: 'Privacy & Data Shield',
        status: active ? 'protected' : 'protection_inactive',
        detail: active
          ? 'Zero-storage secret/credential check & backup readiness audit ready.'
          : 'Paid subscription required.',
      },
      {
        id: 'ai_cso',
        name: 'AI Chief Security Officer',
        status: active ? 'protected' : 'protection_inactive',
        detail: 'Deterministic-first posture & incident prioritization active.',
      },
    ],
    prioritizedActions,
    generatedAt: new Date().toISOString(),
  };
}
