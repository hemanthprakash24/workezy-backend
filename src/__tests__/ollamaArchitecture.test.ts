import { isolatedDatabase } from './isolatedDatabase.js';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import express from 'express';
import adminRoutes from '../routes/admin.routes.js';
import { generateToken } from '../utils/jwt.js';
import { OllamaProvider } from '../services/ai/ollamaProvider.js';
import { AIFactory } from '../services/ai/aiFactory.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { ResumeParserService } from '../services/resumeParser.js';
import { JDIntelligenceService } from '../services/jdIntelligence.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { BillingService } from '../services/billingService.js';
import { MATCH_RULES } from '../config/constants.js';

let mongod: MongoMemoryServer;
let mockOllamaServer: http.Server | null = null;

beforeAll(async () => {
  await mongoose.connect(isolatedDatabase('workessy_test'));
  await new Promise<void>((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/api/tags') {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ models: [{ name: 'qwen2.5:3b', model: 'qwen2.5:3b' }] }));
        }, 5);
        return;
      }
      if (req.method === 'POST' && req.url === '/api/generate') {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          setTimeout(() => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              model: 'qwen2.5:3b',
              response: JSON.stringify({ skills: ['Java', 'Spring Boot', 'Kafka'] }),
              done: true,
              prompt_eval_count: 10,
              eval_count: 20,
            }));
          }, 5);
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.once('error', () => {
      // Port 11434 already in use (e.g., local Ollama running)
      resolve();
    });
    server.listen(11434, '127.0.0.1', () => {
      mockOllamaServer = server;
      resolve();
    });
  });
});

afterAll(async () => {
  if (mockOllamaServer) {
    await new Promise<void>((resolve) => mockOllamaServer!.close(() => resolve()));
  }
  await mongoose.disconnect();
});

