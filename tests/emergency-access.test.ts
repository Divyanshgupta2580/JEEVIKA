import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { phase4Fixture } from "./phase4-fixture";

let fixture: Awaited<ReturnType<typeof phase4Fixture>>;
beforeEach(async () => {
  fixture = await phase4Fixture();
});
afterEach(() => fixture.db.close());

const route = (id: string) =>
  `/clinical/casualty/encounters/${id}/emergency-access`;

it("enforces encounter subject and clinic constraints at the data boundary", () => {
  fixture.db.raw.exec(`
    INSERT INTO patients(org_id,id,name,birth_date,gender,language,synthetic)
    VALUES ('demo','case-subject','Synthetic subject','1990-01-01','other','en-IN',1),
      ('demo','other-subject','Synthetic other','1990-01-01','other','en-IN',1);
    INSERT INTO encounters(org_id,id,patient_id,clinic_id,chief_complaint,answers_json,red_flags_json,status,created_at)
    VALUES ('demo','case','case-subject','north','Synthetic case','{}','[]','emergency','2026-12-03T00:00:00Z');
    INSERT INTO consents(org_id,patient_id,encounter_id,purpose,granted_at)
    VALUES ('demo','case-subject','case','care','2026-12-03T00:00:00Z');
  `);
  expect(() =>
    fixture.db.raw.exec(
      "UPDATE consents SET patient_id='other-subject' WHERE org_id='demo' AND encounter_id='case'",
    ),
  ).toThrow(/subject/);
  expect(() =>
    fixture.db.raw.exec(
      "UPDATE encounters SET clinic_id='east' WHERE org_id='demo' AND id='case'",
    ),
  ).toThrow(/immutable/);
  expect(() =>
    fixture.db.raw.exec(`
      INSERT INTO emergency_access_grants(org_id,id,clinic_id,encounter_id,actor_id,reason,issued_at,expires_at)
      VALUES ('other-org','grant','north','case','doctor','urgent-assessment','2026-12-03T00:00:00Z','2026-12-03T00:05:00Z')
    `),
  ).toThrow(/FOREIGN KEY/);
  expect(fixture.db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("issues an expiring, audited triage grant to one verified clinician in the encounter clinic", async () => {
  const [doctor, nurse, east, other, cashier] = await Promise.all([
    fixture.login("doctor"),
    fixture.login("nurse"),
    fixture.login("east-doctor"),
    fixture.login("doctor", "other-org"),
    fixture.login("cashier"),
  ]);
  const request = (
    path: string,
    token: string,
    method = "GET",
    body?: object,
  ) => fixture.request(path, { token, method, body });
  const intake = await request("/encounters", doctor.token, "POST", {
    patient: {
      name: "Synthetic emergency",
      birthDate: "1980-01-01",
      gender: "female",
      language: "en-IN",
    },
    chiefComplaint: "Synthetic emergency review",
    answers: { chestPain: "yes", breathless: "yes", fainting: "yes" },
    careConsent: true,
    synthetic: true,
  });
  expect(intake.status).toBe(201);
  const { id } = await intake.json<{ id: string }>();
  const target = route(id);
  expect(
    (await request(target, east.token, "POST", { reason: "urgent-assessment" }))
      .status,
  ).toBe(404);
  expect(
    (
      await request(target, other.token, "POST", {
        reason: "urgent-assessment",
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await request(target, cashier.token, "POST", {
        reason: "urgent-assessment",
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await request(target, doctor.token, "POST", {
        reason: "urgent-assessment",
        clinicId: "east",
      })
    ).status,
  ).toBe(400);
  const issued = await request(target, doctor.token, "POST", {
    reason: "urgent-assessment",
  });
  expect(issued.status).toBe(201);
  const lease = await issued.json<{ id: string; expiresAt: string }>();
  const url = `${target}/${lease.id}`;
  expect((await request(url, nurse.token)).status).toBe(404);
  const accessed = await request(url, doctor.token);
  expect(accessed.status).toBe(200);
  expect(await accessed.json()).toEqual({
    encounterId: id,
    expiresAt: lease.expiresAt,
    purpose: "emergency-triage",
    status: "emergency",
    triageToken: null,
  });
  const audit = fixture.db.raw
    .prepare(
      "SELECT actor_id, clinic_id, reason, access_count FROM emergency_access_grants WHERE org_id=? AND id=?",
    )
    .get("demo", lease.id);
  expect(audit).toMatchObject({
    actor_id: "doctor",
    clinic_id: "north",
    reason: "urgent-assessment",
    access_count: 1,
  });
  fixture.db.raw
    .prepare("UPDATE users SET role='CASHIER' WHERE org_id=? AND id=?")
    .run("demo", "doctor");
  expect((await request(url, doctor.token)).status).toBe(401);
  fixture.db.raw
    .prepare("UPDATE users SET role='DOCTOR' WHERE org_id=? AND id=?")
    .run("demo", "doctor");
  const fresh = await fixture.login("doctor");
  expect((await request(url, fresh.token)).status).toBe(404);
  const renewed = await request(target, fresh.token, "POST", {
    reason: "urgent-assessment",
  });
  expect(renewed.status).toBe(201);
  const newLease = await renewed.json<{ id: string; expiresAt: string }>();
  const newUrl = `${target}/${newLease.id}`;
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.parse(newLease.expiresAt));
  try {
    expect((await request(newUrl, fresh.token)).status).toBe(404);
  } finally {
    clock.mockRestore();
  }
  expect(
    (await request(`/encounters/${id}/revoke`, fresh.token, "POST")).status,
  ).toBe(200);
  expect((await request(newUrl, fresh.token)).status).toBe(404);
});
