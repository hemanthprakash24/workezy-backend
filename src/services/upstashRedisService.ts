import crypto from 'crypto';
import { Redis } from '@upstash/redis';
import { getTargetEnvironment } from '../config/secrets.js';
import { MonitoringService } from '../services/monitoringService.js';

export interface RedisMetricsSnapshot {
  enabled: boolean;
  configured: boolean;
  circuitOpen: boolean;
  commandsExecuted: number;
  cacheHits: number;
  cacheMisses: number;
  errors: number;
  lastError: string | null;
  environmentPrefix: string;
}

const MAX_CACHE_VALUE_BYTES = 64 * 1024; // 64 KB cap to protect 250 MB Upstash Free Plan
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_OPEN_MS = 30_000;
const HEALTH_CACHE_MS = 30_000;

export class UpstashRedisService {
  private static client: Redis | null = null;
  private static consecutiveFailures = 0;
  private static circuitOpenUntil = 0;
  private static lastHealthCheckAt = 0;
  private static lastHealthResult: { healthy: boolean; latencyMs?: number; error?: string } | null = null;

  private static metrics = {
    commandsExecuted: 0,
    cacheHits: 0,
    cacheMisses: 0,
    errors: 0,
    lastError: null as string | null,
  };

  static isEnabled(): boolean {
    if (process.env.UPSTASH_REDIS_ENABLED === 'false' || process.env.REDIS_ENABLED === 'false') {
      return false;
    }
    return Boolean(process.env.UPSTASH_REDIS_REST_URL?.trim() && process.env.UPSTASH_REDIS_REST_TOKEN?.trim());
  }

  static getEnvPrefix(): string {
    return `${getTargetEnvironment()}:`;
  }

  static prefixKey(key: string): string {
    const prefix = this.getEnvPrefix();
    return key.startsWith(prefix) ? key : `${prefix}${key}`;
  }

  static isCircuitOpen(): boolean {
    if (Date.now() < this.circuitOpenUntil) {
      return true;
    }
    return false;
  }

  private static recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.circuitOpenUntil = 0;
  }

  private static recordFailure(err: any): void {
    this.metrics.errors++;
    this.metrics.lastError = err?.message || String(err);
    this.consecutiveFailures++;
    MonitoringService.recordRedisFailure(this.metrics.lastError || 'Redis error');
    if (this.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
      this.circuitOpenUntil = Date.now() + CIRCUIT_OPEN_MS;
    }
  }

  static getClient(): Redis | null {
    if (!this.isEnabled()) return null;
    if (this.client) return this.client;

    const url = process.env.UPSTASH_REDIS_REST_URL!.trim();
    const token = process.env.UPSTASH_REDIS_REST_TOKEN!.trim();
    const timeoutMs = Math.max(Number(process.env.UPSTASH_REDIS_TIMEOUT_MS) || 2000, 200);

    this.client = new Redis({
      url,
      token,
      retry: {
        retries: 1,
        backoff: () => 50,
      },
      signal: () => AbortSignal.timeout(timeoutMs),
    });

    return this.client;
  }

  static async get<T = unknown>(key: string): Promise<T | null> {
    if (!this.isEnabled() || this.isCircuitOpen()) return null;
    const client = this.getClient();
    if (!client) return null;

    try {
      this.metrics.commandsExecuted++;
      const value = await client.get<T>(this.prefixKey(key));
      this.recordSuccess();
      if (value === null || value === undefined) {
        this.metrics.cacheMisses++;
        return null;
      }
      this.metrics.cacheHits++;
      return value;
    } catch (err: any) {
      this.recordFailure(err);
      return null;
    }
  }

  /**
   * Strict read for security-critical revocation checks in production.
   * Distinguishes between key absence ('active') and Redis unavailability ('unavailable').
   */
  static async checkRevokedKeyStrict(key: string): Promise<'revoked' | 'active' | 'unavailable'> {
    if (!this.isEnabled() || this.isCircuitOpen()) return 'unavailable';
    const client = this.getClient();
    if (!client) return 'unavailable';

    try {
      this.metrics.commandsExecuted++;
      const value = await client.get<number>(this.prefixKey(key));
      this.recordSuccess();
      return value === 1 ? 'revoked' : 'active';
    } catch (err: any) {
      this.recordFailure(err);
      return 'unavailable';
    }
  }

  static async set(key: string, value: unknown, ttlSeconds: number): Promise<boolean> {
    if (!this.isEnabled() || this.isCircuitOpen()) return false;
    const client = this.getClient();
    if (!client) return false;

    try {
      const serialized = typeof value === 'string' ? value : JSON.stringify(value);
      if (Buffer.byteLength(serialized, 'utf8') > MAX_CACHE_VALUE_BYTES) {
        return false; // Protect 250 MB Upstash Free Plan from large payloads
      }
      this.metrics.commandsExecuted++;
      await client.set(this.prefixKey(key), value, { ex: Math.max(1, Math.floor(ttlSeconds)) });
      this.recordSuccess();
      return true;
    } catch (err: any) {
      this.recordFailure(err);
      return false;
    }
  }

  static async del(...keys: string[]): Promise<boolean> {
    if (!this.isEnabled() || this.isCircuitOpen() || keys.length === 0) return false;
    const client = this.getClient();
    if (!client) return false;

    try {
      this.metrics.commandsExecuted++;
      await client.del(...keys.map((k) => this.prefixKey(k)));
      this.recordSuccess();
      return true;
    } catch (err: any) {
      this.recordFailure(err);
      return false;
    }
  }

  static async incr(key: string, ttlSecondsIfNew?: number): Promise<number | null> {
    if (!this.isEnabled() || this.isCircuitOpen()) return null;
    const client = this.getClient();
    if (!client) return null;

    try {
      const prefixed = this.prefixKey(key);
      this.metrics.commandsExecuted++;
      const count = await client.incr(prefixed);
      if (count === 1 && ttlSecondsIfNew && ttlSecondsIfNew > 0) {
        this.metrics.commandsExecuted++;
        await client.expire(prefixed, Math.floor(ttlSecondsIfNew));
      }
      this.recordSuccess();
      return count;
    } catch (err: any) {
      this.recordFailure(err);
      return null;
    }
  }

  static async getNamespaceVersion(namespace: string): Promise<number> {
    const val = await this.get<number>(`ver:${namespace}`);
    return typeof val === 'number' && val > 0 ? val : 1;
  }

  static async bumpNamespaceVersion(namespace: string): Promise<void> {
    const next = await this.incr(`ver:${namespace}`);
    if (next === 1) {
      // Missing ver:<namespace> defaults to 1 on read; advance to 2 on first invalidation
      await this.incr(`ver:${namespace}`);
    }
  }

  static async checkHealth(force: boolean = false): Promise<{
    configured: boolean;
    healthy: boolean;
    latencyMs?: number;
    error?: string;
  }> {
    if (!this.isEnabled()) {
      return { configured: false, healthy: false };
    }
    if (this.isCircuitOpen()) {
      return { configured: true, healthy: false, error: 'Circuit breaker open' };
    }
    if (!force && this.lastHealthResult && Date.now() - this.lastHealthCheckAt < HEALTH_CACHE_MS) {
      return { configured: true, ...this.lastHealthResult };
    }

    const client = this.getClient();
    if (!client) return { configured: false, healthy: false };

    const start = Date.now();
    try {
      this.metrics.commandsExecuted++;
      await client.ping();
      const latencyMs = Date.now() - start;
      this.recordSuccess();
      this.lastHealthCheckAt = Date.now();
      this.lastHealthResult = { healthy: true, latencyMs };
      return { configured: true, healthy: true, latencyMs };
    } catch (err: any) {
      this.recordFailure(err);
      this.lastHealthCheckAt = Date.now();
      this.lastHealthResult = { healthy: false, error: err?.message || 'Ping failed' };
      return { configured: true, healthy: false, error: this.lastHealthResult.error };
    }
  }

  static getMetrics(): RedisMetricsSnapshot {
    return {
      enabled: this.isEnabled(),
      configured: Boolean(process.env.UPSTASH_REDIS_REST_URL?.trim() && process.env.UPSTASH_REDIS_REST_TOKEN?.trim()),
      circuitOpen: this.isCircuitOpen(),
      ...this.metrics,
      environmentPrefix: this.getEnvPrefix(),
    };
  }

  static hashKeyPart(raw: string): string {
    return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
  }

  static shutdown(): void {
    this.client = null;
    this.consecutiveFailures = 0;
    this.circuitOpenUntil = 0;
    this.lastHealthCheckAt = 0;
    this.lastHealthResult = null;
  }
}

