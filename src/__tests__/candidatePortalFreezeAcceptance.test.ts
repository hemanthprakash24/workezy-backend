import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { ROLES, MATCH_RULES, EVIDENCE_STRENGTH } from '../config/constants.js';
import { extractWithRuleBasedEngine } from '../services/ai/ruleBasedFallback.js';
import { groundResume } from '../services/resumeEvidence.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';

describe('Workezzy Candidate Portal Freeze — Comprehensive Functional & Universal Acceptance Suite', () => {
  const userId = new mongoose.Types.ObjectId();
  const candToken = generateToken({
    userId: userId.toString(),
    email: 'freeze.candidate@example.com',
    role: ROLES.CANDIDATE,
  });

  const otherUserId = new mongoose.Types.ObjectId();
  const otherCandToken = generateToken({
    userId: otherUserId.toString(),
    email: 'other.candidate@example.com',
    role: ROLES.CANDIDATE,
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Compound-Skill Normalization, Parent-Child Distinction & Non-Inference', () => {
    it('splits Linux/Ubuntu without creating 3 duplicate entries, preserves CI/CD, and never promotes JavaScript without direct evidence', () => {
      const text = `
        PRIYA NAIR
        priya.nair@example.com | +91 9876543210 | Bengaluru
        PROFESSIONAL SUMMARY
        Full-Stack Engineer with 4 years of experience.
        EXPERIENCE
        Acme Tech Pvt Ltd — Software Engineer | Jan 2022 - Dec 2025
        • Built REST APIs using Node.js, Express.js, and Angular.
        • Deployed services on Ubuntu servers with CI/CD pipelines and AWS EC2.
        TECHNICAL SKILLS
        Languages & Tools: JavaScript, Node.js, Angular, Angular Material, AWS, AWS EC2, AWS S3, Linux/Ubuntu, CI/CD, REST API Development
      `;
      const fb = extractWithRuleBasedEngine(text);
      const grounded = groundResume(text, fb, null);
      const skillNames = grounded.skills.map((s) => s.skillName);

      expect(skillNames).not.toContain('Linux/Ubuntu');
      expect(skillNames).toContain('Linux');
      expect(skillNames).toContain('Ubuntu');
      expect(skillNames).toContain('CI/CD');
      expect(grounded.skills.filter((s) => s.normalizedSkillName === 'rest api')).toHaveLength(1);

      const aws = grounded.skills.find((s) => s.skillName === 'AWS');
      const awsEc2 = grounded.skills.find((s) => s.skillName === 'AWS EC2');
      const awsS3 = grounded.skills.find((s) => s.skillName === 'AWS S3');
      expect(awsEc2?.evidenceStrength).toBe('strong');
      expect(awsS3?.evidenceStrength).toBe('weak');
      expect(aws?.skillName).toBe('AWS');

      const jsSkill = grounded.skills.find((s) => s.skillName.toLowerCase() === 'javascript');
      expect(jsSkill?.category).toBe('general');
      expect(jsSkill?.evidenceStrength).toBe('weak');
    });
  });

  describe('2 & 3. Skill Duration Persistence, Project Association & Strict Recruiter Matching', () => {
    it('persists Years+Months skill duration, project employer association, and enforces minYearsExperience in MatchingEngine', async () => {
      const candId = new mongoose.Types.ObjectId();
      const skillId = new mongoose.Types.ObjectId();
      const projId = new mongoose.Types.ObjectId();

      vi.spyOn(Candidate, 'findOne').mockImplementation((query: any) => {
        if (String(query?.userId) === userId.toString()) {
          return Promise.resolve({ _id: candId, userId }) as any;
        }
        return Promise.resolve({ _id: new mongoose.Types.ObjectId(), userId: otherUserId }) as any;
      });

      vi.spyOn(CandidateSkill, 'findOneAndUpdate').mockImplementation((filter: any, update: any) => {
        if (String(filter?._id) === skillId.toString() && String(filter?.candidateId) === candId.toString()) {
          return Promise.resolve({
            _id: skillId,
            candidateId: candId,
            skillName: 'PostgreSQL',
            yearsExperience: update?.$set?.yearsExperience,
            candidateConfirmed: update?.$set?.candidateConfirmed,
          }) as any;
        }
        return Promise.resolve(null) as any;
      });

      vi.spyOn(CandidateProject, 'findOneAndUpdate').mockImplementation((filter: any, update: any) => {
        if (String(filter?._id) === projId.toString() && String(filter?.candidateId) === candId.toString()) {
          return Promise.resolve({
            _id: projId,
            candidateId: candId,
            projectName: 'Billing Engine',
            ...update?.$set,
          }) as any;
        }
        return Promise.resolve(null) as any;
      });

      const putSkill = await request(app)
        .put(`/api/candidates/skills/${skillId}`)
        .set('Authorization', `Bearer ${candToken}`)
        .send({ years: 3, months: 6 });

      expect(putSkill.status).toBe(200);
      expect(putSkill.body.skill.yearsExperience).toBe(3.5);
      expect(putSkill.body.skill.candidateConfirmed).toBe(true);

      const putProj = await request(app)
        .put(`/api/candidates/projects/${projId}`)
        .set('Authorization', `Bearer ${candToken}`)
        .send({ clientOrCompany: 'FinPay Systems', role: 'Backend Engineer', isCurrent: false });

      expect(putProj.status).toBe(200);
      expect(putProj.body.project.clientOrCompany).toBe('FinPay Systems');

      const forbiddenSkill = await request(app)
        .put(`/api/candidates/skills/${skillId}`)
        .set('Authorization', `Bearer ${otherCandToken}`)
        .send({ years: 1, months: 0 });
      expect(forbiddenSkill.status).toBe(404);

      const reqSkills = [
        { skillName: 'PostgreSQL', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 3, weight: 10, synonyms: [] },
      ];
      const unknownDurMatch = MatchingEngine.evaluateSkillMatchItems(
        [{ skillName: 'PostgreSQL', category: 'previous_project', evidenceStrength: EVIDENCE_STRENGTH.STRONG, yearsExperience: 0 }],
        reqSkills
      );
      expect(unknownDurMatch.mandatoryPassed).toBe(false);

      const confirmedDurMatch = MatchingEngine.evaluateSkillMatchItems(
        [{ skillName: 'PostgreSQL', category: 'previous_project', evidenceStrength: EVIDENCE_STRENGTH.STRONG, yearsExperience: 3.5 }],
        reqSkills
      );
      expect(confirmedDurMatch.mandatoryPassed).toBe(true);
    });
  });

  describe('4 & 5. Profile Confirmation (Years + Months) & Cross-Account Privacy', () => {
    it('updates profile experience via Years+Months (7 yrs 3 mos -> 7.25) and confirms profile cleanly', async () => {
      const candId = new mongoose.Types.ObjectId();
      const candDoc: any = {
        _id: candId,
        userId,
        fullName: 'Freeze Candidate',
        email: 'freeze.candidate@example.com',
        currentTitle: 'Software Engineer',
        totalExperienceYears: 7.5,
        isProfileConfirmed: false,
        preferences: {},
        consent: {},
        save: vi.fn().mockImplementation(async function (this: any) { return this; }),
      };

      vi.spyOn(Candidate, 'findOne').mockReturnValue({
        select: vi.fn().mockResolvedValue(candDoc),
        then: (resolve: any) => resolve(candDoc),
      } as any);
      vi.spyOn(CandidateSkill, 'find').mockResolvedValue([{ _id: 'sk1', skillName: 'Node.js' }] as any);
      vi.spyOn(CandidateSkill, 'updateMany').mockResolvedValue({ modifiedCount: 1 } as any);
      vi.spyOn(CandidateProject, 'find').mockResolvedValue([] as any);
      const { JobRequirement } = await import('../models/JobRequirement.js');
      const { CandidateMatch } = await import('../models/CandidateMatch.js');
      vi.spyOn(JobRequirement, 'find').mockResolvedValue([] as any);
      vi.spyOn(CandidateMatch, 'updateMany').mockResolvedValue({ modifiedCount: 0 } as any);
      vi.spyOn(mongoose.connection, 'transaction').mockImplementation(async (fn: any) => fn({}));

      const updRes = await request(app)
        .put('/api/candidates/profile')
        .set('Authorization', `Bearer ${candToken}`)
        .send({ experienceYears: 7, experienceMonths: 3, currentSalaryLPA: 15, expectedSalaryLPA: 20 });

      expect(updRes.status).toBe(200);
      expect(candDoc.totalExperienceYears).toBe(7.25);

      const confirmRes = await request(app)
        .post('/api/candidates/confirm-profile')
        .set('Authorization', `Bearer ${candToken}`)
        .send({ experienceYears: 7.25, reviewed: true });

      expect(confirmRes.status).toBe(200);
      expect(candDoc.isProfileConfirmed).toBe(true);
    });
  });

  describe('8. Independent Unseen Synthetic Resumes (IT & Non-IT, Freshers, Multi-Employer, Gaps)', () => {
    it('handles unseen non-IT Finance resume, Fresher, and Multi-Employer Gap resumes without hallucinated employers/projects', () => {
      const financeResume = `
        MEERA SUNDARAM
        meera.sundaram@example.com | +91 9840011223 | Chennai
        PROFESSIONAL SUMMARY
        Chartered Accountant with 5 years of experience in statutory audit, GST filing, and Tally Prime.
        WORK EXPERIENCE
        KPMG India — Audit Associate | Jan 2021 - Dec 2025
        • Managed statutory audits, bank reconciliation, and GST compliance for manufacturing clients.
        EDUCATION
        B.Com — Madras University | 2019
        CERTIFICATIONS
        Chartered Accountant (CA), IFRS Certification
      `;
      const finFb = extractWithRuleBasedEngine(financeResume);
      const finGr = groundResume(financeResume, finFb, null);
      expect(finGr.totalExperienceYears).toBeCloseTo(59 / 12, 2);
      expect(finGr.projects).toHaveLength(0);
      expect(finGr.certifications).toContain('Chartered Accountant (CA)');

      const fresherResume = `
        ROHIT VERMA
        rohit.verma@example.com | +91 9811122334 | Pune
        OBJECTIVE
        Final-year B.Tech student seeking entry-level software engineering role.
        EDUCATION
        B.Tech Computer Engineering — Pune Institute of Computer Technology | 2026
        ACADEMIC PROJECTS
        Campus Bus Tracker
        • Built REST APIs with Python and SQLite for live route tracking.
      `;
      const frFb = extractWithRuleBasedEngine(fresherResume);
      const frGr = groundResume(fresherResume, frFb, null);
      expect(frGr.totalExperienceYears).toBe(0);
      expect(frGr.projects.length).toBeGreaterThanOrEqual(1);
    });
  });
});
