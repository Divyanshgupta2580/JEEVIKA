import assert from "node:assert/strict";
import { expect, it, vi } from "vitest";
import type { Database, Statement } from "../backend/src/database";
import { phase4Fixture } from "./phase4-fixture";
import { r06Sku, r06Stock } from "./r06-fixture";

async function checkoutFixture() {
  const fixture = await phase4Fixture();
  const { db, login, request } = fixture;
  const [admin, doctor, cashier] = await Promise.all([
    login("admin"),
    login("doctor"),
    login("cashier"),
  ]);
  await r06Stock(
    (path, options) =>
      request(path, { ...options, bindings: { PLATFORM_SUPER_ADMINS: "" } }),
    admin.token,
    cashier.token,
  );

  async function sign() {
    const intake = await request("/kiosk/intake", {
      method: "POST",
      body: {
        locale: "en",
        intent: "intake",
        complaint: "fever",
        ageGroup: "adult",
        answers: {
          chestPain: "no",
          breathless: "no",
          fainting: "no",
          fever: "no",
          cough: "no",
          fatigue: "no",
          thirst: "no",
        },
        consent: {
          care: true,
          pharmacy: true,
          remote: false,
          research: false,
          guardian: false,
        },
      },
    });
    expect(intake.status).toBe(201);
    const { token } = (await intake.json()) as { token: string };
    const queue = await request("/encounters", { token: doctor.token });
    const { encounters } = (await queue.json()) as {
      encounters: { id: string; tokenNumber: string }[];
    };
    const entry = encounters.find(({ tokenNumber }) => tokenNumber === token);
    assert.ok(entry);
    const encounterId = entry.id;
    const review = await request(`/encounters/${encounterId}/review`, {
      method: "POST",
      token: doctor.token,
      body: { note: "Synthetic review" },
    });
    expect(review.status).toBe(200);
    const draft = {
      encounterId,
      note: "Synthetic prescription",
      allergiesReviewed: true,
      pharmacyConsentConfirmed: true,
      allergies: [],
      lines: [
        {
          skuId: r06Sku.id,
          units: 7,
          courseEnd: "2099-10-01",
          directions: "Synthetic only",
          allowEquivalent: false,
        },
      ],
    };
    const quote = await request("/clinical/pharmacy/prescriptions/quote", {
      method: "POST",
      token: doctor.token,
      body: draft,
    });
    expect(quote.status).toBe(200);
    const { checkedAt, approval } = (await quote.json()) as {
      checkedAt: string;
      approval: string;
    };
    const signed = await request("/clinical/pharmacy/prescriptions", {
      method: "POST",
      token: doctor.token,
      body: { draft, checkedAt, approval },
    });
    expect(signed.status).toBe(201);
    return {
      encounterId,
      prescriptionId: ((await signed.json()) as { id: string }).id,
    };
  }

  function checkout(
    prescriptionId: string,
    idempotencyKey: string,
    binding: Database = db,
    expectedTotalPaise = 1715,
  ) {
    return request("/clinical/pharmacy/checkout", {
      method: "POST",
      token: cashier.token,
      body: {
        prescriptionId,
        expectedTotalPaise,
        cashReceived: true,
        taxMode: "intra",
      },
      idempotencyKey,
      bindings: { DB: binding },
    });
  }
  function intercept(
    batch: (statements: Statement[]) => ReturnType<Database["batch"]>,
  ): Database {
    return { prepare: db.prepare.bind(db), batch };
  }
  function state() {
    return db
      .prepare(`SELECT
      (SELECT SUM(qty_units) FROM inventory_batches WHERE org_id='demo') AS stock,
      (SELECT SUM(reserved_units) FROM inventory_batches WHERE org_id='demo') AS reserved,
      (SELECT COUNT(*) FROM sales WHERE org_id='demo') AS sales,
      (SELECT COUNT(*) FROM sale_payments WHERE org_id='demo') AS payments,
      (SELECT COALESCE(SUM(amount_paise),0) FROM sale_payments WHERE org_id='demo') AS paise,
      (SELECT COUNT(*) FROM journals WHERE org_id='demo' AND ref_type='sale' AND status='posted') AS journals,
      (SELECT COUNT(*) FROM command_receipts WHERE org_id='demo' AND kind='checkout') AS receipts`)
      .first();
  }
  const revokeCashier = () =>
    request("/auth/logout", { method: "POST", token: cashier.token });
  const quote = (id: string) =>
    request(`/clinical/pharmacy/inflow/${id}/quote`, { token: cashier.token });
  const genericQuote = () =>
    request(
      `/clinical/pharmacy/generic-candidates?skuId=${r06Sku.id}&units=7&courseEnd=2099-10-01`,
      { token: doctor.token },
    );
  const capabilities = () => request("/capabilities");
  return {
    db,
    sign,
    quote,
    genericQuote,
    capabilities,
    checkout,
    intercept,
    state,
    revokeCashier,
  };
}

