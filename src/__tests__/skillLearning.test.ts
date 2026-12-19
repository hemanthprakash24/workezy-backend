import { isolatedDatabase } from './isolatedDatabase.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { SkillKnowledgeService } from '../services/skillKnowledgeService.js';
import { SkillKnowledgeBase } from '../models/SkillKnowledgeBase.js';
import { MatchingEngine } from '../services/matchingEngine.js';

describe('Skill Knowledge Base & Self-Learning Engine', () => {
  beforeAll(async () => {
    try {
      await mongoose.connect(isolatedDatabase('workessy_test'), {
        serverSelectionTimeoutMS: 2000,
      });
    } catch {
      // Vitest offline fallback
    }
  });

  afterAll(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  it('correctly resolves built-in canonical synonym clusters', () => {
    // Kubernetes aliases
    expect(SkillKnowledgeService.areSkillsEquivalent('Kubernetes', 'K8s')).toBe(true);
    expect(SkillKnowledgeService.areSkillsEquivalent('k8s', 'kube')).toBe(true);
    expect(SkillKnowledgeService.areSkillsEquivalent('Kubernetes', 'Docker')).toBe(false);

    // AI / ML / GenAI aliases
    expect(SkillKnowledgeService.areSkillsEquivalent('Generative AI', 'GenAI')).toBe(true);
    expect(SkillKnowledgeService.areSkillsEquivalent('Machine Learning', 'ML')).toBe(true);
    expect(SkillKnowledgeService.areSkillsEquivalent('Deep Learning', 'CNN')).toBe(true);
    expect(SkillKnowledgeService.areSkillsEquivalent('Scikit-Learn', 'sklearn')).toBe(true);

    // Frontend / Backend aliases
    expect(SkillKnowledgeService.areSkillsEquivalent('React', 'React.js')).toBe(true);
    expect(SkillKnowledgeService.areSkillsEquivalent('Node.js', 'NodeJS')).toBe(true);
    expect(SkillKnowledgeService.areSkillsEquivalent('Golang', 'Go')).toBe(true);
    expect(SkillKnowledgeService.areSkillsEquivalent('PostgreSQL', 'Postgres')).toBe(true);

    // Domain / Recruitment aliases
    expect(SkillKnowledgeService.areSkillsEquivalent('Talent Acquisition', 'TA')).toBe(true);
    expect(SkillKnowledgeService.areSkillsEquivalent('Recruitment Process Outsourcing', 'RPO')).toBe(true);
  });

  it('dynamically self-learns novel technologies and resolves alternate keywords', async () => {
    // Novel framework not in standard initial list: e.g. PyMuPDF with alias fitz
    await SkillKnowledgeService.learnSkills([
      {
        name: 'PyMuPDF',
        domain: 'tech',
        aliases: ['fitz', 'pymupdf-reader'],
      },
    ], 'resume_learning');

    // Immediate in-memory equivalence resolution
    expect(SkillKnowledgeService.areSkillsEquivalent('fitz', 'PyMuPDF')).toBe(true);
    expect(SkillKnowledgeService.areSkillsEquivalent('pymupdf-reader', 'PyMuPDF')).toBe(true);
    expect(SkillKnowledgeService.areSkillsEquivalent('fitz', 'PyMuPDF')).toBe(true);

    // Check synonym retrieval
    const synonyms = SkillKnowledgeService.getSynonyms('PyMuPDF');
    expect(synonyms).toContain('fitz');
  });

  it('MatchingEngine uses dynamic equivalence to match candidate skills with JD requirements', () => {
    const candidateSkills = [
      {
        skillName: 'K8s',
        category: 'current_project' as const,
        evidenceLevel: 'verified' as const,
        yearsOfExperience: 3,
        projects: ['Cloud Infrastructure'],
      },
      {
        skillName: 'GenAI',
        category: 'current_project' as const,
        evidenceLevel: 'verified' as const,
        yearsOfExperience: 2,
        projects: ['AI Copilot'],
      },
      {
        skillName: 'Postgres',
        category: 'previous_project' as const,
        evidenceLevel: 'verified' as const,
        yearsOfExperience: 4,
        projects: ['Legacy DB'],
      },
    ];

    const jdSkills = [
      {
        skillName: 'Kubernetes',
        matchRule: 'mandatory_current_project' as const,
        minYearsExperience: 2,
        weight: 10,
        synonyms: ['k8s'],
      },
      {
        skillName: 'Generative AI',
        matchRule: 'mandatory_current_project' as const,
        minYearsExperience: 1,
        weight: 10,
        synonyms: ['genai'],
      },
      {
        skillName: 'PostgreSQL',
        matchRule: 'mandatory_current_or_previous' as const,
        minYearsExperience: 2,
        weight: 8,
        synonyms: ['postgres'],
      },
    ];

    const result = MatchingEngine.evaluateSkillMatchItems(candidateSkills as any, jdSkills as any);

    expect(result.mandatoryPassed).toBe(true);
    expect(result.skillMatches.length).toBe(3);
    expect(result.skillScorePercent).toBeGreaterThanOrEqual(80);
    expect(result.skillMatches.every((m) => m.ruleSatisfied)).toBe(true);
  });
});
