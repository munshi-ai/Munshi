/**
 * Draft generation and streaming route.
 * Streams DraftEvent objects over a ReadableStream in NDJSON format.
 */
import { apiHandler } from '@/server/middleware';
import { DraftRequestSchema, type DraftEvent } from '@/contracts';
import { streamGenerateDraft } from '@/server/draft';
import { createNdjsonStreamResponse } from '@/server/stream';

export const runtime = 'nodejs';
export const maxDuration = 60;

export const POST = apiHandler({
  schema: DraftRequestSchema,
  creditCost: { operation: 'draft' },
  handler: async (body, ctx, req) =>
    createNdjsonStreamResponse<DraftEvent>(ctx.requestId, req.signal, async (emit) => {
      await streamGenerateDraft(body, emit, req.signal);
    }),
});
