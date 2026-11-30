import assert from "node:assert/strict";
import { expect, it } from "vitest";
import { phase4Fixture } from "./phase4-fixture";
import {
  r06Dispense,
  r06Patient,
  r06ReviewedVisit,
  r06Stock,
} from "./r06-fixture";

const notifications = "/clinical/command/notifications";

it("pages complete patient history across timestamp ties and rechecks consent on later pages", async () => {
  const { db, request, login } = await phase4Fixture();
  try {
    const doctor = await login("doctor");
    const visit = await r06ReviewedVisit(request, doctor.token);
    const { token } = await r06Patient(request, "home");
    db.raw
      .prepare(`
      WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<120)
      INSERT INTO encounters(org_id,id,patient_id,clinic_id,chief_complaint,answers_json,red_flags_json,status,created_at,reviewed_at)
      SELECT 'demo',printf('history-%03d',n),?,'north','Synthetic history','[]','[]','reviewed',
        '2025-01-01T00:00:00.000Z','2025-01-01T00:00:00.000Z' FROM numbers
    `)
      .run(visit.patientId);
    db.raw
      .prepare(`
      INSERT INTO consents(org_id,patient_id,encounter_id,purpose,granted_at)
      SELECT org_id,patient_id,id,'care',created_at FROM encounters
      WHERE org_id='demo' AND patient_id=? AND id LIKE 'history-%'
    `)
      .run(visit.patientId);
    db.raw.exec(`
      INSERT INTO patients(org_id,id,name,birth_date,gender,language,synthetic)
      VALUES('demo','other-history-patient','Synthetic Other','1980-01-01','unknown','en',1);
      INSERT INTO encounters(org_id,id,patient_id,clinic_id,chief_complaint,answers_json,red_flags_json,status,created_at)
      VALUES('demo','hidden-encounter','other-history-patient','north','Synthetic','[]','[]','waiting','2025-01-01T00:00:00.000Z');
      INSERT INTO consents(org_id,patient_id,encounter_id,purpose,granted_at)
      VALUES('demo','other-history-patient','hidden-encounter','care','2025-01-01T00:00:00.000Z');
    `);
    type Page = {
      events: { id: string; occurredAt: string }[];
      nextCursor: string | null;
    };
    async function page(cursor?: string) {
      const query = cursor ? `?${new URLSearchParams({ cursor })}` : "";
      const response = await request(`/home/companion/thread${query}`, {
        token,
      });
      expect(response.status).toBe(200);
      return (await response.json()) as Page;
    }
    const head = await page();
    expect(head.events).toHaveLength(80);
    expect(head.events.map((event) => event.id)).not.toContain("history-001");
    db.raw
      .prepare(`
      UPDATE consents SET revoked_at='2025-02-01T00:00:00.000Z'
      WHERE org_id='demo' AND encounter_id='history-001'
    `)
      .run();
    const events = [...head.events];
    let cursor = head.nextCursor;
    for (let i = 0; cursor && i < 4; i++) {
      const older = await page(cursor);
      events.push(...older.events);
      cursor = older.nextCursor;
    }
    expect(cursor).toBeNull();
    const ids = events.map((event) => event.id);
    expect(new Set(ids).size).toBe(240);
    expect(ids).toHaveLength(240);
    expect(ids).toContain("history-002");
    expect(ids).toContain("history-002-review");
    expect(ids).not.toContain("history-001");
    expect(ids).not.toContain("history-001-review");
    expect(ids).not.toContain("hidden-encounter");
    const times = events.map((event) => event.occurredAt);
    expect(times).toEqual([...times].sort().reverse());
    expect(
      (await request("/home/companion/thread?cursor=bad", { token })).status,
    ).toBe(400);
  } finally {
    db.close();
  }
});

