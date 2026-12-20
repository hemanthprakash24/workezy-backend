import { describe, it, expect } from 'vitest';
import { JDIntelligenceService, ExtractedSkillItem, JDSectionSegmentation } from '../services/jdIntelligence.js';

describe('Universal Contextual JD Skill Prioritization, Notice Period & EHRI Reliability Suite', () => {
  const emptySections: JDSectionSegmentation = {
    header: '',
    summary: '',
    responsibilities: '',
    requirements: '',
    preferred: '',
    education: '',
    certifications: '',
    other: '',
  };

  it('extracts 0-15 days immediate joiner range as 15 days (never 0-only) and handles general immediate joiner as 0', () => {
    const atlasLike = JDIntelligenceService.extractAdditionalJobAttributes(
      'Experience: 4 to 14 Years\nRole: Atlassian Jira Administrator / Developer\nJoining: Immediate Joiners Only (015 Days)'
    );
    expect(atlasLike.noticePeriodDaysMax).toBe(15);

    const hyphenRange = JDIntelligenceService.extractAdditionalJobAttributes(
      'Notice period: 0-15 days preferred.'
    );
    expect(hyphenRange.noticePeriodDaysMax).toBe(15);

    const zeroOnly = JDIntelligenceService.extractAdditionalJobAttributes(
      'Joining: Immediate Joiners only.'
    );
    expect(zeroOnly.noticePeriodDaysMax).toBe(0);
  });

  it('distinguishes explicit_mandatory, recommended_mandatory, required, preferred, and supporting across IT and non-IT JDs without auto-enforcing recommendations', () => {
    const sampleSkills: ExtractedSkillItem[] = [
      {
        skillName: 'Atlassian Jira',
        normalizedSkillName: 'atlassian jira',
        matchRule: 'preferred_current_or_previous',
        minYearsExperience: null,
        weight: 6,
        synonyms: ['Jira'],
        rawSnippet: 'Atlassian Jira: Strong experience in Jira administration and configuration.',
        section: 'Required Technical Skills',
        skillCategory: 'tools_technologies',
        explicitOrInferred: 'explicit',
      },
      {
        skillName: 'Jira Administration',
        normalizedSkillName: 'jira administration',
        matchRule: 'preferred_current_or_previous',
        minYearsExperience: null,
        weight: 6,
        synonyms: [],
        rawSnippet: 'Workflows, custom fields, screens, schemes, and permissions.',
        section: 'Required Technical Skills',
        skillCategory: 'technical',
        explicitOrInferred: 'explicit',
      },
      {
        skillName: 'Confluence',
        normalizedSkillName: 'confluence',
        matchRule: 'preferred_current_or_previous',
        minYearsExperience: null,
        weight: 6,
        synonyms: [],
        rawSnippet: 'Administration, space management, and integration with Jira.',
        section: 'Required Technical Skills',
        skillCategory: 'tools_technologies',
        explicitOrInferred: 'explicit',
      },
      {
        skillName: 'Kubernetes',
        normalizedSkillName: 'kubernetes',
        matchRule: 'mandatory_current_or_previous',
        minYearsExperience: null,
        weight: 8,
        synonyms: ['K8s'],
        rawSnippet: 'Good to have exposure to Kubernetes.',
        section: 'Preferred',
        skillCategory: 'tools_technologies',
        explicitOrInferred: 'explicit',
      },
      {
        skillName: 'ITIL Incident Management',
        normalizedSkillName: 'itil incident management',
        matchRule: 'mandatory_current_or_previous',
        minYearsExperience: null,
        weight: 9,
        synonyms: [],
        rawSnippet: 'Must have mandatory hands-on experience in ITIL Incident Management.',
        section: 'Requirements',
        skillCategory: 'process_specific',
        explicitOrInferred: 'explicit',
      },
      {
        skillName: 'Stakeholder Collaboration',
        normalizedSkillName: 'stakeholder collaboration',
        matchRule: 'preferred_current_or_previous',
        minYearsExperience: null,
        weight: 4,
        synonyms: [],
        rawSnippet: 'Collaborate with stakeholders to understand business requirements.',
        section: 'Key Responsibilities',
        skillCategory: 'communication',
        explicitOrInferred: 'explicit',
      },
    ];

    const classified = JDIntelligenceService.classifyContextualSkillPriorities(
      sampleSkills,
      'Atlassian Jira Administrator / Developer',
      'We are looking for experienced Atlassian Jira Administrators with strong hands-on expertise in Jira administration.',
      {
        ...emptySections,
        summary: 'We are looking for experienced Atlassian Jira Administrators with strong hands-on expertise in Jira administration.',
        requirements: 'Atlassian Jira: Strong experience. Jira Administration. Confluence.',
        responsibilities: 'Collaborate with stakeholders.',
        preferred: 'Good to have exposure to Kubernetes.',
      }
    );

    const byName = new Map(classified.map((s) => [s.skillName, s]));
    expect(byName.get('Atlassian Jira')?.recommendedPriority).toBe('recommended_mandatory');
    // Must NOT auto-enforce as mandatory filter before recruiter confirms
    expect(byName.get('Atlassian Jira')?.matchRule).toBe('preferred_current_or_previous');
    expect(byName.get('Atlassian Jira')?.needsConfirmation).toBe(true);

    expect(byName.get('Jira Administration')?.recommendedPriority).toBe('recommended_mandatory');
    expect(byName.get('Confluence')?.recommendedPriority).toBe('required');
    expect(byName.get('Kubernetes')?.recommendedPriority).toBe('preferred');
    expect(byName.get('Kubernetes')?.matchRule).toBe('preferred_current_or_previous');
    expect(byName.get('ITIL Incident Management')?.recommendedPriority).toBe('explicit_mandatory');
    expect(byName.get('ITIL Incident Management')?.matchRule).toBe('mandatory_current_or_previous');
    expect(byName.get('Stakeholder Collaboration')?.recommendedPriority).toBe('supporting');
  });

  it('caps EHRI below 75 with plain-English advisory when zero mandatory skills are confirmed and exposes recruiterConfirmationCompleteness', () => {
    const ehri = JDIntelligenceService.calculateEHRI(
      {
        title: 'Atlassian Jira Administrator',
        originalTitle: 'Atlassian Jira Administrator',
        normalizedTitle: 'atlassian jira administrator',
        jobFamily: 'it',
        domain: 'it_software',
        domainDisplayName: 'IT & Software',
        alternateDesignations: ['Jira Administrator'],
        minExperienceYears: 4,
        maxExperienceYears: 14,
        relevantExperienceYears: null,
        isExperienceUnspecified: false,
        location: '',
        openToRemote: false,
        extractedSkills: [
          {
            skillName: 'Atlassian Jira',
            normalizedSkillName: 'atlassian jira',
            matchRule: 'preferred_current_or_previous',
            minYearsExperience: null,
            weight: 8,
            synonyms: [],
            recommendedPriority: 'recommended_mandatory',
            needsConfirmation: true,
          },
        ],
        educationRequirements: [],
        certificationRequirements: [],
        keyResponsibilities: ['Administer Jira environments and workflows.'],
        summary: 'Jira Administrator role.',
        reliability: {} as any,
      },
      {
        ...emptySections,
        summary: 'Jira Administrator role with 4-14 years experience.',
        responsibilities: 'Administer Jira environments, workflows, and permissions.',
        requirements: 'Atlassian Jira Administration and ScriptRunner required.',
      },
      80
    );

    expect(ehri.ehriScore).toBeLessThanOrEqual(74);
    expect(ehri.requiresRecruiterReview).toBe(true);
    expect(ehri.recruiterConfirmationCompleteness).toBe(0);
    expect(ehri.criticalWarnings.join(' ')).not.toContain('CONFIRM_CORE_COMPETENCY_PRIORITIES');
    expect(ehri.advisoryMessage).toContain('AI-recommended mandatory competencies');
  });
});
