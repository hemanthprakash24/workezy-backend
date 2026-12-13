import { captureUsage } from '../resumeTelemetry.js';
import { IAIProvider, AICompletionOptions, AIProviderHealth } from './aiProvider.js';

export interface OllamaProviderOptions {
  timeoutMs?: number;
  authToken?: string;
  maxRetries?: number;
}

export class OllamaProvider implements IAIProvider {
  name = 'ollama';
  modelName: string;
  private baseUrl: string;
  private timeoutMs: number;
  private authToken?: string;
  private maxRetries: number;

  // Performance & error metrics
  private metrics = {
    totalRequests: 0,
    failedRequests: 0,
    totalLatencyMs: 0,
    lastLatencyMs: 0,
  };

  constructor(
    baseUrl?: string,
    model: string = 'qwen2.5:3b',
    options?: OllamaProviderOptions
  ) {
    this.baseUrl = (baseUrl || process.env.OLLAMA_BASE_URL || 'http://localhost:11434').replace(/\/+$/, '');
    this.modelName = model || process.env.OLLAMA_MODEL || 'qwen2.5:3b';
    this.timeoutMs = options?.timeoutMs || Number(process.env.OLLAMA_TIMEOUT_MS) || 30000;
    this.authToken = options?.authToken || process.env.OLLAMA_AUTH_TOKEN;
    this.maxRetries = options?.maxRetries ?? 2;
  }

  /**
   * Health and connectivity check.
   * Probes Ollama /api/tags endpoint to verify daemon reachability and model availability.
   */
  async checkHealth(): Promise<AIProviderHealth> {
    const startTime = Date.now();
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 6000);

      const headers: Record<string, string> = {
        'Accept': 'application/json',
      };
      if (this.authToken) {
        headers['Authorization'] = `Bearer ${this.authToken}`;
      }

