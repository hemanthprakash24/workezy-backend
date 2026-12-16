import mongoose from 'mongoose';
import { AiQuotaState, AiUsageDaily } from '../../models/AiGatewayTelemetry.js';

export type AiFeatureLane =
  | 'agency_jd'
  | 'candidate_resume'
  | 'critical_correction'
  | 'quality_audit'
  | 'vision_ocr'
  | 'admin_test'
  | 'other';

export interface ProviderQuotaConfig {
  rpmLimit: number;
  tpmLimit: number;
  rpdLimit: number;
  tpdLimit: number;
  freeTierApproved: boolean;
}

const DEFAULT_PROVIDER_QUOTAS: Record<string, ProviderQuotaConfig> = {
  'groq:openai/gpt-oss-20b': {
    rpmLimit: 30,
    tpmLimit: 8000, // Verified from live Groq response headers
    rpdLimit: 100, // Verified from live Groq resetReq (14m24s/req = 100 RPD)
    tpdLimit: 500000,
    freeTierApproved: true,
  },
  'groq:openai/gpt-oss-120b': {
    rpmLimit: 30,
    tpmLimit: 8000,
    rpdLimit: 100,
    tpdLimit: 500000,
    freeTierApproved: true,
  },
  'gemini:gemini-2.0-flash': {
    rpmLimit: 15,
    tpmLimit: 1000000,
    rpdLimit: 1500,
    tpdLimit: 1500000,
    freeTierApproved: true,
  },
  'ollama:qwen2.5:3b': {
    rpmLimit: 30,
    tpmLimit: 100000,
    rpdLimit: 100000,
    tpdLimit: 10000000,
    freeTierApproved: true,
  },
  'openai:gpt-4o-mini': {
    rpmLimit: 60,
    tpmLimit: 200000,
    rpdLimit: 10000,
    tpdLimit: 2000000,
    freeTierApproved: false, // Paid API: blocked when FREE_TIER_ONLY is active
  },
};

function currentMinuteKey(now = new Date()): string {
  return now.toISOString().slice(0, 16);
}

function currentDayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export class AIGatewayService {
  private static agencyReservedPercent = Number(process.env.AI_AGENCY_RESERVED_PERCENT ?? 20);
  private static inflightDedupe = new Map<string, Promise<any>>();

  static isFreeTierOnly(): boolean {
    return process.env.FREE_TIER_ONLY !== 'false' && process.env.ALLOW_PAID_AI !== 'true';
  }

  static getQuotaConfig(provider: string, modelName: string): ProviderQuotaConfig {
    const exact = DEFAULT_PROVIDER_QUOTAS[`${provider}:${modelName}`];
    if (exact) return exact;
    if (provider === 'groq') {
      return { rpmLimit: 30, tpmLimit: 8000, rpdLimit: 14400, tpdLimit: 500000, freeTierApproved: true };
    }
    if (provider === 'gemini') {
      return { rpmLimit: 15, tpmLimit: 250000, rpdLimit: 1500, tpdLimit: 1000000, freeTierApproved: true };
    }
    if (provider === 'ollama') {
      return { rpmLimit: 20, tpmLimit: 100000, rpdLimit: 50000, tpdLimit: 5000000, freeTierApproved: true };
    }
    return { rpmLimit: 10, tpmLimit: 8000, rpdLimit: 500, tpdLimit: 100000, freeTierApproved: false };
  }

  static isProviderAllowed(provider: string, modelName: string): boolean {
    if (!this.isFreeTierOnly()) return true;
    return this.getQuotaConfig(provider, modelName).freeTierApproved;
  }

  /**
   * Reserves estimated token & request quota before dispatching an AI call.
   * Reserves ~20% (configurable) of minute TPM for agency_jd unless unused.
   */
  static async reserveQuota(
    provider: string,
    modelName: string,
    estimatedTokens: number,
    feature: AiFeatureLane
  ): Promise<{ allowed: boolean; reason?: string; retryAfterMs?: number }> {
    if (!this.isProviderAllowed(provider, modelName)) {
      return { allowed: false, reason: `Provider ${provider}:${modelName} is blocked by FREE_TIER_ONLY policy.` };
    }

    if (mongoose.connection.readyState !== 1) {
      return { allowed: true };
    }

    const cfg = this.getQuotaConfig(provider, modelName);
    const minKey = currentMinuteKey();
    const dayKey = currentDayKey();
    const now = new Date();

    let state = await AiQuotaState.findOne({ provider, modelName });
    if (!state) {
      state = await AiQuotaState.create({
        provider,
        modelName,
        rpmLimit: cfg.rpmLimit,
        tpmLimit: cfg.tpmLimit,
        rpdLimit: cfg.rpdLimit,
        tpdLimit: cfg.tpdLimit,
        windowMinuteKey: minKey,
        dayKey,
      });
    }

    if (state.retryAfterUntil && state.retryAfterUntil > now) {
      return {
        allowed: false,
        reason: 'Provider cooldown active after rate-limit response.',
        retryAfterMs: state.retryAfterUntil.getTime() - now.getTime(),
      };
    }

    if (state.windowMinuteKey !== minKey) {
      state.windowMinuteKey = minKey;
      state.minuteRequestsUsed = 0;
      state.minuteTokensUsed = 0;
    }
    if (state.dayKey !== dayKey) {
      state.dayKey = dayKey;
      state.dayRequestsUsed = 0;
      state.dayTokensUsed = 0;
    }

    // Reserve agency capacity share for non-agency lanes
    const effectiveTpmLimit =
      feature === 'agency_jd'
        ? state.tpmLimit
        : Math.max(1000, Math.floor(state.tpmLimit * (1 - this.agencyReservedPercent / 100)));

    if (state.minuteRequestsUsed + 1 > state.rpmLimit) {
      return { allowed: false, reason: 'RPM quota reached', retryAfterMs: 15_000 };
    }
    if (state.minuteTokensUsed + estimatedTokens > effectiveTpmLimit && state.minuteTokensUsed > 0) {
      return { allowed: false, reason: 'TPM quota reached for lane', retryAfterMs: 20_000 };
    }
    if (state.dayRequestsUsed + 1 > state.rpdLimit || state.dayTokensUsed + estimatedTokens > state.tpdLimit) {
      return { allowed: false, reason: 'Daily free-tier quota exhausted', retryAfterMs: 300_000 };
    }

    state.minuteRequestsUsed += 1;
    state.minuteTokensUsed += estimatedTokens;
    state.dayRequestsUsed += 1;
    state.dayTokensUsed += estimatedTokens;
    await state.save();

    return { allowed: true };
  }

  /**
   * Reconciles actual token usage, provider rate-limit headers, and telemetry.
   */
  static async recordUsage(params: {
    feature: AiFeatureLane;
    provider: string;
    modelName: string;
    success: boolean;
    latencyMs: number;
    inputTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
    isRateLimit?: boolean;
    retries?: number;
    retryAfterSeconds?: number;
    remainingRequests?: number;
    remainingTokens?: number;
    errorMessage?: string;
  }): Promise<void> {
    if (mongoose.connection.readyState !== 1) return;

    const day = currentDayKey();
    const inTok = Math.max(0, Math.round(params.inputTokens || 0));
    const outTok = Math.max(0, Math.round(params.outputTokens || 0));
    const reasTok = Math.max(0, Math.round(params.reasoningTokens || 0));
    // Note: reasoning_tokens in Groq/OpenAI are already included in completion_tokens (outTok)
    const totalTok = inTok + outTok;

    await AiUsageDaily.updateOne(
      { day, feature: params.feature, provider: params.provider, modelName: params.modelName },
      {
        $inc: {
          requests: 1,
          successes: params.success ? 1 : 0,
          failures: params.success ? 0 : 1,
          rateLimitErrors: params.isRateLimit ? 1 : 0,
          retries: params.retries || 0,
          cacheMisses: 1,
          inputTokens: inTok,
          outputTokens: outTok,
          reasoningTokens: reasTok,
          totalTokens: totalTok,
          totalLatencyMs: Math.max(0, Math.round(params.latencyMs)),
        },
      },
      { upsert: true }
    );

    const updateQuota: Record<string, any> = {};
    if (typeof params.remainingRequests === 'number') updateQuota.remainingRequestsHeader = params.remainingRequests;
    if (typeof params.remainingTokens === 'number') updateQuota.remainingTokensHeader = params.remainingTokens;
    if (params.isRateLimit) {
      const waitMs = Math.max(10_000, (params.retryAfterSeconds || 25) * 1000);
      updateQuota.retryAfterUntil = new Date(Date.now() + waitMs);
      updateQuota.lastError = params.errorMessage?.slice(0, 300);
    }
    if (Object.keys(updateQuota).length > 0) {
      await AiQuotaState.updateOne(
        { provider: params.provider, modelName: params.modelName },
        { $set: updateQuota },
        { upsert: true }
      );
    }
  }

  static async recordCacheHit(feature: AiFeatureLane, provider = 'cache', modelName = 'sha256'): Promise<void> {
    if (mongoose.connection.readyState !== 1) return;
    const day = currentDayKey();
    await AiUsageDaily.updateOne(
      { day, feature, provider, modelName },
      { $inc: { cacheHits: 1, avoidedRequests: 1 } },
      { upsert: true }
    );
  }

  /**
   * Deduplicates identical concurrent in-flight AI calls by key.
   */
  static dedupeInflight<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflightDedupe.get(key);
    if (existing) return existing as Promise<T>;
    const promise = fn().finally(() => {
      this.inflightDedupe.delete(key);
    });
    this.inflightDedupe.set(key, promise);
    return promise;
  }

  /**
   * Unified Super Admin platform AI consumption & quota snapshot.
   */
  static async getPlatformMetrics(days = 7) {
    if (mongoose.connection.readyState !== 1) {
      return { byFeature: [], byProvider: [], quotas: [], totals: {} };
    }
    const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    const [usageRows, quotaRows] = await Promise.all([
      AiUsageDaily.find({ day: { $gte: since } }).lean(),
      AiQuotaState.find().lean(),
    ]);

    const totals = {
      totalRequests: 0,
      successes: 0,
      failures: 0,
      rateLimitErrors: 0,
      retries: 0,
      cacheHits: 0,
      cacheMisses: 0,
      avoidedRequests: 0,
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      avgLatencyMs: 0,
    };

    const byFeature = new Map<string, any>();
    const byProvider = new Map<string, any>();
    let totalLatency = 0;

    for (const r of usageRows as any[]) {
      totals.totalRequests += r.requests || 0;
      totals.successes += r.successes || 0;
      totals.failures += r.failures || 0;
      totals.rateLimitErrors += r.rateLimitErrors || 0;
      totals.retries += r.retries || 0;
      totals.cacheHits += r.cacheHits || 0;
      totals.cacheMisses += r.cacheMisses || 0;
      totals.avoidedRequests += r.avoidedRequests || 0;
      totals.inputTokens += r.inputTokens || 0;
      totals.outputTokens += r.outputTokens || 0;
      totals.reasoningTokens += r.reasoningTokens || 0;
      totals.totalTokens += r.totalTokens || 0;
      totalLatency += r.totalLatencyMs || 0;

      const f = byFeature.get(r.feature) || { feature: r.feature, requests: 0, tokens: 0, cacheHits: 0, failures: 0 };
      f.requests += r.requests || 0;
      f.tokens += r.totalTokens || 0;
      f.cacheHits += r.cacheHits || 0;
      f.failures += r.failures || 0;
      byFeature.set(r.feature, f);

      const pk = `${r.provider}:${r.modelName}`;
      const p = byProvider.get(pk) || { provider: r.provider, modelName: r.modelName, requests: 0, tokens: 0, rateLimitErrors: 0 };
      p.requests += r.requests || 0;
      p.tokens += r.totalTokens || 0;
      p.rateLimitErrors += r.rateLimitErrors || 0;
      byProvider.set(pk, p);
    }

    totals.avgLatencyMs = totals.totalRequests > 0 ? Math.round(totalLatency / totals.totalRequests) : 0;

    return {
      freeTierOnly: this.isFreeTierOnly(),
      agencyReservedPercent: this.agencyReservedPercent,
      totals,
      byFeature: [...byFeature.values()],
      byProvider: [...byProvider.values()],
      quotas: quotaRows,
    };
  }
}
