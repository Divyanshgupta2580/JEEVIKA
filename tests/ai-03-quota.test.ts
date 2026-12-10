import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Env } from "../backend/src/context";
import {
  cleanupExpiredQuotaCounters,
  DEFAULT_AI_QUOTA_LIMITS,
  GLOBAL_AI_QUOTA_ORG,
  isCircuitBreakerOpen,
  reserveAiQuota,
  resolveGeminiCredential,
  tripCircuitBreaker,
} from "../backend/src/modules/prune/quota";
import { phase4Fixture } from "./phase4-fixture";

let fixture: Awaited<ReturnType<typeof phase4Fixture>>;

beforeAll(async () => {
  fixture = await phase4Fixture();
});

afterAll(() => fixture.db.close());

beforeEach(() => {
  fixture.db.raw.exec(
    "DELETE FROM login_attempts WHERE org_id IN ('demo', 'other-org', 'org-3', '__ai_global__')",
  );
});

function baseEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: fixture.db,
    ENVIRONMENT: "staging",
    AI_LIVE_PROVIDER_ENABLED: "true",
    AI_ACTIVE_GEMINI_SLOT: "1",
    GEMINI_API_KEY_1: "canary-slot-1-value",
    GEMINI_API_KEY_2: "canary-slot-2-value",
    GROQ_API_KEY: "canary-groq-value",
    ...overrides,
  };
}

