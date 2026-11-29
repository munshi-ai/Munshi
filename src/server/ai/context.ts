import { AsyncLocalStorage } from 'node:async_hooks';
import type { AiExecutionContext } from './types';

const aiContextStorage = new AsyncLocalStorage<AiExecutionContext>();

export function runWithAiContext<T>(
  ctx: AiExecutionContext,
  fn: () => T,
): T {
  return aiContextStorage.run(ctx, fn);
}

export function getAiContext(): AiExecutionContext | undefined {
  return aiContextStorage.getStore();
}
