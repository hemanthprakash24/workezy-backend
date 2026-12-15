export const CANONICAL_SCHEMA_VERSION = '2.0.0';
export const EXTRACTION_PROMPT_VERSION = '2.0.0';
export const AUDITOR_PROMPT_VERSION = '2.0.0';

export type DatePrecision = 'day' | 'month' | 'year' | 'unknown';
export type VerificationStatus = 'verified' | 'unverified' | 'candidate_confirmed';
export type ExtractionStatus = 'verified' | 'needs_review' | 'degraded' | 'failed';
export type EmploymentType = 'full_time' | 'contract' | 'internship' | 'freelance' | 'part_time';
export type ProjectType =
  | 'professional'
  | 'client'
  | 'standalone'
  | 'freelance'
  | 'academic'
  | 'personal'
  | 'internship';
export type SkillCategory = 'current_project' | 'previous_project' | 'general';
export type SkillEvidenceSubtype =
  | 'current_project'
  | 'previous_project'
  | 'employment'
  | 'internship'
  | 'academic'
  | 'general';
export type EvidenceStrength = 'strong' | 'partial' | 'weak';
export type DurationBasis = 'explicit_project_dates' | 'explicit_statement' | 'unknown';

export interface CanonicalSourceRef {
  pageNumber?: number;
  section?: string;
  quote: string;
  matchedInSource?: boolean;
}

export interface CanonicalNestedProject {
  id: string;
  title: string;
  clientName?: string;
  role?: string;
  projectType: ProjectType;
  startDate?: string;
  endDate?: string;
  isCurrent: boolean;
  datePrecision: DatePrecision;
  durationMonths: number | null;
  description: string;
  responsibilities: string[];
  achievements: string[];
  skills: string[];
  sourceRefs: CanonicalSourceRef[];
  associationConfidence: 'high' | 'medium' | 'low';
}

export interface CanonicalEmploymentRecord {
  id: string;
  employerName: string;
  employerLocation?: string;
  designation: string;
  employmentType: EmploymentType;
  startDate?: string;
  endDate?: string;
  isCurrent: boolean;
  datePrecision: DatePrecision;
  durationMonths: number | null;
  responsibilities: string[];
  achievements: string[];
  skills: string[];
  nestedProjects: CanonicalNestedProject[];
  sourceRefs: CanonicalSourceRef[];
  confidence: 'high' | 'medium' | 'low';
  verificationStatus: VerificationStatus;
}

export interface CanonicalProjectRecord extends CanonicalNestedProject {
  employmentId?: string;
  employerName?: string;
}

export interface CanonicalSkillRecord {
  canonicalName: string;
  originalWording: string;
  aliases: string[];
  category: SkillCategory;
  evidenceSubtype: SkillEvidenceSubtype;
  evidenceStrength: EvidenceStrength;
  monthsExperience: number | null;
  durationBasis: DurationBasis;
  responsibilityEvidence: string[];
  projectTitles: string[];
  employerNames: string[];
  sourceRefs: CanonicalSourceRef[];
  verificationStatus: VerificationStatus;
}

export interface CanonicalEducationRecord {
  institution: string;
  degree: string;
  fieldOfStudy?: string;
  startDate?: string;
  endDate?: string;
  graduationYear?: number;
  score?: string;
  location?: string;
  sourceRefs: CanonicalSourceRef[];
  verificationStatus: VerificationStatus;
}

export interface CanonicalCredentialRecord {
  name: string;
  issuer?: string;
  date?: string;
  credentialId?: string;
  sourceRefs: CanonicalSourceRef[];
  verificationStatus: VerificationStatus;
}

export interface AuditDiscrepancy {
  fieldPath: string;
  category:
    | 'missing_employer'
    | 'missing_designation'
    | 'missing_project'
    | 'missing_skill'
    | 'missing_education'
    | 'missing_certification'
    | 'missing_achievement'
    | 'incorrect_employer_project_link'
    | 'merged_entities'
    | 'fabricated_entity'
    | 'invalid_page_number_skill'
    | 'incorrect_section_classification'
    | 'incorrect_dates'
    | 'incorrect_experience_calculation'
    | 'unsupported_evidence'
    | 'incorrect_skill_category'
    | 'cross_candidate_contamination';
  severity: 'critical' | 'recommended' | 'informational';
  existingValue: unknown;
  expectedInfo: string;
  sourceRefs: CanonicalSourceRef[];
  recommendedCorrection?: unknown;
  autoCorrectable: boolean;
  requiresCandidateClarification: boolean;
}

export interface CanonicalResumeProfile {
  schemaVersion: string;
  promptVersion: string;
  extractionStatus: ExtractionStatus;
  provider?: string;
  model?: string;
  identity: {
    fullName: string;
    email: string;
    phone: string;
    currentCity: string;
    headline: string;
    summary: string;
    linkedinUrl?: string;
    githubUrl?: string;
    portfolioUrl?: string;
  };
  employment: CanonicalEmploymentRecord[];
  projects: CanonicalProjectRecord[];
  skills: CanonicalSkillRecord[];
  education: CanonicalEducationRecord[];
  certifications: CanonicalCredentialRecord[];
  training: string[];
  awards: string[];
  achievements: string[];
  publications: string[];
  languages: string[];
  memberships: string[];
  totalExperienceMonths: number;
  totalExperienceYears: number;
  internshipMonths: number;
  reportedExperienceYears?: number;
  preferencesFromResume: {
    noticePeriod?: string;
    currentCtc?: string;
    expectedCtc?: string;
    preferredLocations: string[];
  };
  documentMetadata: {
    pageCount: number;
    charCount: number;
    chunkCount: number;
    layoutType: 'single_column' | 'multi_column' | 'mixed';
    ocrPages: number[];
    truncated: boolean;
  };
  auditDiscrepancies: AuditDiscrepancy[];
  correctionLog: Array<{
    pass: number;
    fieldPath: string;
    action: string;
    resolved: boolean;
  }>;
}

export interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  hasEOL?: boolean;
}

export interface StructuredDocumentPage {
  pageNumber: number;
  text: string;
  layoutType: 'single_column' | 'multi_column';
  usedOcr: boolean;
  charCount: number;
}

export interface StructuredDocument {
  fullText: string;
  pages: StructuredDocumentPage[];
  pageCount: number;
  totalChars: number;
  layoutType: 'single_column' | 'multi_column' | 'mixed';
  ocrPages: number[];
  truncated: boolean;
}

export interface DocumentChunk {
  chunkIndex: number;
  totalChunks: number;
  text: string;
  pageNumbers: number[];
  charCount: number;
  estimatedTokens: number;
}
