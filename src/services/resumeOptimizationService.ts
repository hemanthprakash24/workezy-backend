import crypto from 'crypto';
import { IReadinessBreakdownItem } from '../models/OptimizedResumeVersion.js';

export const RESUME_READINESS_RUBRIC_VERSION = '2.1.0';

export interface CanonicalResumeInput {
  fullName: string;
  email?: string;
  phone?: string;
  location?: string;
  summary?: string;
  skills: string[];
  experience: Array<{
    title: string;
    company: string;
    duration: string;
    highlights: string[];
  }>;
  projects: Array<{
    name: string;
    technologies: string[];
    description: string;
  }>;
  education: Array<{
    degree: string;
    institution: string;
    year: string;
  }>;
  totalExperienceYears?: number;
  rawTextLength?: number;
}

export interface ReadinessEvaluation {
  score: number;
  rubricVersion: string;
  disclaimer: string;
  breakdown: IReadinessBreakdownItem[];
}

export function sanitizePromptInjectionText(input: string): string {
  return String(input || '')
    .replace(/ignore\s+(all\s+)?previous\s+instructions?/gi, '[redacted-instruction]')
    .replace(/system\s*prompt|assistant\s*:|developer\s*:/gi, '[redacted-directive]')
    .trim();
}

export function evaluateResumeReadiness(
  resume: CanonicalResumeInput,
  targetRole?: string,
  targetKeywords: string[] = []
): ReadinessEvaluation {
  const breakdown: IReadinessBreakdownItem[] = [];

  // 1. Contact Completeness (15 pts)
  const hasName = Boolean(resume.fullName && resume.fullName.trim().length > 1);
  const hasEmail = Boolean(resume.email && resume.email.includes('@'));
  const hasPhone = Boolean(resume.phone && resume.phone.trim().length >= 7);
  const contactPts = (hasName ? 5 : 0) + (hasEmail ? 5 : 0) + (hasPhone ? 5 : 0);
  breakdown.push({
    criterion: 'Contact Information Completeness',
    maxPoints: 15,
    awardedPoints: contactPts,
    reason: contactPts === 15 ? 'Name, email, and phone verified.' : 'Missing one or more essential contact fields.',
  });

  // 2. Professional Summary (12 pts)
  const summaryLen = (resume.summary || '').trim().length;
  const summaryPts = summaryLen >= 80 ? 12 : summaryLen >= 30 ? 7 : 0;
  breakdown.push({
    criterion: 'Professional Summary Clarity',
    maxPoints: 12,
    awardedPoints: summaryPts,
    reason: summaryPts === 12 ? 'Clear, concise professional summary present.' : 'Summary is missing or too brief.',
  });

  // 3. Skills Organization (15 pts)
  const skillCount = (resume.skills || []).filter(Boolean).length;
  const skillsPts = skillCount >= 6 ? 15 : skillCount >= 3 ? 10 : skillCount >= 1 ? 5 : 0;
  breakdown.push({
    criterion: 'Skills Organization & Breadth',
    maxPoints: 15,
    awardedPoints: skillsPts,
    reason: `${skillCount} verified skill(s) listed.`,
  });

  // 4. Experience & Chronology Clarity (25 pts)
  const expCount = (resume.experience || []).length;
  const hasHighlights = (resume.experience || []).some((e) => e.highlights && e.highlights.length > 0);
  const expPts = expCount > 0 ? (hasHighlights ? 25 : 16) : (resume.projects || []).length > 0 ? 14 : 0;
  breakdown.push({
    criterion: 'Experience & Chronology Clarity',
    maxPoints: 25,
    awardedPoints: expPts,
    reason:
      expCount > 0
        ? `${expCount} role(s) documented${hasHighlights ? ' with achievement/responsibility bullets' : ''}.`
        : 'No formal work experience entries; evaluated project evidence.',
  });

  // 5. Project Evidence (13 pts)
  const projCount = (resume.projects || []).length;
  const projPts = projCount >= 2 ? 13 : projCount === 1 ? 8 : 0;
  breakdown.push({
    criterion: 'Project & Practical Evidence',
    maxPoints: 13,
    awardedPoints: projPts,
    reason: projCount > 0 ? `${projCount} project(s) with evidence.` : 'Add project descriptions to strengthen evidence.',
  });

  // 6. Education Completeness (10 pts)
  const eduCount = (resume.education || []).length;
  const eduPts = eduCount >= 1 ? 10 : 0;
  breakdown.push({
    criterion: 'Education Completeness',
    maxPoints: 10,
    awardedPoints: eduPts,
    reason: eduCount >= 1 ? 'Education history present.' : 'Education section missing.',
  });

  // 7. ATS Structure & Role Relevance (10 pts)
  const normalizedSkills = new Set((resume.skills || []).map((s) => s.toLowerCase().trim()));
  let atsPts = 5; // Base ATS structure points
  let atsReason = 'Standard extractable structure.';
  if (targetRole && targetKeywords.length > 0) {
    const matched = targetKeywords.filter((k) => normalizedSkills.has(k.toLowerCase().trim())).length;
    const ratio = matched / targetKeywords.length;
    atsPts = Math.min(10, 4 + Math.round(ratio * 6));
    atsReason = `Matched ${matched}/${targetKeywords.length} reference keywords for ${targetRole} from verified profile.`;
  } else if (hasName && skillCount >= 3 && (expCount > 0 || projCount > 0)) {
    atsPts = 9;
  }
  breakdown.push({
    criterion: 'ATS Parsing & Role Alignment',
    maxPoints: 10,
    awardedPoints: atsPts,
    reason: atsReason,
  });

  const score = Math.min(100, breakdown.reduce((sum, b) => sum + b.awardedPoints, 0));
  return {
    score,
    rubricVersion: RESUME_READINESS_RUBRIC_VERSION,
    disclaimer:
      'Resume Readiness Score measures structural completeness and evidence clarity. It is not a JD match percentage, EHRI score, or guarantee of interview selection.',
    breakdown,
  };
}

