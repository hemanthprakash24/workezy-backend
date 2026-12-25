import { describe, it, expect, vi, afterEach } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { ROLES, MATCH_RULES } from '../config/constants.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { AuditLog } from '../models/AuditLog.js';
import * as access from '../services/premiumAccess.js';
import * as organization from '../services/organizationService.js';
import {
  JDIntelligenceService,
  type ExtractedSkillItem,
  type JDSectionSegmentation,
} from '../services/jdIntelligence.js';

describe('Universal Contextual Skill Prioritization & Commercial Protection', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const ATLASSIAN_SECTIONS: JDSectionSegmentation = {
    summary: 'Looking for an experienced Atlassian Jira Administrator / Developer to own Jira platform governance and workflows.',
    responsibilities:
      'Create and customize Jira workflows, screens, fields, permissions, and schemes. Manage Jira user management, dashboard management, troubleshooting, upgrades and migrations.',
    requirements:
      'Strong hands-on experience in Jira Administration, Jira Workflow Configuration, Jira Service Management, Jira Automation, REST API Integration, Confluence, Groovy, ScriptRunner, Scrum, Kanban, and Atlassian Tools Expertise.',
    preferred: 'Good to have: AWS Cloud exposure.',
    other: 'Notice Period: 0-15 days. Experience: 4 to 14 years.',
  };

  const makeAtlassianSkills = (): ExtractedSkillItem[] => [
    {
      skillName: 'Jira Administration',
      skillCategory: 'technical',
      matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
      weight: 8,
      explicitOrInferred: 'explicit',
      confidence: 'high',
      section: 'Required Technical Skills',
      rawSnippet: 'Strong hands-on experience in Jira Administration and configuration',
      recommendedPriority: 'recommended_mandatory',
      classificationReason: 'Explicit mention in JD',
    },
    {
      skillName: 'Jira Workflow Configuration',
      skillCategory: 'technical',
      matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
      weight: 8,
      explicitOrInferred: 'explicit',
      confidence: 'high',
      section: 'Key Responsibilities',
      rawSnippet: 'Create and customize Jira workflows, screens, fields, permissions, and schemes',
      recommendedPriority: 'recommended_mandatory',
    },
    {
      skillName: 'Jira Service Management',
      skillCategory: 'tools_tech',
      matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
      weight: 7,
      explicitOrInferred: 'explicit',
      confidence: 'high',
      section: 'Required Technical Skills',
      rawSnippet: 'Experience with Jira Service Management (JSM)',
      recommendedPriority: 'recommended_mandatory',
    },
    {
      skillName: 'Jira Automation',
      skillCategory: 'tools_tech',
      matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
      weight: 7,
      explicitOrInferred: 'explicit',
      confidence: 'high',
      section: 'Required Technical Skills',
      rawSnippet: 'Configure Jira Automation rules',
      recommendedPriority: 'recommended_mandatory',
    },
    {
      skillName: 'REST API Integration',
      skillCategory: 'technical',
      matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
      weight: 7,
      explicitOrInferred: 'explicit',
      confidence: 'high',
      section: 'Required Technical Skills',
      rawSnippet: 'REST API Integration with external systems',
    },
    {
      skillName: 'Confluence',
      skillCategory: 'tools_tech',
      matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
      weight: 7,
      explicitOrInferred: 'explicit',
      confidence: 'high',
      section: 'Required Technical Skills',
      rawSnippet: 'Administer Confluence spaces and integration',
    },
    {
      skillName: 'Groovy',
      skillCategory: 'technical',
      matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
      weight: 7,
      explicitOrInferred: 'explicit',
      confidence: 'high',
      section: 'Required Technical Skills',
      rawSnippet: 'Scripting with Groovy',
    },
    {
      skillName: 'ScriptRunner',
      skillCategory: 'tools_tech',
      matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
      weight: 7,
      explicitOrInferred: 'explicit',
      confidence: 'high',
      section: 'Required Technical Skills',
      rawSnippet: 'Custom listeners using ScriptRunner',
    },
    {
      skillName: 'Scrum',
      skillCategory: 'process_specific',
      matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
      weight: 6,
      explicitOrInferred: 'explicit',
      confidence: 'high',
      section: 'Required Technical Skills',
      rawSnippet: 'Agile frameworks including Scrum and Kanban',
    },
    {
      skillName: 'Kanban',
      skillCategory: 'process_specific',
      matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
      weight: 6,
      explicitOrInferred: 'explicit',
      confidence: 'high',
      section: 'Required Technical Skills',
      rawSnippet: 'Agile frameworks including Scrum and Kanban',
    },
    {
      skillName: 'Jira Troubleshooting',
      skillCategory: 'technical',
      matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
      weight: 6,
      explicitOrInferred: 'explicit',
      confidence: 'medium',
      section: 'Key Responsibilities',
      rawSnippet: 'Handle Jira troubleshooting and issue resolution',
      recommendedPriority: 'recommended_mandatory',
    },
    {
      skillName: 'Jira User Management',
      skillCategory: 'technical',
      matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
      weight: 6,
      explicitOrInferred: 'explicit',
      confidence: 'medium',
      section: 'Key Responsibilities',
      rawSnippet: 'Manage Jira user management and permissions',
    },
    {
      skillName: 'Jira Upgrades & Migrations',
      skillCategory: 'technical',
      matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
      weight: 6,
      explicitOrInferred: 'explicit',
      confidence: 'medium',
      section: 'Key Responsibilities',
      rawSnippet: 'Plan Jira upgrades and migrations',
    },
    {
      skillName: 'Atlassian Tools Expertise',
      skillCategory: 'tools_tech',
      matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
      weight: 6,
      explicitOrInferred: 'explicit',
      confidence: 'medium',
      section: 'Required Technical Skills',
      rawSnippet: 'Overall Atlassian Tools Expertise',
      recommendedPriority: 'recommended_mandatory',
    },
    {
      skillName: 'AWS Cloud',
      skillCategory: 'technical',
      matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
      weight: 4,
      explicitOrInferred: 'explicit',
      confidence: 'medium',
      section: 'Preferred',
      rawSnippet: 'Good to have: AWS Cloud exposure',
    },
  ];

  it('prevents mandatory flooding, preserves required technical/process skills, links parent-child responsibilities, and avoids generic reasons across 3 consistent runs', () => {
    const runs = [1, 2, 3].map(() =>
      JDIntelligenceService.classifyContextualSkillPriorities(
        makeAtlassianSkills(),
        'Atlassian Jira Administrator / Developer',
        `${ATLASSIAN_SECTIONS.summary}\n${ATLASSIAN_SECTIONS.requirements}`,
        ATLASSIAN_SECTIONS
      )
    );

    // Consistency across 3 runs
    const byRun = runs.map((r) => r.map((s) => `${s.skillName}:${s.recommendedPriority}`));
    expect(byRun[1]).toEqual(byRun[0]);
    expect(byRun[2]).toEqual(byRun[0]);

    const res = runs[0];
    const get = (name: string) => res.find((s) => s.skillName === name)!;

    // Core role competencies -> recommended_mandatory (NOT auto-enforced as mandatory filter)
    expect(get('Jira Administration').recommendedPriority).toBe('recommended_mandatory');
    expect(get('Jira Administration').matchRule).toBe(MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS);
    expect(get('Jira Workflow Configuration').recommendedPriority).toBe('recommended_mandatory');

    // Required technical & process_specific skills stay 'required'
    for (const reqName of [
      'Jira Service Management',
      'Jira Automation',
      'REST API Integration',
      'Confluence',
      'Groovy',
      'ScriptRunner',
      'Scrum',
      'Kanban',
    ]) {
      expect(get(reqName).recommendedPriority).toBe('required');
    }

    // Operational child responsibilities -> supporting + linked parentSkill
    for (const childName of ['Jira Troubleshooting', 'Jira User Management', 'Jira Upgrades & Migrations']) {
      expect(get(childName).recommendedPriority).toBe('supporting');
      expect(get(childName).parentSkill).toBeTruthy();
      expect(get(childName).minYearsExperience).toBeUndefined();
    }

    // Broad umbrella -> supporting with overlap note
    expect(get('Atlassian Tools Expertise').recommendedPriority).toBe('supporting');
    expect(get('Atlassian Tools Expertise').classificationReason).toContain('Overlaps with specific competencies');

    // Preferred -> preferred
    expect(get('AWS Cloud').recommendedPriority).toBe('preferred');

    // No generic "Explicit mention in JD" reasons remain
    expect(get('Jira Administration').classificationReason).not.toMatch(/^Explicit mention in JD$/i);
    expect(get('Jira Administration').classificationReason).toContain('Required Technical Skills');
  });

  it('works universally on non-IT JDs (Accounts Executive)', () => {
    const nonItSections: JDSectionSegmentation = {
      summary: 'Hiring an Accounts Executive for daily ledger and statutory compliance.',
      responsibilities: 'Handle bank reconciliation and invoice documentation.',
      requirements: 'Must have Tally Prime (2+ years). Knowledge of GST Filing and TDS Returns.',
      preferred: 'Nice to have: Zoho Books.',
    };
    const items: ExtractedSkillItem[] = [
      {
        skillName: 'Tally Prime',
        skillCategory: 'tools_tech',
        matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        weight: 8,
        minYearsExperience: 2,
        explicitOrInferred: 'explicit',
        confidence: 'high',
        section: 'Requirements',
        rawSnippet: 'Must have Tally Prime (2+ years)',
      },
      {
        skillName: 'GST Filing',
        skillCategory: 'functional_domain',
        matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        weight: 7,
        explicitOrInferred: 'explicit',
        confidence: 'high',
        section: 'Requirements',
        rawSnippet: 'Knowledge of GST Filing and TDS Returns',
      },
      {
        skillName: 'Bank Reconciliation',
        skillCategory: 'functional_domain',
        matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        weight: 5,
        explicitOrInferred: 'explicit',
        confidence: 'medium',
        section: 'Responsibilities',
        rawSnippet: 'Handle bank reconciliation and invoice documentation',
      },
      {
        skillName: 'Zoho Books',
        skillCategory: 'tools_tech',
        matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        weight: 4,
        explicitOrInferred: 'explicit',
        confidence: 'medium',
        section: 'Preferred',
        rawSnippet: 'Nice to have: Zoho Books',
      },
    ];

    const out = JDIntelligenceService.classifyContextualSkillPriorities(
      items,
      'Accounts Executive',
      `${nonItSections.summary}\n${nonItSections.requirements}`,
      nonItSections
    );
    expect(out.find((s) => s.skillName === 'Tally Prime')?.recommendedPriority).toBe('explicit_mandatory');
    expect(out.find((s) => s.skillName === 'GST Filing')?.recommendedPriority).toBe('required');
    expect(out.find((s) => s.skillName === 'Bank Reconciliation')?.recommendedPriority).toBe('supporting');
    expect(out.find((s) => s.skillName === 'Zoho Books')?.recommendedPriority).toBe('preferred');
  });

  it('allows recruiter drafts within quota, preserves paid review and audits admin overrides', async () => {
    const membership = vi.spyOn(organization, 'resolveOrganizationAccess').mockResolvedValue({role:'owner', permissions:['recruit']});
    vi.spyOn(SystemSettings, 'findOne').mockReturnValue({
      select: () => ({
        lean: async () => ({ launchControls: { recruitmentPaymentsEnabled: false } }),
      }),
    } as any);
    vi.spyOn(access, 'premiumAccess').mockResolvedValue(null);
    const auditSpy = vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);
    vi.spyOn(access, 'admit').mockResolvedValue(true);
    vi.spyOn(JDIntelligenceService, 'analyzeJobDescription').mockResolvedValue({
      title: 'Atlassian Jira Administrator',
      extractedSkills: [],
      alternateDesignations: [],
      ehriScore: 85,
      providerUsed: 'deterministic_fallback',
    } as any);

    const agencyToken = generateToken({
      userId: '507f1f77bcf86cd799439011',
      role: ROLES.AGENCY_ADMIN,
      agencyId: '507f1f77bcf86cd799439012',
      email: 'agency@example.com',
    });

    const agencyRes = await request(app)
      .post('/api/requirements/analyze-jd')
      .set('Authorization', `Bearer ${agencyToken}`)
      .send({
        title: 'Atlassian Jira Administrator',
        description: 'Jira Administration and workflow configuration.',
        preserveManualTitle: true,
      });

    expect(agencyRes.status).toBe(200);
    expect(access.admit).toHaveBeenCalledWith('507f1f77bcf86cd799439012', 'jd', expect.any(Number));
    const analyze = (requirementId = '') => request(app).post('/api/requirements/analyze-jd')
      .set('Authorization', `Bearer ${agencyToken}`)
      .send({ title:'Jira', description:'Jira administration', requirementId });
    expect((await analyze('507f1f77bcf86cd799439013')).status).toBe(402);
    membership.mockResolvedValueOnce(null);
    expect((await analyze()).status).toBe(403);
    vi.mocked(access.admit).mockResolvedValueOnce(false);
    expect((await analyze()).status).toBe(429);

    const adminToken = generateToken({
      userId: '507f1f77bcf86cd799439099',
      role: ROLES.SUPER_ADMIN,
      agencyId: '507f1f77bcf86cd799439012',
      email: 'admin@workezzy.co.in',
    });

    const adminRes = await request(app)
      .post('/api/requirements/analyze-jd')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: 'Atlassian Jira Administrator',
        description: 'Jira Administration and workflow configuration.',
        preserveManualTitle: true,
      });

    expect(adminRes.status).toBe(200);
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'AUTHORIZED_ADMIN_JD_ANALYSIS_OVERRIDE',
      })
    );
  });
});
