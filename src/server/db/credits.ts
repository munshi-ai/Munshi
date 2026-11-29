import { eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { userCredits } from '@/db/schema';
import { DAILY_CREDIT_ALLOWANCE, getCreditCost, type CreditOperation } from '@/config/pricing';
import type { CreditStatusResponse, CreditUsageEntry } from '@/contracts';

const MAX_RECENT_USAGE = 30;

export function getUtcDateKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function getNextUtcMidnightIso(date: Date = new Date()): string {
  const next = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1, 0, 0, 0, 0));
  return next.toISOString();
}

export interface ConsumeCreditsResult {
  allowed: boolean;
  charged: number;
  status: CreditStatusResponse;
}

export interface CreditsRepository {
  getStatus(userId: string, userEmail: string, now?: Date): Promise<CreditStatusResponse>;
  consume(
    userId: string,
    userEmail: string,
    operation: CreditOperation,
    units?: number,
    now?: Date,
  ): Promise<ConsumeCreditsResult>;
  refund(
    userId: string,
    userEmail: string,
    operation: CreditOperation,
    units?: number,
    now?: Date,
  ): Promise<CreditStatusResponse>;
  setUnlimited(userId: string, userEmail: string, isUnlimited: boolean, now?: Date): Promise<CreditStatusResponse>;
}

function buildStatusResponse(params: {
  userId: string;
  userEmail: string;
  dailyLimit: number;
  creditsUsedToday: number;
  usageDate: string;
  isUnlimited: boolean;
  totalCreditsUsed: number;
  recentUsage: CreditUsageEntry[];
  now: Date;
}): CreditStatusResponse {
  const remaining = params.isUnlimited
    ? params.dailyLimit
    : Math.max(0, params.dailyLimit - params.creditsUsedToday);
  return {
    userId: params.userId,
    userEmail: params.userEmail,
    dailyLimit: params.dailyLimit,
    creditsUsedToday: params.creditsUsedToday,
    creditsRemaining: remaining,
    usageDate: params.usageDate,
    resetsAt: getNextUtcMidnightIso(params.now),
    isUnlimited: params.isUnlimited,
    totalCreditsUsed: params.totalCreditsUsed,
    recentUsage: params.recentUsage,
  };
}

export class InMemoryCreditsRepo implements CreditsRepository {
  private records = new Map<
    string,
    {
      dailyLimit: number;
      creditsUsedToday: number;
      usageDate: string;
      isUnlimited: boolean;
      totalCreditsUsed: number;
      recentUsage: CreditUsageEntry[];
    }
  >();

  private getOrCreate(userId: string, today: string) {
    let rec = this.records.get(userId);
    if (!rec) {
      rec = {
        dailyLimit: DAILY_CREDIT_ALLOWANCE,
        creditsUsedToday: 0,
        usageDate: today,
        isUnlimited: false,
        totalCreditsUsed: 0,
        recentUsage: [],
      };
      this.records.set(userId, rec);
    } else if (rec.usageDate !== today) {
      rec.creditsUsedToday = 0;
      rec.usageDate = today;
      rec.recentUsage = [];
    }
    return rec;
  }

  async getStatus(userId: string, userEmail: string, now: Date = new Date()): Promise<CreditStatusResponse> {
    const today = getUtcDateKey(now);
    const rec = this.getOrCreate(userId, today);
    return buildStatusResponse({
      userId,
      userEmail,
      ...rec,
      now,
    });
  }

  async consume(
    userId: string,
    userEmail: string,
    operation: CreditOperation,
    units: number = 1,
    now: Date = new Date(),
  ): Promise<ConsumeCreditsResult> {
    const today = getUtcDateKey(now);
    const rec = this.getOrCreate(userId, today);
    const cost = getCreditCost(operation, units);

    if (cost === 0 || rec.isUnlimited) {
      if (cost > 0) {
        rec.totalCreditsUsed += cost;
        rec.recentUsage = [
          {
            id: crypto.randomUUID(),
            operation,
            cost,
            units: Math.max(1, Math.floor(units)),
            timestamp: now.toISOString(),
          },
          ...rec.recentUsage,
        ].slice(0, MAX_RECENT_USAGE);
      }
      return {
        allowed: true,
        charged: rec.isUnlimited ? 0 : cost,
        status: buildStatusResponse({ userId, userEmail, ...rec, now }),
      };
    }

    if (rec.creditsUsedToday + cost > rec.dailyLimit) {
      return {
        allowed: false,
        charged: 0,
        status: buildStatusResponse({ userId, userEmail, ...rec, now }),
      };
    }

    rec.creditsUsedToday += cost;
    rec.totalCreditsUsed += cost;
    rec.recentUsage = [
      {
        id: crypto.randomUUID(),
        operation,
        cost,
        units: Math.max(1, Math.floor(units)),
        timestamp: now.toISOString(),
      },
      ...rec.recentUsage,
    ].slice(0, MAX_RECENT_USAGE);

    return {
      allowed: true,
      charged: cost,
      status: buildStatusResponse({ userId, userEmail, ...rec, now }),
    };
  }

