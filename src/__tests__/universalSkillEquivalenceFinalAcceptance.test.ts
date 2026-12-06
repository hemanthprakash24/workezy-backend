import { describe, it, expect } from 'vitest';
import { SkillKnowledgeService } from '../services/skillKnowledgeService.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { MATCH_RULES, EVIDENCE_STRENGTH } from '../config/constants.js';

describe('Universal Skill Equivalence Safety & Acceptance Suite (All 11 Domains)', () => {
  // =========================================================================
  // 1. EXACT SYNONYMS VERSUS TECHNICAL EVIDENCE VERSUS RELATED TECHNOLOGIES
  // =========================================================================
  describe('1. Exact Synonyms vs Technical Evidence vs Related Technologies', () => {
    it('treats exact canonical name and spacing variants as exact synonyms (Blue Prism / BluePrism)', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'BluePrism')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'Blue Prism RPA')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'Blue-Prism')).toBe(true);
    });

    it('identifies sub-components and tools as technical evidence, NOT exact synonyms', () => {
      // Sub-components must NOT be exact synonyms
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'Blue Prism Control Room')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'Blue Prism Process Studio')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'Blue Prism Object Studio')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'Blue Prism ROM')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'Blue Prism Work Queues')).toBe(false);

      // But they MUST be identified as technical evidence
      expect(SkillKnowledgeService.isTechnicalEvidence('Blue Prism Control Room', 'Blue Prism')).toBe(true);
      expect(SkillKnowledgeService.isTechnicalEvidence('Process Studio', 'Blue Prism')).toBe(true);
      expect(SkillKnowledgeService.isTechnicalEvidence('Object Studio', 'Blue Prism')).toBe(true);
      expect(SkillKnowledgeService.isTechnicalEvidence('Blue Prism ROM', 'Blue Prism')).toBe(true);
    });

    it('identifies related categories as related technologies, NOT exact synonyms', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'Robotic Process Automation')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'RPA')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'Intelligent Automation')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'UiPath')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'Automation Anywhere')).toBe(false);

      expect(SkillKnowledgeService.isRelatedTechnology('Blue Prism', 'Robotic Process Automation')).toBe(true);
      expect(SkillKnowledgeService.isRelatedTechnology('Blue Prism', 'UiPath')).toBe(true);
    });
  });

  // =========================================================================
  // 2. TYPO CORRECTION (CONFIDENCE SUGGESTIONS, NOT SILENT SYNONYMS)
  // =========================================================================
  describe('2. Typo Correction & Safeguards', () => {
    it('does NOT silently treat typos as canonical synonyms in resolveCanonicalSkill', () => {
      // Typos must return null from resolveCanonicalSkill so they are not silently added
      expect(SkillKnowledgeService.resolveCanonicalSkill('Blue Prisim')).toBeNull();
      expect(SkillKnowledgeService.resolveCanonicalSkill('DyanmoDB')).toBeNull();
      expect(SkillKnowledgeService.resolveCanonicalSkill('Kuberenetes')).toBeNull();
    });

    it('generates high-confidence correction suggestions for recruiter confirmation', () => {
      const bpSuggestion = SkillKnowledgeService.suggestTypoCorrection('Blue Prisim');
      expect(bpSuggestion).not.toBeNull();
      expect(bpSuggestion?.canonicalSkill.canonicalName).toBe('Blue Prism');
      expect(bpSuggestion?.confidence).toBeGreaterThanOrEqual(0.9);
      expect(bpSuggestion?.message).toContain('Blue Prism');

      const dynamoSuggestion = SkillKnowledgeService.suggestTypoCorrection('DyanmoDB');
      expect(dynamoSuggestion).not.toBeNull();
      expect(dynamoSuggestion?.canonicalSkill.canonicalName).toBe('Amazon DynamoDB');
      expect(dynamoSuggestion?.confidence).toBeGreaterThanOrEqual(0.9);

      const k8sSuggestion = SkillKnowledgeService.suggestTypoCorrection('Kuberenetes');
      expect(k8sSuggestion).not.toBeNull();
      expect(k8sSuggestion?.canonicalSkill.canonicalName).toBe('Kubernetes');
      expect(k8sSuggestion?.confidence).toBeGreaterThanOrEqual(0.9);
    });

    it('areSkillsEquivalent returns false for unconfirmed typos', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'Blue Prisim')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon DynamoDB', 'DyanmoDB')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Kubernetes', 'Kuberenetes')).toBe(false);
    });
  });

  // =========================================================================
  // 3. AMBIGUOUS ABBREVIATIONS & CONTEXT-AWARE NORMALIZATION
  // =========================================================================
  describe('3. Ambiguous Abbreviations (JS, CI/CD, VPN, IAM, RPA, SRE)', () => {
    it('normalizes JS to JavaScript in IT/Software or programming context', () => {
      const resolvedIT = SkillKnowledgeService.resolveCanonicalSkill('JS', { domain: 'it_software' });
      expect(resolvedIT?.canonicalName).toBe('JavaScript');

      const resolvedContext = SkillKnowledgeService.resolveCanonicalSkill('JS', { text: 'Senior Frontend React Developer with JS skills' });
      expect(resolvedContext?.canonicalName).toBe('JavaScript');
    });

    it('prevents ambiguous JS from mapping to JavaScript in non-IT domains without software context', () => {
      const resolvedFinance = SkillKnowledgeService.resolveCanonicalSkill('JS', { domain: 'finance_accounting' });
      expect(resolvedFinance).toBeNull();

      const resolvedHealthcare = SkillKnowledgeService.resolveCanonicalSkill('JS', { domain: 'healthcare_lifesciences' });
      expect(resolvedHealthcare).toBeNull();
    });

    it('normalizes CI/CD to Continuous Integration / Continuous Delivery without equating to Jenkins or GitLab CI', () => {
      const cicd = SkillKnowledgeService.resolveCanonicalSkill('CI/CD');
      expect(cicd?.canonicalName).toBe('CI/CD');

      expect(SkillKnowledgeService.areSkillsEquivalent('CI/CD', 'Jenkins')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('CI/CD', 'GitLab CI')).toBe(false);
      expect(SkillKnowledgeService.isRelatedTechnology('CI/CD', 'Jenkins')).toBe(true);
    });

    it('distinguishes generic VPN from AWS VPN', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('VPN', 'AWS VPN')).toBe(false);
      expect(SkillKnowledgeService.isRelatedTechnology('VPN', 'AWS VPN')).toBe(true);
    });

    it('distinguishes generic cybersecurity IAM from AWS IAM', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS IAM', 'Identity and Access Management')).toBe(false);

      const awsIam = SkillKnowledgeService.resolveCanonicalSkill('IAM', { domain: 'cloud_devops', text: 'AWS Cloud EC2 S3' });
      expect(awsIam?.id).toBe('aws-iam');

      const cyberIam = SkillKnowledgeService.resolveCanonicalSkill('IAM', { domain: 'cybersecurity', text: 'Okta SSO Active Directory' });
      expect(cyberIam?.id).toBe('iam');
    });

    it('distinguishes category RPA from specific implementation tools (Blue Prism, UiPath)', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('RPA', 'Blue Prism')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('RPA', 'UiPath')).toBe(false);
      expect(SkillKnowledgeService.isRelatedTechnology('RPA', 'Blue Prism')).toBe(true);
    });

    it('distinguishes SRE from DevOps by default without recruiter approval', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('SRE', 'DevOps')).toBe(false);
      expect(SkillKnowledgeService.isRelatedTechnology('SRE', 'DevOps')).toBe(true);
    });
  });

  // =========================================================================
  // 4. ROLE AND SKILL DISTINCTION
  // =========================================================================
  describe('4. Role and Skill Distinction', () => {
    it('does NOT treat "Blue Prism Developer" as an exact synonym for skill "Blue Prism"', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'Blue Prism Developer')).toBe(false);
      expect(SkillKnowledgeService.isAssociatedRole('Blue Prism Developer', 'Blue Prism')).toBe(true);
    });

    it('does NOT treat "Java Developer" as an exact synonym for skill "Java"', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Java', 'Java Developer')).toBe(false);
      expect(SkillKnowledgeService.isAssociatedRole('Java Developer', 'Java')).toBe(true);
    });

    it('does NOT treat "JavaScript Developer" as an exact synonym for skill "JavaScript"', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('JavaScript', 'JavaScript Developer')).toBe(false);
      expect(SkillKnowledgeService.isAssociatedRole('JavaScript Developer', 'JavaScript')).toBe(true);
    });

    it('does NOT treat "Site Reliability Engineer" as an exact synonym for skill "Site Reliability Engineering"', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Site Reliability Engineering', 'Site Reliability Engineer')).toBe(false);
      expect(SkillKnowledgeService.isAssociatedRole('Site Reliability Engineer', 'Site Reliability Engineering')).toBe(true);
    });
  });

  // =========================================================================
  // 5. UNIVERSAL 11 DOMAIN VALIDATION
  // =========================================================================
  describe('5. Universal Domain Validation across all 11 Domains', () => {
    it('1. it_software: exact synonyms and technical evidence', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Core Java', 'Java')).toBe(true);
      expect(SkillKnowledgeService.isTechnicalEvidence('JVM', 'Java')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Java', 'JavaScript')).toBe(false);
    });

    it('2. cloud_devops: exact synonyms and multi-cloud barrier', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS', 'Amazon Web Services')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS Cloud Architecture', 'Microsoft Azure')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon ECS', 'Amazon EKS')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon RDS', 'Amazon DynamoDB')).toBe(false);
    });

    it('3. data_ai: exact synonyms and non-equivalent frameworks', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('NLP', 'Natural Language Processing')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('GenAI', 'Generative AI')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('OpenAI APIs', 'Large Language Models')).toBe(false);
    });

    it('4. cybersecurity: exact synonyms and technical evidence', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('VAPT', 'Penetration Testing')).toBe(true);
      expect(SkillKnowledgeService.isTechnicalEvidence('Metasploit', 'Penetration Testing')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('SIEM', 'Penetration Testing')).toBe(false);
    });

    it('5. hr_recruitment: exact synonyms and distinct disciplines', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Recruitment', 'Talent Acquisition')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('ATS', 'Applicant Tracking System')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Talent Acquisition', 'Human Resource Management')).toBe(false);
    });

    it('6. sales_marketing: exact synonyms and non-equivalent channels', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('SEO', 'Search Engine Optimization')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('CRM', 'Customer Relationship Management')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Search Engine Optimization', 'Search Engine Marketing')).toBe(false);
    });

    it('7. finance_accounting: exact synonyms and distinct standards', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('FP&A', 'Financial Planning and Analysis')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('US GAAP', 'Generally Accepted Accounting Principles')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('QuickBooks', 'Generally Accepted Accounting Principles')).toBe(false);
    });

    it('8. healthcare_lifesciences: exact synonyms and distinct domains', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('EMR', 'Electronic Health Records')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('EHR', 'Electronic Health Records')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Electronic Health Records', 'HIPAA Compliance')).toBe(false);
    });

    it('9. engineering_manufacturing: exact synonyms and distinct CAD tools', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Autodesk AutoCAD', 'AutoCAD')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('SolidWorks', 'AutoCAD')).toBe(false);
    });

    it('10. operations_supplychain: exact synonyms and distinct disciplines', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('SCM', 'Supply Chain Management')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('ERP', 'Enterprise Resource Planning')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Supply Chain Management', 'Enterprise Resource Planning')).toBe(false);
    });

    it('11. general_professional: exact synonyms and distinct methodologies', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Project Management', 'Project Management Professional')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('QA', 'Quality Assurance')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Quality Assurance', 'Project Management')).toBe(false);
    });
  });

  // =========================================================================
  // 6. CANDIDATE MATCHING ENGINE VERIFICATION
  // =========================================================================
  describe('6. Candidate Matching Engine Safeguards', () => {
    const sampleRequirement: any = {
      _id: 'req_safety_audit',
      title: 'Senior Automation Engineer',
      minExperienceYears: 4,
      maxExperienceYears: 8,
      location: 'Bengaluru',
      openToRemote: true,
    };

    it('awards full credit when candidate has EXACT SYNONYM', async () => {
      const candidate: any = {
        _id: 'cand_exact',
        fullName: 'Exact Match Candidate',
        totalExperienceYears: 5,
        currentCity: 'Bengaluru',
        preferences: { targetLocations: ['Bengaluru'] },
      };

      const reqSkills: any = [
        {
          skillName: 'Blue Prism',
          normalizedSkillName: 'blue prism',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 10,
        },
      ];

      const mockCandSkills = [
        {
          skillName: 'BluePrism', // Exact spacing variant
          normalizedSkillName: 'blueprism',
          category: 'current_project',
          evidenceStrength: EVIDENCE_STRENGTH.STRONG,
          yearsExperience: 4,
          responsibilityEvidence: ['Designed and deployed BluePrism robots in enterprise production.'],
        },
      ];

      const { CandidateSkill } = await import('../models/CandidateSkill.js');
      const { CandidateProject } = await import('../models/CandidateProject.js');

      CandidateSkill.find = (() => ({ lean: () => Promise.resolve(mockCandSkills) })) as any;
      CandidateProject.find = (() => ({ lean: () => Promise.resolve([]) })) as any;

      const result = await MatchingEngine.evaluateCandidate(sampleRequirement, candidate, reqSkills);

      expect(result.mandatoryPassed).toBe(true);
      expect(result.skillMatches[0].ruleSatisfied).toBe(true);
      expect(result.skillMatches[0].scoreContribution).toBe(10); // 10 * 1.0 = 10
      expect(result.skillMatches[0].reason.toLowerCase()).toContain('strong');
    });

    it('FAILS mandatory gate by default when candidate ONLY has TECHNICAL EVIDENCE (partial score awarded, mandatoryPassed: false)', async () => {
      const candidate: any = {
        _id: 'cand_tech_evidence_default',
        fullName: 'Component Evidence Candidate Default',
        totalExperienceYears: 5,
        currentCity: 'Bengaluru',
        preferences: { targetLocations: ['Bengaluru'] },
      };

      const reqSkills: any = [
        {
          skillName: 'Blue Prism',
          normalizedSkillName: 'blue prism',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 10,
          allowTechnicalEvidenceToSatisfyMandatory: false, // Default is false
        },
      ];

      // Candidate does NOT list "Blue Prism" as a skill, but has "Blue Prism Control Room"
      const mockCandSkills = [
        {
          skillName: 'Blue Prism Control Room',
          normalizedSkillName: 'blue prism control room',
          category: 'current_project',
          evidenceStrength: EVIDENCE_STRENGTH.STRONG,
          yearsExperience: 3,
          responsibilityEvidence: ['Monitored bot schedules in Blue Prism Control Room.'],
        },
      ];

      const { CandidateSkill } = await import('../models/CandidateSkill.js');
      const { CandidateProject } = await import('../models/CandidateProject.js');

      CandidateSkill.find = (() => ({ lean: () => Promise.resolve(mockCandSkills) })) as any;
      CandidateProject.find = (() => ({ lean: () => Promise.resolve([]) })) as any;

      const result = await MatchingEngine.evaluateCandidate(sampleRequirement, candidate, reqSkills);

      // By default: mandatory MUST FAIL, but partial score contribution IS awarded
      expect(result.mandatoryPassed).toBe(false);
      expect(result.skillMatches[0].ruleSatisfied).toBe(false);
      expect(result.skillMatches[0].scoreContribution).toBe(8); // Capped at partial evidence credit (80% = 8)
      expect(result.skillMatches[0].reason).toContain('technical component evidence');
      expect(result.skillMatches[0].reason).toContain('not configured to satisfy this mandatory gate');
    });

    it('PASSES mandatory gate when candidate has TECHNICAL EVIDENCE and allowTechnicalEvidenceToSatisfyMandatory is explicitly true', async () => {
      const candidate: any = {
        _id: 'cand_tech_evidence_enabled',
        fullName: 'Component Evidence Candidate Enabled',
        totalExperienceYears: 5,
        currentCity: 'Bengaluru',
        preferences: { targetLocations: ['Bengaluru'] },
      };

      const reqSkills: any = [
        {
          skillName: 'Blue Prism',
          normalizedSkillName: 'blue prism',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 10,
          allowTechnicalEvidenceToSatisfyMandatory: true, // Recruiter explicitly enabled!
        },
      ];

      const mockCandSkills = [
        {
          skillName: 'Blue Prism Control Room',
          normalizedSkillName: 'blue prism control room',
          category: 'current_project',
          evidenceStrength: EVIDENCE_STRENGTH.STRONG,
          yearsExperience: 3,
          responsibilityEvidence: ['Monitored bot schedules in Blue Prism Control Room.'],
        },
      ];

      const { CandidateSkill } = await import('../models/CandidateSkill.js');
      const { CandidateProject } = await import('../models/CandidateProject.js');

      CandidateSkill.find = (() => ({ lean: () => Promise.resolve(mockCandSkills) })) as any;
      CandidateProject.find = (() => ({ lean: () => Promise.resolve([]) })) as any;

      const result = await MatchingEngine.evaluateCandidate(sampleRequirement, candidate, reqSkills);

      // When explicitly enabled: mandatory passes with partial evidence credit
      expect(result.mandatoryPassed).toBe(true);
      expect(result.skillMatches[0].ruleSatisfied).toBe(true);
      expect(result.skillMatches[0].scoreContribution).toBe(8); // Capped at partial evidence credit (80% = 8)
      expect(result.skillMatches[0].reason).toContain('technical component evidence');
    });

    it('FAILS mandatory requirement when candidate ONLY has RELATED TECHNOLOGY without recruiter approval', async () => {
      const candidate: any = {
        _id: 'cand_related_only',
        fullName: 'Related Tech Candidate',
        totalExperienceYears: 5,
        currentCity: 'Bengaluru',
        preferences: { targetLocations: ['Bengaluru'] },
      };

      const reqSkills: any = [
        {
          skillName: 'Blue Prism',
          normalizedSkillName: 'blue prism',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 10,
          acceptableAlternatives: [], // Recruiter did NOT approve alternatives
        },
      ];

      // Candidate has UiPath (related technology) instead of Blue Prism
      const mockCandSkills = [
        {
          skillName: 'UiPath',
          normalizedSkillName: 'uipath',
          category: 'current_project',
          evidenceStrength: EVIDENCE_STRENGTH.STRONG,
          yearsExperience: 4,
          responsibilityEvidence: ['Built UiPath automation bots.'],
        },
      ];

      const { CandidateSkill } = await import('../models/CandidateSkill.js');
      const { CandidateProject } = await import('../models/CandidateProject.js');

      CandidateSkill.find = (() => ({ lean: () => Promise.resolve(mockCandSkills) })) as any;
      CandidateProject.find = (() => ({ lean: () => Promise.resolve([]) })) as any;

      const result = await MatchingEngine.evaluateCandidate(sampleRequirement, candidate, reqSkills);

      expect(result.mandatoryPassed).toBe(false);
      expect(result.skillMatches[0].ruleSatisfied).toBe(false);
      expect(result.skillMatches[0].scoreContribution).toBe(0);
      expect(result.skillMatches[0].reason).toContain('related technology');
    });

    it('PASSES when candidate has RELATED TECHNOLOGY that was EXPLICITLY APPROVED as an OR-alternative', async () => {
      const candidate: any = {
        _id: 'cand_approved_alt',
        fullName: 'Approved Alt Candidate',
        totalExperienceYears: 5,
        currentCity: 'Bengaluru',
        preferences: { targetLocations: ['Bengaluru'] },
      };

      const reqSkills: any = [
        {
          skillName: 'Blue Prism',
          normalizedSkillName: 'blue prism',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 10,
          acceptableAlternatives: ['UiPath'], // Recruiter explicitly approved UiPath as alternative!
        },
      ];

      const mockCandSkills = [
        {
          skillName: 'UiPath',
          normalizedSkillName: 'uipath',
          category: 'current_project',
          evidenceStrength: EVIDENCE_STRENGTH.STRONG,
          yearsExperience: 4,
          responsibilityEvidence: ['Built UiPath enterprise automation bots.'],
        },
      ];

      const { CandidateSkill } = await import('../models/CandidateSkill.js');
      const { CandidateProject } = await import('../models/CandidateProject.js');

      CandidateSkill.find = (() => ({ lean: () => Promise.resolve(mockCandSkills) })) as any;
      CandidateProject.find = (() => ({ lean: () => Promise.resolve([]) })) as any;

      const result = await MatchingEngine.evaluateCandidate(sampleRequirement, candidate, reqSkills);

      expect(result.mandatoryPassed).toBe(true);
      expect(result.skillMatches[0].ruleSatisfied).toBe(true);
      expect(result.skillMatches[0].reason).toContain('matched acceptable OR-alternative');
    });

    it('NEVER fails candidate mandatoryPassed when PREFERRED skill is completely missing', async () => {
      const candidate: any = {
        _id: 'cand_pref_missing',
        fullName: 'Missing Preferred Skill Candidate',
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
        {
          skillName: 'Docker',
          normalizedSkillName: 'docker',
          matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, // PREFERRED ONLY
          weight: 5,
        },
      ];

      const mockCandSkills = [
        {
          skillName: 'Java',
          normalizedSkillName: 'java',
          category: 'current_project',
          evidenceStrength: EVIDENCE_STRENGTH.STRONG,
          yearsExperience: 4,
          responsibilityEvidence: ['Core Java microservices.'],
        },
      ];

      const { CandidateSkill } = await import('../models/CandidateSkill.js');
      const { CandidateProject } = await import('../models/CandidateProject.js');

      CandidateSkill.find = (() => ({ lean: () => Promise.resolve(mockCandSkills) })) as any;
      CandidateProject.find = (() => ({ lean: () => Promise.resolve([]) })) as any;

      const result = await MatchingEngine.evaluateCandidate(sampleRequirement, candidate, reqSkills);

      // Mandatory must pass despite missing preferred skill
      expect(result.mandatoryPassed).toBe(true);
      expect(result.skillMatches[1].ruleSatisfied).toBe(false);
      expect(result.skillMatches[1].scoreContribution).toBe(0);
    });

    it('SEPARATES current-project and previous-project evidence strictly', async () => {
      const candidate: any = {
        _id: 'cand_prev_only',
        fullName: 'Previous Only Candidate',
        totalExperienceYears: 5,
        currentCity: 'Bengaluru',
        preferences: { targetLocations: ['Bengaluru'] },
      };

      const reqSkills: any = [
        {
          skillName: 'Java',
          normalizedSkillName: 'java',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, // Requires CURRENT project
          weight: 10,
        },
      ];

      const mockCandSkills = [
        {
          skillName: 'Java',
          normalizedSkillName: 'java',
          category: 'previous_project', // ONLY in previous project
          evidenceStrength: EVIDENCE_STRENGTH.STRONG,
          yearsExperience: 3,
          responsibilityEvidence: ['Java services in previous company.'],
        },
      ];

      const { CandidateSkill } = await import('../models/CandidateSkill.js');
      const { CandidateProject } = await import('../models/CandidateProject.js');

      CandidateSkill.find = (() => ({ lean: () => Promise.resolve(mockCandSkills) })) as any;
      CandidateProject.find = (() => ({ lean: () => Promise.resolve([]) })) as any;

      const result = await MatchingEngine.evaluateCandidate(sampleRequirement, candidate, reqSkills);

      expect(result.mandatoryPassed).toBe(false);
      expect(result.skillMatches[0].reason).toContain('Mandatory current project experience required, but candidate only demonstrated this in previous projects');
    });

    it('retains backward-compatibility for published requirements with unconfigured setting (defaults to false)', async () => {
      // Legacy published requirement without allowTechnicalEvidenceToSatisfyMandatory field
      const legacyRequirement: any = {
        _id: 'legacy_req_123',
        title: 'RPA Developer',
        minExperienceYears: 2,
        maxExperienceYears: 5,
        location: 'Bengaluru',
        openToRemote: false,
        // Notice: allowTechnicalEvidenceToSatisfyMandatory is undefined
      };

      const legacyReqSkills: any = [
        {
          skillName: 'Blue Prism',
          normalizedSkillName: 'blue prism',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 10,
          // Notice: allowTechnicalEvidenceToSatisfyMandatory is undefined
        },
      ];

      const mockCandSkills = [
        {
          skillName: 'Blue Prism Process Studio',
          normalizedSkillName: 'blue prism process studio',
          category: 'current_project',
          evidenceStrength: EVIDENCE_STRENGTH.STRONG,
          yearsExperience: 2,
          responsibilityEvidence: ['Built process workflows in Blue Prism Process Studio.'],
        },
      ];

      const { CandidateSkill } = await import('../models/CandidateSkill.js');
      const { CandidateProject } = await import('../models/CandidateProject.js');

      CandidateSkill.find = (() => ({ lean: () => Promise.resolve(mockCandSkills) })) as any;
      CandidateProject.find = (() => ({ lean: () => Promise.resolve([]) })) as any;

      const result = await MatchingEngine.evaluateCandidate(legacyRequirement, { _id: 'c1' } as any, legacyReqSkills);

      // Backward-compatible: defaults to false, so mandatory requirement fails
      expect(result.mandatoryPassed).toBe(false);
      expect(result.skillMatches[0].ruleSatisfied).toBe(false);
      expect(result.skillMatches[0].scoreContribution).toBe(8); // still awards partial score
    });
  });
});
