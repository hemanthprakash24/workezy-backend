import { captureUsage } from '../resumeTelemetry.js';
import { IAIProvider, AICompletionOptions } from './aiProvider.js';

export class GroqProvider implements IAIProvider {
  name = 'groq';
  modelName: string;
  private apiKey: string;
  private model: string;

  constructor(apiKey?: string, model: string = process.env.GROQ_MODEL || 'openai/gpt-oss-20b') {
    this.apiKey = apiKey || process.env.GROQ_API_KEY || '';
    this.model = model;
    this.modelName = model;
  }

  async checkHealth(): Promise<any> {
    const startTime = Date.now();
    if (!this.apiKey) {
      return {
        healthy: false,
        provider: this.name,
        model: this.modelName,
        statusCategory: 'invalid_credentials',
        latencyMs: Date.now() - startTime,
        error: 'GROQ_API_KEY is not configured.',
      };
    }

    try {
      // Probe /openai/v1/models so health checks verify credentials + model availability with 0 LLM tokens consumed
      const response = await fetch('https://api.groq.com/openai/v1/models', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
        },
        signal: AbortSignal.timeout(10000),
      });

      const latencyMs = Date.now() - startTime;
      if (!response.ok) {
        let statusCategory = 'provider_unavailable';
        let error = `Groq service temporarily unavailable (HTTP ${response.status}).`;
        if (response.status === 401 || response.status === 403) {
          statusCategory = 'invalid_credentials';
          error = `Invalid or unauthorized Groq API credentials (HTTP ${response.status}).`;
        } else if (response.status === 404) {
          statusCategory = 'invalid_model';
          error = `Groq model '${this.modelName}' was not found (HTTP 404).`;
        } else if (response.status === 429) {
          statusCategory = 'rate_limit_exceeded';
          error = 'Groq rate limit exceeded (HTTP 429).';
        }
        return {
          healthy: false,
          provider: this.name,
          model: this.modelName,
          statusCode: response.status,
          statusCategory,
          latencyMs,
          error,
        };
      }

      const data: any = await response.json();
      const models = Array.isArray(data?.data) ? data.data : [];
      const modelAvailable = models.some((m: any) => m?.id === this.modelName);
      if (!modelAvailable) {
        return {
          healthy: false,
          provider: this.name,
          model: this.modelName,
          statusCode: 404,
          statusCategory: 'invalid_model',
          latencyMs,
          error: `Configured model '${this.modelName}' is unavailable on this Groq account.`,
        };
      }

      return {
        healthy: true,
        provider: this.name,
        model: this.modelName,
        statusCategory: 'healthy',
        latencyMs,
      };
    } catch (err: any) {
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      return {
        healthy: false,
        provider: this.name,
        model: this.modelName,
        statusCategory: isTimeout ? 'timeout' : 'network_error',
        latencyMs: Date.now() - startTime,
        error: isTimeout
          ? 'Groq health check timed out.'
          : `Network failure reaching Groq API: ${err?.message || 'Unknown error'}`,
      };
    }
  }

  async generateText(prompt: string, options?: AICompletionOptions): Promise<string> {
    if (!this.apiKey) {
      throw new Error('Groq API key is not configured.');
    }

    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        messages: [{ role: 'user', content: prompt }],
        temperature: options?.temperature ?? 0.2,
        max_tokens: options?.maxTokens ?? (options?.jsonMode ? 8192 : 4096),
        ...(options?.jsonMode ? { response_format: { type: 'json_object' } } : {}),
        ...((options as any)?.reasoningEffort && this.model.includes('gpt-oss')
          ? { reasoning_effort: (options as any).reasoningEffort }
          : {}),
      }),
      signal: AbortSignal.timeout(30000),
    });

    if (!response.ok) {
      const err = await response.text();
      const retryAfter = Number(response.headers.get('retry-after') || 0);
      const errObj: any = new Error(`Groq API error (${response.status}): ${err}`);
      errObj.statusCode = response.status;
      if (retryAfter > 0) errObj.retryAfterSeconds = retryAfter;
      throw errObj;
    }

    const data: any = await response.json();
    captureUsage(data);
    (this as any).lastResponseMeta = {
      inputTokens: data?.usage?.prompt_tokens,
      outputTokens: data?.usage?.completion_tokens,
      reasoningTokens: data?.usage?.completion_tokens_details?.reasoning_tokens,
      remainingRequests: Number(response.headers.get('x-ratelimit-remaining-requests') ?? NaN),
      remainingTokens: Number(response.headers.get('x-ratelimit-remaining-tokens') ?? NaN),
    };
    const finishReason = data.choices?.[0]?.finish_reason;
    if (finishReason === 'length') {
      throw new Error(`Groq API response truncated (finish_reason=length) for model ${this.model}`);
    }
    return data.choices?.[0]?.message?.content || '';
  }

  async generateJSON<T>(prompt: string, schemaDescription?: string, options?: AICompletionOptions): Promise<T> {
    const fullPrompt = `${prompt}\n\nStrict requirement: Output pure JSON only without formatting wrappers.\n${schemaDescription || ''}`;
    const text = await this.generateText(fullPrompt, {
      jsonMode: true,
      temperature: options?.temperature ?? 0.1,
      maxTokens: options?.maxTokens ?? 8192,
      ...(options as any),
    });
    const clean = text.replace(/```json\n?|\n?```/g, '').trim();
    const jsonMatch = clean.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
    const toParse = jsonMatch ? jsonMatch[0] : clean;
    return JSON.parse(toParse) as T;
  }
}
