import { AI_PROVIDERS } from '@/config/pricing';
import { AppError } from '@/server/errors';
import type { ByokCredentials, ChatMessage, LlmCompletionRequest, LlmProviderAdapter } from '../types';

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

function resolveApiKey(creds?: ByokCredentials): string {
  const key = creds?.apiKey?.trim() || process.env.GEMINI_API_KEY?.trim();
  if (!key) {
    throw new AppError('VALIDATION_FAILED', 'Missing Gemini API key.');
  }
  return key;
}

function resolveModel(reqModel?: string, creds?: ByokCredentials): string {
  return (
    creds?.model?.trim() ||
    reqModel?.trim() ||
    process.env.GEMINI_MODEL?.trim() ||
    AI_PROVIDERS.gemini.defaultModel
  );
}

function toGeminiPayload(messages: ChatMessage[], temperature: number, maxTokens: number) {
  const systemParts = messages
    .filter((m) => m.role === 'system')
    .map((m) => ({ text: m.content }));

  const contents = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

  return {
    ...(systemParts.length > 0 ? { systemInstruction: { parts: systemParts } } : {}),
    contents,
    generationConfig: {
      temperature,
      maxOutputTokens: maxTokens,
    },
  };
}

export const geminiLlmAdapter: LlmProviderAdapter = {
  id: 'gemini',

  async completeChat(req: LlmCompletionRequest, creds?: ByokCredentials): Promise<string> {
    const apiKey = resolveApiKey(creds);
    const model = resolveModel(
      req.model && !req.model.startsWith('sarvam') ? req.model : undefined,
      creds,
    );
    const payload = toGeminiPayload(req.messages, req.temperature, req.maxTokens);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 45_000);
    const onExternalAbort = () => controller.abort();
    if (req.signal) {
      if (req.signal.aborted) {
        clearTimeout(timeoutId);
        throw new DOMException('Aborted', 'AbortError');
      }
      req.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const url = `${GEMINI_BASE_URL}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!res.ok) {
        let errorMsg = `Gemini API returned HTTP ${res.status}`;
        try {
          const errJson = await res.json();
          errorMsg = errJson?.error?.message || errorMsg;
        } catch {
          // ignore
        }
        if (res.status === 401 || res.status === 403) {
          throw new AppError('ACCESS_DENIED', `Invalid Gemini API key: ${errorMsg}`);
        }
        if (res.status === 429) {
          throw new AppError('RATE_LIMITED', `Gemini rate limit reached: ${errorMsg}`);
        }
        throw new AppError('UPSTREAM_ERROR', `Gemini error (${res.status}): ${errorMsg}`);
      }

      const json = (await res.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      };
      const text =
        json.candidates?.[0]?.content?.parts
          ?.map((p) => p.text || '')
          .join('') || '';

      if (!text.trim()) {
        throw new AppError('LLM_INVALID_OUTPUT', 'Gemini returned empty response.');
      }

      req.onContentDelta?.(text, text);
      return text;
    } catch (err: unknown) {
      clearTimeout(timeoutId);
      if (req.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (err instanceof AppError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new AppError('UPSTREAM_TIMEOUT', 'Gemini API request timed out');
      }
      throw new AppError(
        'UPSTREAM_ERROR',
        `Network error communicating with Gemini: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      req.signal?.removeEventListener('abort', onExternalAbort);
    }
  },
};
