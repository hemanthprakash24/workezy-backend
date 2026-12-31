import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { BillingService } from '../services/billingService.js';
import { extractWithRuleBasedEngine } from '../services/ai/ruleBasedFallback.js';
import { SYSTEM_DEFAULTS, MATCH_RULES, EVIDENCE_STRENGTH } from '../config/constants.js';

describe('Workessy End-to-End Acceptance Verification (Section 15 Master Blueprint)', () => {
  // 1. Candidate Intelligence & 3 Skill Categories Test
  describe('Candidate Journey & Resume Intelligence', () => {
    it('accurately parses resume text into 3 distinct skill categories with evidence strength', () => {
      const sampleResume = `
      Arun Kumar
      Email: arun.lead@example.com
      Phone: +91 9876543210
      Location: Bengaluru, Karnataka
      Total Experience: 5.5 years

      PROFESSIONAL SUMMARY:
      Senior Software Engineer with 5+ years of experience in Java, Spring Boot, Microservices, and cloud architectures.

      WORK EXPERIENCE:
      Project 1: Global Digital Payment Platform (Present - Current Project)
      Client: Standard Bank
      Role: Senior Java Developer (2022 - Present)
      • Designed and developed resilient Java 17 and Spring Boot microservices handling high TPS.
      • Implemented distributed caching using Redis and event-driven architectures with Kafka.
      • Optimized PostgreSQL queries and database persistence layers.

      Project 2: Legacy Retail Order Engine
      Client: RetailCorp
      Role: Software Engineer (2019 - 2022)
      • Built REST APIs using Python and Django.
      • Maintained relational databases and SQL reporting scripts.

      ADDITIONAL SKILLS:
      Docker, Kubernetes, AWS, GraphQL
      `;

      const parsed = extractWithRuleBasedEngine(sampleResume);

      expect(parsed.fullName).toContain('Arun');
      expect(parsed.email).toBe('arun.lead@example.com');
      expect(parsed.totalExperienceYears).toBeGreaterThanOrEqual(5);
      expect(parsed.projects.length).toBeGreaterThanOrEqual(2);

      // Verify Category 1: Current Project Skills (Java, Spring Boot)
      const javaSkill = parsed.skills.find((s) => s.skillName.toLowerCase() === 'java');
      expect(javaSkill).toBeDefined();
      expect(javaSkill?.category).toBe('current_project');
      expect(javaSkill?.evidenceStrength).toBe('strong');
      expect(javaSkill?.responsibilityEvidence.length).toBeGreaterThan(0);

      // Verify Category 2: Previous Project Skills (Python)
      const pythonSkill = parsed.skills.find((s) => s.skillName.toLowerCase() === 'python');
      expect(pythonSkill).toBeDefined();
      expect(pythonSkill?.category).toBe('previous_project');

      // Verify Category 3: General Skills (AWS, Docker)
      const awsSkill = parsed.skills.find((s) => s.skillName.toLowerCase() === 'aws');
      expect(awsSkill).toBeDefined();
      expect(awsSkill?.category).toBe('general');
      expect(awsSkill?.evidenceStrength).toBe('weak'); // General skills must never count as confirmed project experience!
    });
  });

  // 2. Project-to-Requirement Intelligence Matching Rules
  describe('Project-to-Requirement Matching & Mandatory Compliance', () => {
    it('disqualifies candidate when recruiter marks Java as Mandatory in Current Project, but candidate only has it in previous project', async () => {
      const mockRequirement: any = {
        _id: 'req_java_strict',
        title: 'Core Java Lead',
        minExperienceYears: 4,
        maxExperienceYears: 8,
        location: 'Bengaluru',
        openToRemote: true,
      };

      const mockCandidate: any = {
        _id: 'cand_prev_java',
        fullName: 'Dev B',
        totalExperienceYears: 6,
        currentCity: 'Bengaluru',
        preferences: { targetLocations: ['Bengaluru'] },
      };

      const reqSkills: any = [
        {
          skillName: 'Java',
          normalizedSkillName: 'java',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, // Mandatory Current Project!
          weight: 10,
        },
      ];

      const { CandidateSkill } = await import('../models/CandidateSkill.js');
      const { CandidateProject } = await import('../models/CandidateProject.js');

      CandidateSkill.find = (() => ({
        lean: () => Promise.resolve([
          {
            skillName: 'Java',
            normalizedSkillName: 'java',
            category: 'previous_project', // Failed current project requirement!
            evidenceStrength: EVIDENCE_STRENGTH.STRONG,
            yearsExperience: 3,
            responsibilityEvidence: ['Legacy Java development.'],
          },
        ]),
      })) as any;

      CandidateProject.find = (() => ({
        lean: () => Promise.resolve([]),
      })) as any;

      const evalResult = await MatchingEngine.evaluateCandidate(mockRequirement, mockCandidate, reqSkills);

      expect(evalResult.mandatoryPassed).toBe(false);
      expect(evalResult.overallScore).toBeLessThan(50);
      expect(evalResult.scoreCategory).toBe('below_50');
      expect(evalResult.matchingExplanation).toContain('Mandatory current project experience required');
    });

    it('rejects candidate when skill appears only in General section with Weak evidence for a mandatory project requirement', async () => {
      const mockRequirement: any = {
        _id: 'req_k8s_mand',
        title: 'Cloud Platform Engineer',
        minExperienceYears: 3,
        maxExperienceYears: 6,
        location: 'Bengaluru',
        openToRemote: true,
      };

      const mockCandidate: any = {
        _id: 'cand_general_only',
        fullName: 'Dev General',
        totalExperienceYears: 4,
        currentCity: 'Bengaluru',
      };

      const reqSkills: any = [
        {
          skillName: 'Java',
          normalizedSkillName: 'java',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
          weight: 10,
        },
      ];

      const { CandidateSkill } = await import('../models/CandidateSkill.js');
      const { CandidateProject } = await import('../models/CandidateProject.js');

      CandidateSkill.find = (() => ({
        lean: () => Promise.resolve([
          {
            skillName: 'Java',
            normalizedSkillName: 'java',
            category: 'general', // Weak evidence from general list!
            evidenceStrength: EVIDENCE_STRENGTH.WEAK,
            yearsExperience: 1,
            responsibilityEvidence: [],
          },
        ]),
      })) as any;

      CandidateProject.find = (() => ({ lean: () => Promise.resolve([]) })) as any;

      const evalResult = await MatchingEngine.evaluateCandidate(mockRequirement, mockCandidate, reqSkills);

      expect(evalResult.mandatoryPassed).toBe(false);
      expect(evalResult.overallScore).toBeLessThan(50);
      expect(evalResult.skillMatches[0].ruleSatisfied).toBe(false);
    });
  });

  // 3. Commercial Rules & Slot Abuse Prevention
  describe('Commercial Rules & Requirement Slot Lifecycle', () => {
    it('calculates GST with exact rupee breakdown for all commercial offerings', () => {
      const slotBill = BillingService.calculateGST(2500, 18);
      expect(slotBill.basePriceRupees).toBe(2500);
      expect(slotBill.gstAmountRupees).toBe(450);
      expect(slotBill.totalAmountRupees).toBe(2950);

      const pkg30Bill = BillingService.calculateGST(999, 18);
      expect(pkg30Bill.basePriceRupees).toBe(999);
      expect(pkg30Bill.gstAmountRupees).toBe(179.82);
      expect(pkg30Bill.totalAmountRupees).toBe(1178.82);

      const jobAssistBill = BillingService.calculateGST(200, 18);
      expect(jobAssistBill.basePriceRupees).toBe(200);
      expect(jobAssistBill.gstAmountRupees).toBe(36);
      expect(jobAssistBill.totalAmountRupees).toBe(236);
    });
  });

  // 4. API Endpoints Health Check
  describe('API System Endpoints', () => {
    it('returns healthy status on /api/health', async () => {
      const res = await request(app).get('/api/health');
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('healthy');
      expect(res.body.platform).toBe('Workezzy | HireSmart, AI Boardroom & Cyber THaD');
    });
  });
});