  async refund(
    userId: string,
    userEmail: string,
    operation: CreditOperation,
    units: number = 1,
    now: Date = new Date(),
  ): Promise<CreditStatusResponse> {
    const today = getUtcDateKey(now);
    const rec = this.getOrCreate(userId, today);
    const cost = getCreditCost(operation, units);

    if (cost > 0 && !rec.isUnlimited) {
      rec.creditsUsedToday = Math.max(0, rec.creditsUsedToday - cost);
      rec.totalCreditsUsed = Math.max(0, rec.totalCreditsUsed - cost);
      const idx = rec.recentUsage.findIndex((u) => u.operation === operation && u.cost === cost);
      if (idx !== -1) {
        rec.recentUsage = [
          ...rec.recentUsage.slice(0, idx),
          ...rec.recentUsage.slice(idx + 1),
        ];
      }
    }

    return buildStatusResponse({ userId, userEmail, ...rec, now });
  }

  async setUnlimited(
    userId: string,
    userEmail: string,
    isUnlimited: boolean,
    now: Date = new Date(),
  ): Promise<CreditStatusResponse> {
    const today = getUtcDateKey(now);
    const rec = this.getOrCreate(userId, today);
    rec.isUnlimited = isUnlimited;
    return buildStatusResponse({ userId, userEmail, ...rec, now });
  }

  clear(): void {
    this.records.clear();
  }
}

let userCreditsTableEnsured = false;

