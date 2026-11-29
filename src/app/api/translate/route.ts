/**
 * Translation route.
 * Translates draft block by block, verifying identifier preservation and keeping disclaimer.
 */
import { apiHandler } from '@/server/middleware';
import { TranslateRequestSchema, type DraftEvent } from '@/contracts';
import { translateDraft } from '@/server/sarvam/translate';
import { createNdjsonStreamResponse } from '@/server/stream';

export const runtime = 'nodejs';
export const maxDuration = 60;

export const POST = apiHandler({
  schema: TranslateRequestSchema,
  creditCost: { operation: 'translate' },
  handler: async (body, ctx, req) => {
    const accept = req.headers.get('accept') || '';
    if (!accept.includes('application/x-ndjson')) {
      const translated = await translateDraft(body.draft, body.targetLang, {
        signal: req.signal,
      });
      return Response.json(translated);
    }

    return createNdjsonStreamResponse<DraftEvent>(ctx.requestId, req.signal, async (emit) => {
      const translated = await translateDraft(body.draft, body.targetLang, {
        signal: req.signal,
        onBlock: (block) => emit({ type: 'block', block }),
      });
      emit({ type: 'done', draft: translated });
    });
  },
});
