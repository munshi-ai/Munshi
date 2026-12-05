/**
 * User AI Provider & BYOK API key settings route.
 * GET: returns provider/model preferences + masked key status (never plaintext keys).
 * PUT: saves preferences and encrypts any newly supplied API keys in PostgreSQL.
 * POST: tests a provider connection with a minimal ping.
 */
import { apiHandler } from '@/server/middleware';
import {
  AiSettingsUpdateRequestSchema,
  AiTestConnectionRequestSchema,
} from '@/contracts';
import { PROVIDERS } from '@/config/providers';
import {
  buildAiSettingsResponse,
  getUserAiConfig,
  upsertUserAiConfig,
} from '@/server/db/ai-settings';
import { getServerFallbackKey } from '@/server/providers/resolve';
import { callLlm } from '@/server/providers/llm';
import { AppError } from '@/server/errors';

export const runtime = 'nodejs';

export const GET = apiHandler({
  handler: async (_body, ctx) => {
    const config = await getUserAiConfig(ctx.userId);
    return Response.json(buildAiSettingsResponse(config));
  },
});

export const PUT = apiHandler({
  schema: AiSettingsUpdateRequestSchema,
  handler: async (body, ctx) => {
    if (!process.env.DATABASE_URL) {
      throw new AppError(
        'INTERNAL',
        'Database is not configured; settings are saved locally in your browser.',
      );
    }
    const updated = await upsertUserAiConfig(ctx.userId, body);
    return Response.json(updated);
  },
});

export const POST = apiHandler({
  schema: AiTestConnectionRequestSchema,
  handler: async (body, ctx, req) => {
    const stored = await getUserAiConfig(ctx.userId);
    const resolvedKey =
      body.apiKey?.trim() ||
      stored?.keys?.[body.provider] ||
      getServerFallbackKey(body.provider);

    const providerLabel = PROVIDERS[body.provider].label;
    if (!resolvedKey) {
      return Response.json({
        ok: false,
        provider: body.provider,
        message: `No API key provided or saved for ${providerLabel}.`,
      });
    }

    try {
      if (body.provider === 'google') {
        const endpoint =
          process.env.GOOGLE_TRANSLATE_ENDPOINT ||
          'https://translation.googleapis.com/language/translate/v2';
        const res = await fetch(`${endpoint}?key=${encodeURIComponent(resolvedKey)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ q: 'Hello', source: 'en', target: 'hi', format: 'text' }),
          signal: req.signal,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return Response.json({
          ok: true,
          provider: body.provider,
          message: `${providerLabel} connection verified.`,
        });
      }

      const model =
        body.model ||
        PROVIDERS[body.provider].defaultLlmModel ||
        'sarvam-105b-conversations';

      await callLlm({
        provider: body.provider,
        model,
        apiKey: resolvedKey,
        messages: [{ role: 'user', content: 'Reply with OK.' }],
        maxTokens: 8,
        temperature: 0,
        signal: req.signal,
      });

      return Response.json({
        ok: true,
        provider: body.provider,
        message: `${providerLabel} (${model}) connection verified.`,
      });
    } catch (err: unknown) {
      return Response.json({
        ok: false,
        provider: body.provider,
        message: err instanceof Error ? err.message : `Failed to connect to ${providerLabel}.`,
      });
    }
  },
});
