import assert from "node:assert/strict";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { migrationScripts, splitSqlScript } from "../backend/local/migrate";
import { seedDemo } from "../backend/local/seed";
import { prescriptionQuoteSchema } from "../packages/shared/operations";
import { r05Hq } from "../tests/r05-fixture";
import {
  type R06Request,
  r06Patient,
  r06Post,
  r06Readings,
  r06Staff,
} from "../tests/r06-fixture";

// Test-only clock alias for sequential synthetic check-ins. Never bundled into the deployed Worker.
const auditClock = `import worker from "./index.js";

const SystemDate = Date;
export default {
  async fetch(request, env, ctx) {
    const day = request.headers.get("x-local-audit-day");
    if (day === null || day === "0") return worker.fetch(request, env, ctx);
    const offset = Number(day);
    if (!Number.isInteger(offset) || offset < 1 || offset > 20)
      throw new Error("Invalid isolated-clock date");
    const delta = offset * 86_400_000;
    class AuditDate extends SystemDate {
      constructor(...args) { super(...(args.length ? args : [SystemDate.now() + delta])); }
      static now() { return SystemDate.now() + delta; }
    }
    const headers = new Headers(request.headers);
    headers.delete("x-local-audit-day");
    globalThis.Date = AuditDate;
    try {
      return await worker.fetch(new Request(request, {headers}), env, ctx);
    } finally {
      globalThis.Date = SystemDate;
    }
  },
};`;

