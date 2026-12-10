import { z } from "zod";
import type { Env } from "../../context";
import { tenantDb, type Database } from "../../database";
import { tokenHash } from "../../security";

export const GLOBAL_AI_QUOTA_ORG = "__ai_global__";

export type AiQuotaLimits = {
  userPerMinute: number;
  userPerDay: number;
  orgPerDay: number;
  clinicPerDay: number;
  networkPerMinute: number;
  taskPerDay: number;
  appPerDay: number;
  userConcurrency: number;
  globalConcurrency: number;
  maxInputTokens: number;
  maxGeminiOutputTokens: number;
  maxGroqOutputTokens: number;
  appDailyTokens: number;
  projectDailyRequests: number;
  projectDailyTokens: number;
  groqOrgDailyRequests: number;
};

export const DEFAULT_AI_QUOTA_LIMITS: AiQuotaLimits = {
  userPerMinute: 2,
  userPerDay: 10,
  orgPerDay: 30,
  clinicPerDay: 20,
  networkPerMinute: 6,
  taskPerDay: 30,
  appPerDay: 50,
  userConcurrency: 1,
  globalConcurrency: 2,
  maxInputTokens: 2048,
  maxGeminiOutputTokens: 512,
  maxGroqOutputTokens: 128,
  appDailyTokens: 50 * (2048 + 512 + 128),
  projectDailyRequests: 50,
  projectDailyTokens: 50 * (2048 + 512 + 128),
  groqOrgDailyRequests: 50,
};

const quotaLimitsOverrideSchema = z.object({
  userPerMinute: z.number().int().min(1).max(100).optional(),
  userPerDay: z.number().int().min(1).max(500).optional(),
  orgPerDay: z.number().int().min(1).max(1000).optional(),
  clinicPerDay: z.number().int().min(1).max(500).optional(),
  networkPerMinute: z.number().int().min(1).max(200).optional(),
  taskPerDay: z.number().int().min(1).max(1000).optional(),
  appPerDay: z.number().int().min(1).max(2000).optional(),
  userConcurrency: z.number().int().min(1).max(20).optional(),
  globalConcurrency: z.number().int().min(1).max(50).optional(),
});

export function parseQuotaLimits(env: Pick<Env, "AI_QUOTA_LIMITS">): AiQuotaLimits {
  const raw = env.AI_QUOTA_LIMITS?.trim();
  if (!raw) return DEFAULT_AI_QUOTA_LIMITS;
  try {
    const parsed = quotaLimitsOverrideSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return DEFAULT_AI_QUOTA_LIMITS;
    return { ...DEFAULT_AI_QUOTA_LIMITS, ...parsed.data };
  } catch {
    return DEFAULT_AI_QUOTA_LIMITS;
  }
}

export type GeminiCredentialSelection = {
  slot: "1" | "2" | "3" | "4";
  apiKey: string;
  projectId: string;
};

export function resolveGeminiCredential(
  env: Pick<
    Env,
    | "AI_ACTIVE_GEMINI_SLOT"
    | "AI_GEMINI_PROJECT_ID"
    | "GEMINI_API_KEY"
    | "GEMINI_API_KEY_1"
    | "GEMINI_API_KEY_2"
    | "GEMINI_API_KEY_3"
    | "GEMINI_API_KEY_4"
  >,
): GeminiCredentialSelection | null {
  const rawSlot = (env.AI_ACTIVE_GEMINI_SLOT ?? "1").trim();
  if (
    rawSlot !== "1" &&
    rawSlot !== "2" &&
    rawSlot !== "3" &&
    rawSlot !== "4"
  ) {
    return null;
  }
  const slotMap: Record<"1" | "2" | "3" | "4", string | undefined> = {
    "1": env.GEMINI_API_KEY_1?.trim() || env.GEMINI_API_KEY?.trim(),
    "2": env.GEMINI_API_KEY_2?.trim(),
    "3": env.GEMINI_API_KEY_3?.trim(),
    "4": env.GEMINI_API_KEY_4?.trim(),
  };
  const apiKey = slotMap[rawSlot];
  if (!apiKey) return null;
  const projectId =
    env.AI_GEMINI_PROJECT_ID?.trim() || `gemini-slot-${rawSlot}`;
  return { slot: rawSlot, apiKey, projectId };
}

export function nextUtcMidnightIso(now: Date): string {
  return new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1,
      0,
      0,
      0,
      0,
    ),
  ).toISOString();
}

export function utcDayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

type CounterSpec = {
  orgId: string;
  rawKey: string;
  delta: number;
  max: number;
  windowEnd: string;
  label: string;
  isConcurrency?: boolean;
};

type AppliedCounter = {
  orgId: string;
  keyHash: string;
  delta: number;
  isConcurrency: boolean;
};

