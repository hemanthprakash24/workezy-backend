export interface AICompletionOptions {
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  timeoutMs?: number;
}

export interface AIProviderHealth {
  healthy: boolean;
  provider: string;
  model: string;
  latencyMs?: number;
  error?: string;
  availableModels?: string[];
  details?: Record<string, any>;
}

export interface IAIProvider {
  name: string;
  modelName: string;
  generateText(prompt: string, options?: AICompletionOptions): Promise<string>;
  generateJSON<T>(prompt: string, schemaDescription?: string, options?: AICompletionOptions): Promise<T>;
  checkHealth?(): Promise<AIProviderHealth>;
}
