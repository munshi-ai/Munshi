import type { AiProviderId } from '@/config/pricing';
import { getAiContext } from './context';
import { openAiLlmAdapter } from './providers/openai';
import { geminiLlmAdapter } from './providers/gemini';
import type { ByokCredentials, LlmProviderAdapter } from './types';

const CUSTOM_ADAPTERS = new Map<AiProviderId, LlmProviderAdapter>([
  ['openai', openAiLlmAdapter],
  ['gemini', geminiLlmAdapter],
]);

export function registerLlmProvider(adapter: LlmProviderAdapter): void {
  CUSTOM_ADAPTERS.set(adapter.id, adapter);
}

export function getRegisteredLlmAdapter(providerId: AiProviderId): LlmProviderAdapter | undefined {
  return CUSTOM_ADAPTERS.get(providerId);
}

export function resolveActiveAiProvider(): {
  provider: AiProviderId;
  byok?: ByokCredentials;
} {
  const ctx = getAiContext();
  if (ctx?.byok) {
    return {
      provider: ctx.byok.provider,
      byok: ctx.byok,
    };
  }
  const envProvider = (process.env.AI_PROVIDER || 'sarvam').trim().toLowerCase();
  if (envProvider === 'openai' || envProvider === 'gemini') {
    return { provider: envProvider };
  }
  return { provider: 'sarvam' };
}
