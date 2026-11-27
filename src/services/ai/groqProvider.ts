import { IAIProvider, AICompletionOptions } from './aiProvider.js';

export class GroqProvider implements IAIProvider {
  name = 'groq';
  private apiKey: string;
  private model: string;

  constructor(apiKey?: string, model: string = 'llama-3.3-70b-versatile') {
    this.apiKey = apiKey || process.env.GROQ_API_KEY || '';
    this.model = model;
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
