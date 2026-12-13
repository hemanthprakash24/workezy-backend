import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { ResumeDaily, ResumeReceipt } from '../models/ResumeQuality.js';
import {
  beginAttempt,
  settleAttempt,
  readQuality,
  compactQuality,
  recordAccuracyAudit,
  recordCorrection,
} from '../services/resumeQuality.js';
import { uploadScope, monitorProvider, captureUsage, auditExtraction } from '../services/resumeTelemetry.js';
import { ResumeParserService } from '../services/resumeParser.js';
import { AIFactory } from '../services/ai/aiFactory.js';
import { StorageServiceFactory } from '../services/storageService.js';
import { OpenAIProvider } from '../services/ai/openaiProvider.js';

let repl: MongoMemoryReplSet;
const owner = new mongoose.Types.ObjectId().toString();
const token = (role: 'candidate' | 'super_admin' | 'recruiter') =>
  'Bearer ' + generateToken({ userId: owner, email: 'private@example.invalid', role });
beforeAll(async () => {
  repl = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(repl.getUri());
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
}, 60000);
afterAll(async () => {
  vi.restoreAllMocks();
  await mongoose.disconnect();
  await repl?.stop();
}, 30000);

it('counts one logical request across simultaneous reservations and terminal retries', async () => {
  const day = new Date('2024-12-29T23:59:00Z');
  const attempts = await Promise.all(
    Array.from({ length: 10 }, () => beginAttempt(owner, 'secret-key', day)),
  );
  expect(attempts.filter(Boolean)).toHaveLength(1);
  const a = attempts.find(Boolean)!;
  expect((await readQuality()).pending).toBe(1);
  await Promise.all([settleAttempt(a, 'invalidFile'), settleAttempt(a, 'invalidFile')]);
  const other = await beginAttempt('other', 'secret-key', new Date('2025-01-01'));
  await settleAttempt(other!, 'unreadable');
  const q = await readQuality();
  expect(q).toMatchObject({ attempts: 2, extractionFailed: 2, pending: 0, critical: 1 });
  expect(q.weekly.map((r) => r.period)).toEqual(['2024-12-30', '2024-12-23']);
  expect(q.monthly.map((r) => r.period)).toEqual(['2025-01', '2024-12']);
  expect(q.patterns).toEqual({ invalidFile: 1, unreadable: 1 });
  await Promise.all([compactQuality(), compactQuality()]);
  expect(await readQuality()).toEqual(q);
  expect(await beginAttempt(owner, 'secret-key')).toBeNull();
  expect(await ResumeReceipt.countDocuments({ state: 'rolled', expiresAt: { $exists: true } })).toBe(2);
  const indexes = await ResumeReceipt.collection.indexes();
  expect(indexes.some((i) => i.expireAfterSeconds === 0)).toBe(true);
});

it('separates labelled accuracy from source checks and rolls back aborted corrections', async () => {
  const batch = {
    id: 'run-unique-123',
    day: '2025-01-01',
    parser: '3.0.0',
    audit: '1.2.3',
    fields: { role: { checked: 8, correct: 6 } },
    confusion:{tp:1,tn:4,fp:2,fn:1},
  };
  expect(await recordAccuracyAudit(batch)).toBe(true);
  expect(await recordAccuracyAudit(batch)).toBe(false);
  await expect(
    recordAccuracyAudit({ ...batch, fields: { role: { checked: 1, correct: 2 } } }),
  ).rejects.toThrow();
  await expect(
    mongoose.connection.transaction(async (s) => {
      await recordCorrection(s, '3.0.0');
      throw Error('rollback');
    }),
  ).rejects.toThrow();
  const q = await readQuality();
  expect(q).toMatchObject({
    accuracy: 75,
    falsePositives:2,falseNegatives:1,truePositives:1,trueNegatives:4,
    verifiedChecks: 8,
    employmentCorrections: 0,
    independentAudits: 1,
  });
  expect(q.verifiedFields).toEqual([{ field: 'role', checked: 8, incorrect: 2 }]);
});

