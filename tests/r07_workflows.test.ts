import { afterEach, beforeEach, expect, it } from "vitest";
import { clinicalDay } from "../backend/src/modules/dispensing/prescription-review";
import { dashavidha } from "../packages/shared/ayush";
import { phase4Fixture } from "./phase4-fixture";
import { r06Sku } from "./r06-fixture";

const ipd = "/clinical/ipd";
const procurement = "/clinical/procurement";
const command = "/clinical/command";
const pharmacy = "/clinical/pharmacy";
let fixture: Awaited<ReturnType<typeof phase4Fixture>>;

beforeEach(async () => {
  fixture = await phase4Fixture();
});
afterEach(() => fixture.db.close());

const token = async (user: string, org?: string) =>
  (await fixture.login(user, org)).token;
const call = (
  path: string,
  token: string,
  method = "GET",
  body?: object,
  idempotencyKey?: string,
) =>
  fixture.request(path, {
    token,
    method,
    body,
    idempotencyKey,
    bindings: { PLATFORM_SUPER_ADMINS: "" },
  });
async function expectJson<T>(
  request: Promise<Response>,
  status = 200,
): Promise<T> {
  const response = await request;
  const payload = await response.json();
  expect(response.status, JSON.stringify(payload)).toBe(status);
  return payload as T;
}
const id = (request: Promise<Response>) =>
  expectJson<{ id: string }>(request, 201);

async function encounter(doctor: string, name: string) {
  return (
    await id(
      call("/encounters", doctor, "POST", {
        patient: {
          name,
          birthDate: "1990-01-01",
          gender: "female",
          language: "en-IN",
        },
        chiefComplaint: "Synthetic workflow fixture",
        answers: { chestPain: "no", breathless: "no", fainting: "no" },
        careConsent: true,
        synthetic: true,
      }),
    )
  ).id;
}
async function bed(nurse: string, label: string) {
  return (
    await id(
      call(`${ipd}/locations`, nurse, "POST", {
        room: "Synthetic ward",
        label,
      }),
    )
  ).id;
}

