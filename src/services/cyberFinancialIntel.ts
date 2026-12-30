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
