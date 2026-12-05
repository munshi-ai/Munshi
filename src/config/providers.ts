/**
 * Canonical AI provider & model registry (Single Source of Truth).
 * Shared by both server routing/token-budgeting and client Settings UI.
 */

export type LlmProviderId = 'sarvam' | 'gemini' | 'openai' | 'deepseek';
export type VisionProviderId = 'sarvam' | 'gemini' | 'openai';
export type TranslateProviderId = 'sarvam' | 'google';
export type AnyProviderId = LlmProviderId | 'google';

export interface ModelDescriptor {
  id: string;
  label: string;
  contextWindow: number;
}

export interface ProviderDescriptor {
  id: AnyProviderId;
  label: string;
  keyPlaceholder: string;
  docsUrl: string;
  supportsLlm: boolean;
  supportsVision: boolean;
  supportsTranslate: boolean;
  defaultLlmModel?: string;
  defaultVisionModel?: string;
  llmModels: ModelDescriptor[];
  visionModels: ModelDescriptor[];
}

export const PROVIDERS: Record<AnyProviderId, ProviderDescriptor> = {
  sarvam: {
    id: 'sarvam',
    label: 'Sarvam AI',
    keyPlaceholder: 'sk_...',
    docsUrl: 'https://dashboard.sarvam.ai/',
    supportsLlm: true,
    supportsVision: true,
    supportsTranslate: true,
    defaultLlmModel: 'sarvam-105b-conversations',
    defaultVisionModel: 'sarvam-vision',
    llmModels: [
      { id: 'sarvam-105b-conversations', label: 'Sarvam 105B Conversations (32k)', contextWindow: 32_000 },
      { id: 'sarvam-105b', label: 'Sarvam 105B (128k)', contextWindow: 128_000 },
    ],
    visionModels: [
      { id: 'sarvam-vision', label: 'Sarvam Document AI', contextWindow: 32_000 },
    ],
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    keyPlaceholder: 'AIza...',
    docsUrl: 'https://aistudio.google.com/apikey',
    supportsLlm: true,
    supportsVision: true,
    supportsTranslate: false,
    defaultLlmModel: 'gemini-2.5-flash',
    defaultVisionModel: 'gemini-2.5-flash',
    llmModels: [
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (1M)', contextWindow: 1_000_000 },
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro (1M)', contextWindow: 1_000_000 },
      { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash (1M)', contextWindow: 1_000_000 },
    ],
    visionModels: [
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (PDF & Image)', contextWindow: 1_000_000 },
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro (PDF & Image)', contextWindow: 1_000_000 },
    ],
  },
  openai: {
    id: 'openai',
    label: 'OpenAI (ChatGPT)',
    keyPlaceholder: 'sk-proj-...',
    docsUrl: 'https://platform.openai.com/api-keys',
    supportsLlm: true,
    supportsVision: true,
    supportsTranslate: false,
    defaultLlmModel: 'gpt-4o-mini',
    defaultVisionModel: 'gpt-4o-mini',
    llmModels: [
      { id: 'gpt-4o-mini', label: 'GPT-4o mini (128k)', contextWindow: 128_000 },
      { id: 'gpt-4o', label: 'GPT-4o (128k)', contextWindow: 128_000 },
      { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini (1M)', contextWindow: 1_000_000 },
      { id: 'gpt-4.1', label: 'GPT-4.1 (1M)', contextWindow: 1_000_000 },
    ],
    visionModels: [
      { id: 'gpt-4o-mini', label: 'GPT-4o mini (PDF & Image)', contextWindow: 128_000 },
      { id: 'gpt-4o', label: 'GPT-4o (PDF & Image)', contextWindow: 128_000 },
    ],
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    keyPlaceholder: 'sk-...',
    docsUrl: 'https://platform.deepseek.com/api_keys',
    supportsLlm: true,
    supportsVision: false,
    supportsTranslate: false,
    defaultLlmModel: 'deepseek-chat',
    llmModels: [
      { id: 'deepseek-chat', label: 'DeepSeek Chat V3 (64k)', contextWindow: 64_000 },
      { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner R1 (64k)', contextWindow: 64_000 },
    ],
    visionModels: [],
  },
  google: {
    id: 'google',
    label: 'Google Cloud Translate',
    keyPlaceholder: 'AIza...',
    docsUrl: 'https://console.cloud.google.com/apis/credentials',
    supportsLlm: false,
    supportsVision: false,
    supportsTranslate: true,
    llmModels: [],
    visionModels: [],
  },
};

export const LLM_PROVIDER_IDS: LlmProviderId[] = ['sarvam', 'gemini', 'openai', 'deepseek'];
export const VISION_PROVIDER_IDS: VisionProviderId[] = ['sarvam', 'gemini', 'openai'];
export const TRANSLATE_PROVIDER_IDS: TranslateProviderId[] = ['sarvam', 'google'];
export const ALL_KEY_PROVIDER_IDS: AnyProviderId[] = ['sarvam', 'gemini', 'openai', 'deepseek', 'google'];

export const DEFAULT_AI_PREFERENCES = {
  llmProvider: 'sarvam' as LlmProviderId,
  llmModel: 'sarvam-105b-conversations',
  visionProvider: 'sarvam' as VisionProviderId,
  visionModel: 'sarvam-vision',
  translateProvider: 'sarvam' as TranslateProviderId,
};

const MODEL_CONTEXT_LOOKUP: Record<string, number> = Object.values(PROVIDERS)
  .flatMap((p) => [...p.llmModels, ...p.visionModels])
  .reduce<Record<string, number>>((acc, m) => {
    acc[m.id] = m.contextWindow;
    return acc;
  }, {});

export function getKnownModelContextWindow(model?: string): number {
  const resolved = (model || '').trim();
  if (resolved && MODEL_CONTEXT_LOOKUP[resolved]) {
    return MODEL_CONTEXT_LOOKUP[resolved];
  }
  if (resolved.startsWith('gemini-')) return 1_000_000;
  if (resolved.startsWith('gpt-4.1')) return 1_000_000;
  if (resolved.startsWith('gpt-4o')) return 128_000;
  if (resolved.startsWith('deepseek-')) return 64_000;
  return 32_000;
}