it("guards ward transfer and maintenance, retains Code Blue, and posts one balanced room bill after discharge", async () => {
  const [doctor, nurse, manager, other, east] = await Promise.all([
    token("doctor"),
    token("nurse"),
    token("clinic-admin"),
    token("clinic-admin", "other-org"),
    token("east-doctor"),
  ]);
  const [locationId, destination, spare] = await Promise.all([
    bed(nurse, "A"),
    bed(nurse, "B"),
    bed(nurse, "C"),
  ]);
  const encounterId = await encounter(doctor, "Synthetic ward patient");
  const { id: admissionId } = await id(
    call(`${ipd}/admissions`, nurse, "POST", {
      encounterId,
      locationId,
      doctorId: "doctor",
      reason: "Observation",
    }),
  );
  const action = (suffix: string) =>
    `${ipd}/admissions/${admissionId}/${suffix}`;
  await expectJson(
    call(`${ipd}/locations/${destination}/maintenance`, nurse, "POST", {
      enabled: true,
    }),
  );
  const transfer = (target: string, actor = nurse) =>
    call(action("transfer"), actor, "POST", {
      fromLocationId: locationId,
      toLocationId: target,
    });
  expect((await transfer(destination)).status).toBe(409);
  expect((await transfer(spare, east)).status).toBe(409);
  expect((await transfer(spare, manager)).status).toBe(403);
  await expectJson(
    call(`${ipd}/locations/${destination}/maintenance`, nurse, "POST", {
      enabled: false,
    }),
  );
  const { id: distress } = await id(
    call(`${ipd}/beds/${locationId}/distress`, nurse, "POST", {
      reason: "Synthetic alert",
    }),
  );
  expect((await transfer(destination)).status).toBe(409);
  expect((await call(action("discharge"), nurse, "POST")).status).toBe(409);
  expect(
    (await call(`${ipd}/distress/${distress}/acknowledge`, east, "POST"))
      .status,
  ).toBe(404);
  await expectJson(
    call(`${ipd}/distress/${distress}/acknowledge`, doctor, "POST"),
  );
  await expectJson(call(`${ipd}/distress/${distress}/resolve`, nurse, "POST"));
  const moves = await Promise.all([transfer(destination), transfer(spare)]);
  expect(moves.map(({ status }) => status).sort()).toEqual([201, 409]);
  const moved = (await moves.find(({ status }) => status === 201)!.json()) as {
    locationId: string;
  };
  const board = await expectJson<{
    locations: { id: string; state: string; occupied: number }[];
    admissions: { id: string }[];
  }>(call(`${ipd}/board`, await token("nurse")));
  expect(board.locations.filter(({ occupied }) => occupied)).toMatchObject([
    { id: moved.locationId },
  ]);
  expect(board.locations.find(({ id }) => id === locationId)).toMatchObject({
    state: "cleaning",
    occupied: 0,
  });
  expect(board.admissions).toMatchObject([{ id: admissionId }]);
  const bill = (actor: string, amountPaise = 12550) =>
    call(action("billing"), actor, "POST", { amountPaise });
  expect((await bill(manager)).status).toBe(404);
  await expectJson(call(action("discharge"), nurse, "POST"));
  expect((await bill(other)).status).toBe(404);
  expect((await bill(nurse)).status).toBe(403);
  const bills = await Promise.all([bill(manager), bill(manager)]);
  expect(bills.map(({ status }) => status).sort()).toEqual([200, 201]);
  const [{ journalId }, replay] = (await Promise.all(
    bills.map((response) => response.json()),
  )) as [{ journalId: string }, { journalId: string }];
  expect(replay.journalId).toBe(journalId);
  expect((await bill(manager, 50)).status).toBe(409);
  const data = await expectJson<{ items: Array<Record<string, unknown>> }>(
    call(`${ipd}/billing`, await token("clinic-admin")),
  );
  expect(data.items).toEqual([
    expect.objectContaining({ admissionId, journalId, amountPaise: 12550 }),
  ]);
  expect(data.items[0]).not.toHaveProperty("patientName");
  const admin = await token("admin");
  const ledger = await expectJson<{ entries: unknown[] }>(
    call("/clinical/ledger", admin),
  );
  expect(ledger.entries).toEqual([
    expect.objectContaining({
      id: journalId,
      referenceId: admissionId,
      referenceType: "ward-room-bill",
      debitPaise: 12550,
      creditPaise: 12550,
    }),
  ]);
});

it("binds a purchase order to an active same-clinic supplier and reconciles an exact partial GRN after archiving", async () => {
  const [admin, cashier, manager, foreign, east] = await Promise.all([
    token("admin"),
    token("cashier"),
    token("clinic-admin"),
    token("clinic-admin", "other-org"),
    token("east-cashier"),
  ]);
  const supplierPath = `${procurement}/suppliers`;
  const { id: supplierId } = await id(
    call(supplierPath, manager, "POST", {
      name: "Synthetic approved supplier",
    }),
  );
  expect(
    (await call(supplierPath, cashier, "POST", { name: "Denied" })).status,
  ).toBe(403);
  expect(await expectJson(call(supplierPath, foreign))).toEqual({
    suppliers: [],
  });
  expect(
    (
      await call(supplierPath, manager, "POST", {
        name: "SYnTHetic approved supplier",
      })
    ).status,
  ).toBe(409);
  await id(call(`${pharmacy}/catalog`, admin, "POST", r06Sku));
  const lines = [
    { skuId: r06Sku.id, units: 8, costPaise: 101, pricePaise: 245 },
  ];
  const place = (body: object, actor = manager, key?: string) =>
    call(`${procurement}/orders`, actor, "POST", { ...body, lines }, key);
  expect((await place({ supplierId }, foreign)).status).toBe(404);
  expect((await place({ supplierReference: "Unapproved name" })).status).toBe(
    409,
  );
  const key = crypto.randomUUID();
  const { id: orderId } = await id(place({ supplierId }, manager, key));
  expect(await expectJson(place({ supplierId }, manager, key))).toEqual({
    id: orderId,
  });
  const issue = () =>
    call(`${procurement}/orders/${orderId}/issue`, manager, "POST");
  const state = (active: boolean) =>
    call(`${supplierPath}/${supplierId}/status`, manager, "PUT", { active });
  await expectJson(state(false));
  expect((await place({ supplierId })).status).toBe(404);
  expect((await issue()).status).toBe(409);
  await expectJson(state(true));
  await expectJson(issue());
  await expectJson(state(false));
  const { lines: available } = await expectJson<{
    lines: Array<{ orderId: string; lineId: string; outstanding: number }>;
  }>(call(`${procurement}/grn`, await token("cashier")));
  const line = available.find((entry) => entry.orderId === orderId)!;
  expect(line.outstanding).toBe(8);
  const body = {
    orderId,
    lineId: line.lineId,
    batchNo: "R07-SYN",
    invoice: "SYN-7",
    received: 5,
    damaged: 2,
    expiry: "2099-12-31",
  };
  expect((await call(`${procurement}/grn`, east, "POST", body)).status).toBe(
    404,
  );
  const receiptKey = crypto.randomUUID();
  const receive = () =>
    call(`${procurement}/grn`, cashier, "POST", body, receiptKey);
  const receipt = await expectJson<{ id: string; accepted: number }>(
    receive(),
    201,
  );
  expect(receipt.accepted).toBe(3);
  expect(await expectJson(receive())).toEqual(receipt);
  const { orders } = await expectJson<{ orders: unknown[] }>(
    call(`${procurement}/orders`, manager),
  );
  expect(orders).toEqual([
    expect.objectContaining({
      orderId,
      supplierId,
      supplierReference: "Synthetic approved supplier",
      status: "partial",
      outstanding: 5,
    }),
  ]);
  const ledger = await expectJson<{ entries: unknown[] }>(
    call("/clinical/ledger", admin),
  );
  expect(ledger.entries).toEqual([
    expect.objectContaining({
      referenceId: receipt.id,
      debitPaise: 303,
      creditPaise: 303,
    }),
  ]);
});

