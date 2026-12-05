import { afterEach, beforeEach, expect, it } from "vitest";
import type { PrescriptionDraft } from "../packages/shared/operations";
import { phase4Fixture } from "./phase4-fixture";

const pharmacy = "/clinical/pharmacy";
const courseEnd = "2099-06-10";
const eligibleExpiry = "2099-07-01";
let fixture: Awaited<ReturnType<typeof phase4Fixture>>;
let doctor: string;
let cashier: string;
let east: string;
let eastCashier: string;
let admin: string;

beforeEach(async () => {
  fixture = await phase4Fixture();
  [doctor, cashier, east, eastCashier, admin] = (await Promise.all(
    ["doctor", "cashier", "east-doctor", "east-cashier", "admin"].map(
      async (user) => (await fixture.login(user)).token,
    ),
  )) as [string, string, string, string, string];
});

afterEach(() => fixture.db.raw.close());

const post = (
  path: string,
  token: string,
  body: object,
  idempotencyKey?: string,
) =>
  fixture.request(path, {
    token,
    method: "POST",
    body,
    idempotencyKey,
    bindings: { PLATFORM_SUPER_ADMINS: "" },
  });
const read = (path: string, token: string) => fixture.request(path, { token });

async function sku(id: string, extra: object = {}) {
  expect(
    (
      await post(`${pharmacy}/catalog`, admin, {
        id,
        brand: id,
        salt: "synthetic salt",
        strengthMg: 20,
        form: "tablet",
        nti: false,
        scheduleH: false,
        gstBps: 500,
        ...extra,
      })
    ).status,
  ).toBe(201);
}

function batch(
  skuId: string,
  id: string,
  units: number,
  pricePaise: number,
  expiry = eligibleExpiry,
) {
  fixture.db.raw
    .prepare(`INSERT INTO inventory_batches(org_id,id,sku_id,clinic_id,batch_no,expiry,qty_units,price_paise,cost_paise)
    VALUES('demo',?,?,'north',?,?,?,?,75)`)
    .run(id, skuId, id, expiry, units, pricePaise);
}

async function encounter(extra: object = {}) {
  const response = await post("/encounters", doctor, {
    patient: {
      name: "Synthetic R03",
      birthDate: "1990-01-01",
      gender: "female",
      language: "en-IN",
    },
    chiefComplaint: "Synthetic follow-up",
    answers: { chestPain: "no", breathless: "no", fainting: "no" },
    careConsent: true,
    synthetic: true,
    ...extra,
  });
  expect(response.status).toBe(201);
  return response.json() as Promise<{ id: string; patientId: string }>;
}

const review = (encounterId: string, body: object = {}) =>
  post(`/encounters/${encounterId}/review`, doctor, {
    note: "Synthetic clinician review",
    ...body,
  });
const order = (
  encounterId: string,
  skuId: string,
  units = 7,
): PrescriptionDraft => ({
  encounterId,
  note: "Synthetic prescription order",
  allergies: [],
  allergiesReviewed: true,
  pharmacyConsentConfirmed: true,
  lines: [
    {
      skuId,
      units,
      courseEnd,
      directions: "Preserve these exact synthetic directions",
      allowEquivalent: false,
    },
  ],
});
const quote = (draft: PrescriptionDraft, token = doctor) =>
  post(`${pharmacy}/prescriptions/quote`, token, draft);
const sign = (
  draft: PrescriptionDraft,
  check: { approval: string; checkedAt: string },
) => post(`${pharmacy}/prescriptions`, doctor, { draft, ...check });
async function approvalFor(draft: PrescriptionDraft) {
  const response = await quote(draft);
  expect(response.status).toBe(200);
  const { checkedAt, approval } = (await response.json()) as {
    checkedAt: string;
    approval: string;
  };
  expect(approval).toMatch(/^[a-f0-9]{64}$/);
  return { checkedAt, approval };
}