it('collects typed usage per call, no credentials, raw text, or provider errors', async () => {
  const a = (await beginAttempt(owner, 'sensitive-id'))!;
  const provider = new OpenAIProvider('test-secret', 'test-model');
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '{"skill":"SQL"}' } }],
        usage: { prompt_tokens: 52, completion_tokens: 10, cost_usd: 0.0023 },
      }),
    }),
  );
  try {
    await uploadScope.run(a.counts, async () => {
      await monitorProvider(provider.name, provider.modelName, 'parse', () =>
        provider.generateJSON('private document'),
      );
      await expect(
        monitorProvider('groq', 'bad@example.invalid', 'repair', async () => {
          throw Error('private document');
        }),
      ).rejects.toThrow();
    });
  } finally {
    vi.unstubAllGlobals();
  }
  a.counts.parsed = 1;
  auditExtraction(
    {
      fullName: 'Unsupported',
      email: 'private@example.invalid',
      skills: [],
      education: [],
      projects: [],
    } as any,
    'private document',
    a.counts,
  );
  await settleAttempt(a, 'identityMismatch');
  const q = await readQuality();
  expect(q.providers).toContainEqual(
    expect.objectContaining({ provider: 'openai', successful: 1, costUsd: 0.0023, input: 52, output: 10 }),
  );
  expect(q.providers).toContainEqual(
    expect.objectContaining({ provider: 'groq', model: 'unknown', failures: 1, costUsd: null }),
  );
  expect(q).toMatchObject({ identityRejected: 1, unsupported: 2, accuracy: 75, reviewNeeded: 1 });
  const records = JSON.stringify([await ResumeReceipt.find().lean(), await ResumeDaily.find().lean(), q]);
  for (const value of [
    owner,
    'sensitive-id',
    'private document',
    '@example.invalid',
    'Unsupported',
    'test-secret',
    'secret-key',
  ])
    expect(records).not.toContain(value);
});

it('counts rejected files before parsing, deduplicates retries, and enforces role access', async () => {
  const before = await readQuality();
  const submit = () =>
    request(app)
      .post('/api/candidates/upload-resume')
      .set('Authorization', token('candidate'))
      .set('Idempotency-Key', 'upload-key')
      .attach('resume', Buffer.from('invalid'), 'file.exe');
  expect((await submit()).status).toBe(400);
  expect((await submit()).status).toBe(409);
  expect((await readQuality()).attempts).toBe(before.attempts + 1);
  for (const role of ['candidate', 'recruiter'] as const)
    expect(
      (await request(app).get('/api/admin/overview-metrics').set('Authorization', token(role))).status,
    ).toBe(403);
  const response = await request(app)
    .get('/api/admin/overview-metrics')
    .set('Authorization', token('super_admin'));
  expect(response.status).toBe(200);
  expect(response.body.metrics.resumeMetrics.attempts).toBe(before.attempts + 1);
});

it('tracks real upload, provider fallback, duplicate removal and aggregate-only storage', async () => {
  const before = await readQuality();
  const text =
    'Private Sample\nprivate@example.invalid\nWork Experience\nStudio | Analyst | Jan 2020 - Jan 2022\nStudio | Analyst | Jan 2020 - Jan 2022\nSkills: SQL';
  vi.spyOn(ResumeParserService, 'extractRawText').mockResolvedValue(text);
  vi.spyOn(AIFactory, 'getProvider').mockResolvedValue({
    name: 'gemini',
    modelName: 'model-v1',
    generateJSON: async () => {
      captureUsage({ usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 5 } });
      return {};
    },
  } as any);
  vi.spyOn(AIFactory, 'getFallbackProvider').mockResolvedValue(null);
  StorageServiceFactory.setStorageService({
    uploadFile: async () => ({ storageType: 'local', storagePath: 'sample', fileSize: 20 }),
  } as any);
  try {
    const res = await request(app)
      .post('/api/candidates/upload-resume')
      .set('Authorization', token('candidate'))
      .attach('resume', Buffer.from('%PDF-1.4\n' + text + '\n%%EOF'), 'sample.pdf');
    expect(res.status).toBe(200);
    const q = await readQuality();
    expect(q).toMatchObject({
      activated: before.activated + 1,
      autoCorrected: before.autoCorrected + 1,
      providerFallbacks: before.providerFallbacks + 1,
    });
    expect(q.providers).toContainEqual(
      expect.objectContaining({ provider: 'gemini', failures: 1, input: 7, output: 5 }),
    );
    await compactQuality();
    expect((await readQuality()).attempts).toBe(q.attempts);
  } finally {
    StorageServiceFactory.reset();
    vi.restoreAllMocks();
  }
});

it('recovers a crashed pending attempt exactly once and preserves history after receipt expiry', async () => {
  await beginAttempt(owner, 'lost', new Date('2020-05-01'));
  await compactQuality();
  await compactQuality();
  const q = await readQuality();
  expect(q.patterns.interrupted).toBe(1);
  await ResumeReceipt.deleteMany({ state: 'rolled' });
  expect(await readQuality()).toEqual(q);
});