describe('Workessy — Ollama Integration & AI Provider Architecture Suite', () => {
  describe('1. OllamaProvider Core Adapter Capabilities', () => {
    it('initializes with default options and sanitizes base URL', () => {
      const provider = new OllamaProvider('http://localhost:11434/', 'qwen2.5:3b');
      expect(provider.name).toBe('ollama');
      expect(provider.modelName).toBe('qwen2.5:3b');
      const metrics = provider.getMetrics();
      expect(metrics.baseUrl).toBe('http://localhost:11434');
      expect(metrics.totalRequests).toBe(0);
    });

    it('sanitizes basic authentication in URL if provided', () => {
      const provider = new OllamaProvider('http://user:secret123@my-ollama-vps.internal:11434', 'llama3');
      const metrics = provider.getMetrics();
      expect(metrics.baseUrl).toBe('http://user:***@my-ollama-vps.internal:11434');
      expect(metrics.baseUrl).not.toContain('secret123');
    });

    it('performs health check against live local Ollama and detects loaded models', async () => {
      const provider = new OllamaProvider('http://127.0.0.1:11434', 'qwen2.5:3b');
      const health = await provider.checkHealth();

      expect(health.provider).toBe('ollama');
      expect(health.healthy).toBe(true);
      expect(health.latencyMs).toBeGreaterThan(0);
      expect(Array.isArray(health.availableModels)).toBe(true);
      expect(health.availableModels?.some(m => m.includes('qwen2.5:3b'))).toBe(true);
    });

    it('gracefully handles unreachable host in checkHealth without throwing unhandled exceptions', async () => {
      const provider = new OllamaProvider('http://127.0.0.1:54321', 'qwen2.5:3b');
      const health = await provider.checkHealth();

      expect(health.healthy).toBe(false);
      expect(health.error).toBeDefined();
    });

    it('executes real structured JSON inference against local Ollama model (qwen2.5:3b)', async () => {
      const provider = new OllamaProvider('http://127.0.0.1:11434', 'qwen2.5:3b');
      interface SkillResult {
        skills: string[];
      }

      const prompt = 'Extract all technical skills: Candidate is proficient in Java, Spring Boot, and Kafka.';
      const schema = '{"skills": [string]}';

      const result = await provider.generateJSON<any>(prompt, schema, { timeoutMs: 25000 });
      expect(result).toBeDefined();
      expect(Array.isArray(result.skills)).toBe(true);
      expect(result.skills.length).toBeGreaterThan(0);
      const rawValues = JSON.stringify(result).toLowerCase();
      expect(rawValues.includes('kafka') || rawValues.includes('spring') || rawValues.includes('java')).toBe(true);

      const metrics = provider.getMetrics();
      expect(metrics.totalRequests).toBeGreaterThan(0);
      expect(metrics.failedRequests).toBe(0);
    }, 35000);

    it('enforces request timeout when Ollama server fails to respond in time', async () => {
      // Simulate a stalled server. Immediate network refusal does not exercise cancellation.
      const provider = new OllamaProvider('http://127.0.0.1:11434', 'qwen2.5:3b', { timeoutMs: 500 });
      const stall=vi.spyOn(globalThis,'fetch').mockImplementation((_url,init)=>new Promise((_resolve,reject)=>{
        init?.signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true});
      }));
      try {
        await expect(provider.generateText('Test timeout', { timeoutMs: 300 })).rejects.toThrow(/timed out|aborted/i);
        expect(stall.mock.calls[0][1]?.signal?.aborted).toBe(true);
      } finally {stall.mockRestore()}
    });
  });

  describe('2. AIFactory Multi-Tier Fallback & Resilience', () => {
    it('executes primary provider when healthy', async () => {
      await SystemSettings.deleteMany({});
      await SystemSettings.create({
        aiProvider: 'ollama',
        activeAIModel: 'qwen2.5:3b',
        ollamaBaseUrl: 'http://127.0.0.1:11434',
        aiFallbackProvider: 'none',
      });

      const result = await AIFactory.executeWithFallback(async (ai) => {
        expect(ai.name).toBe('ollama');
        return 'success_from_primary';
      });

      expect(result).toBe('success_from_primary');
    });

    it('falls back to secondary provider when primary fails', async () => {
      await SystemSettings.deleteMany({});
      await SystemSettings.create({
        aiProvider: 'ollama',
        activeAIModel: 'nonexistent-model-xyz',
        ollamaBaseUrl: 'http://127.0.0.1:54321', // unreachable primary
        aiFallbackProvider: 'ollama', // use working local ollama as fallback
        aiFallbackModel: 'qwen2.5:3b',
      });

      let attemptedFallback = false;
      const result = await AIFactory.executeWithFallback(async (ai) => {
        if (ai.modelName === 'nonexistent-model-xyz') {
          throw new Error('Connection refused to primary');
        }
        attemptedFallback = true;
        return 'success_from_fallback';
      });

      expect(attemptedFallback).toBe(true);
      expect(result).toBe('success_from_fallback');
    });

    it('returns null and allows deterministic rule engine when all providers fail', async () => {
      await SystemSettings.deleteMany({});
      await SystemSettings.create({
        aiProvider: 'ollama',
        activeAIModel: 'dead-primary',
        ollamaBaseUrl: 'http://127.0.0.1:54321',
        aiFallbackProvider: 'none',
      });

      const result = await AIFactory.executeWithFallback(async () => {
        throw new Error('All LLMs offline');
      });

      expect(result).toBeNull();
    });

    it('checks all providers health for Super Admin observability', async () => {
      await SystemSettings.deleteMany({});
      await SystemSettings.create({
        aiProvider: 'ollama',
        activeAIModel: 'qwen2.5:3b',
        ollamaBaseUrl: 'http://127.0.0.1:11434',
        aiFallbackProvider: 'none',
      });

      const health = await AIFactory.checkAllProvidersHealth();
      expect(health.primary).toBeDefined();
      expect(health.primary?.healthy).toBe(true);
      expect(health.ollamaLocalDetected).toBe(true);
    });
  });

  describe('3. End-to-End Consumer Services Integration (Resume & JD Intelligence)', () => {
    it('ResumeParserService gracefully parses resume via rule engine when AI fails or is unconfigured', async () => {
      await SystemSettings.deleteMany({});
      await SystemSettings.create({
        aiProvider: 'ollama',
        activeAIModel: 'unreachable',
        ollamaBaseUrl: 'http://127.0.0.1:54321',
      });

      const sampleResume = `
        ANAND PATEL
        Email: anand.p@enterprise.com | Phone: +91 9811223344
        Location: Bengaluru | Total Experience: 5 Years

        CURRENT EXPERIENCE:
        Project: Cloud Banking Gateway (2022 - Present)
        Responsibilities:
        - Built Spring Boot and Microservices handling high concurrency.
        - Managed PostgreSQL data models and Kafka messaging.
      `;

      const parsed = await ResumeParserService.parseResumeIntelligence(sampleResume);
      expect(parsed).toBeDefined();
      expect(parsed.skills.length).toBeGreaterThan(0);
      const skillNames = parsed.skills.map((s) => s.skillName.toLowerCase());
      expect(skillNames).toContain('spring boot');
      expect(skillNames).toContain('microservices');
    });

    it('JDIntelligenceService parses job description and extracts skills with match rules', async () => {
      await SystemSettings.deleteMany({});
      await SystemSettings.create({
        aiProvider: 'ollama',
        activeAIModel: 'unreachable',
        ollamaBaseUrl: 'http://127.0.0.1:54321',
      });

      const jd = 'Looking for a Senior Backend Developer in Bengaluru with 4-8 years experience in Java, Spring Boot, and Microservices.';
      const result = await JDIntelligenceService.analyzeJobDescription('Senior Backend Developer', jd);

      expect(result).toBeDefined();
      expect(result.extractedSkills.length).toBeGreaterThan(0);
      expect(result.extractedSkills.some((s) => s.skillName === 'Java')).toBe(true);
    });
  });

  describe('4. Super Admin AI Observability & Live Test Endpoint RBAC', () => {
    const testApp = express();
    testApp.use(express.json());
    testApp.use('/api/admin', adminRoutes);
    testApp.use((err: any, req: any, res: any, next: any) => {
      res.status(500).json({ success: false, error: err.message });
    });

    const superAdminToken = generateToken({
      userId: new mongoose.Types.ObjectId().toString(),
      email: 'admin@workessy.com',
      role: 'super_admin',
    });

    const candidateToken = generateToken({
      userId: new mongoose.Types.ObjectId().toString(),
      email: 'candidate@workessy.com',
      role: 'candidate',
    });

    it('rejects unauthenticated requests to GET /api/admin/ai-status with 401', async () => {
      const res = await request(testApp).get('/api/admin/ai-status');
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
    });

    it('rejects candidate role access to GET /api/admin/ai-status with 403 Forbidden', async () => {
      const res = await request(testApp)
        .get('/api/admin/ai-status')
        .set('Authorization', `Bearer ${candidateToken}`);
      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
    });

    it('allows super admin to query GET /api/admin/ai-status and returns health and config without leaking secrets', async () => {
      await SystemSettings.deleteMany({});
      await SystemSettings.create({
        aiProvider: 'ollama',
        activeAIModel: 'qwen2.5:3b',
        ollamaBaseUrl: 'http://127.0.0.1:11434',
        aiFallbackProvider: 'none',
      });

      const res = await request(testApp)
        .get('/api/admin/ai-status')
        .set('Authorization', `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.config).toBeDefined();
      expect(res.body.config.activeProvider).toBe('ollama');
      expect(res.body.config.activeModel).toBe('qwen2.5:3b');
      expect(res.body.config.apiKey).toBeUndefined(); // Zero secret leakage
      expect(res.body.health.primary.healthy).toBe(true);
      expect(res.body.health.ollamaLocalDetected).toBe(true);
    });

    it('allows super admin to test provider via POST /api/admin/ai-test with real inference', async () => {
      const res = await request(testApp)
        .post('/api/admin/ai-test')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          provider: 'ollama',
          model: 'qwen2.5:3b',
          baseUrl: 'http://127.0.0.1:11434',
          timeoutMs: 25000,
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.provider).toBe('ollama');
      expect(res.body.model).toBe('qwen2.5:3b');
      expect(res.body.latencyMs).toBeGreaterThan(0);
      expect(res.body.output).toBeDefined();
    }, 35000);
  });

  describe('5. Deterministic Independence Validation (Zero LLM Control Over Core Rules)', () => {
    it('MatchingEngine operates deterministically without calling any AI provider', async () => {
      const req: any = { _id: new mongoose.Types.ObjectId(), title: 'Java Developer' };
      const cand: any = { _id: new mongoose.Types.ObjectId(), fullName: 'Candidate A', preferences: {} };
      const reqSkills: any[] = [
        { skillName: 'Java', normalizedSkillName: 'java', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, weight: 10 },
      ];

      // Spy on AIFactory to guarantee MatchingEngine NEVER invokes an LLM
      const aiSpy = vi.spyOn(AIFactory, 'getProvider');

      const evaluation = await MatchingEngine.evaluateCandidate(req, cand, reqSkills);

      expect(evaluation).toBeDefined();
      expect(evaluation.overallScore).toBeDefined();
      expect(evaluation.mandatoryPassed).toBeDefined();
      expect(aiSpy).not.toHaveBeenCalled(); // 100% deterministic, zero LLM execution
    });

    it('BillingService pricing calculations remain strictly deterministic with exact 18% GST', () => {
      const calc = BillingService.calculateGST(2500, 18);
      expect(calc.basePriceRupees).toBe(2500);
      expect(calc.gstRatePercent).toBe(18);
      expect(calc.gstAmountRupees).toBe(450);
      expect(calc.totalAmountRupees).toBe(2950);
    });
  });
});