function expected(sales: number) {
  return {
    stock: 22 - 7 * sales,
    reserved: 0,
    sales,
    payments: sales,
    paise: 1715 * sales,
    journals: sales,
    receipts: sales,
  };
}

it("replans FEFO after a competing sale and preserves canonical same-key replay", async () => {
  const { db, sign, checkout, intercept, state } = await checkoutFixture();
  try {
    const waiting = await sign();
    const winner = await sign();
    const key = crypto.randomUUID();
    let attempts = 0;
    const response = await checkout(
      waiting.prescriptionId,
      key,
      intercept(async (statements) => {
        attempts += 1;
        if (attempts === 1)
          expect(
            (await checkout(winner.prescriptionId, crypto.randomUUID())).status,
          ).toBe(201);
        return db.batch(statements);
      }),
    );
    expect(response.status).toBe(201);
    expect(attempts).toBe(2);
    const sale = (await response.json()) as { id: string; totalPaise: number };
    const allocations = await db
      .prepare(`
      SELECT b.batch_no AS batch, l.units FROM sales s
      JOIN reservation_lines l ON l.org_id=s.org_id AND l.reservation_id=s.reservation_id
      JOIN inventory_batches b ON b.org_id=l.org_id AND b.id=l.batch_id
      WHERE s.org_id=? AND s.id=? ORDER BY b.expiry`)
      .bind("demo", sale.id)
      .all();
    expect(allocations.results).toEqual([
      { batch: "SYN-R06-B", units: 6 },
      { batch: "SYN-R06-C", units: 1 },
    ]);
    const replay = await checkout(waiting.prescriptionId, key);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject(sale);
    expect((await checkout(waiting.prescriptionId, key, db, 1716)).status).toBe(
      409,
    );
    expect(
      (await checkout(waiting.prescriptionId, crypto.randomUUID())).status,
    ).toBe(404);
    expect(await state()).toEqual(expected(2));
  } finally {
    db.close();
  }
});

it.each(["consent", "allergy", "staff session"] as const)(
  "stops checkout when %s changes after stock contention",
  async (change) => {
    const { db, sign, checkout, intercept, state, revokeCashier } =
      await checkoutFixture();
    try {
      const waiting = await sign();
      const winner = await sign();
      let attempts = 0;
      const response = await checkout(
        waiting.prescriptionId,
        crypto.randomUUID(),
        intercept(async (statements) => {
          attempts += 1;
          if (attempts > 1) return db.batch(statements);
          expect(
            (await checkout(winner.prescriptionId, crypto.randomUUID())).status,
          ).toBe(201);
          try {
            return await db.batch(statements);
          } catch (error) {
            expect(error).toHaveProperty("message", "STOCK_CONFLICT");
            if (change === "consent") {
              db.raw
                .prepare(
                  "UPDATE consents SET revoked_at=? WHERE org_id=? AND encounter_id=? AND purpose='care'",
                )
                .run(new Date().toISOString(), "demo", waiting.encounterId);
            } else if (change === "allergy") {
              db.raw
                .prepare(
                  "UPDATE patients SET allergies_json=? WHERE org_id=? AND id=(SELECT patient_id FROM encounters WHERE org_id=? AND id=?)",
                )
                .run(
                  JSON.stringify([r06Sku.salt]),
                  "demo",
                  "demo",
                  waiting.encounterId,
                );
            } else {
              expect((await revokeCashier()).status).toBe(200);
            }
            throw error;
          }
        }),
      );
      expect(response.status).toBe(
        change === "consent" ? 404 : change === "allergy" ? 409 : 401,
      );
      expect(attempts).toBe(1);
      expect(await state()).toEqual(expected(1));
    } finally {
      db.close();
    }
  },
);

