import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { expect, it } from "vitest";
import { LocalDatabase } from "../backend/local/database";
import {
  clinicalMigrationPaths,
  migrateLocal,
  splitSqlScript,
} from "../backend/local/migrate";
import type { Env } from "../backend/src/context";
import { app } from "../backend/src/index";
import { issuePatientSession } from "../backend/src/patient-session";

const migrationPath = "backend/migrations/0028_tenant_patient_uniqueness.sql";
const migrationLedger =
  "SELECT name FROM standalone_schema_migrations ORDER BY rowid";

const profiles = [
  {
    table: "patient_credentials",
    columns: "phone_number, phone_hash, email, password_salt, password_hash",
    values: [
      "0000000000",
      "synthetic-phone",
      "synthetic@example.invalid",
      "fixture-salt",
      "fixture-hash",
    ],
    alternateValues: [
      "0000000001",
      "other-phone",
      "other@example.invalid",
      "fixture-salt",
      "fixture-hash",
    ],
  },
  {
    table: "patient_app_preferences",
    columns: "language",
    values: ["en"],
  },
  {
    table: "patient_ayurvedic_profiles",
    columns: "primary_dosha, prakriti_summary",
    values: ["VATA", "Synthetic profile"],
  },
  {
    table: "her_profiles",
    columns: "year_of_birth",
    values: [1990],
  },
  {
    table: "vitalis_profiles",
    columns: "year_of_birth",
    values: [1990],
  },
];

function seedPatients(db: LocalDatabase) {
  db.raw.exec(`
    INSERT INTO patients (org_id,id,name,birth_date,gender,language,synthetic) VALUES
      ('demo','shared-local-id','Synthetic patient','1990-01-01','other','en-IN',1),
      ('other-org','shared-local-id','Synthetic patient','1990-01-01','other','en-IN',1);
  `);
}

function profileInsert({ table, columns, values }: (typeof profiles)[number]) {
  return `INSERT INTO ${table} (id, org_id, patient_id, ${columns})
    VALUES (?, ?, ?, ${values.map(() => "?").join(", ")})`;
}

function applyThrough(db: LocalDatabase, version: string) {
  const cutoff = clinicalMigrationPaths.findIndex((file) =>
    basename(file).startsWith(version),
  );
  expect(cutoff).toBeGreaterThanOrEqual(0);
  const paths = clinicalMigrationPaths.slice(0, cutoff + 1);
  db.raw.exec(
    "CREATE TABLE standalone_schema_migrations (name TEXT PRIMARY KEY)",
  );
  const record = db.raw.prepare(
    "INSERT INTO standalone_schema_migrations VALUES (?)",
  );
  for (const path of paths) {
    db.raw.exec(readFileSync(path, "utf8"));
    record.run(basename(path));
  }
  return paths.map((path) => ({ name: basename(path) }));
}

function seedProfiles(db: LocalDatabase) {
  seedPatients(db);
  for (const profile of profiles) {
    db.raw
      .prepare(profileInsert(profile))
      .run("original", "demo", "shared-local-id", ...profile.values);
  }
}

function profileRows(db: LocalDatabase) {
  return profiles.map(({ table }) =>
    db.raw.prepare(`SELECT * FROM ${table} ORDER BY org_id, id`).all(),
  );
}

it.each(profiles)(
  "$table permits a shared patient ID across tenants and enforces one profile per tenant patient",
  (profile) => {
    const db = new LocalDatabase();
    try {
      migrateLocal(db);
      seedPatients(db);
      const insert = db.raw.prepare(profileInsert(profile));
      insert.run("demo-profile", "demo", "shared-local-id", ...profile.values);
      insert.run(
        "other-profile",
        "other-org",
        "shared-local-id",
        ...profile.values,
      );
      expect(() =>
        insert.run(
          "duplicate",
          "demo",
          "shared-local-id",
          ...(profile.alternateValues ?? profile.values),
        ),
      ).toThrow(
        `UNIQUE constraint failed: ${profile.table}.org_id, ${profile.table}.patient_id`,
      );
      expect(
        db.raw
          .prepare(`SELECT org_id,id FROM ${profile.table} ORDER BY org_id`)
          .all(),
      ).toEqual([
        { org_id: "demo", id: "demo-profile" },
        { org_id: "other-org", id: "other-profile" },
      ]);
      expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      db.close();
    }
  },
);

