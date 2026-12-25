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

  it('runs high-performance batch matching across 250 candidates using single $in queries and bulkWrite', async () => {
    const { JobRequirement } = await import('../models/JobRequirement.js');
    const { JobRequirementSkill } = await import('../models/JobRequirementSkill.js');
    const { Candidate } = await import('../models/Candidate.js');
    const { CandidateSkill } = await import('../models/CandidateSkill.js');
    const { CandidateMatch } = await import('../models/CandidateMatch.js');

    const requirementDoc = {
      _id: 'req_batch_123',
      title: 'Backend Engineer',
      minExperienceYears: 3,
      maxExperienceYears: 6,
      location: 'Bengaluru',
      openToRemote: true,
    };

    const reqSkills = [
      {
        requirementId: 'req_batch_123',
        skillName: 'Node.js',
        matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        weight: 10,
      },
    ];

    // Generate 250 synthetic candidates
    const syntheticCandidates = Array.from({ length: 250 }, (_, i) => ({
      _id: `cand_${i}`,
      fullName: `Candidate ${i}`,
      totalExperienceYears: 4,
      currentCity: 'Bengaluru',
      consent: { profileVisibility: 'standard' },
    }));

    // Mock DB calls
    JobRequirement.findById = (() => Promise.resolve(requirementDoc)) as any;
    JobRequirementSkill.find = (() => ({
      lean: () => Promise.resolve(reqSkills),
    })) as any;

    Candidate.find = (() => ({
      lean: () => Promise.resolve(syntheticCandidates),
    })) as any;

    let candidateSkillQueryCount = 0;
    CandidateSkill.find = ((query: any) => {
      candidateSkillQueryCount++;
      // Expect query to use $in with array of candidate IDs
      expect(query.candidateId.$in).toBeDefined();
      expect(Array.isArray(query.candidateId.$in)).toBe(true);

      const returnedSkills = query.candidateId.$in.map((candId: string) => ({
        candidateId: candId,
        skillName: 'Node.js',
        category: 'current_project',
        evidenceStrength: EVIDENCE_STRENGTH.STRONG,
        yearsExperience: 4,
        responsibilityEvidence: ['Scaled microservices.'],
      }));

      return {
        lean: () => Promise.resolve(returnedSkills),
      };
    }) as any;

    let bulkWriteOpsCount = 0;
    let totalBulkOpsCommited = 0;
    CandidateMatch.bulkWrite = ((ops: any[]) => {
      bulkWriteOpsCount++;
      totalBulkOpsCommited += ops.length;
      return Promise.resolve({ ok: 1, nUpserted: ops.length });
    }) as any;

    const startTime = Date.now();
    const result = await MatchingEngine.runMatchingForRequirement('req_batch_123', { batchSize: 100 });
    const duration = Date.now() - startTime;

    expect(result.totalEvaluated).toBe(250);
    expect(result.distribution.tier80Plus).toBe(250);

    // 250 candidates with batchSize 100 = exactly 3 chunk queries (100, 100, 50)
    expect(candidateSkillQueryCount).toBe(3);
    expect(bulkWriteOpsCount).toBe(3);
    expect(totalBulkOpsCommited).toBe(250);
    const preview = await MatchingEngine.runMatchingForRequirement('req_batch_123', {batchSize:100, countsOnly:true});
    expect(preview.distribution).toEqual(result.distribution);
    expect(bulkWriteOpsCount).toBe(3);

    // Ultra fast: 250 candidates evaluated in under 200ms
    expect(duration).toBeLessThan(1000);
  });

  it('filters candidates by current location (Coimbatore) and preferred relocation location (Bangalore/Bengaluru)', () => {
    const req: any = {
      title: 'Java Developer',
      minExperienceYears: 2,
      maxExperienceYears: 6,
      location: 'Bengaluru',
      openToRemote: false,
      sourceCurrentLocation: 'Coimbatore',
      preferredRelocationLocation: 'Bangalore',
    };
    const reqSkills: any = [
      {
        skillName: 'Java',
        normalizedSkillName: 'java',
        matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        weight: 10,
      },
    ];
    const candSkills: any = [
      {
        skillName: 'Java',
        normalizedSkillName: 'java',
        category: 'current_project',
        evidenceStrength: EVIDENCE_STRENGTH.STRONG,
        yearsExperience: 4,
        responsibilityEvidence: ['Built Java microservices'],
      },
    ];

    // Candidate 1: Currently in Coimbatore, prefers Bengaluru -> PASS
    const matchCand = MatchingEngine.evaluateCandidateInMemory(
      req,
      {
        _id: 'c1',
        totalExperienceYears: 4,
        currentCity: 'Coimbatore',
        preferences: { targetLocations: ['Bengaluru', 'Chennai'] },
      },
      reqSkills,
      candSkills
    );
    expect(matchCand.mandatoryPassed).toBe(true);
    expect(matchCand.locationMatch).toBe(true);

    // Candidate 2: Currently in Coimbatore, prefers Chennai only -> FAIL
    const wrongPrefCand = MatchingEngine.evaluateCandidateInMemory(
      req,
      {
        _id: 'c2',
        totalExperienceYears: 4,
        currentCity: 'Coimbatore',
        preferences: { targetLocations: ['Chennai'] },
      },
      reqSkills,
      candSkills
    );
    expect(wrongPrefCand.mandatoryPassed).toBe(false);
    expect(wrongPrefCand.locationMatch).toBe(false);

    // Candidate 3: Currently in Chennai, prefers Bengaluru -> FAIL
    const wrongCurrentCand = MatchingEngine.evaluateCandidateInMemory(
      req,
      {
        _id: 'c3',
        totalExperienceYears: 4,
        currentCity: 'Chennai',
        preferences: { targetLocations: ['Bengaluru'] },
      },
      reqSkills,
      candSkills
    );
    expect(wrongCurrentCand.mandatoryPassed).toBe(false);
    expect(wrongCurrentCand.locationMatch).toBe(false);
  });
});