it("caps persistent stock conflicts and rolls back without retrying a journal failure", async () => {
  const { db, sign, checkout, intercept, state } = await checkoutFixture();
  const clock = vi.spyOn(performance, "now");
  try {
    const rx = await sign();
    let attempts = 0;
    const counted = intercept((statements) => {
      attempts += 1;
      return db.batch(statements);
    });
    // Fail on the second allocation so the first reserve write has already happened.
    db.raw.exec(`CREATE TRIGGER synthetic_stock_fault BEFORE INSERT ON reservation_lines
      WHEN EXISTS (SELECT 1 FROM reservation_lines WHERE org_id=NEW.org_id AND reservation_id=NEW.reservation_id)
      BEGIN SELECT RAISE(ABORT,'STOCK_CONFLICT'); END`);
    clock.mockReturnValue(0);
    const rejected = await checkout(
      rx.prescriptionId,
      crypto.randomUUID(),
      counted,
    );
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({
      error: { code: "CHECKOUT_STOCK_CONFLICT" },
    });
    expect(attempts).toBe(3);
    expect(await state()).toEqual(expected(0));
    attempts = 0;
    const expired = intercept(async (statements) => {
      attempts += 1;
      try {
        return await db.batch(statements);
      } finally {
        clock.mockReturnValue(1_000);
      }
    });
    expect(
      (await checkout(rx.prescriptionId, crypto.randomUUID(), expired)).status,
    ).toBe(409);
    expect(attempts).toBe(1);
    expect(await state()).toEqual(expected(0));
    db.raw.exec(`DROP TRIGGER synthetic_stock_fault;
      CREATE TRIGGER synthetic_journal_fault BEFORE UPDATE ON journals WHEN NEW.ref_type='sale'
      BEGIN SELECT RAISE(ABORT,'SYNTHETIC_JOURNAL_FAILURE'); END`);
    attempts = 0;
    expect(
      (await checkout(rx.prescriptionId, crypto.randomUUID(), counted)).status,
    ).toBe(409);
    expect(attempts).toBe(1);
    expect(await state()).toEqual(expected(0));
  } finally {
    clock.mockRestore();
    db.close();
  }
});

it("rejects competing checkout keys after the prescription is dispensed", async () => {
  const { db, sign, checkout, intercept, state } = await checkoutFixture();
  try {
    const rx = await sign();
    const winnerKey = crypto.randomUUID();
    let attempts = 0;
    const refused = await checkout(
      rx.prescriptionId,
      crypto.randomUUID(),
      intercept(async (statements) => {
        attempts += 1;
        if (attempts === 1)
          expect((await checkout(rx.prescriptionId, winnerKey)).status).toBe(
            201,
          );
        return db.batch(statements);
      }),
    );
    expect(refused.status).toBe(409);
    expect(attempts).toBe(1);
    expect((await checkout(rx.prescriptionId, winnerKey)).status).toBe(200);
    expect(await state()).toEqual(expected(1));
  } finally {
    db.close();
  }
});