it.each(["0018", "0027"])(
  "upgrades populated %s, retains rows and revokes only the modified account's sessions",
  (from) => {
    const db = new LocalDatabase();
    try {
      applyThrough(db, from);
      seedProfiles(db);
      db.raw.exec(`INSERT INTO patient_sessions (org_id,token_hash,patient_id,expires_at)
        VALUES ('demo','pre-upgrade','shared-local-id','2099-01-01')`);
      const sessionSnapshot = () =>
        db.raw
          .prepare(`SELECT org_id,token_hash,patient_id,expires_at,created_at,
        device_name,platform,fcm_token FROM patient_sessions ORDER BY org_id, token_hash`)
          .all();
      const before = { profiles: profileRows(db), sessions: sessionSnapshot() };

      migrateLocal(db);
      migrateLocal(db); // A completed migration is skipped by the ledger on retry.
      expect({
        profiles: profileRows(db),
        sessions: sessionSnapshot(),
      }).toEqual(before);
      expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(db.raw.prepare("PRAGMA foreign_keys").get()).toEqual({
        foreign_keys: 1,
      });

      for (const profile of profiles) {
        db.raw
          .prepare(profileInsert(profile))
          .run(
            "other-profile",
            "other-org",
            "shared-local-id",
            ...profile.values,
          );
      }
      const prefs = profiles.find(
        (profile) => profile.table === "patient_app_preferences",
      );
      if (!prefs) throw new Error("Missing preferences fixture");
      expect(() =>
        db.raw
          .prepare(profileInsert(prefs))
          .run("orphan", "wrong-org", "shared-local-id", ...prefs.values),
      ).toThrow("FOREIGN KEY constraint failed");
      db.raw.exec(`INSERT INTO patient_sessions (org_id,token_hash,patient_id,expires_at)
        VALUES ('other-org','unaffected','shared-local-id','2099-01-01')`);
      const sessions = db.raw.prepare(
        "SELECT org_id FROM patient_sessions ORDER BY org_id",
      );
      db.raw.exec(
        `UPDATE patient_credentials SET status='SUSPENDED' WHERE org_id='demo' AND patient_id='shared-local-id'`,
      );
      expect(sessions.all()).toEqual([{ org_id: "other-org" }]);
      db.raw.exec(`
        UPDATE patient_credentials SET status='ACTIVE' WHERE org_id='demo' AND patient_id='shared-local-id';
        INSERT INTO patient_sessions (org_id,token_hash,patient_id,expires_at) VALUES ('demo','post-upgrade','shared-local-id','2099-01-01');
        UPDATE patient_credentials SET password_hash='new-fixture-hash' WHERE org_id='other-org' AND patient_id='shared-local-id';
      `);
      expect(sessions.all()).toEqual([{ org_id: "demo" }]);
    } finally {
      db.close();
    }
  },
);

it("rolls back a failed migration transaction and applies it on retry", async () => {
  const db = new LocalDatabase();
  try {
    const oldMigrationFiles = applyThrough(db, "0027");
    seedProfiles(db);
    const schemaRows = () =>
      db.raw.prepare("SELECT name,sql FROM sqlite_schema ORDER BY name").all();
    const before = { schema: schemaRows(), profiles: profileRows(db) };
    const statements = splitSqlScript(readFileSync(migrationPath, "utf8")).map(
      (sql) => db.prepare(sql),
    );
    const record = db
      .prepare("INSERT INTO standalone_schema_migrations VALUES (?)")
      .bind(basename(migrationPath));
    await expect(
      db.batch([
        ...statements,
        record,
        db.prepare("SELECT * FROM simulated_failure"),
      ]),
    ).rejects.toThrow("no such table: simulated_failure");
    expect({ schema: schemaRows(), profiles: profileRows(db) }).toEqual(before);
    expect(db.raw.prepare(migrationLedger).all()).toEqual(oldMigrationFiles);
    migrateLocal(db);
    expect(db.raw.prepare(migrationLedger).all()).toEqual(
      clinicalMigrationPaths.map((path) => ({ name: basename(path) })),
    );
    expect(profileRows(db)).toEqual(before.profiles);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});

it("keeps authenticated preference writes and reads separate for identical local patient IDs", async () => {
  const db = new LocalDatabase();
  try {
    migrateLocal(db);
    seedPatients(db);
    const env: Env = { DB: db, ENVIRONMENT: "test" };
    const demo = await issuePatientSession(
      env,
      "demo",
      "shared-local-id",
      false,
      true,
    );
    const other = await issuePatientSession(
      env,
      "other-org",
      "shared-local-id",
      false,
      true,
    );
    if (!demo || !other)
      throw new Error("Synthetic durable sessions unavailable");
    function request(token: string, language?: string) {
      return app.request(
        "http://127.0.0.1/api/v1/patient/shared-local-id/preferences",
        {
          method: language ? "PUT" : "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: language ? JSON.stringify({ language }) : undefined,
        },
        env,
      );
    }
    expect((await request(demo.token, "ta")).status).toBe(200);
    expect((await request(other.token, "en")).status).toBe(200);
    expect((await request(demo.token, "hi")).status).toBe(200);
    expect(await (await request(demo.token)).json()).toMatchObject({
      success: true,
      preferences: { language: "hi" },
    });
    expect(await (await request(other.token)).json()).toMatchObject({
      success: true,
      preferences: { language: "en" },
    });
  } finally {
    db.close();
  }
});
