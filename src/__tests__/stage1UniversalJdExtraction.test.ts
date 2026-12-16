import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { AIFactory } from '../services/ai/aiFactory.js';
import {
  JDIntelligenceService,
  UNIVERSAL_DOMAIN_TAXONOMY,
  UniversalDomain,
} from '../services/jdIntelligence.js';
import { ResumeParserService } from '../services/resumeParser.js';
import { SkillKnowledgeService } from '../services/skillKnowledgeService.js';
import { MATCH_RULES } from '../config/constants.js';

describe('STAGE 1: Universal JD Extraction & Multi-Domain Intelligence Engine', () => {
  // ==========================================================================
  // TEST SUITE 1: 11 UNIVERSAL DOMAINS COVERAGE MATRIX
  // ==========================================================================
  describe('1. Universal Multi-Domain Classification (11/11 Domains)', () => {
    const domainTestCases: Array<{
      domain: UniversalDomain;
      title: string;
      jdText: string;
    }> = [
      {
        domain: 'it_software',
        title: 'Senior Full Stack Java Engineer',
        jdText: `
          We are seeking a Senior Full Stack Java Engineer to develop high-throughput microservices.
          Responsibilities: Build REST APIs with Spring Boot, develop UI with React and TypeScript, manage PostgreSQL databases.
          Requirements: 4 to 8 years experience, Core Java, Spring Boot, React, Microservices.
        `,
      },
      {
        domain: 'cloud_devops',
        title: 'Senior AWS Migration Engineer with Gen AI Expertise',
        jdText: `
          Looking for a Senior AWS Migration Engineer to lead large-scale enterprise cloud migration.
          Must have experience in workload migration, AWS MGN, DMS, Rehost, Replatform, and Terraform.
          Expertise in Amazon Bedrock and AWS GenAI is strongly desired. 5-10 years experience.
        `,
      },
      {
        domain: 'data_ai',
        title: 'Principal Machine Learning & Generative AI Scientist',
        jdText: `
          Seeking an experienced Data Scientist / ML Engineer to design large language model architectures.
          Responsibilities: Train PyTorch models, deploy HuggingFace transformers, build RAG pipelines with vector databases.
          Requirements: 4+ years hands-on experience in machine learning, PyTorch, deep learning, NLP, and Spark.
        `,
      },
      {
        domain: 'cybersecurity',
        title: 'Lead Cybersecurity & SOC Operations Analyst',
        jdText: `
          Role: Lead Cybersecurity Analyst responsible for SIEM monitoring, threat intelligence, and vulnerability assessments.
          Must possess CISSP or CEH certification. Hands-on experience with Splunk, firewall policies, and zero-trust IAM.
          Experience: 5 to 7 years.
        `,
      },
      {
        domain: 'hr_recruitment',
        title: 'Senior Technical Talent Acquisition Specialist',
        jdText: `
          Hiring a Senior Talent Acquisition Lead to scale our engineering teams.
          Responsibilities: Full-lifecycle technical sourcing, applicant tracking (Workday / Greenhouse), candidate screening.
          Requirements: 3 to 6 years in tech recruiting, talent management, and onboarding.
        `,
      },
      {
        domain: 'sales_marketing',
        title: 'Enterprise Account Executive (B2B SaaS Sales)',
        jdText: `
          Job Title: Enterprise Account Executive.
          Responsibilities: Drive outbound lead generation, manage pipeline in Salesforce CRM, exceed quarterly sales quota.
          Requirements: 4-8 years experience in B2B enterprise software sales, digital marketing, and business development.
        `,
      },
      {
        domain: 'finance_accounting',
        title: 'Senior Financial Analyst / Chartered Accountant',
        jdText: `
          Position: Senior Financial Analyst.
          Responsibilities: Prepare quarterly balance sheet, P&L statements, general ledger reconciliations, and tax compliance.
          Requirements: Chartered Accountant (CA) or CPA, 3 to 7 years of statutory auditing and financial reporting experience.
        `,
      },
      {
        domain: 'healthcare_lifesciences',
        title: 'Clinical Research Associate (GCP & Clinical Trials)',
        jdText: `
          Seeking a Clinical Research Associate to oversee pharmaceutical clinical trial protocols.
          Must have comprehensive knowledge of Good Clinical Practice (GCP), FDA regulatory standards, and patient safety documentation.
          Experience: 3-5 years in clinical research or biotechnology.
        `,
      },
      {
        domain: 'engineering_manufacturing',
        title: 'Senior Mechanical Design Engineer (CAD / SolidWorks)',
        jdText: `
          We are looking for a Senior Mechanical Design Engineer for manufacturing automation.
          Responsibilities: 3D mechanical CAD modeling using SolidWorks, PLC programming, and structural analysis.
          Requirements: Bachelor's Degree in Mechanical Engineering, 5 to 9 years in production and tooling design.
        `,
      },
      {
        domain: 'operations_supply_chain',
        title: 'Supply Chain & Logistics Operations Manager',
        jdText: `
          Role: Supply Chain Manager.
          Responsibilities: Direct warehouse operations, manage strategic procurement, vendor negotiations, and freight logistics.
          Requirements: 5 to 10 years experience in supply chain operations, inventory management, and 3PL vendor oversight.
        `,
      },
      {
        domain: 'general_professional',
        title: 'Executive Assistant & Customer Operations Lead',
        jdText: `
          Job Title: Executive Assistant.
          Responsibilities: Executive calendar scheduling, front office administration, customer support correspondence via Zendesk.
          Requirements: 2 to 5 years experience in administrative support and client communications.
        `,
      },
    ];

    for (const tc of domainTestCases) {
      it(`correctly classifies domain "${tc.domain}" (${UNIVERSAL_DOMAIN_TAXONOMY[tc.domain].displayName})`, async () => {
        const sections = JDIntelligenceService.segmentJDSections(tc.jdText);
        const { primaryDomain, domainCertaintyScore } = JDIntelligenceService.classifyDomain(
          tc.title,
          tc.jdText,
          sections
        );

        expect(primaryDomain).toBe(tc.domain);
        expect(domainCertaintyScore).toBeGreaterThanOrEqual(60);
      });
    }
  });

  // ==========================================================================
  // TEST SUITE 2: REAL-WORLD AWS MIGRATION JD FORENSIC TEST
  // ==========================================================================
  describe('2. Real-World Forensic Test: "Job description.pdf"', () => {
    const pdfPath = 'C:\\Users\\FCI\\Downloads\\Job description.pdf';

    it('extracts exact verbatim title and eliminates generic "DevOps / Cloud Engineer"', async () => {
      let jdText = '';
      if (fs.existsSync(pdfPath)) {
        const buffer = fs.readFileSync(pdfPath);
        jdText = await ResumeParserService.extractRawText(buffer, 'application/pdf', 'Job description.pdf');
      } else {
        // Fallback mock of the exact text from the forensic audit if file is moved
        jdText = `
          Senior AWS Migration Engineer with Gen AI Expertise
          Responsibilities:
          Lead cloud migration projects from on-premises to AWS using AWS MGN, DMS, Rehost, Replatform.
          Build architectures using Amazon Bedrock, SageMaker, and Generative AI.
          Automate infrastructure with Terraform and CI/CD pipelines.
          Requirements:
          5-8 years of experience.
          Hands-on with AWS Cloud, Amazon EC2, Amazon S3, AWS Lambda.
        `;
      }

      // Test with no input title (autonomous extraction)
      const extracted = await JDIntelligenceService.analyzeJobDescription('', jdText);

      expect(extracted).toBeDefined();
      // Verbatim exact title preservation
      expect(extracted.title).toContain('Senior AWS Migration Engineer');
      expect(extracted.title).not.toBe('DevOps / Cloud Engineer');
      expect(extracted.domain).toBe('cloud_devops');

      // Verify Alternate Designations are role-equivalent, NOT generic SRE/Platform
      const lowerAlternates = extracted.alternateDesignations.map((a) => a.toLowerCase());
      expect(lowerAlternates.some((a) => a.includes('migration'))).toBe(true);
      expect(lowerAlternates.some((a) => a.includes('solutions architect') || a.includes('cloud engineer'))).toBe(true);

      // Verify SRE and Site Reliability Engineer are REMOVED for AWS Migration
      expect(lowerAlternates.includes('sre')).toBe(false);
      expect(lowerAlternates.includes('site reliability engineer')).toBe(false);
      expect(lowerAlternates.includes('platform engineer')).toBe(false);

      // Verify Skill Extraction & Parent-Child Separation
      const awsSkill = extracted.extractedSkills.find((s) => s.skillName.toLowerCase().includes('aws cloud architecture'));
      expect(awsSkill).toBeDefined();

      // EC2, S3, and general platform (Amazon Web Services) must NOT be in AWS Cloud Architecture synonyms
      const awsSynonyms = awsSkill?.synonyms.map((s) => s.toLowerCase()) || [];
      expect(awsSynonyms.includes('ec2')).toBe(false);
      expect(awsSynonyms.includes('s3')).toBe(false);
      expect(awsSynonyms.includes('amazon web services')).toBe(false);
      expect(awsSynonyms.includes('aws architecture')).toBe(true);

      // EC2 and S3 should exist as their own distinct services
      const ec2Skill = extracted.extractedSkills.find((s) => s.skillName.toLowerCase().includes('ec2'));
      const s3Skill = extracted.extractedSkills.find((s) => s.skillName.toLowerCase().includes('s3'));
      expect(ec2Skill).toBeDefined();
      expect(s3Skill).toBeDefined();
    });
  });

  // ==========================================================================
  // TEST SUITE 3: DEFENSIVE EXPERIENCE HANDLING (NO DEFAULT 0-30)
  // ==========================================================================
  describe('3. Defensive Experience Extraction & Critical Review Gate', () => {
    it('accurately parses explicit experience band (5 to 8 years)', async () => {
      const jdText = `
        Title: Senior Backend Developer
        Requirements:
        - 5 to 8 years of hands-on experience in Node.js and TypeScript.
        - Location: Bengaluru.
      `;
      const sections = JDIntelligenceService.segmentJDSections(jdText);
      const exp = JDIntelligenceService.extractExperience(jdText, sections);

      expect(exp.minYears).toBe(5);
      expect(exp.maxYears).toBe(8);
      expect(exp.isUnspecified).toBe(false);
      expect(exp.rawSnippet).toContain('5 to 8 years');
    });

    it('returns NULL and flags warning when experience is unspecified in JD text', async () => {
      const jdText = `
        Job Title: Creative Graphic Designer
        About the Role:
        We are seeking a talented graphic designer to craft marketing collateral and web UI assets.
        Skills: Figma, Adobe Illustrator, Photoshop, Typography.
        Location: Remote.
      `;
      const aiSpy = vi.spyOn(AIFactory, 'executeWithProviderDetails').mockResolvedValue({
        providerName: 'groq',
        modelName: 'openai/gpt-oss-20b',
        latencyMs: 50,
        usedFallback: false,
        result: {
          title: 'Creative Graphic Designer',
          domain: 'general_professional',
          minExperienceYears: null,
          maxExperienceYears: null,
          isExperienceUnspecified: true,
          location: 'Remote',
          openToRemote: true,
          extractedSkills: [
            { skillName: 'Figma', matchRule: 'preferred_current_or_previous', skillCategory: 'tool', weight: 6, section: 'Requirements', rawSnippet: 'Skills: Figma, Adobe Illustrator, Photoshop, Typography.' },
            { skillName: 'Adobe Illustrator', matchRule: 'preferred_current_or_previous', skillCategory: 'tool', weight: 6, section: 'Requirements', rawSnippet: 'Skills: Figma, Adobe Illustrator, Photoshop, Typography.' },
            { skillName: 'Photoshop', matchRule: 'preferred_current_or_previous', skillCategory: 'tool', weight: 6, section: 'Requirements', rawSnippet: 'Skills: Figma, Adobe Illustrator, Photoshop, Typography.' },
          ],
          alternateDesignations: ['Graphic Designer', 'Visual Designer'],
        },
      } as any);
      try {
        const result = await JDIntelligenceService.analyzeJobDescription('Creative Graphic Designer', jdText);

        // MUST NOT default to 0-30 or hardcoded numbers!
        expect(result.minExperienceYears).toBeNull();
        expect(result.maxExperienceYears).toBeNull();
        expect(result.isExperienceUnspecified).toBe(true);

        // EHRI calculation must flag recruiter review and mention experience when unspecified
        expect(result.reliability.criticalWarnings.length).toBeGreaterThan(0);
        expect(result.reliability.requiresRecruiterReview).toBe(true);
        expect(result.reliability.advisoryMessage).toBeDefined();
        expect(result.reliability.advisoryMessage?.toLowerCase()).toContain('experience');
      } finally {
        aiSpy.mockRestore();
      }
    });
  });

  // ==========================================================================
  // TEST SUITE 4: SECTION SEGMENTATION & EVIDENCE ATTRIBUTION
  // ==========================================================================
  describe('4. Section Segmentation and Source Snippet Evidence Attribution', () => {
    it('segments header, responsibilities, requirements, and preferred sections', () => {
      const jd = `
        Workessy Technologies Inc.
        Role: Staff Security Engineer

        Responsibilities:
        - Conduct regular penetration testing on cloud applications.
        - Monitor SIEM alerts in Splunk.

        Requirements:
        - Must have CISSP or CEH certification.
        - 6+ years in information security.

        Preferred Qualifications:
        - Knowledge of AWS Security Hub and GuardDuty.
      `;

      const sections = JDIntelligenceService.segmentJDSections(jd);
      expect(sections.responsibilities).toContain('penetration testing');
      expect(sections.requirements).toContain('CISSP');
      expect(sections.preferred).toContain('AWS Security Hub');
    });

    it('attaches verbatim raw snippets and sections to extracted skills and qualifications', async () => {
      const jd = `
        Position: Lead Cloud DevOps Engineer
        Experience: 6 to 10 years
        Requirements:
        - Proven expertise in Terraform and Infrastructure as Code.
        - Docker and Kubernetes cluster management.
        Education:
        - Bachelor's Degree in Computer Science or related engineering field.
        Certifications:
        - AWS Certified Solutions Architect is required.
      `;

      const result = await JDIntelligenceService.analyzeJobDescription('Lead Cloud DevOps Engineer', jd);

      // Verify skill evidence
      expect(result.extractedSkills.length).toBeGreaterThan(0);
      for (const sk of result.extractedSkills) {
        expect(sk.rawSnippet).toBeDefined();
        expect(sk.section).toBeDefined();
      }

      // Verify education evidence
      expect(result.educationRequirements.length).toBeGreaterThan(0);
      const edu = result.educationRequirements[0];
      expect(edu.degreeLevel).toBe("Bachelor's Degree");
      expect(edu.rawSnippet).toBeDefined();

      // Verify certification evidence
      expect(result.certificationRequirements.length).toBeGreaterThan(0);
      const cert = result.certificationRequirements[0];
      expect(cert.certificationName).toContain('AWS Certified Solutions Architect');
      expect(cert.rawSnippet).toBeDefined();
    });
  });

  // ==========================================================================
  // TEST SUITE 5: EHRI RELIABILITY CALCULATION & REVIEW GATE POLICY
  // ==========================================================================
  describe('5. Defensible EHRI Reliability Calculation', () => {
    it('calculates high EHRI score (>= 70) for well-structured JDs with explicit experience and skills', async () => {
      const structuredJd = `
        Job Title: Senior Java Developer
        Experience: 4 to 8 years
        Location: Bengaluru
        Responsibilities:
        - Design microservices with Spring Boot.
        - Optimize SQL queries in PostgreSQL.
        Requirements:
        - Mandatory: Core Java, Spring Boot, Microservices, SQL.
      `;

      const aiSpy = vi.spyOn(AIFactory, 'executeWithProviderDetails').mockResolvedValue({
        providerName: 'groq',
        modelName: 'openai/gpt-oss-20b',
        latencyMs: 50,
        usedFallback: false,
        result: {
          title: 'Senior Java Developer',
          domain: 'it_software',
          minExperienceYears: 4,
          maxExperienceYears: 8,
          isExperienceUnspecified: false,
          location: 'Bengaluru',
          openToRemote: false,
          extractedSkills: [
            { skillName: 'Core Java', matchRule: 'mandatory_current_or_previous', skillCategory: 'technical', weight: 9, section: 'Requirements', rawSnippet: 'Mandatory: Core Java, Spring Boot, Microservices, SQL.' },
            { skillName: 'Spring Boot', matchRule: 'mandatory_current_or_previous', skillCategory: 'technical', weight: 9, section: 'Requirements', rawSnippet: 'Mandatory: Core Java, Spring Boot, Microservices, SQL.' },
            { skillName: 'Microservices', matchRule: 'mandatory_current_or_previous', skillCategory: 'technical', weight: 8, section: 'Requirements', rawSnippet: 'Mandatory: Core Java, Spring Boot, Microservices, SQL.' },
            { skillName: 'SQL', matchRule: 'mandatory_current_or_previous', skillCategory: 'technical', weight: 8, section: 'Requirements', rawSnippet: 'Mandatory: Core Java, Spring Boot, Microservices, SQL.' },
            { skillName: 'PostgreSQL', matchRule: 'preferred_current_or_previous', skillCategory: 'tool', weight: 6, section: 'Responsibilities', rawSnippet: 'Optimize SQL queries in PostgreSQL.' },
          ],
          alternateDesignations: ['Java Backend Engineer', 'Senior Java Engineer'],
        },
      } as any);
      try {
        const result = await JDIntelligenceService.analyzeJobDescription('Senior Java Developer', structuredJd);
        expect(result.reliability.ehriScore).toBeGreaterThanOrEqual(70);
        expect(result.reliability.criticalWarnings.length).toBe(0);
        expect(result.reliability.requiresRecruiterReview).toBe(false);
      } finally {
        aiSpy.mockRestore();
      }
    });

    it('applies penalties and locks publication (requiresRecruiterReview: true) when critical warnings occur', async () => {
      // Vague JD with missing experience and generic title
      const vagueJd = `
        Developer wanted for web applications.
        Contact hr@company.com.
      `;

      const result = await JDIntelligenceService.analyzeJobDescription('Developer', vagueJd);
      expect(result.reliability.requiresRecruiterReview).toBe(true);
      expect(result.reliability.ehriScore).toBeLessThan(70);
      expect(result.reliability.criticalWarnings.some((w) => w.startsWith('CRITICAL_'))).toBe(true);
    });
  });

  // ===========================================================================
  // 6. REAL-WORLD SAVIYNT SECURITY ARCHITECT FORENSIC TEST
  // ===========================================================================
  describe('6. Real-World Saviynt Security Architect Extraction Forensic Test', () => {
    const saviyntJd = `
Project Role : Security Architect

Project Role Description : Define the cloud security framework and architecture, ensuring it meets the business requirements and performance goals. Document the implementation of the cloud security controls and transition to cloud security-managed operations.

Must have skills :Saviynt Identity Platform

Good to have skills:NA
Minimum 3 year(s) of experience is required

Educational Qualification:15 years full time education

Summary:
The Saviynt Development & Application Onboarding Architect will lead all application onboarding and development activities. The role requires strong hands-on experience in Saviynt design, development, customization, integrations, and enhancements. The candidate will work directly with the client to understand new requirements, propose scalable solutions, and ensure high-quality technical delivery.

Roles & Responsibilities:

- Expected to be an SME, collaborate and manage the team to perform.
- Responsible for team decisions.- Lead end-to-end Saviynt application onboarding, development, customization, and enhancement activities.
- Interact directly with clients to understand requirements and provide appropriate Saviynt solution designs.
- Translate new business and technical requirements into scalable Saviynt configurations and development solutions.
- Design reusable integration and onboarding patterns for enterprise applications.
- Develop and customize Saviynt workflows, ARS, SoD controls, certification campaigns, email templates, analytics, roles, and global configurations.
- Lead & Develop integrations with AD, Azure AD, SAP, SAP GRC, ServiceNow, SuccessFactors, Workday, databases, and other target applications.
- Design integrations using REST API, SOAP, SCIM, JDBC, JSON, XML, and web services.
- Evaluate Saviynt OOTB connectors and design Java/API-based custom connectors when required.
- Review technical designs, configurations, code, connectors, workflows, and deployment packages.
- Provide hands-on troubleshooting for complex application onboarding, provisioning, reconciliation, workflow, connector, API, SQL, and performance issues.
- Lead Saviynt version upgrades, migrations, impact assessments, testing, deployment, and post-upgrade stabilization.
- Guide developers and ensure adherence to development, security, and quality standards.
- Coordinate with client stakeholders, application owners, Business Analysts, project managers, and support teams.
- Support DevOps, release management, change management, and production deployment activities.
- Prepare and maintain solution designs, architecture diagrams, configuration documents, onboarding standards, and technical runbooks.
Professional & Technical Skills: Strong hands-on experience in Saviynt EIC development, customization, and application onboarding.
- Expertise in REST API, SOAP, SCIM, JDBC, SQL, JSON, XML, and web services.
- Experience with Saviynt OOTB connectors and Java/API-based custom connector development.
- Strong integration experience with AD, Azure AD, SAP, SAP GRC, ServiceNow, SuccessFactors, Workday, and databases.
- Strong knowledge of ARS, SoD, campaigns, certifications, workflows, email templates, roles, analytics, and global configurations.
- Experience in Saviynt upgrades, migrations, enhancements, and complex L3 troubleshooting.
- Strong client interaction, requirement analysis, solution design, stakeholder management, and technical leadership skills.
- Ability to lead application onboarding and development teams while remaining technically hands-on.
- Saviynt certification preferred

Additional Information:

- The candidate should have minimum 5 years of strong hands experience with Saviynt development and application onboarding
- This position is based at our Bengaluru office.
- A 15 years full time education is required.

Qualification
15 years full time education
    `;

    it('accurately classifies domain as cybersecurity (Cybersecurity & Information Security)', async () => {
      const result = await JDIntelligenceService.analyzeJobDescription('Security Architect', saviyntJd);
      expect(result.domain).toBe('cybersecurity');
      expect(result.domainDisplayName).toBe('Cybersecurity & Information Security');
    });

    it('surfaces 3 years general vs 5 years hands-on experience conflict and keeps maxExperience blank (null)', async () => {
      const result = await JDIntelligenceService.analyzeJobDescription('Security Architect', saviyntJd);
      expect(result.experienceConflict?.detected).toBe(true);
      expect(result.experienceConflict?.conflictMessage).toContain('3 years');
      expect(result.experienceConflict?.conflictMessage).toContain('5 years');
      expect(result.experienceStatements?.length).toBeGreaterThanOrEqual(2);
      expect(result.minExperienceYears).toBe(3);
      expect(result.relevantExperienceYears).toBe(5);
      expect(result.maxExperienceYears).toBeNull();
      expect(result.reliability.criticalWarnings.some((w) => w.includes('EXPERIENCE_CONFLICT'))).toBe(true);
      expect(result.reliability.requiresRecruiterReview).toBe(true);
    });

    it('preserves exact "15 years full-time education" without appending Bachelor\'s Degree or Relevant Field', async () => {
      const result = await JDIntelligenceService.analyzeJobDescription('Security Architect', saviyntJd);
      expect(result.educationRequirements.length).toBeGreaterThan(0);
      const edu = result.educationRequirements[0];
      expect(edu.degreeLevel).toBe('15 years full-time education');
      expect(edu.fieldOfStudy).toBe('');
      expect(result.educationRequirements.some((e) => /bachelor/i.test(e.degreeLevel))).toBe(false);
      expect(result.educationRequirements.some((e) => /relevant\s+field/i.test(e.fieldOfStudy))).toBe(false);
      expect(result.educationRequirements.some((e) => e.rawSnippet.trim() === 'be')).toBe(false);
    });

    it('marks Saviynt Identity Platform as primary mandatory skill using MANDATORY_CURRENT_OR_PREVIOUS default, with other extracted skills defaulting to optional', async () => {
      const result = await JDIntelligenceService.analyzeJobDescription('Security Architect', saviyntJd);
      const saviyntSkill = result.extractedSkills.find((s) => s.skillName === 'Saviynt Identity Platform');
      expect(saviyntSkill).toBeDefined();
      expect(saviyntSkill?.matchRule).toBe(MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS);
      expect(saviyntSkill?.skillCategory).toBe('primary_mandatory');

      // Do NOT silently impose MANDATORY_CURRENT_PROJECT when JD does not explicitly require current project
      expect(result.extractedSkills.some((s) => s.matchRule === MATCH_RULES.MANDATORY_CURRENT_PROJECT)).toBe(false);

      // Only Saviynt Identity Platform should be mandatory
      const mandatorySkills = result.extractedSkills.filter(
        (s) => s.matchRule === MATCH_RULES.MANDATORY_CURRENT_PROJECT || s.matchRule === MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS
      );
      expect(mandatorySkills.map((s) => s.skillName)).toEqual(['Saviynt Identity Platform']);

      // Other skills must be optional / preferred
      const optionalSkills = result.extractedSkills.filter((s) => s.matchRule === MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS);
      const optionalNames = optionalSkills.map((s) => s.skillName);
      expect(optionalNames).toContain('Saviynt Application Onboarding');
      expect(optionalNames).toContain('SCIM');
      expect(optionalNames).toContain('REST API');
      expect(optionalNames).toContain('SAP GRC');
      expect(optionalNames).toContain('ServiceNow');
    });

    it('provides complete skill coverage for SQL, JSON, XML, Web Services, SuccessFactors, Workday, SAP, and Databases as optional categorized skills', async () => {
      const result = await JDIntelligenceService.analyzeJobDescription('Security Architect', saviyntJd);
      const expectedIntegrationTech = ['SQL', 'JSON', 'XML', 'Web Services'];
      const expectedEnterpriseApps = ['SuccessFactors', 'Workday', 'SAP', 'Databases'];

      for (const name of expectedIntegrationTech) {
        const found = result.extractedSkills.find((s) => s.skillName === name);
        expect(found, `Missing integration skill: ${name}`).toBeDefined();
        expect(found?.skillCategory).toBe('integration_technology');
        expect(found?.matchRule).toBe(MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS);
      }

      for (const name of expectedEnterpriseApps) {
        const found = result.extractedSkills.find((s) => s.skillName === name);
        expect(found, `Missing enterprise integration skill: ${name}`).toBeDefined();
        expect(found?.skillCategory).toBe('enterprise_integration');
        expect(found?.matchRule).toBe(MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS);
      }
    });

    it('respects explicit current-project constraint when stated in JD, while defaulting to MANDATORY_CURRENT_OR_PREVIOUS otherwise', async () => {
      const explicitCurrentJd = `
        Project Role : Security Architect
        Must have skills :Saviynt Identity Platform (must be hands-on in current project)
        Minimum 5 years experience required.
      `;
      const explicitRes = await JDIntelligenceService.analyzeJobDescription('Security Architect', explicitCurrentJd);
      const explicitSaviynt = explicitRes.extractedSkills.find((s) => s.skillName === 'Saviynt Identity Platform');
      expect(explicitSaviynt?.matchRule).toBe(MATCH_RULES.MANDATORY_CURRENT_PROJECT);

      const generalSaviyntRes = await JDIntelligenceService.analyzeJobDescription('Security Architect', saviyntJd);
      const generalSaviynt = generalSaviyntRes.extractedSkills.find((s) => s.skillName === 'Saviynt Identity Platform');
      expect(generalSaviynt?.matchRule).toBe(MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS);
    });

    it('classifies skills correctly into saviynt_capability, integration_technology, and enterprise_integration', async () => {
      const result = await JDIntelligenceService.analyzeJobDescription('Security Architect', saviyntJd);
      
      const onboarding = result.extractedSkills.find((s) => s.skillName === 'Saviynt Application Onboarding');
      expect(onboarding?.skillCategory).toBe('saviynt_capability');

      const scim = result.extractedSkills.find((s) => s.skillName === 'SCIM');
      expect(scim?.skillCategory).toBe('integration_technology');

      const rest = result.extractedSkills.find((s) => s.skillName === 'REST API');
      expect(rest?.skillCategory).toBe('integration_technology');

      const soap = result.extractedSkills.find((s) => s.skillName === 'SOAP');
      expect(soap?.skillCategory).toBe('integration_technology');

      const sap = result.extractedSkills.find((s) => s.skillName === 'SAP GRC');
      expect(sap?.skillCategory).toBe('enterprise_integration');

      const snow = result.extractedSkills.find((s) => s.skillName === 'ServiceNow');
      expect(snow?.skillCategory).toBe('enterprise_integration');
    });

    it('ensures integration technologies and target applications are NOT classified as synonyms of Saviynt', async () => {
      const result = await JDIntelligenceService.analyzeJobDescription('Security Architect', saviyntJd);
      const saviyntSkill = result.extractedSkills.find((s) => s.skillName === 'Saviynt Identity Platform');
      const synLower = (saviyntSkill?.synonyms || []).map((s) => s.toLowerCase());

      expect(synLower).not.toContain('scim');
      expect(synLower).not.toContain('rest api');
      expect(synLower).not.toContain('soap');
      expect(synLower).not.toContain('jdbc');
      expect(synLower).not.toContain('active directory');
      expect(synLower).not.toContain('sap grc');
      expect(synLower).not.toContain('servicenow');
    });

    it('detects Saviynt Certification as preferred and does NOT falsely detect CKA from "packages"', async () => {
      const result = await JDIntelligenceService.analyzeJobDescription('Security Architect', saviyntJd);
      const certNames = result.certificationRequirements.map((c) => c.certificationName);

      expect(certNames).toContain('Saviynt Certification');
      expect(certNames).not.toContain('Certified Kubernetes Administrator (CKA)');

      const saviyntCert = result.certificationRequirements.find((c) => c.certificationName === 'Saviynt Certification');
      expect(saviyntCert?.isMandatory).toBe(false);
      expect(saviyntCert?.verificationTier).toBe('preferred');
    });

    it('strictly eliminates hallucinated skills (AWS, Docker, Prometheus)', async () => {
      const result = await JDIntelligenceService.analyzeJobDescription('Security Architect', saviyntJd);
      const skillNames = result.extractedSkills.map((s) => s.skillName);

      expect(skillNames).toContain('Saviynt Identity Platform');
      expect(skillNames).not.toContain('AWS');
      expect(skillNames).not.toContain('Docker');
      expect(skillNames).not.toContain('Prometheus');
    });
  });

  describe('7. Real-World AI / ML Engineer Extraction Forensic Test', () => {
    const aiMlJd = `
Project Role Description : Develops applications and systems that utilize AI tools, Cloud AI services, with proper cloud or on-prem application pipeline with production ready quality. Be able to apply GenAI models as part of the solution. Could also include but not limited to deep learning, neural networks, chatbots, image processing.

Must have skills :Machine Learning (ML)

Good to have skills:NA
Minimum 3 year(s) of experience is required

Educational Qualification:15 years full time education

Summary:
As an AI / ML Engineer, a typical day involves designing and building advanced applications and systems that leverage artificial intelligence technologies and cloud-based AI services. The role requires managing end-to-end application pipelines, ensuring solutions are production-ready and scalable. Daily activities may include integrating generative AI models into projects, working with deep learning frameworks, developing neural network architectures, and implementing intelligent systems such as chatbots and image processing tools. Collaboration with cross-functional teams to align AI solutions with business needs and continuous refinement of models to enhance performance are also key aspects of the role.

Roles & Responsibilities:

- Expected to perform independently and become an SME.
- Required active participation/contribution in team discussions.
- Contribute in providing solutions to work related problems.
- Collaborate with stakeholders to understand project requirements and translate them into technical solutions.
- Continuously monitor and optimize AI models and systems to maintain high performance and reliability.
- Document technical designs, processes, and best practices to support knowledge sharing within the team.
- Assist junior team members by providing guidance and support to foster their professional growth.

Professional & Technical Skills:
Must To Have Skills:
Proficiency in Machine Learning (ML).
- Strong knowledge of various machine learning algorithms and their practical applications.
- Experience with cloud platforms and AI services to deploy scalable machine learning solutions.
- Familiarity with deep learning techniques including neural networks and generative AI models.
- Ability to work with data preprocessing, feature engineering, and model evaluation methods.
- Competence in programming languages commonly used in AI and machine learning projects.

Additional Information:

- The candidate should have minimum 3 years of experience in Machine Learning (ML).
- This position is based at our Coimbatore office.
- A 15 years full time education is required.
    `;

    it('extracts AI / ML Engineer title from summary, overrides stale cross-domain title, and sets Machine Learning Engineering job family', async () => {
      const resultBlank = await JDIntelligenceService.analyzeJobDescription('', aiMlJd);
      expect(resultBlank.title).toBe('AI / ML Engineer');
      expect(resultBlank.domain).toBe('data_ai');
      expect(resultBlank.jobFamily).toBe('Machine Learning Engineering');
      expect(resultBlank.alternateDesignations).toContain('Machine Learning Engineer');

      // Also verify stale title from previous Security Architect analysis is overridden when cross-domain
      const resultStale = await JDIntelligenceService.analyzeJobDescription('Security Architect', aiMlJd);
      expect(resultStale.title).toBe('AI / ML Engineer');
      expect(resultStale.jobFamily).toBe('Machine Learning Engineering');
    });

    it('extracts 3 years min exp, null max exp, Coimbatore location, and 15 years full-time education', async () => {
      const result = await JDIntelligenceService.analyzeJobDescription('', aiMlJd);
      expect(result.minExperienceYears).toBe(3);
      expect(result.maxExperienceYears).toBeNull();
      expect(result.experienceConflict?.detected).toBeFalsy();
      expect(result.location).toBe('Coimbatore');
      expect(result.educationRequirements[0]?.degreeLevel).toBe('15 years full-time education');
      expect(result.educationRequirements[0]?.fieldOfStudy).toBe('');
    });

    it('extracts Machine Learning as primary mandatory skill (MANDATORY_CURRENT_OR_PREVIOUS) and supporting AI/ML skills as optional', async () => {
      const result = await JDIntelligenceService.analyzeJobDescription('', aiMlJd);
      const mlSkill = result.extractedSkills.find((s) => s.skillName === 'Machine Learning');
      expect(mlSkill).toBeDefined();
      expect(mlSkill?.matchRule).toBe(MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS);

      // Only Machine Learning should be mandatory by default
      const mandatorySkills = result.extractedSkills.filter((s) => s.matchRule.startsWith('mandatory'));
      expect(mandatorySkills.map((s) => s.skillName)).toEqual(['Machine Learning']);

      // Supporting AI/ML skills from JD must all be extracted as optional
      const expectedOptional = [
        'Generative AI',
        'Deep Learning',
        'Neural Networks',
        'Chatbots',
        'Image Processing',
        'Data Preprocessing',
        'Feature Engineering',
        'Model Evaluation',
        'Cloud AI Services',
        'AI / ML Pipelines',
      ];
      for (const name of expectedOptional) {
        const found = result.extractedSkills.find((s) => s.skillName === name);
        expect(found, `Expected skill ${name} to be extracted`).toBeDefined();
        expect(found?.matchRule).toBe(MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS);
      }
    });
  });

  describe('8. Cross-Domain Universal Extraction Verification (Sales, Accounts, Developer, QA Testing, DevOps, Recruiter)', () => {
    it('extracts Sales JD universally including unseen tools (HubSpot, Cold Calling, B2B Sales, Salesforce)', async () => {
      const salesJd = `
        Job Title: Senior B2B Sales Executive
        Must have skills : B2B Sales, Salesforce CRM, Lead Generation
        Good to have skills : HubSpot, Cold Calling
        Minimum 4 years of experience is required. Location: Mumbai.
        Summary:
        As a Senior B2B Sales Executive, you will drive enterprise pipeline and close SaaS deals.
        Requirements:
        - Proven experience with Pipeline Management, Account Management, and Quota Attainment.
      `;
      const result = await JDIntelligenceService.analyzeJobDescription('', salesJd);
      expect(result.title).toBe('Senior B2B Sales Executive');
      expect(result.domain).toBe('sales_marketing');
      expect(result.location).toBe('Mumbai');
      expect(result.minExperienceYears).toBe(4);
      expect(result.maxExperienceYears).toBeNull();

      const names = result.extractedSkills.map((s) => s.skillName);
      expect(names).toContain('B2B Sales');
      expect(names).toContain('Salesforce');
      expect(names).toContain('Lead Generation');
      expect(names).toContain('HubSpot');
      expect(names).toContain('Cold Calling');

      const hubspot = result.extractedSkills.find((s) => s.skillName === 'HubSpot');
      expect(hubspot?.matchRule).toBe(MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS);
      const b2b = result.extractedSkills.find((s) => s.skillName === 'B2B Sales');
      expect(b2b?.matchRule).toBe(MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS);
    });

    it('extracts Accounts / Finance JD universally (Tally Prime, GST Filing, Accounts Payable, Bank Reconciliation, SAP FICO)', async () => {
      const accountsJd = `
        Role: Senior Accounts Executive
        Must have skills : Tally Prime, GST Filing, Accounts Payable
        Good to have skills : Zoho Books, SAP FICO
        Experience: 3 - 6 years. Location: Chennai.
        Technical Skills:
        - Strong hands-on experience in TDS, Bank Reconciliation, General Ledger, and Statutory Audit.
      `;
      const result = await JDIntelligenceService.analyzeJobDescription('', accountsJd);
      expect(result.title).toBe('Senior Accounts Executive');
      expect(result.domain).toBe('finance_accounting');
      expect(result.minExperienceYears).toBe(3);
      expect(result.maxExperienceYears).toBe(6);
      expect(result.location).toBe('Chennai');

      const names = result.extractedSkills.map((s) => s.skillName);
      expect(names).toContain('Tally Prime');
      expect(names).toContain('GST Filing');
      expect(names).toContain('Accounts Payable');
      expect(names).toContain('Zoho Books');
      expect(names).toContain('SAP FICO');
      expect(names).toContain('TDS');
      expect(names).toContain('Bank Reconciliation');
    });

    it('extracts QA / Testing JD universally (Selenium, Playwright, Cypress, Postman, JMeter, TestNG)', async () => {
      const qaJd = `
        Job Title: QA Automation Engineer
        Must have skills : Selenium, Java, TestNG
        Good to have skills : Playwright, Cypress
        Minimum 3 years experience. Location: Pune.
        Requirements:
        - Hands-on experience with Postman, JMeter, API Testing, and Regression Testing.
      `;
      const result = await JDIntelligenceService.analyzeJobDescription('', qaJd);
      expect(result.title).toBe('QA Automation Engineer');
      expect(result.domain).toBe('it_software');
      expect(result.jobFamily).toBe('QA & Automation Testing');

      const names = result.extractedSkills.map((s) => s.skillName);
      expect(names).toContain('Selenium');
      expect(names).toContain('Java');
      expect(names).toContain('TestNG');
      expect(names).toContain('Playwright');
      expect(names).toContain('Cypress');
      expect(names).toContain('Postman');
      expect(names).toContain('JMeter');
    });

    it('extracts DevOps JD universally (Terraform, Kubernetes, ArgoCD, Helm, Prometheus, Grafana)', async () => {
      const devopsJd = `
        Job Title: DevOps Platform Engineer
        Must have skills : Kubernetes, Terraform, Docker
        Good to have skills : ArgoCD, Helm
        Experience: 4 - 7 years. Location: Hyderabad.
        Technical Skills:
        - Expertise in Prometheus, Grafana, Ansible, and GitHub Actions.
      `;
      const result = await JDIntelligenceService.analyzeJobDescription('', devopsJd);
      expect(result.title).toBe('DevOps Platform Engineer');
      expect(result.domain).toBe('cloud_devops');

      const names = result.extractedSkills.map((s) => s.skillName);
      expect(names).toContain('Kubernetes');
      expect(names).toContain('Terraform');
      expect(names).toContain('Docker');
      expect(names).toContain('ArgoCD');
      expect(names).toContain('Helm');
      expect(names).toContain('Prometheus');
      expect(names).toContain('Grafana');
      expect(names).toContain('Ansible');
    });

    it('extracts Recruiter / HR JD universally (Boolean Search, Naukri, LinkedIn Recruiter, Greenhouse, Workday)', async () => {
      const hrJd = `
        Job Title: Senior IT Recruiter
        Must have skills : Technical Sourcing, Boolean Search, Naukri
        Good to have skills : Greenhouse, Workday
        Experience: 2 - 5 years. Location: Bengaluru.
        Responsibilities:
        - Hands-on experience with LinkedIn Recruiter, Candidate Screening, and Offer Negotiation.
      `;
      const result = await JDIntelligenceService.analyzeJobDescription('', hrJd);
      expect(result.title).toBe('Senior IT Recruiter');
      expect(result.domain).toBe('hr_recruitment');
      expect(result.jobFamily).toBe('Talent Acquisition');

      const names = result.extractedSkills.map((s) => s.skillName);
      expect(names).toContain('Boolean Search');
      expect(names).toContain('Naukri');
      expect(names).toContain('Greenhouse');
      expect(names).toContain('Workday');
      expect(names).toContain('LinkedIn Recruiter');
    });

    it('extracts Full Stack Developer JD universally (Spring Boot, React, Kafka, Redis, PostgreSQL)', async () => {
      const devJd = `
        Job Title: Senior Full Stack Developer
        Must have skills : Java, Spring Boot, React
        Good to have skills : Kafka, Redis
        Minimum 5 years experience.
        Requirements:
        - Proficiency in TypeScript, PostgreSQL, REST API, and Microservices.
      `;
      const result = await JDIntelligenceService.analyzeJobDescription('', devJd);
      expect(result.title).toBe('Senior Full Stack Developer');
      expect(result.domain).toBe('it_software');

      const names = result.extractedSkills.map((s) => s.skillName);
      expect(names).toContain('Java');
      expect(names).toContain('Spring Boot');
      expect(names).toContain('React');
      expect(names).toContain('Apache Kafka');
      expect(names).toContain('Redis');
      expect(names).toContain('TypeScript');
      expect(names).toContain('PostgreSQL');
      expect(names).toContain('REST API');
      expect(names).toContain('Microservices');
    });

    it('extracts natural prose Fullstack JD without Must-have colons (Next.js, Tailwind CSS, MongoDB, GraphQL)', async () => {
      const proseFullstack = `
        Full Stack Developer
        Location: Hyderabad
        Experience: 3 - 5 years
        About the Role:
        We are looking for a Full Stack Developer to build modern web applications.
        Requirements:
        - 3+ years of experience with React, Next.js, TypeScript, and Node.js.
        - Strong understanding of MongoDB, PostgreSQL, GraphQL, and Redis.
        - Exposure to Amazon S3, Docker, and Tailwind CSS.
      `;
      const result = await JDIntelligenceService.analyzeJobDescription('', proseFullstack);
      expect(result.title).toBe('Full Stack Developer');
      expect(result.domain).toBe('it_software');
      expect(result.jobFamily).toBe('Full Stack Development');

      const names = result.extractedSkills.map((s) => s.skillName);
      expect(names).toContain('React');
      expect(names).toContain('Next.js');
      expect(names).toContain('MongoDB');
      expect(names).toContain('PostgreSQL');
      expect(names).toContain('GraphQL');
      expect(names).toContain('Amazon S3');
      expect(names).toContain('Tailwind CSS');
      expect(names).not.toContain('SQL');
    });

    it('extracts natural prose Cybersecurity SOC & AppSec JD (OWASP Top 10, CrowdStrike, Burp Suite, Nessus, ISO 27001)', async () => {
      const socJd = `
        Cybersecurity Analyst (SOC & AppSec)
        Minimum 4 years of experience. Location: Chennai.
        Responsibilities:
        - Monitor security alerts using SIEM platforms such as Splunk and CrowdStrike.
        - Conduct vulnerability assessment and penetration testing using Burp Suite and Nessus.
        Requirements:
        - Strong understanding of OWASP Top 10, Firewalls, Incident Response, and ISO 27001.
      `;
      const result = await JDIntelligenceService.analyzeJobDescription('', socJd);
      expect(result.title).toBe('Cybersecurity Analyst (SOC & AppSec)');
      expect(result.domain).toBe('cybersecurity');
      expect(result.jobFamily).toBe('Security Operations (SOC)');

      const names = result.extractedSkills.map((s) => s.skillName);
      expect(names).toContain('CrowdStrike');
      expect(names).toContain('Burp Suite');
      expect(names).toContain('Nessus');
      expect(names).toContain('OWASP Top 10');
      expect(names).toContain('ISO 27001');
      expect(names).toContain('Incident Response');
    });

    it('extracts completely uncatalogued roles like UI/UX Designer (Figma, Sketch, Wireframing, Design Systems)', async () => {
      const designJd = `
        Senior UI/UX Designer
        Experience: 4-6 years in Bengaluru.
        Requirements:
        - Proficiency in Figma, Adobe XD, Sketch, and Prototyping.
        - Strong experience in Wireframing, User Research, and Design Systems.
      `;
      const result = await JDIntelligenceService.analyzeJobDescription('', designJd);
      expect(result.title).toBe('Senior UI/UX Designer');
      expect(result.jobFamily).toBe('Product & UI/UX Design');

      const names = result.extractedSkills.map((s) => s.skillName);
      expect(names).toContain('Figma');
      expect(names).toContain('Adobe XD');
      expect(names).toContain('Sketch');
      expect(names).toContain('Wireframing');
      expect(names).toContain('User Research');
      expect(names).toContain('Design Systems');
    });

    it('classifies Front Desk Executive JD with physical security/access-control words as general_professional and extracts relevant skills', async () => {
      const frontDeskJd = `
        Front Desk Executive
        Job description
        Greet visitors, clients and candidates courteously, confirm their appointments and notify the relevant employees promptly.
        Register every visitor in the visitor management system or register, issue and collect visitor passes, and follow the company's security and access-control procedures.
        Keep the reception and waiting area clean, organised and presentable at all times.
        Coordinate with security staff on visitor entry, exit and any unusual situations. Call and correspondence handling
        Answer and route incoming calls on the main board line, take accurate messages and follow up where required.
        Manage the general reception mailbox and respond to routine queries or forward them to the right team.
        Receive, log and distribute couriers, letters and parcels, and dispatch outgoing courier items with proper records.
      `;
      const result = await JDIntelligenceService.analyzeJobDescription('Front Desk Executive', frontDeskJd);
      expect(result.title).toBe('Front Desk Executive');
      expect(result.domain).toBe('general_professional');
      expect(result.jobFamily).toBe('Office & Facilities Management');

      const names = result.extractedSkills.map((s) => s.skillName);
      expect(names).not.toContain('Cybersecurity Specialist');
      expect(names).toContain('Front Desk & Reception Operations');
      expect(names).toContain('Visitor Management');
      expect(names).toContain('Call Handling & Routing');
      expect(names).toContain('Email & Correspondence Management');
      expect(names).toContain('Courier & Mailroom Management');
    });

    it('extracts Customer Service Executive designation without "for the" and parses CTC range (2 Lack CTC to 4.5 Lack CTC)', async () => {
      const cseJd = `
        Job description
        Amazon Process is hiring for the Customer Service Executive.
        Post: Customer Service Executive / Customer Support Executive (Blended Process)
        Process:- Voice Process / Chat Process (Blended Process)
        Note:- Work From Office.
        Salary :- 2 Lack CTC to 4.5 Lack CTC
        Fresher Can Apply
        Language Mandatory:-
        Hindi & English Communication.
        Roles and Responsibilities
        This is a premium Voice process for enterprise business of our telecom partner (Customer Service)
        Grad with Relevant experience (Chat/ Voice Customer service Exp) mandate .
        Flexible to work in any shift Rotational .
      `;
      const result = await JDIntelligenceService.analyzeJobDescription('', cseJd);
      expect(result.title).toBe('Customer Service Executive');
      expect(result.domain).toBe('general_professional');
      expect(result.jobFamily).toBe('Customer Support & Help Desk');
      expect(result.minSalaryLPA).toBe(2);
      expect(result.maxSalaryLPA).toBe(4.5);

      const names = result.extractedSkills.map((s) => s.skillName);
      expect(names).toContain('Customer Support & Helpdesk');
      expect(names).toContain('Voice Process');
      expect(names).toContain('Chat Process');
      expect(names).toContain('Blended Process');
      expect(names).toContain('English Communication');
      expect(names).toContain('Hindi Communication');
    });
  });
});