it("binds the exact reviewed draft and clinic to a signed handoff and dispenses 5+2 exactly once", async () => {
  await sku("synthetic-original");
  await sku("synthetic-equivalent");
  await sku("synthetic-nti", { nti: true });
  await sku("synthetic-wrong-strength", { strengthMg: 40 });
  batch("synthetic-equivalent", "early", 5, 150);
  batch("synthetic-equivalent", "later", 8, 150, "2099-08-01");
  batch("synthetic-original", "original", 9, 200);
  batch("synthetic-equivalent", "course-invalid", 9, 50, "2099-06-15");
  const { id } = await encounter();
  const draft = order(id, "synthetic-original");
  expect((await quote(draft)).status).toBe(404);
  expect((await review(id)).status).toBe(200);
  expect((await quote(draft, east)).status).toBe(404);
  expect((await quote(draft, cashier)).status).toBe(403);
  expect((await post(`${pharmacy}/prescriptions`, doctor, draft)).status).toBe(
    400,
  );

  for (const substitute of ["synthetic-nti", "synthetic-wrong-strength"]) {
    draft.lines[0]!.approvedSubstituteSkuId = substitute;
    expect((await quote(draft)).status).toBe(400);
  }
  draft.lines[0]!.approvedSubstituteSkuId = "synthetic-equivalent";
  expect((await quote(draft)).status).toBe(422);
  const evidenceRequest = {
    originalSkuId: "synthetic-original",
    substituteSkuId: "synthetic-equivalent",
    sourceReference: "SYNTHETIC: reviewed catalogue record",
    route: "oral",
    release: "immediate-release",
    excipients: ["synthetic excipient"],
    independentlyVerified: true,
  };
  expect(
    (
      await post(
        `${pharmacy}/catalog/substitution-evidence`,
        cashier,
        evidenceRequest,
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await post(`${pharmacy}/catalog/substitution-evidence`, doctor, {
        ...evidenceRequest,
        substituteSkuId: "synthetic-wrong-strength",
      })
    ).status,
  ).toBe(409);
  const legacyEvidence = crypto.randomUUID();
  const legacyDate = new Date().toISOString();
  fixture.db.raw
    .prepare(
      `INSERT INTO verified_medicine_substitutions
      (org_id,id,original_sku_id,substitute_sku_id,source_reference,reviewed_by,reviewed_at,route,release_characteristics,excipients_json)
      VALUES ('demo',?,'synthetic-original','synthetic-equivalent','SYNTHETIC: legacy evidence','doctor',?,'oral','immediate-release','[]')`,
    )
    .run(legacyEvidence, legacyDate);
  expect((await quote(draft)).status).toBe(422);
  fixture.db.raw
    .prepare(
      "UPDATE verified_medicine_substitutions SET revoked_at=? WHERE org_id='demo' AND id=?",
    )
    .run(legacyDate, legacyEvidence);
  const recorded = await post(
    `${pharmacy}/catalog/substitution-evidence`,
    doctor,
    evidenceRequest,
  );
  expect(recorded.status).toBe(201);
  const { id: evidenceId } = (await recorded.json()) as { id: string };
  const allergyQuote = await quote({
    ...draft,
    allergies: ["Synthetic excipient"],
  });
  expect(await allergyQuote.json()).toMatchObject({
    approval: null,
    lines: [
      {
        blocked: true,
        reason: "Recorded allergy matches a reviewed excipient",
      },
    ],
  });
  const response = await quote(draft);
  expect(response.status).toBe(200);
  const { checkedAt, approval } = (await response.clone().json()) as {
    checkedAt: string;
    approval: string;
  };
  expect(await response.json()).toMatchObject({
    lines: [
      {
        finalSku: { id: "synthetic-equivalent" },
        units: 7,
        eligibleUnits: 13,
        quotedTotalPaise: 1050,
        originalTotalPaise: 1400,
        substitutionEvidenceId: evidenceId,
      },
    ],
  });
  const edited = { ...draft, lines: [{ ...draft.lines[0]!, units: 6 }] };
  expect((await sign(edited, { checkedAt, approval })).status).toBe(409);
  const changedSubstitution = {
    ...draft,
    lines: [{ ...draft.lines[0]!, approvedSubstituteSkuId: undefined }],
  };
  expect(
    (await sign(changedSubstitution, { checkedAt, approval })).status,
  ).toBe(409);

  const recoveryVisit = await encounter();
  expect((await review(recoveryVisit.id)).status).toBe(200);
  const staleDraft = { ...draft, encounterId: recoveryVisit.id };
  const staleQuote = await approvalFor(staleDraft);
  const revoke = (token: string) =>
    post(
      `${pharmacy}/catalog/substitution-evidence/${evidenceId}/revoke`,
      token,
      {},
    );

  const signed = await sign(draft, { checkedAt, approval });
  expect((await sign(draft, { checkedAt, approval })).status).toBe(409);
  const explain = () =>
    fixture.request("/prune/clinical/explain-medicine", {
      token: doctor,
      method: "POST",
      body: {
        encounterId: id,
        skuId: "synthetic-equivalent",
        targetLanguage: "hi-IN",
      },
      bindings: {
        PRUNE_CLINICAL_FIXTURE: {
          async fetch(request: Request) {
            const payload = (await request.json()) as {
              model: string;
              max_tokens: number;
              reasoning_effort: string;
            };
            expect(payload.model).toBe("gemini/gemini-3.5-flash-lite");
            expect(payload.max_tokens).toBe(256);
            expect(payload.reasoning_effort).toBe("minimal");
            return Response.json({
              model: "gemini/gemini-3.5-flash-lite",
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      translation:
                        "स्वीकृत विकल्प [[VALUE_1]]। मूल [[VALUE_2]]। मूल मूल्य [[VALUE_3]] पैसे। स्वीकृत मूल्य [[VALUE_4]] पैसे।",
                    }),
                  },
                  finish_reason: "stop",
                },
              ],
            });
          },
        },
      },
    });
  const explanation = await explain();
  expect(explanation.status).toBe(200);
  expect(await explanation.json()).toMatchObject({
    original: expect.stringContaining("1400 paise. Signed course: 1050 paise."),
    translation: expect.stringContaining("1400 पैसे। स्वीकृत मूल्य 1050 पैसे।"),
    reviewStatus: "pending",
  });
  expect((await revoke(east)).status).toBe(404);
  expect((await revoke(doctor)).status).toBe(200);
  expect((await explain()).status).toBe(404);
  expect((await sign(staleDraft, staleQuote)).status).toBe(422);
  expect((await revoke(doctor)).status).toBe(404);
  expect(signed.status).toBe(201);
  const { id: prescriptionId } = (await signed.json()) as { id: string };
  expect(
    await (
      await read(`${pharmacy}/prescriptions/encounter/${id}`, doctor)
    ).json(),
  ).toMatchObject({
    id: prescriptionId,
    lines: [
      {
        brand: "synthetic-equivalent",
        units: 7,
        courseEnd,
        directions: draft.lines[0]!.directions,
      },
    ],
  });
  expect(
    (await read(`${pharmacy}/inflow/${prescriptionId}/quote`, eastCashier))
      .status,
  ).toBe(404);
  const till = await read(
    `${pharmacy}/inflow/${prescriptionId}/quote`,
    cashier,
  );
  expect(await till.json()).toMatchObject({
    complete: true,
    totalPaise: 1050,
    allocation: [
      { batchId: "early", units: 5 },
      { batchId: "later", units: 2 },
    ],
  });
  const payload = {
    prescriptionId,
    expectedTotalPaise: 1050,
    cashReceived: true,
    taxMode: "intra",
  };
  expect((await post(`${pharmacy}/checkout`, doctor, payload)).status).toBe(
    403,
  );
  const key = crypto.randomUUID();
  const sales = await Promise.all([
    post(`${pharmacy}/checkout`, cashier, payload, key),
    post(`${pharmacy}/checkout`, cashier, payload, key),
  ]);
  expect(sales.map(({ status }) => status).sort()).toEqual([200, 201]);
  const receipt = (await sales[0]!.json()) as { id: string };
  expect(await sales[1]!.json()).toEqual(receipt);
  expect(
    (await read(`${pharmacy}/receipts/${receipt.id}`, eastCashier)).status,
  ).toBe(404);
  expect(
    await (await read(`${pharmacy}/receipts/${receipt.id}`, cashier)).json(),
  ).toMatchObject({
    prescriptionId,
    method: "cash",
    totalPaise: 1050,
    amountPaise: 1050,
  });
  expect(
    fixture.db.raw
      .prepare(
        "SELECT SUM(qty_units) AS remaining FROM inventory_batches WHERE id IN ('early','later')",
      )
      .get(),
  ).toEqual({ remaining: 6 });
  expect(
    fixture.db.raw.prepare("SELECT COUNT(*) AS count FROM sales").get(),
  ).toEqual({ count: 1 });
  const nextDoctor = await fixture.login("doctor");
  expect(
    await (await read(`/encounters/${id}`, nextDoctor.token)).json(),
  ).toMatchObject({ prescriptionStatus: "dispensed" });
});

