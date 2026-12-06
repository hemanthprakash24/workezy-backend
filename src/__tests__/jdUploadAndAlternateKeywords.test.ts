import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { JDIntelligenceService } from '../services/jdIntelligence.js';
import { SkillKnowledgeService } from '../services/skillKnowledgeService.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { MATCH_RULES, EVIDENCE_STRENGTH } from '../config/constants.js';

describe('Workessy — End-to-End JD Document Upload, AI Extraction & Alternate Keywords Pipeline', () => {
  describe('1. AI JD Intelligence & Autonomous Information Detection', () => {
    it('detects primary job title, experience, location, and alternate designations when title is not provided', async () => {
      const rawJdText = `
        We are looking for a Senior Java Developer with 4 to 8 years of hands-on experience in building scalable microservices.
        Location: Bengaluru (Hybrid).
        Key requirements: Core Java, Spring Boot, Microservices, and PostgreSQL database.
        AWS cloud knowledge is preferred.
      `;

      const analysis = await JDIntelligenceService.analyzeJobDescription('', rawJdText);

      expect(analysis).toBeDefined();
      expect(analysis.title.toLowerCase()).toContain('java');
      expect(analysis.minExperienceYears).toBeGreaterThanOrEqual(3);
      expect(analysis.location).toBe('Bengaluru');
      expect(analysis.openToRemote).toBe(true);

      // Verify alternate designations were populated
      expect(analysis.alternateDesignations).toBeDefined();
      expect(Array.isArray(analysis.alternateDesignations)).toBe(true);
      expect(analysis.alternateDesignations.length).toBeGreaterThan(0);
      const lowerAlternates = analysis.alternateDesignations.map((a) => a.toLowerCase());
      expect(lowerAlternates.some((a) => a.includes('java') || a.includes('software engineer') || a.includes('backend'))).toBe(true);
    });

    it('extracts mandatory vs preferred skills and attaches alternate keywords (synonyms) to each skill', async () => {
      const rawJdText = `
        Job Title: Lead Python Engineer
        Experience: 5-9 years. Location: Hyderabad.
        Mandatory Skills:
        - Python (Core Python, Python 3)
        - FastAPI or Django
        - SQL database (PostgreSQL/MySQL)
        Preferred Skills:
        - Docker, Kubernetes, Kafka
        - AWS Cloud (EC2, S3)
      `;

      const analysis = await JDIntelligenceService.analyzeJobDescription('Lead Python Engineer', rawJdText);

      expect(analysis.extractedSkills).toBeDefined();
      expect(analysis.extractedSkills.length).toBeGreaterThan(0);

      // Verify Python skill is detected with synonyms
      const pythonSkill = analysis.extractedSkills.find((s) => s.skillName.toLowerCase().includes('python'));
      expect(pythonSkill).toBeDefined();
      expect(pythonSkill?.synonyms).toBeDefined();
      expect(Array.isArray(pythonSkill?.synonyms)).toBe(true);

      // Verify SQL or Spring/FastAPI skill has alternate keywords
      const sqlSkill = analysis.extractedSkills.find((s) => s.skillName.toLowerCase() === 'sql' || s.skillName.toLowerCase().includes('sql'));
      if (sqlSkill) {
        expect(sqlSkill.synonyms.length).toBeGreaterThan(0);
        const lowerSyn = sqlSkill.synonyms.map((s) => s.toLowerCase());
        expect(lowerSyn.some((s) => s.includes('mysql') || s.includes('postgres') || s.includes('rdbms'))).toBe(true);
      }
    });
  });

  describe('2. Recruiter Alternate Keywords Resolution & Customizations', () => {
    it('returns known synonyms for any tech skill keyword', () => {
      const javaSynonyms = SkillKnowledgeService.getSynonyms('Java');
      expect(javaSynonyms).toBeDefined();
      expect(javaSynonyms.length).toBeGreaterThan(0);
      const lower = javaSynonyms.map((s) => s.toLowerCase());
      expect(lower).toContain('core java');
      expect(lower.some((s) => s.includes('j2ee') || s.includes('java 8') || s.includes('jvm'))).toBe(true);

      const k8sSynonyms = SkillKnowledgeService.getSynonyms('Kubernetes');
      const k8sLower = k8sSynonyms.map((s) => s.toLowerCase());
      expect(k8sLower).toContain('k8s');
    });

    it('returns known alternate designations for job titles', () => {
      const javaDevAlternates = SkillKnowledgeService.getDesignationSynonyms('Java Developer');
      expect(javaDevAlternates.length).toBeGreaterThan(0);
      const lower = javaDevAlternates.map((s) => s.toLowerCase());
      expect(lower.some((s) => s.includes('java software engineer') || s.includes('backend developer java') || s.includes('sde java'))).toBe(true);
    });

    it('verifies designations equivalence between candidate current title and requirement title + alternates', () => {
      // Candidate title: "Java Software Engineer", Requirement title: "Java Developer"
      expect(SkillKnowledgeService.areDesignationsEquivalent('Java Software Engineer', 'Java Developer')).toBe(true);

      // Candidate title: "Backend Engineer", Requirement title: "Backend Developer"
      expect(SkillKnowledgeService.areDesignationsEquivalent('Backend Engineer', 'Backend Developer')).toBe(true);

      // Custom recruiter-finalized alternate
      expect(
        SkillKnowledgeService.areDesignationsEquivalent('Platform Systems Architect', 'Lead Developer', [
          'Platform Systems Architect',
          'Cloud Architect',
        ])
      ).toBe(true);
    });
  });

  describe('3. Matching Engine Integration: Skill Alternates & Designation Alignment', () => {
    it('matches candidate who has alternate keywords (e.g., Core Java instead of Java) with full score', () => {
      const reqSkills = [
        {
          skillName: 'Java',
          weight: 10,
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          synonyms: ['Core Java', 'J2EE', 'Java 8', 'Java 17'],
        },
      ];

      // Candidate only explicitly wrote "Core Java" in their current project
      const candSkills = [
        {
          skillName: 'Core Java',
          category: 'current_project',
          evidenceStrength: EVIDENCE_STRENGTH.STRONG,
          yearsExperience: 4,
          responsibilityEvidence: ['Architected core microservices in Core Java with high concurrency.'],
        },
      ];

      const evaluation = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);

      expect(evaluation.mandatoryPassed).toBe(true);
      expect(evaluation.skillScorePercent).toBe(100);
      expect(evaluation.skillMatches[0].ruleSatisfied).toBe(true);
      expect(evaluation.skillMatches[0].scoreContribution).toBe(10);
    });

    it('considers recruiter-finalized custom synonyms during matching even for newly introduced keywords', () => {
      const reqSkills = [
        {
          skillName: 'Generative AI Framework',
          weight: 8,
          matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
          synonyms: ['LangChain', 'LlamaIndex', 'AutoGPT'],
        },
      ];

      // Candidate profile has "LangChain" in previous project
      const candSkills = [
        {
          skillName: 'LangChain',
          category: 'previous_project',
          evidenceStrength: EVIDENCE_STRENGTH.STRONG,
          yearsExperience: 2,
          responsibilityEvidence: ['Integrated LangChain with ChromaDB for enterprise document search.'],
        },
      ];

      const evaluation = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);

      expect(evaluation.mandatoryPassed).toBe(true);
      expect(evaluation.skillMatches[0].ruleSatisfied).toBe(true);
      expect(evaluation.skillMatches[0].scoreContribution).toBeGreaterThanOrEqual(6.8); // 8 * 0.85
    });

    it('awards designation alignment bonus and reflects in matching explanation', () => {
      const requirement = {
        title: 'Java Developer',
        alternateDesignations: ['Java Software Engineer', 'Backend Developer (Java)', 'SDE - Java'],
        minExperienceYears: 3,
        maxExperienceYears: 8,
        location: 'Bengaluru',
        openToRemote: true,
      };

      const candidateWithMatchingAltTitle = {
        fullName: 'Sameera Yasmeen',
        currentTitle: 'Java Software Engineer',
        totalExperienceYears: 5,
        currentCity: 'Bengaluru',
        preferences: {
          targetJobTitles: ['Backend Developer'],
        },
      };

      const reqSkills = [
        {
          skillName: 'Java',
          weight: 10,
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          synonyms: ['Core Java', 'J2EE'],
        },
      ];

      const candSkills = [
        {
          skillName: 'Java',
          category: 'current_project',
          evidenceStrength: EVIDENCE_STRENGTH.STRONG,
          yearsExperience: 4,
          responsibilityEvidence: ['Core development'],
        },
      ];

      const res = MatchingEngine.evaluateCandidateInMemory(
        requirement as any,
        candidateWithMatchingAltTitle as any,
        reqSkills as any,
        candSkills as any
      );

      expect(res.mandatoryPassed).toBe(true);
      expect(res.overallScore).toBeGreaterThanOrEqual(80);
      expect(res.matchingExplanation).toContain('Role Alignment');
      expect(res.matchingExplanation).toContain('Java Software Engineer');
    });
  });
});
