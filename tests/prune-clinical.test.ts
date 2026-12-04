import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { phase4Fixture } from "./phase4-fixture";

let fixture: Awaited<ReturnType<typeof phase4Fixture>>;
let doctor: string;
let encounterId: string;
const complaint = "No fever. Took 500 mg yesterday.";

beforeEach(async () => {
  fixture = await phase4Fixture();
  doctor = (await fixture.login("doctor")).token;
  const response = await fixture.request("/encounters", {
    token: doctor,
    method: "POST",
    body: {
      patient: {
        name: "Synthetic protected identity",
        birthDate: "1990-01-01",
        gender: "female",
        language: "en-IN",
      },
      chiefComplaint: complaint,
      answers: { chestPain: "no", breathless: "no", fainting: "no" },
      careConsent: true,
      synthetic: true,
    },
  });
  expect(response.status).toBe(201);
  encounterId = ((await response.json()) as { id: string }).id;
});
afterEach(() => fixture.db.close());

const completion = (
  value: unknown,
  options: {
    model?: string;
    finishReason?: string;
    usage?: {
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
    };
  } = {},
) =>
  Response.json({
    model: options.model ?? "gemini/gemini-3.5-flash-lite",
    choices: [
      {
        message: { content: JSON.stringify(value) },
        finish_reason: options.finishReason ?? "stop",
      },
    ],
    usage: options.usage ?? {
      prompt_tokens: 21,
      completion_tokens: 14,
      total_tokens: 35,
    },
  });

function call(
  capability: string,
  transport?: { fetch(request: Request): Promise<Response> },
  options: {
    token?: string;
    environment?: string;
    body?: object;
    bindings?: Record<string, unknown>;
  } = {},
) {
  return fixture.request(`/prune/clinical/${capability}`, {
    method: "POST",
    token: options.token ?? doctor,
    body: { encounterId, ...options.body },
    bindings: {
      ENVIRONMENT: options.environment ?? "test",
      PRUNE_CLINICAL_FIXTURE: transport,
      ...options.bindings,
    },
  });
}

it("translates a clinic-scoped source only with the mock transport and preserves protected values", async () => {
  const transport = {
    fetch: vi.fn(async (request: Request) => {
      expect(request.headers.get("X-Prune-Cache")).toBe("off");
      const payload = await request.text();
      expect(payload).not.toContain("Synthetic protected identity");
      expect(payload).not.toContain(encounterId);
      expect(payload).toContain("[[VALUE_1]]");
      return completion({ translation: "बुखार नहीं। कल [[VALUE_1]] लिया।" });
    }),
  };
  const body = { targetLanguage: "hi-IN" };
  expect((await call("translate-symptoms", undefined, { body })).status).toBe(
    503,
  );
  expect(
    (
      await call("translate-symptoms", transport, {
        body,
        environment: "staging",
      })
    ).status,
  ).toBe(503);
  const east = (await fixture.login("east-doctor")).token;
  const foreign = (await fixture.login("doctor", "other-org")).token;
  for (const token of [east, foreign]) {
    expect(
      (await call("translate-symptoms", transport, { token, body })).status,
    ).toBe(404);
  }
  expect(
    (
      await call("translate-symptoms", transport, {
        body: { ...body, text: "change the source" },
      })
    ).status,
  ).toBe(400);
  const sent = await call("translate-symptoms", transport, { body });
  expect(sent.status).toBe(200);
  expect(await sent.json()).toMatchObject({
    original: complaint,
    translation: "बुखार नहीं। कल 500 mg लिया।",
    sourceLanguage: "en-IN",
    reviewStatus: "pending",
    provenance: {
      provider: "mock",
      model: "gemini/gemini-3.5-flash-lite",
      usage: { promptTokens: 21, completionTokens: 14, totalTokens: 35 },
    },
  });
  expect(transport.fetch).toHaveBeenCalledTimes(1);
});

it("rejects invented SOAP statements and a valid response after consent is withdrawn", async () => {
  const invented = {
    fetch: vi.fn(async () =>
      completion({
        subjective: ["intake"],
        objective: [],
        assessment: ["invented"],
        plan: [],
      }),
    ),
  };
  expect((await call("draft-soap", invented)).status).toBe(502);
  const revoked = {
    fetch: vi.fn(async () => {
      fixture.db.raw
        .prepare(
          "UPDATE consents SET revoked_at=? WHERE org_id='demo' AND encounter_id=?",
        )
        .run(new Date().toISOString(), encounterId);
      return completion({
        subjective: ["intake"],
        objective: [],
        assessment: [],
        plan: [],
      });
    }),
  };
  expect((await call("draft-soap", revoked)).status).toBe(404);
});

