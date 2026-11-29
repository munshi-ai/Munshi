import type { AiProviderId } from '@/config/pricing';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ByokCredentials {
  provider: AiProviderId;
  apiKey: string;
  model?: string;
  baseUrl?: string;
}

export interface AiExecutionContext {
  userId: string;
  byok?: ByokCredentials;
}

export interface LlmCompletionRequest {
  messages: ChatMessage[];
  temperature: number;
  maxTokens: number;
  model?: string;
  signal?: AbortSignal;
  onPlanning?: () => void;
  onContentDelta?: (delta: string, fullContent: string) => void;
}

export interface LlmProviderAdapter {
  readonly id: AiProviderId;
  completeChat(req: LlmCompletionRequest, creds?: ByokCredentials): Promise<string>;
}
