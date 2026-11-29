import { apiHandler } from '@/server/middleware';
import { CreditsActionRequestSchema } from '@/contracts';
import {
  getUserCreditStatus,
  redeemDeveloperCode,
  revokeDeveloperUnlimited,
} from '@/server/credits';

export const runtime = 'nodejs';

export const GET = apiHandler({
  handler: async (_body, ctx) => {
    const status = await getUserCreditStatus(ctx.userId, ctx.userEmail);
    return Response.json(status);
  },
});

export const POST = apiHandler({
  schema: CreditsActionRequestSchema,
  handler: async (body, ctx) => {
    if (body.action === 'redeem_dev_code') {
      const status = await redeemDeveloperCode(ctx.userId, ctx.userEmail, body.code);
      return Response.json(status);
    }
    const status = await revokeDeveloperUnlimited(ctx.userId, ctx.userEmail);
    return Response.json(status);
  },
});
