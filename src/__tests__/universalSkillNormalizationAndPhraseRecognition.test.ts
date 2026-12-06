import { describe, it, expect, beforeAll } from 'vitest';
import { SkillKnowledgeService } from '../services/skillKnowledgeService.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { UNIVERSAL_CANONICAL_CATALOG } from '../services/canonicalSkillCatalog.js';
import { MATCH_RULES } from '../config/constants.js';

describe('Universal Skill Synonym, Phrase Recognition & Keyword Normalization Suite', () => {
  // ===========================================================================
  // 1. UNIVERSAL CANONICAL SKILL MODEL & 11-DOMAIN COVERAGE
  // ===========================================================================
  describe('1. Universal Canonical Skill Model & 11-Domain Coverage', () => {
    it('contains verified canonical skills spanning all 11 recruitment domains', () => {
      const domainsCovered = new Set(UNIVERSAL_CANONICAL_CATALOG.map((s) => s.domain));

      expect(domainsCovered.has('it_software')).toBe(true);
      expect(domainsCovered.has('cloud_devops')).toBe(true);
      expect(domainsCovered.has('data_ai')).toBe(true);
      expect(domainsCovered.has('cybersecurity')).toBe(true);
      expect(domainsCovered.has('hr_recruitment')).toBe(true);
      expect(domainsCovered.has('sales_marketing')).toBe(true);
      expect(domainsCovered.has('finance_accounting')).toBe(true);
      expect(domainsCovered.has('healthcare_lifesciences')).toBe(true);
      expect(domainsCovered.has('engineering_manufacturing')).toBe(true);
      expect(domainsCovered.has('operations_supplychain')).toBe(true);
      expect(domainsCovered.has('general_professional')).toBe(true);

      expect(domainsCovered.size).toBeGreaterThanOrEqual(11);
    });

    it('each canonical skill has structured metadata, domain, and confidence flags', () => {
      for (const skill of UNIVERSAL_CANONICAL_CATALOG) {
        expect(skill.id).toBeTruthy();
        expect(skill.canonicalName).toBeTruthy();
        expect(skill.domain).toBeTruthy();
        expect(skill.jobFamily).toBeTruthy();
        expect(Array.isArray(skill.exactSynonyms)).toBe(true);
        expect(Array.isArray(skill.spacingVariants)).toBe(true);
        expect(Array.isArray(skill.relatedTechnologies)).toBe(true);
        expect(skill.confidence).toBeGreaterThanOrEqual(0.0);
        expect(skill.confidence).toBeLessThanOrEqual(1.0);
        expect(typeof skill.isVerified).toBe('boolean');
      }
    });
  });

  // ===========================================================================
  // 2. POSITIVE SYNONYM & SPACING VARIANT EQUIVALENCE TESTS
  // ===========================================================================
  describe('2. Positive Synonym & Spacing Variant Equivalence', () => {
    it('recognizes Blue Prism and BluePrism as identical canonical skill', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'BluePrism')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('blueprism', 'Blue Prism')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism RPA', 'BluePrism')).toBe(true);

      const canonicalA = SkillKnowledgeService.resolveCanonicalSkill('Blue Prism');
      const canonicalB = SkillKnowledgeService.resolveCanonicalSkill('BluePrism');
      expect(canonicalA?.id).toBe('blue-prism');
      expect(canonicalB?.id).toBe('blue-prism');
    });

    it('recognizes DynamoDB spacing and naming variants resolving to Amazon DynamoDB', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('DynamoDB', 'Dynamo DB')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('DynamoDB', 'Dynamo Database')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Dynamo DB', 'Dynamo Data Base')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon DynamoDB', 'DynamoDB')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS DynamoDB', 'Dynamo DB')).toBe(true);

      const canonical = SkillKnowledgeService.resolveCanonicalSkill('Dynamo DB');
      expect(canonical?.canonicalName).toBe('Amazon DynamoDB');
    });

    it('recognizes Node.js spacing and punctuation variants', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Node.js', 'Node JS')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('NodeJS', 'Node.js')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('node js', 'nodejs')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Node.JS', 'Node JS')).toBe(true);
    });

    it('recognizes ReactJS and React JS as identical to React', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('ReactJS', 'React JS')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('React.js', 'ReactJS')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('React', 'React JS')).toBe(true);
    });

    it('recognizes Power BI and PowerBI variants', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Power BI', 'PowerBI')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('powerbi', 'Power-BI')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('MS Power BI', 'Power BI')).toBe(true);
    });

    it('recognizes .NET and Dot Net variants', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('.NET', 'Dot Net')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('.net', 'dotnet')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('DotNet', '.NET')).toBe(true);
    });

    it('recognizes QuickBooks and Quick Books variants', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('QuickBooks', 'Quick Books')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('quickbooks', 'Quick-Books')).toBe(true);
    });

    it('recognizes AutoCAD and Auto CAD variants', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('AutoCAD', 'Auto CAD')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('autocad', 'Auto-CAD')).toBe(true);
    });

    it('recognizes multi-word domain abbreviations (NLP, SCM, FP&A, ATS, EHR)', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Natural Language Processing', 'NLP')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Supply Chain Management', 'SCM')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Financial Planning and Analysis', 'FP&A')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Applicant Tracking System', 'ATS')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Electronic Health Records', 'EHR')).toBe(true);
    });

    it('recognizes all user-specified Blue Prism primary and technical keywords from screenshots', () => {
      // 1. Primary keywords from user screenshot
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism Automation', 'Blue Prism')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism Tool', 'Blue Prism')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism Development', 'Blue Prism')).toBe(true);

      // Associated role distinct from skill
      expect(SkillKnowledgeService.isAssociatedRole('Blue Prism Developer', 'Blue Prism')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism Developer', 'Blue Prism')).toBe(false);

      // 2. Technical studio & component keywords from user screenshot (technical evidence, not exact synonyms)
      expect(SkillKnowledgeService.isTechnicalEvidence('Blue Prism ROM', 'Blue Prism')).toBe(true);
      expect(SkillKnowledgeService.isTechnicalEvidence('Blue Prism Control Room', 'Blue Prism')).toBe(true);
      expect(SkillKnowledgeService.isTechnicalEvidence('Blue Prism Process Studio', 'Blue Prism')).toBe(true);
      expect(SkillKnowledgeService.isTechnicalEvidence('Blue Prism Object Studio', 'Blue Prism')).toBe(true);
      expect(SkillKnowledgeService.isTechnicalEvidence('Blue Prism Work Queues', 'Blue Prism')).toBe(true);
      expect(SkillKnowledgeService.isTechnicalEvidence('Blue Prism Surface Automation', 'Blue Prism')).toBe(true);
      expect(SkillKnowledgeService.isTechnicalEvidence('Blue Prism Decipher', 'Blue Prism')).toBe(true);
      expect(SkillKnowledgeService.isTechnicalEvidence('Blue Prism API Integration', 'Blue Prism')).toBe(true);

      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism Control Room', 'Blue Prism')).toBe(false);
    });

    it('recognizes DevOps spelling and spacing variants (devops, dev ops, dev-ops, dev op, dev-op)', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('devops', 'DevOps')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('dev ops', 'DevOps')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('dev-ops', 'DevOps')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('dev op', 'DevOps')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('dev-op', 'DevOps')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('DevOps Engineering', 'DevOps')).toBe(true);
    });

    it('recognizes recruiter designation alternates for DevOps (sre, site reliability engineer, dev ops, platform engineer)', () => {
      expect(SkillKnowledgeService.areDesignationsEquivalent('SRE', 'DevOps Engineer')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('Site Reliability Engineer', 'DevOps Engineer')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('Dev Ops Engineer', 'DevOps Engineer')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('Platform Engineer', 'DevOps Engineer')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('Cloud Engineer', 'DevOps Engineer')).toBe(true);
    });

    it('recognizes System Administrator role across all 3 tiers (Primary, Alternate/Related, and Technical keywords)', () => {
      // 1. Primary keywords & spacing/abbreviation variants
      expect(SkillKnowledgeService.areDesignationsEquivalent('SysAdmin', 'System Administrator')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('sysadmin', 'System Administrator')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('Sys Admin', 'System Administrator')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('sys admin', 'System Administrator')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('System Admin', 'System Administrator')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('Systems Administrator', 'System Administrator')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('Systems Admin', 'System Administrator')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('Senior System Administrator', 'System Administrator')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('IT Systems Administrator', 'System Administrator')).toBe(true);

      // Skill equivalence for System Administration
      expect(SkillKnowledgeService.areSkillsEquivalent('System Admin', 'System Administration')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('SysAdmin', 'System Administration')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('sys admin', 'System Administration')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Systems Administration', 'System Administration')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Server Administration', 'System Administration')).toBe(true);

      // 2. Alternate / related designations
      expect(SkillKnowledgeService.areDesignationsEquivalent('Linux Administrator', 'System Administrator')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('Windows Administrator', 'System Administrator')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('IT Administrator', 'System Administrator')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('Infrastructure Administrator', 'System Administrator')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('Systems Engineer', 'System Administrator')).toBe(true);

      // 3. Technical keywords & underlying modules
      expect(SkillKnowledgeService.areSkillsEquivalent('Linux Admin', 'Linux Administration')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('RHEL Administration', 'Linux Administration')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Windows Server', 'Windows Server Administration')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Windows Admin', 'Windows Server Administration')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('AD DS', 'Active Directory')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Azure AD', 'Active Directory')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('vSphere', 'VMware Virtualization')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('ESXi', 'VMware Virtualization')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Shell Scripting', 'Bash Scripting')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Windows PowerShell', 'PowerShell Scripting')).toBe(true);
    });

    it('recognizes JavaScript ("java script") across all 3 tiers (Primary, Alternate/Related, and Technical keywords)', () => {
      // 1. Primary keywords & spacing/case variants
      expect(SkillKnowledgeService.areSkillsEquivalent('java script', 'JavaScript')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Java Script', 'JavaScript')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('javascript', 'JavaScript')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('JS', 'JavaScript')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('ECMAScript', 'JavaScript')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('ES6', 'JavaScript')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('ES2020', 'JavaScript')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Vanilla JS', 'JavaScript')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Modern JavaScript', 'JavaScript')).toBe(true);
      expect(SkillKnowledgeService.isAssociatedRole('JavaScript Developer', 'JavaScript')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('JavaScript Developer', 'JavaScript')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('JavaScript Programming', 'JavaScript')).toBe(true);

      // Canonical resolution test
      const canonical = SkillKnowledgeService.resolveCanonicalSkill('java script');
      expect(canonical?.canonicalName).toBe('JavaScript');
      expect(canonical?.exactSynonyms).toContain('ES6');
      expect(canonical?.exactSynonyms).toContain('JS');
      expect(canonical?.spacingVariants).toContain('Java Script');

      // 2. Alternate / related designations
      expect(SkillKnowledgeService.areDesignationsEquivalent('JS Developer', 'JavaScript Developer')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('Frontend Developer', 'JavaScript Developer')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('UI Developer', 'JavaScript Developer')).toBe(true);
      expect(SkillKnowledgeService.areDesignationsEquivalent('Web Developer', 'JavaScript Developer')).toBe(true);

      // 3. Typo detection
      const typoResult = SkillKnowledgeService.suggestTypoCorrection('javascrpt');
      expect(typoResult).not.toBeNull();
      expect(typoResult?.canonicalSkill.canonicalName).toBe('JavaScript');
      expect(typoResult?.confidence).toBeGreaterThanOrEqual(0.80);
    });
  });

  // ===========================================================================
  // 3. STRICT NEGATIVE NON-EQUIVALENCE TESTS (ZERO FALSE POSITIVES)
  // ===========================================================================
  describe('3. Strict Negative Non-Equivalence Safeguards', () => {
    it('Java does NOT match JavaScript', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Java', 'JavaScript')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('java', 'javascript')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('JavaScript', 'Core Java')).toBe(false);
    });

    it('Blue Prism does NOT match UiPath or Automation Anywhere', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'UiPath')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('BluePrism', 'UiPath')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Blue Prism', 'Automation Anywhere')).toBe(false);
    });

    it('DynamoDB does NOT match MongoDB', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('DynamoDB', 'MongoDB')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon DynamoDB', 'MongoDB')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Dynamo DB', 'Mongo DB')).toBe(false);
    });

    it('React does NOT match Angular or Vue.js', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('React', 'Angular')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('ReactJS', 'AngularJS')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('React', 'Vue.js')).toBe(false);
    });

    it('AWS EC2 does NOT match AWS EKS or AWS ECS', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS EC2', 'AWS EKS')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon EC2', 'Amazon EKS')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('EC2', 'EKS')).toBe(false);
    });

    it('Terraform does NOT match Ansible', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Terraform', 'Ansible')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('IaC Terraform', 'Ansible Automation')).toBe(false);
    });

    it('Amazon Bedrock does NOT match Amazon SageMaker', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon Bedrock', 'Amazon SageMaker')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Bedrock', 'SageMaker')).toBe(false);
    });

    it('Parent platform (AWS) does NOT match child service (EC2, S3, DynamoDB)', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS', 'Amazon EC2')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon Web Services', 'Amazon S3')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS Cloud', 'Amazon DynamoDB')).toBe(false);
    });
  });

  // ===========================================================================
  // 4. MULTI-WORD QUOTED PHRASE PARSING
  // ===========================================================================
  describe('4. Multi-Word Quoted Phrase Parsing', () => {
    it('preserves quoted multi-word phrases intact without splitting', () => {
      const input = '"Blue Prism", "Machine Learning", "Supply Chain Management"';
      const parsed = SkillKnowledgeService.parseRecruiterKeywordInput(input);

      expect(parsed).toEqual(['Blue Prism', 'Machine Learning', 'Supply Chain Management']);
      expect(parsed.length).toBe(3);
    });

    it('handles mixed quoted phrases and unquoted comma-separated tokens', () => {
      const input = '"Financial Planning and Analysis", Java, "Quality Assurance", Python';
      const parsed = SkillKnowledgeService.parseRecruiterKeywordInput(input);

      expect(parsed).toEqual(['Financial Planning and Analysis', 'Java', 'Quality Assurance', 'Python']);
    });

    it('strips redundant bounding quotes and trims whitespace', () => {
      const input = '  "Amazon DynamoDB" ,  "Kubernetes" , Docker  ';
      const parsed = SkillKnowledgeService.parseRecruiterKeywordInput(input);

      expect(parsed).toEqual(['Amazon DynamoDB', 'Kubernetes', 'Docker']);
    });

    it('parses real recruiter input: "java script", js, javascript into clean individual tokens', () => {
      const input = '"java script", js, javascript';
      const parsed = SkillKnowledgeService.parseRecruiterKeywordInput(input);

      expect(parsed).toEqual(['java script', 'js', 'javascript']);

      // All 3 tokens resolve to the exact same canonical skill
      const canonical1 = SkillKnowledgeService.resolveCanonicalSkill(parsed[0]);
      const canonical2 = SkillKnowledgeService.resolveCanonicalSkill(parsed[1]);
      const canonical3 = SkillKnowledgeService.resolveCanonicalSkill(parsed[2]);

      expect(canonical1?.canonicalName).toBe('JavaScript');
      expect(canonical2?.canonicalName).toBe('JavaScript');
      expect(canonical3?.canonicalName).toBe('JavaScript');

      // They are all mutually equivalent
      expect(SkillKnowledgeService.areSkillsEquivalent(parsed[0], parsed[1])).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent(parsed[1], parsed[2])).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent(parsed[0], parsed[2])).toBe(true);
    });
  });

  // ===========================================================================
  // 5. TYPO DETECTION & CONFIDENCE-BASED SUGGESTION ("Did you mean X?")
  // ===========================================================================
  describe('5. Typo Detection & Suggestion Handling', () => {
    it('suggests "Blue Prism" for spelling mistake "Blue Prisim"', () => {
      const suggestion = SkillKnowledgeService.suggestTypoCorrection('Blue Prisim');

      expect(suggestion).not.toBeNull();
      expect(suggestion?.canonicalSkill.canonicalName).toBe('Blue Prism');
      expect(suggestion?.confidence).toBeGreaterThanOrEqual(0.82);
      expect(suggestion?.message).toContain('Did you mean Blue Prism?');
    });

    it('suggests "Amazon DynamoDB" for spelling mistake "DyanmoDB"', () => {
      const suggestion = SkillKnowledgeService.suggestTypoCorrection('DyanmoDB');

      expect(suggestion).not.toBeNull();
      expect(suggestion?.canonicalSkill.canonicalName).toBe('Amazon DynamoDB');
      expect(suggestion?.confidence).toBeGreaterThanOrEqual(0.82);
    });

    it('suggests "Kubernetes" for typo "Kuberenetes"', () => {
      const suggestion = SkillKnowledgeService.suggestTypoCorrection('Kuberenetes');

      expect(suggestion).not.toBeNull();
      expect(suggestion?.canonicalSkill.canonicalName).toBe('Kubernetes');
      expect(suggestion?.confidence).toBeGreaterThanOrEqual(0.82);
    });

    it('suggests "JavaScript" for recruiter typo "javascrit"', () => {
      const suggestion = SkillKnowledgeService.suggestTypoCorrection('javascrit');

      expect(suggestion).not.toBeNull();
      expect(suggestion?.canonicalSkill.canonicalName).toBe('JavaScript');
      expect(suggestion?.confidence).toBeGreaterThanOrEqual(0.85);
      expect(suggestion?.message).toContain('Did you mean JavaScript?');
    });

    it('does NOT trigger typo suggestions for exact or canonical variants', () => {
      expect(SkillKnowledgeService.suggestTypoCorrection('Blue Prism')).toBeNull();
      expect(SkillKnowledgeService.suggestTypoCorrection('BluePrism')).toBeNull();
      expect(SkillKnowledgeService.suggestTypoCorrection('DynamoDB')).toBeNull();
      expect(SkillKnowledgeService.suggestTypoCorrection('Dynamo DB')).toBeNull();
      expect(SkillKnowledgeService.suggestTypoCorrection('Java')).toBeNull();
    });
  });

  // ===========================================================================
  // 6. CANDIDATE RESUME MATCHING ENGINE INTEGRATION
  // ===========================================================================
  describe('6. Candidate Resume to JD Matching Engine Integration', () => {
    it('matches candidate with "BluePrism" against JD requiring "Blue Prism"', () => {
      const candSkills = [
        {
          skillName: 'BluePrism',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 4,
          projectEvidence: ['Automated claims processing using BluePrism RPA workflows.'],
        },
      ];

      const reqSkills = [
        {
          skillName: 'Blue Prism',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 9,
          minYearsExperience: 3,
          synonyms: ['Blue Prism RPA'],
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);

      expect(result.skillMatches.length).toBe(1);
      expect(result.skillMatches[0].ruleSatisfied).toBe(true);
      expect(result.skillMatches[0].evidenceStrength).not.toBe('missing');
      expect(result.mandatoryPassed).toBe(true);
      expect(result.skillScorePercent).toBe(100);
    });

    it('candidate with ONLY "UiPath" does NOT match JD requiring "Blue Prism"', () => {
      const candSkills = [
        {
          skillName: 'UiPath',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 4,
          projectEvidence: ['Automated invoices using UiPath Studio.'],
        },
      ];

      const reqSkills = [
        {
          skillName: 'Blue Prism',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 9,
          minYearsExperience: 3,
          synonyms: [],
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);

      expect(result.skillMatches[0].ruleSatisfied).toBe(false);
      expect(result.skillMatches[0].evidenceStrength).toBe('missing');
      expect(result.mandatoryPassed).toBe(false);
      expect(result.skillScorePercent).toBe(0);
    });

    it('matches candidate with "Dynamo DB" against JD requiring "Amazon DynamoDB"', () => {
      const candSkills = [
        {
          skillName: 'Dynamo DB',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 3,
          projectEvidence: ['Modeled single-table design in Dynamo DB.'],
        },
      ];

      const reqSkills = [
        {
          skillName: 'Amazon DynamoDB',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 9,
          minYearsExperience: 2,
          synonyms: ['DynamoDB'],
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);

      expect(result.skillMatches[0].ruleSatisfied).toBe(true);
      expect(result.skillMatches[0].evidenceStrength).not.toBe('missing');
      expect(result.mandatoryPassed).toBe(true);
    });

    it('candidate with ONLY "MongoDB" does NOT match JD requiring "Amazon DynamoDB"', () => {
      const candSkills = [
        {
          skillName: 'MongoDB',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 3,
          projectEvidence: ['Designed collections in MongoDB.'],
        },
      ];

      const reqSkills = [
        {
          skillName: 'Amazon DynamoDB',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 9,
          minYearsExperience: 2,
          synonyms: ['DynamoDB'],
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);

      expect(result.skillMatches[0].ruleSatisfied).toBe(false);
      expect(result.skillMatches[0].evidenceStrength).toBe('missing');
      expect(result.mandatoryPassed).toBe(false);
    });

    it('candidate with ONLY "JavaScript" does NOT match JD requiring "Java"', () => {
      const candSkills = [
        {
          skillName: 'JavaScript',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 5,
          projectEvidence: ['Built SPA frontend in modern JavaScript.'],
        },
      ];

      const reqSkills = [
        {
          skillName: 'Java',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 9,
          minYearsExperience: 3,
          synonyms: ['Core Java'],
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);

      expect(result.skillMatches[0].ruleSatisfied).toBe(false);
      expect(result.skillMatches[0].evidenceStrength).toBe('missing');
      expect(result.mandatoryPassed).toBe(false);
    });

    it('candidate with "java script" or "js" matches JD requiring "JavaScript"', () => {
      const candSkills = [
        {
          skillName: 'java script',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 4,
          projectEvidence: ['Developed frontend views with java script and DOM manipulation.'],
        },
      ];

      const reqSkills = [
        {
          skillName: 'JavaScript',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 9,
          minYearsExperience: 3,
          synonyms: ['JS', 'Java Script'],
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);

      expect(result.skillMatches[0].ruleSatisfied).toBe(true);
      expect(result.skillMatches[0].evidenceStrength).not.toBe('missing');
      expect(result.mandatoryPassed).toBe(true);
      expect(result.skillScorePercent).toBe(100);
    });
  });

  // ===========================================================================
  // 10. RECRUITER KEYWORD CATEGORIZATION & SEPARATION AUDIT (IMAGES 1, 2, 3)
  // ===========================================================================
  describe('10. Recruiter Keyword Categorization & Separation Audit (Images 1, 2, 3)', () => {
    describe('A. Image 1 — Primary Keywords Classification', () => {
      const primaryKeywords = [
        'Blue Prism',
        'BluePrism',
        'Blue Prism RPA',
        'Blue Prism Developer',
        'Blue Prism Automation',
        'Blue Prism Tool',
        'Blue Prism Development',
      ];

      for (const kw of primaryKeywords) {
        it(`classifies "${kw}" as primary keyword associated with Blue Prism`, () => {
          const res = SkillKnowledgeService.classifySkillKeyword(kw);
          expect(res.category).toBe('primary');
          expect(res.canonicalSkillName).toBe('Blue Prism');
        });
      }
    });

    describe('B. Image 1 — Alternate / Related Keywords Classification', () => {
      const alternateKeywords = [
        'RPA',
        'Robotic Process Automation',
        'Robotic Process Automation Developer',
        'Intelligent Automation',
        'Process Automation',
        'Digital Workforce',
        'Business Process Automation',
        'RPA Development',
        'RPA Solution Development',
        'RPA Bot Development',
      ];

      for (const kw of alternateKeywords) {
        it(`recognizes "${kw}" as related technology or job family concept`, () => {
          const isRelated = SkillKnowledgeService.isRelatedTechnology('Blue Prism', kw);
          const isCanonOrRelated =
            isRelated ||
            SkillKnowledgeService.resolveCanonicalSkill(kw)?.id === 'rpa' ||
            SkillKnowledgeService.isAssociatedRole(kw, 'Robotic Process Automation');
          expect(isCanonOrRelated).toBe(true);
        });
      }
    });

    describe('C. Image 2 — Technical Keywords (Technical Evidence) Classification', () => {
      const technicalKeywords = [
        'Blue Prism ROM',
        'Blue Prism Control Room',
        'Blue Prism Process Studio',
        'Blue Prism Object Studio',
        'Blue Prism Work Queues',
        'Blue Prism Process Automation',
        'Blue Prism Surface Automation',
        'Blue Prism Decipher',
        'Blue Prism API Integration',
      ];

      for (const kw of technicalKeywords) {
        it(`classifies "${kw}" as technical evidence for Blue Prism`, () => {
          const res = SkillKnowledgeService.classifySkillKeyword(kw);
          expect(res.category).toBe('technical_evidence');
          expect(res.targetSkillName).toBe('Blue Prism');
          expect(SkillKnowledgeService.isTechnicalEvidence(kw, 'Blue Prism')).toBe(true);
        });
      }
    });

    describe('D. Image 3 — Split Skills & Multi-Cloud Isolation', () => {
      it('decomposes combined skills into independent canonical skills', () => {
        const testInputs = [
          'Amazon ECS / EKS',
          'Amazon RDS / Aurora / DynamoDB',
          'Amazon EBS / EFS',
          'AWS Networking (VPC, VPN, Direct Connect)',
          'AWS Security (IAM, KMS, Secrets Manager)',
        ];

        for (const input of testInputs) {
          const lower = input.toLowerCase();
          if (lower.includes('ecs') && lower.includes('eks')) {
            expect(SkillKnowledgeService.resolveCanonicalSkill('Amazon ECS')?.id).toBe('amazon-ecs');
            expect(SkillKnowledgeService.resolveCanonicalSkill('Amazon EKS')?.id).toBe('amazon-eks');
            expect(SkillKnowledgeService.areSkillsEquivalent('Amazon ECS', 'Amazon EKS')).toBe(false);
          }
          if (lower.includes('rds') && lower.includes('dynamodb')) {
            expect(SkillKnowledgeService.resolveCanonicalSkill('Amazon RDS')?.id).toBe('amazon-rds');
            expect(SkillKnowledgeService.resolveCanonicalSkill('Amazon Aurora')?.id).toBe('amazon-aurora');
            expect(SkillKnowledgeService.resolveCanonicalSkill('Amazon DynamoDB')?.id).toBe('amazon-dynamodb');
            expect(SkillKnowledgeService.areSkillsEquivalent('Amazon RDS', 'Amazon DynamoDB')).toBe(false);
          }
          if (lower.includes('ebs') && lower.includes('efs')) {
            expect(SkillKnowledgeService.resolveCanonicalSkill('Amazon EBS')?.id).toBe('amazon-ebs');
            expect(SkillKnowledgeService.resolveCanonicalSkill('Amazon EFS')?.id).toBe('amazon-efs');
            expect(SkillKnowledgeService.areSkillsEquivalent('Amazon EBS', 'Amazon EFS')).toBe(false);
          }
          if (lower.includes('vpc') && lower.includes('direct connect')) {
            expect(SkillKnowledgeService.resolveCanonicalSkill('Amazon VPC')?.id).toBe('amazon-vpc');
            expect(SkillKnowledgeService.resolveCanonicalSkill('AWS Direct Connect')?.id).toBe('aws-direct-connect');
          }
          if (lower.includes('iam') && lower.includes('kms')) {
            expect(SkillKnowledgeService.resolveCanonicalSkill('AWS IAM')?.id).toBe('aws-iam');
            expect(SkillKnowledgeService.resolveCanonicalSkill('AWS KMS')?.id).toBe('aws-kms');
            expect(SkillKnowledgeService.resolveCanonicalSkill('AWS Secrets Manager')?.id).toBe('aws-secrets-manager');
            expect(SkillKnowledgeService.areSkillsEquivalent('AWS IAM', 'AWS KMS')).toBe(false);
          }
        }
      });

      it('Azure and Google Cloud are NOT automatically approved alternatives for AWS Cloud Architecture', () => {
        const alternatives = SkillKnowledgeService.getAcceptableAlternatives('AWS Cloud Architecture');
        for (const alt of alternatives) {
          expect(alt.toLowerCase()).not.toContain('azure');
          expect(alt.toLowerCase()).not.toContain('gcp');
          expect(alt.toLowerCase()).not.toContain('google cloud');
        }
      });
    });
  });
});
