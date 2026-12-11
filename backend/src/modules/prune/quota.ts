import { z } from "zod";
import type { Env } from "../../context";
import { type Database, tenantDb } from "../../database";
import { tokenHash } from "../../security";

export const GLOBAL_AI_QUOTA_ORG = "__ai_global__";
export function tenantAiQuotaOrg(orgId: string): string {
  return orgId.startsWith("__ai_tenant__:") ? orgId : `__ai_tenant__:${orgId}`;
}

export const AI_LEASE_TTL_MS = 30_000;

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
  // Separate Gemini Worker token budget components
  maxGeminiInputTokens: number;
  geminiSystemTokens: number;
  geminiSchemaTokens: number;
  maxGeminiOutputTokens: number;
  maxGeminiThinkingTokens: number;
  // Separate Groq Supervisor token budget components (openai/gpt-oss-20b, reasoning_effort: low)
  maxGroqInputTokens: number;
  groqSystemSchemaTokens: number;
  maxGroqOutputTokens: number;
  maxGroqReasoningTokens: number;
  // Provider-specific RPM / TPM / Daily limits
  geminiRpm: number;
  geminiTpm: number;
  projectDailyRequests: number;
  projectDailyTokens: number;
  groqRpm: number;
  groqTpm: number;
  groqOrgDailyRequests: number;
  groqOrgDailyTokens: number;
  appDailyTokens: number;
};

export const GEMINI_WORST_CASE_TOKENS =
  2048 + // maxGeminiInputTokens (prompt)
  512 + // geminiSystemTokens (system instruction + trusted delimiters)
  256 + // geminiSchemaTokens (responseJsonSchema & metadata)
  512 + // maxGeminiOutputTokens
  0; // maxGeminiThinkingTokens (thinkingConfig.thinkingBudget = 0 enforced)

export const GROQ_WORST_CASE_TOKENS =
  512 + // maxGroqInputTokens (sanitized output forwarded)
  384 + // groqSystemSchemaTokens (supervisor system prompt + strict json_schema overhead)
  256 + // maxGroqOutputTokens (visible JSON verdict)
  512; // maxGroqReasoningTokens (reasoning_effort: low budget inside max_completion_tokens=768)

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
  maxGeminiInputTokens: 2048,
  geminiSystemTokens: 512,
  geminiSchemaTokens: 256,
  maxGeminiOutputTokens: 512,
  maxGeminiThinkingTokens: 0,
  maxGroqInputTokens: 512,
  groqSystemSchemaTokens: 384,
  maxGroqOutputTokens: 256,
  maxGroqReasoningTokens: 512,
  geminiRpm: 10,
  geminiTpm: 35_000,
  projectDailyRequests: 50,
  projectDailyTokens: 50 * GEMINI_WORST_CASE_TOKENS,
  groqRpm: 10,
  // Provisional cap strictly below Groq's published 8,000 TPM free-tier ceiling for openai/gpt-oss-20b.
  groqTpm: 6_000,
  groqOrgDailyRequests: 50,
  groqOrgDailyTokens: 50 * GROQ_WORST_CASE_TOKENS,
  appDailyTokens: 50 * (GEMINI_WORST_CASE_TOKENS + GROQ_WORST_CASE_TOKENS),
};

export function computeWorstCaseTokenReservation(limits: AiQuotaLimits) {
  const geminiTokens =
    limits.maxGeminiInputTokens +
    limits.geminiSystemTokens +
    limits.geminiSchemaTokens +
    limits.maxGeminiOutputTokens +
    limits.maxGeminiThinkingTokens;
  const groqTokens =
    limits.maxGroqInputTokens +
    limits.groqSystemSchemaTokens +
    limits.maxGroqOutputTokens +
    limits.maxGroqReasoningTokens;
  return {
    geminiTokens,
    groqTokens,
    totalTokens: geminiTokens + groqTokens,
  };
}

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
  geminiRpm: z.number().int().min(1).max(500).optional(),
  geminiTpm: z.number().int().min(1024).max(500_000).optional(),
  groqRpm: z.number().int().min(1).max(500).optional(),
  groqTpm: z.number().int().min(1024).max(500_000).optional(),
  maxGeminiThinkingTokens: z.number().int().min(0).max(2048).optional(),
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

const pacificPartsFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function pacificParts(date: Date) {
  const parts = Object.fromEntries(
    pacificPartsFmt
      .formatToParts(date)
      .filter((p) => p.type !== "literal")
      .map((p) => [p.type, Number(p.value)]),
  ) as Record<string, number>;
  return {
    year: parts.year!,
    month: parts.month!,
    day: parts.day!,
    hour: parts.hour!,
    minute: parts.minute!,
    second: parts.second!,
  };
}

/** Google Gemini RPD resets at midnight Pacific Time (America/Los_Angeles). */
export function geminiPacificDayKey(now: Date): string {
  const p = pacificParts(now);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export function nextPacificMidnightIso(now: Date): string {
  const p = pacificParts(now);
  const currentDay = pacificParts(now);
  // Start near local Pacific midnight next calendar day, refine until hour === 0
  let candidate = new Date(
    now.getTime() + ((24 - p.hour) * 3600 - p.minute * 60 - p.second) * 1000,
  );
  candidate.setUTCMinutes(0, 0, 0);
  for (let i = 0; i < 4; i++) {
    const cp = pacificParts(candidate);
    if (cp.hour === 0 && (cp.day !== currentDay.day || cp.month !== currentDay.month)) {
      break;
    }
    const adjustHours = cp.hour === 23 ? 1 : cp.hour === 1 ? -1 : 24 - cp.hour;
    candidate = new Date(candidate.getTime() + adjustHours * 3600_000);
  }
  return candidate.toISOString();
}

type CounterSpec = {
  orgId: string;
  rawKey: string;
  delta: number;
  max: number;
  windowEnd: string;
  label: string;
};

type AppliedCounter = {
  orgId: string;
  keyHash: string;
  delta: number;
  windowEnd: string;
};

type AcquiredLease = {
  orgId: string;
  keyHash: string;
  leaseValue: string;
};

async function incrementCounter(
  db: Database,
  spec: CounterSpec,
  nowIso: string,
): Promise<{ ok: boolean; keyHash: string; windowEnd: string }> {
  const keyHash = await tokenHash(spec.rawKey);
  const row = await tenantDb({ db, orgId: spec.orgId })
    .statement(
      `INSERT INTO login_attempts (org_id, key_hash, attempts, window_end)
       VALUES (:org, ?, ?, ?)
       ON CONFLICT(org_id, key_hash) DO UPDATE SET
         attempts = CASE WHEN substr(window_end, 1, 24) <= ? THEN ? ELSE attempts + ? END,
         window_end = CASE WHEN substr(window_end, 1, 24) <= ? THEN excluded.window_end ELSE window_end END
       RETURNING attempts, window_end`,
      keyHash,
      spec.delta,
      spec.windowEnd,
      nowIso,
      spec.delta,
      spec.delta,
      nowIso,
    )
    .first<{ attempts: number; window_end: string }>();
  if (!row) {
    throw new Error(`Counter write failed for ${spec.label}`);
  }
  return { ok: row.attempts <= spec.max, keyHash, windowEnd: row.window_end };
}

/**
 * Exclusive slot lease lock in D1 (`window_end` embeds `<expiresIso>#<uuid>`).
 * Expiration uses a 30s TTL (>> max execution deadline), and release uses CAS on
 * the exact `window_end` token so stale/expired requests cannot unlock live slots.
 */
async function acquireSlotLease(
  db: Database,
  orgId: string,
  baseKey: string,
  maxSlots: number,
  expiresIso: string,
  nowIso: string,
): Promise<AcquiredLease | null> {
  const leaseValue = `${expiresIso}#${crypto.randomUUID()}`;
  for (let slot = 0; slot < maxSlots; slot++) {
    const keyHash = await tokenHash(`${baseKey}:slot:${slot}`);
    const row = await tenantDb({ db, orgId })
      .statement(
        `INSERT INTO login_attempts (org_id, key_hash, attempts, window_end)
         VALUES (:org, ?, 1, ?)
         ON CONFLICT(org_id, key_hash) DO UPDATE SET
           attempts = CASE WHEN substr(window_end, 1, 24) <= ? OR attempts = 0 THEN 1 ELSE attempts + 1 END,
           window_end = CASE WHEN substr(window_end, 1, 24) <= ? OR attempts = 0 THEN excluded.window_end ELSE window_end END
         RETURNING attempts, window_end`,
        keyHash,
        leaseValue,
        nowIso,
        nowIso,
      )
      .first<{ attempts: number; window_end: string }>();
    if (row && row.attempts === 1 && row.window_end === leaseValue) {
      return { orgId, keyHash, leaseValue };
    }
  }
  return null;
}

async function releaseSlotLease(db: Database, lease: AcquiredLease): Promise<void> {
  try {
    await tenantDb({ db, orgId: lease.orgId })
      .statement(
        `UPDATE login_attempts
         SET attempts = 0
         WHERE org_id = :org AND key_hash = ? AND window_end = ?`,
        lease.keyHash,
        lease.leaseValue,
      )
      .run();
  } catch {
    // Best-effort CAS release; TTL expiration remains bounded.
  }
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
           WHERE org_id = :org AND key_hash = ? AND window_end = ?`,
          item.delta,
          item.keyHash,
          item.windowEnd,
        )
        .run();
    } catch {
      // Best-effort window-guarded rollback.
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
  return row.attempts > 0 && row.window_end.slice(0, 24) > now.toISOString();
}

/**
 * Parse provider reset headers: numeric seconds (`Retry-After: 45`) or Groq
 * human-readable duration strings (`"7.66s"`, `"2m59.56s"`, `"1h5m0s"`).
 */
export function parseProviderResetDelayMs(headerValue?: string | null): number {
  const raw = headerValue?.trim();
  if (!raw) return 60_000;
  const numericSeconds = Number(raw);
  if (Number.isFinite(numericSeconds) && numericSeconds > 0) {
    return Math.min(Math.max(Math.round(numericSeconds * 1000), 15_000), 300_000);
  }
  const hMatch = /(\d+(?:\.\d+)?)h/i.exec(raw);
  const mMatch = /(\d+(?:\.\d+)?)m(?!s)/i.exec(raw);
  const sMatch = /(\d+(?:\.\d+)?)s/i.exec(raw);
  const totalMs =
    (hMatch ? Number(hMatch[1]) * 3_600_000 : 0) +
    (mMatch ? Number(mMatch[1]) * 60_000 : 0) +
    (sMatch ? Number(sMatch[1]) * 1_000 : 0);
  if (totalMs > 0) {
    return Math.min(Math.max(Math.round(totalMs), 15_000), 3_600_000);
  }
  return 60_000;
}

export async function tripCircuitBreaker(
  db: Database,
  provider: "gemini" | "groq",
  retryAfterOrResetHeader?: string | null,
  now = new Date(),
): Promise<void> {
  const cooldownMs = parseProviderResetDelayMs(retryAfterOrResetHeader);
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

export type QuotaReservation =
  | {
      allowed: true;
      reservedTokens: number;
      geminiReservedTokens: number;
      groqReservedTokens: number;
      leaseExpiresAtMs: number;
      releaseConcurrency: () => Promise<void>;
    }
  | {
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
  const utcDay = utcDayKey(now);
  const pacificDay = geminiPacificDayKey(now);
  const minuteWindow = new Date(now.getTime() + 60_000).toISOString();
  const utcDayWindow = nextUtcMidnightIso(now);
  const pacificDayWindow = nextPacificMidnightIso(now);
  const leaseExpiresAtMs = now.getTime() + AI_LEASE_TTL_MS;
  const leaseWindow = new Date(leaseExpiresAtMs).toISOString();
  const tenantQuotaOrg = tenantAiQuotaOrg(params.orgId);

  const limits: AiQuotaLimits = {
    ...parseQuotaLimits(env),
    ...params.limits,
  };
  const tokens = computeWorstCaseTokenReservation(limits);

  const acquiredLeases: AcquiredLease[] = [];
  const applied: AppliedCounter[] = [];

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

    // 1. Acquire exclusive concurrency slot leases first
    const userLease = await acquireSlotLease(
      db,
      tenantQuotaOrg,
      `ai-lease-v2:user:${params.userId}`,
      limits.userConcurrency,
      leaseWindow,
      nowIso,
    );
    if (!userLease) {
      return {
        allowed: false,
        httpStatus: 429,
        reason: "AI concurrency exceeded (user_concurrency).",
        limitDimension: "user_concurrency",
      };
    }
    acquiredLeases.push(userLease);

    const globalLease = await acquireSlotLease(
      db,
      GLOBAL_AI_QUOTA_ORG,
      "ai-lease-v2:global",
      limits.globalConcurrency,
      leaseWindow,
      nowIso,
    );
    if (!globalLease) {
      for (const l of acquiredLeases) await releaseSlotLease(db, l);
      return {
        allowed: false,
        httpStatus: 429,
        reason: "AI concurrency exceeded (global_concurrency).",
        limitDimension: "global_concurrency",
      };
    }
    acquiredLeases.push(globalLease);

    // 2. Reserve provider-specific & tenant/app request and token budgets atomically
    const specs: CounterSpec[] = [
      {
        orgId: tenantQuotaOrg,
        rawKey: `ai-v2:user-min:${params.userId}`,
        delta: 1,
        max: limits.userPerMinute,
        windowEnd: minuteWindow,
        label: "user_rpm",
      },
      {
        orgId: tenantQuotaOrg,
        rawKey: `ai-v2:user-day:${params.userId}:${utcDay}`,
        delta: 1,
        max: limits.userPerDay,
        windowEnd: utcDayWindow,
        label: "user_daily",
      },
      {
        orgId: tenantQuotaOrg,
        rawKey: `ai-v2:org-day:${params.orgId}:${utcDay}`,
        delta: 1,
        max: limits.orgPerDay,
        windowEnd: utcDayWindow,
        label: "org_daily",
      },
      {
        orgId: tenantQuotaOrg,
        rawKey: `ai-v2:clinic-day:${params.clinicId}:${utcDay}`,
        delta: 1,
        max: limits.clinicPerDay,
        windowEnd: utcDayWindow,
        label: "clinic_daily",
      },
      {
        orgId: tenantQuotaOrg,
        rawKey: `ai-v2:task-day:${params.task}:${utcDay}`,
        delta: 1,
        max: limits.taskPerDay,
        windowEnd: utcDayWindow,
        label: "task_daily",
      },
      {
        orgId: GLOBAL_AI_QUOTA_ORG,
        rawKey: `ai-v2:app-day:${utcDay}`,
        delta: 1,
        max: limits.appPerDay,
        windowEnd: utcDayWindow,
        label: "app_daily",
      },
      {
        orgId: GLOBAL_AI_QUOTA_ORG,
        rawKey: `ai-v2:app-tok:${utcDay}`,
        delta: tokens.totalTokens,
        max: limits.appDailyTokens,
        windowEnd: utcDayWindow,
        label: "app_daily_tokens",
      },
      // Gemini Developer API counters (Pacific Time RPD reset + RPM/TPM)
      {
        orgId: GLOBAL_AI_QUOTA_ORG,
        rawKey: `ai-v2:gemini-rpm:${params.projectId}`,
        delta: 1,
        max: limits.geminiRpm,
        windowEnd: minuteWindow,
        label: "gemini_rpm",
      },
      {
        orgId: GLOBAL_AI_QUOTA_ORG,
        rawKey: `ai-v2:gemini-tpm:${params.projectId}`,
        delta: tokens.geminiTokens,
        max: limits.geminiTpm,
        windowEnd: minuteWindow,
        label: "gemini_tpm",
      },
      {
        orgId: GLOBAL_AI_QUOTA_ORG,
        rawKey: `ai-v2:gemini-proj-req:${params.provider}:${params.model}:${params.projectId}:${pacificDay}`,
        delta: 1,
        max: limits.projectDailyRequests,
        windowEnd: pacificDayWindow,
        label: "provider_project_daily",
      },
      {
        orgId: GLOBAL_AI_QUOTA_ORG,
        rawKey: `ai-v2:gemini-proj-tok:${params.projectId}:${pacificDay}`,
        delta: tokens.geminiTokens,
        max: limits.projectDailyTokens,
        windowEnd: pacificDayWindow,
        label: "project_daily_tokens",
      },
      // Groq Supervisor counters (UTC RPD + RPM/TPM)
      {
        orgId: GLOBAL_AI_QUOTA_ORG,
        rawKey: `ai-v2:groq-rpm:${params.groqOrgId ?? "default"}`,
        delta: 1,
        max: limits.groqRpm,
        windowEnd: minuteWindow,
        label: "groq_rpm",
      },
      {
        orgId: GLOBAL_AI_QUOTA_ORG,
        rawKey: `ai-v2:groq-tpm:${params.groqOrgId ?? "default"}`,
        delta: tokens.groqTokens,
        max: limits.groqTpm,
        windowEnd: minuteWindow,
        label: "groq_tpm",
      },
      {
        orgId: GLOBAL_AI_QUOTA_ORG,
        rawKey: `ai-v2:groq-org:${params.groqOrgId ?? "default"}:${utcDay}`,
        delta: 1,
        max: limits.groqOrgDailyRequests,
        windowEnd: utcDayWindow,
        label: "groq_org_daily",
      },
      {
        orgId: GLOBAL_AI_QUOTA_ORG,
        rawKey: `ai-v2:groq-org-tok:${params.groqOrgId ?? "default"}:${utcDay}`,
        delta: tokens.groqTokens,
        max: limits.groqOrgDailyTokens,
        windowEnd: utcDayWindow,
        label: "groq_org_daily_tokens",
      },
    ];

    if (params.clientIp?.trim()) {
      specs.push({
        orgId: tenantQuotaOrg,
        rawKey: `ai-v2:net-min:${params.clientIp.trim()}`,
        delta: 1,
        max: limits.networkPerMinute,
        windowEnd: minuteWindow,
        label: "network_rpm",
      });
    }

    for (const spec of specs) {
      let res: { ok: boolean; keyHash: string; windowEnd: string };
      try {
        res = await incrementCounter(db, spec, nowIso);
      } catch {
        await rollbackCounters(db, applied);
        for (const l of acquiredLeases) await releaseSlotLease(db, l);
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
        windowEnd: res.windowEnd,
      });
      if (!res.ok) {
        await rollbackCounters(db, applied);
        for (const l of acquiredLeases) await releaseSlotLease(db, l);
        return {
          allowed: false,
          httpStatus: 429,
          reason: `AI quota exceeded (${spec.label}).`,
          limitDimension: spec.label,
        };
      }
    }

    // Once allowed === true, ONLY concurrency slot leases are released on finish/timeout/error.
    // Consumed RPM/TPM/daily request & token counters are NEVER refunded.
    let released = false;
    return {
      allowed: true,
      reservedTokens: tokens.totalTokens,
      geminiReservedTokens: tokens.geminiTokens,
      groqReservedTokens: tokens.groqTokens,
      leaseExpiresAtMs,
      async releaseConcurrency() {
        if (released) return;
        released = true;
        for (const l of [...acquiredLeases].reverse()) {
          await releaseSlotLease(db, l);
        }
      },
    };
  } catch {
    await rollbackCounters(db, applied);
    for (const l of acquiredLeases) await releaseSlotLease(db, l);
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
  const scopedOrg =
    orgId === GLOBAL_AI_QUOTA_ORG ? GLOBAL_AI_QUOTA_ORG : tenantAiQuotaOrg(orgId);
  const cutoff = new Date(now.getTime() - 2 * 86_400_000).toISOString();
  const res = await tenantDb({ db, orgId: scopedOrg })
    .statement(
      `DELETE FROM login_attempts WHERE org_id = :org AND substr(window_end, 1, 24) < ?`,
      cutoff,
    )
    .run();
  return res.meta.changes ?? 0;
}