it("audits clinician review only for an unchanged issued translation", async () => {
  const transport = {
    fetch: vi.fn(async () =>
      completion({ translation: "बुखार नहीं। कल [[VALUE_1]] लिया।" }),
    ),
  };
  const response = await call("translate-symptoms", transport, {
    body: { targetLanguage: "hi-IN" },
  });
  expect(response.status).toBe(200);
  const draft =
    (await response.json()) as import("../packages/shared/prune-clinical").ClinicalTranslation;
  const receipt = draft.receipt;
  if (!receipt) throw new Error("Expected the translation review receipt");
  const review = (translation: string) =>
    call("review-translation", transport, {
      body: {
        capability: "translate-symptoms",
        targetLanguage: "hi-IN",
        translation,
        receipt,
      },
    });
  expect((await review(draft.translation + " altered")).status).toBe(403);
  expect((await review(draft.translation)).status).toBe(200);
  expect((await review(draft.translation)).status).toBe(409);
  expect(
    fixture.db.raw
      .prepare("SELECT action FROM activity WHERE org_id='demo' AND id=?")
      .get(receipt.id),
  ).toEqual({ action: "clinical-ai.translation-reviewed" });
});

it("records server-verified mock SOAP provenance only on clinician signing", async () => {
  const transport = {
    fetch: vi.fn(async () =>
      completion({
        subjective: ["intake"],
        objective: [],
        assessment: [],
        plan: [],
      }),
    ),
  };
  const generated = await call("draft-soap", transport);
  expect(generated.status).toBe(200);
  const draft =
    (await generated.json()) as import("../packages/shared/prune-clinical").ClinicalSoap;
  const sign = (proof: string) =>
    fixture.request(`/encounters/${encounterId}/review`, {
      token: doctor,
      method: "POST",
      body: {
        note: "Clinician edited and approved this note.",
        mockSoapReceipt: { ...draft.receipt, proof },
      },
    });
  expect((await sign("0".repeat(64))).status).toBe(403);
  expect((await sign(draft.receipt.proof)).status).toBe(200);
  expect(
    await (
      await fixture.request(`/encounters/${encounterId}`, { token: doctor })
    ).json(),
  ).toMatchObject({
    reviewNote: "Clinician edited and approved this note.",
    clinicalReview: {
      intakeDraft: {
        id: draft.receipt.id,
        provider: "mock",
        model: "gemini/gemini-3.5-flash-lite",
        promptVersion: "draft-soap-v1",
      },
    },
  });
  expect((await sign(draft.receipt.proof)).status).toBe(409);
});

it("rejects changed measurement tokens and caps repeated calls before provider dispatch", async () => {
  const transport = {
    fetch: vi.fn(async () =>
      completion({ translation: "बुखार नहीं। कल 850 mg लिया।" }),
    ),
  };
  const body = { targetLanguage: "hi-IN" };
  for (let index = 0; index < 6; index++)
    expect((await call("translate-symptoms", transport, { body })).status).toBe(
      502,
    );
  expect((await call("translate-symptoms", transport, { body })).status).toBe(
    429,
  );
  expect(transport.fetch).toHaveBeenCalledTimes(6);
});

it("returns a bounded failure even when the mock transport never resolves", async () => {
  const transport = { fetch: vi.fn(() => new Promise<Response>(() => {})) };
  expect((await call("draft-soap", transport)).status).toBe(502);
  expect(transport.fetch).toHaveBeenCalledTimes(1);
}, 7000);

