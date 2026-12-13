import { it, expect } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Candidate } from '../models/Candidate.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { ResumeParserService } from '../services/resumeParser.js';
import { groundResume } from '../services/resumeEvidence.js';
import { extractWithRuleBasedEngine } from '../services/ai/ruleBasedFallback.js';

it('rolls back a failed child insert and rejects a stale replacement', async () => {
  const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  try {
    await mongoose.connect(repl.getUri());
    await Promise.all([Candidate.init(), CandidateProject.init(), CandidateSkill.init()]);
    const candidate = await Candidate.create({
      userId: new mongoose.Types.ObjectId(),
      fullName: 'Test User',
      email: 'test@example.invalid',
      internalStoragePath: 'old',
      isProfileConfirmed: true,
      preferences: { targetLocations: ['North'] },
      githubUrl: 'https://example.invalid/old',
    });
    const id = candidate.id;
    await CandidateProject.create({ candidateId: id, projectName: 'Original' });
    const raw = 'Test User\ntest@example.invalid\nPersonal Projects\nAtlas | May 2025\nSkills: SQL';
    const profile = groundResume(raw, extractWithRuleBasedEngine(raw));
    const persist = (bad = false) =>
      mongoose.connection.transaction((session) =>
        ResumeParserService.persistCandidateProfile(
          id,
          bad ? { ...profile, projects: profile.projects.map((p) => ({ ...p, projectName: '' })) } : profile,
          raw,
          'new',
          'test.pdf',
          { session, expectedPath: 'old' },
        ),
      );
    await expect(persist(true)).rejects.toThrow(/projectName/);
    expect((await Candidate.findById(id))?.internalStoragePath).toBe('old');
    expect((await CandidateProject.findOne({ candidateId: id }))?.projectName).toBe('Original');
    await persist();
    await expect(persist()).rejects.toThrow(/newer resume/);
    const saved = await Candidate.findById(id).select('+resumeIntelligence');
    expect(saved?.resumeIntelligence?.entries[0].name).toBe('Atlas');
    expect(saved?.preferences?.targetLocations).toEqual(['North']);
    expect(saved?.githubUrl).toBeUndefined();
    expect(saved?.isProfileConfirmed).toBe(false);
    expect(await CandidateSkill.countDocuments({ candidateId: id })).toBe(1);
  } finally {
    await mongoose.disconnect();
    await repl.stop();
  }
}, 60000);