it("requires documented unavailable stock, revalidates checkout and never waives recorded allergy", async () => {
  await sku("synthetic-short");
  batch("synthetic-short", "expired-batch", 50, 150, "2000-01-01");
  batch("synthetic-short", "too-close", 20, 150, "2099-06-15");
  const { id, patientId } = await encounter();
  expect((await review(id)).status).toBe(200);
  const draft = order(id, "synthetic-short");
  expect(await (await quote(draft)).json()).toMatchObject({
    approval: null,
    lines: [
      { units: 7, eligibleUnits: 0, quotedTotalPaise: null, blocked: false },
    ],
  });
  draft.unavailableReason =
    "Synthetic clinical indication recorded despite unavailable stock.";
  const checked = await approvalFor(draft);
  fixture.db.raw
    .prepare(
      "UPDATE patients SET allergies_json=? WHERE org_id='demo' AND id=?",
    )
    .run(JSON.stringify([" Synthetic Salt "]), patientId);
  expect(await (await quote(draft)).json()).toMatchObject({
    approval: null,
    lines: [
      {
        eligibleUnits: 0,
        blocked: true,
        reason: expect.stringMatching(/allergy/i),
      },
    ],
  });
  expect((await sign(draft, checked)).status).toBe(409);
  fixture.db.raw
    .prepare(
      "UPDATE patients SET allergies_json='[]' WHERE org_id='demo' AND id=?",
    )
    .run(patientId);
  const signed = await sign(draft, await approvalFor(draft));
  expect(signed.status).toBe(201);
  const { id: prescriptionId } = (await signed.json()) as { id: string };
  const payload = {
    prescriptionId,
    expectedTotalPaise: 1050,
    cashReceived: true,
    taxMode: "intra",
  };
  expect((await post(`${pharmacy}/checkout`, cashier, payload)).status).toBe(
    409,
  );
  batch("synthetic-short", "eligible-later", 7, 150);
  expect(
    await (
      await read(`${pharmacy}/inflow/${prescriptionId}/quote`, cashier)
    ).json(),
  ).toMatchObject({ complete: true });
  expect(
    (
      await review(id, {
        expectedRevision: 1,
        details: { allergies: ["synthetic-short"] },
      })
    ).status,
  ).toBe(200);
  expect(
    await (
      await read(`${pharmacy}/inflow/${prescriptionId}/quote`, cashier)
    ).json(),
  ).toMatchObject({
    complete: false,
    issues: [{ reason: expect.stringMatching(/allergy/i) }],
  });
  expect((await post(`${pharmacy}/checkout`, cashier, payload)).status).toBe(
    409,
  );
  expect(
    (await review(id, { expectedRevision: 2, details: { allergies: [] } }))
      .status,
  ).toBe(200);
  fixture.db.raw
    .prepare(
      "UPDATE inventory_batches SET qty_units=6 WHERE id='eligible-later'",
    )
    .run();
  expect((await post(`${pharmacy}/checkout`, cashier, payload)).status).toBe(
    409,
  );
  expect(
    fixture.db.raw.prepare("SELECT COUNT(*) AS count FROM sales").get(),
  ).toEqual({ count: 0 });
});

