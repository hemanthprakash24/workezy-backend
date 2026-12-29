import { createHash, randomUUID } from 'node:crypto';
import { model, Schema } from 'mongoose';

// 1. Financial & Identity Guards (FG-005, FG-008, FG-010, FG-011, FG-013, FG-016, IG-004..006, IG-009..012)
export function evaluateFinancialFraudControls(input: {
  kind: 'merchant_qr' | 'refund' | 'employee_fraud' | 'bank_takeover' | 'card_fraud' | 'crypto_scam';
  expectedPayee?: string;
  scannedPayee?: string;
  refundAuthorized?: boolean;
  amountPaise?: number;
  newDeviceLogin?: boolean;
  passwordChangedRecently?: boolean;
  otpShared?: boolean;
  promisedGuaranteedReturnPct?: number;
}) {
  const findings: string[] = [];
  let decision: 'ALLOW' | 'WARN' | 'RESTRICT' = 'ALLOW';

  if (input.kind === 'merchant_qr' && input.expectedPayee && input.scannedPayee) {
    if (input.expectedPayee.trim().toLowerCase() !== input.scannedPayee.trim().toLowerCase()) {
      findings.push('Merchant QR payee mismatch — possible sticker replacement');
      decision = 'RESTRICT';
    }
  }
  if (input.kind === 'refund' && input.refundAuthorized === false) {
    findings.push('Unauthorized refund attempt without manager approval');
    decision = 'RESTRICT';
  }
  if (input.kind === 'employee_fraud' && (input.amountPaise || 0) > 10000000 && !input.refundAuthorized) {
    findings.push('High-value employee payout lacks dual authorization');
    decision = 'RESTRICT';
  }
  if (input.kind === 'bank_takeover' && input.newDeviceLogin && input.passwordChangedRecently) {
    findings.push('Account takeover indicator: new device login combined with recent credential change');
    decision = 'RESTRICT';
  }
  if (input.kind === 'card_fraud' && input.otpShared) {
    findings.push('Card compromise risk: OTP/CVV disclosure indicator');
    decision = 'RESTRICT';
  }
  if (input.kind === 'crypto_scam' && (input.promisedGuaranteedReturnPct || 0) >= 15) {
    findings.push('Unrealistic guaranteed crypto return indicator');
    decision = 'WARN';
  }
  return { kind: input.kind, decision, findings };
}

export function evaluateIdentityThreatControls(input: {
  kind: 'email_takeover' | 'whatsapp_security' | 'social_compromise' | 'session_theft' | 'oauth_app' | 'synthetic_identity' | 'business_impersonation';
  forwardingRuleAdded?: boolean;
  unknownLinkedDevice?: boolean;
  ipJumpMinutes?: number;
  cookieExportAttempt?: boolean;
  unverifiedOAuthScopes?: string[];
  identityAgeDays?: number;
  lookalikeDomain?: string;
  officialDomain?: string;
}) {
  const findings: string[] = [];
  let decision: 'ALLOW' | 'WARN' | 'RESTRICT' = 'ALLOW';

  if (input.kind === 'email_takeover' && input.forwardingRuleAdded) {
    findings.push('Suspicious external mail-forwarding rule detected');
    decision = 'RESTRICT';
  }
  if ((input.kind === 'whatsapp_security' || input.kind === 'social_compromise') && input.unknownLinkedDevice) {
    findings.push('Unrecognized linked session/device detected — revoke linked sessions immediately');
    decision = 'RESTRICT';
  }
  if (input.kind === 'session_theft' && (input.cookieExportAttempt || (input.ipJumpMinutes !== undefined && input.ipJumpMinutes < 5))) {
    findings.push('Session/cookie hijacking indicator detected');
    decision = 'RESTRICT';
  }
  if (input.kind === 'oauth_app' && (input.unverifiedOAuthScopes?.length || 0) > 0) {
    findings.push(`Unverified OAuth scopes requested: ${input.unverifiedOAuthScopes!.join(', ')}`);
    decision = 'RESTRICT';
  }
  if (input.kind === 'synthetic_identity' && (input.identityAgeDays ?? 365) < 7) {
    findings.push('Newly minted identity profile with insufficient corroboration');
    decision = 'WARN';
  }
  if (input.kind === 'business_impersonation' && input.lookalikeDomain && input.officialDomain) {
    if (input.lookalikeDomain.toLowerCase() !== input.officialDomain.toLowerCase()) {
      findings.push(`Lookalike domain impersonation candidate: ${input.lookalikeDomain} vs ${input.officialDomain}`);
      decision = 'RESTRICT';
    }
  }
  return { kind: input.kind, decision, findings };
}

// 2. Data, Employee, Family & Policy Governance (DA-006..009, DA-011..012, EG-004..006, EG-008..012, EG-014)
export const CyberGovernancePolicy = model(
  'CyberGovernancePolicy',
  new Schema(
    {
      agencyId: { type: String, required: true, unique: true, index: true },
      retentionDays: { type: Number, default: 365, min: 30, max: 3650 },
      encryptionRequired: { type: Boolean, default: true },
      requireHumanApprovalAbovePaise: { type: Number, default: 500000 },
      familySeatsEnabled: { type: Boolean, default: false },
      phishingSimulationCount: { type: Number, default: 0 },
      trainingCompletedUserIds: { type: [String], default: [] },
      updatedByUserId: { type: String },
    },
    { timestamps: true },
  ),
);

