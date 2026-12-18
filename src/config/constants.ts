export const SYSTEM_DEFAULTS = {
  DEFAULT_SLOT_PRICE: 2500, // ₹2,500 per slot
  DEFAULT_PKG_10_PRICE: 399, // ₹399 for up to 10 profiles
  DEFAULT_PKG_30_PRICE: 999, // ₹999 for up to 30 profiles
  DEFAULT_PKG_50_PRICE: 1260, // ₹1,260 for up to 50 profiles
  DEFAULT_PKG_100_PRICE: 1999, // ₹1,999 for up to 100 profiles
  DEFAULT_SCREENING_TRIAL_CREDITS: 10, // One-time free trial screening credits
  DEFAULT_EXTERNAL_APP_ALLOWANCE: 50, // Free external application CV extraction allowance per agency
  DEFAULT_SCREENING_50_PRICE: 299,
  DEFAULT_SCREENING_100_PRICE: 499,
  DEFAULT_SCREENING_250_PRICE: 999,
  DEFAULT_SCREENING_500_PRICE: 1799,
  DEFAULT_SCREENING_1000_PRICE: 2999,
  DEFAULT_JOB_ASSIST_PRICE: 200, // ₹200 for candidate Job Assist
  DEFAULT_JOB_ASSIST_MONTHS: 6, // 6 months duration
  DEFAULT_GST_RATE_PERCENT: 18, // 18% GST (India)
  DEFAULT_SLOT_VALIDITY_DAYS: 30, // 30 days active slot validity
  DEFAULT_SLOT_EXTENSION_DAYS: 15, // 15 days extension upon confirmation
  DEFAULT_WALLET_EXPIRY_DAYS: 60, // 60 days credit lot validity
};

export const ROLES = {
  CANDIDATE: 'candidate',
  RECRUITER: 'recruiter',
  AGENCY_ADMIN: 'agency_admin',
  SUPER_ADMIN: 'super_admin',
} as const;

export type UserRole = typeof ROLES[keyof typeof ROLES];

export const SKILL_CATEGORIES = {
  CURRENT_PROJECT: 'current_project',
  PREVIOUS_PROJECT: 'previous_project',
  GENERAL: 'general',
} as const;

export type SkillCategory = typeof SKILL_CATEGORIES[keyof typeof SKILL_CATEGORIES];

export const EVIDENCE_STRENGTH = {
  STRONG: 'strong', // Explicitly demonstrated in responsibilities
  PARTIAL: 'partial', // Appears in project tech stack, but responsibilities vague
  WEAK: 'weak', // Appears only in general skills section
  MISSING: 'missing', // No evidence found
} as const;

export type EvidenceStrength = typeof EVIDENCE_STRENGTH[keyof typeof EVIDENCE_STRENGTH];

export const MATCH_RULES = {
  MANDATORY_CURRENT_PROJECT: 'mandatory_current_project',
  MANDATORY_CURRENT_OR_PREVIOUS: 'mandatory_current_or_previous',
  PREFERRED_CURRENT_OR_PREVIOUS: 'preferred_current_or_previous',
  ADDITIONAL_GENERAL: 'additional_general',
} as const;

export type MatchRule = typeof MATCH_RULES[keyof typeof MATCH_RULES];

export const REQUIREMENT_STATUS = {
  DRAFT: 'draft',
  ACTIVE: 'active',
  ON_HOLD: 'on_hold',
  FILLED: 'filled',
  CANCELLED: 'cancelled',
  EXPIRED: 'expired',
  CLOSED: 'closed',
} as const;

export type RequirementStatus = typeof REQUIREMENT_STATUS[keyof typeof REQUIREMENT_STATUS];