async function incrementCounter(
  db: Database,
  spec: CounterSpec,
  nowIso: string,
): Promise<{ ok: boolean; keyHash: string }> {
  const keyHash = await tokenHash(spec.rawKey);
  const row = await tenantDb({ db, orgId: spec.orgId })
    .statement(
      `INSERT INTO login_attempts (org_id, key_hash, attempts, window_end)
       VALUES (:org, ?, ?, ?)
       ON CONFLICT(org_id, key_hash) DO UPDATE SET
         attempts = CASE WHEN window_end <= ? THEN ? ELSE attempts + ? END,
         window_end = CASE WHEN window_end <= ? THEN excluded.window_end ELSE window_end END
       RETURNING attempts`,
      keyHash,
      spec.delta,
      spec.windowEnd,
      nowIso,
      spec.delta,
      spec.delta,
      nowIso,
    )
    .first<{ attempts: number }>();
  if (!row) {
    throw new Error(`Counter write failed for ${spec.label}`);
  }
  return { ok: row.attempts <= spec.max, keyHash };
}

async function rollbackCounters(
  db: Database,
  applied: readonly AppliedCounter[],
): Promise<void> {
  for (const item of [...applied].reverse()) {
    try {
      await tenantDb({ db, orgId: item.orgId })
        .statement(
          `UPDATE login_attempts
           SET attempts = MAX(0, attempts - ?)
           WHERE org_id = :org AND key_hash = ?`,
          item.delta,
          item.keyHash,
        )
        .run();
    } catch {
      // Best-effort rollback; expired windows self-heal.
    }
  }
}

export async function isCircuitBreakerOpen(
  db: Database,
  provider: "gemini" | "groq",
  now = new Date(),
): Promise<boolean> {
  const keyHash = await tokenHash(`ai-cb:${provider}`);
  const row = await tenantDb({ db, orgId: GLOBAL_AI_QUOTA_ORG })
    .statement(
      `SELECT attempts, window_end FROM login_attempts WHERE org_id = :org AND key_hash = ?`,
      keyHash,
    )
    .first<{ attempts: number; window_end: string }>();
  if (!row) return false;
  return row.attempts > 0 && row.window_end > now.toISOString();
}

export async function tripCircuitBreaker(
  db: Database,
  provider: "gemini" | "groq",
  retryAfterHeader?: string | null,
  now = new Date(),
): Promise<void> {
  const parsedSeconds = Number(retryAfterHeader ?? "");
  const cooldownMs =
    Number.isFinite(parsedSeconds) && parsedSeconds > 0
      ? Math.min(Math.max(parsedSeconds * 1000, 15_000), 300_000)
      : 60_000;
  const windowEnd = new Date(now.getTime() + cooldownMs).toISOString();
  const keyHash = await tokenHash(`ai-cb:${provider}`);
  await tenantDb({ db, orgId: GLOBAL_AI_QUOTA_ORG })
    .statement(
      `INSERT INTO login_attempts (org_id, key_hash, attempts, window_end)
       VALUES (:org, ?, 1, ?)
       ON CONFLICT(org_id, key_hash) DO UPDATE SET
         attempts = 1,
         window_end = excluded.window_end`,
      keyHash,
      windowEnd,
    )
    .run();
}

export type QuotaReservation = {
  allowed: true;
  reservedTokens: number;
  releaseConcurrency: () => Promise<void>;
  reconcileUnusedTokens?: (actualTokens: number) => Promise<void>;
} | {
  allowed: false;
  httpStatus: 429 | 503;
  reason: string;
  limitDimension: string;
};

