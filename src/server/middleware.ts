/**
 * API middleware: Better Auth session verification, rate limiting, request ID, and validation.
 * Every /api route except /api/health and /api/auth/* uses this.
 */
import type { ZodSchema } from 'zod';
import type { AiProviderId, CreditOperation } from '@/config/pricing';
import { auth } from '@/lib/auth';
import { runWithAiContext } from './ai/context';
import type { ByokCredentials } from './ai/types';
import {
  refundUserCredits,
  requireAndConsumeCredits,
} from './credits';
import { AppError, errorResponse } from './errors';
import { log } from './logger';
import { checkRateLimit } from './rate-limit';

export function resolveRequestId(req: Request): string {
  return req.headers.get('x-request-id') || crypto.randomUUID();
}

function getClientIp(req: Request): string {
  return (
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    '127.0.0.1'
  );
}

export interface ApiSession {
  userId: string;
  userEmail: string;
}

export type SessionResolver = (req: Request) => Promise<ApiSession | null>;

let customSessionResolver: SessionResolver | null = null;

/**
 * Allows integration tests to inject deterministic user sessions without a live Postgres instance.
 */
export function setSessionResolverForTesting(resolver: SessionResolver | null): void {
  customSessionResolver = resolver;
}

async function resolveSession(req: Request): Promise<ApiSession> {
  if (customSessionResolver) {
    const testSession = await customSessionResolver(req);
    if (!testSession) {
      throw new AppError('ACCESS_DENIED', 'Please sign in to continue.');
    }
    return testSession;
  }

  const session = await auth.api.getSession({ headers: req.headers });
  if (!session?.user?.id) {
    throw new AppError('ACCESS_DENIED', 'Please sign in to continue.');
  }

  return {
    userId: session.user.id,
    userEmail: session.user.email,
  };
}

export interface ApiContext {
  requestId: string;
  ip: string;
  userId: string;
  userEmail: string;
  byok?: ByokCredentials;
}

function extractByokCredentials(req: Request): ByokCredentials | undefined {
  const apiKey = req.headers.get('x-ai-api-key')?.trim();
  if (!apiKey) return undefined;

  const rawProvider = (req.headers.get('x-ai-provider') || 'sarvam').trim().toLowerCase();
  if (rawProvider !== 'sarvam' && rawProvider !== 'openai' && rawProvider !== 'gemini') {
    throw new AppError('VALIDATION_FAILED', `Unsupported AI provider '${rawProvider}'.`);
  }

  const model = req.headers.get('x-ai-model')?.trim() || undefined;
  const baseUrl = req.headers.get('x-ai-base-url')?.trim() || undefined;
  if (baseUrl) {
    try {
      const parsed = new URL(baseUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Invalid protocol');
      }
    } catch {
      throw new AppError('VALIDATION_FAILED', 'Invalid custom AI base URL.');
    }
  }

  return {
    provider: rawProvider as AiProviderId,
    apiKey,
    model,
    baseUrl,
  };
}

/**
 * Charges credits for a FormData route (or any route with dynamic unit count)
 * unless the user supplied their own BYOK API key.
 * Returns a refund callback to invoke if the upstream operation fails.
 */
export async function chargeCreditsForRequest(
  ctx: ApiContext,
  operation: CreditOperation,
  units: number = 1,
): Promise<() => Promise<void>> {
  if (ctx.byok || units <= 0) {
    return async () => {};
  }
  await requireAndConsumeCredits(ctx.userId, ctx.userEmail, operation, units);
  return async () => {
    await refundUserCredits(ctx.userId, ctx.userEmail, operation, units);
  };
}

type RouteHandler<T = unknown> = (
  body: T,
  ctx: ApiContext,
  req: Request,
) => Promise<Response>;

/**
 * Wraps an API route handler with session verification, rate limiting,
 * credit pricing enforcement, BYOK routing context, request-id propagation,
 * body validation, error handling, and logging.
 */
export function apiHandler<T>(options: {
  schema?: ZodSchema<T>;
  handler: RouteHandler<T>;
  skipBodyParse?: boolean;
  creditCost?: {
    operation: CreditOperation;
    units?: number | ((body: T) => number);
  };
}) {
  return async (req: Request): Promise<Response> => {
    const startTime = Date.now();
    const requestId = resolveRequestId(req);
    const ip = getClientIp(req);
    const route = new URL(req.url).pathname;

    try {
      // 1. Authenticate session
      const session = await resolveSession(req);

      // 2. Rate limit per user
      const allowed = await checkRateLimit(session.userId);
      if (!allowed) {
        throw new AppError('RATE_LIMITED', 'Too many requests. Please try again later.');
      }

      // 3. Parse and validate body
      let body: T = undefined as T;
      if (options.schema && !options.skipBodyParse) {
        const raw = await req.json();
        const result = options.schema.safeParse(raw);
        if (!result.success) {
          const issues = result.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ');
          throw new AppError('VALIDATION_FAILED', `Invalid request: ${issues}`);
        }
        body = result.data;
      }

      // 4. Extract optional BYOK credentials & enforce credit pricing for server models
      const byok = extractByokCredentials(req);
      const apiCtx: ApiContext = {
        requestId,
        ip,
        userId: session.userId,
        userEmail: session.userEmail,
        byok,
      };

      let refund: (() => Promise<void>) | null = null;
      if (options.creditCost && !byok) {
        const units =
          typeof options.creditCost.units === 'function'
            ? options.creditCost.units(body)
            : (options.creditCost.units ?? 1);
        refund = await chargeCreditsForRequest(apiCtx, options.creditCost.operation, units);
      }

      // 5. Call handler inside AI execution context (refunding credits on failure)
      let response: Response;
      try {
        response = await runWithAiContext(
          { userId: session.userId, byok },
          () => options.handler(body, apiCtx, req),
        );
      } catch (handlerError) {
        if (refund) {
          await refund().catch(() => {});
        }
        throw handlerError;
      }

      // 5. Log (no personal content)
      log.info('request', {
        requestId,
        route,
        latencyMs: Date.now() - startTime,
        status: response.status,
      });

      return response;
    } catch (error) {
      const latencyMs = Date.now() - startTime;
      if (error instanceof AppError) {
        log.warn(error.message, { requestId, route, latencyMs, status: error.statusCode });
      } else {
        log.error(
          error instanceof Error ? error.message : 'Unknown error',
          {
            requestId,
            route,
            latencyMs,
            status: 500,
            error: error instanceof Error ? error.stack : undefined,
          },
        );
      }
      return errorResponse(error, requestId);
    }
  };
}

/**
 * Variant for FormData routes (STT, Vision).
 */
export function formDataHandler(
  handler: (formData: FormData, ctx: ApiContext, req: Request) => Promise<Response>,
) {
  return apiHandler<undefined>({
    skipBodyParse: true,
    handler: async (_body, ctx, req) => {
      const contentType = req.headers.get('content-type') || '';
      if (!contentType.includes('multipart/form-data')) {
        throw new AppError('VALIDATION_FAILED', 'Expected multipart/form-data.');
      }
      const formData = await req.formData();
      return handler(formData, ctx, req);
    },
  });
}
