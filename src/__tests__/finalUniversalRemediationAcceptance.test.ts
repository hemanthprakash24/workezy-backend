import { describe, it, expect, vi, afterEach } from 'vitest';
import { SkillKnowledgeService } from '../services/skillKnowledgeService.js';
import { JDIntelligenceService } from '../services/jdIntelligence.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { AIFactory } from '../services/ai/aiFactory.js';
import { MATCH_RULES, EVIDENCE_STRENGTH } from '../config/constants.js';

const JD12_TEXT = `
Job description
We are seeking a highly skilled and driven Senior Software Engineer specializing in Java and Azure who is ready to contribute to our cutting-edge projects.
Candidate should be open to work 5 days from EPAM office/Client office. Candidate must be available to attend minimum 1 face to face Interview from any EPAM office.

Responsibilities
Design and execute scalable Java-based applications and microservices

Requirements
5-8 years of hands-on experience with Java, open-source frameworks like Spring, and multithreaded application development, with added experience in Go Lang
Competency in creating and integrating APIs using REST/SOAP and exposure to binary payloads with frameworks such as Thrift or gRPC
Working knowledge of object-oriented programming and design patterns (core and enterprise)
At least 3 years of experience building and managing microservices and distributed systems at high scale
Expertise in resiliency patterns such as throttling, circuit breaker, and bulk heading, including CPU/memory profiling and error handling
Skills in monitoring/alerting tools such as Grafana, Kibana, Prometheus, Splunk, or Graphite with the ability to utilize dashboards and logs for debugging

Nice to have
Familiarity with tools and processes like Maven, Jenkins, GITLab/GitHub

We offer
Vast opportunities for self-development: online university, knowledge sharing opportunities globally, learning opportunities through external certifications
Benefit package:
Health benefits
`;

describe('Final Approved Universal Remediation Acceptance Suite', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('enforces contextual catalog integrity: Microservices != Distributed Systems/SOA, Java != JVM, Bulk Heading -> Bulkhead Pattern', () => {
    expect(SkillKnowledgeService.areSkillsEquivalent('Microservices', 'Distributed Systems')).toBe(false);
    expect(SkillKnowledgeService.areSkillsEquivalent('Microservices', 'SOA')).toBe(false);
    expect(SkillKnowledgeService.isRelatedTechnology('Microservices', 'Distributed Systems')).toBe(true);

    expect(SkillKnowledgeService.areSkillsEquivalent('Java', 'JVM')).toBe(false);
    expect(SkillKnowledgeService.getSynonyms('Java')).not.toContain('JVM');
    expect(SkillKnowledgeService.isTechnicalEvidence('JVM', 'Java')).toBe(true);

    expect(SkillKnowledgeService.areSkillsEquivalent('Bulkhead Pattern', 'Bulk Heading')).toBe(true);
    expect(SkillKnowledgeService.areSkillsEquivalent('Bulkhead Pattern', 'Bulkheading')).toBe(true);
  });

  it('excludes promotional "We offer" section, detects 5-day office/interview/any employment, cleans phrases, binds 3-yr Microservices & OR-groups', async () => {
    vi.spyOn(AIFactory, 'executeWithProviderDetails').mockResolvedValue({
      result: null,
      providerName: 'none',
      modelName: '',
      latencyMs: 0,
      usedFallback: false,
    } as any);

    const res = await JDIntelligenceService.analyzeJobDescription('Azure Java Senior Developer', JD12_TEXT, {
      preserveManualTitle: true,
    });

    expect(res.workMode).toBe('onsite');
    expect(res.workingDays.toLowerCase()).toContain('5 days');
    expect(res.interviewRequirements?.toLowerCase()).toContain('face to face interview');
    expect(res.employmentType).toBe('any');

    const names = res.extractedSkills.map((s) => s.skillName);
    expect(names).not.toContain('Sharing Opportunities Globally');
    expect(names).not.toContain('Building');
    expect(names).not.toContain('Processes Like Maven');
    expect(names).not.toContain('Open-Source Frameworks Like Spring');
    expect(names).toContain('Bulkhead Pattern');
    expect(names).toContain('Java');
    expect(names).toContain('Microservices');

    const micro = res.extractedSkills.find((s) => s.skillName === 'Microservices');
    expect(micro?.minYearsExperience).toBe(3);
    expect(micro?.matchRule).toBe(MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS);

    const maven = res.extractedSkills.find((s) => s.skillName === 'Maven');
    expect(maven?.matchRule).toBe(MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS);

    const orGroup = res.extractedSkills.find((s) => s.groupType === 'or_alternative');
    expect(orGroup).toBeDefined();
    expect((orGroup?.acceptableAlternatives || []).length).toBeGreaterThanOrEqual(1);
  });

  it('evaluates known-fit, partial-fit, and unsuitable candidates with zero LLM calls and accurate provenance', () => {
    const llmSpy = vi.spyOn(AIFactory, 'executeWithProviderDetails');
    const req = { location: 'Bengaluru', minExperienceYears: 5, maxExperienceYears: 8, isExperienceUnspecified: false };
    const reqSkills = [
      { skillName: 'Java', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, weight: 9 },
      { skillName: 'Microservices', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 3, weight: 9 },
      { skillName: 'Thrift', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, groupType: 'or_alternative' as const, acceptableAlternatives: ['gRPC'], weight: 6 },
    ];

    const strongFit = MatchingEngine.evaluateCandidateInMemory(
      req,
      { currentCity: 'Bengaluru', totalExperienceYears: 6 },
      reqSkills,
      [
        { skillName: 'Core Java', category: 'current_project', evidenceStrength: EVIDENCE_STRENGTH.STRONG, yearsExperience: 6 },
        { skillName: 'Microservices', category: 'current_project', evidenceStrength: EVIDENCE_STRENGTH.STRONG, yearsExperience: 4 },
        { skillName: 'gRPC', category: 'previous_project', evidenceStrength: EVIDENCE_STRENGTH.STRONG, yearsExperience: 2 },
      ]
    );
    expect(strongFit.mandatoryPassed).toBe(true);
    expect(strongFit.overallScore).toBeGreaterThanOrEqual(80);
    expect(strongFit.skillMatches.find((s) => s.skillName === 'Java')?.actualCandidateKeyword).toBe('Core Java');
    expect(strongFit.skillMatches.find((s) => s.skillName === 'Thrift')?.actualCandidateKeyword).toBe('gRPC');

    const relatedOnly = MatchingEngine.evaluateCandidateInMemory(
      req,
      { currentCity: 'Bengaluru', totalExperienceYears: 6 },
      reqSkills,
      [
        { skillName: 'JVM', category: 'current_project', evidenceStrength: EVIDENCE_STRENGTH.STRONG, yearsExperience: 5 },
        { skillName: 'Distributed Systems', category: 'current_project', evidenceStrength: EVIDENCE_STRENGTH.STRONG, yearsExperience: 4 },
      ]
    );
    expect(relatedOnly.mandatoryPassed).toBe(false);
    expect(relatedOnly.overallScore).toBeLessThan(50);
    expect(llmSpy).not.toHaveBeenCalled();
  });
});
