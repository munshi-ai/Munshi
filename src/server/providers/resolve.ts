/**
 * Per-request AI provider, model, and API key resolution.
 * Priority:
 *  1. Signed-in user's encrypted DB config (user_ai_configs)
 *  2. Request header `x-munshi-ai-config` (base64 JSON for guest BYOK)
 *  3. Server environment variables (.env)
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { z } from 'zod';
import {
  DEFAULT_AI_PREFERENCES,
  PROVIDERS,
  type AnyProviderId,
  type LlmProviderId,
  type TranslateProviderId,
  type VisionProviderId,
} from '@/config/providers';
import {
  AiApiKeyMapSchema,
  AiProviderPreferencesSchema,
  type AiProviderPreferences,
} from '@/contracts';
import { getConfiguredEnv } from '../env';
import { getUserAiConfig } from '../db/ai-settings';

export interface ResolvedProviderSlot<P extends AnyProviderId> {
  provider: P;
  model: string;
  apiKey?: string;
  isByok: boolean;
}

export interface ResolvedAiConfig {
  llm: ResolvedProviderSlot<LlmProviderId>;
  vision: ResolvedProviderSlot<VisionProviderId>;
  translate: {
    provider: TranslateProviderId;
    apiKey?: string;
    isByok: boolean;
  };
}

const GuestAiHeaderSchema = z.object({
  preferences: AiProviderPreferencesSchema.partial().optional(),
  keys: AiApiKeyMapSchema.optional(),
});

const aiContextStorage = new AsyncLocalStorage<ResolvedAiConfig>();

export function runWithAiConfig<T>(config: ResolvedAiConfig, fn: () => Promise<T>): Promise<T> {
  return aiContextStorage.run(config, fn);
}

export function getServerFallbackKey(provider: AnyProviderId): string | undefined {
  switch (provider) {
    case 'sarvam':
      return getConfiguredEnv('SARVAM_API_KEY');
    case 'gemini':
      return getConfiguredEnv('GEMINI_API_KEY');
    case 'openai':
      return getConfiguredEnv('OPENAI_API_KEY');
    case 'deepseek':
      return getConfiguredEnv('DEEPSEEK_API_KEY');
    case 'google':
      return getConfiguredEnv('GOOGLE_TRANSLATE_API_KEY') || getConfiguredEnv('GEMINI_API_KEY');
  }
}

export function getDefaultAiConfigFromEnv(): ResolvedAiConfig {
  const llmProvider = (getConfiguredEnv('DEFAULT_LLM_PROVIDER') as LlmProviderId) || DEFAULT_AI_PREFERENCES.llmProvider;
  const llmModel =
    (llmProvider === 'sarvam' ? getConfiguredEnv('SARVAM_MODEL') : undefined) ||
    PROVIDERS[llmProvider]?.defaultLlmModel ||
    DEFAULT_AI_PREFERENCES.llmModel;

  const visionProvider =
    (getConfiguredEnv('DEFAULT_VISION_PROVIDER') as VisionProviderId) || DEFAULT_AI_PREFERENCES.visionProvider;
  const visionModel =
    PROVIDERS[visionProvider]?.defaultVisionModel || DEFAULT_AI_PREFERENCES.visionModel;

  const translateProvider =
    (getConfiguredEnv('DEFAULT_TRANSLATE_PROVIDER') as TranslateProviderId) ||
    DEFAULT_AI_PREFERENCES.translateProvider;

  return {
    llm: {
      provider: llmProvider,
      model: llmModel,
      apiKey: getServerFallbackKey(llmProvider),
      isByok: false,
    },
    vision: {
      provider: visionProvider,
      model: visionModel,
      apiKey: getServerFallbackKey(visionProvider),
      isByok: false,
    },
    translate: {
      provider: translateProvider,
      apiKey: getServerFallbackKey(translateProvider),
      isByok: false,
    },
  };
}

export function getActiveAiConfig(): ResolvedAiConfig {
  return aiContextStorage.getStore() ?? getDefaultAiConfigFromEnv();
}

function parseGuestHeader(req: Request): z.infer<typeof GuestAiHeaderSchema> | null {
  const raw = req.headers.get('x-munshi-ai-config');
  if (!raw || !raw.trim()) return null;

  try {
    const trimmed = raw.trim();
    const jsonStr = trimmed.startsWith('{')
      ? trimmed
      : new TextDecoder().decode(
          Uint8Array.from(atob(trimmed), (c) => c.charCodeAt(0)),
        );
    const parsed = JSON.parse(jsonStr);
    const validated = GuestAiHeaderSchema.safeParse(parsed);
    return validated.success ? validated.data : null;
  } catch {
    return null;
  }
}

export async function resolveAiConfigForRequest(
  req: Request,
  userId?: string,
): Promise<ResolvedAiConfig> {
  const envDefault = getDefaultAiConfigFromEnv();
  const guest = parseGuestHeader(req);
  const dbConfig = userId ? await getUserAiConfig(userId) : null;

  const mergedPrefs: AiProviderPreferences = {
    llmProvider: envDefault.llm.provider,
    llmModel: envDefault.llm.model,
    visionProvider: envDefault.vision.provider,
    visionModel: envDefault.vision.model,
    translateProvider: envDefault.translate.provider,
    ...(guest?.preferences || {}),
    ...(dbConfig?.preferences || {}),
  };

  const resolveKey = (provider: AnyProviderId): { apiKey?: string; isByok: boolean } => {
    const dbKey = dbConfig?.keys?.[provider];
    if (dbKey && dbKey.trim()) {
      return { apiKey: dbKey.trim(), isByok: true };
    }
    const guestKey = guest?.keys?.[provider];
    if (guestKey && guestKey.trim()) {
      return { apiKey: guestKey.trim(), isByok: true };
    }
    return { apiKey: getServerFallbackKey(provider), isByok: false };
  };

  const llmKey = resolveKey(mergedPrefs.llmProvider);
  const visionKey = resolveKey(mergedPrefs.visionProvider);
  const translateKey = resolveKey(mergedPrefs.translateProvider);

  return {
    llm: {
      provider: mergedPrefs.llmProvider,
      model:
        mergedPrefs.llmModel ||
        PROVIDERS[mergedPrefs.llmProvider]?.defaultLlmModel ||
        DEFAULT_AI_PREFERENCES.llmModel,
      apiKey: llmKey.apiKey,
      isByok: llmKey.isByok,
    },
    vision: {
      provider: mergedPrefs.visionProvider,
      model:
        mergedPrefs.visionModel ||
        PROVIDERS[mergedPrefs.visionProvider]?.defaultVisionModel ||
        DEFAULT_AI_PREFERENCES.visionModel,
      apiKey: visionKey.apiKey,
      isByok: visionKey.isByok,
    },
    translate: {
      provider: mergedPrefs.translateProvider,
      apiKey: translateKey.apiKey,
      isByok: translateKey.isByok,
    },
  };
}