/**
 * Deterministic, strictly evidence-grounded resume optimization.
 * Never fabricates skills, employers, dates, projects, or metrics.
 */
export function buildEvidenceGroundedOptimizedResume(
  original: CanonicalResumeInput,
  targetDesignation: string,
  targetKeywords: string[] = []
): {
  optimized: CanonicalResumeInput;
  changeSummary: string[];
  missingInfoPrompts: string[];
} {
  const changeSummary: string[] = [];
  const missingInfoPrompts: string[] = [];

  // Reorder existing verified skills so JD/role-relevant verified skills appear first (never adds unverified skills)
  const targetSet = new Set(targetKeywords.map((k) => k.toLowerCase().trim()));
  const uniqueSkills = Array.from(new Set((original.skills || []).map((s) => s.trim()).filter(Boolean)));
  const prioritizedSkills = [
    ...uniqueSkills.filter((s) => targetSet.has(s.toLowerCase())),
    ...uniqueSkills.filter((s) => !targetSet.has(s.toLowerCase())),
  ];
  if (targetSet.size > 0 && prioritizedSkills.length > 1) {
    changeSummary.push(`Prioritized verified skills relevant to ${targetDesignation} without adding unverified claims.`);
  }

  // Strengthen summary using strictly verified attributes
  let summary = sanitizePromptInjectionText(original.summary || '');
  if (!summary || summary.length < 40) {
    const expStr =
      original.totalExperienceYears && original.totalExperienceYears > 0
        ? `${original.totalExperienceYears}+ years of experience`
        : 'hands-on project experience';
    const topSkills = prioritizedSkills.slice(0, 5).join(', ');
    summary = `${targetDesignation} with ${expStr}${topSkills ? ` across ${topSkills}` : ''}. Focused on delivering reliable, evidence-backed outcomes.`;
    changeSummary.push('Constructed ATS-ready professional summary from verified profile data.');
  } else {
    changeSummary.push('Preserved and formatted professional summary for ATS readability.');
  }

  if (!original.phone) missingInfoPrompts.push('Confirm your contact phone number for recruiter outreach.');
  if (!original.education || original.education.length === 0) {
    missingInfoPrompts.push('Add your highest educational qualification and graduation year.');
  }
  if ((original.projects || []).length === 0 && (original.experience || []).length === 0) {
    missingInfoPrompts.push('Add at least one work role or project with concrete responsibilities.');
  }

  const optimized: CanonicalResumeInput = {
    fullName: original.fullName,
    email: original.email,
    phone: original.phone,
    location: original.location,
    summary,
    skills: prioritizedSkills,
    experience: (original.experience || []).map((e) => ({
      title: e.title,
      company: e.company,
      duration: e.duration,
      highlights: (e.highlights || []).map((h) => sanitizePromptInjectionText(h)).filter(Boolean),
    })),
    projects: (original.projects || []).map((p) => ({
      name: p.name,
      technologies: p.technologies || [],
      description: sanitizePromptInjectionText(p.description || ''),
    })),
    education: original.education || [],
    totalExperienceYears: original.totalExperienceYears,
  };

  return { optimized, changeSummary, missingInfoPrompts };
}

