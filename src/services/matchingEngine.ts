import { JobRequirement, IJobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill, IJobRequirementSkill } from '../models/JobRequirementSkill.js';
import { Candidate, ICandidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { CandidateMatch, ICandidateMatch, ISkillMatchItem } from '../models/CandidateMatch.js';
import { MATCH_RULES, EVIDENCE_STRENGTH } from '../config/constants.js';
import { SkillKnowledgeService } from './skillKnowledgeService.js';

export class MatchingEngine {
  /**
   * Pure skill matching evaluation against recruiter rules
   */
  static evaluateSkillMatchItems(
    candSkills: Array<{
      skillName: string;
      category?: string;
      evidenceStrength?: string;
      yearsExperience?: number;
      responsibilityEvidence?: string[];
    }>,
    reqSkills: Array<{
      skillName: string;
      weight?: number;
      matchRule: string;
    }>
  ): {
    totalWeight: number;
    earnedWeight: number;
    mandatoryPassed: boolean;
    skillMatches: ISkillMatchItem[];
    explanationParts: string[];
    skillScorePercent: number;
  } {
    let totalWeight = 0;
    let earnedWeight = 0;
    let mandatoryPassed = true;
    const skillMatches: ISkillMatchItem[] = [];
    const explanationParts: string[] = [];

    // Evaluate each requirement skill against candidate's project evidence
    for (const reqSkill of reqSkills) {
      const weight = reqSkill.weight || 5;
      totalWeight += weight;

      // Find matching candidate skill by normalized name, substring, or learned synonyms/aliases
      const matchedCandSkill = candSkills.find(
        (cs) => SkillKnowledgeService.areSkillsEquivalent(cs.skillName, reqSkill.skillName)
      );

      let ruleSatisfied = false;
      let contribution = 0;
      let candidateCategory: string | undefined = undefined;
      let evidenceStrength: any = EVIDENCE_STRENGTH.MISSING;
      let candExpYears = 0;
      let demonstratedResponsibilities: string[] = [];
      let reason = '';

      if (matchedCandSkill) {
        candidateCategory = matchedCandSkill.category;
        evidenceStrength = matchedCandSkill.evidenceStrength || EVIDENCE_STRENGTH.PARTIAL;
        candExpYears = matchedCandSkill.yearsExperience || 0;
        demonstratedResponsibilities = matchedCandSkill.responsibilityEvidence || [];

        // Evaluate according to recruiter-defined match rule:
        switch (reqSkill.matchRule) {
          case MATCH_RULES.MANDATORY_CURRENT_PROJECT:
            if (candidateCategory === 'current_project' && evidenceStrength !== EVIDENCE_STRENGTH.MISSING) {
              ruleSatisfied = true;
              const strengthMultiplier = evidenceStrength === EVIDENCE_STRENGTH.STRONG ? 1.0 : 0.8;
              contribution = weight * strengthMultiplier;
              reason = `Current project requirement satisfied with ${evidenceStrength} responsibility evidence.`;
            } else {
              ruleSatisfied = false;
              mandatoryPassed = false;
              contribution = 0;
              reason = candidateCategory === 'previous_project'
                ? `Mandatory current project experience required, but candidate only demonstrated this in previous projects.`
                : `Mandatory current project experience required, but candidate only has general/unsubstantiated knowledge.`;
            }
            break;

          case MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS:
            if (['current_project', 'previous_project'].includes(candidateCategory!) && evidenceStrength !== EVIDENCE_STRENGTH.MISSING) {
              ruleSatisfied = true;
              const multiplier = evidenceStrength === EVIDENCE_STRENGTH.STRONG ? 1.0 : 0.85;
              contribution = weight * multiplier;
              reason = `Project experience verified (${candidateCategory}) with ${evidenceStrength} evidence.`;
            } else {
              ruleSatisfied = false;
              mandatoryPassed = false;
              contribution = 0;
              reason = `Mandatory project experience not satisfied (appears only in general skills or missing).`;
            }
            break;

          case MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS:
            if (candidateCategory === 'current_project') {
              ruleSatisfied = true;
              contribution = weight * 1.0;
              reason = `Preferred skill present in current project (${evidenceStrength} evidence).`;
            } else if (candidateCategory === 'previous_project') {
              ruleSatisfied = true;
              contribution = weight * 0.85;
              reason = `Preferred skill present in previous project (${evidenceStrength} evidence).`;
            } else if (candidateCategory === 'general') {
              ruleSatisfied = true;
              contribution = weight * 0.4;
              reason = `Skill present in general skills list without direct project linkage.`;
            } else {
              ruleSatisfied = false;
              contribution = 0;
              reason = 'Skill not detected in candidate profile.';
            }
            break;

          case MATCH_RULES.ADDITIONAL_GENERAL:
            if (matchedCandSkill) {
              ruleSatisfied = true;
              contribution = weight * 1.0;
              reason = `Additional skill present in profile (${candidateCategory}).`;
            } else {
              ruleSatisfied = false;
              contribution = 0;
              reason = 'Additional skill not mentioned.';
            }
            break;
        }
      } else {
        // Skill completely missing
        ruleSatisfied = false;
        if (
          reqSkill.matchRule === MATCH_RULES.MANDATORY_CURRENT_PROJECT ||
          reqSkill.matchRule === MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS
        ) {
          mandatoryPassed = false;
          reason = `Mandatory requirement for '${reqSkill.skillName}' completely absent from candidate profile.`;
        } else {
          reason = `Skill '${reqSkill.skillName}' not found.`;
        }
      }

      earnedWeight += contribution;
      skillMatches.push({
        skillName: reqSkill.skillName,
        rule: reqSkill.matchRule,
        ruleSatisfied,
        candidateCategory,
        evidenceStrength,
        candidateExperienceYears: candExpYears,
        demonstratedResponsibilities,
        scoreContribution: Math.round(contribution * 10) / 10,
        reason,
      });

      explanationParts.push(`${reqSkill.skillName}: ${reason}`);
    }

    const skillScorePercent = totalWeight > 0 ? (earnedWeight / totalWeight) * 100 : 70;

    return {
      totalWeight,
      earnedWeight,
      mandatoryPassed,
      skillMatches,
      explanationParts,
      skillScorePercent,
    };
  }

  /**
   * Run the Project-to-Requirement Intelligence matching algorithm for a single candidate against a requirement.
   */
  static async evaluateCandidate(
    requirement: IJobRequirement,
    candidate: ICandidate,
    reqSkills: IJobRequirementSkill[]
  ): Promise<{
    overallScore: number;
    mandatoryPassed: boolean;
    scoreCategory: '80_plus' | '70_to_79' | '50_to_69' | 'below_50';
    skillMatches: ISkillMatchItem[];
    matchingExplanation: string;
    locationMatch: boolean;
    salaryMatch: boolean;
    noticePeriodMatch: boolean;
    experienceMatchScore: number;
  }> {
    // 1. Fetch candidate skills & projects
    const [candSkills, candProjects] = await Promise.all([
      CandidateSkill.find({ candidateId: candidate._id }).lean(),
      CandidateProject.find({ candidateId: candidate._id }).lean(),
    ]);

    const {
      totalWeight,
      earnedWeight,
      mandatoryPassed,
      skillMatches,
      explanationParts,
      skillScorePercent,
    } = this.evaluateSkillMatchItems(candSkills as any, reqSkills as any);

    // 2. Experience Match Score
    let experienceMatchScore = 100;
    const candExp = candidate.totalExperienceYears || 0;
    if (candExp < requirement.minExperienceYears) {
      const deficit = requirement.minExperienceYears - candExp;
      experienceMatchScore = Math.max(30, Math.round(100 - deficit * 20));
      explanationParts.push(`Experience: ${candExp} yrs (requires ${requirement.minExperienceYears}+ yrs).`);
    } else {
      explanationParts.push(`Experience: ${candExp} yrs satisfies ${requirement.minExperienceYears}-${requirement.maxExperienceYears} yrs requirement.`);
    }

    // 3. Location Match
    let locationMatch = true;
    if (!requirement.openToRemote && requirement.location) {
      const candCity = (candidate.currentCity || '').toLowerCase();
      const reqCity = requirement.location.toLowerCase();
      const prefersLocation = candidate.preferences?.targetLocations?.some(
        (loc) => loc.toLowerCase().includes(reqCity) || reqCity.includes(loc.toLowerCase())
      );
      locationMatch = candCity.includes(reqCity) || reqCity.includes(candCity) || Boolean(prefersLocation);
    }

    // 4. Salary Match
    let salaryMatch = true;
    if (requirement.maxSalaryLPA && candidate.preferences?.expectedSalaryLPA) {
      salaryMatch = candidate.preferences.expectedSalaryLPA <= requirement.maxSalaryLPA * 1.15; // 15% negotiation tolerance
    }

    // 5. Notice Period Match
    let noticePeriodMatch = true;
    if (requirement.noticePeriodDaysMax && candidate.preferences?.noticePeriodDays) {
      noticePeriodMatch = candidate.preferences.noticePeriodDays <= requirement.noticePeriodDaysMax + 15;
    }

    // 6. Compute Final Overall Match Score (0 - 100%)
    let rawScore = (skillScorePercent * 0.75) + (experienceMatchScore * 0.15) + (locationMatch ? 10 : 0);
    let overallScore = Math.min(100, Math.max(0, Math.round(rawScore)));

    // CRITICAL REQUIREMENT: A candidate with high overall match score MUST NOT pass if a mandatory skill condition is not satisfied.
    // If mandatory checks fail, overallScore is capped or clearly flagged so it cannot pass mandatory filters.
    if (!mandatoryPassed) {
      overallScore = Math.min(overallScore, 49); // Cap below 50% for mandatory failure
    }

    // 7. Match Quality Tier Categorization
    let scoreCategory: '80_plus' | '70_to_79' | '50_to_69' | 'below_50';
    if (overallScore >= 80 && mandatoryPassed) {
      scoreCategory = '80_plus';
    } else if (overallScore >= 70 && mandatoryPassed) {
      scoreCategory = '70_to_79';
    } else if (overallScore >= 50 && mandatoryPassed) {
      scoreCategory = '50_to_69';
    } else {
      scoreCategory = 'below_50';
    }

    const matchingExplanation = explanationParts.join(' | ');

    return {
      overallScore,
      mandatoryPassed,
      scoreCategory,
      skillMatches,
      matchingExplanation,
      locationMatch,
      salaryMatch,
      noticePeriodMatch,
      experienceMatchScore,
    };
  }

  /**
   * Run matching for all active candidates against a requirement and update CandidateMatch collection.
   */
  static async runMatchingForRequirement(requirementId: string): Promise<{
    totalEvaluated: number;
    distribution: {
      tier80Plus: number;
      tier70To79: number;
      tier50To69: number;
      tierBelow50: number;
    };
  }> {
    const requirement = await JobRequirement.findById(requirementId);
    if (!requirement) throw new Error('Requirement not found.');

    const reqSkills = await JobRequirementSkill.find({ requirementId }).lean();
    
    // Only candidates whose consent allows visibility to agencies
    const candidates = await Candidate.find({
      'consent.profileVisibility': { $ne: 'private' },
    });

    let tier80Plus = 0;
    let tier70To79 = 0;
    let tier50To69 = 0;
    let tierBelow50 = 0;

    for (const candidate of candidates) {
      const evaluation = await this.evaluateCandidate(requirement, candidate, reqSkills as any);

      if (evaluation.scoreCategory === '80_plus') tier80Plus++;
      else if (evaluation.scoreCategory === '70_to_79') tier70To79++;
      else if (evaluation.scoreCategory === '50_to_69') tier50To69++;
      else tierBelow50++;

      await CandidateMatch.findOneAndUpdate(
        { requirementId: requirement._id, candidateId: candidate._id },
        {
          requirementId: requirement._id,
          candidateId: candidate._id,
          overallScore: evaluation.overallScore,
          mandatoryPassed: evaluation.mandatoryPassed,
          scoreCategory: evaluation.scoreCategory,
          skillMatches: evaluation.skillMatches,
          matchingExplanation: evaluation.matchingExplanation,
          experienceMatchScore: evaluation.experienceMatchScore,
          locationMatch: evaluation.locationMatch,
          salaryMatch: evaluation.salaryMatch,
          noticePeriodMatch: evaluation.noticePeriodMatch,
        },
        { upsert: true, new: true }
      );
    }

    return {
      totalEvaluated: candidates.length,
      distribution: {
        tier80Plus,
        tier70To79,
        tier50To69,
        tierBelow50,
      },
    };
  }
}
