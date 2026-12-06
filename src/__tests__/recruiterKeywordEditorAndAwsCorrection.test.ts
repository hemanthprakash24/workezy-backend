import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { JDIntelligenceService } from '../services/jdIntelligence.js';
import { SkillKnowledgeService } from '../services/skillKnowledgeService.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { MATCH_RULES } from '../config/constants.js';

describe('Workessy — Universal JD Keyword Intelligence Correction & Recruiter Keyword Editor Suite', () => {
  const sampleAwsJd = `
Job description
We are seeking a Senior AWS Migration Engineer with Gen AI expertise to lead the end-to-end
migration of on-premises applications to AWS while integrating modern AI capabilities into cloud
workloads. The ideal candidate will combine strong cloud architecture skills with hands-on experience in
AWS migration tools, automation and emerging Generative AI services to deliver scalable, secure and
cost-optimized solutions.

Responsibilities
 Lead end-to-end migration of on-prem applications to AWS using Rehost, Replatform and Refactor
approaches
 Assess existing infrastructure, identify dependencies and define migration strategy
 Design scalable, secure and cost-optimized AWS architectures
 Perform hands-on work with AWS migration tools such as AWS Application Migration Service
(MGN), AWS Database Migration Service (DMS), AWS DataSync and Snowball
 Build and manage infrastructure using Infrastructure as Code with Terraform or CloudFormation
 Automate deployment pipelines using CI/CD tools including GitLab CI, Jenkins and CodePipeline
 Implement monitoring and logging using CloudWatch, CloudTrail and Prometheus
 Integrate AI/ML capabilities into cloud workloads such as chatbots, automation and data insights
 Apply Generative AI services in AWS including Amazon Bedrock, SageMaker and OpenAI APIs
 Drive AI-driven automation in DevOps and migration processes

Requirements
 5 to 8 years of professional experience in cloud engineering and migration
 Expertise in AWS compute services including EC2, Lambda and ECS/EKS
 Proficiency in AWS storage services such as S3, EBS and EFS
 Knowledge of AWS database services including RDS, Aurora and DynamoDB
 Background in AWS networking with VPC, VPN and Direct Connect
 Skills in AWS security services including IAM, KMS and Secrets Manager
 Hands-on experience with AWS migration tools such as MGN, DMS and DataSync/Snowball
 Competency in Infrastructure as Code using Terraform or CloudFormation
 Familiarity with CI/CD tools including GitLab CI, Jenkins and CodePipeline
 Understanding of monitoring and logging tools such as CloudWatch, CloudTrail and Prometheus
 Basic to intermediate exposure to Generative AI services including Amazon Bedrock, SageMaker and
OpenAI APIs
 Knowledge of prompt engineering and LLM-based application use cases
`;

  // ==========================================================================
  // 1. EXACT JOB TITLE, DOMAIN & FIELD EXTRACTION ACCURACY
  // ==========================================================================
  describe('1. Exact Job Title, Domain & Field Extraction Accuracy', () => {
    it('preserves exact verbatim title without oversimplification', async () => {
      const extracted = await JDIntelligenceService.analyzeJobDescription('', sampleAwsJd);
      expect(extracted.title).toBe('Senior AWS Migration Engineer with Gen AI Expertise');
      expect(extracted.domain).toBe('cloud_devops');
      expect(extracted.domainDisplayName).toBe('Cloud, DevOps & Infrastructure');
    });

    it('extracts explicit 5-8 years experience range', async () => {
      const extracted = await JDIntelligenceService.analyzeJobDescription('', sampleAwsJd);
      expect(extracted.minExperienceYears).toBe(5);
      expect(extracted.maxExperienceYears).toBe(8);
      expect(extracted.isExperienceUnspecified).toBe(false);
    });

    it('leaves location blank when not specified in JD text (never defaults to Bengaluru)', async () => {
      const extracted = await JDIntelligenceService.analyzeJobDescription('', sampleAwsJd);
      expect(extracted.location).toBe('');
    });

    it('excludes unrelated alternate designations such as SRE or Platform Engineer', async () => {
      const extracted = await JDIntelligenceService.analyzeJobDescription('', sampleAwsJd);
      const lowerAlternates = (extracted.alternateDesignations || []).map((d) => d.toLowerCase());
      expect(lowerAlternates).not.toContain('sre');
      expect(lowerAlternates).not.toContain('site reliability engineer');
      expect(lowerAlternates).not.toContain('platform engineer');
      expect(lowerAlternates.some((d) => d.includes('migration'))).toBe(true);
    });
  });

  // ==========================================================================
  // 2. SKILL TAXONOMY, ENTITY SEPARATION & FALSE SYNONYM REMOVAL
  // ==========================================================================
  describe('2. Skill Taxonomy, Entity Separation & False Synonym Removal', () => {
    it('separates AWS Migration tools as distinct canonical entities (not synonyms)', () => {
      // AWS MGN and AWS DMS must NOT be synonyms of each other
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS MGN', 'AWS DMS')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS Application Migration Service', 'AWS Database Migration Service')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS DataSync', 'AWS Snowball')).toBe(false);

      // True synonyms of MGN and DMS must match
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS Application Migration Service', 'AWS MGN')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS Database Migration Service', 'AWS DMS')).toBe(true);
    });

    it('separates migration strategies from migration tools', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Rehost', 'AWS MGN')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Replatform', 'AWS DMS')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Refactor', 'Rehost')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Rehost', 'Lift and Shift')).toBe(true);
    });

    it('separates Generative AI entities (Bedrock != SageMaker != OpenAI APIs)', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon Bedrock', 'Amazon SageMaker')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon Bedrock', 'OpenAI APIs')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('SageMaker', 'OpenAI')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon Bedrock', 'Bedrock')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon SageMaker', 'SageMaker')).toBe(true);
    });

    it('separates AWS Lambda from generic Serverless', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS Lambda', 'AWS Lambda Function')).toBe(true);
      // Generic Serverless paradigm must not automatically equal AWS Lambda
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS Lambda', 'Serverless')).toBe(false);
    });

    it('separates CI/CD pipeline tools (GitLab CI != Jenkins != AWS CodePipeline)', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('GitLab CI', 'Jenkins')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Jenkins', 'AWS CodePipeline')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('GitLab CI', 'AWS CodePipeline')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('GitLab CI', 'GitLab-CI')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Jenkins', 'Jenkins CI')).toBe(true);
    });

    it('separates Monitoring & Logging tools (CloudWatch != CloudTrail != Prometheus)', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon CloudWatch', 'AWS CloudTrail')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('CloudWatch', 'Prometheus')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('CloudTrail', 'Prometheus')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon CloudWatch', 'CloudWatch')).toBe(true);
    });

    it('prevents parent cloud platform experience from satisfying child services', () => {
      // General AWS does not prove AWS DMS or EC2
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon Web Services', 'AWS DMS')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS', 'Amazon EC2')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS', 'Amazon Bedrock')).toBe(false);
      // But AWS is equivalent to AWS Cloud / Amazon Web Services
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS', 'Amazon Web Services')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS', 'AWS Cloud')).toBe(true);
    });

    it('enforces strict entity separation for all 13 AWS independent services', () => {
      // 1. ECS != EKS
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon ECS', 'Amazon EKS')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('ECS', 'EKS')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon ECS', 'ECS')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon EKS', 'EKS')).toBe(true);

      // 2. RDS != DynamoDB != Aurora
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon RDS', 'Amazon DynamoDB')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('RDS', 'DynamoDB')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon RDS', 'Amazon Aurora')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon Aurora', 'Amazon DynamoDB')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon RDS', 'RDS')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon Aurora', 'Aurora')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon DynamoDB', 'DynamoDB')).toBe(true);

      // 3. EBS != EFS
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon EBS', 'Amazon EFS')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('EBS', 'EFS')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon EBS', 'EBS')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon EFS', 'EFS')).toBe(true);

      // 4. IAM != KMS != Secrets Manager
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS IAM', 'AWS KMS')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('IAM', 'KMS')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS KMS', 'AWS Secrets Manager')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS IAM', 'AWS Secrets Manager')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS IAM', 'IAM')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS KMS', 'KMS')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS Secrets Manager', 'Secrets Manager')).toBe(true);

      // 5. VPC != VPN != Direct Connect
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon VPC', 'VPN')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon VPC', 'AWS Direct Connect')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('VPN', 'AWS Direct Connect')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon VPC', 'VPC')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS Direct Connect', 'Direct Connect')).toBe(true);
    });

    it('enforces strict separation for migration strategies (Rehost != Replatform != Refactor)', () => {
      // Rehost != Replatform
      expect(SkillKnowledgeService.areSkillsEquivalent('Rehost', 'Replatform')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Replatform', 'Refactor')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Rehost', 'Refactor')).toBe(false);

      // True synonyms of each strategy match
      expect(SkillKnowledgeService.areSkillsEquivalent('Rehost', 'Lift and Shift')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Replatform', 'Lift, Tinker and Shift')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Refactor', 'Re-architect')).toBe(true);
    });

    it('enforces strict separation between generic VPN and AWS VPN', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('VPN', 'AWS VPN')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Virtual Private Network', 'AWS VPN')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Generic VPN', 'AWS VPN')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS VPN', 'AWS Site-to-Site VPN')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS VPN', 'AWS Client VPN')).toBe(true);
    });

    it('prevents general AWS experience from satisfying AWS Cloud Architecture', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('Amazon Web Services', 'AWS Cloud Architecture')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS', 'AWS Cloud Architecture')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS Cloud', 'AWS Cloud Architecture')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS Architecture', 'AWS Cloud Architecture')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('AWS Solutions Architecture', 'AWS Cloud Architecture')).toBe(true);
    });

    it('normalizes OpenAI APIs vs Organization vs LLMs (no false equivalence)', () => {
      expect(SkillKnowledgeService.areSkillsEquivalent('OpenAI', 'OpenAI APIs')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('Large Language Models', 'OpenAI APIs')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('LLMs', 'OpenAI APIs')).toBe(false);
      expect(SkillKnowledgeService.areSkillsEquivalent('OpenAI', 'Large Language Models')).toBe(false);

      // True developer API synonyms
      expect(SkillKnowledgeService.areSkillsEquivalent('OpenAI APIs', 'OpenAI API')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('OpenAI APIs', 'ChatGPT API')).toBe(true);
      expect(SkillKnowledgeService.areSkillsEquivalent('Large Language Models', 'LLMs')).toBe(true);
    });
  });

  // ==========================================================================
  // 3. MATCHING ENGINE SAFEGUARDS
  // ==========================================================================
  describe('3. Matching Engine Safeguards', () => {
    it('fails when candidate has general AWS but lacks mandatory AWS DMS', () => {
      const reqSkills = [
        {
          skillName: 'AWS Database Migration Service (DMS)',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 10,
          synonyms: ['AWS DMS', 'Database Migration Service'],
          groupType: 'single' as const,
        },
      ];

      const candSkills = [
        {
          skillName: 'Amazon Web Services',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 5,
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills, reqSkills);
      expect(result.mandatoryPassed).toBe(false);
      expect(result.skillMatches[0].ruleSatisfied).toBe(false);
    });

    it('fails when candidate has AWS EC2 but lacks mandatory AWS DMS', () => {
      const reqSkills = [
        {
          skillName: 'AWS Database Migration Service (DMS)',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 10,
          synonyms: ['AWS DMS', 'Database Migration Service'],
          groupType: 'single' as const,
        },
      ];

      const candSkills = [
        {
          skillName: 'Amazon EC2',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 5,
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills, reqSkills);
      expect(result.mandatoryPassed).toBe(false);
    });

    it('fails when candidate has Bedrock but requirement is SageMaker', () => {
      const reqSkills = [
        {
          skillName: 'Amazon SageMaker',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
          weight: 8,
          synonyms: ['SageMaker', 'AWS SageMaker'],
          groupType: 'single' as const,
        },
      ];

      const candSkills = [
        {
          skillName: 'Amazon Bedrock',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 2,
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills, reqSkills);
      expect(result.mandatoryPassed).toBe(false);
    });

    it('matches CloudFormation for Terraform ONLY when explicitly approved in acceptableAlternatives', () => {
      // Scenario A: CloudFormation explicitly approved as OR alternative
      const reqApproved = [
        {
          skillName: 'Terraform',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
          weight: 9,
          synonyms: ['IaC Terraform', 'HashiCorp Terraform'],
          groupType: 'or_alternative' as const,
          acceptableAlternatives: ['AWS CloudFormation'],
        },
      ];

      const candCfn = [
        {
          skillName: 'AWS CloudFormation',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 3,
        },
      ];

      const resApproved = MatchingEngine.evaluateSkillMatchItems(candCfn, reqApproved);
      expect(resApproved.mandatoryPassed).toBe(true);
      expect(resApproved.skillMatches[0].ruleSatisfied).toBe(true);
      expect(resApproved.skillMatches[0].matchedAlternative).toBe('AWS CloudFormation');

      // Scenario B: Unapproved alternative (Pulumi without recruiter approval) must NOT match
      const reqNotApproved = [
        {
          skillName: 'Terraform',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
          weight: 9,
          synonyms: ['IaC Terraform', 'HashiCorp Terraform'],
          groupType: 'single' as const,
          acceptableAlternatives: [], // Recruiter did NOT approve Pulumi
        },
      ];

      const candPulumi = [
        {
          skillName: 'Pulumi',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 2,
        },
      ];

      const resNotApproved = MatchingEngine.evaluateSkillMatchItems(candPulumi, reqNotApproved);
      expect(resNotApproved.mandatoryPassed).toBe(false);
    });

    it('Azure does NOT satisfy mandatory AWS Cloud Architecture without an approved alternative', () => {
      const reqSkills = [
        {
          skillName: 'AWS Cloud Architecture',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 10,
          synonyms: ['Amazon Web Services', 'AWS Cloud'],
          acceptableAlternatives: [], // No approved alternatives!
          groupType: 'single' as const,
        },
      ];

      const candSkills = [
        {
          skillName: 'Microsoft Azure',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 6,
          projectEvidence: ['Designed Azure cloud infrastructure solutions.'],
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);
      expect(result.mandatoryPassed).toBe(false);
      expect(result.skillMatches[0].ruleSatisfied).toBe(false);
      expect(result.skillMatches[0].evidenceStrength).toBe('missing');
    });

    it('candidate with ONLY ECS does NOT satisfy mandatory EKS', () => {
      const reqSkills = [
        {
          skillName: 'Amazon EKS',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 9,
          synonyms: ['EKS', 'Elastic Kubernetes Service'],
          groupType: 'single' as const,
        },
      ];

      const candSkills = [
        {
          skillName: 'Amazon ECS',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 4,
          projectEvidence: ['Managed container tasks in Amazon ECS.'],
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);
      expect(result.mandatoryPassed).toBe(false);
      expect(result.skillMatches[0].ruleSatisfied).toBe(false);
    });

    it('candidate with ONLY RDS does NOT satisfy mandatory DynamoDB', () => {
      const reqSkills = [
        {
          skillName: 'Amazon DynamoDB',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 9,
          synonyms: ['DynamoDB'],
          groupType: 'single' as const,
        },
      ];

      const candSkills = [
        {
          skillName: 'Amazon RDS',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 5,
          projectEvidence: ['Managed PostgreSQL RDS instances.'],
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);
      expect(result.mandatoryPassed).toBe(false);
      expect(result.skillMatches[0].ruleSatisfied).toBe(false);
    });

    it('candidate with ONLY EBS does NOT satisfy mandatory EFS', () => {
      const reqSkills = [
        {
          skillName: 'Amazon EFS',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 8,
          synonyms: ['EFS'],
          groupType: 'single' as const,
        },
      ];

      const candSkills = [
        {
          skillName: 'Amazon EBS',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 4,
          projectEvidence: ['Configured EBS GP3 volumes.'],
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);
      expect(result.mandatoryPassed).toBe(false);
      expect(result.skillMatches[0].ruleSatisfied).toBe(false);
    });

    it('candidate with ONLY IAM does NOT satisfy mandatory KMS', () => {
      const reqSkills = [
        {
          skillName: 'AWS KMS',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 8,
          synonyms: ['KMS'],
          groupType: 'single' as const,
        },
      ];

      const candSkills = [
        {
          skillName: 'AWS IAM',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 5,
          projectEvidence: ['Created IAM roles and policies.'],
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);
      expect(result.mandatoryPassed).toBe(false);
      expect(result.skillMatches[0].ruleSatisfied).toBe(false);
    });

    it('fails AND composite group when one component is absent', () => {
      const reqComposite = [
        {
          skillName: 'AWS Migration & GenAI',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 10,
          groupType: 'and_composite' as const,
          compositeSkills: ['AWS Cloud Migration', 'Amazon Bedrock'],
        },
      ];

      // Candidate only has Migration, missing Bedrock
      const candPartial = [
        {
          skillName: 'AWS Cloud Migration',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 4,
        },
      ];

      const res = MatchingEngine.evaluateSkillMatchItems(candPartial, reqComposite);
      expect(res.mandatoryPassed).toBe(false);
      expect(res.skillMatches[0].reason).toContain('Missing required components');
    });

    it('does not reject candidate when a preferred skill is missing', () => {
      const reqSkills = [
        {
          skillName: 'Amazon EC2',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
          weight: 9,
          synonyms: ['EC2'],
          groupType: 'single' as const,
        },
        {
          skillName: 'Prometheus',
          matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
          weight: 6,
          synonyms: ['Prometheus Monitoring'],
          groupType: 'single' as const,
        },
      ];

      const candSkills = [
        {
          skillName: 'Amazon EC2',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 4,
        },
      ];

      const res = MatchingEngine.evaluateSkillMatchItems(candSkills, reqSkills);
      // Mandatory passed because only EC2 is mandatory!
      expect(res.mandatoryPassed).toBe(true);
      expect(res.skillMatches.find((s) => s.skillName === 'Amazon EC2')?.ruleSatisfied).toBe(true);
      expect(res.skillMatches.find((s) => s.skillName === 'Prometheus')?.ruleSatisfied).toBe(false);
    });

    it('candidate with Rehost does NOT satisfy mandatory Replatform', () => {
      const reqSkills = [
        {
          skillName: 'Replatform',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 9,
          synonyms: ['Lift, Tinker and Shift'],
          groupType: 'single' as const,
        },
      ];

      const candSkills = [
        {
          skillName: 'Rehost',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 4,
          projectEvidence: ['Performed lift-and-shift migration of on-prem servers to EC2.'],
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);
      expect(result.mandatoryPassed).toBe(false);
      expect(result.skillMatches[0].ruleSatisfied).toBe(false);
    });

    it('candidate with generic VPN does NOT satisfy mandatory AWS VPN', () => {
      const reqSkills = [
        {
          skillName: 'AWS VPN',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 8,
          synonyms: ['AWS Client VPN', 'AWS Site-to-Site VPN'],
          groupType: 'single' as const,
        },
      ];

      const candSkills = [
        {
          skillName: 'VPN',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 3,
          projectEvidence: ['Configured office router IPsec VPN.'],
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);
      expect(result.mandatoryPassed).toBe(false);
      expect(result.skillMatches[0].ruleSatisfied).toBe(false);
    });

    it('candidate with general AWS platform experience alone does NOT satisfy mandatory AWS Cloud Architecture', () => {
      const reqSkills = [
        {
          skillName: 'AWS Cloud Architecture',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 10,
          synonyms: ['AWS Architecture', 'AWS Solutions Architecture'],
          groupType: 'single' as const,
        },
      ];

      const candSkills = [
        {
          skillName: 'Amazon Web Services',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 5,
          responsibilityEvidence: ['General administration of AWS cloud resources.'],
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);
      expect(result.mandatoryPassed).toBe(false);
      expect(result.skillMatches[0].ruleSatisfied).toBe(false);
      expect(result.skillMatches[0].reason).toContain('General AWS platform experience alone does not prove Cloud Architecture experience');
    });

    it('candidate with Large Language Models does NOT satisfy mandatory OpenAI APIs', () => {
      const reqSkills = [
        {
          skillName: 'OpenAI APIs',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 8,
          synonyms: ['OpenAI API', 'ChatGPT API'],
          groupType: 'single' as const,
        },
      ];

      const candSkills = [
        {
          skillName: 'Large Language Models',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 2,
          projectEvidence: ['Read literature on transformer models and prompt engineering.'],
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);
      expect(result.mandatoryPassed).toBe(false);
      expect(result.skillMatches[0].ruleSatisfied).toBe(false);
    });

    it('candidate with AWS Cloud Architecture and verifiable design evidence satisfies requirement with strong evidence', () => {
      const reqSkills = [
        {
          skillName: 'AWS Cloud Architecture',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 10,
          synonyms: ['AWS Architecture', 'AWS Solutions Architecture'],
          groupType: 'single' as const,
        },
      ];

      const candSkills = [
        {
          skillName: 'AWS Cloud Architecture',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsExperience: 6,
          responsibilityEvidence: [
            'Designed scalable, multi-region AWS architectures with high availability.',
            'Conducted infrastructure assessment and dependency mapping for 50+ enterprise apps.',
            'Implemented Well-Architected Framework cost optimization reducing monthly AWS bill by 35%.',
          ],
        },
      ];

      const result = MatchingEngine.evaluateSkillMatchItems(candSkills as any, reqSkills as any);
      expect(result.mandatoryPassed).toBe(true);
      expect(result.skillMatches[0].ruleSatisfied).toBe(true);
      expect(result.skillMatches[0].evidenceStrength).toBe('strong');
      expect(result.skillScorePercent).toBe(100);
    });
  });
});
