import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tokenHash } from "../backend/src/security";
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
  const wrongSection = {
    fetch: vi.fn(async () =>
      completion({
        subjective: ["intake"],
        objective: ["intake"],
        assessment: [],
        plan: [],
      }),
    ),
  };
  expect((await call("draft-soap", wrongSection)).status).toBe(502);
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
  const sign = (proof: string, version = draft.receipt.version) =>
    fixture.request(`/encounters/${encounterId}/review`, {
      token: doctor,
      method: "POST",
      body: {
        note: "Clinician edited and approved this note.",
        mockSoapReceipt: { ...draft.receipt, proof, version },
      },
    });
  expect((await sign("0".repeat(64))).status).toBe(403);
  expect(
    (
      await sign(
        draft.receipt.proof,
        draft.receipt.version.replace(/1000$/, "1001"),
      )
    ).status,
  ).toBe(403);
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

    for (const digest of [undefined, "0".repeat(64)]) {
      const staged = await call("draft-soap", undefined, {
        environment: "staging",
        bindings: {
          DEMO_MODE: "true",
          PRUNE_SANDBOX_ENABLED: "true",
          PRUNE_API_KEY: "fixture-only",
          PRUNE_BASE_URL: "https://api.withprune.com/v1",
          PRUNE_MODEL: "gemini/gemini-3.5-flash-lite",
          PRUNE_APPROVED_CLINICAL_PAYLOAD_SHA256: digest,
        },
      });
      expect(staged.status).toBe(503);
    }
    expect(outbound).not.toHaveBeenCalled();
    let wireBody = "";
    expect(
      (
        await call("draft-soap", {
          async fetch(request) {
            wireBody = await request.text();
            return completion({
              subjective: ["intake"],
              objective: [],
              assessment: [],
              plan: [],
            });
          },
        })
      ).status,
    ).toBe(200);
    expect(wireBody).toContain("draft-soap");
    const approved = await call("draft-soap", undefined, {
      environment: "staging",
      bindings: {
        DEMO_MODE: "true",
        PRUNE_SANDBOX_ENABLED: "true",
        PRUNE_API_KEY: "fixture-only",
        PRUNE_BASE_URL: "https://api.withprune.com/v1",
        PRUNE_MODEL: "gemini/gemini-3.5-flash-lite",
        PRUNE_APPROVED_CLINICAL_PAYLOAD_SHA256: await tokenHash(wireBody),
      },
    });
    expect(approved.status).toBe(200);
    expect(outbound).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("protects clinical-note structured dosing/routes/allergies, surfaces domain warnings, and enforces kiosk care revocation", async () => {
  const clinicalNote =
    "Possible gout flare. Deny fever; Penicillin allergy. Tab. Febuxostat 40 mg PO OD for 14 days.";
  const reviewRes = await fixture.request(`/encounters/${encounterId}/review`, {
    token: doctor,
    method: "POST",
    body: {
      note: clinicalNote,
      details: {
        allergies: ["Penicillin"],
        icd11: {
          code: "FA25.0",
          system: "ICD-11 MMS",
          provenance: "clinician-entered",
        },
        vitals: { bloodPressure: "128/80", pulse: 76 },
      },
    },
  });
  expect(reviewRes.status).toBe(200);

  let seenPrompt = "";
  const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});
  try {
    const transport = {
      fetch: vi.fn(async (request: Request) => {
        seenPrompt = await request.text();
        expect(seenPrompt).not.toContain("Febuxostat");
        expect(seenPrompt).not.toContain("Penicillin");
        expect(seenPrompt).toContain("[[VALUE_");
        const parsedPayload = JSON.parse(seenPrompt) as {
          messages: Array<{ content: string }>;
        };
        const userJson = JSON.parse(
          parsedPayload.messages[1]?.content ?? "{}",
        ) as {
          source: string;
        };
        const tokens = userJson.source.match(/\[\[VALUE_\d+\]\]/g) ?? [];
        return completion({
          translation: `సమీక్ష: ${tokens.join(" ")}`.trim(),
        });
      }),
    };

    const noteRes = await call("translate-note", transport, {
      body: { targetLanguage: "te-IN" },
    });
    expect(noteRes.status).toBe(200);
    const noteBody = (await noteRes.json()) as {
      original: string;
      translation: string;
      warnings: string[];
      reviewStatus: string;
    };
    expect(noteBody.original).toBe(clinicalNote);
    expect(noteBody.translation).toContain("Tab. Febuxostat");
    expect(noteBody.translation).toContain("Penicillin");
    expect(noteBody.translation).toContain("40 mg");
    expect(noteBody.translation).toContain("PO");
    expect(noteBody.translation).toContain("OD");
    expect(noteBody.translation).toContain("14 days");
    expect(noteBody.reviewStatus).toBe("pending");
    expect(
      noteBody.warnings.some((w) =>
        w.includes("do not guarantee medical accuracy"),
      ),
    ).toBe(true);
    expect(noteBody.warnings.some((w) => w.includes("allergy"))).toBe(true);
    expect(
      noteBody.warnings.some((w) => w.includes("duration, route, frequency")),
    ).toBe(true);
    expect(noteBody.warnings.some((w) => w.includes("uncertainty"))).toBe(true);

    // Token logs never expose raw clinical notes or patient prompts.
    for (const logged of consoleSpy.mock.calls.flat()) {
      expect(String(logged)).not.toContain("Penicillin");
      expect(String(logged)).not.toContain("Febuxostat");
      expect(String(logged)).not.toContain(clinicalNote);
    }

    // Reject altered English translation that drops negation.
    const dropNegation = {
      fetch: vi.fn(async () =>
        completion({
          translation: "Fever present. Took [[VALUE_1]] yesterday.",
        }),
      ),
    };
    expect(
      (
        await call("translate-symptoms", dropNegation, {
          body: { targetLanguage: "en-IN" },
        })
      ).status,
    ).toBe(502);

    // Care consent withdrawal blocks clinical AI translation immediately.
    const revokeRes = await fixture.request(
      `/encounters/${encounterId}/revoke`,
      {
        token: doctor,
        method: "POST",
      },
    );
    expect(revokeRes.status).toBe(200);
    expect(
      (
        await call("translate-note", transport, {
          body: { targetLanguage: "te-IN" },
        })
      ).status,
    ).toBe(404);
  } finally {
    consoleSpy.mockRestore();
  }
});