it("publishes only committed sales and stock crossings and persists scoped read state across logins", async () => {
  const { db, request, login } = await phase4Fixture();
  try {
    const [admin, cashier, doctor, foreign, east] = await Promise.all([
      login("admin"),
      login("cashier"),
      login("doctor"),
      login("cashier", "other-org"),
      login("east-cashier"),
    ]);
    const scopedRequest: typeof request = (path, options) =>
      request(path, {
        ...options,
        bindings: { PLATFORM_SUPER_ADMINS: "", ...options?.bindings },
      });
    await r06Stock(scopedRequest, admin.token, cashier.token);
    const visit = await r06ReviewedVisit(scopedRequest, doctor.token);
    type Notice = {
      sequence: number;
      kind: string;
      read: boolean;
      amountPaise: number | null;
      referenceId: string;
    };
    async function events(token: string) {
      const reply = await scopedRequest(notifications, { token });
      expect(reply.status).toBe(200);
      return ((await reply.json()) as { events: Notice[] }).events;
    }
    const batch = await db
      .prepare(
        "SELECT id FROM inventory_batches WHERE org_id='demo' AND batch_no='SYN-R06-A'",
      )
      .first<{ id: string }>();
    assert.ok(batch);
    db.raw
      .prepare(
        "UPDATE inventory_batches SET qty_units=12 WHERE org_id='demo' AND id=?",
      )
      .run(batch.id);
    expect(await events(cashier.token)).toEqual([]);

    const { rx, sale } = await r06Dispense(
      async (path, options) => {
        if (path !== "/clinical/pharmacy/checkout")
          return scopedRequest(path, options);
        const idempotencyKey = crypto.randomUUID();
        const failsAfterWrite = await scopedRequest(path, {
          ...options,
          idempotencyKey,
          bindings: {
            DB: {
              prepare: db.prepare.bind(db),
              batch: (statements) =>
                db.batch([
                  ...statements,
                  db.prepare(
                    "INSERT INTO clinics(org_id,id,name) VALUES ('demo','north','Duplicate clinic')",
                  ),
                ]),
            },
          },
        });
        expect(failsAfterWrite.status).toBe(409);
        expect(await failsAfterWrite.text()).toContain(
          "Checkout could not be posted",
        );
        expect(await events(cashier.token)).toEqual([]);
        const response = await scopedRequest(path, {
          ...options,
          idempotencyKey,
        });
        const replay = await scopedRequest(path, {
          ...options,
          idempotencyKey,
        });
        expect(replay.status).toBe(200);
        expect(await replay.json()).toEqual(await response.clone().json());
        return response;
      },
      doctor.token,
      cashier.token,
      visit.id,
    );
    const initial = await events(cashier.token);
    expect(initial).toMatchObject([
      {
        referenceId: sale.id,
        kind: "pharmacy",
        amountPaise: 1715,
        read: false,
      },
      { referenceId: batch.id, kind: "low_stock", stockUnits: 5, read: false },
    ]);
    expect(await events(foreign.token)).toEqual([]);
    expect(await events(east.token)).toEqual([]);
    expect(
      (await scopedRequest(notifications, { token: doctor.token })).status,
    ).toBe(403);
    expect((await scopedRequest(notifications)).status).toBe(401);

    const body = { sequences: initial.map((event) => event.sequence) };
    const read = (token: string, origin?: string) =>
      scopedRequest(`${notifications}/read`, {
        method: "POST",
        token,
        body,
        origin,
      });
    expect(
      (await read(cashier.token, "https://untrusted.invalid")).status,
    ).toBe(403);
    expect((await read(foreign.token)).status).toBe(200);
    expect((await read(east.token)).status).toBe(200);
    expect((await events(cashier.token)).every((event) => !event.read)).toBe(
      true,
    );
    expect((await read(cashier.token)).status).toBe(200);
    expect((await read(cashier.token)).status).toBe(200);
    expect(
      (await events((await login("cashier")).token)).every(
        (event) => event.read,
      ),
    ).toBe(true);
    expect((await events(admin.token)).every((event) => !event.read)).toBe(
      true,
    );

    const { token } = await r06Patient(scopedRequest, "home");
    const history = async () =>
      (await scopedRequest("/home/companion/thread", { token })).json();
    expect(await history()).toMatchObject({
      events: expect.arrayContaining([
        expect.objectContaining({ id: rx.id, title: "Prescription signed" }),
        expect.objectContaining({ id: sale.id, title: "Medicine dispensed" }),
      ]),
    });
    db.raw
      .prepare(`UPDATE consents SET revoked_at='2026-01-01T00:00:00.000Z'
      WHERE org_id='demo' AND encounter_id=?`)
      .run(visit.id);
    expect(await history()).toMatchObject({ events: [] });
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});
