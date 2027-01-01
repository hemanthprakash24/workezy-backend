import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { parseProjectInterval, mergeDateIntervals } from './careerTrackAnalyzer.js';

export type ConsistencySeverity = 'info' | 'clarification_needed' | 'warning';

export interface ConsistencyIssue {
  code:
    | 'OVERLAPPING_EMPLOYMENT'
    | 'CONFLICTING_PROJECT_DATES'
    | 'TOTAL_EXPERIENCE_MISMATCH'
    | 'UNSUPPORTED_SKILL'
    | 'SKILL_DURATION_INCONSISTENCY'
    | 'MISSING_EMPLOYMENT_INFO'
    | 'UNCONFIRMED_CLAIMS'
    | 'CONFLICTING_RESUME_VERSIONS';
  severity: ConsistencySeverity;
  message: string;
  clarifiable: boolean;
  affectedEntities?: string[];
}

export interface ConsistencyReport {
  candidateId: string;
  status: 'consistent' | 'clarification_recommended';
  issueCount: number;
  issues: ConsistencyIssue[];
  /** Never labels a candidate fraudulent; overlapping roles may be legitimate consulting/parallel work. */
  advisoryNote: string;
}

export async function analyzeCandidateConsistency(candidateId: string): Promise<ConsistencyReport> {
  const candidate = await Candidate.findById(candidateId).lean<any>();
  if (!candidate) {
    throw Object.assign(new Error('Candidate not found.'), { statusCode: 404 });
  }

  const [skills, projects] = await Promise.all([
    CandidateSkill.find({ candidateId }).lean<any[]>(),
    CandidateProject.find({ candidateId }).lean<any[]>(),
  ]);

  const issues: ConsistencyIssue[] = [];
  const refDate = candidate.extractedProfileAt || new Date();

  if (projects.length === 0 && Number(candidate.totalExperienceYears || 0) > 0) {
    issues.push({
      code: 'MISSING_EMPLOYMENT_INFO',
      severity: 'clarification_needed',
      message: 'Total experience is listed without supporting project or employment timeline entries.',
      clarifiable: true,
    });
  }

  // Check conflicting project dates & overlapping employment intervals
  const validIntervals: Array<{ name: string; start: Date; end: Date }> = [];
  for (const p of projects) {
    const label = p.clientOrCompany || p.projectName || 'Project';
    if (p.startDate && p.endDate && !/present|current/i.test(String(p.endDate))) {
      const s = new Date(p.startDate);
      const e = new Date(p.endDate);
      if (!isNaN(s.getTime()) && !isNaN(e.getTime()) && e.getTime() < s.getTime()) {
        issues.push({
          code: 'CONFLICTING_PROJECT_DATES',
          severity: 'warning',
          message: `Project "${label}" has an end date earlier than its start date.`,
          clarifiable: true,
          affectedEntities: [label],
        });
      }
    }
    const iv = parseProjectInterval(p, refDate);
    if (iv) validIntervals.push({ name: label, start: iv.start, end: iv.end });
  }

  validIntervals.sort((a, b) => a.start.getTime() - b.start.getTime());
  for (let i = 1; i < validIntervals.length; i++) {
    const prev = validIntervals[i - 1];
    const curr = validIntervals[i];
    if (curr.start.getTime() < prev.end.getTime() && prev.name !== curr.name) {
      issues.push({
        code: 'OVERLAPPING_EMPLOYMENT',
        severity: 'clarification_needed',
        message: `Overlapping timelines detected between "${prev.name}" and "${curr.name}". Clarify if consulting or parallel assignments.`,
        clarifiable: true,
        affectedEntities: [prev.name, curr.name],
      });
    }
  }

  // Total experience mismatch vs merged non-overlapping intervals
  if (validIntervals.length > 0 && typeof candidate.totalExperienceYears === 'number') {
    const mergedYears = mergeDateIntervals(validIntervals.map((v) => ({ start: v.start, end: v.end }))).totalMonths / 12;
    if (candidate.totalExperienceYears > mergedYears + 1.5) {
      issues.push({
        code: 'TOTAL_EXPERIENCE_MISMATCH',
        severity: 'clarification_needed',
        message: `Claimed total experience (${candidate.totalExperienceYears} yrs) exceeds merged project timeline (${mergedYears.toFixed(1)} yrs).`,
        clarifiable: true,
      });
    }
  }

  // Unsupported skills & duration inconsistencies
  const unsupported = skills
    .filter((s: any) => s.evidenceStrength === 'weak' && (!Array.isArray(s.responsibilityEvidence) || s.responsibilityEvidence.length === 0))
    .map((s: any) => s.skillName);
  if (unsupported.length > 0) {
    issues.push({
      code: 'UNSUPPORTED_SKILL',
      severity: 'info',
      message: `${unsupported.length} skill(s) lack project or responsibility evidence.`,
      clarifiable: true,
      affectedEntities: unsupported.slice(0, 10),
    });
  }

  const maxYears = Math.max(Number(candidate.totalExperienceYears || 0), 0);
  const inflatedSkills = skills
    .filter((s: any) => typeof s.yearsExperience === 'number' && maxYears > 0 && s.yearsExperience > maxYears + 0.5)
    .map((s: any) => s.skillName);
  if (inflatedSkills.length > 0) {
    issues.push({
      code: 'SKILL_DURATION_INCONSISTENCY',
      severity: 'warning',
      message: `Skill duration exceeds total experience (${maxYears} yrs) for: ${inflatedSkills.join(', ')}.`,
      clarifiable: true,
      affectedEntities: inflatedSkills,
    });
  }

  if (!candidate.isProfileConfirmed) {
    issues.push({
      code: 'UNCONFIRMED_CLAIMS',
      severity: 'info',
      message: 'Extracted profile has not yet been confirmed by the candidate.',
      clarifiable: true,
    });
  }

  const extractions = Array.isArray(candidate.profileUpdateHistory)
    ? candidate.profileUpdateHistory.filter((h: any) => h.action === 'extracted')
    : [];
  if (extractions.length > 1) {
    issues.push({
      code: 'CONFLICTING_RESUME_VERSIONS',
      severity: 'info',
      message: `Multiple resume versions (${extractions.length}) recorded; review latest extracted claims.`,
      clarifiable: false,
    });
  }

  return {
    candidateId: String(candidate._id),
    status: issues.some((i) => i.severity !== 'info') ? 'clarification_recommended' : 'consistent',
    issueCount: issues.length,
    issues,
    advisoryNote:
      'Consistency checks highlight items for clarification only. Parallel consulting or concurrent projects are valid once clarified.',
  };
}

export async function recordCandidateClarification(
  candidateId: string,
  issueCode: string,
  explanation: string
) {
  const clean = String(explanation || '').trim();
  if (!clean || clean.length < 5) {
    throw Object.assign(new Error('Please provide a clear explanation (at least 5 characters).'), { statusCode: 400 });
  }

  const updated = await Candidate.findByIdAndUpdate(
    candidateId,
    {
      $push: {
        profileUpdateHistory: {
          timestamp: new Date(),
          action: 'manual_update',
          summary: `[Clarification:${issueCode}] ${clean.slice(0, 500)}`,
        },
      },
    },
    { returnDocument: 'after' }
  );
  if (!updated) throw Object.assign(new Error('Candidate not found.'), { statusCode: 404 });
  return { success: true, issueCode, explanation: clean.slice(0, 500), recordedAt: new Date() };
}
