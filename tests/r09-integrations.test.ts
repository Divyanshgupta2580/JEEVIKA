import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { phase4Fixture } from "./phase4-fixture";

let fixture: Awaited<ReturnType<typeof phase4Fixture>>;
let admin: string;
let readOnly: string;

beforeAll(async () => {
  fixture = await phase4Fixture();
  admin = (await fixture.login("admin")).token;
  readOnly = (await fixture.login("admin", "other-org")).token;
});
afterAll(() => fixture.db.close());

const appointmentPrompt =
  "Explain how to confirm or reschedule a clinic appointment without including personal details.";
const gatewayBindings = {
  AI_LIVE_PROVIDER_ENABLED: "true",
  GEMINI_API_KEY: "synthetic-gemini-fixture",
  GROQ_API_KEY: "synthetic-groq-fixture",
  GEMINI_MODEL: "gemini-2.5-flash-lite",
  GROQ_SUPERVISOR_MODEL: "llama-3.1-8b-instant",
};

it("uses the fixed approved payload and distinguishes upstream and local cache hits", async () => {
  using outbound = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("generativelanguage.googleapis.com")) {
        return Response.json({
          candidates: [
            {
              content: {
                parts: [{ text: "Contact the clinic to reschedule." }],
              },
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
                approved: true,
                reason: "Safe administrative guidance",
                containsPhiOrClinicalAdvice: false,
              }),
            },
            finish_reason: "stop",
          },
        ],
      });
    });
  const check = () =>
    fixture.request("/prune/gateway/check", {
      token: admin,
      method: "POST",
      bindings: gatewayBindings,
    });
  const upstream = await check();
  expect(upstream.status).toBe(200);
  expect(await upstream.json()).toMatchObject({
    provenance: "AI_GATEWAY_UPSTREAM",
    upstreamCacheHit: false,
    latencyMs: expect.any(Number),
  });
  const local = await check();
  expect(await local.json()).toMatchObject({
    provenance: "LOCAL_CACHE",
    cached: true,
    latencyMs: expect.any(Number),
  });
  expect(outbound).toHaveBeenCalledTimes(2);
  const status = await fixture.request("/prune/status", {
    token: admin,
    bindings: gatewayBindings,
  });
  expect(await status.json()).toMatchObject({
    localCacheHits: 1,
    upstreamRequests: 1,
    upstreamFailures: 0,
    localAverageLatencyMs: expect.any(Number),
    upstreamAverageLatencyMs: expect.any(Number),
    measuredSavingsPaise: null,
  });
  const foreign = await fixture.request("/prune/status", { token: readOnly });
  expect(await foreign.json()).toMatchObject({
    localCacheHits: 0,
    upstreamCacheHits: 0,
    measuredSavingsPaise: null,
  });
  expect(
    (
      await fixture.request("/prune/gateway/check", {
        token: readOnly,
        method: "POST",
        bindings: gatewayBindings,
      })
    ).status,
  ).toBe(403);
});

it("fails closed for unconfigured environments, non-allowlisted prompts and provider redirects", async () => {
  using outbound = vi.spyOn(globalThis, "fetch").mockImplementation(
    async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "https://fixture.invalid/example" },
      }),
  );
  for (const bindings of [
    {},
    { ...gatewayBindings, AI_LIVE_PROVIDER_ENABLED: "false" },
    { ...gatewayBindings, ENVIRONMENT: "production" },
    { ...gatewayBindings, GEMINI_MODEL: "gpt-4o-mini" },
  ]) {
    expect(
      (
        await fixture.request("/prune/gateway/check", {
          token: admin,
          method: "POST",
          bindings,
        })
      ).status,
    ).toBe(503);
  }
  for (const [body, status] of [
    [{ prompt: "Synthetic non-allowlisted text" }, 503],
    [{ prompt: appointmentPrompt, other: "Additional synthetic text" }, 400],
  ] as const) {
    expect(
      (
        await fixture.request("/prune/gateway/chat", {
          token: admin,
          method: "POST",
          bindings: gatewayBindings,
          body,
        })
      ).status,
    ).toBe(status);
  }
  expect(outbound).not.toHaveBeenCalled();
  const redirected = await fixture.request("/prune/gateway/check", {
    token: admin,
    method: "POST",
    bindings: { ...gatewayBindings, GEMINI_API_KEY: "redirect-fixture" },
  });
  expect(redirected.status).toBe(503);
  expect(outbound).toHaveBeenCalledTimes(1);
});

