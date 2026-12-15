import type {
  AuditDiscrepancy,
  CanonicalResumeProfile,
} from '../types/canonicalResume.js';
import { wrapUntrustedDocument } from '../utils/aiSecurity.js';
import { verifyAndGroundCanonicalProfile, hasSourceSpan } from './groundingVerifier.js';

export const MAX_CORRECTION_PASSES = 2;

export const AUDITOR_JSON_SCHEMA = `{
  "discrepancies": [
    {
      "fieldPath": "string (e.g. certifications, achievements, employment, projects, skills, education)",
      "category": "missing_employer | missing_designation | missing_project | missing_skill | missing_education | missing_certification | missing_achievement | incorrect_employer_project_link | merged_entities | fabricated_entity | invalid_page_number_skill | incorrect_section_classification | incorrect_dates | incorrect_experience_calculation | unsupported_evidence | incorrect_skill_category",
      "severity": "critical | recommended | informational",
      "existingValue": "string or summary",
      "expectedInfo": "string (exact missing or corrected info from source)",
      "sourceQuote": "string (exact quote from resume)",
      "autoCorrectable": "boolean",
      "requiresCandidateClarification": "boolean"
    }
  ]
}`;

/**
 * Deterministic structural completeness & integrity audit against rawText.
 * Catches missing sections, merged certifications, and missing contact fields
 * without requiring an extra LLM call.
 */
export function auditCanonicalProfileDeterministic(
  rawText: string,
  profile: CanonicalResumeProfile
): AuditDiscrepancy[] {
  const found: AuditDiscrepancy[] = [];
  const existingPaths = new Set(profile.auditDiscrepancies.map((d) => `${d.fieldPath}:${d.category}`));

  const add = (d: AuditDiscrepancy) => {
    const k = `${d.fieldPath}:${d.category}`;
    if (!existingPaths.has(k)) {
      existingPaths.add(k);
      found.push(d);
    }
  };

  // 1. Missing certifications when a Certifications section clearly exists
  if (
    profile.certifications.length === 0 &&
    /(?:^|\n)\s*(?:certifications?|licenses?\s*(?:&|and)\s*certifications?)\s*:?\s*(?:\n|$)/i.test(rawText)
  ) {
    add({
      fieldPath: 'certifications',
      category: 'missing_certification',
      severity: 'critical',
      existingValue: [],
      expectedInfo: 'Certifications section present in resume but 0 certifications extracted.',
      sourceRefs: [],
      autoCorrectable: true,
      requiresCandidateClarification: false,
    });
  }

  // 2. Missing achievements/awards when an Achievements/Awards section exists
  if (
    profile.achievements.length === 0 &&
    profile.awards.length === 0 &&
    /(?:^|\n)\s*(?:achievements?|awards?|accomplishments?|honors)\s*:?\s*(?:\n|$)/i.test(rawText)
  ) {
    add({
      fieldPath: 'achievements',
      category: 'missing_achievement',
      severity: 'recommended',
      existingValue: [],
      expectedInfo: 'Achievements/Awards section present in resume but none extracted.',
      sourceRefs: [],
      autoCorrectable: true,
      requiresCandidateClarification: false,
    });
  }

  // 3. Missing education when Education heading exists
  if (
    profile.education.length === 0 &&
    /(?:^|\n)\s*(?:education|academic\s+qualifications?|educational\s+qualifications?)\s*:?\s*(?:\n|$)/i.test(rawText)
  ) {
    add({
      fieldPath: 'education',
      category: 'missing_education',
      severity: 'critical',
      existingValue: [],
      expectedInfo: 'Education section present in resume but 0 records extracted.',
      sourceRefs: [],
      autoCorrectable: true,
      requiresCandidateClarification: false,
    });
  }

  // 4. Missing employment when Work/Professional Experience heading exists
  if (
    profile.employment.length === 0 &&
    /(?:^|\n)\s*(?:work\s+experience|professional\s+experience|employment\s+history)\s*:?\s*(?:\n|$)/i.test(rawText)
  ) {
    add({
      fieldPath: 'employment',
      category: 'missing_employer',
      severity: 'critical',
      existingValue: [],
      expectedInfo: 'Work/Employment section present in resume but 0 employment records extracted.',
      sourceRefs: [],
      autoCorrectable: true,
      requiresCandidateClarification: false,
    });
  }

  // 5. Missing email or phone present in source
  const emailMatch = rawText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  if (emailMatch && !profile.identity.email) {
    add({
      fieldPath: 'identity.email',
      category: 'incorrect_section_classification',
      severity: 'recommended',
      existingValue: '',
      expectedInfo: emailMatch[0].toLowerCase(),
      recommendedCorrection: emailMatch[0].toLowerCase(),
      sourceRefs: [{ section: 'header', quote: emailMatch[0], matchedInSource: true }],
      autoCorrectable: true,
      requiresCandidateClarification: false,
    });
  }

  // 6. Merged certifications detection (newlines or semicolons inside single cert name)
  profile.certifications.forEach((c, idx) => {
    if (/[;\n|]/.test(c.name)) {
      add({
        fieldPath: `certifications[${idx}]`,
        category: 'merged_entities',
        severity: 'recommended',
        existingValue: c.name,
        expectedInfo: 'Multiple certifications appear merged in a single entry.',
        sourceRefs: c.sourceRefs,
        autoCorrectable: true,
        requiresCandidateClarification: false,
      });
    }
  });

  return found;
}