      const response = await fetch(`${this.baseUrl}/api/tags`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      const latencyMs = Date.now() - startTime;

      if (!response.ok) {
        return {
          healthy: false,
          provider: this.name,
          model: this.modelName,
          latencyMs,
          error: `Ollama HTTP ${response.status}: ${response.statusText}`,
        };
      }

      const data: any = await response.json();
      const availableModels: string[] = Array.isArray(data.models)
        ? data.models.map((m: any) => m.name || m.model).filter(Boolean)
        : [];

      const modelFound = availableModels.some(
        (m) => m === this.modelName || m.startsWith(`${this.modelName}:`) || this.modelName.startsWith(`${m}:`)
      );

      return {
        healthy: true,
        provider: this.name,
        model: this.modelName,
        latencyMs,
        availableModels,
        details: {
          baseUrl: this.sanitizeUrl(this.baseUrl),
          modelFound,
          totalAvailableModels: availableModels.length,
          modelWarning: !modelFound
            ? `Warning: Active model '${this.modelName}' is not loaded on this Ollama host. Available models: [${availableModels.join(', ')}].`
            : undefined,
        },
      };
    } catch (err: any) {
      const latencyMs = Date.now() - startTime;
      const isTimeout = err.name === 'AbortError' || err.message?.includes('aborted');
      return {
        healthy: false,
        provider: this.name,
        model: this.modelName,
        latencyMs,
        error: isTimeout
          ? `Ollama connectivity timed out after 6000ms at ${this.sanitizeUrl(this.baseUrl)}.`
          : `Ollama connection failed: ${err.message}`,
        details: {
          baseUrl: this.sanitizeUrl(this.baseUrl),
        },
      };
    }
  }

  /**
   * Execute raw prompt completion with timeout, retries, and JSON formatting.
   */
  async generateText(prompt: string, options?: AICompletionOptions): Promise<string> {
    const timeout = options?.timeoutMs || this.timeoutMs;
    let lastError: any = null;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      const startTime = Date.now();
      this.metrics.totalRequests++;

      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeout);

        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
        };
        if (this.authToken) {
          headers['Authorization'] = `Bearer ${this.authToken}`;
        }

        const payload: Record<string, any> = {
          model: this.modelName,
          prompt,
          stream: false,
          options: {
            temperature: options?.temperature ?? 0.1,
            num_predict: options?.maxTokens ?? (options?.jsonMode ? 600 : 1024),
            num_ctx: 2048,
          },
        };

        if (options?.jsonMode) {
          payload.format = 'json';
        }

        const response = await fetch(`${this.baseUrl}/api/generate`, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        clearTimeout(timeoutId);
        const latency = Date.now() - startTime;
        this.metrics.lastLatencyMs = latency;
        this.metrics.totalLatencyMs += latency;

        if (!response.ok) {
          const errText = await response.text().catch(() => '');
          throw new Error(`Ollama API error (${response.status} ${response.statusText}): ${errText}`);
        }

        const data: any = await response.json();
        captureUsage(data);
        return data.response || '';
      } catch (err: any) {
        lastError = err;
        this.metrics.failedRequests++;

        const isTimeout = err.name === 'AbortError' || err.message?.includes('aborted');
        const isNetwork = err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND' || isTimeout;

        // If timed out, not a network error, or last attempt, fail fast to fallback
        if (isTimeout || !isNetwork || attempt === this.maxRetries) {
          const errorMsg = isTimeout
            ? `Ollama request timed out after ${timeout}ms for model '${this.modelName}' at ${this.sanitizeUrl(this.baseUrl)}.`
            : `Ollama error on model '${this.modelName}': ${err.message}`;
          throw new Error(errorMsg);
        }

        // Wait with brief backoff before retry
        await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
      }
    }

    throw lastError || new Error(`Ollama inference failed for model '${this.modelName}'.`);
  }

  /**
   * Structured JSON extraction with Ollama json format enforcement and regex repair.
   */
  async generateJSON<T>(prompt: string, schemaDescription?: string, options?: AICompletionOptions): Promise<T> {
    const fullPrompt = `${prompt}\n\nIMPORTANT: Return strictly valid raw JSON matching this schema:\n${schemaDescription || ''}`;
    const rawText = await this.generateText(fullPrompt, {
      ...options,
      jsonMode: true,
      temperature: options?.temperature ?? 0.1,
    });

    try {
      return JSON.parse(rawText.trim()) as T;
    } catch {
      // 1. Regex extraction fallback for markdown wrapped or conversational output
      const jsonMatch = rawText.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
      if (jsonMatch) {
        try {
          return JSON.parse(jsonMatch[0]) as T;
        } catch {
          // Clean trailing commas if malformed
          const sanitized = jsonMatch[0]
            .replace(/,\s*([\]}])/g, '$1')
            .replace(/[\u0000-\u0019]+/g, '');
          try {
            return JSON.parse(sanitized) as T;
          } catch {}
        }
      }

      // 2. Truncated JSON repair (in case token limit cut off closing brackets)
      try {
        const repaired = this.repairTruncatedJSON(rawText);
        return JSON.parse(repaired) as T;
      } catch {}

      throw new Error(`Ollama model '${this.modelName}' failed to output valid JSON. Output preview: ${rawText.slice(0, 120)}...`);
    }
  }

  /**
   * Resiliently close dangling strings and unmatched braces/brackets for truncated JSON.
   */
  private repairTruncatedJSON(raw: string): string {
    let str = raw.trim();
    const startIdx = str.search(/[\{\[]/);
    if (startIdx === -1) return str;
    str = str.slice(startIdx);

    // Strip dangling property names or trailing commas
    str = str.replace(/,\s*"[^"]*"?\s*:?\s*[^,}\]]*$/, '');
    str = str.replace(/,\s*$/, '');

    let openBraces = 0;
    let openBrackets = 0;
    let inString = false;
    let escape = false;

    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === '\\') {
        escape = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (!inString) {
        if (ch === '{') openBraces++;
        else if (ch === '}') openBraces = Math.max(0, openBraces - 1);
        else if (ch === '[') openBrackets++;
        else if (ch === ']') openBrackets = Math.max(0, openBrackets - 1);
      }
    }

    if (inString) str += '"';
    while (openBrackets > 0) {
      str += ']';
      openBrackets--;
    }
    while (openBraces > 0) {
      str += '}';
      openBraces--;
    }
    return str;
  }

  /**
   * Telemetry metrics for Super Admin observability.
   */
  getMetrics() {
    const { totalRequests, failedRequests, totalLatencyMs, lastLatencyMs } = this.metrics;
    return {
      provider: this.name,
      model: this.modelName,
      baseUrl: this.sanitizeUrl(this.baseUrl),
      totalRequests,
      failedRequests,
      successRatePercent: totalRequests > 0 ? Math.round(((totalRequests - failedRequests) / totalRequests) * 100) : 100,
      avgLatencyMs: totalRequests > 0 ? Math.round(totalLatencyMs / totalRequests) : 0,
      lastLatencyMs,
    };
  }

  private sanitizeUrl(url: string): string {
    return url.replace(/\/\/([^:]+):([^@]+)@/, '//$1:***@');
  }
}