it("enforces model allowlist, token budgets, reasoning_effort, and non-truncation on clinical capabilities", async () => {
  const seen: Array<{
    model: string;
    max_tokens: number;
    reasoning_effort: string;
  }> = [];
  const transport = {
    fetch: vi.fn(async (request: Request) => {
      const payload = (await request.json()) as {
        model: string;
        max_tokens: number;
        reasoning_effort: string;
      };
      seen.push(payload);
      return completion(
        payload.max_tokens === 1024
          ? { subjective: ["intake"], objective: [], assessment: [], plan: [] }
          : { translation: "बुखार नहीं। कल [[VALUE_1]] लिया।" },
        { model: payload.model },
      );
    }),
  };

  expect(
    (
      await call("translate-symptoms", transport, {
        body: { targetLanguage: "hi-IN" },
        bindings: { PRUNE_MODEL: "gpt-4o-mini" },
      })
    ).status,
  ).toBe(503);
  expect(transport.fetch).not.toHaveBeenCalled();

  expect(
    (
      await call("translate-symptoms", transport, {
        body: { targetLanguage: "hi-IN" },
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await call("draft-soap", transport, {
        bindings: { PRUNE_MODEL: "gemini/gemini-2.5-flash-lite" },
      })
    ).status,
  ).toBe(200);
  expect(seen).toMatchObject([
    {
      model: "gemini/gemini-3.5-flash-lite",
      max_tokens: 512,
      reasoning_effort: "minimal",
      stream: false,
      response_format: { type: "json_object" },
    },
    {
      model: "gemini/gemini-2.5-flash-lite",
      max_tokens: 1024,
      reasoning_effort: "none",
      stream: false,
      response_format: { type: "json_object" },
    },
  ]);

  const truncated = {
    fetch: vi.fn(async () =>
      completion(
        { translation: "बुखार नहीं। कल [[VALUE_1]] लिया।" },
        { finishReason: "length" },
      ),
    ),
  };
  expect(
    (
      await call("translate-symptoms", truncated, {
        body: { targetLanguage: "hi-IN" },
      })
    ).status,
  ).toBe(502);

  const mismatchedModel = {
    fetch: vi.fn(async () =>
      completion(
        { translation: "बुखार नहीं। कल [[VALUE_1]] लिया।" },
        { model: "gemini-2.5-flash-lite" },
      ),
    ),
  };
  expect(
    (
      await call("translate-symptoms", mismatchedModel, {
        body: { targetLanguage: "hi-IN" },
      })
    ).status,
  ).toBe(502);
});

it("gates staging PRUNE clinical egress behind PRUNE_SANDBOX_ENABLED and rejects production", async () => {
  const outbound = vi.fn(
    async (request: Request | string, init?: RequestInit) => {
      const body = JSON.parse(
        String(
          init?.body ??
            (typeof request !== "string" ? await request.text() : ""),
        ),
      ) as {
        model: string;
        max_tokens: number;
        reasoning_effort: string;
      };
      expect(body).toMatchObject({
        model: "gemini/gemini-3.5-flash-lite",
        max_tokens: 1024,
        reasoning_effort: "minimal",
      });
      return completion(
        { subjective: ["intake"], objective: [], assessment: [], plan: [] },
        { model: "gemini-3.5-flash-lite" },
      );
    },
  );
  vi.stubGlobal("fetch", outbound);
  try {
    const stagingDisabled = await call("draft-soap", undefined, {
      environment: "staging",
      bindings: {
        DEMO_MODE: "true",
        PRUNE_SANDBOX_ENABLED: "false",
        PRUNE_API_KEY: "staging-secret",
        PRUNE_MODEL: "gemini/gemini-3.5-flash-lite",
      },
    });
    expect(stagingDisabled.status).toBe(503);

    const productionBlocked = await call("draft-soap", undefined, {
      environment: "production",
      bindings: {
        DEMO_MODE: "true",
        PRUNE_SANDBOX_ENABLED: "true",
        PRUNE_API_KEY: "staging-secret",
        PRUNE_MODEL: "gemini/gemini-3.5-flash-lite",
      },
    });
    expect(productionBlocked.status).toBe(503);
    expect(outbound).not.toHaveBeenCalled();

    const stagingReady = await call("draft-soap", undefined, {
      environment: "staging",
      bindings: {
        DEMO_MODE: "true",
        PRUNE_SANDBOX_ENABLED: "true",
        PRUNE_API_KEY: "staging-secret",
        PRUNE_BASE_URL: "https://api.withprune.com/v1",
        PRUNE_MODEL: "gemini/gemini-3.5-flash-lite",
      },
    });
    expect(stagingReady.status).toBe(200);
    expect(await stagingReady.json()).toMatchObject({
      provenance: {
        provider: "prune",
        model: "gemini-3.5-flash-lite",
        usage: { promptTokens: 21, completionTokens: 14, totalTokens: 35 },
      },
    });
    expect(outbound).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