it("counts dated staff attendance in the correct clinic and guards check-in, checkout and role scope", async () => {
  const [manager, admin, cashier, foreign] = await Promise.all([
    token("clinic-admin"),
    token("admin"),
    token("cashier"),
    token("clinic-admin", "other-org"),
  ]);
  const attendance = `${command}/roster/north/staff/nurse`;
  const duty = `${command}/hq/branches/north/duty`;
  expect(await expectJson(call(duty, manager))).toMatchObject({
    status: "unavailable",
    onDuty: null,
  });
  expect((await call(`${attendance}/check-in`, manager, "POST")).status).toBe(
    404,
  );
  const time = (offset: number) =>
    new Date(Date.now() + (330 + offset) * 60_000).toISOString().slice(11, 16);
  const { id: shiftId } = await id(
    call(`${command}/roster/north/shifts`, manager, "POST", {
      name: "Synthetic shift",
      start_time: time(-20),
      end_time: time(90),
      grace_minutes: 5,
      late_cutoff_minutes: 30,
    }),
  );
  await expectJson(call(`${attendance}/shift`, manager, "PUT", { shiftId }));
  expect(
    (await call(`${command}/roster/east/staff/nurse/check-in`, manager, "POST"))
      .status,
  ).toBe(403);
  expect((await call(`${attendance}/check-in`, foreign, "POST")).status).toBe(
    404,
  );
  expect((await call(`${attendance}/check-in`, cashier, "POST")).status).toBe(
    403,
  );
  const attempts = await Promise.all(
    [manager, admin].map((actor) =>
      call(`${attendance}/check-in`, actor, "POST"),
    ),
  );
  expect(attempts.map(({ status }) => status).sort()).toEqual([201, 409]);
  const checkIn = (await attempts
    .find(({ status }) => status === 201)!
    .json()) as { shiftDay: string };
  expect(await expectJson(call(duty, await token("clinic-admin")))).toEqual({
    status: "verified",
    onDuty: 1,
  });
  expect(await expectJson(call(duty, foreign))).toMatchObject({
    status: "unavailable",
    onDuty: null,
  });
  await expectJson(call(`${attendance}/check-out`, admin, "POST", checkIn));
  expect(
    (await call(`${attendance}/check-out`, manager, "POST", checkIn)).status,
  ).toBe(409);
  expect(await expectJson(call(duty, manager))).toEqual({
    status: "verified",
    onDuty: 0,
  });
});

