import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { getJwtSecret } from '../config/secrets.js';
import { model, Schema } from 'mongoose';

export const CUSTOMER_ACCOUNT_TYPES = [
  'individual',
  'family_admin',
  'family_member',
  'shop_owner',
  'business_admin',
  'corporate_employee',
] as const;

export const PARTNER_TYPES = [
  'mobile_shop',
  'computer_service',
  'cctv_installer',
  'tally_erp_provider',
  'authorized_reseller',
] as const;

export const CUSTOMER_PAID_PLANS = [
  { code: 'personal_annual', name: 'Personal Mobile & Web Shield (Annual)', accountTypes: ['individual'], employees: 1, devices: 2, months: 12, pricePaise: 99900 },
  { code: 'family_annual', name: 'Family Shield (Up to 5 Members, Annual)', accountTypes: ['family_admin'], employees: 5, devices: 10, months: 12, pricePaise: 249900 },
  { code: 'shop_msme_annual', name: 'Shop / MSME / Tally Shield (Annual)', accountTypes: ['shop_owner'], employees: 5, devices: 10, months: 12, pricePaise: 499900 },
  { code: 'business_annual', name: 'Business & Manufacturing Shield (Annual)', accountTypes: ['business_admin'], employees: 25, devices: 50, months: 12, pricePaise: 1499900 },
] as const;

export const CyberCustomerAccount = model(
  'CyberCustomerAccount',
  new Schema(
    {
      email: { type: String, required: true, unique: true, lowercase: true, trim: true },
      fullName: { type: String, required: true, trim: true },
      accountType: { type: String, enum: CUSTOMER_ACCOUNT_TYPES, required: true },
      passwordHash: { type: String, required: true },
      subscriptionStatus: { type: String, enum: ['inactive', 'active'], default: 'inactive' },
      planCode: { type: String, default: '' },
      deviceLimit: { type: Number, default: 0 },
      memberLimit: { type: Number, default: 1 },
      familyGroupId: { type: String, index: true },
      invitedByCustomerId: { type: String },
      familyMemberSlots: { type: [String], default: [] },
      partnerReferralCode: { type: String, default: '' },
      annualExpiresAt: { type: Date },
      devices: [
        {
          id: { type: String, required: true },
          label: { type: String, required: true },
          kind: { type: String, enum: ['mobile', 'computer'], required: true },
          enrolledAt: { type: Date, default: Date.now },
          pairingHash: { type: String },
          pairingExpiresAt: { type: Date },
          credentialHash: { type: String },
          platform: { type: String, enum: ['android', 'windows', 'macos', 'linux'] },
          connectedAt: { type: Date },
          lastSeenAt: { type: Date },
          healthReport: {
            source: { type: String, enum: ['user_reported'] },
            assessedAt: Date,
            settings: { encrypted:Boolean, locked:Boolean, updates:Boolean, firewall:Boolean, rootedOrJailbroken:Boolean, unknownSourcesEnabled:Boolean },
          },
        },
      ],
    },
    { timestamps: true },
  ),
);

export const CyberPartner = model(
  'CyberPartner',
  new Schema(
    {
      partnerName: { type: String, required: true, trim: true },
      email: { type: String, required: true, unique: true, lowercase: true, trim: true },
      partnerType: { type: String, enum: PARTNER_TYPES, required: true },
      referralCode: { type: String, required: true, unique: true, uppercase: true, trim: true },
      approved: { type: Boolean, default: false },
      commissionPct: { type: Number, default: 15, min: 0, max: 50 },
      renewalCommissionPct: { type: Number, default: 10, min: 0, max: 50 },
      totalActivations: { type: Number, default: 0 },
      totalCommissionPaise: { type: Number, default: 0 },
    },
    { timestamps: true },
  ),
);

export const CyberPartnerActivation = model(
  'CyberPartnerActivation',
  new Schema(
    {
      partnerId: { type: String, required: true, index: true },
      customerId: { type: String, required: true },
      planCode: { type: String, required: true },
      amountPaise: { type: Number, required: true },
      commissionPaise: { type: Number, required: true },
      isRenewal: { type: Boolean, default: false },
      annualExpiresAt: { type: Date, required: true },
    },
    { timestamps: true },
  ),
);

export function hashCustomerPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyCustomerPassword(password: string, stored: string): boolean {
  const [salt, hex] = stored.split(':');
  if (!salt || !hex) return false;
  const derived = scryptSync(password, salt, 32);
  const expected = Buffer.from(hex, 'hex');
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

function getCustomerJwtSecret(): string {
  return getJwtSecret();
}

export function signCustomerToken(customerId: string, accountType: string): string {
  return jwt.sign({ cyberCustomerId: customerId, accountType, scope: 'cybershield_customer' }, getCustomerJwtSecret(), {
    expiresIn: '12h',
  });
}

export function verifyCustomerToken(token: string): { cyberCustomerId: string; accountType: typeof CUSTOMER_ACCOUNT_TYPES[number] } | null {
  try {
    const decoded = jwt.verify(token, getCustomerJwtSecret()) as {
      cyberCustomerId?: string;
      accountType?: string;
      scope?: string;
    };
    if (decoded.scope !== 'cybershield_customer' || !decoded.cyberCustomerId || !decoded.accountType) return null;
    const accountType = CUSTOMER_ACCOUNT_TYPES.find(t => t === decoded.accountType); if (!accountType) return null; return { cyberCustomerId: decoded.cyberCustomerId, accountType };
  } catch {
    return null;
  }
}

export function generatePartnerReferralCode(partnerType: string): string {
  const prefix = partnerType.slice(0, 3).toUpperCase();
  return `WZ-${prefix}-${randomUUID().slice(0, 6).toUpperCase()}`;
}