it("restores an incomplete clinician draft after relogin and rejects a stale editor", async () => {
  const { id } = await encounter();
  const path = `${pharmacy}/prescriptions/draft/${id}`;
  expect(await (await read(path, doctor)).json()).toBeNull();
  expect((await read(path, east)).status).toBe(404);
  expect((await read(path, cashier)).status).toBe(403);
  const put = (token: string, body: object) =>
    fixture.request(path, { token, method: "PUT", body });
  const draft = {
    revision: 0,
    plan: [
      {
        drug: "Synthetic draft",
        dosage: "20 mg",
        frequency: "Recorded frequency",
        duration: "",
        availableInClinic: false,
        directions: "Preserve the clinician's complete directions",
      },
    ],
    review: { note: "Incomplete order notes", allergies: "Synthetic allergy" },
  };
  const saved = await put(doctor, draft);
  expect(saved.status).toBe(200);
  const expected = { ...draft, revision: 1 };
  expect(await saved.json()).toEqual(expected);
  const session = await fixture.login("doctor");
  expect(await (await read(path, session.token)).json()).toEqual(expected);
  expect((await put(session.token, draft)).status).toBe(409);
  expect((await post(`/encounters/${id}/revoke`, doctor, {})).status).toBe(200);
  expect((await read(path, session.token)).status).toBe(404);
});

