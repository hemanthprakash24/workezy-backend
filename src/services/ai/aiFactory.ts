import { IAIProvider, AIProviderHealth } from './aiProvider.js';
import mongoose from 'mongoose';
import { GeminiProvider } from './geminiProvider.js';
import { GroqProvider } from './groqProvider.js';
import { OllamaProvider } from './ollamaProvider.js';
import { OpenAIProvider } from './openaiProvider.js';
import { SystemSettings } from '../../models/SystemSettings.js';
import { isStrictEnvironment } from '../../config/secrets.js';
import { AIGatewayService, type AiFeatureLane } from './aiGateway.js';

export class AIFactory {
  /**
   * Instantiate an AI provider by name with custom options.
   */
  static createProvider(
    providerName: string,
    modelName?: string,
    options?: { baseUrl?: string; apiKey?: string; timeoutMs?: number; authToken?: string }
  ): IAIProvider | null {
    const norm = (providerName || '').toLowerCase().trim();
    switch (norm) {
      case 'gemini': {
        const key = options?.apiKey || process.env.GEMINI_API_KEY;
        if (key) return new GeminiProvider(key, modelName || 'gemini-2.0-flash');
        return null;
      }
      case 'groq': {
        const key = options?.apiKey || process.env.GROQ_API_KEY;
        if (key) return new GroqProvider(key, modelName || undefined);
        return null;
      }
      case 'ollama': {
        const resolvedBaseUrl = options?.baseUrl || process.env.OLLAMA_BASE_URL;
        if (isStrictEnvironment()) {
          const isLocal = !resolvedBaseUrl || /127\.0\.0\.1|localhost/i.test(resolvedBaseUrl);
          if (isLocal) {
            console.warn('[AIFactory] Blocked silent fallback to local Ollama in production.');
            return null;
          }
        }
        return new OllamaProvider(
          resolvedBaseUrl,
          modelName || process.env.OLLAMA_MODEL || 'qwen2.5:3b',
          {
            timeoutMs: options?.timeoutMs,
            authToken: options?.authToken || process.env.OLLAMA_AUTH_TOKEN,
          }
        );
      }
      case 'openai': {
        const key = options?.apiKey || process.env.OPENAI_API_KEY;
        if (key) return new OpenAIProvider(key, modelName || 'gpt-4o-mini');
        return null;
      }
      default:
        return null;
    }
  }

  /**
   * Get the primary configured AI provider from SystemSettings or environment.
   */
  static async getProvider(): Promise<IAIProvider | null> {
    try {
      let settings: any = null;
      if (mongoose.connection && mongoose.connection.readyState === 1) {
        settings = await SystemSettings.findOne().lean();
      }
      const providerName = process.env.AI_PROVIDER || settings?.aiProvider || 'groq';
      const modelName =
        providerName === 'groq'
          ? process.env.GROQ_MODEL || settings?.activeAIModel || 'openai/gpt-oss-20b'
          : settings?.activeAIModel;

      return this.createProvider(providerName, modelName, {
        baseUrl: settings?.ollamaBaseUrl,
        timeoutMs: Math.max(settings?.ollamaTimeoutMs || 0, 90000),
      });
    } catch (err) {
      console.warn('[AIFactory] Error fetching system settings for provider:', err);
      // Fallback to environment default if DB lookup fails
      const envProvider = process.env.AI_PROVIDER || 'gemini';
      return this.createProvider(envProvider);
    }
  }

  /**
   * Get the secondary fallback AI provider if configured in SystemSettings.
   */
  static async getFallbackProvider(): Promise<IAIProvider | null> {
    try {
      let settings: any = null;
      if (mongoose.connection && mongoose.connection.readyState === 1) {
        settings = await SystemSettings.findOne().lean();
      }
      const fallbackName = process.env.AI_FALLBACK_PROVIDER || settings?.aiFallbackProvider || 'groq';
      if (!fallbackName || fallbackName === 'none') {
        return null;
      }

      const fallbackModel =
        process.env.AI_FALLBACK_MODEL ||
        settings?.aiFallbackModel ||
        (fallbackName === 'groq' ? 'openai/gpt-oss-120b' : undefined);
      return this.createProvider(fallbackName, fallbackModel, {
        baseUrl: settings?.ollamaBaseUrl,
        timeoutMs: settings?.ollamaTimeoutMs,
      });
    } catch (err) {
      console.warn('[AIFactory] Error resolving fallback provider:', err);
      return null;
    }
  }

  private static circuitState = new Map<string, { failures: number; openUntil: number }>();

  private static isCircuitOpen(key: string): boolean {
    const st = this.circuitState.get(key);
    if (!st) return false;
    if (Date.now() > st.openUntil) {
      this.circuitState.delete(key);
      return false;
    }
    return st.failures >= 3;
  }

  private static recordSuccess(key: string) {
    this.circuitState.delete(key);
  }