it("deduplicates Maritime simulation retries atomically without outbound activity", async () => {
  using outbound = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.error());
  const key = crypto.randomUUID();
  const options = {
    token: admin,
    method: "POST",
    body: { mode: "simulation" },
    idempotencyKey: key,
  };
  const replies = await Promise.all([
    fixture.request("/maritime/mesh/audit-all", options),
    fixture.request("/maritime/mesh/audit-all", options),
  ]);
  expect(replies.map((reply) => reply.status).sort()).toEqual([200, 201]);
  expect(
    (await fixture.request("/maritime/agents/agent-sentinel-01/run", options))
      .status,
  ).toBe(409);
  const history = await fixture.request("/maritime/telemetry", {
    token: admin,
  });
  expect(await history.json()).toMatchObject({
    source: "SIMULATION",
    logs: expect.any(Array),
  });
  const rows = await fixture.db
    .prepare("SELECT COUNT(*) AS count FROM swarm_activity WHERE org_id = ?")
    .bind("demo")
    .first<{ count: number }>();
  expect(rows?.count).toBe(3);
  const foreign = await fixture.request("/maritime/telemetry", {
    token: readOnly,
  });
  expect(await foreign.json()).toEqual({ source: "SIMULATION", logs: [] });
  const status = await fixture.request("/maritime/status", { token: admin });
  expect(await status.json()).toMatchObject({
    status: "UNAVAILABLE",
    remoteWorkflow: "UNAPPROVED",
  });
  expect(outbound).not.toHaveBeenCalled();
});

it("exposes ABHA and PM-JAY solely as labelled demo fixtures", async () => {
  for (const [path, body] of [
    ["/abdm/abha/verify", { abha_number: "91-4829-1029-4821" }],
    [
      "/insurance/coverage-eligibility/check",
      { abha_number: "91-4829-1029-4821", patient_id: "pat-048291" },
    ],
  ] as const) {
    const production = await fixture.request(path, {
      method: "POST",
      body,
      bindings: { ENVIRONMENT: "production" },
    });
    expect(production.status).toBe(503);
    expect(await production.clone().json()).toMatchObject({
      status: "UNAVAILABLE",
    });
    expect(await production.text()).not.toContain(body.abha_number);
    const demo = await fixture.request(path, { method: "POST", body });
    expect(demo.status).toBe(200);
    expect(demo.headers.get("X-Jeevika-Provenance")).toBe("synthetic-demo");
    expect(await demo.json()).toMatchObject({
      verified: false,
      source: "SIMULATION",
    });
    const unknown = await fixture.request(path, {
      method: "POST",
      body: { ...body, abha_number: "synthetic-unknown" },
    });
    expect(unknown.status).toBe(404);
  }
});

it("keeps free-text translation and retired SOAP off-provider and labels sample speech", async () => {
  using outbound = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.error());
  const bindings = {
    ENVIRONMENT: "production",
    SARVAM_API_KEY: "synthetic-fixture",
    GROQ_API_KEY: "synthetic-fixture",
  };
  const text = "Optional annotation from Sample Clinic";
  const translated = await fixture.request("/intake/translate", {
    method: "POST",
    body: { text },
    bindings,
  });
  expect(await translated.json()).toMatchObject({
    original: text,
    clinicalTranslation: text,
    source: "verbatim",
  });
  const matching = await fixture.request("/intake/translate", {
    method: "POST",
    body: { text: "Sample input with a fever keyword" },
    bindings,
  });
  expect(await matching.json()).toMatchObject({
    original: "Sample input with a fever keyword",
    clinicalTranslation: "Local keyword match: Fever or chills terms",
    source: "clinical-lexicon",
  });
  const soap = await fixture.request("/intake/soap", {
    method: "POST",
    body: { complaint: text },
    bindings,
  });
  expect(soap.status).toBe(503);
  const unavailable = await fixture.request("/intake/stt", {
    method: "POST",
    bindings,
  });
  expect(unavailable.status).toBe(503);
  expect(await unavailable.json()).not.toHaveProperty("transcript");
  const sample = await fixture.request("/intake/stt", { method: "POST" });
  expect(await sample.json()).toMatchObject({ source: "SIMULATION" });
  expect(outbound).not.toHaveBeenCalled();
});

it("fails closed if the fixed speech prompt receives a provider redirect", async () => {
  using outbound = vi.spyOn(globalThis, "fetch").mockImplementation(
    async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "https://fixture.invalid/voice" },
      }),
  );
  const audio = await fixture.request("/kiosk/speech/hi/language", {
    bindings: { SARVAM_API_KEY: "synthetic-fixture" },
  });
  expect(audio.status).toBe(503);
  expect(outbound).toHaveBeenCalledTimes(1);
  expect(outbound).toHaveBeenCalledWith(
    "https://api.sarvam.ai/text-to-speech",
    expect.objectContaining({
      method: "POST",
      redirect: "manual",
    }),
  );
});
