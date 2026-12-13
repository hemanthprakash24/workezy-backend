import { IAIProvider, AIProviderHealth } from './aiProvider.js';
import mongoose from 'mongoose';
import { GeminiProvider } from './geminiProvider.js';
import { GroqProvider } from './groqProvider.js';
import { OllamaProvider } from './ollamaProvider.js';
import { OpenAIProvider } from './openaiProvider.js';
import { SystemSettings } from '../../models/SystemSettings.js';
import { isStrictEnvironment } from '../../config/secrets.js';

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
      const providerName = settings?.aiProvider || process.env.AI_PROVIDER || 'gemini';
      const modelName = settings?.activeAIModel;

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
      const fallbackName = settings?.aiFallbackProvider;
      if (!fallbackName || fallbackName === 'none') {
        return null;
      }

      const fallbackModel = settings?.aiFallbackModel;
      return this.createProvider(fallbackName, fallbackModel, {
        baseUrl: settings?.ollamaBaseUrl,
        timeoutMs: settings?.ollamaTimeoutMs,
      });
    } catch (err) {
      console.warn('[AIFactory] Error resolving fallback provider:', err);
      return null;
    }
  }

  /**
   * Resilient execution runner with primary-to-fallback multi-tier execution.
   * If primary provider throws (e.g. timeout, quota, network error), tries fallback provider.
   * Logs exactly which provider handled the request and measures execution latency.
   * Returns null if all providers fail, allowing caller to use deterministic rule-based fallback.
   */
  static async executeWithFallback<T>(
    task: (provider: IAIProvider) => Promise<T>,
    workflowName: string = 'AI Workflow',
    allowEnvironmentFallback = true
  ): Promise<T | null> {
    const triedKeys = new Set<string>();
    const primary = await this.getProvider();
    if (primary) {
      triedKeys.add(`${primary.name}:${primary.modelName}`);
      const startTime = Date.now();
      try {
        const result = await task(primary);
        const durationMs = Date.now() - startTime;
        console.log(`[AI Execution] [${workflowName}] Handled by PRIMARY provider: '${primary.name}' (model: ${primary.modelName}, latency: ${durationMs}ms).`);
        return result;
      } catch (primaryErr: any) {
        console.warn(`[AI Execution] [${workflowName}] Primary provider '${primary.name}' failed (${allowEnvironmentFallback ? primaryErr.message : 'request failed'}). Attempting fallback...`);
      }
    }

    const fallback = await this.getFallbackProvider();
    if (fallback) {
      triedKeys.add(`${fallback.name}:${fallback.modelName}`);
      const startTime = Date.now();
      try {
        console.log(`[AI Execution] [${workflowName}] Routing to FALLBACK provider: '${fallback.name}' (model: ${fallback.modelName})...`);
        const result = await task(fallback);
        const durationMs = Date.now() - startTime;
        console.log(`[AI Execution] [${workflowName}] Handled by FALLBACK provider: '${fallback.name}' (model: ${fallback.modelName}, latency: ${durationMs}ms).`);
        return result;
      } catch (fallbackErr: any) {
        console.warn(`[AI Execution] [${workflowName}] Fallback provider '${fallback.name}' also failed (${allowEnvironmentFallback ? fallbackErr.message : 'request failed'}).`);
      }
    }

    // Cloud safety net (non-test): if DB SystemSettings pointed to an unavailable local provider, try configured cloud APIs
    if (allowEnvironmentFallback && process.env.NODE_ENV !== 'test') {
      for (const cloudName of ['groq', 'gemini', 'openai'] as const) {
        if (Array.from(triedKeys).some((k) => k.startsWith(`${cloudName}:`))) continue;
        const cloudProvider = this.createProvider(cloudName);
        if (!cloudProvider) continue;
        triedKeys.add(`${cloudProvider.name}:${cloudProvider.modelName}`);
        const startTime = Date.now();
        try {
          console.log(`[AI Execution] [${workflowName}] Routing to ENV cloud provider: '${cloudProvider.name}' (model: ${cloudProvider.modelName})...`);
          const result = await task(cloudProvider);
          const durationMs = Date.now() - startTime;
          console.log(`[AI Execution] [${workflowName}] Handled by ENV cloud provider: '${cloudProvider.name}' (model: ${cloudProvider.modelName}, latency: ${durationMs}ms).`);
          return result;
        } catch (cloudErr: any) {
          console.warn(`[AI Execution] [${workflowName}] ENV cloud provider '${cloudProvider.name}' failed (${cloudErr.message}).`);
        }
      }
    }

    console.warn(`[AI Execution] [${workflowName}] All AI providers failed or unconfigured. Handled by Deterministic Rule Engine.`);
    return null;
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
