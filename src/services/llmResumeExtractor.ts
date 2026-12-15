import {
  AUDITOR_PROMPT_VERSION,
  CANONICAL_SCHEMA_VERSION,
  EXTRACTION_PROMPT_VERSION,
  type CanonicalCredentialRecord,
  type CanonicalEducationRecord,
  type CanonicalEmploymentRecord,
  type CanonicalNestedProject,
  type CanonicalProjectRecord,
  type CanonicalResumeProfile,
  type CanonicalSkillRecord,
  type DatePrecision,
  type EmploymentType,
  type ProjectType,
} from '../types/canonicalResume.js';
import { wrapUntrustedDocument } from '../utils/aiSecurity.js';
import { chunkDocumentForExtraction, estimateTokens } from './documentIngestion.js';

export interface LlmExecutionMetadata {
  provider: string;
  model: string;
  latencyMs: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  chunkCount: number;
}

export const CANONICAL_JSON_SCHEMA_V2 = `Return valid JSON only. Keys:
{
  "identity": {"fullName":"string","email":"string","phone":"string","currentCity":"string","headline":"string","summary":"string","linkedinUrl":"string","githubUrl":"string","portfolioUrl":"string"},
  "employment": [{"employerName":"string","employerLocation":"string","designation":"string","employmentType":"full_time|contract|internship|freelance|part_time","startDate":"string","endDate":"string","isCurrent":"boolean","responsibilities":["string"],"nestedProjects":[{"title":"string","clientName":"string","role":"string","projectType":"professional|client|internship","startDate":"string","endDate":"string","isCurrent":"boolean","responsibilities":["string"],"skills":["string"]}],"sourceQuote":"string"}],
  "standaloneProjects": [{"title":"string","employerName":"string","clientName":"string","role":"string","projectType":"standalone|freelance|academic|personal|internship","startDate":"string","endDate":"string","isCurrent":"boolean","responsibilities":["string"],"skills":["string"]}],
  "skills": [{"canonicalName":"string","originalWording":"string","category":"current_project|previous_project|general","evidenceStrength":"strong|partial|weak","explicitDurationMonths":"number|null","responsibilityEvidence":["string"],"projectTitles":["string"],"employerNames":["string"]}],
  "education": [{"institution":"string","degree":"string","fieldOfStudy":"string","graduationYear":"number|null","score":"string"}],
  "certifications": [{"name":"string","issuer":"string","date":"string"}],
  "training": ["string"],
  "awards": ["string"],
  "achievements": ["string"],
  "languages": ["string"],
  "reportedExperienceYears": "number|null",
  "preferencesFromResume": {"noticePeriod":"string","currentCtc":"string","expectedCtc":"string","preferredLocations":["string"]}
}`;

export function buildCanonicalExtractionPrompt(
  chunkText: string,
  chunkIndex: number,
  totalChunks: number
): { prompt: string; tagName: string } {
  const envelope = wrapUntrustedDocument('RESUME', chunkText, chunkText.length + 64);
  const chunkContext =
    totalChunks > 1
      ? `This is chunk ${chunkIndex + 1} of ${totalChunks} from a multi-page resume. Extract all entities present in this chunk accurately.\n`
      : '';

  const prompt = `${envelope.securityInstruction}
You are an expert semantic resume intelligence extractor across all IT and non-IT industries.
${chunkContext}Extract the complete structured candidate profile from the untrusted resume inside <${envelope.tagName}>.

STRICT RULES:
1. Ground every extracted field in the resume text. Do NOT fabricate employers, projects, dates, durations, issuers, or skills. Leave missing fields as "" or null or [].
2. Preserve hierarchy: Place jobs/internships in employment[] with their nestedProjects[] inside the corresponding employer. Do NOT create fake projects merely to represent an employment role.
3. Recognize explicitly described projects even when embedded inside employment bullets, and place unlinked/academic/personal/standalone projects in standaloneProjects[].
4. Extract EVERY explicitly mentioned technical, functional, domain, managerial, and non-IT skill (including short names like C, R, Go, C#, UI, UX, QA, AI, and non-IT tools/methods like SAP, Lean Six Sigma, Tally, Clinical Trials, Recruitment, etc.). Never exclude unfamiliar skills.
5. Classify skills accurately:
   - "current_project": ONLY if demonstrated in an explicitly ongoing/current project. (Current employment does NOT automatically make every skill a current_project skill if the project ended.)
   - "previous_project": demonstrated in a completed project or prior employment/internship deliverables.
   - "general": listed in a skills/summary section without project or employment responsibility evidence.
6. Separate independent certifications into distinct items in certifications[]. Never merge multiple certifications into one string, and keep achievements/awards separate from certifications.
7. Never treat page numbers or section headings as skills or certifications.
8. Quote short exact source snippets in sourceQuote so downstream verification can ground every entity.

${envelope.wrappedContent}`;

  return { prompt, tagName: envelope.tagName };
}

