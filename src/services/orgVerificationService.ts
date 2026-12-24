import { Organization } from '../models/Organization.js';

export const PUBLIC_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.in',
  'yahoo.in',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'protonmail.com',
  'proton.me',
  'aol.com',
  'rediffmail.com',
  'yandex.com',
  'gmx.com',
  'mail.com',
  'zoho.com',
]);

export const DISPOSABLE_EMAIL_DOMAINS = new Set([
  'mailinator.com',
  'tempmail.com',
  'temp-mail.org',
  'guerrillamail.com',
  '10minutemail.com',
  'yopmail.com',
  'throwawaymail.com',
  'trashmail.com',
  'getnada.com',
  'sharklasers.com',
]);

export function extractEmailDomain(email: string): string {
  const parts = String(email || '').trim().toLowerCase().split('@');
  return parts.length === 2 ? parts[1] : '';
}

export function isPublicEmailDomain(emailOrDomain: string): boolean {
  const domain = emailOrDomain.includes('@') ? extractEmailDomain(emailOrDomain) : emailOrDomain.trim().toLowerCase();
  return Boolean(domain && PUBLIC_EMAIL_DOMAINS.has(domain));
}

export function isDisposableEmailDomain(emailOrDomain: string): boolean {
  const domain = emailOrDomain.includes('@') ? extractEmailDomain(emailOrDomain) : emailOrDomain.trim().toLowerCase();
  return Boolean(domain && DISPOSABLE_EMAIL_DOMAINS.has(domain));
}

export function normalizeCompanyIdentifier(name: string): string {
  return String(name || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\b(pvt|private|ltd|limited|llp|inc|corp|llc|solutions|services|technologies|tech)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

export async function detectExistingOrganizationByDomain(email: string) {
  const domain = extractEmailDomain(email);
  if (!domain || isPublicEmailDomain(domain) || isDisposableEmailDomain(domain)) {
    return null;
  }
  return Organization.findOne({
    $or: [{ primaryDomain: domain }, { verifiedDomains: domain }],
  })
    .select('agencyId normalizedName primaryDomain review')
    .lean();
}

export async function evaluateOrganizationPromoEligibility(agencyId: string): Promise<{
  eligible: boolean;
  reason?: string;
  requiresAdminException: boolean;
}> {
  const org = await Organization.findOne({ agencyId }).lean();
  if (!org) {
    return { eligible: false, reason: 'ORGANIZATION_NOT_FOUND', requiresAdminException: true };
  }
  if ((org as any).isPublicEmailDomain && !(org as any).adminExceptionApproved && org.review !== 'verified') {
    return {
      eligible: false,
      reason: 'PUBLIC_EMAIL_DOMAIN_REQUIRES_ADMIN_EXCEPTION',
      requiresAdminException: true,
    };
  }
  if (org.review === 'rejected') {
    return { eligible: false, reason: 'ORGANIZATION_VERIFICATION_REJECTED', requiresAdminException: false };
  }
  return { eligible: true, requiresAdminException: false };
}
