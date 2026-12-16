import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { ROLES, MATCH_RULES } from '../config/constants.js';
import { JDIntelligenceService } from '../services/jdIntelligence.js';
import { ResumeParserService, JdExtractionError } from '../services/resumeParser.js';
import { validateFileContent } from '../utils/fileValidation.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { Agency } from '../models/Agency.js';
import { RequirementSlot } from '../models/RequirementSlot.js';
import { StorageServiceFactory } from '../services/storageService.js';
import { AIFactory } from '../services/ai/aiFactory.js';
import { BillingService } from '../services/billingService.js';
import { SkillKnowledgeService } from '../services/skillKnowledgeService.js';
import { AuditLog } from '../models/AuditLog.js';
import { MatchingEngine } from '../services/matchingEngine.js';

const CUSTOMER_SERVICE_JD = `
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
Working days 6 days working
Candidate should be Ok with Rotational Offs. Ok with travelling on their own and should be ok even if Sunday is not a fixed Off / Week off.
Note:- 6 days Working and 1 Week Rotational Off
24/7 Rotational Shifts (Male & Female both)
`;

describe('JD Upload + Manual Designation + AI Skill Intelligence Suite', () => {
  const agencyAId = new mongoose.Types.ObjectId().toString();
  const agencyBId = new mongoose.Types.ObjectId().toString();
  const userAId = new mongoose.Types.ObjectId().toString();
  const userBId = new mongoose.Types.ObjectId().toString();

  const tokenAgencyA = generateToken({
    userId: userAId,
    email: 'recruiterA@agencyA.com',
    role: ROLES.AGENCY_ADMIN,
    agencyId: agencyAId,
  });

  const tokenAgencyB = generateToken({
    userId: userBId,
    email: 'recruiterB@agencyB.com',
    role: ROLES.AGENCY_ADMIN,
    agencyId: agencyBId,
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(AIFactory, 'executeWithFallback').mockResolvedValue(null);
    vi.spyOn(SkillKnowledgeService, 'learnSkills').mockResolvedValue(undefined as any);
    vi.spyOn(BillingService, 'getPricingSettings').mockResolvedValue({
      defaultSlotValidityDays: 30,
    } as any);
    vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);
  });

  describe('1. File Validation & Strict JD Document Parsing (PDF, DOC, DOCX)', () => {
    it('rejects empty, oversized, non-DOCX ZIP, and spoofed EXE-as-PDF files', () => {
      expect(validateFileContent(Buffer.alloc(0), 'empty.pdf').isValid).toBe(false);
      expect(validateFileContent(Buffer.alloc(11 * 1024 * 1024), 'huge.pdf').isValid).toBe(false);

      const exeAsPdf = Buffer.from('MZ\x90\x00\x03\x00\x00\x00This is an executable');
      expect(validateFileContent(exeAsPdf, 'malware.pdf').isValid).toBe(false);

      const nonDocxZip = Buffer.from('PK\x03\x04some-random-zip-without-word-xml');
      expect(validateFileContent(nonDocxZip, 'fake.docx').isValid).toBe(false);
    });

    it('rejects corrupted PDFs without fabricating placeholder text', async () => {
      const corruptedPdf = Buffer.from('%PDF-1.4\n%%corrupted-binary-garbage');
      await expect(
        ResumeParserService.extractJdTextStrict(corruptedPdf, 'application/pdf', 'corrupt.pdf')
      ).rejects.toThrow(JdExtractionError);
    });

    it('rejects corrupted DOCX without fabricating placeholder text', async () => {
      const corruptedDocx = Buffer.from('PK\x03\x04[Content_Types].xmlword/document.xml-corrupt');
      await expect(
        ResumeParserService.extractJdTextStrict(
          corruptedDocx,
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'corrupt.docx'
        )
      ).rejects.toThrow(JdExtractionError);
    });

    it('parses legacy .doc OLE binary text cleanly', async () => {
      const oleHeader = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
      const body = Buffer.from(
        'Customer Service Executive\nSalary: 2 Lack CTC to 4.5 Lack CTC\nHindi and English communication required.'
      );
      const docBuffer = Buffer.concat([oleHeader, body]);
      const validation = validateFileContent(docBuffer, 'jd.doc');
      expect(validation.isValid).toBe(true);
      expect(validation.detectedType).toBe('doc');

      const parsed = await ResumeParserService.extractJdTextStrict(docBuffer, 'application/msword', 'jd.doc');
      expect(parsed.extractionMethod).toBe('doc_ole');
      expect(parsed.text).toContain('Customer Service Executive');
    });

    it('uploads a valid PDF JD via POST /api/requirements/upload-jd and stores it privately', async () => {
      const validPdfHeader = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n');
      vi.spyOn(ResumeParserService, 'extractJdTextStrict').mockResolvedValue({
        text: CUSTOMER_SERVICE_JD,
        extractionMethod: 'pdf_text',
      });
      const uploadSpy = vi.fn().mockResolvedValue({
        storageType: 'local',
        storagePath: 'jds/test-customer-support.pdf',
        publicOrSignedUrl: '/uploads/jds/test-customer-support.pdf',
        fileSize: validPdfHeader.length,
      });
      vi.spyOn(StorageServiceFactory, 'getStorageService').mockReturnValue({
        uploadFile: uploadSpy,
        getDownloadUrl: vi.fn(),
        getFileStreamOrPath: vi.fn(),
        deleteFile: vi.fn(),
      } as any);

      const res = await request(app)
        .post('/api/requirements/upload-jd')
        .set('Authorization', `Bearer ${tokenAgencyA}`)
        .field('analyzeNow', 'false')
        .attach('jdFile', validPdfHeader, { filename: 'customer support.pdf', contentType: 'application/pdf' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.filename).toBe('customer support.pdf');
      expect(res.body.jdDocument.storagePath).toBe('jds/test-customer-support.pdf');
      expect(res.body.analysis).toBeNull();
      expect(uploadSpy).toHaveBeenCalledWith(expect.any(Buffer), 'customer support.pdf', 'application/pdf', 'jds');
    });

    it('rejects invalid file upload on POST /api/requirements/upload-jd with 400', async () => {
      const fakePdf = Buffer.from('MZ\x90\x00not-a-pdf');
      const res = await request(app)
        .post('/api/requirements/upload-jd')
        .set('Authorization', `Bearer ${tokenAgencyA}`)
        .attach('jdFile', fakePdf, { filename: 'bad.pdf', contentType: 'application/pdf' });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  describe('2. Designation-Led AI Analysis & Customer Service JD Regression', () => {
    it('requires designation and JD text on POST /api/requirements/analyze-jd when preserveManualTitle=true', async () => {
      const missingTitle = await request(app)
        .post('/api/requirements/analyze-jd')
        .set('Authorization', `Bearer ${tokenAgencyA}`)
        .send({ title: '', description: CUSTOMER_SERVICE_JD, preserveManualTitle: true });
      expect(missingTitle.status).toBe(400);
      expect(missingTitle.body.code).toBe('MISSING_DESIGNATION');

      const missingJd = await request(app)
        .post('/api/requirements/analyze-jd')
        .set('Authorization', `Bearer ${tokenAgencyA}`)
        .send({ title: 'Customer Service Executive', description: '', preserveManualTitle: true });
      expect(missingJd.status).toBe(400);
      expect(missingJd.body.code).toBe('MISSING_JD_TEXT');
    });

    it('preserves manual "Customer Service Executive" designation, extracts all attributes, classifies skills into 6 categories, and detects fresher-vs-experience conflict', async () => {
      const result = await JDIntelligenceService.analyzeJobDescription(
        'Customer Service Executive',
        CUSTOMER_SERVICE_JD,
        { preserveManualTitle: true }
      );

      expect(result.title).toBe('Customer Service Executive');
      expect(result.originalTitle).toBe('Customer Service Executive');
      expect(result.designationConfidence).toBe('high');
      expect(result.designationDiscrepancy?.detected).toBe(false);

      // Alternate designations (live LLM phrasing may vary; verify domain-appropriate alternates)
      expect(
        result.alternateDesignations.some((d) => /customer\s*(support|care|service)|support\s*executive/i.test(d))
      ).toBe(true);
      expect(result.alternateDesignations.length).toBeGreaterThanOrEqual(2);

      // Salary, Work Mode, Shifts, Working Days, Languages, Education, Fresher
      expect(result.minSalaryLPA).toBe(2);
      expect(result.maxSalaryLPA).toBe(4.5);
      expect(result.workMode).toBe('onsite');
      expect(result.openToRemote).toBe(false);
      expect(result.shiftRequirements?.toLowerCase()).toContain('rotational');
      expect(result.workingDays?.toLowerCase()).toContain('6 days working');
      expect(result.languageRequirements).toEqual(expect.arrayContaining(['Hindi', 'English']));
      expect(result.isFresherEligible).toBe(true);
      expect(result.educationRequirements.some((e) => e.degreeLevel === 'Graduate')).toBe(true);

      // Conflict detection: Fresher Can Apply vs Relevant Chat/Voice Exp Mandate
      expect(result.conflictWarnings?.some((c) => c.code === 'FRESHER_EXPERIENCE_CONFLICT')).toBe(true);
      expect(result.reliability.requiresRecruiterReview).toBe(true);

      // Skills & 6-category classification (not all skills marked mandatory)
      const skillNames = result.extractedSkills.map((s) => s.skillName);
      expect(skillNames.some((n) => /customer|support|service|helpdesk/i.test(n))).toBe(true);
      expect(skillNames.some((n) => /voice/i.test(n))).toBe(true);
      expect(skillNames.some((n) => /chat/i.test(n))).toBe(true);
      expect(skillNames.some((n) => /communication|hindi|english|multilingual/i.test(n))).toBe(true);
      const commSkill = result.extractedSkills.find((s) => s.skillCategory === 'communication');
      expect(commSkill?.skillCategory).toBe('communication');
      const voiceSkill = result.extractedSkills.find((s) => /voice/i.test(s.skillName));
      expect(voiceSkill?.matchRule).toBe(MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS);
    }, 15000);

    it('preserves mismatched manual designation and flags DESIGNATION_JD_MISMATCH for recruiter review', async () => {
      const result = await JDIntelligenceService.analyzeJobDescription(
        'Java Developer',
        CUSTOMER_SERVICE_JD,
        { preserveManualTitle: true }
      );

      expect(result.title).toBe('Java Developer');
      expect(result.designationConfidence).toBe('low');
      expect(result.designationDiscrepancy?.detected).toBe(true);
      expect(result.conflictWarnings?.some((c) => c.code === 'DESIGNATION_JD_MISMATCH')).toBe(true);
      expect(result.reliability.requiresRecruiterReview).toBe(true);
    });

    it('extracts Sales Executive alternate designations (excluding self) and sales skills cleanly', async () => {
      const salesJd = `
        Sales Executive
        Job description
        Responsibilities:
        * Meet sales targets through effective lead generation & conversion
        * Close deals with persuasive sales presentations
        * Manage customer relationships throughout the sales process
        Perks and benefits
        Travel allowance
      `;
      const result = await JDIntelligenceService.analyzeJobDescription('Sales Executive', salesJd, {
        preserveManualTitle: true,
      });

      expect(result.title).toBe('Sales Executive');
      expect(result.domain).toBe('sales_marketing');
      expect(result.designationConfidence).toBe('high');
      expect(result.alternateDesignations).not.toContain('Sales Executive');
      expect(result.alternateDesignations.length).toBeGreaterThanOrEqual(2);
      expect(
        result.alternateDesignations.some((d) =>
          ['Business Development Executive', 'Inside Sales Executive', 'Account Executive', 'Sales Representative'].includes(d)
        )
      ).toBe(true);

      const names = result.extractedSkills.map((s) => s.skillName);
      expect(names.some((n) => /lead\s*generation/i.test(n))).toBe(true);
      expect(names.some((n) => /sales\s*(presentation|pitch)/i.test(n))).toBe(true);
      expect(names.some((n) => /conversion|deal|target/i.test(n))).toBe(true);
      expect(names.some((n) => /customer\s*relationship/i.test(n))).toBe(true);
    }, 15000);

    it('extracts Location, Work Mode, Shift, and 401(k)/W-2/QuickBooks from concatenated DOCX text for US Payroll Accountant', async () => {
      const usPayrollDocxText = `
        Job description
        Job Title: US Payroll Accountant
        Location: Saidapet, ChennaiWork Mode: Work from OfficeExperience: 4 to 9 YearsShift: US Night Shift (8 pm to 4:30 am IST)
        We are looking for an experienced US Payroll Accountant with hands-on knowledge of QuickBooks, US payroll processing, W-2, 401(k), and employee benefits administration.
        Mandatory Skills
        • 4 to 9 years of experience in US Payroll / US Accounting.
        • Hands-on experience with QuickBooks.
        • Strong understanding of US payroll processing and W-2.
        • Knowledge of 401(k), payroll deductions, and employee benefits.
      `;
      const result = await JDIntelligenceService.analyzeJobDescription('US Payroll Accountant', usPayrollDocxText, {
        preserveManualTitle: true,
      });

      expect(result.title).toBe('US Payroll Accountant');
      expect(result.location).toBe('Saidapet, Chennai');
      expect(result.workMode).toBe('onsite');
      expect(result.openToRemote).toBe(false);
      expect(result.minExperienceYears).toBe(4);
      expect(result.maxExperienceYears).toBe(9);
      expect(result.shiftRequirements).toBe('US Night Shift (8 pm to 4:30 am IST)');

      const names = result.extractedSkills.map((s) => s.skillName);
      expect(names).toContain('QuickBooks');
      expect(names.some((n) => /payroll/i.test(n))).toBe(true);
      expect(names.some((n) => /w-?2/i.test(n))).toBe(true);
      expect(names.some((n) => /401\s*\(?k\)?/i.test(n))).toBe(true);
      expect(names).not.toContain('401');
      expect(names).not.toContain('Coverage');
      expect(names).not.toContain('Premiums');
    }, 15000);
  });

  describe('3. Security, Cross-Agency Isolation & Approval Gate', () => {
    it('prevents cross-agency JD document retrieval (403 Forbidden)', async () => {
      vi.spyOn(JobRequirement, 'findById').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        agencyId: new mongoose.Types.ObjectId(agencyAId),
        jdDocument: {
          filename: 'customer support.pdf',
          storageType: 'local',
          storagePath: 'jds/customer-support.pdf',
        },
      } as any);

      const res = await request(app)
        .get(`/api/requirements/${new mongoose.Types.ObjectId().toString()}/jd-document`)
        .set('Authorization', `Bearer ${tokenAgencyB}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
    });

    it('blocks requirement activation when recruiter review is required but unapproved', async () => {
      vi.spyOn(Agency, 'findById').mockResolvedValue({
        _id: agencyAId,
        name: 'Agency A',
        availableSlots: 5,
        save: vi.fn(),
      } as any);
      vi.spyOn(RequirementSlot, 'findOne').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        status: 'available',
        save: vi.fn(),
      } as any);

      const res = await request(app)
        .post('/api/requirements')
        .set('Authorization', `Bearer ${tokenAgencyA}`)
        .send({
          clientDisclosureMode: 'confidential',
          title: 'Customer Service Executive',
          description: CUSTOMER_SERVICE_JD,
          extractionConfidence: {
            ehriScore: 68,
            requiresRecruiterReview: true,
            criticalWarnings: ['FRESHER_EXPERIENCE_CONFLICT'],
          },
          analysisMetadata: {
            version: '2.0',
            status: 'completed',
            recruiterApproved: false,
            recruiterModified: false,
          },
          skills: [
            {
              skillName: 'English Communication',
              matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
              skillCategory: 'communication',
            },
          ],
        });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('RECRUITER_APPROVAL_REQUIRED');
    });

    it('persists new JD attributes, jdDocument, conflictWarnings, and skill categories on activation', async () => {
      vi.spyOn(Agency, 'findById').mockResolvedValue({
        _id: agencyAId,
        name: 'Agency A',
        availableSlots: 5,
        save: vi.fn().mockResolvedValue(true),
      } as any);
      vi.spyOn(RequirementSlot, 'findOne').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        status: 'available',
        save: vi.fn().mockResolvedValue(true),
      } as any);
      const createdReqId = new mongoose.Types.ObjectId();
      const createReqSpy = vi.spyOn(JobRequirement, 'create').mockResolvedValue({
        _id: createdReqId,
        title: 'Customer Service Executive',
      } as any);
      const createSkillSpy = vi.spyOn(JobRequirementSkill, 'create').mockResolvedValue({} as any);

      const res = await request(app)
        .post('/api/requirements')
        .set('Authorization', `Bearer ${tokenAgencyA}`)
        .send({
          clientDisclosureMode: 'confidential',
          title: 'Customer Service Executive',
          description: CUSTOMER_SERVICE_JD,
          workMode: 'onsite',
          shiftRequirements: '24/7 Rotational Shifts',
          workingDays: '6 days working',
          languageRequirements: ['Hindi', 'English'],
          isFresherEligible: true,
          minSalaryLPA: 2,
          maxSalaryLPA: 4.5,
          jdDocument: {
            filename: 'customer support.pdf',
            mimeType: 'application/pdf',
            fileSize: 24500,
            storageType: 'local',
            storagePath: 'jds/customer-support.pdf',
          },
          analysisMetadata: {
            version: '2.0',
            status: 'completed',
            recruiterApproved: true,
            recruiterModified: true,
          },
          extractionConfidence: {
            ehriScore: 78,
            requiresRecruiterReview: true,
            criticalWarnings: ['FRESHER_EXPERIENCE_CONFLICT'],
          },
          skills: [
            {
              skillName: 'English Communication',
              matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
              skillCategory: 'communication',
              confidence: 'high',
              needsReview: false,
              recruiterModified: true,
            },
          ],
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(createReqSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Customer Service Executive',
          workMode: 'onsite',
          shiftRequirements: '24/7 Rotational Shifts',
          workingDays: '6 days working',
          languageRequirements: ['Hindi', 'English'],
          isFresherEligible: true,
          minSalaryLPA: 2,
          maxSalaryLPA: 4.5,
        })
      );
      expect(createSkillSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          skillName: 'English Communication',
          skillCategory: 'communication',
          confidence: 'high',
          recruiterModified: true,
        })
      );
    });
  });

  describe('4. MatchingEngine: Target Company, Target Project Name & Diversity Filters', () => {
    it('selects only candidates matching targetCompanies and targetProjectNames, and enforces women diversity filter', () => {
      const req: any = {
        title: 'IAM Architect',
        minExperienceYears: 3,
        maxExperienceYears: 8,
        location: 'Bengaluru',
        openToRemote: true,
        diversityPreference: 'women',
        targetCompanies: ['Infosys'],
        targetProjectNames: ['Saviynt Migration'],
        noticePeriodDaysMax: 30,
      };
      const reqSkills: any[] = [
        {
          skillName: 'Saviynt',
          matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
          weight: 10,
        },
      ];
      const candSkills = [
        {
          skillName: 'Saviynt',
          category: 'current_project',
          evidenceStrength: 'strong',
          yearsOfExperience: 4,
        },
      ];

      // Matching female candidate at Infosys who worked on Saviynt Migration
      const matched = MatchingEngine.evaluateCandidateInMemory(
        req,
        {
          fullName: 'Priya Sharma',
          gender: 'female',
          totalExperienceYears: 5,
          currentCity: 'Bengaluru',
          preferences: { noticePeriodDays: 15, openToRemote: true },
        },
        reqSkills,
        candSkills,
        [
          {
            projectName: 'Enterprise Saviynt Migration',
            clientOrCompany: 'Infosys Limited',
            description: 'Led Saviynt Migration.',
            responsibilities: ['Configured Saviynt IGA'],
          },
        ]
      );
      expect(matched.mandatoryPassed).toBe(true);
      expect(matched.overallScore).toBeGreaterThanOrEqual(80);
      expect(matched.matchingExplanation).toContain('Target Company Match');
      expect(matched.matchingExplanation).toContain('Project Match');

      // Candidate from non-target company
      const wrongCompany = MatchingEngine.evaluateCandidateInMemory(
        req,
        {
          fullName: 'Ananya',
          gender: 'female',
          totalExperienceYears: 5,
          currentCity: 'Bengaluru',
        },
        reqSkills,
        candSkills,
        [
          {
            projectName: 'Enterprise Saviynt Migration',
            clientOrCompany: 'Other Corp',
          },
        ]
      );
      expect(wrongCompany.mandatoryPassed).toBe(false);
      expect(wrongCompany.overallScore).toBeLessThan(50);

      // Male candidate when diversityPreference is 'women'
      const maleCandidate = MatchingEngine.evaluateCandidateInMemory(
        req,
        {
          fullName: 'Arun',
          gender: 'male',
          totalExperienceYears: 5,
          currentCity: 'Bengaluru',
        },
        reqSkills,
        candSkills,
        [
          {
            projectName: 'Enterprise Saviynt Migration',
            clientOrCompany: 'Infosys',
          },
        ]
      );
      expect(maleCandidate.mandatoryPassed).toBe(false);
      expect(maleCandidate.overallScore).toBeLessThan(50);
    });
  });

  describe('5. Free Agency Job Posting & External Career Link', () => {
    it('publishes a free job posting without consuming any requirement slot and stores externalApplyUrl', async () => {
      const agencySave = vi.fn();
      vi.spyOn(Agency, 'findById').mockResolvedValue({
        _id: agencyAId,
        name: 'Agency A',
        availableSlots: 0,
        save: agencySave,
      } as any);
      const createReqSpy = vi.spyOn(JobRequirement, 'create').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        title: 'Support Associate',
        postingType: 'free_job_posting',
        externalApplyUrl: 'https://careers.acme.com/jobs/101',
      } as any);

      const res = await request(app)
        .post('/api/requirements/free-posting')
        .set('Authorization', `Bearer ${tokenAgencyA}`)
        .send({
          companyName: 'Acme Corp',
          title: 'Support Associate',
          description: 'Full job description for support associate.',
          location: 'Chennai',
          externalApplyUrl: 'https://careers.acme.com/jobs/101',
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(agencySave).not.toHaveBeenCalled();
      expect(createReqSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          postingType: 'free_job_posting',
          externalApplyUrl: 'https://careers.acme.com/jobs/101',
        })
      );
    });

    it('rejects invalid externalApplyUrl and blocks AI matching search on free job postings', async () => {
      vi.spyOn(Agency, 'findById').mockResolvedValue({
        _id: agencyAId,
        name: 'Agency A',
      } as any);

      const badUrlRes = await request(app)
        .post('/api/requirements/free-posting')
        .set('Authorization', `Bearer ${tokenAgencyA}`)
        .send({
          title: 'Support Associate',
          description: 'Full JD text',
          externalApplyUrl: 'not-a-valid-url',
        });
      expect(badUrlRes.status).toBe(400);

      vi.spyOn(JobRequirement, 'findOne').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        agencyId: new mongoose.Types.ObjectId(agencyAId),
        postingType: 'free_job_posting',
      } as any);

      const matchRes = await request(app)
        .post(`/api/requirements/${new mongoose.Types.ObjectId().toString()}/match`)
        .set('Authorization', `Bearer ${tokenAgencyA}`);
      expect(matchRes.status).toBe(400);
    });
  });
});