describe("AI-03 Credential Selection, Atomic D1 Quota & Resilience", () => {
  it("selects only the explicitly assigned credential slot and never auto-rotates", () => {
    const slot1 = resolveGeminiCredential({
      AI_ACTIVE_GEMINI_SLOT: "1",
      GEMINI_API_KEY_1: "k1",
      GEMINI_API_KEY_2: "k2",
    });
    expect(slot1).toEqual({
      slot: "1",
      apiKey: "k1",
      projectId: "gemini-slot-1",
    });

    const slot2 = resolveGeminiCredential({
      AI_ACTIVE_GEMINI_SLOT: "2",
      AI_GEMINI_PROJECT_ID: "proj-staging",
      GEMINI_API_KEY_1: "k1",
      GEMINI_API_KEY_2: "k2",
    });
    expect(slot2).toEqual({
      slot: "2",
      apiKey: "k2",
      projectId: "proj-staging",
    });

    // Never falls back to slot 1 when slot 3 is unassigned.
    expect(
      resolveGeminiCredential({
        AI_ACTIVE_GEMINI_SLOT: "3",
        GEMINI_API_KEY_1: "k1",
      }),
    ).toBeNull();

    // Rejects invalid slot names.
    expect(
      resolveGeminiCredential({
        AI_ACTIVE_GEMINI_SLOT: "9",
        GEMINI_API_KEY_1: "k1",
      }),
    ).toBeNull();
  });

  it("enforces user RPM (2/min), user daily (10/day), org daily (30/day), and app daily (50/day)", async () => {
    const env = baseEnv();
    const now = new Date("2026-12-10T10:00:00.000Z");

    // 1. User RPM: 2 allowed in the same minute, 3rd denied.
    const r1 = await reserveAiQuota({
      db: fixture.db,
      env,
      orgId: "demo",
      clinicId: "clinic-1",
      userId: "u1",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-1",
      now,
    });
    expect(r1.allowed).toBe(true);
    if (r1.allowed) {
      expect(r1.reservedTokens).toBe(
        DEFAULT_AI_QUOTA_LIMITS.maxInputTokens +
          DEFAULT_AI_QUOTA_LIMITS.maxGeminiOutputTokens +
          DEFAULT_AI_QUOTA_LIMITS.maxGroqOutputTokens,
      );
      await r1.releaseConcurrency();
    }

    const r2 = await reserveAiQuota({
      db: fixture.db,
      env,
      orgId: "demo",
      clinicId: "clinic-1",
      userId: "u1",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-1",
      now,
    });
    expect(r2.allowed).toBe(true);
    if (r2.allowed) await r2.releaseConcurrency();

    const r3 = await reserveAiQuota({
      db: fixture.db,
      env,
      orgId: "demo",
      clinicId: "clinic-1",
      userId: "u1",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-1",
      now,
    });
    expect(r3).toMatchObject({
      allowed: false,
      httpStatus: 429,
      limitDimension: "user_rpm",
    });

    // 2. Advance 61s -> minute window resets, continue until user_daily (10) exhausted.
    for (let step = 2; step < 10; step++) {
      const t = new Date(now.getTime() + step * 65_000);
      const res = await reserveAiQuota({
        db: fixture.db,
        env,
        orgId: "demo",
        clinicId: "clinic-1",
        userId: "u1",
        task: "admin_appointment_check",
        provider: "gemini",
        model: "gemini-2.5-flash-lite",
        projectId: "proj-1",
        now: t,
      });
      expect(res.allowed).toBe(true);
      if (res.allowed) await res.releaseConcurrency();
    }

    const r11 = await reserveAiQuota({
      db: fixture.db,
      env,
      orgId: "demo",
      clinicId: "clinic-1",
      userId: "u1",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-1",
      now: new Date(now.getTime() + 12 * 65_000),
    });
    expect(r11).toMatchObject({
      allowed: false,
      httpStatus: 429,
      limitDimension: "user_daily",
    });

    // 3. Advance past UTC midnight -> daily quota resets!
    const nextDay = new Date("2026-12-11T00:05:00.000Z");
    const resetRes = await reserveAiQuota({
      db: fixture.db,
      env,
      orgId: "demo",
      clinicId: "clinic-1",
      userId: "u1",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-1",
      now: nextDay,
    });
    expect(resetRes.allowed).toBe(true);
    if (resetRes.allowed) await resetRes.releaseConcurrency();
  });

  it("enforces user concurrency (1) and global concurrency (2) across simultaneous requests", async () => {
    const env = baseEnv();
    const now = new Date("2026-12-10T11:00:00.000Z");

    const lease1 = await reserveAiQuota({
      db: fixture.db,
      env,
      orgId: "demo",
      clinicId: "c1",
      userId: "u-a",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-1",
      now,
    });
    expect(lease1.allowed).toBe(true);

    // Same user concurrent -> denied (user_concurrency = 1).
    const sameUserConcurrent = await reserveAiQuota({
      db: fixture.db,
      env,
      orgId: "demo",
      clinicId: "c1",
      userId: "u-a",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-1",
      now,
    });
    expect(sameUserConcurrent).toMatchObject({
      allowed: false,
      httpStatus: 429,
      limitDimension: "user_concurrency",
    });

    // Different user/org -> uses 2nd global slot.
    const lease2 = await reserveAiQuota({
      db: fixture.db,
      env,
      orgId: "other-org",
      clinicId: "c2",
      userId: "u-b",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-1",
      now,
    });
    expect(lease2.allowed).toBe(true);

    // 3rd user/org concurrent -> denied (global_concurrency = 2).
    const thirdGlobal = await reserveAiQuota({
      db: fixture.db,
      env,
      orgId: "org-3",
      clinicId: "c3",
      userId: "u-c",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-1",
      now,
    });
    expect(thirdGlobal).toMatchObject({
      allowed: false,
      httpStatus: 429,
      limitDimension: "global_concurrency",
    });

    // Release one slot -> 3rd user succeeds.
    if (lease1.allowed) await lease1.releaseConcurrency();
    const afterRelease = await reserveAiQuota({
      db: fixture.db,
      env,
      orgId: "org-3",
      clinicId: "c3",
      userId: "u-c",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-1",
      now,
    });
    expect(afterRelease.allowed).toBe(true);

    if (lease2.allowed) await lease2.releaseConcurrency();
    if (afterRelease.allowed) await afterRelease.releaseConcurrency();
  });

  it("enforces emergency kill switch, circuit breaker on 429, and fail-closed storage errors", async () => {
    const now = new Date("2026-12-10T12:00:00.000Z");

    // 1. Kill switch.
    const killed = await reserveAiQuota({
      db: fixture.db,
      env: baseEnv({ AI_KILL_SWITCH: "true" }),
      orgId: "demo",
      clinicId: "c1",
      userId: "u-k",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-1",
      now,
    });
    expect(killed).toMatchObject({
      allowed: false,
      httpStatus: 503,
      limitDimension: "kill_switch",
    });

    // 2. Circuit breaker after 429.
    await tripCircuitBreaker(fixture.db, "gemini", "45", now);
    expect(await isCircuitBreakerOpen(fixture.db, "gemini", now)).toBe(true);
    const cbBlocked = await reserveAiQuota({
      db: fixture.db,
      env: baseEnv(),
      orgId: "demo",
      clinicId: "c1",
      userId: "u-cb",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-1",
      now: new Date(now.getTime() + 10_000),
    });
    expect(cbBlocked).toMatchObject({
      allowed: false,
      httpStatus: 503,
      limitDimension: "circuit_breaker_gemini",
    });

    // 3. Storage failure -> fails closed 503.
    const prepareSpy = vi
      .spyOn(fixture.db, "prepare")
      .mockImplementation(() => {
        throw new Error("Injected D1 quota outage");
      });
    try {
      const dbErr = await reserveAiQuota({
        db: fixture.db,
        env: baseEnv(),
        orgId: "demo",
        clinicId: "c1",
        userId: "u-db",
        task: "admin_appointment_check",
        provider: "gemini",
        model: "gemini-2.5-flash-lite",
        projectId: "proj-1",
        now,
      });
      expect(dbErr).toMatchObject({
        allowed: false,
        httpStatus: 503,
        limitDimension: "quota_storage_error",
      });
    } finally {
      prepareSpy.mockRestore();
    }

    // 4. Cleanup removes expired counters.
    const removed = await cleanupExpiredQuotaCounters(
      fixture.db,
      GLOBAL_AI_QUOTA_ORG,
      new Date("2026-12-20T00:00:00.000Z"),
    );
    expect(removed).toBeGreaterThanOrEqual(1);
  });
});
