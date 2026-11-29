import { AI_PROVIDERS } from '@/config/pricing';
import { AppError } from '@/server/errors';
import type { ByokCredentials, LlmCompletionRequest, LlmProviderAdapter } from '../types';

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';

function resolveBaseUrl(creds?: ByokCredentials): string {
  const raw = creds?.baseUrl?.trim() || process.env.OPENAI_BASE_URL?.trim() || DEFAULT_OPENAI_BASE_URL;
  return raw.replace(/\/+$/, '');
}

function resolveApiKey(creds?: ByokCredentials): string {
  const key = creds?.apiKey?.trim() || process.env.OPENAI_API_KEY?.trim();
  if (!key) {
    throw new AppError('VALIDATION_FAILED', 'Missing OpenAI API key.');
  }
  return key;
}

function resolveModel(reqModel?: string, creds?: ByokCredentials): string {
  return (
    creds?.model?.trim() ||
    reqModel?.trim() ||
    process.env.OPENAI_MODEL?.trim() ||
    AI_PROVIDERS.openai.defaultModel
  );
}

export const openAiLlmAdapter: LlmProviderAdapter = {
  id: 'openai',

  async completeChat(req: LlmCompletionRequest, creds?: ByokCredentials): Promise<string> {
    const apiKey = resolveApiKey(creds);
    const baseUrl = resolveBaseUrl(creds);
    const model = resolveModel(
      req.model && !req.model.startsWith('sarvam') ? req.model : undefined,
      creds,
    );
    const useStream = Boolean(req.onPlanning || req.onContentDelta);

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
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: req.messages,
          temperature: req.temperature,
          max_tokens: req.maxTokens,
          stream: useStream,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!res.ok) {
        let errorMsg = `OpenAI-compatible API returned HTTP ${res.status}`;
        try {
          const errJson = await res.json();
          errorMsg = errJson?.error?.message || errJson?.message || errorMsg;
        } catch {
          // ignore
        }
        if (res.status === 401 || res.status === 403) {
          throw new AppError('ACCESS_DENIED', `Invalid API key: ${errorMsg}`);
        }
        if (res.status === 429) {
          throw new AppError('RATE_LIMITED', `Upstream rate limit reached: ${errorMsg}`);
        }
        throw new AppError('UPSTREAM_ERROR', `Provider error (${res.status}): ${errorMsg}`);
      }

      const contentType = res.headers.get('content-type') || '';
      if (!useStream || contentType.includes('application/json') || !res.body) {
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = json.choices?.[0]?.message?.content || '';
        if (!content.trim()) {
          throw new AppError('LLM_INVALID_OUTPUT', 'Provider returned empty response choices.');
        }
        if (req.onContentDelta) {
          req.onContentDelta(content, content);
        }
        return content;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullContent = '';

      try {
        while (true) {
          if (req.signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || line.startsWith(':')) continue;
            const payload = line.startsWith('data:') ? line.slice(5).trim() : line;
            if (!payload || payload === '[DONE]') continue;

            try {
              const parsed = JSON.parse(payload) as {
                choices?: Array<{ delta?: { content?: string } }>;
              };
              const deltaContent = parsed.choices?.[0]?.delta?.content;
              if (typeof deltaContent === 'string' && deltaContent.length > 0) {
                fullContent += deltaContent;
                req.onContentDelta?.(deltaContent, fullContent);
              }
            } catch {
              // ignore malformed partial SSE line
            }
          }
        }
      } finally {
        reader.releaseLock();
      }

      if (!fullContent.trim()) {
        throw new AppError('LLM_INVALID_OUTPUT', 'Provider returned empty streaming response.');
      }

      return fullContent;
    } catch (err: unknown) {
      clearTimeout(timeoutId);
      if (req.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (err instanceof AppError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new AppError('UPSTREAM_TIMEOUT', 'Provider API request timed out');
      }
      throw new AppError(
        'UPSTREAM_ERROR',
        `Network error communicating with provider: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      req.signal?.removeEventListener('abort', onExternalAbort);
    }
  },
};

export async function transcribeAudioWithOpenAi(
  audioBlob: Blob,
  lang: string,
  creds?: ByokCredentials,
): Promise<{ transcript: string }> {
  const apiKey = resolveApiKey(creds);
  const baseUrl = resolveBaseUrl(creds);

  const form = new FormData();
  form.append('file', audioBlob, 'audio.webm');
  form.append('model', 'whisper-1');
  if (lang && lang !== 'auto') {
    form.append('language', lang.split('-')[0]);
  }

  const res = await fetch(`${baseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });

  if (!res.ok) {
    throw new AppError('UPSTREAM_ERROR', `OpenAI STT error (${res.status})`);
  }
  const data = (await res.json()) as { text?: string };
  return { transcript: data.text || '' };
}

export async function synthesizeSpeechWithOpenAi(
  text: string,
  creds?: ByokCredentials,
): Promise<{ audios: string[] }> {
  const apiKey = resolveApiKey(creds);
  const baseUrl = resolveBaseUrl(creds);

  const res = await fetch(`${baseUrl}/audio/speech`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini-tts',
      input: text,
      voice: 'alloy',
      response_format: 'wav',
    }),
  });

  if (!res.ok) {
    throw new AppError('UPSTREAM_ERROR', `OpenAI TTS error (${res.status})`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return { audios: [btoa(binary)] };
}
