import { IAIProvider, AICompletionOptions } from './aiProvider.js';

export class GeminiProvider implements IAIProvider {
  name = 'gemini';
  private apiKey: string;
  private model: string;

  constructor(apiKey?: string, model: string = 'gemini-1.5-flash') {
    this.apiKey = apiKey || process.env.GEMINI_API_KEY || '';
    this.model = model;
  }

  async generateText(prompt: string, options?: AICompletionOptions): Promise<string> {
    if (!this.apiKey) {
      throw new Error('Gemini API key is not configured.');
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent?key=${this.apiKey}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: options?.temperature ?? 0.2,
          maxOutputTokens: options?.maxTokens ?? 4096,
        },
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Gemini API error (${response.status}): ${errText}`);
    }

    const data: any = await response.json();
    return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }

  async generateJSON<T>(prompt: string, schemaDescription?: string): Promise<T> {
    const fullPrompt = `${prompt}\n\nIMPORTANT: Respond with ONLY a valid, raw JSON object matching the specification below. Do not wrap in markdown or backticks.\n${schemaDescription || ''}`;
    const text = await this.generateText(fullPrompt, { jsonMode: true, temperature: 0.1 });
    const cleanText = text.replace(/```json\n?|\n?```/g, '').trim();
    const jsonMatch = cleanText.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
    const toParse = jsonMatch ? jsonMatch[0] : cleanText;
    return JSON.parse(toParse) as T;
  }
}
