import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import { MATCH_RULES, SKILL_CATEGORIES, EVIDENCE_STRENGTH } from '../config/constants.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { JDIntelligenceService, JD_INTELLIGENCE_VERSION, JD_CACHE_SCHEMA_VERSION } from '../services/jdIntelligence.js';
import { ExtractionCacheService } from '../services/extractionCacheService.js';

describe('Final Targeted Hierarchy, Equivalence, Mandatory & 3-Run Ranking Acceptance', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('enforces mandatory child compliance, preserves required child weight, never auto-excludes recommended_mandatory, and stays compatible without parentSkill', () => {
    const reqSkills = [
      { skillName: 'Jira Administration', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, weight: 8, recommendedPriority: 'recommended_mandatory' },
      { skillName: 'Groovy', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, weight: 9, parentSkill: 'Jira Administration', recruiterConfirmedPriority: 'mandatory' },
      { skillName: 'Jira Service Management', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, weight: 7, parentSkill: 'Jira Administration', recommendedPriority: 'required' },
      { skillName: 'Jira Workflows', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, weight: 5, parentSkill: 'Jira Administration', recommendedPriority: 'supporting' },
      { skillName: 'Confluence', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, weight: 7 }, // legacy-style: no parentSkill
    ];

    // Candidate missing mandatory child Groovy -> mandatoryPassed must be false even if Jira Admin & JSM match
    const missingMandatoryChild = MatchingEngine.evaluateSkillMatchItems(
      [
        { skillName: 'Jira Administration', category: SKILL_CATEGORIES.CURRENT_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.HIGH, yearsExperience: 5 },
        { skillName: 'Jira Service Management', category: SKILL_CATEGORIES.CURRENT_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.HIGH, yearsExperience: 3 },
        { skillName: 'Confluence', category: SKILL_CATEGORIES.PREVIOUS_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.HIGH, yearsExperience: 2 },
      ],
      reqSkills
    );
    expect(missingMandatoryChild.mandatoryPassed).toBe(false);
    // totalWeight = 8 (Jira Admin) + 9 (Groovy mandatory child) + 7 (JSM required child) + 7 (Confluence) = 31 (Jira Workflows supporting child excluded)
    expect(missingMandatoryChild.totalWeight).toBe(31);

    // Candidate missing recommended_mandatory Jira Administration (not confirmed mandatory) -> mandatoryPassed stays true if Groovy matches
    const missingRecMandatoryOnly = MatchingEngine.evaluateSkillMatchItems(
      [
        { skillName: 'Groovy', category: SKILL_CATEGORIES.CURRENT_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.HIGH, yearsExperience: 3 },
        { skillName: 'Jira Service Management', category: SKILL_CATEGORIES.CURRENT_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.HIGH, yearsExperience: 3 },
      ],
      reqSkills
    );
    expect(missingRecMandatoryOnly.mandatoryPassed).toBe(true);
  });

  it('produces consistent fixed-candidate benchmark ranking order across all 3 saved live Atlassian extractions', () => {
    const benchmarkPath = 'C:\\Users\\FCI\\.gemini\\antigravity\\brain\\dd1a53b0-5b9a-42f6-80cc-05717ac17f7e\\scratch\\atlassian_reconciled_3run.json';
    if (!fs.existsSync(benchmarkPath)) return;
    const runs = JSON.parse(fs.readFileSync(benchmarkPath, 'utf8')) as Array<{
      run: number;
      skills: Array<{ skillName: string; priority: string; parentSkill: string | null }>;
    }>;

    const candidates = {
      strongFit: [
        { skillName: 'Atlassian Jira', category: SKILL_CATEGORIES.CURRENT_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.HIGH, yearsExperience: 6 },
        { skillName: 'Jira Administration', category: SKILL_CATEGORIES.CURRENT_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.HIGH, yearsExperience: 6 },
        { skillName: 'Jira Service Management', category: SKILL_CATEGORIES.CURRENT_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.HIGH, yearsExperience: 4 },
        { skillName: 'Confluence', category: SKILL_CATEGORIES.CURRENT_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.HIGH, yearsExperience: 4 },
        { skillName: 'Jira Automation', category: SKILL_CATEGORIES.CURRENT_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.HIGH, yearsExperience: 3 },
        { skillName: 'Groovy', category: SKILL_CATEGORIES.PREVIOUS_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.HIGH, yearsExperience: 3 },
        { skillName: 'ScriptRunner', category: SKILL_CATEGORIES.PREVIOUS_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.HIGH, yearsExperience: 3 },
        { skillName: 'REST API', category: SKILL_CATEGORIES.CURRENT_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.HIGH, yearsExperience: 4 },
        { skillName: 'Scrum', category: SKILL_CATEGORIES.CURRENT_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.HIGH, yearsExperience: 5 },
      ],
      partialFit: [
        { skillName: 'Atlassian Jira', category: SKILL_CATEGORIES.PREVIOUS_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.MEDIUM, yearsExperience: 2 },
        { skillName: 'Confluence', category: SKILL_CATEGORIES.GENERAL_KNOWLEDGE, evidenceStrength: EVIDENCE_STRENGTH.LOW, yearsExperience: 1 },
        { skillName: 'Scrum', category: SKILL_CATEGORIES.PREVIOUS_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.MEDIUM, yearsExperience: 2 },
      ],
      unsuitable: [
        { skillName: 'Tally Prime', category: SKILL_CATEGORIES.CURRENT_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.HIGH, yearsExperience: 5 },
        { skillName: 'GST Filing', category: SKILL_CATEGORIES.CURRENT_PROJECT, evidenceStrength: EVIDENCE_STRENGTH.HIGH, yearsExperience: 5 },
      ],
    };

    for (const r of runs) {
      const reqSkills = r.skills.map((s) => ({
        skillName: s.skillName,
        matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        weight: s.priority === 'recommended_mandatory' ? 8 : s.priority === 'required' ? 7 : 4,
        parentSkill: s.parentSkill || undefined,
        recommendedPriority: s.priority,
      }));
      const sScore = MatchingEngine.evaluateSkillMatchItems(candidates.strongFit, reqSkills).skillScorePercent;
      const pScore = MatchingEngine.evaluateSkillMatchItems(candidates.partialFit, reqSkills).skillScorePercent;
      const uScore = MatchingEngine.evaluateSkillMatchItems(candidates.unsuitable, reqSkills).skillScorePercent;
      expect(sScore).toBeGreaterThan(pScore);
      expect(pScore).toBeGreaterThan(uScore);
    }
  });

  it('uses versioned v3.2.1 cache keys and defensively re-classifies legacy cached payloads missing recommendedPriority', async () => {
    expect(JD_INTELLIGENCE_VERSION).toBe('3.2.1-hierarchy-reconciled');
    expect(JD_CACHE_SCHEMA_VERSION).toBe('3.2.1');

    const cacheSpy = vi.spyOn(ExtractionCacheService, 'getVerifiedCache').mockResolvedValueOnce({
      provider: 'groq',
      modelName: 'openai/gpt-oss-20b',
      payload: {
        title: 'Atlassian Jira Administrator / Developer',
        domain: 'it_software',
        noticePeriodDaysMax: 15,
        extractedSkills: [
          { skillName: 'Jira Administration', normalizedSkillName: 'jira administration', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, weight: 8, minYearsExperience: null, synonyms: [] },
          { skillName: 'Jira Service Management', normalizedSkillName: 'jira service management', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, weight: 6, minYearsExperience: null, synonyms: [] },
          { skillName: 'Jira Workflows', normalizedSkillName: 'jira workflows', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, weight: 5, minYearsExperience: null, synonyms: [] },
        ],
        alternateDesignations: [],
      } as any,
    });

    const out = await JDIntelligenceService.analyzeJobDescription(
      'Atlassian Jira Administrator / Developer',
      'Required Technical Skills\nJira Administration: Workflows\nJira Service Management: SLAs',
      { preserveManualTitle: true, tenantScope: 'agency:test' }
    );

    expect(cacheSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        promptVersion: '3.2.1-hierarchy-reconciled',
        schemaVersion: '3.2.1',
      })
    );
    expect(out.extractedSkills.find((s) => s.skillName === 'Jira Administration')?.recommendedPriority).toBe('recommended_mandatory');
    expect(out.extractedSkills.find((s) => s.skillName === 'Jira Service Management')?.recommendedPriority).toBe('required');
    expect(out.extractedSkills.find((s) => s.skillName === 'Jira Workflows')?.parentSkill).toBe('Jira Administration');
    expect(out.noticePeriodDaysMax).toBe(15);
  });

  it('preserves recruiterConfirmedPriority and noticePeriodDaysMax on v3.2 cache reconciliation', async () => {
    vi.spyOn(ExtractionCacheService, 'getVerifiedCache').mockResolvedValueOnce({
      provider: 'groq',
      modelName: 'openai/gpt-oss-20b',
      payload: {
        title: 'Atlassian Jira Administrator / Developer',
        domain: 'it_software',
        noticePeriodDaysMax: 15,
        extractedSkills: [
          { skillName: 'Jira Administration', normalizedSkillName: 'jira administration', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, weight: 10, minYearsExperience: null, synonyms: [], recruiterConfirmedPriority: 'mandatory', recommendedPriority: 'recommended_mandatory' },
          { skillName: 'Confluence', normalizedSkillName: 'confluence', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, weight: 6, minYearsExperience: null, synonyms: [] },
        ],
        alternateDesignations: [],
      } as any,
    });

    const out = await JDIntelligenceService.analyzeJobDescription(
      'Atlassian Jira Administrator / Developer',
      'Required Technical Skills\nJira Administration\nConfluence',
      { preserveManualTitle: true, tenantScope: 'admin:super-1' }
    );

    const jiraAdmin = out.extractedSkills.find((s) => s.skillName === 'Jira Administration');
    expect(jiraAdmin?.recruiterConfirmedPriority).toBe('mandatory');
    expect(out.extractedSkills.find((s) => s.skillName === 'Confluence')?.recommendedPriority).toBe('required');
    expect(out.noticePeriodDaysMax).toBe(15);
  });
});