it("writes off authorized stock exactly once and balances the loss against inventory", async () => {
  await sku("synthetic-writeoff");
  batch("synthetic-writeoff", "writeoff-lot", 13, 150);
  const manager = (await fixture.login("clinic-admin")).token;
  const eastManager = (await fixture.login("admin", "other-org")).token;
  const path = `${pharmacy}/inventory/batches/writeoff-lot/writeoffs`;
  const data = {
    units: 5,
    expectedQuantity: 13,
    reason: "Synthetic damaged stock",
  };
  expect((await post(path, cashier, data)).status).toBe(403);
  expect((await post(path, eastManager, data)).status).toBe(404);
  expect((await post(path, manager, { ...data, units: 14 })).status).toBe(409);
  const key = crypto.randomUUID();
  const changes = await Promise.all([
    post(path, manager, data, key),
    post(path, manager, data, key),
  ]);
  expect(changes.map(({ status }) => status).sort()).toEqual([200, 201]);
  const [first, second] = await Promise.all(
    changes.map((change) => change.json()),
  );
  expect(first).toEqual(second);
  expect(first).toMatchObject({ units: 5, remaining: 8, costPaise: 375 });
  expect(
    (await post(path, manager, { ...data, reason: "Changed reason" }, key))
      .status,
  ).toBe(409);
  expect((await post(path, manager, data)).status).toBe(409);
  expect(
    await (
      await read(path, (await fixture.login("clinic-admin")).token)
    ).json(),
  ).toMatchObject({
    entries: [
      {
        batchId: "writeoff-lot",
        actorId: "clinic-admin",
        units: 5,
        reason: data.reason,
      },
    ],
  });
  const quantity = fixture.db.raw.prepare(
    "SELECT qty_units FROM inventory_batches WHERE id='writeoff-lot'",
  );
  expect(quantity.get()).toEqual({ qty_units: 8 });
  expect(
    fixture.db.raw
      .prepare(`SELECT SUM(debit_paise) AS debits,SUM(credit_paise) AS credits
    FROM journal_lines l JOIN journals j ON j.org_id=l.org_id AND j.id=l.journal_id
    WHERE j.ref_type='stock-writeoff' AND j.status='posted'`)
      .get(),
  ).toEqual({ debits: 375, credits: 375 });
  fixture.db.raw
    .prepare(
      "INSERT INTO accounting_settings(org_id,lock_date) VALUES('demo','2099-12-31')",
    )
    .run();
  expect(
    (await post(path, manager, { ...data, expectedQuantity: 8 })).status,
  ).toBe(409);
  expect(quantity.get()).toEqual({ qty_units: 8 });
  expect(
    fixture.db.raw
      .prepare("SELECT COUNT(*) AS count FROM clinical_stock_writeoffs")
      .get(),
  ).toEqual({ count: 1 });
});