/**
 * Independent AI quality auditor: compares raw resume text against the extracted
 * canonical profile to detect missing entities, wrong associations, or fabrications.
 */
export async function auditCanonicalProfileWithLlm(
  rawText: string,
  profile: CanonicalResumeProfile,
  generateJsonFn?: (prompt: string, schema: string) => Promise<any>
): Promise<{ discrepancies: AuditDiscrepancy[]; latencyMs: number }> {
  const t0 = Date.now();
  const det = auditCanonicalProfileDeterministic(rawText, profile);
  if (!generateJsonFn) {
    return { discrepancies: det, latencyMs: Date.now() - t0 };
  }

  const envelope = wrapUntrustedDocument('RESUME', rawText, Math.min(rawText.length + 64, 24000));
  const compactProfile = {
    identity: {
      fullName: profile.identity.fullName,
      headline: profile.identity.headline,
      email: profile.identity.email,
    },
    employment: profile.employment.map((e) => ({
      employerName: e.employerName,
      designation: e.designation,
      startDate: e.startDate,
      endDate: e.endDate,
      isCurrent: e.isCurrent,
      nestedProjects: e.nestedProjects.map((p) => p.title),
    })),
    projects: profile.projects.map((p) => ({
      title: p.title,
      employerName: p.employerName,
      isCurrent: p.isCurrent,
    })),
    skills: profile.skills.map((s) => ({
      name: s.canonicalName,
      category: s.category,
    })),
    education: profile.education.map((e) => `${e.degree} ${e.fieldOfStudy || ''} - ${e.institution}`),
    certifications: profile.certifications.map((c) => c.name),
    achievements: profile.achievements,
  };

  const prompt = `${envelope.securityInstruction}
You are an independent QA auditor verifying whether an extracted candidate profile is COMPLETE and FACTUALLY ACCURATE compared to the source resume inside <${envelope.tagName}>.

EXTRACTED PROFILE SUMMARY:
${JSON.stringify(compactProfile)}

Check ONLY for real defects:
- Missing employers, designations, projects, explicit skills, education, certifications, or achievements that clearly appear in the resume.
- Fabricated entities not present in the resume.
- Incorrect employer-to-project links or merged certifications.
- Incorrect current_project skill classification when a project is completed.
If the extraction is accurate and complete, return {"discrepancies": []}.

${envelope.wrappedContent}`;

  try {
    const raw = await generateJsonFn(prompt, AUDITOR_JSON_SCHEMA);
    const llmDiscrepancies: AuditDiscrepancy[] = [];
    if (Array.isArray(raw?.discrepancies)) {
      for (const item of raw.discrepancies.slice(0, 20)) {
        if (!item || typeof item !== 'object' || !item.fieldPath || !item.expectedInfo) continue;
        const quote = typeof item.sourceQuote === 'string' ? item.sourceQuote.slice(0, 250) : '';
        llmDiscrepancies.push({
          fieldPath: String(item.fieldPath).slice(0, 100),
          category: item.category || 'missing_skill',
          severity: item.severity === 'critical' || item.severity === 'informational' ? item.severity : 'recommended',
          existingValue: item.existingValue ?? '',
          expectedInfo: String(item.expectedInfo).slice(0, 400),
          sourceRefs: quote ? [{ quote, matchedInSource: hasSourceSpan(rawText, quote) }] : [],
          autoCorrectable: Boolean(item.autoCorrectable),
          requiresCandidateClarification: Boolean(item.requiresCandidateClarification),
        });
      }
    }
    const merged = [...det];
    const seen = new Set(det.map((d) => `${d.fieldPath}:${d.category}`));
    for (const d of llmDiscrepancies) {
      const k = `${d.fieldPath}:${d.category}`;
      if (!seen.has(k)) {
        seen.add(k);
        merged.push(d);
      }
    }
    return { discrepancies: merged, latencyMs: Date.now() - t0 };
  } catch {
    return { discrepancies: det, latencyMs: Date.now() - t0 };
  }
}

