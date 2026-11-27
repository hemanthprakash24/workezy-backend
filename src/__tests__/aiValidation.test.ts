import { describe, it, expect, vi } from 'vitest';
import mongoose from 'mongoose';
import { extractWithRuleBasedEngine } from '../services/ai/ruleBasedFallback.js';
import { GeminiProvider } from '../services/ai/geminiProvider.js';
import { GroqProvider } from '../services/ai/groqProvider.js';
import { AIFactory } from '../services/ai/aiFactory.js';
import { ResumeParserService } from '../services/resumeParser.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { MATCH_RULES, EVIDENCE_STRENGTH } from '../config/constants.js';

describe('Real-World AI Intelligence Engine & Provider Validation Suite', () => {
  // 1. Diverse Real-World Resume Test Set
  const seniorJavaResume = `
    ARUN KUMAR
    Email: arun.java@enterprise.com | Phone: +91 9845012345
    Location: Bengaluru, India | Total Experience: 6.5 Years

    SUMMARY:
    Lead Microservices Architect with 6+ years specializing in Java, Spring Boot, Kafka, and cloud distributed ecosystems.

    CURRENT EXPERIENCE:
    Project 1: Real-Time High-Throughput Payment Switch (2022 - Present, Current Project)
    Company: FinTech Global Core
    Role: Technical Lead / Senior Java Engineer
    Responsibilities:
    - Architected and deployed scalable Java 17 and Spring Boot microservices processing 15,000 TPS.
    - Designed distributed cache clustering using Redis and event stream ingestion using Apache Kafka.
    - Engineered zero-downtime database migrations with PostgreSQL and Spring Data JPA.
    - Mentored team of 8 junior engineers in DDD (Domain-Driven Design).

    PREVIOUS EXPERIENCE:
    Project 2: Legacy B2B Inventory Management Engine (2018 - 2022)
    Company: LogiTech Solutions
    Role: Software Engineer
    Responsibilities:
    - Maintained backend microservices developed in Python and Django.
    - Implemented MySQL reporting queries and automated batch jobs.

    ADDITIONAL / GENERAL SKILLS:
    Docker, Kubernetes, AWS, GraphQL, Terraform, Jenkins
  `;

  const fresherResume = `
    PRIYA SHARMA
    Email: priya.s@student.edu | Phone: +91 9876543210
    Location: Hyderabad, India | Total Experience: 0 Years (Fresh Graduate)

    EDUCATION:
    B.Tech in Computer Science, IIT Hyderabad (2020 - 2024), CGPA: 8.8

    ACADEMIC PROJECTS:
    Project 1: Intelligent Traffic Controller (Jan 2024 - May 2024)
    Role: Student Developer
    Responsibilities:
    - Implemented computer vision vehicle detection using Python and OpenCV.
    - Built a dashboard interface using React and Tailwind CSS.

    TECHNICAL SKILLS:
    Python, C++, Data Structures, Algorithms, React, SQL
  `;

  // 2. Skill Classification & Evidence Strength Benchmarking
  describe('Resume Intelligence: 3-Category Classification Accuracy', () => {
    it('accurately identifies Category 1 (Current Project) skills with Strong evidence', () => {
      const parsed = extractWithRuleBasedEngine(seniorJavaResume);

      expect(parsed.fullName.toUpperCase()).toContain('ARUN');
      expect(parsed.totalExperienceYears).toBeGreaterThanOrEqual(6);

      const javaSkill = parsed.skills.find((s) => s.skillName.toLowerCase() === 'java');
      expect(javaSkill).toBeDefined();
      expect(javaSkill?.category).toBe('current_project');
      expect(javaSkill?.evidenceStrength).toBe(EVIDENCE_STRENGTH.STRONG);
      expect(javaSkill?.responsibilityEvidence.length).toBeGreaterThan(0);
      expect(javaSkill?.responsibilityEvidence[0]).toContain('Spring Boot');

      const springSkill = parsed.skills.find((s) => s.skillName.toLowerCase() === 'spring boot');
      expect(springSkill).toBeDefined();
      expect(springSkill?.category).toBe('current_project');
    });

    it('accurately identifies Category 2 (Previous Project) skills without misclassifying as current', () => {
      const parsed = extractWithRuleBasedEngine(seniorJavaResume);

      const pythonSkill = parsed.skills.find((s) => s.skillName.toLowerCase() === 'python');
      expect(pythonSkill).toBeDefined();
      expect(pythonSkill?.category).toBe('previous_project');
    });

    it('strictly isolates Category 3 (General/Unproven) skills with Weak evidence', () => {
      const parsed = extractWithRuleBasedEngine(seniorJavaResume);

      const k8sSkill = parsed.skills.find((s) => s.skillName.toLowerCase() === 'kubernetes');
      expect(k8sSkill).toBeDefined();
      expect(k8sSkill?.category).toBe('general');
      expect(k8sSkill?.evidenceStrength).toBe(EVIDENCE_STRENGTH.WEAK); // Unproven in projects!
    });

    it('handles fresher resumes with 0 commercial years without false seniority', () => {
      const parsed = extractWithRuleBasedEngine(fresherResume);

      expect(parsed.fullName.toUpperCase()).toContain('PRIYA');
      expect(parsed.totalExperienceYears).toBe(0); // Fresh graduate
      expect(parsed.projects.length).toBeGreaterThanOrEqual(1);
    });
  });

  // 3. AI Provider Resilient JSON Extraction
  describe('AI Provider JSON Sanitization & Conversational Prefix Resilience', () => {
    it('parses JSON cleanly even when Gemini or OpenAI wrap response in markdown code blocks and conversational text', async () => {
      const provider = new GeminiProvider('mock-key');

      // Simulate LLM returning conversational prose with backticks
      const mockRawLLMResponse = `
        Certainly! Here is the extracted structured profile you requested:
        \`\`\`json
        {
          "fullName": "Arun Kumar",
          "totalExperienceYears": 6.5,
          "currentCity": "Bengaluru",
          "projects": [],
          "skills": [
            {
              "skillName": "Java",
              "category": "current_project",
              "evidenceStrength": "strong",
              "yearsExperience": 4
            }
          ]
        }
        \`\`\`
        Let me know if you need any adjustments!
      `;

      vi.spyOn(provider, 'generateText').mockResolvedValue(mockRawLLMResponse);

      const result = await provider.generateJSON<any>('Extract profile');
      expect(result.fullName).toBe('Arun Kumar');
      expect(result.totalExperienceYears).toBe(6.5);
      expect(result.skills[0].skillName).toBe('Java');
      expect(result.skills[0].category).toBe('current_project');
    });

    it('parses JSON cleanly when Groq returns raw JSON array', async () => {
      const provider = new GroqProvider('mock-groq-key');

      const mockArrayResponse = `
        [
          {"skill": "Java", "weight": 10},
          {"skill": "Kafka", "weight": 8}
        ]
      `;
      vi.spyOn(provider, 'generateText').mockResolvedValue(mockArrayResponse);

      const result = await provider.generateJSON<any[]>('Extract skills');
      expect(Array.isArray(result)).toBe(true);
      expect(result.length).toBe(2);
      expect(result[0].skill).toBe('Java');
    });
  });

  // 4. Graceful Fallback Behavior on AI Failure
  describe('Provider Outage & Deterministic Fallback Resilience', () => {
    it('gracefully degrades to deterministic rule engine when AI provider throws network/quota errors', async () => {
      const failingProvider = new GeminiProvider('invalid-key');
      vi.spyOn(failingProvider, 'generateJSON').mockRejectedValue(new Error('Quota exceeded (429 Too Many Requests)'));
      vi.spyOn(AIFactory, 'getProvider').mockResolvedValue(failingProvider);

      const parsed = await ResumeParserService.parseResumeIntelligence(seniorJavaResume);

      expect(parsed).toBeDefined();
      expect(parsed.fullName.toUpperCase()).toContain('ARUN');
      expect(parsed.skills.length).toBeGreaterThan(0);
    });
  });

  // 5. False-Positive & False-Negative Matching Validation
  describe('Deterministic Matching Intelligence False-Positive Prevention', () => {
    it('prevents FALSE-POSITIVE: Rejects candidate who lists skill only in General section when requirement demands Mandatory Project experience', async () => {
      const candidateProfile: any = {
        _id: new mongoose.Types.ObjectId().toString(),
        fullName: 'Dev C',
        totalExperienceYears: 5,
        currentCity: 'Bengaluru',
        preferences: {
          targetJobTitles: ['DevOps Engineer'],
          openToRemote: true,
          expectedSalaryLPA: 15,
          noticePeriodDays: 30,
        },
      };

      const requirement: any = {
        _id: new mongoose.Types.ObjectId().toString(),
        title: 'DevOps Platform Lead',
        minExperienceYears: 3,
        maxExperienceYears: 6,
        openToRemote: true,
        maxSalaryLPA: 20,
        noticePeriodDaysMax: 45,
      };

      const reqSkills: any = [
        {
          skillName: 'Docker',
          normalizedSkillName: 'docker',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, // Mandatory in current project!
          minYearsExperience: 2,
          weight: 10,
        },
      ];

      vi.spyOn(CandidateSkill, 'find').mockReturnValue({
        lean: vi.fn().mockResolvedValue([
          {
            candidateId: candidateProfile._id,
            skillName: 'Docker',
            normalizedSkillName: 'docker',
            category: 'general', // Weak evidence in general section!
            evidenceStrength: EVIDENCE_STRENGTH.WEAK,
            yearsExperience: 1,
            responsibilityEvidence: [],
          },
        ]),
      } as any);

      vi.spyOn(CandidateProject, 'find').mockReturnValue({
        lean: vi.fn().mockResolvedValue([]),
      } as any);

      const match = await MatchingEngine.evaluateCandidate(requirement, candidateProfile, reqSkills);

      // Section 8.4: Unproven general skill must NEVER satisfy mandatory project rule
      expect(match.mandatoryPassed).toBe(false);
      expect(match.overallScore).toBeLessThan(50);
      expect(match.scoreCategory).toBe('below_50');
      expect(match.matchingExplanation).toContain('Mandatory current project experience required');
    });
  });
});