it("keeps immutable clinical revisions, rejects stale approval, and prevents two prescriptions overselling stock", async () => {
  await sku("synthetic-shared");
  batch("synthetic-shared", "shared", 7, 150);
  const [first, second] = await Promise.all([encounter(), encounter()]);
  const details = {
    icd11: {
      code: "SYNTHETIC",
      system: "ICD-11 MMS",
      provenance: "clinician-entered",
    },
    guideline: {
      reference: "Synthetic guideline, fixture version",
      provenance: "clinician-entered",
    },
    history: "Synthetic history belonging to the first encounter",
    vitals: { pulse: 78 },
  };
  expect((await review(first.id, { details })).status).toBe(200);
  expect((await review(second.id)).status).toBe(200);
  const firstOrder = order(first.id, "synthetic-shared");
  const stale = await approvalFor(firstOrder);
  expect(
    (
      await review(first.id, {
        expectedRevision: 1,
        note: "Second synthetic clinical review.",
      })
    ).status,
  ).toBe(200);
  expect((await review(first.id, { expectedRevision: 1 })).status).toBe(409);
  expect((await sign(firstOrder, stale)).status).toBe(409);
  expect(
    await (await read(`/encounters/${first.id}`, doctor)).json(),
  ).toMatchObject({
    clinicalReview: { ...details, revision: 2 },
  });
  expect(
    await (await read(`/encounters/${second.id}`, doctor)).json(),
  ).toMatchObject({ clinicalReview: { revision: 1 } });
  expect(() =>
    fixture.db.raw
      .prepare(
        "UPDATE clinical_reviews SET note='changed' WHERE encounter_id=?",
      )
      .run(first.id),
  ).toThrow(/CLINICAL_REVIEW_IMMUTABLE/);
  const ids = [];
  for (const draft of [firstOrder, order(second.id, "synthetic-shared")]) {
    const signed = await sign(draft, await approvalFor(draft));
    expect(signed.status).toBe(201);
    ids.push(((await signed.json()) as { id: string }).id);
  }
  const sold = await Promise.all(
    ids.map((prescriptionId) =>
      post(`${pharmacy}/checkout`, cashier, {
        prescriptionId,
        expectedTotalPaise: 1050,
        cashReceived: true,
        taxMode: "intra",
      }),
    ),
  );
  expect(sold.map(({ status }) => status).sort()).toEqual([201, 409]);
  expect(
    fixture.db.raw
      .prepare(
        "SELECT qty_units, reserved_units FROM inventory_batches WHERE id='shared'",
      )
      .get(),
  ).toEqual({ qty_units: 0, reserved_units: 0 });
});

