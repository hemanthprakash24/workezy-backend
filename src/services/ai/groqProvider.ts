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
    try {
      if (!this.apiKey) {
        return { healthy: false, provider: this.name, model: this.modelName, error: 'GROQ_API_KEY is not configured.' };
      }
      const test = await this.generateText('Ping', { maxTokens: 5, temperature: 0 });
      return { healthy: true, provider: this.name, model: this.modelName, latencyMs: Date.now() - startTime };
    } catch (err: any) {
      return { healthy: false, provider: this.name, model: this.modelName, latencyMs: Date.now() - startTime, error: err.message };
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
        max_tokens: options?.maxTokens ?? 4096,
      }),
    });

    if (!response.ok) {
      const err = await response.text();
      throw new Error(`Groq API error (${response.status}): ${err}`);
    }

    const data: any = await response.json();
    captureUsage(data);
    return data.choices?.[0]?.message?.content || '';
  }

  async generateJSON<T>(prompt: string, schemaDescription?: string): Promise<T> {
    const fullPrompt = `${prompt}\n\nStrict requirement: Output pure JSON only without formatting wrappers.\n${schemaDescription || ''}`;
    const text = await this.generateText(fullPrompt, { jsonMode: true, temperature: 0.1 });
    const clean = text.replace(/```json\n?|\n?```/g, '').trim();
    const jsonMatch = clean.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
    const toParse = jsonMatch ? jsonMatch[0] : clean;
    return JSON.parse(toParse) as T;
  }
}
