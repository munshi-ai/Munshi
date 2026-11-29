/**
 * Credit enforcement & Developer Unlimited Access verification.
 * Developer codes are verified exclusively via SHA-256 hashes + timingSafeEqual.
 */
import crypto from 'node:crypto';
import { getCreditCost, type CreditOperation } from '@/config/pricing';
import type { CreditStatusResponse } from '@/contracts';
import { AppError } from './errors';
import { getCreditsRepo, type ConsumeCreditsResult } from './db/credits';

/**
 * Built-in SHA-256 hash for the universal unlimited access code.
 * Additional or rotated hashes can be supplied via DEV_UNLIMITED_CODE_HASHES (comma-separated).
 */
const DEFAULT_DEV_CODE_HASHES = [
  '1202cb61578435424b445dd55aa33a9f269c043206ab1314f765dc1710097d6a',
];

export function hashAccessCode(code: string): string {
  return crypto.createHash('sha256').update(code.trim()).digest('hex');
}

function getAllowedDevCodeHashes(): string[] {
  const envHashes = (process.env.DEV_UNLIMITED_CODE_HASHES || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter((h) => /^[a-f0-9]{64}$/.test(h));

  return [...new Set([...DEFAULT_DEV_CODE_HASHES, ...envHashes])];
}

export function verifyDeveloperAccessCode(code: string): boolean {
  const trimmed = code.trim();
  if (!trimmed) return false;

  const candidateBuf = Buffer.from(hashAccessCode(trimmed), 'hex');
  const allowedHashes = getAllowedDevCodeHashes();

  for (const hexHash of allowedHashes) {
    const targetBuf = Buffer.from(hexHash, 'hex');
    if (
      candidateBuf.length === targetBuf.length &&
      crypto.timingSafeEqual(candidateBuf, targetBuf)
    ) {
      return true;
    }
  }

  return false;
}

export async function getUserCreditStatus(
  userId: string,
  userEmail: string,
): Promise<CreditStatusResponse> {
  return getCreditsRepo().getStatus(userId, userEmail);
}

export async function consumeUserCredits(
  userId: string,
  userEmail: string,
  operation: CreditOperation,
  units: number = 1,
): Promise<ConsumeCreditsResult> {
  return getCreditsRepo().consume(userId, userEmail, operation, units);
}

export async function refundUserCredits(
  userId: string,
  userEmail: string,
  operation: CreditOperation,
  units: number = 1,
): Promise<CreditStatusResponse> {
  return getCreditsRepo().refund(userId, userEmail, operation, units);
}

export async function requireAndConsumeCredits(
  userId: string,
  userEmail: string,
  operation: CreditOperation,
  units: number = 1,
): Promise<ConsumeCreditsResult> {
  const result = await consumeUserCredits(userId, userEmail, operation, units);
  if (!result.allowed) {
    const needed = getCreditCost(operation, units);
    throw new AppError(
      'CREDITS_EXHAUSTED',
      `Daily credits exhausted (${result.status.creditsRemaining}/${result.status.dailyLimit} remaining, ${needed} needed). Credits refill tomorrow (UTC), or enter your own API key in Credits & Settings to continue.`,
    );
  }
  return result;
}

export async function redeemDeveloperCode(
  userId: string,
  userEmail: string,
  code: string,
): Promise<CreditStatusResponse> {
  if (!verifyDeveloperAccessCode(code)) {
    throw new AppError('ACCESS_DENIED', 'Invalid developer access code.');
  }
  return getCreditsRepo().setUnlimited(userId, userEmail, true);
}

export async function revokeDeveloperUnlimited(
  userId: string,
  userEmail: string,
): Promise<CreditStatusResponse> {
  return getCreditsRepo().setUnlimited(userId, userEmail, false);
}