it("generates evidence-bound SOAP S/O/A/P drafts, rejects tool_calls/prompt-injection, and supports reviewed recovery fallback", async () => {
  // Reject unexpected tool_calls injected in provider response.
  const injectedToolCall = {
    fetch: vi.fn(async () =>
      Response.json({
        model: "gemini/gemini-3.5-flash-lite",
        choices: [
          {
            message: {
              content:
                '{"subjective":["intake"],"objective":[],"assessment":[],"plan":[]}',
              tool_calls: [{ id: "evil" }],
            },
            finish_reason: "stop",
          },
        ],
      }),
    ),
  };
  expect((await call("draft-soap", injectedToolCall)).status).toBe(502);

  // Add nurse intake / doctor encounter review to exercise S/O/A sections?
  // Note: status must remain 'waiting' for draft-soap; simulate pre-sign reviewed details + waiting status or direct clinical_reviews + pharmacy-consented prescription.
  fixture.db.raw
    .prepare(
      "INSERT INTO clinical_reviews (org_id,encounter_id,revision,actor_id,reviewed_at,note,details_json) VALUES ('demo',?,1,?,?,'Pre-sign vitals',?)",
    )
    .run(
      encounterId,
      "doctor",
      new Date().toISOString(),
      JSON.stringify({
        allergies: ["Sulfa"],
        complementaryMedicines: [],
        icd11: {
          code: "MG26",
          system: "ICD-11 MMS",
          provenance: "clinician-entered",
        },
        vitals: { bloodPressure: "120/78", pulse: 72 },
      }),
    );

  const soapTransport = {
    fetch: vi.fn(async (request: Request) => {
      const payload = JSON.parse(await request.text()) as {
        messages: Array<{ content: string }>;
      };
      const userJson = JSON.parse(payload.messages[1]?.content ?? "{}") as {
        evidence: Array<{ id: string }>;
      };
      expect(userJson.evidence.map((e) => e.id)).toEqual([
        "intake",
        "vitals",
        "assessment",
      ]);
      return completion({
        subjective: ["intake"],
        objective: ["vitals"],
        assessment: ["assessment"],
        plan: [],
      });
    }),
  };
  const soapRes = await call("draft-soap", soapTransport);
  expect(soapRes.status).toBe(200);
  const soapBody = (await soapRes.json()) as {
    subjective: { text: string; source: { field: string } } | null;
    objective: { text: string; source: { field: string } } | null;
    assessment: { text: string; source: { field: string } } | null;
    plan: unknown;
    reviewStatus: string;
  };
  expect(soapBody.reviewStatus).toBe("pending");
  expect(soapBody.subjective?.text).toBe(complaint);
  expect(soapBody.objective?.text).toContain("BP 120/78");
  expect(soapBody.objective?.source.field).toBe("clinicalVitals");
  expect(soapBody.assessment?.text).toContain("ICD-11 MG26");
  expect(soapBody.plan).toBeNull();
});