export function extractRelevantSourceWindow(
  rawText: string,
  categories: string[],
  maxChars = 4000
): string {
  const lines = rawText.split('\n');
  const wanted = new Set<number>();
  const rxList: RegExp[] = [];
  if (categories.includes('missing_certification') || categories.includes('merged_entities')) {
    rxList.push(/certificat|credential|license|course/i);
  }
  if (categories.includes('missing_achievement')) {
    rxList.push(/achiev|award|honor|accomplish/i);
  }
  if (categories.includes('missing_education')) {
    rxList.push(/educat|academic|degree|university|college|b\.?tech|m\.?tech|mca|bca|mba/i);
  }
  if (categories.includes('missing_employer') || categories.includes('missing_project')) {
    rxList.push(/experience|employment|project|work\s+history/i);
  }
  if (categories.includes('missing_skill')) {
    rxList.push(/skill|technolog|stack|toolkit|competenc/i);
  }

  lines.forEach((line, idx) => {
    if (rxList.some((rx) => rx.test(line))) {
      for (let j = Math.max(0, idx - 2); j < Math.min(lines.length, idx + 18); j++) {
        wanted.add(j);
      }
    }
  });

  if (wanted.size === 0) return rawText.slice(0, maxChars);
  return [...wanted]
    .sort((a, b) => a - b)
    .map((i) => lines[i])
    .join('\n')
    .slice(0, maxChars);
}

/**
 * Adaptive 3-level escalation check (Phase 6):
 * Standard clean profiles skip the extra LLM audit call (except 5% random sample)
 * while complex, incomplete, or suspicious profiles escalate to Level 2/3.
 */
export function assessAuditEscalation(
  rawText: string,
  profile: CanonicalResumeProfile
): { level: 1 | 2 | 3; reasons: string[]; runLlmAudit: boolean } {
  const det = auditCanonicalProfileDeterministic(rawText, profile);
  const reasons: string[] = det.map((d) => d.category);

  if (profile.documentMetadata.chunkCount > 1) reasons.push('multi_chunk_document');
  if (profile.documentMetadata.ocrPages.length > 0) reasons.push('ocr_pages_present');
  if (profile.documentMetadata.layoutType !== 'single_column') reasons.push('multi_column_layout');
  if (rawText.length > 1500 && profile.skills.length < 3) reasons.push('low_skill_density');
  if (rawText.length > 1800 && profile.employment.length === 0 && profile.projects.length === 0) {
    reasons.push('low_entity_density');
  }

  const mode = process.env.RESUME_AUDIT_LLM;
  if (mode === 'false') return { level: 1, reasons, runLlmAudit: false };
  if (mode === 'always') return { level: 3, reasons: [...reasons, 'forced_full_audit'], runLlmAudit: true };

  if (reasons.length > 0) {
    const level = det.some((d) => d.severity === 'critical') ? 3 : 2;
    return { level, reasons, runLlmAudit: true };
  }

  const sampleRate = Number(process.env.RESUME_AUDIT_SAMPLE_RATE ?? 0.05);
  const sampled = process.env.NODE_ENV !== 'test' && Math.random() < sampleRate;
  return {
    level: 1,
    reasons: sampled ? ['random_quality_sample'] : [],
    runLlmAudit: sampled,
  };
}

/**
 * Phase 7: Bounded targeted auto-correction loop (max 2 passes).
 * Re-extracts ONLY the affected sections/fields flagged by the auditor
 * using a targeted source window rather than resending the full resume.
 */
