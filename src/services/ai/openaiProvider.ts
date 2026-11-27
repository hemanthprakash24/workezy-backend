import { IAIProvider, AICompletionOptions } from './aiProvider.js';

export class OpenAIProvider implements IAIProvider {
  name = 'openai';
  private apiKey: string;
  private model: string;

  constructor(apiKey?: string, model: string = 'gpt-4o-mini') {
    this.apiKey = apiKey || process.env.OPENAI_API_KEY || '';
    this.model = model;
  }

  async generateText(prompt: string, options?: AICompletionOptions): Promise<string> {
    if (!this.apiKey) {
      throw new Error('OpenAI API key is not configured.');
    }

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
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
      throw new Error(`OpenAI API error (${response.status}): ${err}`);
    }

    const data: any = await response.json();
    return data.choices?.[0]?.message?.content || '';
  }

  async generateJSON<T>(prompt: string, schemaDescription?: string): Promise<T> {
    const fullPrompt = `${prompt}\nRespond with raw JSON only:\n${schemaDescription || ''}`;
    const text = await this.generateText(fullPrompt, { jsonMode: true, temperature: 0.1 });
    const jsonMatch = text.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
    const clean = jsonMatch ? jsonMatch[0] : text.replace(/```json\n?|\n?```/g, '').trim();
    return JSON.parse(clean) as T;
  }
}