  private static recordFailure(key: string) {
    const prev = this.circuitState.get(key) || { failures: 0, openUntil: 0 };
    const failures = prev.failures + 1;
    this.circuitState.set(key, {
      failures,
      openUntil: failures >= 3 ? Date.now() + 60_000 : 0,
    });
  }

  private static async runWithBoundedRetry<T>(
    provider: IAIProvider,
    task: (provider: IAIProvider) => Promise<T>
  ): Promise<T> {
    const key = `${provider.name}:${provider.modelName}`;
    if (this.isCircuitOpen(key)) {
      throw new Error(`Circuit open for provider ${key}`);
    }
    try {
      const res = await task(provider);
      this.recordSuccess(key);
      return res;
    } catch (err: any) {
      const msg = String(err?.message || '').toLowerCase();
      const transient = msg.includes('429') || msg.includes('503') || msg.includes('timeout') || msg.includes('econnreset');
      if (transient && process.env.NODE_ENV !== 'test') {
        await new Promise((r) => setTimeout(r, 400));
        try {
          const retryRes = await task(provider);
          this.recordSuccess(key);
          return retryRes;
        } catch (retryErr) {
          this.recordFailure(key);
          throw retryErr;
        }
      }
      this.recordFailure(key);
      throw err;
    }
  }

  static async executeWithProviderDetails<T>(
    task: (provider: IAIProvider) => Promise<T>,
    workflowName: string = 'AI Workflow',
    allowEnvironmentFallback = true
  ): Promise<{
    result: T | null;
    providerName?: string;
    modelName?: string;
    usedFallback: boolean;
    failures: Array<{ provider: string; error: string }>;
  }> {
    const triedKeys = new Set<string>();
    const failures: Array<{ provider: string; error: string }> = [];
    const startTime = Date.now();
    const lane: AiFeatureLane =
      workflowName.toLowerCase().includes('jd') || workflowName.toLowerCase().includes('job description')
        ? 'agency_jd'
        : workflowName.toLowerCase().includes('audit')
        ? 'quality_audit'
        : workflowName.toLowerCase().includes('repair') || workflowName.toLowerCase().includes('correction')
        ? 'critical_correction'
        : 'candidate_resume';

    const tryProvider = async (prov: IAIProvider) => {
      if (!AIGatewayService.isProviderAllowed(prov.name, prov.modelName)) {
        throw new Error(`Provider ${prov.name}:${prov.modelName} blocked by FREE_TIER_ONLY policy.`);
      }
      const quota = await AIGatewayService.reserveQuota(prov.name, prov.modelName, 2500, lane);
      if (!quota.allowed) {
        const qErr: any = new Error(quota.reason || 'AI quota limit reached');
        qErr.statusCode = 429;
        qErr.retryAfterSeconds = Math.ceil((quota.retryAfterMs || 20_000) / 1000);
        throw qErr;
      }
      const t0 = Date.now();
      try {
        const res = await this.runWithBoundedRetry(prov, task);
        const meta = (prov as any).lastResponseMeta;
        await AIGatewayService.recordUsage({
          feature: lane,
          provider: prov.name,
          modelName: prov.modelName,
          success: true,
          latencyMs: Date.now() - t0,
          inputTokens: meta?.inputTokens,
          outputTokens: meta?.outputTokens,
          reasoningTokens: meta?.reasoningTokens,
          remainingRequests: Number.isFinite(meta?.remainingRequests) ? meta.remainingRequests : undefined,
          remainingTokens: Number.isFinite(meta?.remainingTokens) ? meta.remainingTokens : undefined,
        }).catch(() => undefined);
        return res;
      } catch (err: any) {
        const msg = String(err?.message || '').toLowerCase();
        const isRateLimit = err?.statusCode === 429 || msg.includes('429') || msg.includes('rate limit');
        await AIGatewayService.recordUsage({
          feature: lane,
          provider: prov.name,
          modelName: prov.modelName,
          success: false,
          latencyMs: Date.now() - t0,
          isRateLimit,
          retryAfterSeconds: err?.retryAfterSeconds,
          errorMessage: err?.message,
        }).catch(() => undefined);
        throw err;
      }
    };

    const primary = await this.getProvider();
    if (primary) {
      const key = `${primary.name}:${primary.modelName}`;
      triedKeys.add(key);
      try {
        const result = await tryProvider(primary);
        const durationMs = Date.now() - startTime;
        console.log(`[AI Execution] [${workflowName}] Handled by PRIMARY provider: '${primary.name}' (model: ${primary.modelName}, latency: ${durationMs}ms).`);
        return { result, providerName: primary.name, modelName: primary.modelName, usedFallback: false, failures };
      } catch (primaryErr: any) {
        failures.push({ provider: key, error: primaryErr?.message || 'failed' });
        console.warn(`[AI Execution] [${workflowName}] Primary provider '${primary.name}' failed (${allowEnvironmentFallback ? primaryErr.message : 'request failed'}). Attempting fallback...`);
      }
    }

    let fallback = await this.getFallbackProvider();
    if (fallback && triedKeys.has(`${fallback.name}:${fallback.modelName}`) && fallback.name === 'groq' && fallback.modelName !== 'openai/gpt-oss-120b') {
      fallback = this.createProvider('groq', 'openai/gpt-oss-120b');
    }
    if (fallback && !triedKeys.has(`${fallback.name}:${fallback.modelName}`)) {
      const key = `${fallback.name}:${fallback.modelName}`;
      triedKeys.add(key);
      try {
        console.log(`[AI Execution] [${workflowName}] Routing to FALLBACK provider: '${fallback.name}' (model: ${fallback.modelName})...`);
        const result = await tryProvider(fallback);
        const durationMs = Date.now() - startTime;
        console.log(`[AI Execution] [${workflowName}] Handled by FALLBACK provider: '${fallback.name}' (model: ${fallback.modelName}, latency: ${durationMs}ms).`);
        return { result, providerName: fallback.name, modelName: fallback.modelName, usedFallback: true, failures };
      } catch (fallbackErr: any) {
        failures.push({ provider: key, error: fallbackErr?.message || 'failed' });
        console.warn(`[AI Execution] [${workflowName}] Fallback provider '${fallback.name}' also failed (${allowEnvironmentFallback ? fallbackErr.message : 'request failed'}).`);
      }
    }

    if (allowEnvironmentFallback && process.env.NODE_ENV !== 'test') {
      for (const cloudName of ['groq', 'gemini', 'openai'] as const) {
        if (Array.from(triedKeys).some((k) => k.startsWith(`${cloudName}:`))) continue;
        const cloudProvider = this.createProvider(cloudName);
        if (!cloudProvider || !AIGatewayService.isProviderAllowed(cloudProvider.name, cloudProvider.modelName)) continue;
        const key = `${cloudProvider.name}:${cloudProvider.modelName}`;
        triedKeys.add(key);
        try {
          console.log(`[AI Execution] [${workflowName}] Routing to ENV cloud provider: '${cloudProvider.name}' (model: ${cloudProvider.modelName})...`);
          const result = await tryProvider(cloudProvider);
          const durationMs = Date.now() - startTime;
          console.log(`[AI Execution] [${workflowName}] Handled by ENV cloud provider: '${cloudProvider.name}' (model: ${cloudProvider.modelName}, latency: ${durationMs}ms).`);
          return { result, providerName: cloudProvider.name, modelName: cloudProvider.modelName, usedFallback: true, failures };
        } catch (cloudErr: any) {
          failures.push({ provider: key, error: cloudErr?.message || 'failed' });
          console.warn(`[AI Execution] [${workflowName}] ENV cloud provider '${cloudProvider.name}' failed (${cloudErr.message}).`);
        }
      }
    }

    console.warn(`[AI Execution] [${workflowName}] All AI providers failed or unconfigured.`);
    return { result: null, usedFallback: true, failures };
  }