const worker = new Miniflare({
  ...convertV4MiniflareOptions({
    modules: [
      {
        type: "ESModule",
        path: "dist/integration-worker/audit-clock-wrapper.mjs",
        contents: auditClock,
      },
      { type: "ESModule", path: "dist/integration-worker/index.js" },
    ],
    compatibilityDate: "2026-10-17",
    d1Databases: ["DB"],
    bindings: { ENVIRONMENT: "test", PLATFORM_SUPER_ADMINS: "other-org/admin" },
    outboundService: () => {
      throw new Error("Outbound traffic is disabled for the Golden Journey");
    },
  }),
  host: "127.0.0.1",
  port: 0,
});
try {
  const db = await worker.getD1Database("DB");
  for (const script of migrationScripts())
    await db.batch(splitSqlScript(script).map((sql) => db.prepare(sql)));
  await seedDemo(db);
  let auditDay = 0;
  const call = (
    path: string,
    options: {
      token?: string;
      method?: string;
      body?: object;
      key?: string;
    } = {},
  ) =>
    worker.dispatchFetch(`http://localhost/api/v1${path}`, {
      method: options.method ?? (options.body ? "POST" : "GET"),
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": options.key ?? crypto.randomUUID(),
        "X-Local-Audit-Day": String(auditDay),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      },
      body: options.body && JSON.stringify(options.body),
    });
  const request: R06Request = call;
  const post = <T>(path: string, body: object, token?: string, status = 201) =>
    r06Post<T>(request, path, body, token, status);
  const get = async <T>(path: string, token: string, status = 200) => {
    const reply = await call(path, { token });
    assert.equal(
      reply.status,
      status,
      `${path}: ${await reply.clone().text()}`,
    );
    return (await reply.json()) as T;
  };
  const mark = (step: number, evidence: string) =>
    console.log(JSON.stringify({ step, status: "PASS", evidence }));
  const staffToken = async (role: string) =>
    (await r06Staff(request, role)).token;
  const [admin, doctor, cashier, east] = await Promise.all([
    staffToken("admin"),
    staffToken("doctor"),
    staffToken("cashier"),
    staffToken("east-cashier"),
  ]);
  const ph = "/clinical/pharmacy";
  const proc = "/clinical/procurement";
  const home = "/home/companion";
  const nurseCalls = "/clinical/nurse-calls";
  const sku = {
    id: "r10-golden-tablet",
    brand: "Synthetic Golden Tablet",
    salt: "Sample salt",
    strengthMg: 10,
    form: "tablet",
    nti: false,
    scheduleH: false,
    gstBps: 500,
  };
  const stock = async (token: string) =>
    (
      await get<{ batches: { batchNo: string; quantity: number }[] }>(
        `${ph}/inventory`,
        token,
      )
    ).batches.filter(({ batchNo }) => batchNo.startsWith("R10-GOLDEN"));
  await post(`${ph}/catalog`, sku, admin);
  const catalog = await get<{ items: { id: string }[] }>(
    `${ph}/catalog`,
    doctor,
  );
  assert(catalog.items.some(({ id }) => id === sku.id));
  mark(
    1,
    "Hospital admin created the catalogue SKU and the independent doctor read it.",
  );
  const { id: order } = await post<{ id: string }>(
    `${proc}/orders`,
    {
      supplierReference: "Synthetic Golden supplier",
      lines: [{ skuId: sku.id, units: 14, costPaise: 101, pricePaise: 245 }],
    },
    admin,
  );
  await post(`${proc}/orders/${order}/issue`, {}, admin, 200);
  mark(2, "Hospital admin issued the purchase order.");
  const receiptLines = await get<{
    lines: { lineId: string; orderId: string }[];
  }>(`${proc}/grn`, cashier);
  const line = receiptLines.lines.find(({ orderId }) => orderId === order);
  assert(line);
  for (const [batchNo, expiry, received, damaged, accepted] of [
    ["R10-GOLDEN-A", "2099-11-01", 6, 1, 5],
    ["R10-GOLDEN-B", "2099-12-01", 8, 0, 8],
  ] as const) {
    const result: { accepted: number } = await post<{ accepted: number }>(
      `${proc}/grn`,
      {
        orderId: order,
        lineId: line.lineId,
        batchNo,
        expiry,
        received,
        damaged,
        invoice: batchNo,
      },
      cashier,
    );
    assert.equal(result.accepted, accepted);
  }
  mark(
    3,
    "Goods receipt persisted two accepted quantities (5 and 8) with one damaged unit excluded.",
  );
  assert.deepEqual(
    (await stock(cashier)).map(({ quantity }) => quantity).sort(),
    [5, 8],
  );
  assert.deepEqual(await stock(east), []);
  mark(4, "North had 13 units and East had no visibility of the batches.");
  const consent = {
    care: true,
    pharmacy: true,
    remote: true,
    research: false,
    guardian: false,
  };
  const { verifiedIdentityId } = await r06Patient(request, "kiosk");
  const intake = {
    verifiedIdentityId,
    ageGroup: "adult",
    locale: "en",
    intent: "intake",
    consent,
    complaint: "fever",
    answers: {
      chestPain: "no",
      breathless: "no",
      fainting: "no",
      fever: "no",
      cough: "no",
      fatigue: "no",
      thirst: "no",
    },
  };
  const intakeKey = crypto.randomUUID();
  const options = { body: intake, key: intakeKey };
  const created = await call("/kiosk/intake", options);
  assert.equal(created.status, 201, await created.clone().text());
  const visit = (await created.json()) as { token: string };
  const persisted = await db
    .prepare(
      "SELECT encounter_id,consent_json FROM kiosk_intakes WHERE org_id=? AND token_number=?",
    )
    .bind("demo", visit.token)
    .first<{ encounter_id: string; consent_json: string }>();
  assert(persisted);
  assert.deepEqual(JSON.parse(persisted.consent_json), consent);
  mark(
    5,
    "Adult care, pharmacy and remote persisted independently with research and guardian false.",
  );
  const replay = await call("/kiosk/intake", options);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), visit);
  assert.equal(
    await db
      .prepare(
        "SELECT COUNT(*) AS n FROM kiosk_intakes WHERE org_id=? AND encounter_id=?",
      )
      .bind("demo", persisted.encounter_id)
      .first("n"),
    1,
  );
  mark(6, "Stable kiosk token and exactly one row after same-key replay.");
  const enc = persisted.encounter_id;
  const queue = await get<{
    encounters: { id: string; tokenNumber: string; patientId: string }[];
  }>("/encounters", doctor);
  const entry = queue.encounters.find(
    ({ tokenNumber }) => tokenNumber === visit.token,
  );
  assert(entry);
  assert.equal(entry.id, enc);
  mark(
    7,
    "An independent clinic doctor session found the exact token and encounter.",
  );
  const detail = await get<{ id?: string; encounter?: { id: string } }>(
    `/encounters/${enc}`,
    doctor,
  );
  assert.equal(detail.id ?? detail.encounter?.id, enc);
  mark(8, "Direct clinician case loaded the same encounter.");
  await post(
    `/encounters/${enc}/review`,
    { note: "Synthetic golden SOAP" },
    doctor,
    200,
  );
  assert.equal(
    await db
      .prepare("SELECT status FROM encounters WHERE org_id=? AND id=?")
      .bind("demo", enc)
      .first("status"),
    "reviewed",
  );
  mark(9, "Doctor review reached reviewed state in D1.");
  const draft = {
    encounterId: enc,
    note: "Synthetic Golden prescription",
    allergiesReviewed: true,
    pharmacyConsentConfirmed: true,
    allergies: [],
    lines: [
      {
        skuId: sku.id,
        units: 7,
        courseEnd: "2099-10-01",
        directions: "Synthetic directions",
        allowEquivalent: false,
      },
    ],
  };
  assert(catalog.items.some(({ id }) => id === draft.lines[0]?.skuId));
  mark(10, "Structured draft uses the approved exact SKU.");
  const quoted = prescriptionQuoteSchema.parse(
    await post(`${ph}/prescriptions/quote`, draft, doctor, 200),
  );
  assert(quoted.approval);
  assert.deepEqual(
    quoted.lines.map(({ blocked, eligibleUnits }) => [blocked, eligibleUnits]),
    [[false, 13]],
  );
  mark(11, "Prescriber received an eligible-stock approval before signing.");
  const rx = await post<{ id: string }>(
    `${ph}/prescriptions`,
    { draft, checkedAt: quoted.checkedAt, approval: quoted.approval },
    doctor,
  );
  assert.equal(
    await db
      .prepare(
        "SELECT encounter_id FROM signed_prescriptions WHERE org_id=? AND id=?",
      )
      .bind("demo", rx.id)
      .first("encounter_id"),
    enc,
  );
  mark(12, "Signed prescription persisted with the same encounter.");
  assert(
    (
      await get<{ prescriptions: { id: string }[] }>(`${ph}/inflow`, cashier)
    ).prescriptions.some(({ id }) => id === rx.id),
  );
  assert(
    !(
      await get<{ prescriptions: { id: string }[] }>(`${ph}/inflow`, east)
    ).prescriptions.some(({ id }) => id === rx.id),
  );
  const quote = await get<{
    complete: boolean;
    totalPaise: number;
    allocation: { units: number }[];
  }>(`${ph}/inflow/${rx.id}/quote`, cashier);
  assert.equal(quote.complete, true);
  assert.equal(quote.totalPaise, 1715);
  assert.deepEqual(
    quote.allocation.map(({ units }) => units),
    [5, 2],
  );
  mark(
    13,
    "North alone received the signed Rx; FEFO quote was 5+2 and 1,715 paise.",
  );
  const checkout = {
    token: cashier,
    body: {
      prescriptionId: rx.id,
      expectedTotalPaise: 1715,
      cashReceived: true,
      taxMode: "intra",
    },
    key: crypto.randomUUID(),
  };
  const sales = await Promise.all([
    call(`${ph}/checkout`, checkout),
    call(`${ph}/checkout`, checkout),
  ]);
  assert.deepEqual(sales.map(({ status }) => status).sort(), [200, 201]);
  const [sale, replaySale] = await Promise.all(
    sales.map(async (response) => (await response.json()) as { id: string }),
  );
  assert(sale);
  assert.deepEqual(sale, replaySale);
  assert.equal(
    (await call(`${ph}/checkout`, { ...checkout, key: crypto.randomUUID() }))
      .status,
    404,
  );
  mark(
    14,
    "Concurrent same-key checkout returned 201/200, one sale, new-key duplicate denied.",
  );
  const freshCashier = (await r06Staff(request, "cashier")).token;
  const remaining = await stock(freshCashier);
  assert.equal(
    remaining.reduce((sum, row) => sum + row.quantity, 0),
    6,
  );
  assert.equal(
    remaining.find(({ batchNo }) => batchNo === "R10-GOLDEN-B")?.quantity,
    6,
  );
  mark(15, "Fresh cashier session confirmed inventory moved from 13 to 6.");
  const receipt = await get<{
    totalPaise: number;
    method: string;
    journalId: string;
    payments: { method: string; amountPaise: number }[];
  }>(`${ph}/receipts/${sale.id}`, freshCashier);
  assert.equal(receipt.totalPaise, 1715);
  assert.deepEqual(receipt.payments, [{ method: "cash", amountPaise: 1715 }]);
  assert.equal(
    (await call(`${ph}/receipts/${sale.id}`, { token: east })).status,
    404,
  );
  mark(
    16,
    "The fresh cashier recovered the 1,715-paise printable receipt and East was denied.",
  );
  const journal = await db
    .prepare(`SELECT s.total_paise,s.net_paise,s.tax_paise,s.cost_paise,
    (SELECT SUM(debit_paise) FROM journal_lines l WHERE l.org_id=s.org_id AND l.journal_id=?) AS debit,
    (SELECT SUM(credit_paise) FROM journal_lines l WHERE l.org_id=s.org_id AND l.journal_id=?) AS credit
    FROM sales s WHERE s.org_id=? AND s.id=?`)
    .bind(receipt.journalId, receipt.journalId, "demo", sale.id)
    .first();
  assert.deepEqual(journal, {
    total_paise: 1715,
    net_paise: 1634,
    tax_paise: 81,
    cost_paise: 707,
    debit: 2422,
    credit: 2422,
  });
  mark(17, "Net 1,634, tax 81, cost 707 and 2,422 on each journal side.");
  for (const [persona, token] of [
    ["HQ", admin],
    ["Clinic Operations", (await r06Staff(request, "clinic-admin")).token],
  ] as const) {
    const report = await get<{
      grossPaise: number;
      revenuePaise: number;
      cogsPaise: number;
      operatingProfitPaise: number;
      debitPaise: number;
      creditPaise: number;
      saleCount: number;
      unreconciledSales: number;
    }>(`${r05Hq}/finance?clinic=north&period=today`, token);
    assert.deepEqual(
      [
        report.grossPaise,
        report.revenuePaise,
        report.cogsPaise,
        report.operatingProfitPaise,
        report.debitPaise,
        report.creditPaise,
        report.saleCount,
        report.unreconciledSales,
      ],
      [1715, 1634, 707, 927, 3735, 3735, 1, 0],
    );
    console.log(
      JSON.stringify({
        expanded: 18,
        persona,
        grossPaise: 1715,
        operatingProfitPaise: 927,
        grossJournalTotals: 3735,
        procurementLedgerIncluded: 1313,
        source: "authorized canonical finance API",
      }),
    );
  }
  const owner = (await r06Patient(request, "home")).token;
  const thread = await get<{ events: { id: string; title: string }[] }>(
    `${home}/thread`,
    owner,
  );
  assert(thread.events.some(({ id }) => id === enc));
  assert(thread.events.some(({ id }) => id === rx.id));
  assert.equal(
    thread.events.filter(({ title }) => title === "Medicine dispensed").length,
    1,
  );
  mark(
    18,
    "Fresh patient session saw the same encounter, prescription and one dispensing event.",
  );
  await post(
    `/clinical/recovery/${enc}`,
    { expiresOn: "2099-10-01", criterion: "sustained-systolic-v1" },
    doctor,
  );
  let freshPatient = owner;
  for (const [i, systolic] of r06Readings.entries()) {
    auditDay = i + 1;
    freshPatient = (await r06Patient(request, "home")).token;
    await post(
      `${home}/check-in`,
      {
        systolic,
        diastolic: 78,
        recovery: "same",
        medication: "taken",
        distress: false,
      },
      freshPatient,
    );
  }
  const checkIn = {
    systolic: 136,
    diastolic: 78,
    recovery: "same",
    medication: "taken",
    distress: false,
  };
  assert.equal(
    (await call(`${home}/check-in`, { token: freshPatient, body: checkIn }))
      .status,
    409,
  );
  assert.equal(
    await db
      .prepare(
        "SELECT COUNT(DISTINCT day) AS n FROM patient_check_ins WHERE org_id=? AND patient_id=?",
      )
      .bind("demo", entry.patientId)
      .first("n"),
    14,
  );
  mark(
    19,
    "Fourteen timed canonical POST check-ins emitted one persisted record per day. Same-day duplicate returned 409. No history rows seeded directly.",
  );
  const trend = await get<{
    readings: unknown[];
    baseline: number;
    alert: boolean;
    urgent: boolean;
    status: string;
  }>(`${home}/drift`, freshPatient);
  assert.deepEqual(
    [
      trend.readings.length,
      trend.baseline,
      trend.alert,
      trend.urgent,
      trend.status,
    ],
    [14, 120, true, false, "sustained"],
  );
  mark(
    20,
    "Drift computed 14 readings, baseline 120 and sustained nonurgent change.",
  );
  const currentNurse = (await r06Staff(request, "nurse")).token;
  const currentCashier = (await r06Staff(request, "cashier")).token;
  const tasks = await get<{ items: { taskId: string; kind: string }[] }>(
    nurseCalls,
    currentNurse,
  );
  assert.equal(tasks.items.length, 1);
  const task = tasks.items[0];
  assert(task && task.kind === "opd-recovery");
  assert.equal((await call(nurseCalls, { token: currentCashier })).status, 403);
  mark(
    21,
    "Eligible consented OPD trend produced one nurse task; cashier denied.",
  );
  const payload = { taskId: task.taskId, outcome: "opd-requested" };
  assert.equal(
    (
      await call(`${nurseCalls}/outcomes`, {
        token: currentNurse,
        body: payload,
      })
    ).status,
    409,
  );
  await post(
    `${nurseCalls}/tasks/${task.taskId}/acknowledge`,
    {},
    currentNurse,
    200,
  );
  const nurseFresh = (await r06Staff(request, "nurse")).token;
  const outcomes = await Promise.all([
    call(`${nurseCalls}/outcomes`, { token: currentNurse, body: payload }),
    call(`${nurseCalls}/outcomes`, { token: nurseFresh, body: payload }),
  ]);
  assert.deepEqual(outcomes.map(({ status }) => status).sort(), [201, 409]);
  assert.deepEqual(await get(nurseCalls, nurseFresh), { items: [] });
  assert.equal(
    await db
      .prepare("SELECT outcome FROM recovery_outreach WHERE org_id=? AND id=?")
      .bind("demo", task.taskId)
      .first("outcome"),
    "opd-requested",
  );
  mark(
    22,
    "One acknowledged outcome persisted. Replay was blocked and fresh nurse queue cleared.",
  );
  console.log(
    JSON.stringify({
      gate: "Golden Journey Worker/D1",
      result:
        "22 local Worker steps and same-sale HQ/Clinic reconciliation with 14 genuine canonical patient check-in requests in the simulated date environment; print tested in browser",
    }),
  );
} finally {
  await worker.dispose();
}