/**
 * Strict factual accuracy validator: rejects any fabricated skills, employers,
 * dates, or projects not present in the original canonical resume.
 */
export function validateResumeFactualAccuracy(
  original: CanonicalResumeInput,
  candidateOptimized: CanonicalResumeInput
): { valid: boolean; issues: string[] } {
  const issues: string[] = [];

  const origSkills = new Set((original.skills || []).map((s) => s.toLowerCase().trim()));
  for (const sk of candidateOptimized.skills || []) {
    if (!origSkills.has(sk.toLowerCase().trim())) {
      issues.push(`Unsupported skill detected: "${sk}" is not in verified profile.`);
    }
  }

  const origEmployers = new Set((original.experience || []).map((e) => `${e.company}|${e.duration}`.toLowerCase().trim()));
  for (const exp of candidateOptimized.experience || []) {
    const key = `${exp.company}|${exp.duration}`.toLowerCase().trim();
    if (!origEmployers.has(key)) {
      issues.push(`Unsupported employer or date range detected: "${exp.company} (${exp.duration})".`);
    }
  }

  const origProjects = new Set((original.projects || []).map((p) => p.name.toLowerCase().trim()));
  for (const proj of candidateOptimized.projects || []) {
    if (!origProjects.has(proj.name.toLowerCase().trim())) {
      issues.push(`Unsupported project detected: "${proj.name}".`);
    }
  }

  return { valid: issues.length === 0, issues };
}

export function renderWatermarkedPreviewHtml(
  resume: CanonicalResumeInput,
  watermarkText = 'WORKEZZY PREVIEW — UNLOCK CLEAN PDF FOR ₹199'
): string {
  const escapeHtml = (s: string) =>
    String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

  return `<div class="workezzy-resume-preview" style="position:relative;font-family:Arial,sans-serif;padding:24px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;user-select:none;">
  <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;opacity:0.14;transform:rotate(-24deg);font-size:22px;font-weight:700;color:#4f46e5;text-align:center;">
    ${escapeHtml(watermarkText)}
  </div>
  <h2 style="margin:0 0 4px 0;">${escapeHtml(resume.fullName)}</h2>
  <p style="margin:0 0 12px 0;font-size:12px;color:#475569;">${escapeHtml([resume.email, resume.phone, resume.location].filter(Boolean).join(' • '))}</p>
  <h4 style="margin:12px 0 4px 0;border-bottom:1px solid #e2e8f0;">SUMMARY</h4>
  <p style="font-size:13px;">${escapeHtml(resume.summary || '')}</p>
  <h4 style="margin:12px 0 4px 0;border-bottom:1px solid #e2e8f0;">SKILLS</h4>
  <p style="font-size:13px;">${escapeHtml((resume.skills || []).join(', '))}</p>
  <h4 style="margin:12px 0 4px 0;border-bottom:1px solid #e2e8f0;">EXPERIENCE</h4>
  ${(resume.experience || [])
    .map(
      (e) =>
        `<div style="margin-bottom:8px;"><strong>${escapeHtml(e.title)}</strong> — ${escapeHtml(e.company)} (${escapeHtml(e.duration)})<ul>${(e.highlights || []).map((h) => `<li>${escapeHtml(h)}</li>`).join('')}</ul></div>`
    )
    .join('')}
  <h4 style="margin:12px 0 4px 0;border-bottom:1px solid #e2e8f0;">PROJECTS</h4>
  ${(resume.projects || [])
    .map((p) => `<div style="margin-bottom:6px;"><strong>${escapeHtml(p.name)}</strong>: ${escapeHtml(p.description)}</div>`)
    .join('')}
  <h4 style="margin:12px 0 4px 0;border-bottom:1px solid #e2e8f0;">EDUCATION</h4>
  ${(resume.education || [])
    .map((ed) => `<div>${escapeHtml(ed.degree)} — ${escapeHtml(ed.institution)} (${escapeHtml(ed.year)})</div>`)
    .join('')}
</div>`;
}