it("serves clinician-reviewed multilingual recovery template fallback when AI is unavailable", async () => {
  const req: typeof fixture.request = (path, options) =>
    fixture.request(path, {
      ...options,
      bindings: { PLATFORM_SUPER_ADMINS: "", ...options?.bindings },
    });
  const {
    r06Dispense,
    r06Patient,
    r06ReviewedVisit,
    r06Sku,
    r06Stock,
    r06Home,
    r06Staff,
  } = await import("./r06-fixture");
  const admin = (await r06Staff(req, "admin")).token;
  const cashier = (await r06Staff(req, "cashier")).token;
  const visit = await r06ReviewedVisit(req, doctor);
  await r06Stock(req, admin, cashier);
  await r06Dispense(req, doctor, cashier, visit.id);
  await req(`/clinical/recovery/${visit.id}`, {
    token: doctor,
    method: "POST",
    body: { expiresOn: "2099-10-01", criterion: "sustained-systolic-v1" },
  });

  // Live AI is unavailable (no PRUNE_CLINICAL_FIXTURE, sandbox disabled) -> explain-recovery returns 503
  const aiUnavailable = await req("/prune/clinical/explain-recovery", {
    token: doctor,
    method: "POST",
    body: {
      encounterId: visit.id,
      skuId: r06Sku.id,
      targetLanguage: "te-IN",
    },
  });
  expect(aiUnavailable.status).toBe(503);

  // Reviewed template fallback succeeds without AI provider while requiring explicit clinician publish
  const fallbackRes = await req("/prune/clinical/fallback-recovery", {
    token: doctor,
    method: "POST",
    body: {
      encounterId: visit.id,
      skuId: r06Sku.id,
      targetLanguage: "te-IN",
    },
  });
  expect(fallbackRes.status).toBe(200);
  const fallback =
    (await fallbackRes.json()) as import("../packages/shared/prune-clinical").ClinicalTranslation;
  expect(fallback.provenance.provider).toBe("template");
  expect(fallback.original).toBe("Synthetic directions");
  expect(fallback.translation).toContain("Synthetic directions");
  expect(fallback.reviewStatus).toBe("pending");

  const publishRes = await req("/prune/clinical/publish-recovery", {
    token: doctor,
    method: "POST",
    body: {
      encounterId: visit.id,
      skuId: r06Sku.id,
      targetLanguage: "te-IN",
      translation: fallback.translation,
      receipt: fallback.receipt,
    },
  });
  expect(publishRes.status).toBe(200);

  const patient = (await r06Patient(req, "home")).token;
  const explanations = await (
    await req(`${r06Home}/recovery-explanations?locale=te-IN`, {
      token: patient,
    })
  ).json();
  expect(explanations).toMatchObject({
    locale: "te-IN",
    explanations: [{ explanation: fallback.translation }],
  });
});

