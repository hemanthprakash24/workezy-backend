import { IAIProvider, AICompletionOptions } from './aiProvider.js';

export class OllamaProvider implements IAIProvider {
  name = 'ollama';
  private baseUrl: string;
  private model: string;

  constructor(baseUrl?: string, model: string = 'llama3') {
    this.baseUrl = baseUrl || process.env.OLLAMA_BASE_URL || 'http://localhost:11434';
    this.model = model;
  }

  async generateText(prompt: string, options?: AICompletionOptions): Promise<string> {
    const response = await fetch(`${this.baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        prompt,
        stream: false,
        options: {
          temperature: options?.temperature ?? 0.2,
        },
      }),
    });

    if (!response.ok) {
      throw new Error(`Ollama API error: ${response.statusText}`);
    }

    const data: any = await response.json();
    return data.response || '';
  }

  async generateJSON<T>(prompt: string, schemaDescription?: string): Promise<T> {
    const fullPrompt = `${prompt}\nOutput valid JSON:\n${schemaDescription || ''}`;
    const text = await this.generateText(fullPrompt, { jsonMode: true });
    const jsonMatch = text.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
    const clean = jsonMatch ? jsonMatch[0] : text.replace(/```json\n?|\n?```/g, '').trim();
    return JSON.parse(clean) as T;
  }
}
