import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { UpstashRedisService, UpstashRateLimitStore } from '../services/upstashRedisService.js';
import { BillingService } from '../services/billingService.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { validateProductionConfig } from '../config/secrets.js';

const hasLiveUpstash = Boolean(
  process.env.RUN_LIVE_UPSTASH_TESTS === 'true' &&
  process.env.UPSTASH_REDIS_REST_URL &&
  process.env.UPSTASH_REDIS_REST_TOKEN
);

describe('Upstash Redis REST Integration, Resilience & Free-Plan Optimization Suite', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    UpstashRedisService.shutdown();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    UpstashRedisService.shutdown();
    vi.restoreAllMocks();
  });

  describe('1. Environment Isolation, Resource Caps & Safe Fallbacks (Offline/Unit)', () => {
    it('isolates cache keys by environment prefix (production vs staging vs test)', () => {
      process.env.NODE_ENV = 'production';
      expect(UpstashRedisService.prefixKey('config:system_settings')).toBe('production:config:system_settings');

      process.env.NODE_ENV = 'staging';
      expect(UpstashRedisService.prefixKey('config:system_settings')).toBe('staging:config:system_settings');

      process.env.NODE_ENV = 'test';
      expect(UpstashRedisService.prefixKey('config:system_settings')).toBe('test:config:system_settings');
    });

    it('rejects oversized payloads (> 64 KB) to protect 250 MB Upstash Free Plan', async () => {
      process.env.UPSTASH_REDIS_REST_URL = 'https://mock-upstash.upstash.io';
      process.env.UPSTASH_REDIS_REST_TOKEN = 'mock_token';
      const largePayload = 'x'.repeat(70 * 1024);
      const setResult = await UpstashRedisService.set('oversized:resume', largePayload, 60);
      expect(setResult).toBe(false);
    });

    it('falls back safely to in-memory rate limiting when Redis is unavailable (never disables security)', async () => {
      delete process.env.UPSTASH_REDIS_REST_URL;
      delete process.env.UPSTASH_REDIS_REST_TOKEN;

      const store = new UpstashRateLimitStore('rl:test');
      store.init({ windowMs: 60_000 });

      const first = await store.increment('127.0.0.1');
      const second = await store.increment('127.0.0.1');
      expect(first.totalHits).toBe(1);
      expect(second.totalHits).toBe(2);
    });

    it('falls back to MongoDB when Redis is disabled or fails during getPricingSettings()', async () => {
      process.env.UPSTASH_REDIS_ENABLED = 'false';
      const mockSettings = { requirementSlotPriceRupees: 2500, gstRatePercent: 18 };
      vi.spyOn(SystemSettings, 'findOne').mockResolvedValue(mockSettings as any);

      const settings = await BillingService.getPricingSettings();
      expect(settings.requirementSlotPriceRupees).toBe(2500);
    });

    it('validates UPSTASH_REDIS_REST_URL https scheme and staging/production separation', () => {
      process.env.NODE_ENV = 'staging';
      process.env.JWT_SECRET = 'staging_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c';
      process.env.RAZORPAY_KEY_ID = 'rzp_test_workezzy_12345';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret_123456';
      process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_test_123456';
      process.env.MONGODB_URI = 'mongodb+srv://user:pass@cluster.mongodb.net/workessy_staging';
      process.env.MONGODB_DB_NAME = 'workessy_staging';
      process.env.FRONTEND_URL = 'https://staging.workezzy.com';
      process.env.STORAGE_PROVIDER = 'b2';
      process.env.B2_BUCKET_NAME = 'workezzy-staging-files';
      process.env.B2_KEY_ID = '005_staging';
      process.env.B2_APPLICATION_KEY = 'K005_staging';
      process.env.B2_ENDPOINT = 'https://s3.us-east-005.backblazeb2.com';
      process.env.B2_REGION = 'us-east-005';
      process.env.UPSTASH_REDIS_REST_URL = 'https://shared-prod.upstash.io';
      process.env.UPSTASH_REDIS_REST_TOKEN = 'tok_123';
      process.env.PRODUCTION_UPSTASH_REST_URL = 'https://shared-prod.upstash.io';

      expect(() => validateProductionConfig()).toThrow(/Staging UPSTASH_REDIS_REST_URL cannot match PRODUCTION_UPSTASH_REST_URL/);
    });

    it('does not mask an open circuit breaker behind the 30s cached health check', async () => {
      process.env.UPSTASH_REDIS_REST_URL = 'https://invalid-endpoint-workezzy.upstash.invalid';
      process.env.UPSTASH_REDIS_REST_TOKEN = 'mock_token';
      process.env.UPSTASH_REDIS_TIMEOUT_MS = '300';

      // Seed a recent healthy cached result
      (UpstashRedisService as any).lastHealthCheckAt = Date.now();
      (UpstashRedisService as any).lastHealthResult = { healthy: true, latencyMs: 4 };

      const cachedHealthy = await UpstashRedisService.checkHealth(false);
      expect(cachedHealthy.healthy).toBe(true);

      // Simulate 3 failures opening the circuit breaker
      (UpstashRedisService as any).recordFailure(new Error('Simulated Redis outage 1'));
      (UpstashRedisService as any).recordFailure(new Error('Simulated Redis outage 2'));
      (UpstashRedisService as any).recordFailure(new Error('Simulated Redis outage 3'));
      expect(UpstashRedisService.isCircuitOpen()).toBe(true);

      // Cached health check must NOT mask the open circuit
      const outageHealth = await UpstashRedisService.checkHealth(false);
      expect(outageHealth.healthy).toBe(false);
      expect(outageHealth.error).toBe('Circuit breaker open');
    });
  });

  describe.runIf(hasLiveUpstash)('2. Live Upstash Redis REST Integration Tests', () => {
    const testKeysToClean: string[] = [];

    afterEach(async () => {
      if (testKeysToClean.length > 0 && hasLiveUpstash) {
        await UpstashRedisService.del(...testKeysToClean);
        testKeysToClean.length = 0;
      }
    });

    it('1-4: verifies live REST connectivity, authentication, set/get/del, and TTL expiration', async () => {
      const health = await UpstashRedisService.checkHealth(true);
      expect(health.configured).toBe(true);
      expect(health.healthy).toBe(true);
      expect(typeof health.latencyMs).toBe('number');

      const key = `it:basic:${Date.now()}`;
      testKeysToClean.push(key);
      const ok = await UpstashRedisService.set(key, { ok: true, env: 'test' }, 30);
      expect(ok).toBe(true);

      const got = await UpstashRedisService.get<{ ok: boolean; env: string }>(key);
      expect(got).toEqual({ ok: true, env: 'test' });

      const delOk = await UpstashRedisService.del(key);
      expect(delOk).toBe(true);
      const afterDel = await UpstashRedisService.get(key);
      expect(afterDel).toBeNull();

      // TTL expiration check (1 second)
      const ttlKey = `it:ttl:${Date.now()}`;
      testKeysToClean.push(ttlKey);
      await UpstashRedisService.set(ttlKey, 'ephemeral', 1);
      await new Promise((r) => setTimeout(r, 1800));
      const expired = await UpstashRedisService.get(ttlKey);
      expect(expired).toBeNull();
    }, 20000);

    it('5-8: handles invalid credentials, invalid endpoint, circuit breaker, and recovery', async () => {
      const validUrl = process.env.UPSTASH_REDIS_REST_URL!;
      const validToken = process.env.UPSTASH_REDIS_REST_TOKEN!;

      // Invalid token
      process.env.UPSTASH_REDIS_REST_TOKEN = 'invalid_token_test';
      UpstashRedisService.shutdown();
      const badAuthHealth = await UpstashRedisService.checkHealth(true);
      expect(badAuthHealth.healthy).toBe(false);

      // Invalid endpoint + circuit breaker trip after 3 failures
      process.env.UPSTASH_REDIS_REST_URL = 'https://invalid-endpoint-workezzy.upstash.invalid';
      process.env.UPSTASH_REDIS_TIMEOUT_MS = '500';
      UpstashRedisService.shutdown();
      await UpstashRedisService.get('probe1');
      await UpstashRedisService.get('probe2');
      await UpstashRedisService.get('probe3');
      expect(UpstashRedisService.isCircuitOpen()).toBe(true);

      // MongoDB operations still succeed while Redis circuit is open
      vi.spyOn(SystemSettings, 'findOne').mockResolvedValue({ requirementSlotPriceRupees: 2500, gstRatePercent: 18 } as any);
      const fallbackSettings = await BillingService.getPricingSettings();
      expect(fallbackSettings.requirementSlotPriceRupees).toBe(2500);

      // Recovery after restoring valid credentials & shutting down/resetting
      process.env.UPSTASH_REDIS_REST_URL = validUrl;
      process.env.UPSTASH_REDIS_REST_TOKEN = validToken;
      delete process.env.UPSTASH_REDIS_TIMEOUT_MS;
      UpstashRedisService.shutdown();

      const recovered = await UpstashRedisService.checkHealth(true);
      expect(recovered.healthy).toBe(true);
    }, 20000);

    it('10-11 & 16: verifies cache hit/miss, invalidation, distributed rate-limit, concurrent INCR, and /api/health', async () => {
      const findSpy = vi.spyOn(SystemSettings, 'findOne').mockResolvedValue({
        requirementSlotPriceRupees: 2750,
        gstRatePercent: 18,
      } as any);

      await BillingService.invalidatePricingCache();

      // Cache miss -> hits MongoDB
      const first = await BillingService.getPricingSettings();
      expect(first.requirementSlotPriceRupees).toBe(2750);
      expect(findSpy).toHaveBeenCalledTimes(1);

      // Cache hit -> serves from Upstash without calling MongoDB again
      const second = await BillingService.getPricingSettings();
      expect(second.requirementSlotPriceRupees).toBe(2750);
      expect(findSpy).toHaveBeenCalledTimes(1);

      // Cache invalidation -> next call hits MongoDB
      await BillingService.invalidatePricingCache();
      const third = await BillingService.getPricingSettings();
      expect(third.requirementSlotPriceRupees).toBe(2750);
      expect(findSpy).toHaveBeenCalledTimes(2);
      await BillingService.invalidatePricingCache();

      // Distributed rate limit store + concurrent INCR
      const store = new UpstashRateLimitStore('rl:live');
      store.init({ windowMs: 30_000 });
      const rlKey = `user-${Date.now()}`;
      const results = await Promise.all([
        store.increment(rlKey),
        store.increment(rlKey),
        store.increment(rlKey),
      ]);
      const counts = results.map((r) => r.totalHits).sort((a, b) => a - b);
      expect(counts).toEqual([1, 2, 3]);
      await store.resetKey(rlKey);

      // Namespace version invalidation advances 1 -> 2 on first bump
      const testNs = `ns_${Date.now()}`;
      testKeysToClean.push(`ver:${testNs}`);
      expect(await UpstashRedisService.getNamespaceVersion(testNs)).toBe(1);
      await UpstashRedisService.bumpNamespaceVersion(testNs);
      expect(await UpstashRedisService.getNamespaceVersion(testNs)).toBe(2);

      // /api/health reports redis: connected
      const healthRes = await request(app).get('/api/health');
      expect(healthRes.status).toBe(200);
      expect(healthRes.body.redis).toBe('connected');
    }, 20000);
  });
});