it("rejects stale SOAP draft receipts when preloaded waiting pharmacy evidence changes before or during review write", async () => {
  const now = new Date().toISOString();
  const encounterRow = fixture.db.raw
    .prepare(
      "SELECT clinic_id FROM encounters WHERE org_id = 'demo' AND id = ?",
    )
    .get(encounterId) as { clinic_id: string };
  fixture.db.raw
    .prepare(
      `INSERT INTO sku (org_id, id, brand, salt, strength_mg, form, nti, schedule_h, gst_bps)
       VALUES ('demo', 'sku-wait-rx', 'AmoxyDemo 500', 'Amoxicillin', 500, 'tablet', 0, 0, 500)`,
    )
    .run();
  fixture.db.raw
    .prepare(
      `INSERT INTO encounter_permissions (org_id, encounter_id, purpose, granted_at, actor_id)
       VALUES ('demo', ?, 'pharmacy', ?, 'doctor')`,
    )
    .run(encounterId, now);
  // Simulate an unusual preloaded waiting encounter that already holds signed pharmacy evidence.
  fixture.db.raw
    .prepare(
      "UPDATE encounters SET status = 'reviewed' WHERE org_id = 'demo' AND id = ?",
    )
    .run(encounterId);
  fixture.db.raw
    .prepare(
      `INSERT INTO signed_prescriptions
         (org_id, id, encounter_id, clinic_id, signed_by, signed_at, signature_hash, note, allergies_json, clinical_snapshot_json)
       VALUES ('demo', 'rx-wait-1', ?, ?, 'doctor', ?, 'hash-wait-1', 'Preloaded waiting Rx', '[]', NULL)`,
    )
    .run(encounterId, encounterRow.clinic_id, now);
  fixture.db.raw
    .prepare(
      "UPDATE encounters SET status = 'waiting' WHERE org_id = 'demo' AND id = ?",
    )
    .run(encounterId);
  fixture.db.raw
    .prepare(
      `INSERT INTO prescription_lines
         (org_id, id, prescription_id, sku_id, units, course_end, directions, allow_equivalent)
       VALUES ('demo', 'line-wait-1', 'rx-wait-1', 'sku-wait-rx', 10, '2099-12-31', '1 tab BD x 5 days', 1)`,
    )
    .run();

  const transport = {
    fetch: vi.fn(async (request: Request) => {
      const payload = await request.text();
      expect(payload).toContain("signedPlan");
      expect(payload).not.toContain("AmoxyDemo 500");
      return completion({
        subjective: ["intake"],
        objective: [],
        assessment: [],
        plan: ["signedPlan"],
      });
    }),
  };

  const drafted = await call("draft-soap", transport);
  expect(drafted.status).toBe(200);
  const soap =
    (await drafted.json()) as import("../packages/shared/prune-clinical").ClinicalSoap;
  expect(soap.plan).toMatchObject({
    text: "AmoxyDemo 500 (1 tab BD x 5 days)",
    source: {
      encounterId,
      field: "signedDirections",
      version: now,
    },
  });

  // Case 1: Concurrent pharmacy withdrawal right before atomic INSERT INTO clinical_reviews
  // passes verifyMockSoapReceipt() and must still be rejected atomically inside the SQL write.
  const originalPrepare = fixture.db.prepare.bind(fixture.db);
  let injectedWithdrawal = false;
  vi.spyOn(fixture.db, "prepare").mockImplementation((sql: string) => {
    if (!injectedWithdrawal && sql.includes("INSERT INTO clinical_reviews")) {
      injectedWithdrawal = true;
      fixture.db.raw
        .prepare(
          `UPDATE encounter_permissions SET revoked_at = ?
           WHERE org_id = 'demo' AND encounter_id = ? AND purpose = 'pharmacy'`,
        )
        .run(new Date().toISOString(), encounterId);
    }
    return originalPrepare(sql);
  });

  const racedReview = await fixture.request(
    `/encounters/${encounterId}/review`,
    {
      token: doctor,
      method: "POST",
      body: {
        note: "Clinician review submitted while pharmacy consent just withdrew.",
        mockSoapReceipt: soap.receipt,
      },
    },
  );
  vi.restoreAllMocks();
  expect(injectedWithdrawal).toBe(true);
  expect(racedReview.status).toBe(409);
  expect(
    fixture.db.raw
      .prepare(
        "SELECT COUNT(*) AS n FROM clinical_reviews WHERE org_id = 'demo' AND encounter_id = ?",
      )
      .get(encounterId),
  ).toEqual({ n: 0 });

  // Case 2: Re-using a stale draft receipt after pharmacy evidence changed earlier is also rejected cleanly.
  const staleReview = await fixture.request(
    `/encounters/${encounterId}/review`,
    {
      token: doctor,
      method: "POST",
      body: {
        note: "Clinician review with stale pharmacy receipt.",
        mockSoapReceipt: soap.receipt,
      },
    },
  );
  expect([403, 409]).toContain(staleReview.status);
  expect(
    fixture.db.raw
      .prepare(
        "SELECT COUNT(*) AS n FROM clinical_reviews WHERE org_id = 'demo' AND encounter_id = ?",
      )
      .get(encounterId),
  ).toEqual({ n: 0 });

  // Re-drafting after pharmacy withdrawal excludes signedPlan and commits cleanly on sign-off.
  const redrafted = await call("draft-soap", {
    fetch: vi.fn(async () =>
      completion({
        subjective: ["intake"],
        objective: [],
        assessment: [],
        plan: [],
      }),
    ),
  });
  expect(redrafted.status).toBe(200);
  const freshSoap =
    (await redrafted.json()) as import("../packages/shared/prune-clinical").ClinicalSoap;
  expect(freshSoap.plan).toBeNull();
  expect(
    (
      await fixture.request(`/encounters/${encounterId}/review`, {
        token: doctor,
        method: "POST",
        body: {
          note: "Clinician review with refreshed grounded SOAP snapshot.",
          mockSoapReceipt: freshSoap.receipt,
        },
      })
    ).status,
  ).toBe(200);
});
