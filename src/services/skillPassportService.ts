import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { PassportVersion, type IPassportSkillEntry } from '../models/CandidatePassport.js';
import { mergeDateIntervals, parseProjectInterval, type DateInterval } from './careerTrackAnalyzer.js';

export interface SkillPassportView {
  candidateId: string;
  version: number;
  parserVersion: string;
  isProfileConfirmed: boolean;
  confirmedAt?: Date;
  totalExperienceYears: number;
  employmentHistory: Array<{
    companyName?: string;
    role?: string;
    startDate?: string;
    endDate?: string;
    isCurrent?: boolean;
    provenance: 'extracted' | 'candidate_confirmed';
  }>;
  skills: IPassportSkillEntry[];
  education: any[];
  certifications: string[];
  correctionCount: number;
  profileUpdateHistory: any[];
  intent: Record<string, any>;
}

/**
 * Projects existing candidate extraction, skills, projects, and correction history
 * into a versioned Skill Passport without double-counting overlapping project dates
 * or fabricating durations where dates are missing.
 */
export async function buildSkillPassport(
  candidateId: string,
  options: { persistSnapshot?: boolean; referenceDate?: Date } = {}
): Promise<SkillPassportView> {
  const candidate = await Candidate.findById(candidateId).select('+resumeIntelligence').lean<any>();
  if (!candidate) {
    throw Object.assign(new Error('Candidate not found.'), { statusCode: 404 });
  }

  const [skills, projects] = await Promise.all([
    CandidateSkill.find({ candidateId }).lean<any[]>(),
    CandidateProject.find({ candidateId }).lean<any[]>(),
  ]);

  const refDate = options.referenceDate || candidate.extractedProfileAt || candidate.updatedAt || new Date();

  const employmentHistory = projects.map((p: any) => ({
    companyName: p.clientOrCompany || p.employerName,
    role: p.role || p.projectName,
    startDate: p.startDate,
    endDate: p.endDate,
    isCurrent: Boolean(p.isCurrent),
    provenance: (p.candidateConfirmed ? 'candidate_confirmed' : 'extracted') as 'extracted' | 'candidate_confirmed',
  }));

  const passportSkills: IPassportSkillEntry[] = skills.map((sk: any) => {
    const norm = String(sk.normalizedSkillName || sk.skillName || '').toLowerCase().trim();
    const matchingProjects = projects.filter((p: any) => {
      const list = Array.isArray(p.technologiesUsed) ? p.technologiesUsed : Array.isArray(p.skillsUsed) ? p.skillsUsed : [];
      return list.some((u: string) => String(u).toLowerCase().trim() === norm);
    });

    const intervals: DateInterval[] = [];
    let latestDate: string | undefined;
    const responsibilities: string[] = Array.isArray(sk.responsibilityEvidence)
      ? sk.responsibilityEvidence.slice(0, 5)
      : [];

    for (const p of matchingProjects) {
      const iv = parseProjectInterval(p, refDate);
      if (iv) {
        intervals.push(iv);
        const endLabel = p.isCurrent ? 'Present' : p.endDate ? String(p.endDate) : undefined;
        if (endLabel && (!latestDate || endLabel === 'Present' || endLabel > latestDate)) {
          latestDate = endLabel;
        }
      }
      if (responsibilities.length < 5 && Array.isArray(p.responsibilities)) {
        for (const r of p.responsibilities) {
          if (r && !responsibilities.includes(r) && responsibilities.length < 5) {
            responsibilities.push(r);
          }
        }
      }
    }

    // Never double-count overlapping project intervals; never inflate from raw employment span.
    const merged = mergeDateIntervals(intervals);
    let totalMonths = merged.totalMonths;
    if (totalMonths === 0 && typeof sk.yearsExperience === 'number' && sk.yearsExperience > 0) {
      totalMonths = Math.round(sk.yearsExperience * 12);
    }

    const years = Math.floor(totalMonths / 12);
    const months = totalMonths % 12;

    return {
      skillName: sk.skillName,
      normalizedSkillName: norm,
      category: sk.category || 'general',
      evidenceStrength: sk.evidenceStrength || 'weak',
      provenance: sk.candidateConfirmed ? 'candidate_confirmed' : 'extracted',
      isIndependentCertification: false,
      years,
      months,
      totalMonths,
      lastUsedDate: latestDate,
      supportingResponsibilities: responsibilities,
      confirmedAt: sk.candidateConfirmed ? candidate.confirmedAt : undefined,
    };
  });

  const correctionCount = Array.isArray(candidate.profileUpdateHistory)
    ? candidate.profileUpdateHistory.filter((h: any) => h.action === 'manual_update' || h.action === 'confirmed').length
    : 0;

  let version = 1;
  if (options.persistSnapshot) {
    const latest = await PassportVersion.findOne({ candidateId }).sort({ version: -1 }).select('version').lean<any>();
    version = (latest?.version || 0) + 1;
    await PassportVersion.create({
      candidateId,
      version,
      parserVersion: candidate.parserVersion || '2.1.0',
      isProfileConfirmed: Boolean(candidate.isProfileConfirmed),
      confirmedAt: candidate.confirmedAt,
      totalExperienceYears: Number(candidate.totalExperienceYears || 0),
      employmentHistory,
      skills: passportSkills,
      education: Array.isArray(candidate.education) ? candidate.education : [],
      certifications: Array.isArray(candidate.certifications) ? candidate.certifications : [],
      correctionCount,
    });
  }

  return {
    candidateId: String(candidate._id),
    version,
    parserVersion: candidate.parserVersion || '2.1.0',
    isProfileConfirmed: Boolean(candidate.isProfileConfirmed),
    confirmedAt: candidate.confirmedAt,
    totalExperienceYears: Number(candidate.totalExperienceYears || 0),
    employmentHistory,
    skills: passportSkills,
    education: Array.isArray(candidate.education) ? candidate.education : [],
    certifications: Array.isArray(candidate.certifications) ? candidate.certifications : [],
    correctionCount,
    profileUpdateHistory: Array.isArray(candidate.profileUpdateHistory) ? candidate.profileUpdateHistory : [],
    intent: {
      currentSalaryLPA: candidate.preferences?.currentSalaryLPA ?? null,
      expectedSalaryLPA: candidate.preferences?.expectedSalaryLPA ?? null,
      noticePeriodDays: candidate.preferences?.noticePeriodDays ?? null,
      lastWorkingDate: candidate.preferences?.lastWorkingDate ?? null,
      preferredDesignation: candidate.preferences?.preferredDesignation ?? null,
      targetLocations: candidate.preferences?.targetLocations || [],
      workModePreference: candidate.preferences?.workModePreference || 'unknown',
      relocationWillingness: candidate.preferences?.relocationWillingness || 'unknown',
      preferredEmploymentType: candidate.preferences?.preferredEmploymentType || 'full_time',
      interviewAvailability: candidate.preferences?.interviewAvailability ?? null,
      careerAspirations: candidate.preferences?.careerAspirations ?? null,
      availabilityStatus: candidate.preferences?.availabilityStatus || 'unknown',
      opportunityInterest: candidate.preferences?.opportunityInterest || 'unknown',
      intentUpdatedAt: candidate.preferences?.intentUpdatedAt ?? null,
      intentFieldTimestamps: candidate.preferences?.intentFieldTimestamps || {},
    },
  };
}
