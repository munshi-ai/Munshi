/**
 * Typed Sarvam LLM wrapper with safety and schema validation.
 * - Delimited untrusted data
 * - JSON schema validation with 1 retry on malformed output
 * - Clean error mapping to LLM_INVALID_OUTPUT
 */
import type { ZodSchema } from 'zod';
import { sarvamFetch } from './client';
import { AppError } from '../errors';
import { getAiContext } from '../ai/context';
import { getRegisteredLlmAdapter, resolveActiveAiProvider } from '../ai/registry';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface SarvamChatCompletionResponse {
  id?: string;
  choices?: Array<{
    message?: {
      role: string;
      content: string;
    };
    finish_reason?: string;
  }>;
}

export interface CallLlmOptions<T> {
  messages: ChatMessage[];
  schema?: ZodSchema<T>;
  temperature?: number;
  maxTokens?: number;
  model?: string;
  signal?: AbortSignal;
  onPlanning?: () => void;
  onContentDelta?: (delta: string, fullContent: string) => void;
}

const SARVAM_BASE_URL = 'https://api.sarvam.ai';
const DEFAULT_MODEL = process.env.SARVAM_MODEL || 'sarvam-105b-conversations';

async function makeStreamingChatRequest(options: {
  model: string;
  messages: ChatMessage[];
  temperature: number;
  maxTokens: number;
  signal?: AbortSignal;
  onPlanning?: () => void;
  onContentDelta?: (delta: string, fullContent: string) => void;
}): Promise<string> {
  const aiCtx = getAiContext();
  const apiKey =
    aiCtx?.byok?.provider === 'sarvam' && aiCtx.byok.apiKey.trim()
      ? aiCtx.byok.apiKey.trim()
      : process.env.SARVAM_API_KEY;
  if (!apiKey) {
    throw new AppError(
      'INTERNAL',
      'Missing SARVAM_API_KEY environment variable.',
    );
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 45_000);
  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timeoutId);
      throw new DOMException('Aborted', 'AbortError');
    }
    options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(`${SARVAM_BASE_URL}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-subscription-key': apiKey,
      },
      body: JSON.stringify({
        model: options.model,
        messages: options.messages,
        temperature: options.temperature,
        max_tokens: options.maxTokens,
        stream: true,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!res.ok) {
      let errorMsg = `Sarvam API returned HTTP ${res.status}`;
      try {
        const errJson = await res.json();
        errorMsg = errJson?.message || errJson?.error?.message || errJson?.error || errorMsg;
      } catch {
        // ignore parse failure
      }
      if (res.status === 429) {
        throw new AppError('RATE_LIMITED', `Upstream rate limit reached: ${errorMsg}`);
      }
      throw new AppError('UPSTREAM_ERROR', `Sarvam error (${res.status}): ${errorMsg}`);
    }

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json') || !res.body) {
      const json = (await res.json()) as SarvamChatCompletionResponse & {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = json.choices?.[0]?.message?.content || '';
      if (content && options.onContentDelta) {
        options.onContentDelta(content, content);
      }
      if (!content.trim()) {
        throw new AppError('LLM_INVALID_OUTPUT', 'Sarvam LLM returned empty response choices.');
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
        if (options.signal?.aborted) {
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
              options.onPlanning?.();
            }

            if (typeof delta.content === 'string' && delta.content.length > 0) {
              fullContent += delta.content;
              options.onContentDelta?.(delta.content, fullContent);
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
      throw new AppError('LLM_INVALID_OUTPUT', 'Sarvam LLM returned empty response choices.');
    }

    return fullContent;
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    if (err instanceof AppError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new AppError('UPSTREAM_TIMEOUT', 'Sarvam API streaming request timed out');
    }
    throw new AppError(
      'UPSTREAM_ERROR',
      `Network error communicating with Sarvam: ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Extracts and parses JSON from text that might include markdown code fences (```json ... ```).
 */
export function extractJsonFromText(raw: string): unknown {
  const trimmed = raw.trim();
  // Strip code block fences if present
  const match = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  const jsonStr = match ? match[1].trim() : trimmed;
  return JSON.parse(jsonStr);
}

/**
 * Calls Sarvam LLM with schema validation and automatic 1-turn repair on schema failure.
 */
export async function callSarvamLlm<T = string>(
  options: CallLlmOptions<T>,
): Promise<T> {
  const {
    messages,
    schema,
    temperature = 0.2,
    maxTokens = 2048,
    model = DEFAULT_MODEL,
    signal,
    onPlanning,
    onContentDelta,
  } = options;

  const effectiveMaxTokens =
    model === 'sarvam-105b' ? Math.max(maxTokens, 4096) : maxTokens;

  async function makeRequest(msgs: ChatMessage[], streamCallbacks = false): Promise<string> {
    const active = resolveActiveAiProvider();
    if (active.provider !== 'sarvam') {
      const adapter = getRegisteredLlmAdapter(active.provider);
      if (!adapter) {
        throw new AppError('INTERNAL', `No LLM adapter registered for provider '${active.provider}'.`);
      }
      return adapter.completeChat(
        {
          messages: msgs,
          temperature,
          maxTokens: effectiveMaxTokens,
          model: active.byok?.model || model,
          signal,
          onPlanning: streamCallbacks ? onPlanning : undefined,
          onContentDelta: streamCallbacks ? onContentDelta : undefined,
        },
        active.byok,
      );
    }

    const effectiveModel = active.byok?.model?.trim() || model;

    if (streamCallbacks && (onPlanning || onContentDelta)) {
      return makeStreamingChatRequest({
        model: effectiveModel,
        messages: msgs,
        temperature,
        maxTokens: effectiveMaxTokens,
        signal,
        onPlanning,
        onContentDelta,
      });
    }

    const res = await sarvamFetch<SarvamChatCompletionResponse>(
      '/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: effectiveModel,
          messages: msgs,
          temperature,
          max_tokens: effectiveMaxTokens,
        }),
      },
      { timeoutMs: 40_000, signal },
    );

    const choice = res.choices?.[0];
    const content = choice?.message?.content;
    if (!content || !content.trim()) {
      if (choice?.finish_reason === 'length') {
        throw new AppError(
          'LLM_INVALID_OUTPUT',
          'Sarvam LLM exceeded token budget during reasoning.',
        );
      }
      throw new AppError(
        'LLM_INVALID_OUTPUT',
        'Sarvam LLM returned empty response choices.',
      );
    }
    return content;
  }

  // First attempt (with live streaming when callbacks are provided)
  const firstResponse = await makeRequest(messages, true);

  if (!schema) {
    return firstResponse as unknown as T;
  }

  // Try parsing JSON against schema
  try {
    const parsed = extractJsonFromText(firstResponse);
    const valid = schema.safeParse(parsed);
    if (valid.success) {
      return valid.data;
    }

    // Attempt repair once
    const repairMessages: ChatMessage[] = [
      ...messages,
      { role: 'assistant', content: firstResponse },
      {
        role: 'user',
        content: `Your previous response did not adhere to the required JSON schema. Issues: ${valid.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}. Please return ONLY the corrected, raw JSON object matching the schema.`,
      },
    ];

    const secondResponse = await makeRequest(repairMessages);
    const secondParsed = extractJsonFromText(secondResponse);
    const secondValid = schema.safeParse(secondParsed);

    if (secondValid.success) {
      return secondValid.data;
    }

    throw new AppError(
      'LLM_INVALID_OUTPUT',
      `LLM failed schema validation after repair attempt: ${secondValid.error.message}`,
    );
  } catch (err: unknown) {
    if (err instanceof AppError) throw err;

    // Retry repair if JSON parse failed initially
    try {
      const repairMessages: ChatMessage[] = [
        ...messages,
        { role: 'assistant', content: firstResponse },
        {
          role: 'user',
          content: `Your previous response was not valid JSON. Please return ONLY a valid, parseable JSON object with no conversational text.`,
        },
      ];
      const secondResponse = await makeRequest(repairMessages);
      const secondParsed = extractJsonFromText(secondResponse);
      const secondValid = schema.safeParse(secondParsed);
      if (secondValid.success) {
        return secondValid.data;
      }
    } catch {
      // Fall through to LLM_INVALID_OUTPUT
    }

    throw new AppError(
      'LLM_INVALID_OUTPUT',
      `Failed to parse valid JSON from LLM output: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
