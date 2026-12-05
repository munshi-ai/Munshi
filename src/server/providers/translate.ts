/**
 * Multi-provider translation router.
 * Primary: Sarvam Mayura (mayura:v1).
 * Optional: Google Cloud Translate v2 (0 LLM tokens).
 */
import type { Draft, DraftBlock } from '@/contracts';
import { AppError } from '../errors';
import {
  checkScriptMismatch,
  detectScriptLanguage,
  translateDraft as sarvamTranslateDraft,
  translateText as sarvamTranslateText,
} from '../sarvam/translate';
import { getActiveAiConfig } from './resolve';

export { checkScriptMismatch, detectScriptLanguage };

function toGoogleLangCode(bcp47: string): string {
  if (!bcp47 || bcp47 === 'auto') return '';
  const base = bcp47.split('-')[0]?.toLowerCase() || bcp47.toLowerCase();
  return base;
}

async function googleTranslateText(
  text: string,
  sourceLang: string,
  targetLang: string,
  apiKey: string,
  signal?: AbortSignal,
): Promise<string> {
  if (!text || !text.trim()) return text;

  const target = toGoogleLangCode(targetLang);
  const source = toGoogleLangCode(sourceLang);
  if (source && source === target) {
    const mismatch = checkScriptMismatch(text, targetLang);
    if (!mismatch.hasMismatch) return text;
  }

  const endpoint =
    process.env.GOOGLE_TRANSLATE_ENDPOINT ||
    'https://translation.googleapis.com/language/translate/v2';

  const body: Record<string, string> = {
    q: text,
    target,
    format: 'text',
  };
  if (source && source !== target) {
    body.source = source;
  }

  const res = await fetch(`${endpoint}?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    let message = `Google Translate returned HTTP ${res.status}`;
    try {
      const errJson = (await res.json()) as { error?: { message?: string } };
      if (errJson?.error?.message) message = errJson.error.message;
    } catch {
      // Ignore
    }
    if (res.status === 401 || res.status === 403) {
      throw new AppError('ACCESS_DENIED', `Google Translate authentication failed: ${message}`);
    }
    if (res.status === 429) {
      throw new AppError('RATE_LIMITED', `Google Translate rate limit reached: ${message}`);
    }
    throw new AppError('UPSTREAM_ERROR', `Google Translate error (${res.status}): ${message}`);
  }

  const data = (await res.json()) as {
    data?: { translations?: Array<{ translatedText?: string }> };
  };
  return data.data?.translations?.[0]?.translatedText || text;
}

export async function translateText(
  text: string,
  sourceLang: string,
  targetLang: string,
  signal?: AbortSignal,
): Promise<string> {
  const active = getActiveAiConfig().translate;
  if (active.provider === 'google') {
    if (!active.apiKey) {
      throw new AppError(
        'INTERNAL',
        'Google Translate API key is not configured. Add it in Settings or switch back to Sarvam.',
      );
    }
    return googleTranslateText(text, sourceLang, targetLang, active.apiKey, signal);
  }
  return sarvamTranslateText(text, sourceLang, targetLang, signal, active.apiKey);
}

export async function translateDraft(
  draft: Draft,
  targetLang: string,
  options?: {
    signal?: AbortSignal;
    onBlock?: (block: DraftBlock, index: number, total: number) => void;
  },
): Promise<Draft> {
  const active = getActiveAiConfig().translate;
  if (active.provider === 'google') {
    if (!active.apiKey) {
      throw new AppError(
        'INTERNAL',
        'Google Translate API key is not configured. Add it in Settings or switch back to Sarvam.',
      );
    }
    const apiKey = active.apiKey;
    return sarvamTranslateDraft(draft, targetLang, {
      ...options,
      textTranslator: (txt, src, tgt, sig) => googleTranslateText(txt, src, tgt, apiKey, sig),
    });
  }

  return sarvamTranslateDraft(draft, targetLang, {
    ...options,
    apiKey: active.apiKey,
  });
}