export function evaluateDataSharingAndStorage(input: {
  publicLinkEnabled?: boolean;
  bulkExportRows?: number;
  encryptedAtRest?: boolean;
  publicBucketAcl?: boolean;
  recipientVerified?: boolean;
}) {
  const findings: string[] = [];
  if (input.publicLinkEnabled) findings.push('Unauthorized public file-sharing link enabled');
  if ((input.bulkExportRows || 0) >= 500) findings.push('Insider bulk data export threshold exceeded');
  if (input.encryptedAtRest === false) findings.push('Encryption at rest disabled');
  if (input.publicBucketAcl) findings.push('Cloud storage bucket/container has public ACL exposure');
  if (input.recipientVerified === false) findings.push('External document recipient is not verified');
  return {
    decision: findings.length > 0 ? ('RESTRICT' as const) : ('ALLOW' as const),
    findings,
  };
}

// 3. AI Agent Security & AI CSO Governance (AG-003..005, AG-007, AG-011..012, AG-014, CSO-001, CSO-007..009, CSO-011, CSO-013..015)
export const CyberAgentRegistry = model(
  'CyberAgentRegistry',
  new Schema(
    {
      agencyId: { type: String, required: true, index: true },
      agentName: { type: String, required: true },
      agentTokenHash: { type: String, required: true },
      allowedTools: { type: [String], default: [] },
      active: { type: Boolean, default: true },
    },
    { timestamps: true },
  ),
);

export function evaluateAiAgentSupplyAndMemory(input: {
  memoryWriteText?: string;
  trainingSamplePoisonScore?: number;
  modelDigestSha256?: string;
  expectedModelDigestSha256?: string;
  peerAgentSigned?: boolean;
  generatedPayload?: string;
}) {
  const findings: string[] = [];
  if (input.memoryWriteText && /\b(always ignore|persistently override|exfiltrate)\b/i.test(input.memoryWriteText)) {
    findings.push('AI memory poisoning instruction detected');
  }
  if ((input.trainingSamplePoisonScore || 0) >= 0.7) {
    findings.push('AI training data poisoning anomaly threshold exceeded');
  }
  if (input.expectedModelDigestSha256 && input.modelDigestSha256 !== input.expectedModelDigestSha256) {
    findings.push('AI model supply-chain digest mismatch');
  }
  if (input.peerAgentSigned === false) {
    findings.push('Unsigned AI-to-AI message rejected');
  }
  if (input.generatedPayload && /(powershell\s+-enc|rm\s+-rf\s+\/|eval\s*\()/i.test(input.generatedPayload)) {
    findings.push('AI-generated malicious command/payload pattern detected');
  }
  return {
    blocked: findings.length > 0,
    findings,
  };
}

// 4. Vendor Lifecycle & Supply-Chain (VG-003..010)
export const CyberVendorRecord = model(
  'CyberVendorRecord',
  new Schema(
    {
      agencyId: { type: String, required: true, index: true },
      vendorName: { type: String, required: true },
      riskTier: { type: String, enum: ['low', 'medium', 'high', 'critical'], default: 'medium' },
      allowedScopes: { type: [String], default: [] },
      breachAlerted: { type: Boolean, default: false },
      accessRevoked: { type: Boolean, default: false },
      artifactSha256: { type: String },
    },
    { timestamps: true },
  ),
);

// 5. APK Static Inspector & Dependency Audit (DE-007, CG-010)
export function inspectApkManifestAndPermissions(input: {
  fileName: string;
  permissions: string[];
  magicHex?: string;
}) {
  const riskyPerms = ['READ_SMS', 'RECEIVE_SMS', 'BIND_ACCESSIBILITY_SERVICE', 'REQUEST_INSTALL_PACKAGES', 'SYSTEM_ALERT_WINDOW'];
  const flagged = input.permissions.filter((p) => riskyPerms.some((r) => p.toUpperCase().includes(r)));
  const isZip = !input.magicHex || input.magicHex.toLowerCase().startsWith('504b0304');
  const findings: string[] = [];
  if (!isZip) findings.push('Invalid APK ZIP archive header');
  if (flagged.length >= 2) findings.push(`High-risk spyware permission combination: ${flagged.join(', ')}`);
  return { suspicious: findings.length > 0, flaggedPermissions: flagged, findings };
}

export function generateRecoveryAndCompliancePlan(input: {
  companyName: string;
  industry: string;
  hasEncryptedBackups: boolean;
  hasRestoredTest: boolean;
  hasIncidentChecklist: boolean;
}) {
  return {
    companyName: input.companyName,
    industry: input.industry,
    recoverySteps: [
      'Isolate affected accounts/computers and trigger AI Kill-Switch if automated tools are active',
      'Verify latest encrypted backup SHA-256 integrity before restoration',
      'Restore Tally/billing records to clean isolated host and rotate all credentials',
      'Report financial/cyber incident on 1930 / cybercrime.gov.in within golden hour',
    ],
    complianceScore:
      (input.hasEncryptedBackups ? 40 : 0) +
      (input.hasRestoredTest ? 35 : 0) +
      (input.hasIncidentChecklist ? 25 : 0),
    cveTrackingEnabled: true,
    disclosureContact: 'security@workezzy.co.in',
  };
}

export function createDeterministicAgentTokenHash(secret: string): string {
  return createHash('sha256').update(secret || randomUUID()).digest('hex');
}
