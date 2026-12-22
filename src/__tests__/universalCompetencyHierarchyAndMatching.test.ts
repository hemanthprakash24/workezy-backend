import { describe, it, expect } from 'vitest';
import { MATCH_RULES, SKILL_CATEGORIES, EVIDENCE_STRENGTH } from '../config/constants.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import {
  JDIntelligenceService,
  type ExtractedSkillItem,
  type JDSectionSegmentation,
} from '../services/jdIntelligence.js';

describe('Universal Competency Hierarchy, Multi-Source Reconciliation & Anti-Duplicate Scoring', () => {
  it('reconciles Required Technical Skills across multiple sections even when LLM tagged Responsibilities first', () => {
    const sections: JDSectionSegmentation = {
      summary: 'Atlassian Jira Administrator / Developer to manage Jira and Confluence.',
      responsibilities:
        'Administer Jira workflows, custom fields, screens, schemes, Confluence Administration, Jira Service Management, and Jira Automation.',
      requirements:
        'Required Technical Skills: Jira Administration, Jira Service Management, Confluence, Jira Automation, Groovy, ScriptRunner, REST API Integration, Scrum, Kanban. Good to have: AWS Cloud.',
      preferred: 'Good to have: AWS Cloud.',
    };

    const llmSkills: ExtractedSkillItem[] = [
      {
        skillName: 'Jira Administration',
        skillCategory: 'technical',
        matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        weight: 8,
        explicitOrInferred: 'explicit',
        confidence: 'high',
        section: 'Required Technical Skills',
        rawSnippet: 'Jira Administration',
      },
      {
        skillName: 'Jira Service Management',
        skillCategory: 'tools_tech',
        matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        weight: 6,
        explicitOrInferred: 'explicit',
        confidence: 'high',
        section: 'Key Responsibilities',
        rawSnippet: 'Manage Jira Service Management queues and SLAs',
      },
      {
        skillName: 'Confluence Administration',
        skillCategory: 'tools_tech',
        matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        weight: 6,
        explicitOrInferred: 'explicit',
        confidence: 'high',
        section: 'Key Responsibilities',
        rawSnippet: 'Confluence Administration and space setup',
      },
      {
        skillName: 'Jira Automation',
        skillCategory: 'tools_tech',
        matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        weight: 6,
        explicitOrInferred: 'explicit',
        confidence: 'high',
        section: 'Key Responsibilities',
        rawSnippet: 'Build Jira Automation rules',
      },
      {
        skillName: 'Jira Workflows',
        skillCategory: 'technical',
        matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        weight: 5,
        explicitOrInferred: 'explicit',
        confidence: 'high',
        section: 'Key Responsibilities',
        rawSnippet: 'Administer Jira workflows, custom fields, screens, schemes',
      },
      {
        skillName: 'AWS Cloud',
        skillCategory: 'technical',
        matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        weight: 4,
        explicitOrInferred: 'explicit',
        confidence: 'medium',
        section: 'Required Technical Skills',
        rawSnippet: 'Good to have: AWS Cloud',
      },
    ];

    const out = JDIntelligenceService.classifyContextualSkillPriorities(
      llmSkills,
      'Atlassian Jira Administrator / Developer',
      `${sections.summary}\n${sections.requirements}\n${sections.responsibilities}`,
      sections
    );

    const get = (n: string) => out.find((s) => s.skillName === n)!;
    expect(get('Jira Administration').recommendedPriority).toBe('recommended_mandatory');
    expect(get('Jira Service Management').recommendedPriority).toBe('required');
    expect(get('Jira Service Management').section).toContain('Required Technical Skills');
    expect(get('Confluence Administration').recommendedPriority).toBe('required');
    expect(get('Confluence Administration').section).toContain('Required Technical Skills');
    expect(get('Jira Automation').recommendedPriority).toBe('required');
    expect(get('Jira Workflows').recommendedPriority).toBe('supporting');
    expect(get('Jira Workflows').parentSkill).toBe('Jira Administration');
    // Respects contextual "Good to have" exception even inside Required Technical Skills
    expect(get('AWS Cloud').recommendedPriority).toBe('preferred');
  });

  it('prevents parent-child duplicate scoring while keeping independent modules unfulfilled by general platform skills', () => {
    const reqSkills = [
      { skillName: 'Jira Administration', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, weight: 9 },
      { skillName: 'Jira Workflows', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, weight: 5, parentSkill: 'Jira Administration', recommendedPriority: 'supporting' },
      { skillName: 'Jira Custom Fields', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, weight: 5, parentSkill: 'Jira Administration', recommendedPriority: 'supporting' },
      { skillName: 'Jira Service Management', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, weight: 7 },
      { skillName: 'Groovy', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, weight: 7 },
    ];

    const candSkills = [
      {
        skillName: 'Jira Administration',
        category: SKILL_CATEGORIES.CURRENT_PROJECT,
        evidenceStrength: EVIDENCE_STRENGTH.HIGH,
        yearsExperience: 4,
      },
      {
        skillName: 'Jira Workflows',
        category: SKILL_CATEGORIES.CURRENT_PROJECT,
        evidenceStrength: EVIDENCE_STRENGTH.HIGH,
        yearsExperience: 4,
      },
      {
        skillName: 'Jira Custom Fields',
        category: SKILL_CATEGORIES.CURRENT_PROJECT,
        evidenceStrength: EVIDENCE_STRENGTH.HIGH,
        yearsExperience: 4,
      },
    ];

    const result = MatchingEngine.evaluateSkillMatchItems(candSkills, reqSkills);

    // totalWeight only counts non-child independent competencies: 9 + 7 + 7 = 23 (NOT 9+5+5+7+7=33)
    expect(result.totalWeight).toBe(23);
    const parentMatch = result.skillMatches.find((m) => m.skillName === 'Jira Administration')!;
    expect(result.earnedWeight).toBeCloseTo(7.65, 2);
    expect(parentMatch.scoreContribution).toBe(7.7);
    expect(result.earnedWeight).toBeLessThanOrEqual(9);
    expect(result.mandatoryPassed).toBe(true);

    const wf = result.skillMatches.find((m) => m.skillName === 'Jira Workflows')!;
    expect(wf.scoreContribution).toBe(0);
    expect(wf.reason).toContain('no duplicate score inflation');

    // General Jira Administration does NOT prove JSM or Groovy
    const jsm = result.skillMatches.find((m) => m.skillName === 'Jira Service Management')!;
    const groovy = result.skillMatches.find((m) => m.skillName === 'Groovy')!;
    expect(jsm.scoreContribution).toBe(0);
    expect(groovy.scoreContribution).toBe(0);
  });

  it('classifies representative IT & non-IT domains (Healthcare, Manufacturing, Cybersecurity, Payroll) accurately without hardcoding', () => {
    const domains: Array<{ title: string; skill: string; section: string; snippet: string; expected: string }> = [
      { title: 'Cybersecurity Analyst', skill: 'SIEM', section: 'Required Technical Skills', snippet: 'Hands-on SIEM monitoring', expected: 'required' },
      { title: 'US Payroll Accountant', skill: 'ADP Workforce Now', section: 'Requirements', snippet: 'Must have ADP Workforce Now', expected: 'explicit_mandatory' },
      { title: 'Healthcare Operations Coordinator', skill: 'HIPAA Compliance', section: 'Requirements', snippet: 'Working knowledge of HIPAA Compliance', expected: 'required' },
      { title: 'Plant Maintenance Engineer', skill: 'Preventive Maintenance', section: 'Responsibilities', snippet: 'Execute preventive maintenance schedules', expected: 'supporting' },
    ];

    for (const d of domains) {
      const out = JDIntelligenceService.classifyContextualSkillPriorities(
        [
          {
            skillName: d.skill,
            skillCategory: 'technical',
            matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
            weight: 7,
            explicitOrInferred: 'explicit',
            confidence: 'high',
            section: d.section,
            rawSnippet: d.snippet,
          },
        ],
        d.title,
        d.snippet,
        {
          summary: d.title,
          requirements: d.section.toLowerCase().includes('req') ? d.snippet : '',
          responsibilities: d.section.toLowerCase().includes('resp') ? d.snippet : '',
        }
      );
      expect(out[0].recommendedPriority).toBe(d.expected);
    }
  });

  it('recovers Required Technical Skills deterministically from raw JD text even when LLM omits sections.requirements', () => {
    const rawJd = `Job Summary
Seeking an Atlassian Jira Administrator / Developer.

Key Responsibilities
Administer Jira and Confluence environments.

Required Technical Skills
Jira Administration: Workflows, custom fields, screens, schemes, and permissions.
Jira Service Management: Configuration of service desks, SLAs, queues, and request types.
Confluence: Administration, space management, and integration with Jira.
Automation: Jira Automation and workflow automation.
Scripting: Groovy and ScriptRunner experience.
REST APIs: Jira API integration and customization.
Agile Methodologies: Scrum, Kanban, and Agile project management.`;

    // Simulate LLM omitting sections.requirements AND tagging everything as Key Responsibilities
    const emptyLlmSections: JDSectionSegmentation = {
      summary: 'Seeking an Atlassian Jira Administrator / Developer.',
      responsibilities: rawJd,
      requirements: '',
      preferred: '',
    };

    const llmSkills: ExtractedSkillItem[] = [
      {
        skillName: 'Jira Administration',
        skillCategory: 'technical',
        matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        weight: 8,
        explicitOrInferred: 'explicit',
        confidence: 'high',
        section: 'Key Responsibilities',
        rawSnippet: 'Administer Jira environments',
      },
      {
        skillName: 'Jira Service Management',
        skillCategory: 'tools_tech',
        matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        weight: 6,
        explicitOrInferred: 'explicit',
        confidence: 'high',
        section: 'Key Responsibilities',
        rawSnippet: 'Configure Jira Service Management',
      },
      {
        skillName: 'Confluence Space Management',
        skillCategory: 'tools_tech',
        matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        weight: 6,
        explicitOrInferred: 'explicit',
        confidence: 'high',
        section: 'Key Responsibilities',
        rawSnippet: 'Confluence space management',
      },
      {
        skillName: 'Jira Automation',
        skillCategory: 'tools_tech',
        matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        weight: 6,
        explicitOrInferred: 'explicit',
        confidence: 'high',
        section: 'Key Responsibilities',
        rawSnippet: 'Develop automation rules',
      },
    ];

    const out = JDIntelligenceService.classifyContextualSkillPriorities(
      llmSkills,
      'Atlassian Jira Administrator / Developer',
      rawJd,
      emptyLlmSections
    );

    const get = (n: string) => out.find((s) => s.skillName === n);
    expect(get('Jira Administration')?.recommendedPriority).toBe('recommended_mandatory');
    expect(get('Jira Service Management')?.recommendedPriority).toBe('required');
    expect(get('Jira Automation')?.recommendedPriority).toBe('required');
    // Confluence Space Management must NOT wrongly link to Jira Service Management via generic token "management"
    expect(get('Confluence Space Management')?.parentSkill).not.toBe('Jira Service Management');
    // Omitted required skills (e.g. Groovy, ScriptRunner, Scrum, Kanban) recovered deterministically
    expect(get('Groovy')?.recommendedPriority).toBe('required');
    expect(get('ScriptRunner')?.recommendedPriority).toBe('required');
    expect(get('Scrum')?.recommendedPriority).toBe('required');
    expect(get('Kanban')?.recommendedPriority).toBe('required');
  });
});
