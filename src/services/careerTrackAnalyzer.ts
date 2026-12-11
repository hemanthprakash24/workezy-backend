export interface TrackExperienceItem {
  track: string;
  years: number;
  isCurrentTrack: boolean;
}

import { SkillKnowledgeService } from './skillKnowledgeService.js';

export type ConsultantRoleType =
  | 'technical_consultant'
  | 'techno_functional_consultant'
  | 'functional_consultant'
  | 'standard';

export interface CareerTrackAnalysis {
  relevantExperienceYears: number;
  experienceByTrack: TrackExperienceItem[];
  technicalPercent: number;
  clientFacingPercent: number;
  consultantRoleType: ConsultantRoleType;
  isConsultantProfile: boolean;
  roleSpecialization: string;
}

interface TrackRule {
  track: string;
  keywords: RegExp;
  isConsulting?: boolean;
  isFunctionalDomain?: boolean;
}

const TRACK_RULES: TrackRule[] = [
  {
    track: 'SAP / ERP & Consulting',
    isConsulting: true,
    keywords: /\b(sap|abap|fico|s\/4hana|s4hana|hana|mm|sd|pp|ewm|basis|successfactors|workday|oracle\s+erp|netsuite|salesforce|dynamics\s*365|servicenow|techno[-\s]?functional|functional\s+consultant|technical\s+consultant|erp\s+consultant|implementation\s+consultant)\b/i,
  },
  {
    track: 'Software & Engineering',
    keywords: /\b(software\s+developer|software\s+engineer|full[-\s]?stack|frontend|backend|react|angular|node\.?js|java|spring\s+boot|python|django|fastapi|typescript|javascript|c#|\.net|golang|microservices|rest\s+api)\b/i,
  },
  {
    track: 'Network, Cloud & IT Ops',
    keywords: /\b(noc|network\s+operations|solarwinds|cisco|ccna|tcp\/ip|vlan|help\s+desk|desktop\s+support|it\s+support|system\s+admin|active\s+directory|windows\s+server|devops|aws|azure|gcp|kubernetes|docker|terraform|linux)\b/i,
  },
  {
    track: 'Data & AI',
    keywords: /\b(data\s+scientist|data\s+analyst|data\s+engineer|machine\s+learning|deep\s+learning|ai\/ml|llm|nlp|power\s*bi|tableau|spark|hadoop|sql|pytorch|tensorflow)\b/i,
  },
  {
    track: 'HR & Talent Acquisition',
    isFunctionalDomain: true,
    keywords: /\b(recruiter|recruitment|talent\s+acquisition|sourcing|hr\s+executive|human\s+resources|people\s+operations|rpo|payroll|onboarding|hrbp)\b/i,
  },
  {
    track: 'Finance & Accounting',
    isFunctionalDomain: true,
    keywords: /\b(accountant|accounting|finance|financial\s+analyst|audit|taxation|gst|accounts\s+payable|accounts\s+receivable|general\s+ledger|chartered\s+accountant|billing|treasury)\b/i,
  },
  {
    track: 'Sales & Business Development',
    isFunctionalDomain: true,
    keywords: /\b(sales\s+executive|business\s+development|bde|bdm|account\s+executive|inside\s+sales|field\s+sales|cold\s+calling|lead\s+generation|quota|crm\s+sales|key\s+account)\b/i,
  },
  {
    track: 'Operations & Supply Chain',
    isFunctionalDomain: true,
    keywords: /\b(operations\s+executive|supply\s+chain|logistics|procurement|inventory|warehouse|vendor\s+management|order\s+management)\b/i,
  },
];

const TECHNICAL_SIGNALS = [
  /\b(code|coding|programming|abap|bapi|badi|rfc|idoc|odata|fiori|cds\s+views|enhancement|user\s+exit)\b/gi,
  /\b(api|rest|graphql|sql|database|schema|query|debugging|refactor|unit\s+test|ci\/cd|git|docker|kubernetes)\b/gi,
  /\b(architecture|integration|script|automation|python|java|javascript|typescript|react|node|aws|azure|linux)\b/gi,
  /\b(cisco|router|switch|vlan|acl|nat|subnet|solarwinds|netflow|active\s+directory|firewall|troubleshooting|configuration)\b/gi,
];

const CLIENT_FACING_SIGNALS = [
  /\b(client[-\s]?facing|client\s+(?:workshop|meeting|interaction|communication|escalation|coordination|handling|audit|demo|presentation)|stakeholder\s+(?:management|communication|workshop|alignment)|workshop|requirement\s+gathering|blueprint|business\s+process|fit[-\s]?gap)\b/gi,
  /\b(uat|user\s+acceptance|end[-\s]?user\s+training|functional\s+spec|fsd|pre[-\s]?sales|solution\s+demo|client\s+presentation)\b/gi,
  /\b(vendor\s+management|escalation\s+management|sla\s+management|consulting|advisory|go[-\s]?live\s+support|hypercare|change\s+management)\b/gi,
];

function classifyTrack(text: string): TrackRule {
  for (const rule of TRACK_RULES) {
    if (rule.keywords.test(text)) {
      return rule;
    }
  }
  return { track: 'General / Other', keywords: /.*/ };
}

function countPatternHits(text: string, patterns: RegExp[]): number {
  let total = 0;
  for (const re of patterns) {
    const matches = text.match(re);
    if (matches) total += matches.length;
  }
  return total;
}

/**
 * Analyzes multi-track career switches (e.g., Sales -> Software Dev) and
 * consultant profiles (e.g., Finance/HR -> SAP Techno-Functional vs Technical Consultant),
 * computing separate track durations and Technical vs Client-Facing percentages.
 */
export interface DateInterval {
  start: Date;
  end: Date;
}

/**
 * Merges overlapping or adjacent [start, end] intervals and returns total non-overlapping months.
 */
export function mergeDateIntervals(intervals: DateInterval[]): {
  merged: DateInterval[];
  totalMonths: number;
} {
  const valid = intervals
    .filter((iv) => iv.start instanceof Date && iv.end instanceof Date && !isNaN(iv.start.getTime()) && !isNaN(iv.end.getTime()) && iv.end.getTime() >= iv.start.getTime())
    .sort((a, b) => a.start.getTime() - b.start.getTime());

  if (valid.length === 0) return { merged: [], totalMonths: 0 };

  const merged: DateInterval[] = [{ start: new Date(valid[0].start), end: new Date(valid[0].end) }];
  for (let i = 1; i < valid.length; i++) {
    const curr = valid[i];
    const last = merged[merged.length - 1];
    if (curr.start.getTime() <= last.end.getTime()) {
      if (curr.end.getTime() > last.end.getTime()) {
        last.end = new Date(curr.end);
      }
    } else {
      merged.push({ start: new Date(curr.start), end: new Date(curr.end) });
    }
  }

  let totalMonths = 0;
  for (const iv of merged) {
    const months =
      (iv.end.getUTCFullYear() - iv.start.getUTCFullYear()) * 12 +
      (iv.end.getUTCMonth() - iv.start.getUTCMonth());
    totalMonths += Math.max(1, months + 1);
  }
  return { merged, totalMonths };
}

function parseFlexibleDate(val: string | Date): Date | null {
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
  const s = String(val || '').trim();
  if (!s) return null;
  const mmYyyy = s.match(/^(\d{1,2})[\/\-](\d{4})$/);
  if (mmYyyy) {
    const d = new Date(`${mmYyyy[2]}-${mmYyyy[1].padStart(2, '0')}-01T00:00:00Z`);
    return isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

export function parseProjectInterval(
  proj: { startDate?: string | Date; endDate?: string | Date; isCurrent?: boolean },
  referenceDate: Date = new Date()
): DateInterval | null {
  if (!proj.startDate) return null;
  const start = parseFlexibleDate(proj.startDate);
  if (!start) return null;

  const endStr = proj.endDate ? String(proj.endDate).trim() : '';
  const isOngoingEnd = /^(?:present|current|till\s*date|ongoing|now)$/i.test(endStr);

  let end: Date;
  if (endStr && !isOngoingEnd) {
    const parsedEnd = parseFlexibleDate(endStr);
    if (!parsedEnd) return null;
    end = parsedEnd;
  } else if (proj.isCurrent || isOngoingEnd) {
    end = new Date(referenceDate);
  } else {
    return null;
  }

  if (end.getTime() < start.getTime()) return null;
  return { start, end };
}

/**
 * Computes total non-overlapping experience in years (rounded to 1 decimal)
 * from company/employment project durations using merged date intervals.
 * Excludes academic/personal projects and falls back to unique company durationMonths
 * when explicit start/end dates are absent.
 */
export function computeTotalCompanyExperienceYears(
  projects: Array<{
    clientOrCompany?: string;
    startDate?: string | Date;
    endDate?: string | Date;
    isCurrent?: boolean;
    durationMonths?: number;
  }>,
  referenceDate: Date = new Date()
): number {
  const isAcademicOrPersonal = (name?: string) =>
    /^(?:Academic\s*\/\s*(?:Personal\s*Project|Hands-On\s*Lab)|Personal\s*\/\s*Independent\s*Project)$/i.test(
      String(name || '').trim()
    );

  const workProjects = projects.filter((p) => !isAcademicOrPersonal(p.clientOrCompany));
  const intervals: DateInterval[] = [];
  for (const p of workProjects) {
    const iv = parseProjectInterval(p, referenceDate);
    if (iv) intervals.push(iv);
  }

  if (intervals.length > 0) {
    const { totalMonths } = mergeDateIntervals(intervals);
    if (totalMonths > 0) {
      return Math.round((totalMonths / 12) * 10) / 10;
    }
  }

  const seenCompanies = new Set<string>();
  let fallbackMonths = 0;
  for (const p of workProjects) {
    const months = Number(p.durationMonths || 0);
    if (months <= 0) continue;
    const key = String(p.clientOrCompany || '').trim().toLowerCase() || `proj_${fallbackMonths}`;
    if (seenCompanies.has(key)) continue;
    seenCompanies.add(key);
    fallbackMonths += months;
  }

  return fallbackMonths > 0 ? Math.round((fallbackMonths / 12) * 10) / 10 : 0;
}

/**
 * Computes non-overlapping months of experience for a canonical skill across dated projects.
 * Overlapping/concurrent projects and synonymous technology mentions are merged, never double-counted.
 */
export function computeMergedSkillExperienceMonths(
  projects: Array<{
    projectName?: string;
    description?: string;
    responsibilities?: string[];
    technologiesUsed?: string[];
    startDate?: string | Date;
    endDate?: string | Date;
    isCurrent?: boolean;
  }>,
  skillName: string,
  referenceDate: Date = new Date()
): number {
  if (!skillName || !Array.isArray(projects) || projects.length === 0) return 0;
  const intervals: DateInterval[] = [];
  const escapedSkill = skillName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const textRegex = new RegExp(`\\b${escapedSkill}\\b`, 'i');

  for (const p of projects) {
    const iv = parseProjectInterval(p, referenceDate);
    if (!iv) continue;

    const techMatched = (p.technologiesUsed || []).some((t) =>
      SkillKnowledgeService.areSkillsEquivalent(t, skillName)
    );
    const prose = `${p.projectName || ''} ${p.description || ''} ${(p.responsibilities || []).join(' ')}`;
    const proseMatched = textRegex.test(prose);

    if (techMatched || proseMatched) {
      intervals.push(iv);
    }
  }

  return mergeDateIntervals(intervals).totalMonths;
}

export function analyzeCareerTracks(params: {
  currentTitle?: string;
  summary?: string;
  totalExperienceYears?: number;
  referenceDate?: Date;
  projects?: Array<{
    projectName?: string;
    role?: string;
    description?: string;
    responsibilities?: string[];
    technologiesUsed?: string[];
    startDate?: string | Date;
    endDate?: string | Date;
    durationMonths?: number;
    isCurrent?: boolean;
  }>;
  skills?: Array<{ skillName?: string; responsibilityEvidence?: string[] }>;
}): CareerTrackAnalysis {
  const projects = params.projects || [];
  const skills = params.skills || [];
  const referenceDate = params.referenceDate || new Date();
  const headlineText = `${params.currentTitle || ''} ${params.summary || ''}`.trim();
  const fullText = [
    headlineText,
    ...projects.map(
      (p) =>
        `${p.projectName || ''} ${p.role || ''} ${p.description || ''} ${(p.responsibilities || []).join(' ')} ${(p.technologiesUsed || []).join(' ')}`
    ),
    ...skills.map((s) => `${s.skillName || ''} ${(s.responsibilityEvidence || []).join(' ')}`),
  ].join(' ');

  // 1. Group project durations by profession track, merging overlapping date intervals per track
  const trackIntervals = new Map<string, DateInterval[]>();
  const trackFallbackMonths = new Map<string, number>();
  const seenUndatedKeys = new Set<string>();
  let currentTrack = classifyTrack(
    projects.find((p) => p.isCurrent)
      ? `${projects.find((p) => p.isCurrent)!.role || ''} ${projects.find((p) => p.isCurrent)!.projectName || ''} ${(projects.find((p) => p.isCurrent)!.technologiesUsed || []).join(' ')} ${headlineText}`
      : headlineText
  ).track;

  for (let i = 0; i < projects.length; i++) {
    const p = projects[i];
    const pText = `${p.role || ''} ${p.projectName || ''} ${p.description || ''} ${(p.responsibilities || []).join(' ')} ${(p.technologiesUsed || []).join(' ')}`;
    const rule = classifyTrack(pText);
    if (i === 0 || p.isCurrent) {
      currentTrack = rule.track;
    }
    const iv = parseProjectInterval(p, referenceDate);
    if (iv) {
      const list = trackIntervals.get(rule.track) || [];
      list.push(iv);
      trackIntervals.set(rule.track, list);
    } else {
      const dedupKey = `${rule.track}:${(p.projectName || '').toLowerCase()}:${p.durationMonths || 0}`;
      if (!seenUndatedKeys.has(dedupKey)) {
        seenUndatedKeys.add(dedupKey);
        const months = Math.max(0, Number(p.durationMonths || 0));
        trackFallbackMonths.set(rule.track, (trackFallbackMonths.get(rule.track) || 0) + months);
      }
    }
  }

  const allTracks = new Set([...trackIntervals.keys(), ...trackFallbackMonths.keys()]);
  const trackMonths = new Map<string, number>();
  for (const track of allTracks) {
    const dated = trackIntervals.get(track) || [];
    const mergedDatedMonths = dated.length > 0 ? mergeDateIntervals(dated).totalMonths : 0;
    const undatedMonths = dated.length === 0 ? trackFallbackMonths.get(track) || 0 : 0;
    trackMonths.set(track, mergedDatedMonths + undatedMonths);
  }

  const experienceByTrack: TrackExperienceItem[] = Array.from(trackMonths.entries())
    .filter(([, months]) => months > 0)
    .map(([track, months]) => ({
      track,
      years: Math.round((months / 12) * 10) / 10,
      isCurrentTrack: track === currentTrack,
    }))
    .sort((a, b) => (a.isCurrentTrack === b.isCurrentTrack ? b.years - a.years : a.isCurrentTrack ? -1 : 1));

  // If no dated projects were extracted, create a single entry from totalExperienceYears
  if (experienceByTrack.length === 0 && (params.totalExperienceYears || 0) > 0) {
    experienceByTrack.push({
      track: currentTrack,
      years: Number(params.totalExperienceYears),
      isCurrentTrack: true,
    });
  }

  // 2. Technical % vs Client-Facing %
  const techHits = countPatternHits(fullText, TECHNICAL_SIGNALS);
  const clientHits = countPatternHits(fullText, CLIENT_FACING_SIGNALS);
  let technicalPercent = 100;
  if (techHits > 0 && clientHits === 0) {
    technicalPercent = 100;
  } else if (clientHits > 0 && techHits === 0) {
    technicalPercent = 10;
  } else if (techHits + clientHits > 0) {
    technicalPercent = Math.round((techHits / (techHits + clientHits)) * 100);
    technicalPercent = Math.max(10, Math.min(95, technicalPercent));
  } else if (
    TRACK_RULES.find((r) => r.track === currentTrack && r.isFunctionalDomain)
  ) {
    technicalPercent = 20;
  } else {
    technicalPercent = 100;
  }
  const clientFacingPercent = 100 - technicalPercent;

  // 3. Consultant Detection & Role Classification
  const isConsultantProfile = /\b(consultant|sap|erp|techno[-\s]?functional|abap|fico|s\/4hana|workday|salesforce|netsuite|advisory|implementation\s+lead)\b/i.test(
    fullText
  );

  let consultantRoleType: ConsultantRoleType = 'standard';
  if (isConsultantProfile) {
    if (technicalPercent >= 70) {
      consultantRoleType = 'technical_consultant';
    } else if (technicalPercent >= 25) {
      consultantRoleType = 'techno_functional_consultant';
    } else {
      consultantRoleType = 'functional_consultant';
    }
  }

  // 4. Relevant Experience Years:
  // - If single track -> totalExperienceYears (or current track years)
  // - If multi-track AND consultant profile (e.g. Finance/HR -> SAP) -> combine consultant + related domain years (while keeping experienceByTrack separate)
  // - If multi-track career switch (e.g. Sales -> Software Dev) -> count ONLY current track years
  const currentTrackEntry = experienceByTrack.find((t) => t.isCurrentTrack);
  const currentTrackYears = currentTrackEntry ? currentTrackEntry.years : Number(params.totalExperienceYears || 0);

  let relevantExperienceYears = currentTrackYears;
  if (isConsultantProfile) {
    const combinedConsultantYears = experienceByTrack
      .filter((t) => {
        if (t.isCurrentTrack) return true;
        const rule = TRACK_RULES.find((r) => r.track === t.track);
        return Boolean(rule?.isConsulting || rule?.isFunctionalDomain);
      })
      .reduce((acc, t) => acc + t.years, 0);
    relevantExperienceYears = Math.round(Math.max(currentTrackYears, combinedConsultantYears) * 10) / 10;
  } else if (experienceByTrack.length <= 1 && (params.totalExperienceYears || 0) > relevantExperienceYears) {
    relevantExperienceYears = Number(params.totalExperienceYears);
  }

  return {
    relevantExperienceYears,
    experienceByTrack,
    technicalPercent,
    clientFacingPercent,
    consultantRoleType,
    isConsultantProfile,
    roleSpecialization: classifyRoleSpecialization(fullText, params.currentTitle || '', consultantRoleType),
  };
}

export function classifyRoleSpecialization(
  fullText: string,
  currentTitle: string,
  consultantRoleType: ConsultantRoleType = 'standard'
): string {
  const titleLower = (currentTitle || '').toLowerCase();
  const text = `${currentTitle || ''} ${fullText || ''}`;

  if (/\b(sdet|software\s+development\s+engineer\s+in\s+test|test\s+automation\s+engineer)\b/i.test(titleLower) ||
      (/\b(sdet|software\s+development\s+engineer\s+in\s+test)\b/i.test(text) && /\b(playwright|selenium|cypress|rest\s*assured)\b/i.test(text))) {
    return 'SDET';
  }
  if (/\b(qa|quality\s+assurance|test\s+engineer|qa\s+analyst|software\s+tester|manual\s+testing)\b/i.test(titleLower)) {
    return 'Testing / QA';
  }
  if (/\b(devops|sre|site\s+reliability|cloud\s+engineer|platform\s+engineer|infrastructure\s+engineer)\b/i.test(titleLower)) {
    return 'DevOps / Cloud';
  }
  if (consultantRoleType !== 'standard') {
    if (consultantRoleType === 'technical_consultant') return 'Technical Consultant';
    if (consultantRoleType === 'techno_functional_consultant') return 'Techno-Functional Consultant';
    return 'Functional Consultant';
  }
  if (/\b(data\s+scientist|machine\s+learning|ml\s+engineer|data\s+analyst|data\s+engineer)\b/i.test(titleLower)) {
    return 'Data / AI';
  }
  if (/\b(network\s+engineer|system\s+admin|it\s+support|help\s+desk|l1\/l2)\b/i.test(titleLower)) {
    return 'IT Support / Networking';
  }

  const isDev = /\b(developer|software\s+engineer|full[\s\-]*stack|backend|frontend|programmer|coder|java|python|react|node\.?js|fastapi|spring\s+boot|typescript|angular|c\+\+|golang)\b/i.test(text);
  if (isDev) {
    const hasCoreCs = /\b(oops?|object[\s\-]oriented|data\s+structures?|algorithms?|dsa|linked\s+list|binary\s+tree|graph\s+theory|hash\s*map|dynamic\s+programming|recursion|time\s+complexity|memory\s+management|multithreading|concurrency|operating\s+systems?|system\s+design|design\s+patterns?)\b/i.test(text);
    return hasCoreCs ? 'Development • Core Developer' : 'Development';
  }

  if (/\b(selenium|playwright|cypress|testng|jmeter|postman|manual\s+testing)\b/i.test(text)) {
    return 'Testing / QA';
  }
  if (/\b(kubernetes|terraform|docker|ci\/cd|jenkins|argocd)\b/i.test(text)) {
    return 'DevOps / Cloud';
  }
  return 'Software & Engineering';
}