  /**
   * Resilient execution runner with primary-to-fallback multi-tier execution.
   * If primary provider throws (e.g. timeout, quota, network error), tries fallback provider.
   * Logs exactly which provider handled the request and measures execution latency.
   * Returns null if all providers fail.
   */
  static async executeWithFallback<T>(
    task: (provider: IAIProvider) => Promise<T>,
    workflowName: string = 'AI Workflow',
    allowEnvironmentFallback = true
  ): Promise<T | null> {
    const out = await this.executeWithProviderDetails(task, workflowName, allowEnvironmentFallback);
    return out.result;
  }

  /**
   * Observability check of all configured AI providers for Super Admin dashboard.
   */
  static async checkAllProvidersHealth(): Promise<{
    primary: AIProviderHealth | null;
    fallback: AIProviderHealth | null;
    ollamaLocalDetected: boolean;
  }> {
    const [primary, fallback] = await Promise.all([
      this.getProvider(),
      this.getFallbackProvider(),
    ]);

    const primaryHealth = primary?.checkHealth ? await primary.checkHealth() : null;
    const fallbackHealth = fallback?.checkHealth ? await fallback.checkHealth() : null;

    // Probe local Ollama if not already primary or fallback
    let ollamaLocalDetected = false;
    try {
      const localOllama = new OllamaProvider('http://127.0.0.1:11434', 'qwen2.5:3b', { timeoutMs: 3000 });
      const localHealth = await localOllama.checkHealth();
      ollamaLocalDetected = localHealth.healthy;
    } catch {
      ollamaLocalDetected = false;
    }

    return {
      primary: primaryHealth,
      fallback: fallbackHealth,
      ollamaLocalDetected,
    };
  }
}
