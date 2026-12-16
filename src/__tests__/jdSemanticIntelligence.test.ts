import { describe, it, expect, vi, afterEach } from 'vitest';
import { JDIntelligenceService } from '../services/jdIntelligence.js';
import { AIFactory } from '../services/ai/aiFactory.js';

describe('Universal LLM-First JD Semantic Intelligence (v3.0.0-llm-first)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Case 1 (Technical Support Engineer I/II): blocks Support->Developer mutation and extracts genuine support competencies', async () => {
    vi.spyOn(AIFactory, 'executeWithProviderDetails').mockResolvedValue({
      result: {
        title: 'Technical Support Engineer I/II',
        domain: 'general_professional',
        alternateDesignations: [
          'Technical Support Specialist',
          'Technical Support Developer', // should be filtered out by safeguard!
          'Senior Technical Support Engineer', // should be filtered out (no Senior in primary)!
          'Application Support Engineer',
          'L2 Support Engineer',
        ],
        minExperienceYears: 2,
        maxExperienceYears: 5,
        extractedSkills: [
          {
            skillName: 'Technical Support Engineer I/II', // designation-as-skill -> filtered
            normalizedSkillName: 'technical support engineer i/ii',
            matchRule: 'mandatory_current_or_previous',
            minYearsExperience: null,
            weight: 8,
            synonyms: [],
          },
          {
            skillName: '2-5 years of experience', // experience-as-skill -> filtered
            normalizedSkillName: '2-5 years of experience',
            matchRule: 'mandatory_current_or_previous',
            minYearsExperience: null,
            weight: 8,
            synonyms: [],
          },
          {
            skillName: 'Incident Management',
            normalizedSkillName: 'incident management',
            matchRule: 'mandatory_current_or_previous',
            explicitOrInferred: 'inferred',
            skillCategory: 'functional',
            minYearsExperience: null,
            weight: 8,
            synonyms: ['Incident Handling'],
            rawSnippet: 'Handle customer escalations and incident management',
          },
          {
            skillName: 'Root Cause Analysis',
            normalizedSkillName: 'root cause analysis',
            matchRule: 'mandatory_current_or_previous',
            explicitOrInferred: 'inferred',
            skillCategory: 'functional',
            minYearsExperience: null,
            weight: 8,
            synonyms: ['RCA'],
            rawSnippet: 'Perform root cause analysis for production issues',
          },
          {
            skillName: 'SQL Troubleshooting',
            normalizedSkillName: 'sql troubleshooting',
            matchRule: 'preferred_current_or_previous',
            explicitOrInferred: 'explicit',
            skillCategory: 'technical',
            minYearsExperience: null,
            weight: 6,
            synonyms: ['SQL'],
            rawSnippet: 'Good-to-Have: SQL troubleshooting',
            section: 'preferred',
          },
        ],
      } as any,
      providerName: 'groq',
      modelName: 'openai/gpt-oss-20b',
      usedFallback: false,
      failures: [],
    });

    const res = await JDIntelligenceService.analyzeJobDescription(
      'Technical Support Engineer I/II',
      'Requirements: 2-5 years. Handle customer escalations, incident management, and root cause analysis. Good-to-Have: SQL troubleshooting.',
      { preserveManualTitle: true }
    );

    expect(res.providerUsed).toBe('ai_provider');
    expect(res.title).toBe('Technical Support Engineer I/II');
    expect(res.alternateDesignations).not.toContain('Technical Support Developer');
    expect(res.alternateDesignations).not.toContain('Senior Technical Support Engineer');
    expect(res.alternateDesignations).toContain('Application Support Engineer');

    const skillNames = res.extractedSkills.map((s) => s.skillName);
    expect(skillNames).toContain('Incident Management');
    expect(skillNames).toContain('Root Cause Analysis');
    expect(skillNames).toContain('SQL Troubleshooting');
    expect(skillNames).not.toContain('Technical Support Engineer I/II');
    expect(skillNames).not.toContain('2-5 years of experience');
  });

  it('Case 3 (SAP ME/MII Developer): preserves SAP specialization, keeps Good-to-Have JavaScript as preferred, excludes Wilton/San Diego', async () => {
    vi.spyOn(AIFactory, 'executeWithProviderDetails').mockResolvedValue({
      result: {
        title: 'SAP ME/MII Developer',
        domain: 'it_software',
        alternateDesignations: [
          'SAP Manufacturing Execution Developer',
          'SAP ME/MII Engineer',
          'Software Engineer', // stripped SAP -> must be filtered!
          'SDE', // stripped SAP -> must be filtered!
        ],
        minExperienceYears: 5,
        maxExperienceYears: 8,
        extractedSkills: [
          {
            skillName: 'Wilton', // header location -> must be filtered!
            normalizedSkillName: 'wilton',
            matchRule: 'mandatory_current_or_previous',
            minYearsExperience: null,
            weight: 5,
            synonyms: [],
          },
          {
            skillName: 'SAP ME',
            normalizedSkillName: 'sap me',
            matchRule: 'mandatory_current_or_previous',
            minYearsExperience: null,
            weight: 9,
            synonyms: ['SAP Manufacturing Execution'],
            rawSnippet: 'Must Have: SAP ME, SAP MII, SAP PP',
          },
          {
            skillName: 'SAP MII',
            normalizedSkillName: 'sap mii',
            matchRule: 'mandatory_current_or_previous',
            minYearsExperience: null,
            weight: 9,
            synonyms: ['SAP Manufacturing Integration and Intelligence'],
            rawSnippet: 'Must Have: SAP ME, SAP MII, SAP PP',
          },
          {
            skillName: 'JavaScript',
            normalizedSkillName: 'javascript',
            matchRule: 'mandatory_current_or_previous', // LLM misclassified Good-to-Have -> safeguard downgrades!
            minYearsExperience: null,
            weight: 5,
            synonyms: ['JS'],
            rawSnippet: 'Good-to-Have: JavaScript, UI5',
            section: 'Good-to-Have',
          },
        ],
      } as any,
      providerName: 'groq',
      modelName: 'openai/gpt-oss-20b',
      usedFallback: false,
      failures: [],
    });

    const jd = `Role: SAP ME/MII Developer\nLocations: Wilton, CT / San Diego, CA\nExperience: 5-8 years\nMust Have: SAP ME, SAP MII, SAP PP.\nGood-to-Have: JavaScript, UI5.`;
    const res = await JDIntelligenceService.analyzeJobDescription('SAP ME/MII Developer', jd, { preserveManualTitle: true });

    expect(res.alternateDesignations).toContain('SAP Manufacturing Execution Developer');
    expect(res.alternateDesignations).not.toContain('Software Engineer');
    expect(res.alternateDesignations).not.toContain('SDE');

    const names = res.extractedSkills.map((s) => s.skillName);
    expect(names).toContain('SAP ME');
    expect(names).toContain('SAP MII');
    expect(names).not.toContain('Wilton');
    const js = res.extractedSkills.find((s) => s.skillName === 'JavaScript');
    expect(js?.matchRule).toBe('preferred_current_or_previous');
  });

  it('Case 4 (Infrastructure Specialist) & Phase 10: returns honest degraded_preview with capped EHRI <= 42 when LLM is unavailable', async () => {
    vi.spyOn(AIFactory, 'executeWithProviderDetails').mockResolvedValue({
      result: null,
      usedFallback: true,
      failures: [{ provider: 'groq:openai/gpt-oss-20b', error: '429 rate limit' }],
    });

    const res = await JDIntelligenceService.analyzeJobDescription(
      'Infrastructure Specialist',
      'Position: Infrastructure Specialist (Contract-to-Hire)\nResponsibilities:\n- Manage infrastructure operations across servers, networks, storage, and cloud environments.\n- Execute patching, backup and recovery activities.',
      { preserveManualTitle: true }
    );

    expect(res.providerUsed).toBe('deterministic_preview');
    expect(res.extractionStatus).toBe('degraded_preview');
    expect(res.reliability.requiresRecruiterReview).toBe(true);
    expect(res.reliability.ehriScore).toBeLessThanOrEqual(42);
    expect(res.reliability.criticalWarnings.length).toBeGreaterThan(0);
  });
});
