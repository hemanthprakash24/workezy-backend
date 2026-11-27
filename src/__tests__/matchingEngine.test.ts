import { describe, it, expect } from 'vitest';
import { MatchingEngine } from '../services/matchingEngine.js';
import { MATCH_RULES, EVIDENCE_STRENGTH } from '../config/constants.js';

describe('Project-to-Requirement Intelligence Matching Engine', () => {
  const sampleRequirement: any = {
    _id: 'req123',
    title: 'Senior Java Microservices Engineer',
    minExperienceYears: 4,
    maxExperienceYears: 8,
    location: 'Bengaluru',
    openToRemote: true,
  };

  it('rejects candidate with mandatoryPassed=false when mandatory current project skill is only in previous project', async () => {
    const candidateWithPreviousOnly: any = {
      _id: 'cand_prev_only',
      fullName: 'Dev Previous',
      totalExperienceYears: 5,
      currentCity: 'Bengaluru',
      preferences: { targetLocations: ['Bengaluru'] },
    };

    const reqSkills: any = [
      {
        skillName: 'Java',
        normalizedSkillName: 'java',
        matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        weight: 10,
      },
    ];

    // Candidate has Java in previous_project, not current_project
    const mockCandSkills = [
      {
        skillName: 'Java',
        normalizedSkillName: 'java',
        category: 'previous_project',
        evidenceStrength: EVIDENCE_STRENGTH.STRONG,
        yearsExperience: 3,
        responsibilityEvidence: ['Developed Java services.'],
      },
    ];

    // Mock CandidateSkill and CandidateProject find
    const { CandidateSkill } = await import('../models/CandidateSkill.js');
    const { CandidateProject } = await import('../models/CandidateProject.js');

    CandidateSkill.find = (() => ({
      lean: () => Promise.resolve(mockCandSkills),
    })) as any;

    CandidateProject.find = (() => ({
      lean: () => Promise.resolve([]),
    })) as any;

    const result = await MatchingEngine.evaluateCandidate(sampleRequirement, candidateWithPreviousOnly, reqSkills);

    expect(result.mandatoryPassed).toBe(false);
    expect(result.overallScore).toBeLessThan(50); // Capped below 50% on mandatory failure
    expect(result.scoreCategory).toBe('below_50');
    expect(result.skillMatches[0].ruleSatisfied).toBe(false);
  });

  it('passes candidate with 80_plus score when mandatory current project skills have strong evidence', async () => {
    const candidateQualified: any = {
      _id: 'cand_strong',
      fullName: 'Senior Lead Dev',
      totalExperienceYears: 6,
      currentCity: 'Bengaluru',
      preferences: { targetLocations: ['Bengaluru'] },
    };

    const reqSkills: any = [
      {
        skillName: 'Java',
        normalizedSkillName: 'java',
        matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        weight: 10,
      },
      {
        skillName: 'Spring Boot',
        normalizedSkillName: 'spring boot',
        matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        weight: 8,
      },
    ];

    const mockCandSkills = [
      {
        skillName: 'Java',
        normalizedSkillName: 'java',
        category: 'current_project',
        evidenceStrength: EVIDENCE_STRENGTH.STRONG,
        yearsExperience: 4,
        responsibilityEvidence: ['Architected core Java 17 payment microservices.'],
      },
      {
        skillName: 'Spring Boot',
        normalizedSkillName: 'spring boot',
        category: 'current_project',
        evidenceStrength: EVIDENCE_STRENGTH.STRONG,
        yearsExperience: 3,
        responsibilityEvidence: ['Built resilient Spring Boot services with Cloud Gateway.'],
      },
    ];

    const { CandidateSkill } = await import('../models/CandidateSkill.js');
    const { CandidateProject } = await import('../models/CandidateProject.js');

    CandidateSkill.find = (() => ({
      lean: () => Promise.resolve(mockCandSkills),
    })) as any;

    CandidateProject.find = (() => ({
      lean: () => Promise.resolve([]),
    })) as any;

    const result = await MatchingEngine.evaluateCandidate(sampleRequirement, candidateQualified, reqSkills);

    expect(result.mandatoryPassed).toBe(true);
    expect(result.overallScore).toBeGreaterThanOrEqual(80);
    expect(result.scoreCategory).toBe('80_plus');
    expect(result.skillMatches.every((s) => s.ruleSatisfied)).toBe(true);
  });
});