it("posts and reverses expenses once, preserves overhead attribution and enforces ledger locks and balance", async () => {
  const [admin, manager, foreign, nurse, doctor] = await Promise.all([
    token("admin"),
    token("clinic-admin"),
    token("admin", "other-org"),
    token("nurse"),
    token("doctor"),
  ]);
  const endpoint = `${command}/expenses`;
  const day = clinicalDay();
  const yesterday = clinicalDay(new Date(Date.now() - 86_400_000));
  const expense = {
    clinic_id: null,
    category: "Synthetic utilities",
    amount_paise: 10000,
    tax_bps: 750,
    description: "",
    expense_type: "RECURRING",
    expense_date: yesterday,
  };
  expect((await call(endpoint, manager, "POST", expense)).status).toBe(403);
  const key = crypto.randomUUID();
  const attempts = await Promise.all(
    Array.from({ length: 2 }, () =>
      call(endpoint, admin, "POST", expense, key),
    ),
  );
  expect(attempts.map(({ status }) => status).sort()).toEqual([200, 201]);
  const created = (await attempts[0]!.json()) as {
    id: string;
    journalId: string;
  };
  expect(await attempts[1]!.json()).toEqual(created);
  expect(
    (
      await call(
        endpoint,
        admin,
        "POST",
        { ...expense, amount_paise: 200 },
        key,
      )
    ).status,
  ).toBe(409);
  const occurrence = `${endpoint}/${created.id}/occurrences`;
  expect((await call(occurrence, foreign, "POST", { date: day })).status).toBe(
    404,
  );
  const repeated = await id(call(occurrence, admin, "POST", { date: day }));
  expect(
    await expectJson(call(occurrence, admin, "POST", { date: day })),
  ).toEqual({ id: repeated.id, journalId: repeated.id });
  const finance = `${command}/hq/finance?period=all`;
  expect(await expectJson(call(finance, admin))).toMatchObject({
    debitPaise: 21500,
    creditPaise: 21500,
    centralExpensesPaise: 20000,
    operatingExpensesPaise: 20000,
  });
  await expectJson(call(`${endpoint}/${repeated.id}`, admin, "DELETE"));
  expect(await expectJson(call(finance, admin))).toMatchObject({
    debitPaise: 32250,
    creditPaise: 32250,
    centralExpensesPaise: 10000,
    operatingExpensesPaise: 10000,
  });
  const db = fixture.db;
  await expect(
    db.batch([
      db
        .prepare(
          "INSERT INTO journals VALUES('demo','unbalanced','north','synthetic','unbalanced',?,'draft')",
        )
        .bind(day),
      db.prepare(
        "INSERT INTO journal_lines VALUES('demo','unbalanced-line','unbalanced','operating_expense',100,0)",
      ),
      db.prepare(
        "UPDATE journals SET status='posted' WHERE org_id='demo' AND id='unbalanced'",
      ),
    ]),
  ).rejects.toThrow("UNBALANCED_JOURNAL");
  const lock = "/clinical/ledger/lock";
  expect((await call(lock, admin, "POST", { lockDate: day })).status).toBe(403);
  expect(
    (
      await fixture.request(lock, {
        token: admin,
        method: "POST",
        body: { lockDate: day },
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await call(endpoint, admin, "POST", {
        ...expense,
        expense_type: "ONE_TIME",
        expense_date: day,
      })
    ).status,
  ).toBe(409);
  expect(
    (await call(`${endpoint}/${created.id}`, admin, "DELETE")).status,
  ).toBe(409);
  const encounterId = await encounter(doctor, "Synthetic locked room charge");
  const locationId = await bed(nurse, "Locked room");
  const admission = await id(
    call(`${ipd}/admissions`, nurse, "POST", {
      encounterId,
      locationId,
      doctorId: "doctor",
      reason: "",
    }),
  );
  await expectJson(
    call(`${ipd}/admissions/${admission.id}/discharge`, nurse, "POST"),
  );
  expect(
    (
      await call(`${ipd}/admissions/${admission.id}/billing`, manager, "POST", {
        amountPaise: 20,
      })
    ).status,
  ).toBe(409);
  expect(await expectJson(call(`${ipd}/billing`, manager))).toMatchObject({
    items: [{ admissionId: admission.id, journalId: null, amountPaise: null }],
  });
  expect(await expectJson(call("/clinical/ledger", foreign))).toMatchObject({
    entries: [],
    lockDate: null,
  });
});

it("uses the current authorized AYUSH formulation on the selected encounter and expires a stale quote", async () => {
  const [doctor, admin, other, east] = await Promise.all([
    token("doctor"),
    token("admin"),
    token("doctor", "other-org"),
    token("east-doctor"),
  ]);
  const encounterId = await encounter(doctor, "Synthetic AYUSH review");
  const differentId = await encounter(doctor, "Synthetic unrelated patient");
  for (const id of [encounterId, differentId]) {
    await expectJson(
      call(`/encounters/${id}/review`, doctor, "POST", {
        note: "Synthetic reviewed note",
      }),
    );
  }
  await id(
    call(`${pharmacy}/catalog`, admin, "POST", { ...r06Sku, salt: "Warfarin" }),
  );
  const draft = {
    encounterId,
    note: "Synthetic prescription",
    allergiesReviewed: true,
    pharmacyConsentConfirmed: true,
    allergies: [],
    unavailableReason: "Synthetic catalogue review",
    lines: [
      {
        skuId: r06Sku.id,
        units: 1,
        courseEnd: "2099-10-01",
        directions: "Synthetic directions",
        allowEquivalent: false,
      },
    ],
  };
  const quote = (visit: string) =>
    expectJson<{
      approval: string | null;
      checkedAt: string;
      warnings: string[];
      lines: Array<{ blocked: boolean }>;
    }>(
      call(`${pharmacy}/prescriptions/quote`, doctor, "POST", {
        ...draft,
        encounterId: visit,
      }),
    );
  const before = await quote(encounterId);
  expect(before.approval).toBeTruthy();
  expect(before.warnings).toEqual([]);
  const ayush = `/ayush/cases/${encounterId}`;
  const record = {
    version: 0,
    note: {
      examination: Object.fromEntries(
        Object.keys(dashavidha).map((field) => [field, ""]),
      ),
      dosha: { vata: null, pitta: null, kapha: null },
      agni: "",
      namasteCode: "",
      tm2Code: "",
      concurrentMedicines: [],
      formulations: [
        { name: "Triphala Guggulu", dose: "", anupana: "", duration: "" },
      ],
      plan: "",
    },
  };
  expect((await call(ayush, other, "PUT", record)).status).toBe(404);
  expect((await call(ayush, east, "PUT", record)).status).toBe(404);
  await expectJson(call(ayush, doctor, "PUT", record));
  const updated = await quote(encounterId);
  expect(updated.lines[0]?.blocked).toBe(true);
  expect(updated.approval).toBeNull();
  expect(updated.warnings).toEqual([expect.stringContaining("Guggulu")]);
  expect((await quote(differentId)).warnings).toEqual([]);
  expect(
    (
      await call(`${pharmacy}/prescriptions`, doctor, "POST", {
        draft,
        checkedAt: before.checkedAt,
        approval: before.approval,
      })
    ).status,
  ).toBe(409);
});

it("reports the exact CA journal count and account balances beyond its latest-entry window", async () => {
  const admin = await token("admin");
  const day = clinicalDay();
  const db = fixture.db;
  for (let i = 1; i <= 101; i++) {
    const id = `synthetic-journal-${i}`;
    await db.batch([
      db
        .prepare(
          "INSERT INTO journals VALUES('demo',?,'north','synthetic',?,?,'draft')",
        )
        .bind(id, id, day),
      db
        .prepare("INSERT INTO journal_lines VALUES('demo',?,?,'cash',?,0)")
        .bind(id + ":debit", id, i),
      db
        .prepare("INSERT INTO journal_lines VALUES('demo',?,?,'revenue',0,?)")
        .bind(id + ":credit", id, i),
      db
        .prepare(
          "UPDATE journals SET status='posted' WHERE org_id='demo' AND id=?",
        )
        .bind(id),
    ]);
  }
  const ledger = await expectJson<{
    journalCount: number;
    entries: unknown[];
    accounts: unknown[];
  }>(call("/clinical/ledger", admin));
  expect(ledger.journalCount).toBe(101);
  expect(ledger.entries).toHaveLength(100);
  expect(ledger.accounts).toEqual([
    { account: "cash", debitPaise: 5151, creditPaise: 0 },
    { account: "revenue", debitPaise: 0, creditPaise: 5151 },
  ]);
});