/**
 * Distributed express-rate-limit Store backed by Upstash Redis REST,
 * with automatic safe fallback to in-memory counters if Redis is unavailable.
 */
export class UpstashRateLimitStore {
  private windowMs: number = 15 * 60 * 1000;
  private prefix: string;
  private memoryFallback = new Map<string, { totalHits: number; resetTime: number }>();

  constructor(prefix: string = 'rl') {
    this.prefix = prefix;
  }

  init(options: { windowMs: number }): void {
    this.windowMs = options.windowMs;
  }

  private incrementMemory(key: string): { totalHits: number; resetTime: Date } {
    const now = Date.now();
    const existing = this.memoryFallback.get(key);
    if (!existing || existing.resetTime <= now) {
      const resetTime = now + this.windowMs;
      this.memoryFallback.set(key, { totalHits: 1, resetTime });
      // Bound memory map size to prevent unbounded growth
      if (this.memoryFallback.size > 5000) {
        const oldestKey = this.memoryFallback.keys().next().value;
        if (oldestKey) this.memoryFallback.delete(oldestKey);
      }
      return { totalHits: 1, resetTime: new Date(resetTime) };
    }
    existing.totalHits += 1;
    return { totalHits: existing.totalHits, resetTime: new Date(existing.resetTime) };
  }

  async increment(key: string): Promise<{ totalHits: number; resetTime: Date }> {
    const ttlSec = Math.max(1, Math.ceil(this.windowMs / 1000));
    const hashedKey = `${this.prefix}:${UpstashRedisService.hashKeyPart(key)}`;
    const redisHits = await UpstashRedisService.incr(hashedKey, ttlSec);

    if (redisHits !== null) {
      return {
        totalHits: redisHits,
        resetTime: new Date(Date.now() + this.windowMs),
      };
    }

    // Safe fallback: never silently disable rate limiting when Redis is unavailable
    return this.incrementMemory(hashedKey);
  }

  async decrement(key: string): Promise<void> {
    const hashedKey = `${this.prefix}:${UpstashRedisService.hashKeyPart(key)}`;
    const entry = this.memoryFallback.get(hashedKey);
    if (entry && entry.totalHits > 0) {
      entry.totalHits -= 1;
    }
  }

  async resetKey(key: string): Promise<void> {
    const hashedKey = `${this.prefix}:${UpstashRedisService.hashKeyPart(key)}`;
    this.memoryFallback.delete(hashedKey);
    await UpstashRedisService.del(hashedKey);
  }
}