async function ensureUserCreditsTable(): Promise<void> {
  if (userCreditsTableEnsured) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS user_credits (
      user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      daily_limit integer NOT NULL DEFAULT 30,
      credits_used_today integer NOT NULL DEFAULT 0,
      usage_date text NOT NULL,
      is_unlimited boolean NOT NULL DEFAULT false,
      total_credits_used integer NOT NULL DEFAULT 0,
      recent_usage_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  userCreditsTableEnsured = true;
}

const pgCreditsRepo: CreditsRepository = {
  async getStatus(userId, userEmail, now = new Date()) {
    await ensureUserCreditsTable();
    const today = getUtcDateKey(now);
    const [row] = await db
      .select()
      .from(userCredits)
      .where(eq(userCredits.userId, userId))
      .limit(1);

    if (!row) {
      return buildStatusResponse({
        userId,
        userEmail,
        dailyLimit: DAILY_CREDIT_ALLOWANCE,
        creditsUsedToday: 0,
        usageDate: today,
        isUnlimited: false,
        totalCreditsUsed: 0,
        recentUsage: [],
        now,
      });
    }

    const isNewDay = row.usageDate !== today;
    return buildStatusResponse({
      userId,
      userEmail,
      dailyLimit: row.dailyLimit,
      creditsUsedToday: isNewDay ? 0 : row.creditsUsedToday,
      usageDate: today,
      isUnlimited: row.isUnlimited,
      totalCreditsUsed: row.totalCreditsUsed,
      recentUsage: isNewDay ? [] : (Array.isArray(row.recentUsageJson) ? row.recentUsageJson : []),
      now,
    });
  },

  async consume(userId, userEmail, operation, units = 1, now = new Date()) {
    await ensureUserCreditsTable();
    const today = getUtcDateKey(now);
    const cost = getCreditCost(operation, units);

    return db.transaction(async (tx) => {
      await tx
        .insert(userCredits)
        .values({
          userId,
          dailyLimit: DAILY_CREDIT_ALLOWANCE,
          creditsUsedToday: 0,
          usageDate: today,
          isUnlimited: false,
          totalCreditsUsed: 0,
          recentUsageJson: [],
          updatedAt: now,
        })
        .onConflictDoNothing();

      const [row] = await tx
        .select()
        .from(userCredits)
        .where(eq(userCredits.userId, userId))
        .for('update')
        .limit(1);

      const dailyLimit = row?.dailyLimit ?? DAILY_CREDIT_ALLOWANCE;
      const isUnlimited = row?.isUnlimited ?? false;
      const isNewDay = !row || row.usageDate !== today;
      const currentUsed = isNewDay ? 0 : row.creditsUsedToday;
      const currentRecent = isNewDay
        ? []
        : Array.isArray(row.recentUsageJson)
          ? row.recentUsageJson
          : [];
      const currentTotal = row?.totalCreditsUsed ?? 0;

      if (!isUnlimited && cost > 0 && currentUsed + cost > dailyLimit) {
        if (isNewDay && row) {
          await tx
            .update(userCredits)
            .set({
              creditsUsedToday: 0,
              usageDate: today,
              recentUsageJson: [],
              updatedAt: now,
            })
            .where(eq(userCredits.userId, userId));
        }
        return {
          allowed: false,
          charged: 0,
          status: buildStatusResponse({
            userId,
            userEmail,
            dailyLimit,
            creditsUsedToday: currentUsed,
            usageDate: today,
            isUnlimited,
            totalCreditsUsed: currentTotal,
            recentUsage: currentRecent,
            now,
          }),
        };
      }

      const nextUsed = isUnlimited ? currentUsed : currentUsed + cost;
      const nextTotal = cost > 0 ? currentTotal + cost : currentTotal;
      const nextRecent: CreditUsageEntry[] =
        cost > 0
          ? [
              {
                id: crypto.randomUUID(),
                operation,
                cost,
                units: Math.max(1, Math.floor(units)),
                timestamp: now.toISOString(),
              },
              ...currentRecent,
            ].slice(0, MAX_RECENT_USAGE)
          : currentRecent;

      await tx
        .update(userCredits)
        .set({
          creditsUsedToday: nextUsed,
          usageDate: today,
          totalCreditsUsed: nextTotal,
          recentUsageJson: nextRecent,
          updatedAt: now,
        })
        .where(eq(userCredits.userId, userId));

      return {
        allowed: true,
        charged: isUnlimited ? 0 : cost,
        status: buildStatusResponse({
          userId,
          userEmail,
          dailyLimit,
          creditsUsedToday: nextUsed,
          usageDate: today,
          isUnlimited,
          totalCreditsUsed: nextTotal,
          recentUsage: nextRecent,
          now,
        }),
      };
    });
  },

  async refund(userId, userEmail, operation, units = 1, now = new Date()) {
    await ensureUserCreditsTable();
    const today = getUtcDateKey(now);
    const cost = getCreditCost(operation, units);

    return db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(userCredits)
        .where(eq(userCredits.userId, userId))
        .for('update')
        .limit(1);

      if (!row) {
        return buildStatusResponse({
          userId,
          userEmail,
          dailyLimit: DAILY_CREDIT_ALLOWANCE,
          creditsUsedToday: 0,
          usageDate: today,
          isUnlimited: false,
          totalCreditsUsed: 0,
          recentUsage: [],
          now,
        });
      }

      const isNewDay = row.usageDate !== today;
      const currentUsed = isNewDay ? 0 : row.creditsUsedToday;
      const currentRecent = isNewDay
        ? []
        : Array.isArray(row.recentUsageJson)
          ? row.recentUsageJson
          : [];

      let nextUsed = currentUsed;
      let nextTotal = row.totalCreditsUsed;
      let nextRecent = currentRecent;

      if (cost > 0 && !row.isUnlimited) {
        nextUsed = Math.max(0, currentUsed - cost);
        nextTotal = Math.max(0, row.totalCreditsUsed - cost);
        const idx = currentRecent.findIndex((u) => u.operation === operation && u.cost === cost);
        if (idx !== -1) {
          nextRecent = [
            ...currentRecent.slice(0, idx),
            ...currentRecent.slice(idx + 1),
          ];
        }

        await tx
          .update(userCredits)
          .set({
            creditsUsedToday: nextUsed,
            usageDate: today,
            totalCreditsUsed: nextTotal,
            recentUsageJson: nextRecent,
            updatedAt: now,
          })
          .where(eq(userCredits.userId, userId));
      }

      return buildStatusResponse({
        userId,
        userEmail,
        dailyLimit: row.dailyLimit,
        creditsUsedToday: nextUsed,
        usageDate: today,
        isUnlimited: row.isUnlimited,
        totalCreditsUsed: nextTotal,
        recentUsage: nextRecent,
        now,
      });
    });
  },

  async setUnlimited(userId, userEmail, isUnlimited, now = new Date()) {
    await ensureUserCreditsTable();
    const today = getUtcDateKey(now);

    return db.transaction(async (tx) => {
      await tx
        .insert(userCredits)
        .values({
          userId,
          dailyLimit: DAILY_CREDIT_ALLOWANCE,
          creditsUsedToday: 0,
          usageDate: today,
          isUnlimited,
          totalCreditsUsed: 0,
          recentUsageJson: [],
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: userCredits.userId,
          set: {
            isUnlimited,
            updatedAt: now,
          },
        });

      const [row] = await tx
        .select()
        .from(userCredits)
        .where(eq(userCredits.userId, userId))
        .limit(1);

      const isNewDay = !row || row.usageDate !== today;
      return buildStatusResponse({
        userId,
        userEmail,
        dailyLimit: row?.dailyLimit ?? DAILY_CREDIT_ALLOWANCE,
        creditsUsedToday: isNewDay ? 0 : row.creditsUsedToday,
        usageDate: today,
        isUnlimited: row?.isUnlimited ?? isUnlimited,
        totalCreditsUsed: row?.totalCreditsUsed ?? 0,
        recentUsage: isNewDay ? [] : (Array.isArray(row.recentUsageJson) ? row.recentUsageJson : []),
        now,
      });
    });
  },
};

let customCreditsRepo: CreditsRepository | null = null;
let fallbackMemoryRepo: InMemoryCreditsRepo | null = null;

export function setCreditsRepoForTesting(repo: CreditsRepository | null): void {
  customCreditsRepo = repo;
}

export function getCreditsRepo(): CreditsRepository {
  if (customCreditsRepo) return customCreditsRepo;
  if (!process.env.DATABASE_URL) {
    if (!fallbackMemoryRepo) {
      fallbackMemoryRepo = new InMemoryCreditsRepo();
    }
    return fallbackMemoryRepo;
  }
  return pgCreditsRepo;
}
