/**
 * Multi-provider LLM router supporting Sarvam, Gemini, OpenAI, and DeepSeek.
 * Uses the active per-request AI config (BYOK DB -> guest header -> .env fallback).
 */
import type { ZodSchema } from 'zod';
import { PROVIDERS, type LlmProviderId } from '@/config/providers';
import { AppError } from '../errors';
import {
  callSarvamLlm,
  extractJsonFromText,
  type ChatMessage,
} from '../sarvam/llm';
import { getActiveAiConfig } from './resolve';

export type { ChatMessage };

export interface UnifiedCallLlmOptions<T> {
  messages: ChatMessage[];
  schema?: ZodSchema<T>;
  temperature?: number;
  maxTokens?: number;
  provider?: LlmProviderId;
  model?: string;
  apiKey?: string;
  signal?: AbortSignal;
  onPlanning?: () => void;
  onContentDelta?: (delta: string, fullContent: string) => void;
}

const DEFAULT_TIMEOUT_MS = 45_000;

function getOpenAiCompatibleEndpoint(provider: Exclude<LlmProviderId, 'sarvam'>): string {
  switch (provider) {
    case 'openai':
      return `${(process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '')}/chat/completions`;
    case 'deepseek':
      return `${(process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, '')}/chat/completions`;
    case 'gemini':
      return `${(process.env.GEMINI_OPENAI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/+$/, '')}/chat/completions`;
  }
}

