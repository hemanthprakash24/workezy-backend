import type {
  AuditDiscrepancy,
  CanonicalResumeProfile,
  CanonicalSkillRecord,
} from '../types/canonicalResume.js';
import type { ExtractedResumeData, ExtractedSkill } from './ai/ruleBasedFallback.js';
import { period, professionalMonths } from './resumeEvidence.js';
import { reviewHistory } from './resumeReview.js';

const PAGE_NUMBER_SKILL_RX = /^(?:page\s*)?\d{1,3}(?:\s*(?:of|\/)\s*\d{1,3})?$/i;

/**
 * Normalizes text for whitespace-, punctuation-, and OCR-tolerant source-span grounding.
 */
export function normalizeForGrounding(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Verifies whether a quote or entity name is grounded in the source document.
 * Tolerates line-wrapping, whitespace, and minor punctuation/OCR differences,
 * while rejecting fabricated claims absent from the source.
 */
export function hasSourceSpan(rawText: string, candidateSpan?: string): boolean {
  if (!candidateSpan || !candidateSpan.trim()) return false;
  const hay = normalizeForGrounding(rawText);
  const needle = normalizeForGrounding(candidateSpan);
  if (!needle) return false;

  if (hay.includes(needle)) return true;

  // Strip punctuation variations (e.g. "Node.js" vs "Node js", "S/4HANA" vs "S4HANA")
  const strippedHay = hay.replace(/[^\p{L}\d\s]/gu, ' ').replace(/\s+/g, ' ');
  const strippedNeedle = needle.replace(/[^\p{L}\d\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!strippedNeedle) return false;
  if (strippedHay.includes(strippedNeedle)) return true;

  // Short tokens (<= 3 chars like Go, C#, R, C, UI, AI) must match with word boundaries
  if (needle.length <= 3) {
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\d])${escaped}(?![\\p{L}\\d])`, 'iu').test(rawText);
  }

  // Multi-word span tolerance: >= 75% of meaningful tokens (>= 3 chars) must exist in source
  const tokens = strippedNeedle.split(' ').filter((t) => t.length >= 3);
  if (tokens.length < 2) return false;
  let matched = 0;
  for (const tok of tokens) {
    if (strippedHay.includes(tok)) matched++;
  }
  return matched / tokens.length >= 0.75;
}

/**
 * Inverts the legacy groundResume() pattern: instead of rebuilding the profile from regexes,
 * preserves the LLM's semantic structure and deterministically verifies grounding, dates,
 * non-overlapping durations, and skill-category rules.
 */
export function verifyAndGroundCanonicalProfile(
  rawText: string,
  profile: CanonicalResumeProfile,
  now = new Date()
): CanonicalResumeProfile {
  const out = structuredClone(profile);
  const discrepancies: AuditDiscrepancy[] = [...out.auditDiscrepancies];

  // 1. Ground identity fields without overwriting LLM headline/summary
  if (out.identity.fullName && !hasSourceSpan(rawText, out.identity.fullName)) {
    discrepancies.push({
      fieldPath: 'identity.fullName',
      category: 'fabricated_entity',
      severity: 'critical',
      existingValue: out.identity.fullName,
      expectedInfo: 'Candidate name must appear in the resume document.',
      sourceRefs: [],
      autoCorrectable: false,
      requiresCandidateClarification: true,
    });
    out.identity.fullName = '';
  }

  // 2. Ground & calculate deterministic durations for employment records
  const employmentPeriods: ReturnType<typeof period>[] = [];
  const internshipPeriods: ReturnType<typeof period>[] = [];

  for (let i = 0; i < out.employment.length; i++) {
    const emp = out.employment[i];
    const employerGrounded =
      hasSourceSpan(rawText, emp.employerName) || hasSourceSpan(rawText, emp.designation);

    if (!employerGrounded) {
      emp.verificationStatus = 'unverified';
      emp.confidence = 'low';
      discrepancies.push({
        fieldPath: `employment[${i}]`,
        category: 'fabricated_entity',
        severity: 'critical',
        existingValue: `${emp.designation} at ${emp.employerName}`,
        expectedInfo: 'Employer or designation could not be grounded in source text.',
        sourceRefs: emp.sourceRefs,
        autoCorrectable: true,
        requiresCandidateClarification: false,
      });
      continue;
    }

    emp.verificationStatus = 'verified';
    emp.sourceRefs = emp.sourceRefs.map((sr) => ({
      ...sr,
      matchedInSource: hasSourceSpan(rawText, sr.quote),
    }));

    const rangeText = [emp.startDate, emp.endDate || (emp.isCurrent ? 'Present' : '')]
      .filter(Boolean)
      .join(' - ');
    if (rangeText) {
      const p = period(rangeText, now);
      if (!p.conflict && p.months !== null) {
        emp.durationMonths = p.months;
        if (p.current !== null) emp.isCurrent = p.current;
        if (emp.employmentType === 'internship') {
          internshipPeriods.push(p);
        } else {
          employmentPeriods.push(p);
        }
      } else if (p.conflict) {
        discrepancies.push({
          fieldPath: `employment[${i}].dates`,
          category: 'incorrect_dates',
          severity: 'recommended',
          existingValue: rangeText,
          expectedInfo: 'Employment date range is invalid or contradictory.',
          sourceRefs: emp.sourceRefs,
          autoCorrectable: false,
          requiresCandidateClarification: true,
        });
      }
    }

    // Ground nested projects under this employer
    for (const np of emp.nestedProjects) {
      const pRange = [np.startDate, np.endDate || (np.isCurrent ? 'Present' : '')]
        .filter(Boolean)
        .join(' - ');
      if (pRange) {
        const pp = period(pRange, now);
        if (!pp.conflict && pp.months !== null) {
          np.durationMonths = pp.months;
          if (pp.current !== null) np.isCurrent = pp.current;
        }
      }
    }
  }

  out.totalExperienceMonths = professionalMonths(employmentPeriods);
  out.totalExperienceYears = Math.round((out.totalExperienceMonths / 12) * 100) / 100;
  out.internshipMonths = professionalMonths(internshipPeriods);

  // 3. Ground projects and preserve employer-project links
  const groundedProjects = [];
  for (let i = 0; i < out.projects.length; i++) {
    const proj = out.projects[i];
    const titleGrounded =
      hasSourceSpan(rawText, proj.title) ||
      proj.responsibilities.some((r) => hasSourceSpan(rawText, r));

    if (!titleGrounded) {
      discrepancies.push({
        fieldPath: `projects[${i}]`,
        category: 'fabricated_entity',
        severity: 'critical',
        existingValue: proj.title,
        expectedInfo: 'Project title/responsibilities not found in source text.',
        sourceRefs: proj.sourceRefs,
        autoCorrectable: true,
        requiresCandidateClarification: false,
      });
      continue;
    }

    const pRange = [proj.startDate, proj.endDate || (proj.isCurrent ? 'Present' : '')]
      .filter(Boolean)
      .join(' - ');
    if (pRange) {
      const pp = period(pRange, now);
      if (!pp.conflict && pp.months !== null) {
        proj.durationMonths = pp.months;
        if (pp.current !== null) proj.isCurrent = pp.current;
      }
    }
    proj.sourceRefs = proj.sourceRefs.map((sr) => ({
      ...sr,
      matchedInSource: hasSourceSpan(rawText, sr.quote),
    }));
    groundedProjects.push(proj);
  }
  out.projects = groundedProjects;

  // 4. Ground skills, filter page-number artifacts, and enforce current_project integrity
  const currentProjectTitles = new Set(
    out.projects.filter((p) => p.isCurrent).map((p) => p.title.toLowerCase())
  );
  const previousProjectTitles = new Set(
    out.projects.filter((p) => !p.isCurrent).map((p) => p.title.toLowerCase())
  );

  const verifiedSkills: CanonicalSkillRecord[] = [];
  for (let i = 0; i < out.skills.length; i++) {
    const sk = out.skills[i];

    // Guard against page numbers leaking as skills
    if (PAGE_NUMBER_SKILL_RX.test(sk.canonicalName.trim())) {
      discrepancies.push({
        fieldPath: `skills[${i}]`,
        category: 'invalid_page_number_skill',
        severity: 'critical',
        existingValue: sk.canonicalName,
        expectedInfo: 'Page number mistakenly extracted as skill; removed.',
        sourceRefs: sk.sourceRefs,
        autoCorrectable: true,
        requiresCandidateClarification: false,
      });
      continue;
    }

    const grounded =
      hasSourceSpan(rawText, sk.originalWording) ||
      hasSourceSpan(rawText, sk.canonicalName) ||
      sk.aliases.some((a) => hasSourceSpan(rawText, a));

    if (!grounded) {
      sk.verificationStatus = 'unverified';
      discrepancies.push({
        fieldPath: `skills[${i}]`,
        category: 'unsupported_evidence',
        severity: 'recommended',
        existingValue: sk.canonicalName,
        expectedInfo: 'Skill not grounded in source resume text.',
        sourceRefs: sk.sourceRefs,
        autoCorrectable: true,
        requiresCandidateClarification: false,
      });
      continue;
    }

    sk.verificationStatus = 'verified';

    // Enforce Phase 8 rule: current_project requires an ongoing project link
    const linkedCurrent = sk.projectTitles.some((pt) => currentProjectTitles.has(pt.toLowerCase()));
    const linkedPrevious = sk.projectTitles.some((pt) => previousProjectTitles.has(pt.toLowerCase()));

    if (sk.category === 'current_project' && !linkedCurrent && currentProjectTitles.size > 0) {
      sk.category = linkedPrevious || sk.employerNames.length > 0 ? 'previous_project' : 'general';
    }

    // Calculate skill duration ONLY from linked projects with known dates (never full employer tenure)
    if (sk.monthsExperience === null && sk.projectTitles.length > 0) {
      const linkedProjIntervals = out.projects
        .filter(
          (p) =>
            sk.projectTitles.some((pt) => pt.toLowerCase() === p.title.toLowerCase()) &&
            p.startDate
        )
        .map((p) =>
          period([p.startDate, p.endDate || (p.isCurrent ? 'Present' : '')].filter(Boolean).join(' - '), now)
        )
        .filter((pp) => pp.interval !== null);

      if (linkedProjIntervals.length > 0) {
        sk.monthsExperience = professionalMonths(linkedProjIntervals);
        sk.durationBasis = 'explicit_project_dates';
      }
    }

    verifiedSkills.push(sk);
  }
  out.skills = verifiedSkills;

  // 5. Ground education & certifications
  out.education = out.education
    .filter((e) => hasSourceSpan(rawText, e.degree) || hasSourceSpan(rawText, e.institution))
    .map((e) => ({ ...e, verificationStatus: 'verified' as const }));

  out.certifications = out.certifications
    .filter((c) => hasSourceSpan(rawText, c.name))
    .map((c) => ({ ...c, verificationStatus: 'verified' as const }));

  out.auditDiscrepancies = discrepancies;
  const hasCritical = discrepancies.some((d) => d.severity === 'critical');
  out.extractionStatus = hasCritical ? 'needs_review' : 'verified';
  return out;
}

/**
 * Converts a verified CanonicalResumeProfile into the backward-compatible
 * ExtractedResumeData structure consumed by Candidate, CandidateProject,
 * CandidateSkill, careerTrackAnalyzer, and MatchingEngine.
 */
export function canonicalToExtractedResumeData(
  canonical: CanonicalResumeProfile,
  rawText: string
): ExtractedResumeData {
  const entries = [
    ...canonical.employment.map((e) => ({
      name: e.employerName,
      company: e.employerName,
      role: e.designation,
      type: (e.employmentType === 'internship' ? 'internship' : 'employment') as
        | 'employment'
        | 'internship'
        | 'project'
        | 'academic'
        | 'training'
        | 'personal',
      employment: true,
      start: e.startDate ?? null,
      end: e.endDate ?? null,
      current: e.isCurrent,
      months: e.durationMonths,
      conflict: false,
      source: [
        { line: 0, text: `${e.designation} — ${e.employerName}`, section: 'work' },
        ...e.responsibilities.map((r, idx) => ({ line: idx + 1, text: r, section: 'work' })),
      ],
    })),
    ...canonical.projects.map((p) => ({
      name: p.title,
      company: p.employerName || p.clientName || '',
      role: p.role || '',
      type: (p.projectType === 'academic'
        ? 'academic'
        : p.projectType === 'personal'
        ? 'personal'
        : p.projectType === 'internship'
        ? 'internship'
        : 'project') as 'employment' | 'internship' | 'project' | 'academic' | 'training' | 'personal',
      employment: false,
      start: p.startDate ?? null,
      end: p.endDate ?? null,
      current: p.isCurrent,
      months: p.durationMonths,
      conflict: false,
      source: [
        { line: 0, text: p.title, section: 'project' },
        ...p.responsibilities.map((r, idx) => ({ line: idx + 1, text: r, section: 'project' })),
      ],
    })),
  ];

  const mappedProjects = canonical.projects.map((p) => ({
    projectName: p.title,
    clientOrCompany: p.clientName || p.employerName || undefined,
    role: p.role || '',
    startDate: p.startDate,
    endDate: p.endDate,
    isCurrent: p.isCurrent,
    durationMonths: p.durationMonths ?? 0,
    description: p.description,
    responsibilities: p.responsibilities,
    technologiesUsed: p.skills,
  }));

  const mappedSkills: ExtractedSkill[] = canonical.skills.map((s) => ({
    skillName: s.canonicalName,
    normalizedSkillName: s.canonicalName.toLowerCase(),
    category: s.category,
    evidenceStrength: s.evidenceStrength,
    evidenceType: s.evidenceSubtype,
    yearsExperience: s.monthsExperience ? Math.round((s.monthsExperience / 12) * 100) / 100 : 0,
    responsibilityEvidence: s.responsibilityEvidence,
    projectNames: s.projectTitles,
  }));

  const currentRole =
    canonical.employment.find((e) => e.isCurrent)?.designation ||
    canonical.employment[0]?.designation ||
    '';

  const review = reviewHistory(
    entries,
    canonical.reportedExperienceYears != null ? `${canonical.reportedExperienceYears} years` : null,
    canonical.totalExperienceMonths,
    !canonical.employment.some((e) => e.employmentType !== 'internship')
  );

  return {
    fullName: canonical.identity.fullName,
    email: canonical.identity.email,
    phone: canonical.identity.phone,
    linkedinUrl: canonical.identity.linkedinUrl,
    githubUrl: canonical.identity.githubUrl,
    portfolioUrl: canonical.identity.portfolioUrl,
    currentTitle: canonical.identity.headline || currentRole,
    totalExperienceYears: canonical.totalExperienceYears,
    currentCity: canonical.identity.currentCity,
    summary: canonical.identity.summary,
    education: canonical.education.map((e) => ({
      institution: e.institution,
      degree: e.degree,
      fieldOfStudy: e.fieldOfStudy,
      graduationYear: e.graduationYear,
    })),
    certifications: canonical.certifications.map((c) => c.name),
    projects: mappedProjects,
    skills: mappedSkills,
    intelligence: {
      entries,
      repairs: canonical.correctionLog.map((c) => ({
        section: c.fieldPath,
        item: c.action,
        status: c.resolved ? 'resolved' : 'unresolved',
      })),
      review,
      candidateExperience: undefined,
      reportedYears: canonical.reportedExperienceYears ?? null,
      professionalMonths: canonical.totalExperienceMonths,
      target: '',
      achievements: canonical.achievements,
      languages: canonical.languages,
      diagnostics: {
        chunks: canonical.documentMetadata.chunkCount,
        pages: canonical.documentMetadata.pageCount,
        discrepancies: canonical.auditDiscrepancies.length,
        llmFirst: 1,
      },
      issues: canonical.auditDiscrepancies.map((d) => d.expectedInfo),
      sources: [{ line: 0, text: rawText.slice(0, 200), section: 'canonical' }],
      origin: 'resume',
      asOf: new Date().toISOString(),
      canonical,
    } as any,
  };
}
