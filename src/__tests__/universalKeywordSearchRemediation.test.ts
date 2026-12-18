import { describe, it, expect, vi, afterEach } from 'vitest';
import { SkillKnowledgeService } from '../services/skillKnowledgeService.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import {
  parseBooleanQuery,
  evaluateBooleanAst,
  BooleanQuerySyntaxError,
} from '../services/booleanQueryParser.js';
import { AIFactory } from '../services/ai/aiFactory.js';
import { MATCH_RULES, EVIDENCE_STRENGTH } from '../config/constants.js';

describe('Universal Contextual Keyword Intelligence, Boolean Search & Matching Remediation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Quoted Phrase Isolation & Negative Safeguards', () => {
    it('never satisfies JavaScript with Java, and matches Java Script <-> JavaScript', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Java', 'JavaScript')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Java', 'Java Script')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('JavaScript', 'Java Script')).toBe(true);

      const res = MatchingEngine.evaluateSkillMatchItems(
        [{ skillName: 'Java', category: 'current_project', evidenceStrength: EVIDENCE_STRENGTH.STRONG, yearsExperience: 5 }],
        [{ skillName: 'JavaScript', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, weight: 10 }]
      );
      expect(res.mandatoryPassed).toBe(false);
      expect(res.skillMatches[0].ruleSatisfied).toBe(false);
    });

    it('never satisfies Blue Prism with separate Blue and Prism tokens', () => {
      const res = MatchingEngine.evaluateSkillMatchItems(
        [
          { skillName: 'Blue', category: 'current_project', evidenceStrength: EVIDENCE_STRENGTH.STRONG, yearsExperience: 3 },
          { skillName: 'Prism', category: 'current_project', evidenceStrength: EVIDENCE_STRENGTH.STRONG, yearsExperience: 3 },
        ],
        [{ skillName: 'Blue Prism', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, weight: 10 }]
      );
      expect(res.mandatoryPassed).toBe(false);
      expect(res.skillMatches[0].ruleSatisfied).toBe(false);
    });

    it('preserves punctuation-sensitive technologies (C++, C#, .NET, Node.js, CI/CD)', () => {
      const parsed = SkillKnowledgeService.parseRecruiterKeywordInput('C++, C#, .NET, Node.js, CI/CD');
      expect(parsed).toEqual(['C++', 'C#', '.NET', 'Node.js', 'CI/CD']);
    });
  });

  describe('2. Deterministic Boolean Parser & AST Evaluation', () => {
    it('parses nested Boolean expressions with quoted phrases and evaluates safely', () => {
      const expr1 = '("Blue Prism" OR "UiPath") AND "SQL Server"';
      const ast1 = parseBooleanQuery(expr1);
      expect(ast1?.type).toBe('AND');

      expect(
        MatchingEngine.evaluateBooleanSkillExpression(expr1, [
          { skillName: 'UiPath' },
          { skillName: 'SQL Server' },
        ])
      ).toBe(true);

      expect(
        MatchingEngine.evaluateBooleanSkillExpression(expr1, [
          { skillName: 'Blue Prism' },
        ])
      ).toBe(false);

      const expr2 = '("JavaScript" OR "Java Script" OR "JS") AND ("ReactJS" OR "React JS") NOT "Angular"';
      expect(
        MatchingEngine.evaluateBooleanSkillExpression(expr2, [
          { skillName: 'Java Script' },
          { skillName: 'React.js' },
        ])
      ).toBe(true);

      expect(
        MatchingEngine.evaluateBooleanSkillExpression(expr2, [
          { skillName: 'JavaScript' },
          { skillName: 'ReactJS' },
          { skillName: 'Angular' },
        ])
      ).toBe(false);
    });

    it('rejects malformed Boolean expressions with explicit syntax errors', () => {
      expect(() => parseBooleanQuery('"Blue Prism OR "UiPath"')).toThrow(BooleanQuerySyntaxError);
      expect(() => parseBooleanQuery('("Java" OR "Kotlin"')).toThrow(BooleanQuerySyntaxError);
      expect(() => parseBooleanQuery('()')).toThrow(BooleanQuerySyntaxError);
      expect(() => parseBooleanQuery('AND "Java"')).toThrow(BooleanQuerySyntaxError);
    });

    it('evaluates AST with evaluateBooleanAst directly', () => {
      const ast = parseBooleanQuery('("Java" OR "Kotlin") AND "Spring Boot"');
      expect(evaluateBooleanAst(ast, (t) => t === 'Kotlin' || t === 'Spring Boot')).toBe(true);
      expect(evaluateBooleanAst(ast, (t) => t === 'JavaScript' || t === 'Spring Boot')).toBe(false);
    });
  });

  describe('3. Universal Morphology, Designation Specialization & Relationship Taxonomy', () => {
    it('discovers Systems Administrator via System Admin and Dev Ops via DevOps', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('System Admin', 'Systems Administrator')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('System Admin', 'SysAdmin')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('DevOps', 'Dev Ops')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('DevOps', 'Dev-Ops')).toBe(true);
    });

    it('preserves specialization in getDesignationSynonyms across IT and non-IT designations', () => {
      const bpAlts = SkillKnowledgeService.getDesignationSynonyms('Blue Prism Developer');
      const lowerBp = bpAlts.map((a) => a.toLowerCase());
      expect(lowerBp).not.toContain('software engineer');
      expect(lowerBp).not.toContain('sde');
      expect(lowerBp).not.toContain('programmer');
      expect(lowerBp).toContain('blue prism developer');

      const dashAlts = SkillKnowledgeService.getDesignationSynonyms('Senior Software Engineer – Java with Azure');
      expect(dashAlts.some((a) => /Java Azure Engineer/i.test(a))).toBe(true);
      expect(dashAlts.some((a) => /Java Azure Developer/i.test(a))).toBe(true);

      const nonItAlts = SkillKnowledgeService.getDesignationSynonyms('Customer Support Executive');
      expect(nonItAlts.length).toBeGreaterThanOrEqual(2);
      expect(nonItAlts.some((a) => /customer|support/i.test(a))).toBe(true);
    });

    it('classifies 11 relationship categories accurately', () => {
      expect(SkillKnowledgeService.classifyRelationship('Blue Prism', 'Blue Prism')).toBe('exact_equivalence');
      expect(SkillKnowledgeService.classifyRelationship('BluePrism', 'Blue Prism')).toBe('formatting_spelling_variation');
      expect(SkillKnowledgeService.classifyRelationship('Blue Prism Control Room', 'Blue Prism')).toBe('technical_evidence');
      expect(SkillKnowledgeService.classifyRelationship('Blue Prism Developer', 'Blue Prism')).toBe('related_designation');
      expect(SkillKnowledgeService.classifyRelationship('UiPath', 'Blue Prism')).toBe('alternative_product');
      expect(SkillKnowledgeService.classifyRelationship('Java', 'JavaScript')).toBe('related_competency');
      expect(SkillKnowledgeService.classifyRelationship('Accounting', 'Blue Prism')).toBe('unrelated_incompatible');
    });
  });

  describe('4. Matching Engine Ordering Invariance, Non-Inflation & Provenance', () => {
    it('is invariant to candidate skill ordering (weak alias before strong current-project alias)', () => {
      const weakFirst = [
        { skillName: 'DevOps', category: 'general_skills', evidenceStrength: EVIDENCE_STRENGTH.WEAK, yearsExperience: 1 },
        { skillName: 'Dev Ops', category: 'current_project', evidenceStrength: EVIDENCE_STRENGTH.STRONG, yearsExperience: 4, responsibilityEvidence: ['Built CI/CD pipelines'] },
      ];
      const strongFirst = [...weakFirst].reverse();
      const req = [{ skillName: 'DevOps', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 3, weight: 10 }];

      const res1 = MatchingEngine.evaluateSkillMatchItems(weakFirst, req);
      const res2 = MatchingEngine.evaluateSkillMatchItems(strongFirst, req);

      expect(res1.mandatoryPassed).toBe(true);
      expect(res2.mandatoryPassed).toBe(true);
      expect(res1.skillScorePercent).toBe(100);
      expect(res2.skillScorePercent).toBe(100);
      expect(res1.skillMatches[0].matchedAlternative).toBe('Dev Ops');
      expect(res1.skillMatches[0].actualCandidateKeyword).toBe('Dev Ops');
      expect(res1.skillMatches[0].candidateExperienceYears).toBe(4);
    });

    it('never satisfies mandatory Blue Prism with UiPath unless explicitly authorized', () => {
      const cand = [{ skillName: 'UiPath', category: 'current_project', evidenceStrength: EVIDENCE_STRENGTH.STRONG, yearsExperience: 5 }];
      const strictReq = [{ skillName: 'Blue Prism', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, weight: 10 }];
      const strictRes = MatchingEngine.evaluateSkillMatchItems(cand, strictReq);
      expect(strictRes.mandatoryPassed).toBe(false);
      expect(strictRes.skillMatches[0].ruleSatisfied).toBe(false);

      const approvedReq = [{
        skillName: 'Blue Prism',
        matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        groupType: 'or_alternative' as const,
        acceptableAlternatives: ['UiPath'],
        weight: 10,
      }];
      const approvedRes = MatchingEngine.evaluateSkillMatchItems(cand, approvedReq);
      expect(approvedRes.mandatoryPassed).toBe(true);
      expect(approvedRes.skillMatches[0].matchedAlternative).toBe('UiPath');
    });
  });

  describe('5. Raw Resume Phrase Discovery, Negation Guard & Zero-LLM Start Search', () => {
    it('discovers unextracted skills from raw resume text safely without satisfying mandatory rules', () => {
      const res = MatchingEngine.evaluateSkillMatchItems(
        [],
        [
          { skillName: 'SAP Ariba', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, weight: 10 },
          { skillName: 'Blue Prism', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, weight: 10 },
        ],
        {
          resumeTextRaw: 'Implemented SAP Ariba procurement workflows. Note: no experience in Blue Prism.',
        }
      );

      const ariba = res.skillMatches.find((s) => s.skillName === 'SAP Ariba');
      const bp = res.skillMatches.find((s) => s.skillName === 'Blue Prism');
      expect(ariba?.evidenceSource).toBe('raw_resume_mention');
      expect(ariba?.scoreContribution).toBe(2.5);
      expect(bp?.evidenceSource).toBe('missing'); // negated "no experience in Blue Prism" blocked!
      expect(res.mandatoryPassed).toBe(false);
    });

    it('consumes zero LLM calls during matching and handles unseen enrichment failure honestly', async () => {
      const llmSpy = vi.spyOn(AIFactory, 'executeWithProviderDetails').mockRejectedValue(new Error('Quota exhausted'));

      const matchRes = MatchingEngine.evaluateCandidateInMemory(
        { location: 'Bengaluru', isExperienceUnspecified: true },
        { currentCity: 'Bengaluru', totalExperienceYears: 4, resumeTextRaw: 'Worked on Playwright E2E testing' },
        [{ skillName: 'Playwright', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, weight: 10 }],
        [{ skillName: 'Playwright', category: 'current_project', evidenceStrength: EVIDENCE_STRENGTH.STRONG, yearsExperience: 2 }]
      );
      expect(matchRes.overallScore).toBeGreaterThanOrEqual(80);
      expect(llmSpy).not.toHaveBeenCalled();

      const enrichRes = await SkillKnowledgeService.enrichUnseenSkills(['SAP Ariba', 'Medical Coding']);
      expect(enrichRes.enrichmentStatus).toBe('incomplete_quota_or_unavailable');
      expect(enrichRes.enrichments).toEqual([]);
    });
  });
});