export async function runTargetedAutoCorrection(
  rawText: string,
  profile: CanonicalResumeProfile,
  generateJsonFn?: (prompt: string, schema: string) => Promise<any>
): Promise<{ profile: CanonicalResumeProfile; auditLatencyMs: number }> {
  let current = structuredClone(profile);
  let totalAuditMs = 0;

  for (let pass = 1; pass <= MAX_CORRECTION_PASSES; pass++) {
    const { discrepancies, latencyMs } = await auditCanonicalProfileWithLlm(
      rawText,
      current,
      pass === 1 ? generateJsonFn : undefined
    );
    totalAuditMs += latencyMs;

    // Apply deterministic auto-corrections immediately
    for (const d of discrepancies) {
      if (d.fieldPath === 'identity.email' && typeof d.recommendedCorrection === 'string') {
        current.identity.email = d.recommendedCorrection;
        current.correctionLog.push({ pass, fieldPath: d.fieldPath, action: 'filled_email_from_source', resolved: true });
      }
      if (d.category === 'merged_entities' && d.fieldPath.startsWith('certifications[')) {
        const splitCerts = current.certifications.flatMap((c) =>
          /[;\n|]/.test(c.name)
            ? c.name.split(/[;\n|]/).map((part) => ({
                ...c,
                name: part.trim(),
              })).filter((x) => x.name.length > 2)
            : [c]
        );
        current.certifications = splitCerts;
        current.correctionLog.push({ pass, fieldPath: d.fieldPath, action: 'split_merged_certifications', resolved: true });
      }
    }

    const needSectionRepair = discrepancies.filter(
      (d) =>
        d.autoCorrectable &&
        ['missing_certification', 'missing_achievement', 'missing_skill', 'missing_project', 'missing_education', 'missing_employer'].includes(d.category)
    );

    if (needSectionRepair.length === 0 || !generateJsonFn) {
      current.auditDiscrepancies = discrepancies.filter(
        (d) => !current.correctionLog.some((c) => c.fieldPath === d.fieldPath && c.resolved)
      );
      break;
    }

    const repairSource = extractRelevantSourceWindow(
      rawText,
      needSectionRepair.map((d) => d.category),
      4500
    );
    const envelope = wrapUntrustedDocument('RESUME', repairSource, repairSource.length + 64);
    const repairPrompt = `${envelope.securityInstruction}
Perform targeted repair ONLY for these missing/incomplete fields identified in the audit:
${needSectionRepair.map((d) => `- ${d.fieldPath} (${d.category}): ${d.expectedInfo}`).join('\n')}

Return JSON with ONLY the repaired keys among:
{
  "certifications": [{ "name": "string", "issuer": "string", "date": "string" }],
  "achievements": ["string"],
  "missingSkills": [{ "canonicalName": "string", "category": "current_project | previous_project | general", "evidenceStrength": "strong | partial | weak", "responsibilityEvidence": ["string"], "projectTitles": ["string"] }],
  "education": [{ "institution": "string", "degree": "string", "fieldOfStudy": "string", "graduationYear": "number | null" }]
}

${envelope.wrappedContent}`;

    try {
      const repair = await generateJsonFn(repairPrompt, '{}');
      if (Array.isArray(repair?.certifications) && repair.certifications.length > 0 && current.certifications.length === 0) {
        for (const c of repair.certifications) {
          const name = typeof c === 'string' ? c.trim() : String(c?.name || '').trim();
          if (name && hasSourceSpan(rawText, name)) {
            current.certifications.push({
              name,
              issuer: typeof c === 'object' ? c.issuer : undefined,
              date: typeof c === 'object' ? c.date : undefined,
              sourceRefs: [{ section: 'certifications', quote: name, matchedInSource: true }],
              verificationStatus: 'verified',
            });
          }
        }
        current.correctionLog.push({ pass, fieldPath: 'certifications', action: 'targeted_re_extraction', resolved: current.certifications.length > 0 });
      }

      if (Array.isArray(repair?.achievements) && repair.achievements.length > 0 && current.achievements.length === 0) {
        for (const a of repair.achievements) {
          const text = String(a || '').trim();
          if (text && hasSourceSpan(rawText, text)) {
            current.achievements.push(text);
          }
        }
        current.correctionLog.push({ pass, fieldPath: 'achievements', action: 'targeted_re_extraction', resolved: current.achievements.length > 0 });
      }

      if (Array.isArray(repair?.missingSkills)) {
        const existingNames = new Set(current.skills.map((s) => s.canonicalName.toLowerCase()));
        for (const sk of repair.missingSkills) {
          const name = String(sk?.canonicalName || sk?.skillName || '').trim();
          if (!name || existingNames.has(name.toLowerCase()) || !hasSourceSpan(rawText, name)) continue;
          existingNames.add(name.toLowerCase());
          current.skills.push({
            canonicalName: name,
            originalWording: name,
            aliases: [],
            category: sk.category === 'current_project' || sk.category === 'previous_project' ? sk.category : 'general',
            evidenceSubtype: sk.category === 'current_project' || sk.category === 'previous_project' ? sk.category : 'general',
            evidenceStrength: sk.evidenceStrength === 'strong' || sk.evidenceStrength === 'partial' ? sk.evidenceStrength : 'weak',
            monthsExperience: null,
            durationBasis: 'unknown',
            responsibilityEvidence: Array.isArray(sk.responsibilityEvidence) ? sk.responsibilityEvidence.map(String) : [],
            projectTitles: Array.isArray(sk.projectTitles) ? sk.projectTitles.map(String) : [],
            employerNames: [],
            sourceRefs: [{ section: 'skills', quote: name, matchedInSource: true }],
            verificationStatus: 'verified',
          });
        }
        current.correctionLog.push({ pass, fieldPath: 'skills', action: 'targeted_missing_skills', resolved: true });
      }
    } catch {
      current.correctionLog.push({ pass, fieldPath: 'targeted_repair', action: 'repair_call_failed', resolved: false });
      break;
    }

    current = verifyAndGroundCanonicalProfile(rawText, current);
  }

  const finalHasCritical = current.auditDiscrepancies.some((d) => d.severity === 'critical');
  current.extractionStatus = finalHasCritical ? 'needs_review' : 'verified';
  return { profile: current, auditLatencyMs: totalAuditMs };
}