async function callOpenAiCompatibleChat(params: {
  provider: Exclude<LlmProviderId, 'sarvam'>;
  model: string;
  apiKey: string;
  messages: ChatMessage[];
  temperature: number;
  maxTokens: number;
  jsonMode: boolean;
  stream: boolean;
  signal?: AbortSignal;
  onPlanning?: () => void;
  onContentDelta?: (delta: string, fullContent: string) => void;
}): Promise<string> {
  const endpoint = getOpenAiCompatibleEndpoint(params.provider);
  const providerLabel = PROVIDERS[params.provider].label;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();
  if (params.signal) {
    if (params.signal.aborted) {
      clearTimeout(timeoutId);
      throw new DOMException('Aborted', 'AbortError');
    }
    params.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const bodyPayload: Record<string, unknown> = {
    model: params.model,
    messages: params.messages,
    max_tokens: params.maxTokens,
    stream: params.stream,
  };

  // deepseek-reasoner does not accept temperature or response_format in some versions
  if (!(params.provider === 'deepseek' && params.model.includes('reasoner'))) {
    bodyPayload.temperature = params.temperature;
    if (params.jsonMode) {
      bodyPayload.response_format = { type: 'json_object' };
    }
  }

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(bodyPayload),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!res.ok) {
      let errorMsg = `${providerLabel} API returned HTTP ${res.status}`;
      try {
        const errJson = (await res.json()) as {
          message?: string;
          error?: { message?: string } | string;
        };
        if (typeof errJson?.message === 'string') errorMsg = errJson.message;
        else if (typeof errJson?.error === 'string') errorMsg = errJson.error;
        else if (errJson?.error && typeof errJson.error.message === 'string') {
          errorMsg = errJson.error.message;
        }
      } catch {
        // Ignore parse error
      }
      if (res.status === 401 || res.status === 403) {
        throw new AppError(
          'ACCESS_DENIED',
          `Authentication failed for ${providerLabel}: ${errorMsg}`,
        );
      }
      if (res.status === 429) {
        throw new AppError('RATE_LIMITED', `${providerLabel} rate limit reached: ${errorMsg}`);
      }
      throw new AppError('UPSTREAM_ERROR', `${providerLabel} error (${res.status}): ${errorMsg}`);
    }

    const contentType = res.headers.get('content-type') || '';
    if (!params.stream || contentType.includes('application/json') || !res.body) {
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
      };
      const content = json.choices?.[0]?.message?.content || '';
      if (content && params.onContentDelta) {
        params.onContentDelta(content, content);
      }
      if (!content.trim()) {
        throw new AppError('LLM_INVALID_OUTPUT', `${providerLabel} returned empty response.`);
      }
      return content;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullContent = '';
    let notifiedPlanning = false;

    try {
      while (true) {
        if (params.signal?.aborted) {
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
              choices?: Array<{
                delta?: {
                  content?: string;
                  reasoning_content?: string;
                  reasoning?: string;
                };
              }>;
            };
            const delta = parsed.choices?.[0]?.delta;
            if (!delta) continue;

            if ((delta.reasoning_content || delta.reasoning) && !notifiedPlanning) {
              notifiedPlanning = true;
              params.onPlanning?.();
            }

            if (typeof delta.content === 'string' && delta.content.length > 0) {
              fullContent += delta.content;
              params.onContentDelta?.(delta.content, fullContent);
            }
          } catch {
            // Skip malformed partial SSE lines
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (!fullContent.trim()) {
      throw new AppError('LLM_INVALID_OUTPUT', `${providerLabel} returned empty response.`);
    }

    return fullContent;
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    if (params.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    if (err instanceof AppError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new AppError('UPSTREAM_TIMEOUT', `${providerLabel} request timed out.`);
    }
    throw new AppError(
      'UPSTREAM_ERROR',
      `Network error communicating with ${providerLabel}: ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    params.signal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function callLlm<T = string>(options: UnifiedCallLlmOptions<T>): Promise<T> {
  const active = getActiveAiConfig().llm;
  const provider = options.provider || active.provider;
  const model = options.model || (provider === active.provider ? active.model : PROVIDERS[provider].defaultLlmModel || 'sarvam-105b-conversations');
  const apiKey = options.apiKey || (provider === active.provider ? active.apiKey : undefined);

  if (provider === 'sarvam') {
    return callSarvamLlm<T>({
      messages: options.messages,
      schema: options.schema,
      temperature: options.temperature,
      maxTokens: options.maxTokens,
      model,
      apiKey,
      signal: options.signal,
      onPlanning: options.onPlanning,
      onContentDelta: options.onContentDelta,
    });
  }

  const providerLabel = PROVIDERS[provider].label;
  if (!apiKey) {
    throw new AppError(
      'INTERNAL',
      `API key for ${providerLabel} is not configured. Add your ${providerLabel} API key in Settings or switch provider.`,
    );
  }

  const temperature = options.temperature ?? 0.2;
  const maxTokens = options.maxTokens ?? 4096;
  const shouldStream = Boolean(options.onPlanning || options.onContentDelta);

  const firstResponse = await callOpenAiCompatibleChat({
    provider,
    model,
    apiKey,
    messages: options.messages,
    temperature,
    maxTokens,
    jsonMode: Boolean(options.schema),
    stream: shouldStream,
    signal: options.signal,
    onPlanning: options.onPlanning,
    onContentDelta: options.onContentDelta,
  });

  if (!options.schema) {
    return firstResponse as unknown as T;
  }

  try {
    const parsed = extractJsonFromText(firstResponse);
    const valid = options.schema.safeParse(parsed);
    if (valid.success) {
      return valid.data;
    }

    const repairMessages: ChatMessage[] = [
      ...options.messages,
      { role: 'assistant', content: firstResponse },
      {
        role: 'user',
        content: `Your previous response did not adhere to the required JSON schema. Issues: ${valid.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}. Please return ONLY the corrected, raw JSON object matching the schema.`,
      },
    ];

    const secondResponse = await callOpenAiCompatibleChat({
      provider,
      model,
      apiKey,
      messages: repairMessages,
      temperature,
      maxTokens,
      jsonMode: true,
      stream: false,
      signal: options.signal,
    });
    const secondParsed = extractJsonFromText(secondResponse);
    const secondValid = options.schema.safeParse(secondParsed);
    if (secondValid.success) {
      return secondValid.data;
    }

    throw new AppError(
      'LLM_INVALID_OUTPUT',
      `${providerLabel} failed schema validation after repair: ${secondValid.error.message}`,
    );
  } catch (err: unknown) {
    if (err instanceof AppError) throw err;

    try {
      const repairMessages: ChatMessage[] = [
        ...options.messages,
        { role: 'assistant', content: firstResponse },
        {
          role: 'user',
          content: 'Your previous response was not valid JSON. Return ONLY a valid JSON object.',
        },
      ];
      const secondResponse = await callOpenAiCompatibleChat({
        provider,
        model,
        apiKey,
        messages: repairMessages,
        temperature,
        maxTokens,
        jsonMode: true,
        stream: false,
        signal: options.signal,
      });
      const secondParsed = extractJsonFromText(secondResponse);
      const secondValid = options.schema.safeParse(secondParsed);
      if (secondValid.success) {
        return secondValid.data;
      }
    } catch {
      // Fall through
    }

    throw new AppError(
      'LLM_INVALID_OUTPUT',
      `Failed to parse valid JSON from ${providerLabel}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