it.each(["missing", "expired", "course-invalid"] as const)(
  "rejects %s eligible stock before opening a checkout transaction",
  async (stock) => {
    const { db, sign, checkout, intercept, state } = await checkoutFixture();
    try {
      const rx = await sign();
      db.raw
        .prepare(
          "UPDATE inventory_batches SET qty_units=0 WHERE org_id=? AND sku_id=?",
        )
        .run("demo", r06Sku.id);
      if (stock !== "missing") {
        db.raw
          .prepare(`INSERT INTO inventory_batches(org_id,id,sku_id,clinic_id,batch_no,expiry,qty_units,price_paise,cost_paise)
          VALUES('demo','synthetic-ineligible',?,'north','SC04-ineligible',?,7,245,101)`)
          .run(r06Sku.id, stock === "expired" ? "2000-01-01" : "2099-10-10");
      }
      const before = await state();
      let attempts = 0;
      const response = await checkout(
        rx.prescriptionId,
        crypto.randomUUID(),
        intercept((statements) => {
          attempts += 1;
          return db.batch(statements);
        }),
      );
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: { code: "CHECKOUT_QUOTE_CHANGED" },
      });
      expect(attempts).toBe(0);
      expect(await state()).toEqual(before);
    } finally {
      db.close();
    }
  },
);

it("starts no replacement write once the checkout retry window expires", async () => {
  const { db, sign, checkout, intercept, state } = await checkoutFixture();
  try {
    const rx = await sign();
    let elapsed = 0;
    let attempts = 0;
    const timer = vi
      .spyOn(performance, "now")
      .mockImplementation(() => elapsed);
    try {
      const response = await checkout(
        rx.prescriptionId,
        crypto.randomUUID(),
        intercept(async () => {
          attempts += 1;
          elapsed = 151;
          throw new Error("STOCK_CONFLICT");
        }),
      );
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: { code: "CHECKOUT_STOCK_CONFLICT" },
      });
      expect(attempts).toBe(1);
      expect(await state()).toEqual(expected(0));
    } finally {
      timer.mockRestore();
    }
  } finally {
    db.close();
  }
});

it("recovers a lost batch response from the committed receipt without a second write", async () => {
  const { db, sign, checkout, intercept, state } = await checkoutFixture();
  try {
    const rx = await sign();
    const key = crypto.randomUUID();
    let writes = 0;
    const response = await checkout(
      rx.prescriptionId,
      key,
      intercept(async (statements) => {
        writes += 1;
        await db.batch(statements);
        throw new Error("Synthetic response lost after commit");
      }),
    );
    expect(response.status).toBe(200);
    const canonical = await response.json();
    const replay = await checkout(rx.prescriptionId, key);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(canonical);
    expect(writes).toBe(1);
    expect(await state()).toEqual(expected(1));
  } finally {
    db.close();
  }
});

it("quotes and fulfills exact signed stock beyond unrelated, expired and reserved batches", async () => {
  const { db, sign, quote, genericQuote, capabilities, checkout } =
    await checkoutFixture();
  try {
    db.raw.exec(`INSERT INTO sku(org_id,id,brand,salt,strength_mg,form,nti,schedule_h,gst_bps)
      VALUES('demo','noise','Synthetic noise','Other salt',50,'capsule',0,0,0);
      WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<5202)
      INSERT INTO inventory_batches(org_id,id,sku_id,clinic_id,batch_no,expiry,qty_units,reserved_units,price_paise,cost_paise)
      SELECT 'demo','noise-'||n,CASE WHEN n<=5000 THEN 'noise' ELSE 'synthetic-r06-tablet' END,
        'north','NOISE-'||n,CASE WHEN n=5202 THEN '2099-12-01' ELSE '2000-01-01' END,1,
        CASE WHEN n=5202 THEN 1 ELSE 0 END,1,0 FROM ids`);
    const { prescriptionId } = await sign();
    const generic = await genericQuote();
    expect(generic.status).toBe(200);
    expect(await generic.json()).toMatchObject({
      original: { eligible: true, eligibleUnits: 22 },
    });
    const response = await quote(prescriptionId);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      complete: true,
      totalPaise: 1715,
    });
    expect((await checkout(prescriptionId, crypto.randomUUID())).status).toBe(
      201,
    );
    expect(
      db.raw
        .prepare(
          "SELECT SUM(qty_units) AS units FROM inventory_batches WHERE id LIKE 'noise-%'",
        )
        .get(),
    ).toEqual({ units: 5202 });
    expect(await (await capabilities()).json()).toMatchObject({
      dispensing: true,
    });
  } finally {
    db.close();
  }
});
