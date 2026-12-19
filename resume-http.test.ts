import { it, expect, vi } from 'vitest';
import mongoose from 'mongoose';
import { readFileSync, writeFileSync } from 'node:fs';
import request from 'supertest';
import app from './src/index.js';
import { readQuality, compactQuality } from './src/services/resumeQuality.js';
import { Candidate } from './src/models/Candidate.js';
import { generateToken } from './src/utils/jwt.js';
import { AIFactory } from './src/services/ai/aiFactory.js';
import { StorageServiceFactory } from './src/services/storageService.js';

it.runIf(process.env.RESUME_ISOLATED_TEST === '1')(
  'measures authenticated synthetic document uploads',
  async () => {
    if (!process.env.RESUME_ISOLATED_TEST) throw Error('Use vitest.resume.ts with disposable MongoDB');
    await mongoose.connect('mongodb://127.0.0.1:1/isolated');
    vi.spyOn(AIFactory, 'getProvider').mockResolvedValue(null);
    vi.spyOn(AIFactory, 'getFallbackProvider').mockResolvedValue(null);
    process.env.RESUME_VISION_ENABLED = 'false';
    StorageServiceFactory.setStorageService({
      uploadFile: async (b: Buffer, n: string) => ({
        storagePath: 'synthetic/' + n,
        fileSize: b.length,
        storageType: 'local',
      }),
      deleteFile: async () => true,
    } as any);
    const fresh = process.env.RESUME_FRESH === '1';
    const rows = (fresh ? ['fresh'] : ['expected', 'holdout']).flatMap((k) =>
      JSON.parse(readFileSync('../resume-' + k + '.json', 'utf8')),
    );
    const results = [];
    let correctionCount = 0;
    for (const { id, expected } of rows) {
      const userId = new mongoose.Types.ObjectId();
      const { email, fullName } = expected;
      const candidate = await Candidate.create({ userId, email, fullName });
      const token = generateToken({
        userId: String(userId),
        email,
        role: 'candidate',
        candidateId: candidate.id,
      });
      const file = id + (id % 2 ? '.docx' : '.pdf');
      const started = performance.now();
      const res = await request(app)
        .post('/api/candidates/upload-resume')
        .set('Authorization', 'Bearer ' + token)
        .attach('resume', '../resume-documents/' + file);
      const elapsed = performance.now() - started;
      const data = res.body,
        intel = data.candidate?.resumeIntelligence;
      const entry = intel?.entries.find((e: any) => e.employment);
      const match = data.skills?.find((s: any) => s.skillName.toLowerCase() === expected.skill.toLowerCase());
      const actual = {
        role: entry?.role || '',
        company: entry?.company || '',
        type: entry?.type || '',
        months: intel?.professionalMonths,
        project: data.projects?.map((p: any) => p.projectName).join('|'),
        skill: match?.skillName || '',
        category: match?.category,
      };
      const failures = Object.keys(actual).filter((k) => actual[k] !== expected[k]);
      if (entry?.employment && !entry.company && entry.name.includes(' - ')) {
        const parts = entry.name.split(' - ');
        const choice = {
          asOf: intel.asOf,
          line: entry.source[0].line,
          employerIndex: parts.indexOf(expected.company),
        };
        const submit = () =>
          request(app)
            .put('/api/candidates/review-employment')
            .set('Authorization', 'Bearer ' + token)
            .send(choice);
        expect((await submit()).status).toBe(200);
        correctionCount++;
        const saved = await Candidate.findById(candidate.id, '+resumeIntelligence');
        expect(saved?.resumeIntelligence?.entries.find((e) => e.employment)).toMatchObject({
          company: expected.company,
          role: expected.role,
          assignmentOrigin: 'candidate-confirmed',
        });
        expect((await submit()).status).toBe(409);
      }
      results.push({
        id,
        status: res.status,
        elapsed,
        actual,
        failures,
        issues: intel?.issues,
        skills: data.skills?.length,
        owner: data.candidate?._id === candidate.id,
      });
    }
    const snapshot = await readQuality();
    expect(snapshot).toMatchObject({
      attempts: rows.length,
      activated: rows.length,
      extracted: rows.length,
      employmentCorrections: correctionCount,
      pending: 0,
    });
    await compactQuality();
    expect(await readQuality()).toEqual(snapshot);
    if (process.env.QUALITY_REGRESSION === '1') {
      writeFileSync(fresh ? '../quality-50.json' : '../quality-300.json', JSON.stringify(snapshot, null, 2));
    } else
      writeFileSync(
        process.env.RELEASE_CHECK === '1'
          ? (fresh ? '../resume-release-fresh.json' : '../resume-release-http.json')
          : fresh ? '../resume-fresh-actual.json' : '../resume-http.json',
        JSON.stringify(results, null, 2),
      );
    expect(results).toHaveLength(fresh ? 50 : 300);
    if(process.env.RELEASE_CHECK==='1') expect(results.filter(r=>r.failures.length).map(r=>r.id)).toEqual([]);
    expect(results.every((r) => r.status === 200 && r.owner)).toBe(true);
  },
  240000,
);