/**
 * Generates a valid, selectable-text, single-column ATS-friendly PDF buffer
 * using PDF 1.4 Type1 Helvetica fonts (zero image-only content, 100% parseable).
 */
export function generateSelectableAtsPdf(resume: CanonicalResumeInput): Buffer {
  const cleanAscii = (s: string) =>
    String(s || '')
      .replace(/[^\x20-\x7E]/g, ' ')
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)')
      .trim();

  const lines: Array<{ text: string; bold?: boolean; size?: number }> = [];
  lines.push({ text: cleanAscii(resume.fullName), bold: true, size: 16 });
  const contactLine = [resume.email, resume.phone, resume.location].filter(Boolean).join(' | ');
  if (contactLine) lines.push({ text: cleanAscii(contactLine), size: 9 });

  const pushWrapped = (text: string, maxChars = 90) => {
    const words = cleanAscii(text).split(/\s+/).filter(Boolean);
    let cur = '';
    for (const w of words) {
      if ((cur + ' ' + w).trim().length > maxChars) {
        if (cur) lines.push({ text: cur, size: 10 });
        cur = w;
      } else {
        cur = (cur + ' ' + w).trim();
      }
    }
    if (cur) lines.push({ text: cur, size: 10 });
  };

  if (resume.summary) {
    lines.push({ text: 'PROFESSIONAL SUMMARY', bold: true, size: 11 });
    pushWrapped(resume.summary);
  }
  if (resume.skills && resume.skills.length > 0) {
    lines.push({ text: 'SKILLS', bold: true, size: 11 });
    pushWrapped(resume.skills.join(', '));
  }
  if (resume.experience && resume.experience.length > 0) {
    lines.push({ text: 'EXPERIENCE', bold: true, size: 11 });
    for (const exp of resume.experience) {
      lines.push({ text: cleanAscii(`${exp.title} - ${exp.company} (${exp.duration})`), bold: true, size: 10 });
      for (const h of exp.highlights || []) pushWrapped(`- ${h}`, 86);
    }
  }
  if (resume.projects && resume.projects.length > 0) {
    lines.push({ text: 'PROJECTS', bold: true, size: 11 });
    for (const p of resume.projects) {
      lines.push({ text: cleanAscii(`${p.name}${p.technologies?.length ? ' [' + p.technologies.join(', ') + ']' : ''}`), bold: true, size: 10 });
      if (p.description) pushWrapped(p.description, 88);
    }
  }
  if (resume.education && resume.education.length > 0) {
    lines.push({ text: 'EDUCATION', bold: true, size: 11 });
    for (const ed of resume.education) {
      pushWrapped(`${ed.degree} - ${ed.institution} (${ed.year})`);
    }
  }

  // Paginate lines into PDF pages (46 lines per page)
  const pages: Array<typeof lines> = [];
  for (let i = 0; i < lines.length; i += 46) {
    pages.push(lines.slice(i, i + 46));
  }
  if (pages.length === 0) pages.push([{ text: 'Resume', size: 12 }]);

  const objects: string[] = [];
  const addObj = (body: string) => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObj(''); // placeholder 1
  const pagesId = addObj(''); // placeholder 2
  const fontRegularId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');

  const pageIds: number[] = [];
  for (const pageLines of pages) {
    let stream = 'BT\n';
    let y = 760;
    for (const ln of pageLines) {
      const fontKey = ln.bold ? '/F2' : '/F1';
      const sz = ln.size || 10;
      stream += `${fontKey} ${sz} Tf\n50 ${y} Td\n(${ln.text}) Tj\n-50 -${y} Td\n`;
      y -= sz + 5;
    }
    stream += 'ET';
    const contentId = addObj(`<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefStart = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f\r\n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n\r\n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}

export function computeOptimizationRequestHash(input: {
  candidateId: string;
  canonicalProfileVersion: number;
  targetDesignation: string;
  targetJdHash?: string;
}): string {
  return crypto
    .createHash('sha256')
    .update(
      `${input.candidateId}|${input.canonicalProfileVersion}|${input.targetDesignation.toLowerCase().trim()}|${input.targetJdHash || 'general'}`
    )
    .digest('hex');
}
