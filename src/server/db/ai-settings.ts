/**
 * Server DB helpers for user AI provider preferences and encrypted BYOK keys.
 */
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { userAiConfigs } from '@/db/schema';
import { DEFAULT_AI_PREFERENCES, ALL_KEY_PROVIDER_IDS, type AnyProviderId } from '@/config/providers';
import type {
  AiApiKeyMap,
  AiKeyStatus,
  AiProviderPreferences,
  AiSettingsResponse,
  AiSettingsUpdateRequest,
} from '@/contracts';
import {
  decryptSecret,
  encryptSecret,
  maskApiKey,
  type EncryptedPayload,
} from '../providers/crypto';

export interface StoredUserAiConfig {
  preferences: AiProviderPreferences;
  keys: AiApiKeyMap;
}

function emptyKeyStatus(): Record<AnyProviderId, AiKeyStatus> {
  return {
    sarvam: { hasKey: false, maskedKey: null },
    gemini: { hasKey: false, maskedKey: null },
    openai: { hasKey: false, maskedKey: null },
    deepseek: { hasKey: false, maskedKey: null },
    google: { hasKey: false, maskedKey: null },
  };
}

export async function getUserAiConfig(userId: string): Promise<StoredUserAiConfig | null> {
  if (!process.env.DATABASE_URL) return null;

  try {
    const rows = await db
      .select()
      .from(userAiConfigs)
      .where(eq(userAiConfigs.userId, userId))
      .limit(1);

    const row = rows[0];
    if (!row) return null;

    const decryptedKeys: AiApiKeyMap = {};
    for (const providerId of ALL_KEY_PROVIDER_IDS) {
      const payload = row.encryptedKeysJson?.[providerId];
      if (payload) {
        try {
          decryptedKeys[providerId] = decryptSecret(payload);
        } catch {
          // Ignore corrupted/unreadable key entry rather than crashing the request
        }
      }
    }

    return {
      preferences: { ...DEFAULT_AI_PREFERENCES, ...row.preferencesJson },
      keys: decryptedKeys,
    };
  } catch {
    return null;
  }
}

export function buildAiSettingsResponse(config: StoredUserAiConfig | null): AiSettingsResponse {
  const preferences: AiProviderPreferences = config?.preferences
    ? { ...DEFAULT_AI_PREFERENCES, ...config.preferences }
    : { ...DEFAULT_AI_PREFERENCES };

  const keys = emptyKeyStatus();
  if (config?.keys) {
    for (const providerId of ALL_KEY_PROVIDER_IDS) {
      const plain = config.keys[providerId];
      if (plain && plain.trim()) {
        keys[providerId] = {
          hasKey: true,
          maskedKey: maskApiKey(plain),
        };
      }
    }
  }

  return { preferences, keys };
}

export async function upsertUserAiConfig(
  userId: string,
  input: AiSettingsUpdateRequest,
): Promise<AiSettingsResponse> {
  const existingRows = await db
    .select()
    .from(userAiConfigs)
    .where(eq(userAiConfigs.userId, userId))
    .limit(1);

  const existing = existingRows[0];
  const nextPrefs: AiProviderPreferences = {
    ...DEFAULT_AI_PREFERENCES,
    ...(existing?.preferencesJson || {}),
    ...(input.preferences || {}),
  };

  const nextEncrypted: Record<string, EncryptedPayload> = {
    ...(existing?.encryptedKeysJson || {}),
  };

  if (input.keys) {
    for (const providerId of ALL_KEY_PROVIDER_IDS) {
      const val = input.keys[providerId as AnyProviderId];
      if (val === undefined) continue;
      if (val === null || val.trim() === '') {
        delete nextEncrypted[providerId];
      } else {
        nextEncrypted[providerId] = encryptSecret(val.trim());
      }
    }
  }

  await db
    .insert(userAiConfigs)
    .values({
      userId,
      preferencesJson: nextPrefs,
      encryptedKeysJson: nextEncrypted,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: userAiConfigs.userId,
      set: {
        preferencesJson: nextPrefs,
        encryptedKeysJson: nextEncrypted,
        updatedAt: new Date(),
      },
    });

  const updated = await getUserAiConfig(userId);
  return buildAiSettingsResponse(updated);
}
