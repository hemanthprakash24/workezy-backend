import { isolatedDatabase } from './isolatedDatabase.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { SkillKnowledgeService } from '../services/skillKnowledgeService.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { MATCH_RULES, EVIDENCE_STRENGTH, REQUIREMENT_STATUS } from '../config/constants.js';
import { Agency } from '../models/Agency.js';
import { Client } from '../models/Client.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { RequirementSlot } from '../models/RequirementSlot.js';
import { generateToken } from '../utils/jwt.js';
import request from 'supertest';
import app from '../index.js';

describe('Universal JD Intelligence, OR/AND Skill Evaluation & Client Confidentiality Suite', () => {
  let agencyAId: mongoose.Types.ObjectId;
  let agencyBId: mongoose.Types.ObjectId;
  let recruiterAToken: string;
  let recruiterBToken: string;

  beforeAll(async () => {
    // Ensure database connection
    if (mongoose.connection.readyState === 0) {
      const uri = isolatedDatabase('workessy');
      await mongoose.connect(uri);
    }

    agencyAId = new mongoose.Types.ObjectId();
    agencyBId = new mongoose.Types.ObjectId();

    await Agency.create([
      {
        _id: agencyAId,
        name: 'Alpha Apex Recruitment Partners',
        officialEmail: 'contact@alphaapex.com',
        phone: '9876543210',
        city: 'Bengaluru',
        availableSlots: 5,
        verificationStatus: 'verified',
      },
      {
        _id: agencyBId,
        name: 'Beta Global Staffing Services',
        officialEmail: 'contact@betaglobal.com',
        phone: '9876543211',
        city: 'Mumbai',
        availableSlots: 5,
        verificationStatus: 'verified',
      },
    ]);

    recruiterAToken = generateToken({
      userId: new mongoose.Types.ObjectId().toString(),
      email: 'recruiterA@alphaapex.com',
      agencyId: agencyAId.toString(),
      role: 'agency_admin',
    });
    recruiterBToken = generateToken({
      userId: new mongoose.Types.ObjectId().toString(),
      email: 'recruiterB@betaglobal.com',
      agencyId: agencyBId.toString(),
      role: 'agency_admin',
    });
  });

  afterAll(async () => {
    await JobRequirementSkill.deleteMany({ requirementId: { $exists: true } });
    await JobRequirement.deleteMany({ agencyId: { $in: [agencyAId, agencyBId] } });
    await Client.deleteMany({ agencyId: { $in: [agencyAId, agencyBId] } });
    await RequirementSlot.deleteMany({ agencyId: { $in: [agencyAId, agencyBId] } });
    await Agency.deleteMany({ _id: { $in: [agencyAId, agencyBId] } });
  });

  // ==========================================================================
  // SECTION 1: SKILL KNOWLEDGE INTELLIGENCE (PARENT-CHILD & OR ALTERNATIVES)
  // ==========================================================================
  describe('1. Skill Knowledge Intelligence & Parent-Child Separation', () => {
    it('normalizes skill text canonically with case-insensitive whitespace collapsing', () => {
      expect(SkillKnowledgeService.normalize('  Amazon Web Services (AWS)  ')).toBe('amazon web services aws');
      expect(SkillKnowledgeService.normalize('Core  Java [JDK 17]')).toBe('core java jdk 17');
    });

    it('distinguishes parent cloud platforms from child compute/storage services', () => {
      // EC2, S3, Lambda are child services of AWS, NOT synonyms for AWS!
      expect(SkillKnowledgeService.isChildTechnology('Amazon EC2', 'Amazon Web Services')).toBe(true);
      expect(SkillKnowledgeService.isChildTechnology('Amazon S3', 'Amazon Web Services')).toBe(true);
      expect(SkillKnowledgeService.isChildTechnology('AWS Lambda', 'Amazon Web Services')).toBe(true);

      // AWS should NOT be treated as a direct synonym for EC2 or S3
      const awsSynonyms = SkillKnowledgeService.getSynonyms('Amazon Web Services').map((s) => s.toLowerCase());
      expect(awsSynonyms.includes('ec2')).toBe(false);
      expect(awsSynonyms.includes('s3')).toBe(false);
      expect(awsSynonyms.includes('aws cloud')).toBe(true);
    });

    it('identifies domain-accurate acceptable OR alternatives for interchangeable tools', () => {
      const terraformAlts = SkillKnowledgeService.getAcceptableAlternatives('Terraform');
      expect(terraformAlts.length).toBeGreaterThan(0);
      expect(terraformAlts.some((a) => a.includes('cloudformation'))).toBe(true);

      const postgresAlts = SkillKnowledgeService.getAcceptableAlternatives('PostgreSQL');
      expect(postgresAlts.some((a) => a.includes('mysql'))).toBe(true);

      const reactAlts = SkillKnowledgeService.getAcceptableAlternatives('React');
      expect(reactAlts.some((a) => a.includes('vue') || a.includes('angular'))).toBe(true);
    });
  });

  // ==========================================================================
  // SECTION 2: DETERMINISTIC MATCHING INTEGRATION (OR/AND & EVIDENCE EVALUATION)
  // ==========================================================================
  describe('2. Evidence-Aware Matching Engine: OR Alternatives & AND Composites', () => {
    it('satisfies an OR-alternative requirement when candidate demonstrates an acceptable alternative with current-project evidence', () => {
      // Requirement: Terraform (or acceptable alternative CloudFormation) as Mandatory Current Project
      const reqSkills = [
        {
          skillName: 'Terraform',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 10,
          groupType: 'or_alternative' as const,
          acceptableAlternatives: ['AWS CloudFormation', 'CloudFormation'],
        },
      ];

      // Candidate CV: Does NOT have Terraform, but has AWS CloudFormation in active current project with strong evidence
      const candSkills = [
        {
          skillName: 'AWS CloudFormation',
          category: 'current_project',
          evidenceStrength: EVIDENCE_STRENGTH.STRONG,
          yearsExperience: 4,
          responsibilityEvidence: ['Automated AWS infrastructure provisioning using CloudFormation stacks.'],
        },
      ];

      const match = MatchingEngine.evaluateSkillMatchItems(candSkills, reqSkills);

      expect(match.mandatoryPassed).toBe(true);
      expect(match.skillScorePercent).toBe(100);
      expect(match.skillMatches[0].ruleSatisfied).toBe(true);
      expect(match.skillMatches[0].matchedAlternative).toBe('AWS CloudFormation');
      expect(match.skillMatches[0].reason).toContain('matched acceptable OR-alternative: AWS CloudFormation');
    });

    it('evaluates AND-composite skill groups strictly: fails if any composite component is missing', () => {
      // Requirement: Fullstack Java Component (Java AND Spring Boot)
      const reqSkills = [
        {
          skillName: 'Full Stack Java Frameworks',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
          weight: 10,
          groupType: 'and_composite' as const,
          compositeSkills: ['Java', 'Spring Boot'],
        },
      ];

      // Candidate 1: Has Java, but missing Spring Boot
      const cand1Skills = [
        {
          skillName: 'Java',
          category: 'current_project',
          evidenceStrength: EVIDENCE_STRENGTH.STRONG,
          yearsExperience: 5,
        },
      ];

      const match1 = MatchingEngine.evaluateSkillMatchItems(cand1Skills, reqSkills);
      expect(match1.mandatoryPassed).toBe(false);
      expect(match1.skillMatches[0].ruleSatisfied).toBe(false);
      expect(match1.skillMatches[0].reason).toContain('Missing required components: Spring Boot');

      // Candidate 2: Has both Java and Spring Boot in current project
      const cand2Skills = [
        {
          skillName: 'Java',
          category: 'current_project',
          evidenceStrength: EVIDENCE_STRENGTH.STRONG,
          yearsExperience: 5,
        },
        {
          skillName: 'Spring Boot',
          category: 'current_project',
          evidenceStrength: EVIDENCE_STRENGTH.STRONG,
          yearsExperience: 4,
        },
      ];

      const match2 = MatchingEngine.evaluateSkillMatchItems(cand2Skills, reqSkills);
      expect(match2.mandatoryPassed).toBe(true);
      expect(match2.skillMatches[0].ruleSatisfied).toBe(true);
    });

    it('does NOT penalize candidate experience score when JD experience is unspecified', () => {
      // Simulated candidate with 1.5 years experience
      const candidate: any = {
        totalExperienceYears: 1.5,
        currentCity: 'Bengaluru',
        currentTitle: 'Junior Developer',
        preferences: {},
      };

      // Requirement 1: Experience unspecified in JD (null/unspecified)
      const unspecifiedReq: any = {
        minExperienceYears: null,
        maxExperienceYears: null,
        isExperienceUnspecified: true,
        openToRemote: true,
      };

      const matchResult = MatchingEngine.matchCandidateToRequirement(candidate, unspecifiedReq, [], []);
      expect(matchResult.experienceMatchScore).toBe(100);
      expect(matchResult.matchingExplanation).toContain('JD experience unspecified; no experience penalty applied');

      // Requirement 2: Explicit 5 years required
      const explicitReq: any = {
        minExperienceYears: 5,
        maxExperienceYears: 8,
        isExperienceUnspecified: false,
        openToRemote: true,
      };

      const explicitMatch = MatchingEngine.matchCandidateToRequirement(candidate, explicitReq, [], []);
      expect(explicitMatch.experienceMatchScore).toBeLessThan(100);
      expect(explicitMatch.matchingExplanation).toContain('requires 5+ yrs');
    });
  });

  // ==========================================================================
  // SECTION 3: CLIENT NAME MANAGEMENT, DUPLICATION & TENANT ISOLATION
  // ==========================================================================
  describe('3. Agency Client Management & Duplicate Validation', () => {
    let createdClientAId: string;

    it('creates a new client under the agency tenant via POST /api/agency/clients', async () => {
      const res = await request(app)
        .post('/api/agency/clients')
        .set('Authorization', `Bearer ${recruiterAToken}`)
        .send({
          clientName: 'Acme Cloud Technologies Pvt Ltd',
          industry: 'Cloud Infrastructure',
          contactPerson: 'Rohan Sharma',
          contactEmail: 'rohan@acmecloud.com',
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.client.clientName).toBe('Acme Cloud Technologies Pvt Ltd');
      expect(res.body.client.agencyId.toString()).toBe(agencyAId.toString());
      createdClientAId = res.body.client._id;
    });

    it('prevents duplicate client registration under the same agency (case-insensitive)', async () => {
      const res = await request(app)
        .post('/api/agency/clients')
        .set('Authorization', `Bearer ${recruiterAToken}`)
        .send({
          clientName: '  acme cloud technologies pvt ltd  ',
          industry: 'Cloud',
        });

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toContain('already exists for your agency');
    });

    it('enforces tenant isolation: another agency cannot see or modify agency A client', async () => {
      // Agency B attempts to read Agency A's client
      const res = await request(app)
        .get(`/api/agency/clients/${createdClientAId}`)
        .set('Authorization', `Bearer ${recruiterBToken}`);

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
    });
  });

  // ==========================================================================
  // SECTION 4: CONFIDENTIAL CLIENT PRIVACY & PUBLIC JOB SANITIZATION
  // ==========================================================================
  describe('4. Confidential Client Requirement & Identity Shielding', () => {
    let confidentialReqId: string;

    it('creates a requirement in confidential client mode without requiring an end-client', async () => {
      const res = await request(app)
        .post('/api/requirements')
        .set('Authorization', `Bearer ${recruiterAToken}`)
        .send({
          clientId: null,
          clientDisclosureMode: 'confidential',
          isConfidential: true,
          title: 'Senior Cloud Architect (Confidential Strategic Program)',
          domain: 'cloud_devops',
          jobFamily: 'Cloud Architecture',
          description: 'High-impact enterprise cloud migration program. Architecting secure AWS infrastructure.',
          minExperienceYears: 6,
          maxExperienceYears: 10,
          location: 'Bengaluru',
          openToRemote: true,
          skills: [
            {
              skillName: 'AWS Cloud Architecture',
              matchRule: 'mandatory_current_project',
              weight: 10,
              synonyms: ['Amazon Web Services', 'AWS Cloud'],
            },
          ],
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.requirement.isConfidential).toBe(true);
      expect(res.body.requirement.clientDisclosureMode).toBe('confidential');
      expect(res.body.requirement.clientDisplayName).toBe('Alpha Apex Recruitment Partners');
      expect(res.body.requirement.clientId).toBeNull();
      confidentialReqId = res.body.requirement._id;
    });

    it('sanitizes public job board: displays agency name as companyName and shields client identity', async () => {
      const res = await request(app).get('/api/requirements/public');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.jobs)).toBe(true);

      const pubJob = res.body.jobs.find((j: any) => j.id === confidentialReqId);
      expect(pubJob).toBeDefined();

      // STRICT PRIVACY VERIFICATION:
      // Must display agency registered name, NOT an internal client
      expect(pubJob.companyName).toBe('Alpha Apex Recruitment Partners');
      expect(pubJob.isConfidential).toBe(true);

      // Must never leak clientId or internal billing references in public DTO
      expect(pubJob.clientId).toBeUndefined();
      expect(pubJob.agencyId).toBeUndefined();
      expect(pubJob.slotId).toBeUndefined();
    });

    it('sanitizes public job detail: GET /api/requirements/public/:id shields client identity', async () => {
      const res = await request(app).get(`/api/requirements/public/${confidentialReqId}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.job.companyName).toBe('Alpha Apex Recruitment Partners');
      expect(res.body.job.isConfidential).toBe(true);
      expect(res.body.job.clientId).toBeUndefined();
    });

    it('allows agency recruiter to view confidential indicator in agency requirement detail', async () => {
      const res = await request(app)
        .get(`/api/requirements/${confidentialReqId}`)
        .set('Authorization', `Bearer ${recruiterAToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.requirement.isConfidential).toBe(true);
      expect(res.body.requirement.clientDisplayName).toBe('Alpha Apex Recruitment Partners');
    });
  });
});
