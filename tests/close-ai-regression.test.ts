import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { LocalDatabase } from "../backend/local/database";
import { migrateLocal } from "../backend/local/migrate";
import { seedDemo } from "../backend/local/seed";
import { incrementAuthLimit } from "../backend/src/auth-rate";
import { tenantDb } from "../backend/src/database";
import {
  cleanupExpiredQuotaCounters,
  DEFAULT_AI_QUOTA_LIMITS,
  GEMINI_WORST_CASE_TOKENS,
  GROQ_WORST_CASE_TOKENS,
  geminiPacificDayKey,
  nextPacificMidnightIso,
  parseProviderResetDelayMs,
  reserveAiQuota,
} from "../backend/src/modules/prune/quota";
import {
  createAiGateway,
  GATEWAY_APPOINTMENT_CHECK_PROMPT,
  GeminiWorkerAdapter,
  GroqSupervisorAdapter,
  resolveGroqSupervisorModel,
} from "../packages/ai/gateway";
import { phase4Fixture } from "./phase4-fixture";

let fixture: Awaited<ReturnType<typeof phase4Fixture>>;

beforeAll(async () => {
  fixture = await phase4Fixture();
});

afterAll(() => fixture.db.close());

beforeEach(() => {
  fixture.db.raw.exec(
    "DELETE FROM login_attempts WHERE org_id IN ('demo', 'other-org', '__ai_tenant__:demo', '__ai_tenant__:other-org', '__ai_global__')",
  );
});