export async function reserveAiQuota(params: {
  db: Database;
  env: Env;
  orgId: string;
  clinicId: string;
  userId: string;
  clientIp?: string;
  task: string;
  provider: "gemini" | "mock";
  model: string;
  projectId: string;
  groqOrgId?: string;
  limits?: Partial<AiQuotaLimits>;
  now?: Date;
}): Promise<QuotaReservation> {
  const { db, env } = params;
  if (env.AI_KILL_SWITCH === "true") {
    return {
      allowed: false,
      httpStatus: 503,
      reason: "AI Gateway emergency kill switch is active.",
      limitDimension: "kill_switch",
    };
  }

  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const day = utcDayKey(now);
  const minuteWindow = new Date(now.getTime() + 60_000).toISOString();
  const dayWindow = nextUtcMidnightIso(now);
  const inflightWindow = new Date(now.getTime() + 10_000).toISOString();
  const limits: AiQuotaLimits = {
    ...parseQuotaLimits(env),
    ...params.limits,
  };
  const worstCaseTokens =
    limits.maxInputTokens +
    limits.maxGeminiOutputTokens +
    limits.maxGroqOutputTokens;

  try {
    const [geminiOpen, groqOpen] = await Promise.all([
      isCircuitBreakerOpen(db, "gemini", now),
      isCircuitBreakerOpen(db, "groq", now),
    ]);
    if (geminiOpen || groqOpen) {
      return {
        allowed: false,
        httpStatus: 503,
        reason: "Provider cooldown circuit breaker is active.",
        limitDimension: geminiOpen ? "circuit_breaker_gemini" : "circuit_breaker_groq",
      };
    }

    const specs: CounterSpec[] = [
      {
        orgId: params.orgId,
        rawKey: `ai-inflight-user:${params.userId}`,
        delta: 1,
        max: limits.userConcurrency,
        windowEnd: inflightWindow,
        label: "user_concurrency",
        isConcurrency: true,
      },
      {
        orgId: GLOBAL_AI_QUOTA_ORG,
        rawKey: "ai-inflight-global",
        delta: 1,
        max: limits.globalConcurrency,
        windowEnd: inflightWindow,
        label: "global_concurrency",
        isConcurrency: true,
      },
      {
        orgId: params.orgId,
        rawKey: `ai-user-min:${params.userId}`,
        delta: 1,
        max: limits.userPerMinute,
        windowEnd: minuteWindow,
        label: "user_rpm",
      },
      {
        orgId: params.orgId,
        rawKey: `ai-user-day:${params.userId}:${day}`,
        delta: 1,
        max: limits.userPerDay,
        windowEnd: dayWindow,
        label: "user_daily",
      },
      {
        orgId: params.orgId,
        rawKey: `ai-org-day:${params.orgId}:${day}`,
        delta: 1,
        max: limits.orgPerDay,
        windowEnd: dayWindow,
        label: "org_daily",
      },
      {
        orgId: params.orgId,
        rawKey: `ai-clinic-day:${params.clinicId}:${day}`,
        delta: 1,
        max: limits.clinicPerDay,
        windowEnd: dayWindow,
        label: "clinic_daily",
      },
      {
        orgId: params.orgId,
        rawKey: `ai-task-day:${params.task}:${day}`,
        delta: 1,
        max: limits.taskPerDay,
        windowEnd: dayWindow,
        label: "task_daily",
      },
      {
        orgId: GLOBAL_AI_QUOTA_ORG,
        rawKey: `ai-app-day:${day}`,
        delta: 1,
        max: limits.appPerDay,
        windowEnd: dayWindow,
        label: "app_daily",
      },
      {
        orgId: GLOBAL_AI_QUOTA_ORG,
        rawKey: `ai-proj-req:${params.provider}:${params.model}:${params.projectId}:${day}`,
        delta: 1,
        max: limits.projectDailyRequests,
        windowEnd: dayWindow,
        label: "provider_project_daily",
      },
      {
        orgId: GLOBAL_AI_QUOTA_ORG,
        rawKey: `ai-groq-org:${params.groqOrgId ?? "default"}:${day}`,
        delta: 1,
        max: limits.groqOrgDailyRequests,
        windowEnd: dayWindow,
        label: "groq_org_daily",
      },
      {
        orgId: GLOBAL_AI_QUOTA_ORG,
        rawKey: `ai-app-tok:${day}`,
        delta: worstCaseTokens,
        max: limits.appDailyTokens,
        windowEnd: dayWindow,
        label: "app_daily_tokens",
      },
      {
        orgId: GLOBAL_AI_QUOTA_ORG,
        rawKey: `ai-proj-tok:${params.projectId}:${day}`,
        delta: worstCaseTokens,
        max: limits.projectDailyTokens,
        windowEnd: dayWindow,
        label: "project_daily_tokens",
      },
    ];

    if (params.clientIp?.trim()) {
      specs.push({
        orgId: params.orgId,
        rawKey: `ai-net-min:${params.clientIp.trim()}`,
        delta: 1,
        max: limits.networkPerMinute,
        windowEnd: minuteWindow,
        label: "network_rpm",
      });
    }

    const applied: AppliedCounter[] = [];
    for (const spec of specs) {
      let res: { ok: boolean; keyHash: string };
      try {
        res = await incrementCounter(db, spec, nowIso);
      } catch {
        await rollbackCounters(db, applied);
        return {
          allowed: false,
          httpStatus: 503,
          reason: "Quota storage unavailable; failing closed.",
          limitDimension: "quota_storage_error",
        };
      }
      applied.push({
        orgId: spec.orgId,
        keyHash: res.keyHash,
        delta: spec.delta,
        isConcurrency: Boolean(spec.isConcurrency),
      });
      if (!res.ok) {
        await rollbackCounters(db, applied);
        return {
          allowed: false,
          httpStatus: 429,
          reason: `AI quota exceeded (${spec.label}).`,
          limitDimension: spec.label,
        };
      }
    }

    const concurrencyApplied = applied.filter((a) => a.isConcurrency);
    let released = false;

    return {
      allowed: true,
      reservedTokens: worstCaseTokens,
      async releaseConcurrency() {
        if (released) return;
        released = true;
        await rollbackCounters(db, concurrencyApplied);
      },
    };
  } catch {
    return {
      allowed: false,
      httpStatus: 503,
      reason: "Quota enforcement failed closed.",
      limitDimension: "quota_storage_error",
    };
  }
}

export async function cleanupExpiredQuotaCounters(
  db: Database,
  orgId: string,
  now = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - 2 * 86_400_000).toISOString();
  const res = await tenantDb({ db, orgId })
    .statement(
      `DELETE FROM login_attempts WHERE org_id = :org AND window_end < ?`,
      cutoff,
    )
    .run();
  return res.meta.changes ?? 0;
}
