import { createHash } from 'node:crypto';
import mongoose, { Schema } from 'mongoose';

export type FinancialIdentifierType = 'upi_id' | 'phone' | 'domain' | 'bank_account';
export type FinancialReviewStatus = 'reported_suspicious' | 'confirmed_fraud' | 'cleared';
export type FinancialSourceProvenance =
  | 'cyber_thad_reviewed_intel'
  | 'i4c_partner_feed'
  | 'npci_partner_feed'
  | 'rbi_mulehunter_partner'
  | 'bank_risk_feed';

export interface ICyberFinancialIdentifier {
  identifierHash: string;
  identifierType: FinancialIdentifierType;
  maskedLabel: string;
  sourceProvenance: FinancialSourceProvenance;
  confidenceLevel: 'low' | 'medium' | 'high';
  reviewStatus: FinancialReviewStatus;
  reasonSummary: string;
  lastUpdatedAt: Date;
  expiresAt: Date;
}

const cyberFinancialIdentifierSchema = new Schema<ICyberFinancialIdentifier>(
  {
    identifierHash: { type: String, required: true, unique: true, index: true },
    identifierType: {
      type: String,
      enum: ['upi_id', 'phone', 'domain', 'bank_account'],
      required: true,
    },
    maskedLabel: { type: String, required: true },
    sourceProvenance: {
      type: String,
      enum: [
        'cyber_thad_reviewed_intel',
        'i4c_partner_feed',
        'npci_partner_feed',
        'rbi_mulehunter_partner',
        'bank_risk_feed',
      ],
      default: 'cyber_thad_reviewed_intel',
    },
    confidenceLevel: { type: String, enum: ['low', 'medium', 'high'], default: 'medium' },
    reviewStatus: {
      type: String,
      enum: ['reported_suspicious', 'confirmed_fraud', 'cleared'],
      default: 'reported_suspicious',
    },
    reasonSummary: { type: String, default: 'Reviewed risk indicator' },
    lastUpdatedAt: { type: Date, default: () => new Date() },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

export const CyberFinancialIdentifier =
  mongoose.models.CyberFinancialIdentifier ||
  mongoose.model<ICyberFinancialIdentifier>(
    'CyberFinancialIdentifier',
    cyberFinancialIdentifierSchema,
  );

export function hashFinancialIdentifier(type: FinancialIdentifierType, rawValue: string): string {
  const normalized = rawValue.trim().toLowerCase();
  return createHash('sha256').update(`${type}:${normalized}`).digest('hex');
}

export function maskIdentifier(value: string): string {
  const v = value.trim();
  if (v.includes('@')) {
    const [local, handle] = v.split('@');
    return `${local.slice(0, 2)}***@${handle}`;
  }
  if (v.length <= 4) return '****';
  return `${v.slice(0, 2)}***${v.slice(-2)}`;
}

export interface ParsedUpiIntent {
  isUpiUri: boolean;
  payeeVpa?: string;
  payeeName?: string;
  amount?: string;
  note?: string;
  merchantCode?: string;
}

export function parseUpiIntent(input: string): ParsedUpiIntent {
  const trimmed = input.trim();
  if (/^upi:\/\/pay\b/i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      return {
        isUpiUri: true,
        payeeVpa: url.searchParams.get('pa')?.trim() || undefined,
        payeeName: url.searchParams.get('pn')?.trim() || undefined,
        amount: url.searchParams.get('am')?.trim() || undefined,
        note: url.searchParams.get('tn')?.trim() || undefined,
        merchantCode: url.searchParams.get('mc')?.trim() || undefined,
      };
    } catch {
      return { isUpiUri: true };
    }
  }
  const vpaMatch = trimmed.match(/\b([a-z0-9._-]{2,64}@[a-z0-9.-]{2,32})\b/i);
  return {
    isUpiUri: false,
    payeeVpa: vpaMatch ? vpaMatch[1].toLowerCase() : undefined,
  };
}

export async function lookupFinancialIdentifierRisk(
  type: FinancialIdentifierType,
  rawValue: string,
) {
  if (!rawValue || mongoose.connection.readyState !== 1) return null;
  const hash = hashFinancialIdentifier(type, rawValue);
  const record = await CyberFinancialIdentifier.findOne({
    identifierHash: hash,
    expiresAt: { $gt: new Date() },
  }).lean<ICyberFinancialIdentifier | null>();
  if (!record || record.reviewStatus === 'cleared') return null;
  return {
    identifierType: record.identifierType,
    maskedLabel: record.maskedLabel,
    reviewStatus: record.reviewStatus,
    confidenceLevel: record.confidenceLevel,
    sourceProvenance: record.sourceProvenance,
    reasonSummary: record.reasonSummary,
    lastUpdatedAt: record.lastUpdatedAt,
  };
}

export interface SupplierBankFormatValidationResult {
  validFormat: boolean;
  ifscValid: boolean;
  accountNumberValid: boolean;
  flagged: boolean;
  livePennyDropVerified: false;
  liveNpciVerified: false;
  verificationScope: 'offline_format_and_intel_only_external_penny_drop_required';
  normalizedIfsc: string;
  bankCode?: string;
  maskedAccount?: string;
  supplierName?: string;
  riskMatch: Awaited<ReturnType<typeof lookupFinancialIdentifierRisk>>;
  issues: string[];
  summary: string;
}

const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;

/**
 * FG-007: Validates supplier bank IFSC and account number format and checks
 * reviewed bank_account risk intelligence. Live penny-drop / NPCI verification is external.
 */
export async function validateSupplierBankFormat(params: {
  ifsc: string;
  accountNumber: string;
  supplierName?: string;
}): Promise<SupplierBankFormatValidationResult> {
  const normalizedIfsc = (params.ifsc || '').trim().toUpperCase();
  const normalizedAccount = (params.accountNumber || '').replace(/[\s-]+/g, '').trim();
  const supplierName = params.supplierName?.trim() || undefined;
  const issues: string[] = [];

  const ifscValid = IFSC_REGEX.test(normalizedIfsc);
  if (!ifscValid) {
    issues.push('Invalid IFSC format (expected 11 characters matching ^[A-Z]{4}0[A-Z0-9]{6}$).');
  }

  const accountLengthValid = normalizedAccount.length >= 9 && normalizedAccount.length <= 18;
  const accountDigitsValid = /^[0-9]+$/.test(normalizedAccount);
  const accountNumberValid = accountLengthValid && accountDigitsValid;
  if (!normalizedAccount) {
    issues.push('Bank account number is required.');
  } else if (!accountDigitsValid) {
    issues.push('Bank account number must contain only digits.');
  } else if (!accountLengthValid) {
    issues.push('Bank account number length must be between 9 and 18 digits.');
  }

  let riskMatch = await lookupFinancialIdentifierRisk('bank_account', normalizedAccount);
  if (!riskMatch && normalizedIfsc && normalizedAccount) {
    riskMatch = await lookupFinancialIdentifierRisk(
      'bank_account',
      `${normalizedIfsc}:${normalizedAccount}`,
    );
  }
  const flagged = Boolean(riskMatch);
  if (riskMatch) {
    issues.push(
      `Bank account matched reviewed risk intel (${riskMatch.reviewStatus}: ${riskMatch.reasonSummary}).`,
    );
  }

  const validFormat = ifscValid && accountNumberValid;
  const externalNote =
    'Live penny-drop and NPCI bank account verification are external and not performed here.';

  let summary: string;
  if (flagged) {
    summary = `Supplier bank account flagged by reviewed risk intelligence (${riskMatch!.reviewStatus}). ${externalNote}`;
  } else if (validFormat) {
    summary = `Supplier IFSC and bank account format are valid with no local risk match. ${externalNote}`;
  } else {
    summary = `Supplier bank format validation failed (${issues.join(' ')}). ${externalNote}`;
  }

  return {
    validFormat,
    ifscValid,
    accountNumberValid,
    flagged,
    livePennyDropVerified: false,
    liveNpciVerified: false,
    verificationScope: 'offline_format_and_intel_only_external_penny_drop_required',
    normalizedIfsc,
    bankCode: ifscValid ? normalizedIfsc.slice(0, 4) : undefined,
    maskedAccount: normalizedAccount ? maskIdentifier(normalizedAccount) : undefined,
    supplierName,
    riskMatch,
    issues,
    summary,
  };
}

/**
 * SC-015 & SC-016: Deterministic zero-cost voice cloning & deepfake impersonation risk analysis.
 * Clearly distinguishes risk analysis from OS-restricted live call-audio/video stream interception.
 */
export function analyzeVoiceAndDeepfakeRisk(input: {
  transcriptOrNotes?: string;
  claimedIdentity?: string;
  mediaChannel?: 'voice_call' | 'voice_note' | 'video_call' | 'unknown';
  lipSyncMismatch?: boolean;
  roboticCadence?: boolean;
  requestsSecrecyOrUrgentTransfer?: boolean;
}) {
  const text = (input.transcriptOrNotes || '').trim();
  const lower = text.toLowerCase();
  const indicators: string[] = [];

  if (/\b(cbi|ed|police|customs|arrest|warrant|digital arrest|court|trai|aadhaar)\b/i.test(lower)) {
    indicators.push('Government or law-enforcement impersonation language detected');
  }
  if (/\b(ceo|director|boss|manager|emergency|hospital|accident|bail|otp|pin|transfer|wire)\b/i.test(lower)) {
    indicators.push('Urgent financial/OTP/authority coercion indicator detected');
  }
  if (/\b(don'?t tell|keep secret|stay on video|do not disconnect|screen share|anydesk|teamviewer)\b/i.test(lower)) {
    indicators.push('Isolation or remote-access coercion indicator detected');
  }
  if (input.roboticCadence || /\b(robotic|glitch|ai voice|cloned voice|synthetic)\b/i.test(lower)) {
    indicators.push('Synthetic voice cadence / AI voice-cloning indicator reported');
  }
  if (input.lipSyncMismatch || /\b(lip[- ]?sync|deepfake|blurred face|frozen video)\b/i.test(lower)) {
    indicators.push('Deepfake video artifact / lip-sync mismatch reported');
  }
  if (input.requestsSecrecyOrUrgentTransfer) {
    indicators.push('Caller requested secrecy or immediate transfer');
  }

  const riskScore = Math.min(100, indicators.length * 25);
  const riskLevel = riskScore >= 75 ? 'CRITICAL' : riskScore >= 50 ? 'HIGH' : riskScore >= 25 ? 'MEDIUM' : 'LOW';

  return {
    controlIds: ['SC-015', 'SC-016'] as const,
    riskLevel,
    riskScore,
    claimedIdentity: input.claimedIdentity?.trim() || null,
    mediaChannel: input.mediaChannel || 'unknown',
    indicators,
    recommendedAction:
      indicators.length > 0
        ? 'Hang up immediately and verify via a known saved number or in-person contact. Never transfer money or share OTPs.'
        : 'No impersonation indicators found in provided details. Stay cautious with unexpected urgent requests.',
    liveStreamInterceptionAvailable: false,
    limitation: 'Analyzes user-submitted details and metadata; OS restricts live call-audio/video stream interception.',
  };
}