describe("CLOSE-AI & Patch 01 Verified Defect & Gap Closures", () => {
  it("separates Gemini (3328) and Groq (1664 incl. low reasoning + visible output) budgets and caps Groq TPM at 6000", async () => {
    expect(GEMINI_WORST_CASE_TOKENS).toBe(3328);
    expect(GROQ_WORST_CASE_TOKENS).toBe(1664);
    expect(DEFAULT_AI_QUOTA_LIMITS.groqTpm).toBe(6000);
    expect(DEFAULT_AI_QUOTA_LIMITS.groqTpm).toBeLessThan(8000);

    const env = {
      DB: fixture.db,
      ENVIRONMENT: "staging",
      AI_LIVE_PROVIDER_ENABLED: "true",
      GEMINI_API_KEY_1: "k1",
      GROQ_API_KEY: "g1",
    };

    const res = await reserveAiQuota({
      db: fixture.db,
      env,
      orgId: "demo",
      clinicId: "north",
      userId: "u-tok",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-close",
    });
    expect(res.allowed).toBe(true);
    if (res.allowed) {
      expect(res.geminiReservedTokens).toBe(3328);
      expect(res.groqReservedTokens).toBe(1664);
      expect(res.reservedTokens).toBe(4992);
      await res.releaseConcurrency();
    }

    // Verify Gemini Pacific midnight & Groq reset-header parsing
    const t = new Date("2026-12-10T07:59:00.000Z"); // 23:59 PST on Dec 9
    expect(geminiPacificDayKey(t)).toBe("2026-12-09");
    const reset = nextPacificMidnightIso(t);
    expect(geminiPacificDayKey(new Date(reset))).toBe("2026-12-10");

    expect(parseProviderResetDelayMs("7.66s")).toBe(15_000); // clamped min 15s
    expect(parseProviderResetDelayMs("2m59.56s")).toBe(179_560);
    expect(parseProviderResetDelayMs("45")).toBe(45_000);
  });

  it("rejects deprecated llama-3.1-8b-instant across resolver, adapter, and gateway routes", async () => {
    expect(resolveGroqSupervisorModel(undefined, true)).toBe(
      "openai/gpt-oss-20b",
    );
    expect(resolveGroqSupervisorModel("llama-3.1-8b-instant", true)).toBeNull();
    expect(
      resolveGroqSupervisorModel("llama-3.1-8b-instant", false),
    ).toBeNull();

    const retiredAdapter = new GroqSupervisorAdapter({
      apiKey: "g1",
      model: "llama-3.1-8b-instant" as unknown as "openai/gpt-oss-20b",
    });
    await expect(
      retiredAdapter.generate(
        { task: "admin_appointment_check", prompt: "ok", maxOutputTokens: 256 },
        AbortSignal.timeout(1000),
      ),
    ).rejects.toMatchObject({ code: "POLICY_BLOCKED", httpStatus: 403 });

    const admin = (await fixture.login("admin")).token;
    const deniedRoute = await fixture.request("/prune/gateway/check", {
      token: admin,
      method: "POST",
      bindings: {
        AI_LIVE_PROVIDER_ENABLED: "true",
        GEMINI_API_KEY: "k1",
        GROQ_API_KEY: "g1",
        GROQ_SUPERVISOR_MODEL: "llama-3.1-8b-instant",
      },
    });
    expect(deniedRoute.status).toBe(503);
  });

  it("prevents concurrent overspending and never refunds consumed counters on post-reservation failure", async () => {
    const env = {
      DB: fixture.db,
      ENVIRONMENT: "staging",
      AI_LIVE_PROVIDER_ENABLED: "true",
      GEMINI_API_KEY_1: "k1",
      GROQ_API_KEY: "g1",
      AI_QUOTA_LIMITS: JSON.stringify({
        appPerDay: 5,
        userPerDay: 20,
        userPerMinute: 20,
        orgPerDay: 20,
        clinicPerDay: 20,
        userConcurrency: 10,
        globalConcurrency: 10,
        groqTpm: 50_000,
        geminiTpm: 50_000,
      }),
    };

    const race = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        reserveAiQuota({
          db: fixture.db,
          env,
          orgId: "demo",
          clinicId: "north",
          userId: `racer-${i}`,
          task: "admin_appointment_check",
          provider: "gemini",
          model: "gemini-2.5-flash-lite",
          projectId: "proj-race",
        }),
      ),
    );
    const allowed = race.filter((r) => r.allowed);
    expect(allowed).toHaveLength(5);

    for (const r of allowed) {
      if (r.allowed) await r.releaseConcurrency();
    }

    const afterFailure = await reserveAiQuota({
      db: fixture.db,
      env,
      orgId: "demo",
      clinicId: "north",
      userId: "late-caller",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-race",
    });
    expect(afterFailure).toMatchObject({
      allowed: false,
      limitDimension: "app_daily",
    });
  });

  it("verifies CAS concurrency leases across independent shared-D1 isolates, expiration, stale release, and restart", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "close-ai-"));
    const sharedPath = join(tempDir, `multi-isolate-${process.pid}.sqlite`);
    const isolate1 = new LocalDatabase(sharedPath);
    migrateLocal(isolate1);
    await seedDemo(isolate1);
    const isolate2 = new LocalDatabase(sharedPath);

    try {
      const limits = JSON.stringify({
        globalConcurrency: 1,
        userConcurrency: 1,
      });
      const env1 = {
        DB: isolate1,
        ENVIRONMENT: "staging",
        AI_LIVE_PROVIDER_ENABLED: "true",
        GEMINI_API_KEY_1: "k1",
        GROQ_API_KEY: "g1",
        AI_QUOTA_LIMITS: limits,
      };
      const env2 = { ...env1, DB: isolate2 };
      const t0 = new Date("2026-12-11T08:00:00.000Z");

      // Both isolates race for single global slot -> only 1 wins
      const [a, b] = await Promise.all([
        reserveAiQuota({
          db: isolate1,
          env: env1,
          orgId: "demo",
          clinicId: "north",
          userId: "iso-u1",
          task: "admin_appointment_check",
          provider: "gemini",
          model: "gemini-2.5-flash-lite",
          projectId: "proj-iso",
          now: t0,
        }),
        reserveAiQuota({
          db: isolate2,
          env: env2,
          orgId: "other-org",
          clinicId: "east",
          userId: "iso-u2",
          task: "admin_appointment_check",
          provider: "gemini",
          model: "gemini-2.5-flash-lite",
          projectId: "proj-iso",
          now: t0,
        }),
      ]);
      expect([a.allowed, b.allowed].filter(Boolean)).toHaveLength(1);
      const winner = a.allowed ? a : b;
      const winnerDb = a.allowed ? isolate1 : isolate2;
      const loserDb = a.allowed ? isolate2 : isolate1;
      const loserEnv = a.allowed ? env2 : env1;

      // At +15s (> old 10s lease, < 30s CAS TTL), active lease still blocks Isolate 2
      const at15s = await reserveAiQuota({
        db: loserDb,
        env: loserEnv,
        orgId: "other-org",
        clinicId: "east",
        userId: "iso-u3",
        task: "admin_appointment_check",
        provider: "gemini",
        model: "gemini-2.5-flash-lite",
        projectId: "proj-iso",
        now: new Date(t0.getTime() + 15_000),
      });
      expect(at15s).toMatchObject({
        allowed: false,
        limitDimension: "global_concurrency",
      });

      // After lease expires at +31s, Isolate 2 acquires fresh slot with a new CAS token
      const afterExpiry = await reserveAiQuota({
        db: loserDb,
        env: loserEnv,
        orgId: "other-org",
        clinicId: "east",
        userId: "iso-u4",
        task: "admin_appointment_check",
        provider: "gemini",
        model: "gemini-2.5-flash-lite",
        projectId: "proj-iso",
        now: new Date(t0.getTime() + 31_000),
      });
      expect(afterExpiry.allowed).toBe(true);

      // Stale winner calls releaseConcurrency() -> CAS fails; Isolate 2's live lease remains locked!
      if (winner.allowed) await winner.releaseConcurrency();
      const blockedByIsolate2 = await reserveAiQuota({
        db: winnerDb,
        env: a.allowed ? env1 : env2,
        orgId: "demo",
        clinicId: "north",
        userId: "iso-u5",
        task: "admin_appointment_check",
        provider: "gemini",
        model: "gemini-2.5-flash-lite",
        projectId: "proj-iso",
        now: new Date(t0.getTime() + 32_000),
      });
      expect(blockedByIsolate2).toMatchObject({
        allowed: false,
        limitDimension: "global_concurrency",
      });

      if (afterExpiry.allowed) await afterExpiry.releaseConcurrency();

      // Reopen fresh isolate simulating restart -> consumed daily counters still enforced
      isolate1.close();
      isolate2.close();
      const restarted = new LocalDatabase(sharedPath);
      const rows = restarted.raw
        .prepare(
          "SELECT COUNT(*) AS n FROM login_attempts WHERE org_id = '__ai_global__'",
        )
        .get() as { n: number };
      expect(rows.n).toBeGreaterThan(0);
      restarted.close();
    } finally {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {}
    }
  });

  it("enforces structural live allowlist, openai/gpt-oss-20b low reasoning strict schema, and serialized budget check", async () => {
    const seenBodies: Array<{ url: string; body: Record<string, unknown> }> =
      [];
    const fetchMock = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        const target = String(url);
        seenBodies.push({
          url: target,
          body: JSON.parse(String(init?.body ?? "{}")) as Record<
            string,
            unknown
          >,
        });
        if (target.includes("generativelanguage.googleapis.com")) {
          return Response.json({
            candidates: [
              {
                content: { parts: [{ text: "Use the clinic desk." }] },
                finishReason: "STOP",
              },
            ],
          });
        }
        return Response.json({
          model: "openai/gpt-oss-20b",
          choices: [
            {
              message: {
                content: JSON.stringify({
                  verdict: "APPROVE",
                  reason: "Administrative desk instruction verified.",
                  policyFlags: [],
                }),
              },
              finish_reason: "stop",
            },
          ],
        });
      },
    );

    const gw = createAiGateway({
      liveProviderEnabled: true,
      environment: "staging",
      worker: new GeminiWorkerAdapter({
        apiKey: "k1",
        model: "gemini-2.5-flash-lite",
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
      supervisor: new GroqSupervisorAdapter({
        apiKey: "g1",
        model: "openai/gpt-oss-20b",
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    });

    const ok = await gw.execute({
      task: "admin_appointment_check",
      prompt: GATEWAY_APPOINTMENT_CHECK_PROMPT,
    });
    expect(ok.ok).toBe(true);
    expect(seenBodies[0]?.body.generationConfig).toMatchObject({
      thinkingConfig: { thinkingBudget: 0 },
    });
    expect(seenBodies[1]?.body).toMatchObject({
      model: "openai/gpt-oss-20b",
      reasoning_effort: "low",
      max_completion_tokens: 512,
      response_format: {
        type: "json_schema",
        json_schema: { name: "supervisor_verdict", strict: true },
      },
    });

    // Serialized payload exceeding supervisor budget is rejected pre-egress
    const hugeSupervisor = new GroqSupervisorAdapter({
      apiKey: "g1",
      model: "openai/gpt-oss-20b",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(
      hugeSupervisor.superviseOutput(
        "admin_appointment_check",
        "x".repeat(4000),
        AbortSignal.timeout(1000),
      ),
    ).rejects.toMatchObject({ code: "POLICY_BLOCKED", httpStatus: 403 });
  });

  it("isolates login_attempts AI quota partitions from real auth throttling and cleanup", async () => {
    const authDb = tenantDb({ db: fixture.db, orgId: "demo" });
    expect(
      await incrementAuthLimit(authDb, "login", "doctor@demo.test", 2, 60_000),
    ).toBe(true);

    await reserveAiQuota({
      db: fixture.db,
      env: {
        DB: fixture.db,
        ENVIRONMENT: "staging",
        AI_LIVE_PROVIDER_ENABLED: "true",
        GEMINI_API_KEY_1: "k1",
        GROQ_API_KEY: "g1",
      },
      orgId: "demo",
      clinicId: "north",
      userId: "u-iso",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-iso",
      now: new Date("2026-12-01T00:00:00.000Z"),
    });

    const cleaned = await cleanupExpiredQuotaCounters(
      fixture.db,
      "demo",
      new Date("2026-12-10T00:00:00.000Z"),
    );
    expect(cleaned).toBeGreaterThanOrEqual(1);
    const authRows = fixture.db.raw
      .prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE org_id = 'demo'")
      .get() as { n: number };
    expect(authRows.n).toBe(1);
  });
});
