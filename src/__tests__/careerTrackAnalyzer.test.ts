import { describe, it, expect } from 'vitest';
import { analyzeCareerTracks } from '../services/careerTrackAnalyzer.js';
import { MatchingEngine } from '../services/matchingEngine.js';

describe('CareerTrackAnalyzer & Consultant Technical/Client-Facing Split', () => {
  it('separates unrelated career switch experience (Sales Executive -> Software Developer)', () => {
    const result = analyzeCareerTracks({
      currentTitle: 'Software Developer',
      totalExperienceYears: 5,
      projects: [
        {
          projectName: 'E-Commerce Backend',
          role: 'Software Developer',
          isCurrent: true,
          durationMonths: 24,
          responsibilities: ['Built REST APIs in Node.js, TypeScript, and SQL with unit tests.'],
          technologiesUsed: ['Node.js', 'TypeScript', 'SQL'],
        },
        {
          projectName: 'B2B Field Sales',
          role: 'Sales Executive',
          isCurrent: false,
          durationMonths: 36,
          responsibilities: ['Lead generation, cold calling, and client quota achievement.'],
          technologiesUsed: ['CRM Sales'],
        },
      ],
    });

    expect(result.isConsultantProfile).toBe(false);
    expect(result.relevantExperienceYears).toBe(2);
    expect(result.experienceByTrack).toEqual([
      { track: 'Software & Engineering', years: 2, isCurrentTrack: true },
      { track: 'Sales & Business Development', years: 3, isCurrentTrack: false },
    ]);
  });

  it('combines consultant + prior functional domain while showing separate breakdown (Finance -> SAP Techno-Functional)', () => {
    const result = analyzeCareerTracks({
      currentTitle: 'SAP FICO Techno-Functional Consultant',
      totalExperienceYears: 5,
      projects: [
        {
          projectName: 'S/4HANA Finance Rollout',
          role: 'SAP FICO Consultant',
          isCurrent: true,
          durationMonths: 24,
          responsibilities: [
            'Led client workshops, requirement gathering, UAT, and functional spec documentation.',
            'Debugged ABAP user exits, BAPI interfaces, and SQL reconciliation queries.',
          ],
          technologiesUsed: ['SAP FICO', 'ABAP', 'SQL'],
        },
        {
          projectName: 'Corporate Accounting',
          role: 'Finance Analyst',
          isCurrent: false,
          durationMonths: 36,
          responsibilities: ['Managed general ledger, accounts payable, GST reconciliation, and client audits.'],
          technologiesUsed: ['Finance', 'Accounting'],
        },
      ],
    });

    expect(result.isConsultantProfile).toBe(true);
    expect(result.relevantExperienceYears).toBe(5);
    expect(result.technicalPercent + result.clientFacingPercent).toBe(100);
    expect(result.consultantRoleType).toBe('techno_functional_consultant');
    expect(result.experienceByTrack).toEqual([
      { track: 'SAP / ERP & Consulting', years: 2, isCurrentTrack: true },
      { track: 'Finance & Accounting', years: 3, isCurrentTrack: false },
    ]);
  });

  it('enforces consultantProfilePreference and strict current_track_only experience in MatchingEngine', async () => {
    const { CandidateSkill } = await import('../models/CandidateSkill.js');
    const { CandidateProject } = await import('../models/CandidateProject.js');
    const { MATCH_RULES, EVIDENCE_STRENGTH } = await import('../config/constants.js');

    const candidate: any = {
      _id: 'cand_1',
      currentTitle: 'SAP Consultant',
      totalExperienceYears: 5,
      relevantExperienceYears: 5,
      experienceByTrack: [
        { track: 'SAP / ERP & Consulting', years: 2, isCurrentTrack: true },
        { track: 'Finance & Accounting', years: 3, isCurrentTrack: false },
      ],
      technicalPercent: 45,
      clientFacingPercent: 55,
      consultantRoleType: 'techno_functional_consultant',
      currentCity: 'Bengaluru',
    };
    CandidateSkill.find = (() => ({
      lean: () =>
        Promise.resolve([
          {
            normalizedSkillName: 'sap fico',
            skillName: 'SAP FICO',
            category: 'current_project',
            evidenceStrength: EVIDENCE_STRENGTH.STRONG,
            yearsExperience: 2,
          },
        ]),
    })) as any;
    CandidateProject.find = (() => ({
      lean: () => Promise.resolve([]),
    })) as any;

    const reqSkills: any = [
      {
        normalizedSkillName: 'sap fico',
        skillName: 'SAP FICO',
        matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        weight: 10,
      },
    ];

    // Strict Technical Consultant filter should reject techno_functional_consultant (45% tech)
    const strictTechResult = await MatchingEngine.evaluateCandidate(
      {
        title: 'SAP Technical Consultant',
        minExperienceYears: 4,
        maxExperienceYears: 7,
        openToRemote: true,
        consultantProfilePreference: 'technical_consultant',
        minTechnicalPercent: 70,
      },
      candidate,
      reqSkills
    );
    expect(strictTechResult.mandatoryPassed).toBe(false);

    // Techno-Functional filter should pass
    const technoFuncResult = await MatchingEngine.evaluateCandidate(
      {
        title: 'SAP Techno-Functional Consultant',
        minExperienceYears: 4,
        maxExperienceYears: 7,
        openToRemote: true,
        consultantProfilePreference: 'techno_functional_consultant',
      },
      candidate,
      reqSkills
    );
    expect(technoFuncResult.mandatoryPassed).toBe(true);
  });

  it('assigns 100% Technical / 0% Client-Facing and standard role for pure software developers', () => {
    const result = analyzeCareerTracks({
      currentTitle: 'Full Stack Developer',
      summary: 'Built REST APIs, React dashboards, Python-ROS robotics platforms, and Docker deployments.',
      totalExperienceYears: 2,
      projects: [
        {
          projectName: 'Robotics Control Platform',
          role: 'Full Stack Developer',
          isCurrent: true,
          durationMonths: 24,
          responsibilities: [
            'Integrated REST APIs, WebSocket streams, and client-side 3D visualization.',
            'Containerized services with Docker and mentored junior developers.',
          ],
          technologiesUsed: ['React', 'Python', 'Node.js', 'Docker'],
        },
      ],
    });

    expect(result.isConsultantProfile).toBe(false);
    expect(result.consultantRoleType).toBe('standard');
    expect(result.technicalPercent).toBe(100);
    expect(result.clientFacingPercent).toBe(0);
  });
});
