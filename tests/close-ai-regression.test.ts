import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { incrementAuthLimit } from "../backend/src/auth-rate";
import { tenantDb } from "../backend/src/database";
import {
  cleanupExpiredQuotaCounters,
  GEMINI_WORST_CASE_TOKENS,
  GROQ_WORST_CASE_TOKENS,
  geminiPacificDayKey,
  nextPacificMidnightIso,
  reserveAiQuota,
} from "../backend/src/modules/prune/quota";
import {
  createAiGateway,
  GATEWAY_APPOINTMENT_CHECK_PROMPT,
  GeminiWorkerAdapter,
  GroqSupervisorAdapter,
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

describe("CLOSE-AI Verified Defect & Gap Closures", () => {
  it("separates Gemini (3328) and Groq (1024) worst-case token budgets and enforces Pacific reset for Gemini", async () => {
    expect(GEMINI_WORST_CASE_TOKENS).toBe(3328);
    expect(GROQ_WORST_CASE_TOKENS).toBe(1024);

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
      expect(res.groqReservedTokens).toBe(1024);
      expect(res.reservedTokens).toBe(4352);
      await res.releaseConcurrency();
    }

    // Verify Pacific midnight calculation handles America/Los_Angeles cleanly
    const t = new Date("2026-12-10T07:59:00.000Z"); // 23:59 PST on Dec 9
    expect(geminiPacificDayKey(t)).toBe("2026-12-09");
    const reset = nextPacificMidnightIso(t);
    expect(geminiPacificDayKey(new Date(reset))).toBe("2026-12-10");
  });

  it("prevents concurrent overspending under race conditions and never refunds consumed RPM/TPM/daily counters", async () => {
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

    // Releasing concurrency (simulating failure/timeout/cancellation) MUST NOT refund consumed app_daily!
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

  it("locks concurrency via 30s CAS slot leases so >10s elapsed requests cannot admit concurrent bypass", async () => {
    const env = {
      DB: fixture.db,
      ENVIRONMENT: "staging",
      AI_LIVE_PROVIDER_ENABLED: "true",
      GEMINI_API_KEY_1: "k1",
      GROQ_API_KEY: "g1",
      AI_QUOTA_LIMITS: JSON.stringify({
        globalConcurrency: 1,
        userConcurrency: 1,
      }),
    };
    const t0 = new Date("2026-12-10T10:00:00.000Z");
    const first = await reserveAiQuota({
      db: fixture.db,
      env,
      orgId: "demo",
      clinicId: "north",
      userId: "lease-u1",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-lease",
      now: t0,
    });
    expect(first.allowed).toBe(true);

    // At +15s (> old 10s lease, < 30s lease), active lease still blocks!
    const at15s = await reserveAiQuota({
      db: fixture.db,
      env,
      orgId: "other-org",
      clinicId: "east",
      userId: "lease-u2",
      task: "admin_appointment_check",
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      projectId: "proj-lease",
      now: new Date(t0.getTime() + 15_000),
    });
    expect(at15s).toMatchObject({
      allowed: false,
      limitDimension: "global_concurrency",
    });

    if (first.allowed) await first.releaseConcurrency();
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

    // Running AI quota cleanup MUST NOT touch auth rows under org_id='demo'!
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

  it("enforces structural live allowlist, Gemini thinkingBudget=0, Groq json_object/json_schema compat, and safe errors", async () => {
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
          model: "llama-3.1-8b-instant",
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
        model: "llama-3.1-8b-instant",
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    });

    // Harmless free text outside structural allowlist is STILL rejected!
    await expect(
      gw.execute({
        task: "admin_appointment_check",
        prompt: "Harmless free text that matches no sensitive regex.",
      }),
    ).rejects.toMatchObject({ code: "POLICY_BLOCKED", httpStatus: 403 });

    // Approved server constant succeeds and proves thinkingBudget=0 + json_object on llama-3.1-8b-instant
    const ok = await gw.execute({
      task: "admin_appointment_check",
      prompt: GATEWAY_APPOINTMENT_CHECK_PROMPT,
    });
    expect(ok.ok).toBe(true);
    expect(seenBodies[0]?.body.generationConfig).toMatchObject({
      thinkingConfig: { thinkingBudget: 0 },
    });
    expect(seenBodies[1]?.body.response_format).toEqual({
      type: "json_object",
    });

    // Raw fetch error message never leaks out of adapter
    const failingWorker = new GeminiWorkerAdapter({
      apiKey: "k1",
      fetchImpl: (async () => {
        throw new Error("internal upstream secret socket detail");
      }) as unknown as typeof fetch,
    });
    await expect(
      failingWorker.generate(
        {
          task: "admin_appointment_check",
          prompt: GATEWAY_APPOINTMENT_CHECK_PROMPT,
          maxOutputTokens: 64,
        },
        AbortSignal.timeout(1000),
      ),
    ).rejects.toMatchObject({
      code: "UPSTREAM_ERROR",
      message: "Gemini worker request failed",
    });
  });
});
