import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  reconstructPageItems,
  chunkDocumentForExtraction,
  stripPageNumberLines,
} from '../services/documentIngestion.js';
import {
  normalizeRawLlmCanonicalResponse,
  mergeChunkProfiles,
} from '../services/llmResumeExtractor.js';
import {
  verifyAndGroundCanonicalProfile,
  canonicalToExtractedResumeData,
  hasSourceSpan,
} from '../services/groundingVerifier.js';
import {
  auditCanonicalProfileDeterministic,
  runTargetedAutoCorrection,
} from '../services/independentResumeAuditor.js';
import { ResumeParserService } from '../services/resumeParser.js';
import { AIFactory } from '../services/ai/aiFactory.js';

describe('LLM-First Resume Intelligence Architecture', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Phase 1: reconstructs two-column PDF layouts in left-then-right reading order and strips page numbers', () => {
    const items = [
      // Left column (x=40)
      { str: 'SKILLS', x: 40, y: 700, width: 45, height: 12 },
      { str: 'Go, Rust, Kubernetes', x: 40, y: 680, width: 110, height: 10 },
      { str: 'EDUCATION', x: 40, y: 640, width: 65, height: 12 },
      { str: 'B.Tech CS, NIT Trichy', x: 40, y: 620, width: 115, height: 10 },
      { str: 'CERTIFICATIONS', x: 40, y: 580, width: 85, height: 12 },
      { str: 'CKA', x: 40, y: 560, width: 25, height: 10 },
      // Right column (x=280) at overlapping Y coordinates
      { str: 'EXPERIENCE', x: 280, y: 700, width: 70, height: 12 },
      { str: 'CloudScale Systems', x: 280, y: 680, width: 120, height: 10 },
      { str: 'Senior Platform Engineer', x: 280, y: 640, width: 140, height: 10 },
      { str: 'Jan 2023 - Present', x: 280, y: 620, width: 100, height: 10 },
      { str: 'Built Go microservices', x: 280, y: 580, width: 130, height: 10 },
      { str: 'Led 5-person team', x: 280, y: 560, width: 110, height: 10 },
      // Bottom margin page number
      { str: 'Page 1 of 2', x: 280, y: 20, width: 60, height: 9 },
    ];

    const res = reconstructPageItems(items, 612, 792);
    expect(res.layoutType).toBe('multi_column');
    expect(res.text).not.toContain('Page 1 of 2');
    // Left column must appear completely before right column
    expect(res.text.indexOf('CKA')).toBeLessThan(res.text.indexOf('EXPERIENCE'));
  });

  it('Phase 1: strips standalone margin page numbers without stripping normal text', () => {
    const cleaned = stripPageNumberLines(
      [
        { text: '1', y: 20 },
        { text: 'Java, Spring Boot', y: 400 },
        { text: 'Page 2 of 3', y: 760 },
      ],
      792
    );
    expect(cleaned).toEqual(['Java, Spring Boot']);
  });

  it('Phase 1: chunks documents exceeding single-pass budget without silent truncation', () => {
    const longResume = Array.from({ length: 80 }, (_, i) => `WORK EXPERIENCE ${i}\nBuilt scalable distributed service module ${i} with Go and PostgreSQL.`).join('\n\n');
    const chunks = chunkDocumentForExtraction(longResume, 2000, 200);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks[chunks.length - 1].text).toContain('module 79');
  });

  it('Phase 2-4: preserves LLM hierarchy, non-IT skills, 1-2 char skills, and rejects fabricated entities', () => {
    const rawText = `Priya Nair
Supply Chain Operations Manager
priya.nair@example.com
WORK EXPERIENCE
FreshLogistics India | Supply Chain Operations Manager | Mar 2022 - Present
Project: ColdChain Hub Rollout (Mar 2022 - Present)
- Reduced SLA breaches by 22% using SAP S/4HANA and Tableau.
Project: Legacy Warehouse Audit (Mar 2022 - Dec 2022)
- Executed 5S and Kaizen audits.
SKILLS
Go, C#, SAP S/4HANA, Lean Six Sigma`;

    const llmRaw = {
      identity: {
        fullName: 'Priya Nair',
        email: 'priya.nair@example.com',
        headline: 'Supply Chain Operations Manager',
      },
      employment: [
        {
          employerName: 'FreshLogistics India',
          designation: 'Supply Chain Operations Manager',
          employmentType: 'full_time',
          startDate: 'Mar 2022',
          endDate: 'Present',
          isCurrent: true,
          nestedProjects: [
            {
              title: 'ColdChain Hub Rollout',
              projectType: 'professional',
              startDate: 'Mar 2022',
              endDate: 'Present',
              isCurrent: true,
              skills: ['SAP S/4HANA', 'Tableau'],
              sourceQuote: 'ColdChain Hub Rollout',
            },
            {
              title: 'Legacy Warehouse Audit',
              projectType: 'professional',
              startDate: 'Mar 2022',
              endDate: 'Dec 2022',
              isCurrent: false,
              skills: ['5S', 'Kaizen'],
              sourceQuote: 'Legacy Warehouse Audit',
            },
          ],
          sourceQuote: 'FreshLogistics India | Supply Chain Operations Manager',
        },
        {
          employerName: 'Fabricated Corp',
          designation: 'VP Magic',
          isCurrent: false,
          sourceQuote: 'Fabricated Corp',
        },
      ],
      skills: [
        { canonicalName: 'SAP S/4HANA', category: 'current_project', evidenceStrength: 'strong', projectTitles: ['ColdChain Hub Rollout'] },
        { canonicalName: 'Kaizen', category: 'current_project', evidenceStrength: 'strong', projectTitles: ['Legacy Warehouse Audit'] },
        { canonicalName: 'Go', category: 'general', evidenceStrength: 'weak', projectTitles: [] },
        { canonicalName: 'C#', category: 'general', evidenceStrength: 'weak', projectTitles: [] },
        { canonicalName: 'Page 2', category: 'general', evidenceStrength: 'weak', projectTitles: [] },
        { canonicalName: 'Quantum Teleportation', category: 'general', evidenceStrength: 'weak', projectTitles: [] },
      ],
    };

    const norm = normalizeRawLlmCanonicalResponse(llmRaw, {
      provider: 'groq',
      model: 'openai/gpt-oss-20b',
      pageCount: 1,
      charCount: rawText.length,
      chunkCount: 1,
      layoutType: 'single_column',
      ocrPages: [],
    })!;
    const verified = verifyAndGroundCanonicalProfile(rawText, norm, new Date('2026-12-14T00:00:00Z'));

    // Fabricated employer flagged unverified
    expect(verified.employment.find((e) => e.employerName === 'Fabricated Corp')?.verificationStatus).toBe('unverified');
    // Real employer verified and duration computed (Mar 2022 - Dec 2026 = 57 months)
    expect(verified.totalExperienceMonths).toBe(57);
    // Employer-project association preserved
    expect(verified.projects.find((p) => p.title === 'ColdChain Hub Rollout')?.employerName).toBe('FreshLogistics India');
    // Completed project under current employer must NOT stay current_project
    expect(verified.skills.find((s) => s.canonicalName === 'Kaizen')?.category).toBe('previous_project');
    // Short skills (Go, C#) and Non-IT skills (SAP S/4HANA) preserved
    expect(verified.skills.some((s) => s.canonicalName === 'Go')).toBe(true);
    expect(verified.skills.some((s) => s.canonicalName === 'C#')).toBe(true);
    expect(verified.skills.some((s) => s.canonicalName === 'SAP S/4HANA')).toBe(true);
    // Page-number skill & fabricated skill removed
    expect(verified.skills.some((s) => s.canonicalName === 'Page 2')).toBe(false);
    expect(verified.skills.some((s) => s.canonicalName === 'Quantum Teleportation')).toBe(false);

    // Legacy adapter preserves employer link and canonical intelligence
    const adapted = canonicalToExtractedResumeData(verified, rawText);
    expect(adapted.projects[0].clientOrCompany).toBe('FreshLogistics India');
  });

  it('Phase 6-7: detects missing certifications/achievements and runs bounded targeted auto-correction', async () => {
    const rawText = `Aarav Sharma
aarav@example.com
CERTIFICATIONS
Certified Kubernetes Administrator (CKA)
ACHIEVEMENTS
Winner, CloudNative Hackathon 2023`;

    const initial = normalizeRawLlmCanonicalResponse(
      {
        identity: { fullName: 'Aarav Sharma', email: '' },
        employment: [],
        skills: [{ canonicalName: 'Kubernetes', category: 'general', evidenceStrength: 'weak' }],
        certifications: [],
        achievements: [],
      },
      { provider: 'groq', model: 'openai/gpt-oss-20b', pageCount: 1, charCount: rawText.length, chunkCount: 1, layoutType: 'single_column', ocrPages: [] }
    )!;

    const det = auditCanonicalProfileDeterministic(rawText, initial);
    expect(det.some((d) => d.category === 'missing_certification')).toBe(true);
    expect(det.some((d) => d.category === 'missing_achievement')).toBe(true);

    const mockRepair = vi.fn().mockResolvedValue({
      certifications: [{ name: 'Certified Kubernetes Administrator (CKA)' }],
      achievements: ['Winner, CloudNative Hackathon 2023'],
    });

    const { profile: repaired } = await runTargetedAutoCorrection(rawText, initial, mockRepair);
    expect(repaired.identity.email).toBe('aarav@example.com');
    expect(repaired.certifications.map((c) => c.name)).toEqual(['Certified Kubernetes Administrator (CKA)']);
    expect(repaired.achievements).toEqual(['Winner, CloudNative Hackathon 2023']);
    expect(mockRepair).toHaveBeenCalledTimes(2);
  });

  it('Phase 5: marks extraction degraded rather than verified when all LLM providers fail', async () => {
    vi.spyOn(AIFactory, 'executeWithProviderDetails').mockResolvedValue({
      result: null,
      usedFallback: true,
      failures: [{ provider: 'groq:openai/gpt-oss-20b', error: 'timeout' }],
    });

    const res = await ResumeParserService.parseResumeIntelligence(
      'John Doe\njohn@example.com\nEXPERIENCE\nAcme | Engineer | Jan 2022 - Present\nSKILLS\nNode.js'
    );
    expect((res.intelligence?.diagnostics as any)?.degraded).toBe(1);
  });

  it('Phase 4: hasSourceSpan tolerates wrapped whitespace and punctuation differences', () => {
    expect(hasSourceSpan('Built scalable\nRESTful   APIs with Node.js.', 'Built scalable RESTful APIs with Node.js')).toBe(true);
    expect(hasSourceSpan('Experience in Go and Rust.', 'Go')).toBe(true);
    expect(hasSourceSpan('Experience in Go and Rust.', 'Golang')).toBe(false);
  });
});
