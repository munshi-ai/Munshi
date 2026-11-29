/**
 * Command routing route.
 * Classifies user intent and returns structured action payloads.
 */
import { apiHandler } from '@/server/middleware';
import { CommandRequestSchema } from '@/contracts';
import { routeCommand } from '@/server/command';

export const runtime = 'nodejs';
export const maxDuration = 30;

export const POST = apiHandler({
  schema: CommandRequestSchema,
  creditCost: { operation: 'command' },
  handler: async (body, _ctx, req) => {
    const result = await routeCommand(body, { signal: req.signal });
    return Response.json(result);
  },
});