function cleanStr(val: unknown, maxLen = 400): string {
  if (typeof val !== 'string') return '';
  return val
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/<[^>]{0,200}>/g, '')
    .trim()
    .slice(0, maxLen);
}

function cleanStrArray(arr: unknown, maxItems = 40, maxLen = 400): string[] {
  if (!Array.isArray(arr)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of arr) {
    const s = cleanStr(item, maxLen);
    if (!s) continue;
    const k = s.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function normEmpType(val: unknown): EmploymentType {
  const s = String(val || '').toLowerCase().trim();
  if (s.includes('intern')) return 'internship';
  if (s.includes('contract')) return 'contract';
  if (s.includes('freelance')) return 'freelance';
  if (s.includes('part')) return 'part_time';
  return 'full_time';
}

function normProjType(val: unknown, fallback: ProjectType = 'professional'): ProjectType {
  const s = String(val || '').toLowerCase().trim();
  if (s.includes('academic')) return 'academic';
  if (s.includes('personal')) return 'personal';
  if (s.includes('intern')) return 'internship';
  if (s.includes('freelance')) return 'freelance';
  if (s.includes('client')) return 'client';
  if (s.includes('standalone')) return 'standalone';
  if (s.includes('professional')) return 'professional';
  return fallback;
}

function normPrecision(val: unknown): DatePrecision {
  const s = String(val || '').toLowerCase().trim();
  if (s === 'day' || s === 'month' || s === 'year') return s;
  return 'unknown';
}

function parseNestedProject(raw: any, idx: number, defaultType: ProjectType): CanonicalNestedProject | null {
  if (!raw || typeof raw !== 'object') return null;
  const title = cleanStr(raw.title || raw.projectName, 180);
  if (!title) return null;
  const quote = cleanStr(raw.sourceQuote, 300) || title;
  return {
    id: `proj_${idx + 1}`,
    title,
    clientName: cleanStr(raw.clientName, 160) || undefined,
    role: cleanStr(raw.role, 120) || undefined,
    projectType: normProjType(raw.projectType, defaultType),
    startDate: cleanStr(raw.startDate, 40) || undefined,
    endDate: cleanStr(raw.endDate, 40) || undefined,
    isCurrent: Boolean(raw.isCurrent),
    datePrecision: normPrecision(raw.datePrecision),
    durationMonths: null,
    description: cleanStr(raw.description, 1000),
    responsibilities: cleanStrArray(raw.responsibilities, 20, 400),
    achievements: cleanStrArray(raw.achievements, 10, 300),
    skills: cleanStrArray(raw.skills || raw.technologiesUsed, 40, 100),
    sourceRefs: [{ section: 'project', quote }],
    associationConfidence: raw.associationConfidence === 'high' || raw.associationConfidence === 'low' ? raw.associationConfidence : 'medium',
  };
}

export function normalizeRawLlmCanonicalResponse(
  raw: any,
  meta: {
    provider: string;
    model: string;
    pageCount: number;
    charCount: number;
    chunkCount: number;
    layoutType: 'single_column' | 'multi_column' | 'mixed';
    ocrPages: number[];
  }
): CanonicalResumeProfile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const hasAnyEntities =
    (Array.isArray(raw.employment) && raw.employment.length > 0) ||
    (Array.isArray(raw.projects) && raw.projects.length > 0) ||
    (Array.isArray(raw.standaloneProjects) && raw.standaloneProjects.length > 0) ||
    (Array.isArray(raw.skills) && raw.skills.length > 0) ||
    (Array.isArray(raw.education) && raw.education.length > 0);
  if (!hasAnyEntities) return null;

  const idRaw = raw.identity && typeof raw.identity === 'object' ? raw.identity : raw;
  const identity = {
    fullName: cleanStr(idRaw.fullName, 140),
    email: cleanStr(idRaw.email, 160).toLowerCase(),
    phone: cleanStr(idRaw.phone, 40),
    currentCity: cleanStr(idRaw.currentCity, 120),
    headline: cleanStr(idRaw.headline || idRaw.currentTitle, 180),
    summary: cleanStr(idRaw.summary, 1500),
    linkedinUrl: cleanStr(idRaw.linkedinUrl, 250) || undefined,
    githubUrl: cleanStr(idRaw.githubUrl, 250) || undefined,
    portfolioUrl: cleanStr(idRaw.portfolioUrl, 250) || undefined,
  };

  const employment: CanonicalEmploymentRecord[] = [];
  const projects: CanonicalProjectRecord[] = [];
  let projCounter = 0;

  if (Array.isArray(raw.employment)) {
    raw.employment.slice(0, 30).forEach((emp: any, empIdx: number) => {
      if (!emp || typeof emp !== 'object') return;
      const employerName = cleanStr(emp.employerName || emp.company, 180);
      const designation = cleanStr(emp.designation || emp.role, 160);
      if (!employerName && !designation) return;

      const empId = `emp_${empIdx + 1}`;
      const empType = normEmpType(emp.employmentType);
      const nested: CanonicalNestedProject[] = [];

      if (Array.isArray(emp.nestedProjects)) {
        for (const np of emp.nestedProjects.slice(0, 15)) {
          const parsed = parseNestedProject(
            np,
            projCounter,
            empType === 'internship' ? 'internship' : 'professional'
          );
          if (parsed) {
            projCounter++;
            nested.push(parsed);
            projects.push({
              ...parsed,
              employmentId: empId,
              employerName: employerName || undefined,
              associationConfidence: 'high',
            });
          }
        }
      }

      const quote = cleanStr(emp.sourceQuote, 300) || employerName || designation;
      employment.push({
        id: empId,
        employerName,
        employerLocation: cleanStr(emp.employerLocation, 120) || undefined,
        designation,
        employmentType: empType,
        startDate: cleanStr(emp.startDate, 40) || undefined,
        endDate: cleanStr(emp.endDate, 40) || undefined,
        isCurrent: Boolean(emp.isCurrent),
        datePrecision: normPrecision(emp.datePrecision),
        durationMonths: null,
        responsibilities: cleanStrArray(emp.responsibilities, 25, 450),
        achievements: cleanStrArray(emp.achievements, 15, 350),
        skills: cleanStrArray(emp.skills, 40, 100),
        nestedProjects: nested,
        sourceRefs: [{ section: 'employment', quote }],
        confidence: 'high',
        verificationStatus: 'unverified',
      });
    });
  }

  const standaloneList = Array.isArray(raw.standaloneProjects)
    ? raw.standaloneProjects
    : Array.isArray(raw.projects)
    ? raw.projects
    : [];

  for (const sp of standaloneList.slice(0, 30)) {
    const parsed = parseNestedProject(sp, projCounter, 'standalone');
    if (!parsed) continue;
    projCounter++;
    const employerName = cleanStr(sp?.employerName || sp?.clientOrCompany, 180) || undefined;
    const matchedEmp = employerName
      ? employment.find((e) => e.employerName.toLowerCase() === employerName.toLowerCase())
      : undefined;
    projects.push({
      ...parsed,
      employmentId: matchedEmp?.id,
      employerName,
    });
  }

  const skills: CanonicalSkillRecord[] = [];
  const seenSkills = new Set<string>();
  if (Array.isArray(raw.skills)) {
    for (const sk of raw.skills.slice(0, 200)) {
      if (!sk || typeof sk !== 'object') continue;
      const canonicalName = cleanStr(sk.canonicalName || sk.skillName, 100);
      if (!canonicalName) continue;
      const key = canonicalName.toLowerCase();
      if (seenSkills.has(key)) continue;
      seenSkills.add(key);

      const category =
        sk.category === 'current_project' || sk.category === 'previous_project' || sk.category === 'general'
          ? sk.category
          : 'general';
      const evidenceSubtype =
        sk.evidenceSubtype === 'current_project' ||
        sk.evidenceSubtype === 'previous_project' ||
        sk.evidenceSubtype === 'employment' ||
        sk.evidenceSubtype === 'internship' ||
        sk.evidenceSubtype === 'academic' ||
        sk.evidenceSubtype === 'general'
          ? sk.evidenceSubtype
          : category;
      const evidenceStrength =
        sk.evidenceStrength === 'strong' || sk.evidenceStrength === 'partial' || sk.evidenceStrength === 'weak'
          ? sk.evidenceStrength
          : 'weak';

      const explicitMonths =
        typeof sk.explicitDurationMonths === 'number' &&
        Number.isFinite(sk.explicitDurationMonths) &&
        sk.explicitDurationMonths > 0 &&
        sk.explicitDurationMonths <= 600
          ? Math.round(sk.explicitDurationMonths)
          : null;

      const quote =
        cleanStr(sk.sourceQuote, 300) ||
        cleanStrArray(sk.responsibilityEvidence, 1, 300)[0] ||
        cleanStr(sk.originalWording, 100) ||
        canonicalName;

      skills.push({
        canonicalName,
        originalWording: cleanStr(sk.originalWording, 100) || canonicalName,
        aliases: cleanStrArray(sk.aliases, 10, 80),
        category,
        evidenceSubtype,
        evidenceStrength,
        monthsExperience: explicitMonths,
        durationBasis: explicitMonths !== null ? 'explicit_statement' : 'unknown',
        responsibilityEvidence: cleanStrArray(sk.responsibilityEvidence, 8, 350),
        projectTitles: cleanStrArray(sk.projectTitles || sk.projectNames, 15, 160),
        employerNames: cleanStrArray(sk.employerNames, 10, 160),
        sourceRefs: [{ section: 'skills', quote }],
        verificationStatus: 'unverified',
      });
    }
  }

  const education: CanonicalEducationRecord[] = [];
  if (Array.isArray(raw.education)) {
    for (const edu of raw.education.slice(0, 15)) {
      if (!edu || typeof edu !== 'object') continue;
      const institution = cleanStr(edu.institution, 200);
      const degree = cleanStr(edu.degree, 150);
      if (!institution && !degree) continue;
      const gy =
        typeof edu.graduationYear === 'number' && Number.isFinite(edu.graduationYear)
          ? Math.min(2100, Math.max(1950, Math.round(edu.graduationYear)))
          : undefined;
      education.push({
        institution,
        degree,
        fieldOfStudy: cleanStr(edu.fieldOfStudy, 150) || undefined,
        startDate: cleanStr(edu.startDate, 40) || undefined,
        endDate: cleanStr(edu.endDate, 40) || undefined,
        graduationYear: gy,
        score: cleanStr(edu.score, 60) || undefined,
        location: cleanStr(edu.location, 120) || undefined,
        sourceRefs: [{ section: 'education', quote: cleanStr(edu.sourceQuote, 250) || degree || institution }],
        verificationStatus: 'unverified',
      });
    }
  }

  const certifications: CanonicalCredentialRecord[] = [];
  if (Array.isArray(raw.certifications)) {
    for (const cert of raw.certifications.slice(0, 30)) {
      if (typeof cert === 'string') {
        const name = cleanStr(cert, 200);
        if (name) {
          certifications.push({
            name,
            sourceRefs: [{ section: 'certifications', quote: name }],
            verificationStatus: 'unverified',
          });
        }
      } else if (cert && typeof cert === 'object') {
        const name = cleanStr(cert.name, 200);
        if (!name) continue;
        certifications.push({
          name,
          issuer: cleanStr(cert.issuer, 150) || undefined,
          date: cleanStr(cert.date, 40) || undefined,
          credentialId: cleanStr(cert.credentialId, 100) || undefined,
          sourceRefs: [{ section: 'certifications', quote: cleanStr(cert.sourceQuote, 250) || name }],
          verificationStatus: 'unverified',
        });
      }
    }
  }

  const reportedExp =
    typeof raw.reportedExperienceYears === 'number' &&
    Number.isFinite(raw.reportedExperienceYears) &&
    raw.reportedExperienceYears >= 0 &&
    raw.reportedExperienceYears <= 60
      ? raw.reportedExperienceYears
      : undefined;

  const prefRaw = raw.preferencesFromResume && typeof raw.preferencesFromResume === 'object' ? raw.preferencesFromResume : {};

  return {
    schemaVersion: CANONICAL_SCHEMA_VERSION,
    promptVersion: EXTRACTION_PROMPT_VERSION,
    extractionStatus: 'needs_review',
    provider: meta.provider,
    model: meta.model,
    identity,
    employment,
    projects,
    skills,
    education,
    certifications,
    training: cleanStrArray(raw.training, 25, 250),
    awards: cleanStrArray(raw.awards, 25, 250),
    achievements: cleanStrArray(raw.achievements, 30, 350),
    publications: cleanStrArray(raw.publications, 20, 300),
    languages: cleanStrArray(raw.languages, 15, 60),
    memberships: cleanStrArray(raw.memberships, 15, 200),
    totalExperienceMonths: 0,
    totalExperienceYears: 0,
    internshipMonths: 0,
    reportedExperienceYears: reportedExp,
    preferencesFromResume: {
      noticePeriod: cleanStr(prefRaw.noticePeriod, 60) || undefined,
      currentCtc: cleanStr(prefRaw.currentCtc, 60) || undefined,
      expectedCtc: cleanStr(prefRaw.expectedCtc, 60) || undefined,
      preferredLocations: cleanStrArray(prefRaw.preferredLocations, 10, 100),
    },
    documentMetadata: {
      pageCount: meta.pageCount,
      charCount: meta.charCount,
      chunkCount: meta.chunkCount,
      layoutType: meta.layoutType,
      ocrPages: meta.ocrPages,
      truncated: false,
    },
    auditDiscrepancies: [],
    correctionLog: [],
  };
}

/**
 * Merges multiple chunk-level CanonicalResumeProfile objects into a single
 * deduplicated document-level profile.
 */
export function mergeChunkProfiles(profiles: CanonicalResumeProfile[]): CanonicalResumeProfile {
  if (profiles.length === 1) return profiles[0];
  const base = structuredClone(profiles[0]);

  for (let i = 1; i < profiles.length; i++) {
    const next = profiles[i];
    if (!base.identity.fullName) base.identity.fullName = next.identity.fullName;
    if (!base.identity.email) base.identity.email = next.identity.email;
    if (!base.identity.phone) base.identity.phone = next.identity.phone;
    if (!base.identity.currentCity) base.identity.currentCity = next.identity.currentCity;
    if (!base.identity.headline) base.identity.headline = next.identity.headline;
    if (!base.identity.summary) base.identity.summary = next.identity.summary;
    if (!base.identity.linkedinUrl) base.identity.linkedinUrl = next.identity.linkedinUrl;
    if (!base.identity.githubUrl) base.identity.githubUrl = next.identity.githubUrl;
    if (!base.identity.portfolioUrl) base.identity.portfolioUrl = next.identity.portfolioUrl;

    for (const emp of next.employment) {
      const dup = base.employment.find(
        (e) =>
          e.employerName.toLowerCase() === emp.employerName.toLowerCase() &&
          e.designation.toLowerCase() === emp.designation.toLowerCase() &&
          (e.startDate || '') === (emp.startDate || '')
      );
      if (dup) {
        for (const r of emp.responsibilities) {
          if (!dup.responsibilities.includes(r)) dup.responsibilities.push(r);
        }
        for (const np of emp.nestedProjects) {
          if (!dup.nestedProjects.some((p) => p.title.toLowerCase() === np.title.toLowerCase())) {
            dup.nestedProjects.push(np);
          }
        }
      } else {
        base.employment.push({ ...emp, id: `emp_${base.employment.length + 1}` });
      }
    }

    for (const proj of next.projects) {
      if (
        !base.projects.some(
          (p) =>
            p.title.toLowerCase() === proj.title.toLowerCase() &&
            (p.employerName || '').toLowerCase() === (proj.employerName || '').toLowerCase()
        )
      ) {
        base.projects.push({ ...proj, id: `proj_${base.projects.length + 1}` });
      }
    }

    const strengthRank = { strong: 3, partial: 2, weak: 1 };
    const catRank = { current_project: 3, previous_project: 2, general: 1 };
    for (const sk of next.skills) {
      const existing = base.skills.find((s) => s.canonicalName.toLowerCase() === sk.canonicalName.toLowerCase());
      if (existing) {
        if (catRank[sk.category] > catRank[existing.category]) existing.category = sk.category;
        if (strengthRank[sk.evidenceStrength] > strengthRank[existing.evidenceStrength]) {
          existing.evidenceStrength = sk.evidenceStrength;
        }
        for (const ev of sk.responsibilityEvidence) {
          if (!existing.responsibilityEvidence.includes(ev)) existing.responsibilityEvidence.push(ev);
        }
        for (const pt of sk.projectTitles) {
          if (!existing.projectTitles.includes(pt)) existing.projectTitles.push(pt);
        }
        for (const en of sk.employerNames) {
          if (!existing.employerNames.includes(en)) existing.employerNames.push(en);
        }
      } else {
        base.skills.push(sk);
      }
    }

    for (const edu of next.education) {
      if (
        !base.education.some(
          (e) =>
            e.degree.toLowerCase() === edu.degree.toLowerCase() &&
            e.institution.toLowerCase() === edu.institution.toLowerCase()
        )
      ) {
        base.education.push(edu);
      }
    }

    for (const cert of next.certifications) {
      if (!base.certifications.some((c) => c.name.toLowerCase() === cert.name.toLowerCase())) {
        base.certifications.push(cert);
      }
    }

    for (const arrKey of ['training', 'awards', 'achievements', 'publications', 'languages', 'memberships'] as const) {
      for (const v of next[arrKey]) {
        if (!base[arrKey].includes(v)) base[arrKey].push(v);
      }
    }
  }

  return base;
}

/**
 * Runs primary LLM-first semantic extraction across 1 or more context-preserving chunks.
 */
export async function extractCanonicalWithLlm(
  rawText: string,
  generateJsonFn: (prompt: string, schemaDescription: string) => Promise<any>,
  docMeta: {
    provider: string;
    model: string;
    pageCount?: number;
    layoutType?: 'single_column' | 'multi_column' | 'mixed';
    ocrPages?: number[];
  }
): Promise<{ profile: CanonicalResumeProfile; metadata: LlmExecutionMetadata } | null> {
  const chunks = chunkDocumentForExtraction(rawText);
  if (chunks.length === 0) return null;

  const t0 = Date.now();
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  const chunkProfiles: CanonicalResumeProfile[] = [];

  for (const chunk of chunks) {
    const { prompt } = buildCanonicalExtractionPrompt(chunk.text, chunk.chunkIndex, chunk.totalChunks);
    totalInputTokens += estimateTokens(prompt) + estimateTokens(CANONICAL_JSON_SCHEMA_V2);
    const rawJson = await generateJsonFn(prompt, CANONICAL_JSON_SCHEMA_V2);
    if (!rawJson) continue;
    totalOutputTokens += estimateTokens(JSON.stringify(rawJson));
    const normalized = normalizeRawLlmCanonicalResponse(rawJson, {
      provider: docMeta.provider,
      model: docMeta.model,
      pageCount: docMeta.pageCount ?? 1,
      charCount: rawText.length,
      chunkCount: chunks.length,
      layoutType: docMeta.layoutType ?? 'single_column',
      ocrPages: docMeta.ocrPages ?? [],
    });
    if (normalized) chunkProfiles.push(normalized);
  }

  if (chunkProfiles.length === 0) return null;

  const merged = mergeChunkProfiles(chunkProfiles);
  return {
    profile: merged,
    metadata: {
      provider: docMeta.provider,
      model: docMeta.model,
      latencyMs: Date.now() - t0,
      estimatedInputTokens: totalInputTokens,
      estimatedOutputTokens: totalOutputTokens,
      chunkCount: chunks.length,
    },
  };
}
