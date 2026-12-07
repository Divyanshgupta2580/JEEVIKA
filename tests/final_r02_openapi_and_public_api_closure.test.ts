import { afterEach, describe, expect, it } from "vitest";
import { LocalDatabase } from "../backend/local/database";
import { migrateLocal } from "../backend/local/migrate";
import { seedDemo } from "../backend/local/seed";
import { routeAccess } from "../backend/src/api-access";
import workerDefault, { app } from "../backend/src/index";
import { classifyWorkerOperation } from "../packages/shared/api-classification";
import { demoPlan } from "../packages/shared/demo";
import { integrationOpenapi } from "../packages/shared/integration-openapi";
import { openapi } from "../packages/shared/openapi";

const dbs: LocalDatabase[] = [];
function openDb() {
  const db = new LocalDatabase();
  migrateLocal(db);
  dbs.push(db);
  return db;
}
afterEach(() => {
  while (dbs.length) dbs.pop()?.close();
});

const req = (
  path: string,
  {
    method = "GET",
    body,
    headers = {},
    environment = "test",
    db,
    assets,
  }: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    environment?: string;
    db?: LocalDatabase;
    assets?: { fetch: (r: Request) => Promise<Response> };
  } = {},
) => {
  const h = new Headers(headers);
  if (body !== undefined && !h.has("Content-Type")) {
    h.set("Content-Type", "application/json");
  }
  return app.request(
    `http://127.0.0.1${path}`,
    {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    {
      DB: db as unknown as D1Database,
      ENVIRONMENT: environment,
      ASSETS: assets,
    } as never,
  );
};

describe("FINAL-R02 OpenAPI classification and public/compatibility/fixture API closure", () => {
  it("classifies 100% of mounted /api/v1 operations without leaking private/compat/fixture routes into OpenAPI", async () => {
    const httpMethods = new Set(["get", "post", "put", "patch", "delete"]);
    const norm = (op: string) => op.replace(/:([a-zA-Z0-9_]+)/g, "{$1}");
    const intOps = new Set(
      Object.entries(integrationOpenapi.paths).flatMap(([p, m]) =>
        Object.keys(m as Record<string, unknown>)
          .filter((k) => httpMethods.has(k.toLowerCase()))
          .map((k) => `${k.toUpperCase()} ${p}`),
      ),
    );
    const seen = new Set<string>();
    const counts: Record<string, number> = {};

    for (const r of app.routes) {
      if (
        !r.path.startsWith("/api/v1/") ||
        ["ALL", "OPTIONS"].includes(r.method) ||
        r.path.endsWith("/*")
      ) {
        continue;
      }
      const op = `${r.method} ${r.path}`;
      if (seen.has(op)) continue;
      seen.add(op);
      const acc = routeAccess(r.method, r.path);
      if (!acc) throw new Error(`missing apiAccess registration for ${op}`);
      const cls = classifyWorkerOperation(op, acc);
      counts[cls.classification] = (counts[cls.classification] ?? 0) + 1;

      const inInt = intOps.has(op) || intOps.has(norm(op));
      if (cls.documentedIn === "integrationOpenapi") {
        expect(
          inInt,
          `supported op missing from integrationOpenapi: ${op}`,
        ).toBe(true);
      } else {
        expect(
          inInt,
          `non-contract op leaked into integrationOpenapi: ${op}`,
        ).toBe(false);
      }
    }

    expect(seen.size).toBe(311);
    expect(intOps.size).toBe(199);
    expect(Object.keys(openapi.paths).length).toBeGreaterThanOrEqual(14);
    expect(counts.unavailable).toBe(6);
    expect(counts["fixture-only"]).toBe(54);
    expect(counts["compatibility-adapter"]).toBe(26);
    expect(counts["internal-platform"]).toBe(14);
    expect(counts["protocol-or-signed-callback"]).toBe(2);

    const specRes = await req("/openapi.json");
    expect(specRes.status).toBe(200);
    const served = (await specRes.json()) as typeof integrationOpenapi;
    expect(Object.keys(served.paths)).toContain(
      "/api/v1/clinical/pharmacy/checkout",
    );
    expect(Object.keys(served.paths)).not.toContain("/api/v1/her/cycles");
    expect(Object.keys(served.paths)).not.toContain("/api/v1/prune/waf");
  });

  it("verifies Worker HTTP endpoints (/healthz, /docs, /openapi.json, /* asset boundary) and public capabilities", async () => {
    const db = openDb();
    const health = await req("/healthz", { db });
    expect(health.status).toBe(200);
    expect(health.headers.get("Cache-Control")).toContain("no-store");
    expect(await health.json()).toMatchObject({
      status: "ok",
      schemaTarget: "0029_query_performance_indexes.sql",
    });

    const docs = await req("/docs", { db });
    expect(docs.status).toBe(200);
    expect(await docs.text()).toContain("/openapi.json");

    const fallbackMissing = await req("/about", { db });
    expect(fallbackMissing.status).toBe(404);

    const fallbackServed = await req("/about", {
      db,
      assets: {
        fetch: async () =>
          new Response("<html><body>ok</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          }),
      },
    });
    expect(fallbackServed.status).toBe(200);

    // Public discovery capabilities + dynamic dispensing cap
    const capTest = await req("/api/v1/capabilities", {
      db,
      environment: "test",
    });
    expect(capTest.status).toBe(200);
    expect(await capTest.json()).toMatchObject({
      dispensing: true,
      externalClinicalAI: false,
      liveUpstreams: false,
    });

    const capProd = await req("/api/v1/capabilities", {
      db,
      environment: "production",
    });
    expect(capProd.status).toBe(200);
    expect(await capProd.json()).toMatchObject({
      dispensing: false,
      externalClinicalAI: false,
    });

    expect(
      await (
        await req("/api/v1/auth/clinical", { db, environment: "test" })
      ).json(),
    ).toEqual({ enabled: true });
    expect(
      await (
        await req("/api/v1/auth/clinical", { db, environment: "production" })
      ).json(),
    ).toEqual({ enabled: false });
    expect(
      await (
        await req("/api/v1/auth/password-reset/capabilities", { db })
      ).json(),
    ).toEqual({ available: false });
    expect(
      (await req("/api/v1/auth/webauthn/capabilities", { db })).status,
    ).toBe(200);
    expect(
      (await req("/api/v1/auth/patient/otp/capabilities", { db })).status,
    ).toBe(200);
    expect((await req("/api/v1/kiosk/capabilities", { db })).status).toBe(200);
  });

  it("verifies kiosk speech, redacted intake/translate, intake/chat, algorithms/:name, and fail-closed unavailable endpoints", async () => {
    const db = openDb();
    // Without configured speech key and no cached audio, speech endpoint fails closed (503)
    const speechUnconfigured = await req("/api/v1/kiosk/speech/hi/language", {
      db,
    });
    expect(speechUnconfigured.status).toBe(503);
    expect(
      (await req("/api/v1/kiosk/speech/unknown/language", { db })).status,
    ).toBe(404);
    expect(
      (await req("/api/v1/kiosk/speech/hi/unknown-prompt", { db })).status,
    ).toBe(404);

    const translated = await req("/api/v1/intake/translate", {
      method: "POST",
      body: {
        text: "My name is Test Patient, 9876543210, chest pain",
        sourceLanguageCode: "en-IN",
      },
    });
    expect(translated.status).toBe(200);
    const transJson = (await translated.json()) as {
      clinicalTranslation: string;
    };
    expect(transJson.clinicalTranslation).toContain("Chest symptom terms");
    expect(transJson.clinicalTranslation).not.toContain("9876543210");
    expect(
      (
        await req("/api/v1/intake/translate", {
          method: "POST",
          body: { text: "" },
        })
      ).status,
    ).toBe(400);

    const chatSafe = await req("/api/v1/intake/chat", {
      method: "POST",
      body: {
        current_input: "mild fever",
        system_type: "ALLOPATHY",
        language: "en-IN",
        step_index: 0,
      },
    });
    expect(chatSafe.status).toBe(200);
    const chatRedFlag = await req("/api/v1/intake/chat", {
      method: "POST",
      body: {
        current_input: "chest pain",
        system_type: "ALLOPATHY",
        language: "en-IN",
        step_index: 0,
      },
    });
    expect((await chatRedFlag.json()) as object).toMatchObject({
      red_flag: { is_triggered: true },
    });
    expect(
      (
        await req("/api/v1/intake/chat", {
          method: "POST",
          body: { step_index: 99 },
        })
      ).status,
    ).toBe(400);

    const algoOk = await req("/api/v1/algorithms/sentinel", {
      method: "POST",
      body: { answers: { chestPain: "yes" } },
    });
    expect(algoOk.status).toBe(200);
    expect(await algoOk.json()).toMatchObject({ tier: "emergency" });
    expect(
      (
        await req("/api/v1/algorithms/unknown-algo", {
          method: "POST",
          body: {},
        })
      ).status,
    ).toBe(404);

    // Unavailable & WebSocket non-upgrade rejections
    expect(
      (await req("/api/v1/documents/ocr", { method: "POST", body: {} })).status,
    ).toBe(503);
    expect(
      (await req("/api/v1/intake/soap", { method: "POST", body: {} })).status,
    ).toBe(503);
    expect(
      (await req("/api/v1/home/whatsapp/webhook", { method: "POST", body: {} }))
        .status,
    ).toBe(503);
    expect((await req("/api/v1/home/nurse/queue")).status).toBe(503);
    expect(
      (await req("/api/v1/platform/auth/login", { method: "POST", body: {} }))
        .status,
    ).toBe(503);
    expect((await req("/api/v1/platform/audit/verify")).status).toBe(401);
    expect((await req("/api/v1/socket")).status).toBe(426);
    expect((await req("/api/v1/ops/pos/legacy-unknown")).status).toBe(404);
  });

  it("verifies all compatibility adapters and legacy demo session routes including fail-closed validation", async () => {
    const db = openDb();
    // Compatibility bridge / home / ops / intake stateless adapters
    const b1 = await req("/api/v1/bridge/rx2shelf", {
      method: "POST",
      body: demoPlan(),
    });
    expect(b1.status).toBe(200);
    // Invalid input to compatibility bridge now returns structured 422 VALIDATION_ERROR, never 500
    expect(
      (
        await req("/api/v1/bridge/rx2shelf", {
          method: "POST",
          body: { prescription: [] },
        })
      ).status,
    ).toBe(422);
    expect(
      (await req("/api/v1/bridge/rx2shelf/plan", { method: "POST", body: {} }))
        .status,
    ).toBe(200);
    expect(
      (
        await req("/api/v1/bridge/threadpulse", {
          method: "POST",
          body: { probabilities: [0.5, 0.5], stock: 0 },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req("/api/v1/home/vitals", {
          method: "POST",
          body: { systolic: 145 },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req("/api/v1/home/drift", {
          method: "POST",
          body: {
            readings: [
              { day: 1, value: 120 },
              { day: 2, value: 155 },
            ],
          },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req("/api/v1/ops/savings-meter", {
          method: "POST",
          body: { referencePaise: 5000, selectedPaise: 2000 },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req("/api/v1/intake/session", {
          method: "POST",
          body: { answers: { chestPain: "no" } },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req("/api/v1/intake/sentinel", {
          method: "POST",
          body: { answers: { chestPain: "no" } },
        })
      ).status,
    ).toBe(200);
    expect(
      (await req("/api/v1/intake/consent", { method: "POST", body: {} }))
        .status,
    ).toBe(200);

    // Legacy in-memory /ipd/* and /ops/* fixtures return 410 when DB bound
    expect(
      (
        await req("/api/v1/ipd/beds/B1/distress", {
          method: "POST",
          body: {},
          db,
        })
      ).status,
    ).toBe(410);
    expect((await req("/api/v1/ipd/distress/active", { db })).status).toBe(410);
    expect(
      (
        await req("/api/v1/ipd/distress/d1/acknowledge", {
          method: "POST",
          body: {},
          db,
        })
      ).status,
    ).toBe(410);
    expect((await req("/api/v1/ops/inventory/radar", { db })).status).toBe(410);
    expect((await req("/api/v1/ops/ledger/summary", { db })).status).toBe(410);
    expect(
      (await req("/api/v1/ops/pos/sale", { method: "POST", body: {}, db }))
        .status,
    ).toBe(410);

    // Demo session lifecycle: /demo/scenario, /lang/welcome, /privacy, /consent, /record, /audit/verify
    expect((await req("/api/v1/privacy")).status).toBe(401);
    expect((await req("/api/v1/demo/scenario")).status).toBe(401);
    const sessRes = await req("/api/v1/demo/session", { method: "POST" });
    expect(sessRes.status).toBe(201);
    const { token } = (await sessRes.json()) as { token: string };
    const demoHdr = { Authorization: `Bearer ${token}` };
    expect(
      (await req("/api/v1/demo/scenario", { headers: demoHdr })).status,
    ).toBe(403);
    expect(
      (
        await req("/api/v1/consent", {
          method: "POST",
          headers: demoHdr,
          body: { granted: true },
        })
      ).status,
    ).toBe(200);
    expect(
      (await req("/api/v1/demo/scenario", { headers: demoHdr })).status,
    ).toBe(200);
    expect(
      (
        await req("/api/v1/lang/welcome", {
          method: "POST",
          headers: demoHdr,
          body: { language: "hi-IN" },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req("/api/v1/lang/welcome", {
          method: "POST",
          headers: demoHdr,
          body: { language: "invalid" },
        })
      ).status,
    ).toBe(422);
    expect((await req("/api/v1/privacy", { headers: demoHdr })).status).toBe(
      200,
    );
    expect(
      (await req("/api/v1/audit/verify", { headers: demoHdr })).status,
    ).toBe(200);
    expect(
      (await req("/api/v1/record", { method: "DELETE", headers: demoHdr }))
        .status,
    ).toBe(200);
    expect((await req("/api/v1/record", { headers: demoHdr })).status).toBe(
      403,
    );
  });

  it("verifies previously untested HER and Vitalis fixture routes plus production fail-closed 503 guards", async () => {
    const pid = { "X-Patient-Id": "pat_r02_test" };
    // HER remaining routes
    expect(
      (await req("/api/v1/her/questionnaires/CORE", { headers: pid })).status,
    ).toBe(200);
    expect(
      (
        await req("/api/v1/her/questionnaires/CORE", {
          method: "POST",
          headers: pid,
          body: { answers: { C01: 28 } },
        })
      ).status,
    ).toBe(200);
    expect((await req("/api/v1/her/consent", { headers: pid })).status).toBe(
      200,
    );
    const herConsent = await req("/api/v1/her/consent", {
      method: "POST",
      headers: pid,
      body: { her_anonymized_research: true },
    });
    expect(herConsent.status).toBe(200);
    expect(await herConsent.json()).toMatchObject({
      consents: { her_anonymized_research: true },
    });
    // Readback confirms persisted toggle
    const herConsentCheck = await (
      await req("/api/v1/her/consent", { headers: pid })
    ).json();
    expect(herConsentCheck).toMatchObject({
      consents: { her_anonymized_research: true },
    });

    // Vitalis previously untested routes
    for (const path of [
      "/api/v1/vitalis/biomarkers/trends",
      "/api/v1/vitalis/healthspan-index",
      "/api/v1/vitalis/plans/exercise",
      "/api/v1/vitalis/plans/nutrition",
      "/api/v1/vitalis/preventive-care",
      "/api/v1/vitalis/questionnaire",
      "/api/v1/vitalis/readiness",
      "/api/v1/vitalis/recommendations",
      "/api/v1/vitalis/wearables/connections",
      "/api/v1/vitalis/consents",
    ]) {
      const r = await req(path, { headers: pid });
      expect(r.status, path).toBe(200);
    }

    const vConsent = await req("/api/v1/vitalis/consents", {
      method: "POST",
      headers: pid,
      body: { wearableSync: false },
    });
    expect(vConsent.status).toBe(200);
    expect(
      await (await req("/api/v1/vitalis/consents", { headers: pid })).json(),
    ).toMatchObject({
      data: { wearableSync: false },
    });

    const obs = await req("/api/v1/vitalis/observations", {
      method: "POST",
      headers: pid,
      body: [
        {
          id: "obs_1",
          metricCode: "weekly_activity_minutes",
          metricName: "Activity",
          valueNumeric: 160,
          unit: "min",
          observedStartUtc: "2026-11-20T09:00:00Z",
          sourceType: "patient_reported",
          quality: "unverified",
        },
        {
          id: "obs_2",
          metricCode: "weekly_strength_sessions",
          metricName: "Strength",
          valueNumeric: 2,
          unit: "sessions",
          observedStartUtc: "2026-11-20T09:00:00Z",
          sourceType: "patient_reported",
          quality: "unverified",
        },
        {
          id: "obs_3",
          metricCode: "sleep_hours_average",
          metricName: "Sleep",
          valueNumeric: 7,
          unit: "hours",
          observedStartUtc: "2026-11-20T09:00:00Z",
          sourceType: "patient_reported",
          quality: "unverified",
        },
        {
          id: "obs_4",
          metricCode: "activity_adherence_percent",
          metricName: "Adherence",
          valueNumeric: 80,
          unit: "%",
          observedStartUtc: "2026-11-20T09:00:00Z",
          sourceType: "patient_reported",
          quality: "unverified",
        },
        {
          id: "obs_5",
          metricCode: "fatigue_rating",
          metricName: "Fatigue",
          valueNumeric: 3,
          unit: "score",
          observedStartUtc: "2026-11-20T09:00:00Z",
          sourceType: "patient_reported",
          quality: "unverified",
        },
        {
          id: "obs_6",
          metricCode: "exercise_symptoms_reported",
          metricName: "Symptoms",
          valueNumeric: 0,
          unit: "flag",
          observedStartUtc: "2026-11-20T09:00:00Z",
          sourceType: "patient_reported",
          quality: "unverified",
        },
      ],
    });
    expect(obs.status).toBe(201);
    expect(
      (
        await req("/api/v1/vitalis/observations", {
          method: "POST",
          headers: pid,
          body: { metricKey: "weekly_activity_minutes", value: 99999 },
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await req("/api/v1/vitalis/wearables/sync", {
          method: "POST",
          headers: pid,
          body: { samples: [] },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req("/api/v1/vitalis/copilot/chat", {
          method: "POST",
          headers: pid,
          body: { message: "hba1c" },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req("/api/v1/vitalis/doctor-summary/export", {
          method: "POST",
          headers: pid,
          body: { format: "pdf" },
        })
      ).status,
    ).toBe(200);

    // Production environment blocks all fixture routes (503) + ABDM/insurance/stt fixtures (503)
    expect(
      (await req("/api/v1/her/consent", { environment: "production" })).status,
    ).toBe(503);
    expect(
      (await req("/api/v1/vitalis/consents", { environment: "production" }))
        .status,
    ).toBe(503);
    expect(
      (
        await req("/api/v1/abdm/abha/verify", {
          method: "POST",
          body: {},
          environment: "production",
        })
      ).status,
    ).toBe(503);
    expect(
      (
        await req("/api/v1/insurance/coverage-eligibility/check", {
          method: "POST",
          body: {},
          environment: "production",
        })
      ).status,
    ).toBe(503);
    expect(
      (
        await req("/api/v1/intake/stt", {
          method: "POST",
          body: {},
          environment: "production",
        })
      ).status,
    ).toBe(503);

    // Validation & fail-closed checks on HER & Vitalis fixture routes
    for (const badReq of [
      ["/api/v1/her/cycles", "POST", { startDate: "not-a-date" }],
      ["/api/v1/her/symptoms", "POST", { pelvicPain: 999 }],
      ["/api/v1/her/doctor-summary", "POST", { periodDays: -5 }],
      ["/api/v1/her/consent", "POST", { her_anonymized_research: "yes" }],
      ["/api/v1/vitalis/profile", "PUT", { age: -10 }],
      ["/api/v1/vitalis/assessments", "POST", { template: 123 }],
      [
        "/api/v1/vitalis/assessments/missing-id/answers",
        "PATCH",
        { answers: "bad" },
      ],
      ["/api/v1/vitalis/scenarios/simulate", "POST", { sleepHours: -4 }],
    ] as const) {
      const [path, method, body] = badReq;
      const res = await req(path, { method, headers: pid, body });
      expect([400, 404, 422], `Expected 4xx on ${method} ${path}`).toContain(
        res.status,
      );
      expect(
        (await req(path, { method, body: {}, environment: "production" }))
          .status,
        `Expected 503 in production on ${method} ${path}`,
      ).toBe(503);
    }
  });

  it("verifies SYSTEM_JOB scheduled CBC maintenance tenant scoping, fail-closed config, and R2 retention", async () => {
    const db = openDb();
    await seedDemo(db);
    const oldDate = new Date(Date.now() - 40 * 86400000);
    const freshDate = new Date(Date.now() - 2 * 3600000);
    const objects = new Map<string, { key: string; uploaded: Date }>([
      [
        `demo/cbc/${crypto.randomUUID()}/${crypto.randomUUID()}`,
        { key: "", uploaded: oldDate },
      ],
      [
        `demo/cbc/${crypto.randomUUID()}/${crypto.randomUUID()}`,
        { key: "", uploaded: freshDate },
      ],
      [
        `other-org/cbc/${crypto.randomUUID()}/${crypto.randomUUID()}`,
        { key: "", uploaded: oldDate },
      ],
    ]);
    for (const [k, v] of objects) v.key = k;
    const deleted: string[] = [];
    const mockBucket = {
      list: async ({ prefix = "" }: { prefix?: string }) => ({
        objects: [...objects.values()].filter((o) => o.key.startsWith(prefix)),
        truncated: false,
        cursor: undefined,
      }),
      delete: async (k: string) => {
        deleted.push(k);
        objects.delete(k);
      },
    };
    await workerDefault.scheduled(
      {} as ScheduledController,
      {
        DB: db as unknown as D1Database,
        ENVIRONMENT: "test",
        CBC_DOCUMENTS: mockBucket as unknown as R2Bucket,
        CBC_MAINTENANCE_ORGS: "demo",
      } as never,
    );
    expect(deleted.length).toBe(1);
    expect(deleted[0]).toMatch(/^demo\/cbc\//);
    expect(
      [...objects.keys()].some((k) => k.startsWith("other-org/cbc/")),
    ).toBe(true);
    expect([...objects.keys()].some((k) => k.startsWith("demo/cbc/"))).toBe(
      true,
    );

    // Invalid tenant identifier fails closed
    await expect(
      workerDefault.scheduled(
        {} as ScheduledController,
        {
          DB: db as unknown as D1Database,
          ENVIRONMENT: "test",
          CBC_MAINTENANCE_ORGS: "bad org!",
        } as never,
      ),
    ).rejects.toThrow("Invalid CBC maintenance organization");

    // Missing R2 bucket in non-dev/production degrades cleanly without crash
    await expect(
      workerDefault.scheduled(
        {} as ScheduledController,
        {
          DB: db as unknown as D1Database,
          ENVIRONMENT: "production",
          CBC_MAINTENANCE_ORGS: "demo",
        } as never,
      ),
    ).resolves.toBeUndefined();
  });
});