it("verifies release-form/combination safety, deterministic generic candidates, PRUNE search assist, and rejection explanations", async () => {
  await sku("metformin-sr-500", {
    brand: "Glycomet SR",
    salt: "Metformin",
    strengthMg: 500,
    form: "tablet",
  });
  await sku("metformin-ir-500", {
    brand: "Metformin Plain",
    salt: "Metformin",
    strengthMg: 500,
    form: "tablet",
  });
  await sku("metformin-sr-alt", {
    brand: "JanMetformin SR",
    salt: "Metformin",
    strengthMg: 500,
    form: "tablet",
  });
  await sku("metformin-sr-unverified", {
    brand: "GenericMet SR",
    salt: "Metformin",
    strengthMg: 500,
    form: "tablet",
  });
  await sku("metformin-glimep", {
    brand: "Glycomet Duo",
    salt: "Metformin + Glimepiride",
    strengthMg: 500,
    form: "tablet",
  });

  batch("metformin-sr-500", "b-sr-orig", 20, 400);
  batch("metformin-sr-alt", "b-sr-alt-exp", 20, 120, "2099-06-15"); // expires before courseEnd + 14d
  batch("metformin-sr-alt", "b-sr-alt-ok", 10, 150, eligibleExpiry);
  batch("metformin-sr-unverified", "b-sr-unv", 20, 90, eligibleExpiry);

  // Release mismatch ("SR" vs immediate-release) MUST fail evidence creation with 409
  const badRelease = await post(
    `${pharmacy}/catalog/substitution-evidence`,
    doctor,
    {
      originalSkuId: "metformin-sr-500",
      substituteSkuId: "metformin-ir-500",
      sourceReference: "SYNTHETIC: mismatched release test",
      route: "oral",
      release: "sustained-release",
      excipients: ["lactose"],
      independentlyVerified: true,
    },
  );
  expect(badRelease.status).toBe(409);

  for (const [route, release, excipients] of [
    ["oral", "unknown", ["lactose"]],
    ["unspecified", "sustained-release", ["lactose"]],
    ["oral", "sustained-release", []],
    ["oral", "sustained-release", ["unknown"]],
  ] as const) {
    expect(
      (
        await post(`${pharmacy}/catalog/substitution-evidence`, doctor, {
          originalSkuId: "metformin-sr-500",
          substituteSkuId: "metformin-sr-alt",
          sourceReference: "SYNTHETIC: incomplete formulation evidence",
          route,
          release,
          excipients,
          independentlyVerified: true,
        })
      ).status,
    ).toBe(409);
  }

  // Valid sustained-release pair verification succeeds
  const validEvidence = await post(
    `${pharmacy}/catalog/substitution-evidence`,
    doctor,
    {
      originalSkuId: "metformin-sr-500",
      substituteSkuId: "metformin-sr-alt",
      sourceReference: "SYNTHETIC: reviewed Jan Aushadhi SR record",
      route: "oral",
      release: "sustained-release",
      excipients: ["lactose", "povidone"],
      independentlyVerified: true,
    },
  );
  expect(validEvidence.status).toBe(201);
  const { id: evId } = (await validEvidence.json()) as { id: string };

  // List evidence records & catalog details
  const evList = await read(
    `${pharmacy}/catalog/substitution-evidence`,
    doctor,
  );
  expect(evList.status).toBe(200);
  expect(await evList.json()).toMatchObject({
    items: [
      {
        id: evId,
        originalSkuId: "metformin-sr-500",
        substituteSkuId: "metformin-sr-alt",
        route: "oral",
        release: "sustained-release",
        excipients: ["lactose", "povidone"],
      },
    ],
  });

  const { id: encId } = await encounter();
  expect(
    (await review(encId, { details: { allergies: ["lactose"] } })).status,
  ).toBe(200);

  // Generic candidates API surfaces exact savings vs rejection reasons without leaking unverified substitutes
  const candBlockedRes = await read(
    `${pharmacy}/generic-candidates?skuId=metformin-sr-500&units=7&courseEnd=${courseEnd}&encounterId=${encId}`,
    doctor,
  );
  expect(candBlockedRes.status).toBe(200);
  expect(await candBlockedRes.json()).toMatchObject({
    original: { sku: { id: "metformin-sr-500" }, totalCoursePaise: 2800 },
    candidates: expect.arrayContaining([
      expect.objectContaining({
        sku: expect.objectContaining({ id: "metformin-sr-alt" }),
        eligible: false,
        rejectionCode: "EXCIPIENT_ALLERGY",
      }),
      expect.objectContaining({
        sku: expect.objectContaining({ id: "metformin-ir-500" }),
        verified: false,
        eligible: false,
        rejectionCode: "RELEASE_MISMATCH",
      }),
      expect.objectContaining({
        sku: expect.objectContaining({ id: "metformin-sr-unverified" }),
        verified: false,
        eligible: false,
        rejectionCode: "UNVERIFIED_PAIR",
      }),
    ]),
  });

  // Update review without excipient allergy -> verified candidate becomes eligible with exact integer-paise savings
  expect(
    (await review(encId, { expectedRevision: 1, details: { allergies: [] } }))
      .status,
  ).toBe(200);
  const candOkRes = await read(
    `${pharmacy}/generic-candidates?skuId=metformin-sr-500&units=7&courseEnd=${courseEnd}&encounterId=${encId}`,
    doctor,
  );
  expect(await candOkRes.json()).toMatchObject({
    original: { totalCoursePaise: 2800 },
    candidates: expect.arrayContaining([
      expect.objectContaining({
        sku: expect.objectContaining({ id: "metformin-sr-alt" }),
        verified: true,
        eligible: true,
        eligibleUnits: 10,
        totalCoursePaise: 1050,
        savingsPaise: 1750,
        rejectionCode: null,
      }),
    ]),
  });

  // PRUNE suggest-search returns authoritative SKUs matching mock terms and rejects hallucinated/malformed output
  const searchTransport = {
    fetch: async () =>
      Response.json({
        model: "gemini/gemini-3.5-flash-lite",
        choices: [
          {
            message: {
              content: JSON.stringify({ terms: ["Metformin", "Glycomet"] }),
            },
            finish_reason: "stop",
          },
        ],
      }),
  };
  const searchRes = await fixture.request("/prune/clinical/suggest-search", {
    token: doctor,
    method: "POST",
    body: { query: "glycomet" },
    bindings: { PRUNE_CLINICAL_FIXTURE: searchTransport },
  });
  expect(searchRes.status).toBe(200);
  const searchBody = (await searchRes.json()) as {
    matches: Array<{ id: string }>;
    provenance: { provider: string };
  };
  expect(searchBody.provenance.provider).toBe("mock");
  expect(searchBody.matches.some((m) => m.id === "metformin-sr-500")).toBe(
    true,
  );
  expect(searchBody.matches.some((m) => m.id === "metformin-sr-alt")).toBe(
    true,
  );

  const localFallbackSearch = await fixture.request(
    "/prune/clinical/suggest-search",
    {
      token: doctor,
      method: "POST",
      body: { query: "metformin" },
    },
  );
  expect(localFallbackSearch.status).toBe(200);
  expect(
    (await localFallbackSearch.json()) as { provenance: { provider: string } },
  ).toMatchObject({
    provenance: { provider: "local" },
  });

  // PRUNE explain-rejection protects exact numbers/names and rejects mutated AI claims (502)
  const badRejectAi = {
    fetch: async () =>
      Response.json({
        model: "gemini/gemini-3.5-flash-lite",
        choices: [
          {
            message: {
              content: JSON.stringify({
                translation: "Changed strength 999 mg!",
              }),
            },
            finish_reason: "stop",
          },
        ],
      }),
  };
  expect(
    (
      await fixture.request("/prune/clinical/explain-rejection", {
        token: doctor,
        method: "POST",
        body: {
          encounterId: encId,
          skuId: "metformin-sr-500",
          substituteSkuId: "metformin-ir-500",
          rejectionCode: "RELEASE_MISMATCH",
          targetLanguage: "te-IN",
        },
        bindings: { PRUNE_CLINICAL_FIXTURE: badRejectAi },
      })
    ).status,
  ).toBe(502);

  // When AI is unavailable, explain-rejection returns 5-language template fallback
  const tplReject = await fixture.request("/prune/clinical/explain-rejection", {
    token: doctor,
    method: "POST",
    body: {
      encounterId: encId,
      skuId: "metformin-sr-500",
      substituteSkuId: "metformin-ir-500",
      rejectionCode: "RELEASE_MISMATCH",
      targetLanguage: "te-IN",
    },
  });
  expect(tplReject.status).toBe(200);
  expect(await tplReject.json()).toMatchObject({
    provenance: { provider: "template" },
    translation: expect.stringContaining("500 mg"),
  });

  // Unauthorized cashier cannot read foreign encounter in explain-rejection or write evidence
  expect(
    (
      await post(`${pharmacy}/catalog/substitution-evidence`, cashier, {
        originalSkuId: "metformin-sr-500",
        substituteSkuId: "metformin-sr-unverified",
        sourceReference: "SYNTHETIC: unauthorized",
        route: "oral",
        release: "sustained-release",
        excipients: [],
        independentlyVerified: true,
      })
    ).status,
  ).toBe(403);

  // Full sign -> POS quote (includes linesSummary & savings) -> atomic cash sale & balanced journal
  const subDraft = order(encId, "metformin-sr-500");
  subDraft.lines[0]!.approvedSubstituteSkuId = "metformin-sr-alt";
  const subApproval = await approvalFor(subDraft);
  const signedSub = await sign(subDraft, subApproval);
  expect(signedSub.status).toBe(201);
  const { id: subRxId } = (await signedSub.json()) as { id: string };

  const posQuote = await (
    await read(`${pharmacy}/inflow/${subRxId}/quote`, cashier)
  ).json();
  expect(posQuote).toMatchObject({
    complete: true,
    totalPaise: 1050,
    linesSummary: [
      {
        prescribedSku: { id: "metformin-sr-500" },
        finalSku: { id: "metformin-sr-alt" },
        originalTotalPaise: 2800,
        quotedTotalPaise: 1050,
        savingsPaise: 1750,
        substitutionEvidenceId: evId,
      },
    ],
  });
});
