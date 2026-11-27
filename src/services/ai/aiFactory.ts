import { IAIProvider } from './aiProvider.js';
import { GeminiProvider } from './geminiProvider.js';
import { GroqProvider } from './groqProvider.js';
import { OllamaProvider } from './ollamaProvider.js';
import { OpenAIProvider } from './openaiProvider.js';
import { SystemSettings } from '../../models/SystemSettings.js';

export class AIFactory {
  static async getProvider(): Promise<IAIProvider | null> {
    const settings = await SystemSettings.findOne().lean();
    const providerName = settings?.aiProvider || process.env.AI_PROVIDER || 'gemini';

    try {
      switch (providerName.toLowerCase()) {
        case 'gemini':
          if (process.env.GEMINI_API_KEY) {
            return new GeminiProvider(process.env.GEMINI_API_KEY, settings?.activeAIModel || 'gemini-1.5-flash');
          }
          break;
        case 'groq':
          if (process.env.GROQ_API_KEY) {
            return new GroqProvider(process.env.GROQ_API_KEY, settings?.activeAIModel || 'llama-3.3-70b-versatile');
          }
          break;
        case 'ollama':
          return new OllamaProvider(process.env.OLLAMA_BASE_URL, settings?.activeAIModel || 'llama3');
        case 'openai':
          if (process.env.OPENAI_API_KEY) {
            return new OpenAIProvider(process.env.OPENAI_API_KEY, settings?.activeAIModel || 'gpt-4o-mini');
          }
          break;
      }
    } catch (err) {
      console.warn(`[AIFactory] Error instantiating provider '${providerName}':`, err);
    }

    // Returns null if no external provider is configured or reachable, triggering deterministic rule-based fallback
    return null;
  }
}
