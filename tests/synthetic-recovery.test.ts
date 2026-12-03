import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup } from "node:sqlite";
import { expect, it } from "vitest";
import { LocalDatabase } from "../backend/local/database";
import {
  clinicalMigrationPaths,
  migrateLocal,
  migrationScripts,
} from "../backend/local/migrate";
import { tenantDb } from "../backend/src/database";

it.each(["current", "0018"])(
  "restores %s consent, stock and balanced integer-paise journals",
  async (base) => {
    const workspace = mkdtempSync(
      join(tmpdir(), "jeevika-synthetic-recovery-"),
    );
    const db = new LocalDatabase(join(workspace, "source.sqlite"));
    try {
      const lastDeployed = clinicalMigrationPaths.findIndex((file) =>
        file.includes("0018_continuity_of_care"),
      );
      expect(lastDeployed).toBeGreaterThanOrEqual(0);
      if (base === "current") migrateLocal(db);
      else
        for (const sql of migrationScripts().slice(0, lastDeployed + 1))
          db.raw.exec(sql);
      for (const orgId of ["demo", "other-org"]) {
        const repo = tenantDb({ db, orgId });
        const amount = orgId === "demo" ? 4200 : 9000;
        await repo.batch([
          repo.statement(
            "INSERT INTO clinics(org_id,id,name) VALUES(:org,'clinic','Synthetic clinic')",
          ),
          repo.statement(
            "INSERT INTO patients(org_id,id,name,birth_date,gender,language,synthetic) VALUES(:org,'patient','Synthetic patient','1990-01-01','other','en-IN',1)",
          ),
          repo.statement(`INSERT INTO encounters(org_id,id,patient_id,clinic_id,chief_complaint,answers_json,red_flags_json,status,created_at)
          VALUES(:org,'encounter','patient','clinic','Synthetic','{}','[]','waiting','2026-12-03T00:00:00Z')`),
          repo.statement(
            "INSERT INTO consents(org_id,patient_id,encounter_id,purpose,granted_at) VALUES(:org,'patient','encounter','care','2026-12-03T00:00:00Z')",
          ),
          repo.statement(
            "INSERT INTO sku(org_id,id,brand,salt,strength_mg,form,nti,schedule_h,gst_bps) VALUES(:org,'sku','Synthetic','Synthetic',100,'tablet',0,0,0)",
          ),
          repo.statement(`INSERT INTO inventory_batches(org_id,id,sku_id,clinic_id,batch_no,expiry,qty_units,price_paise,cost_paise)
          VALUES(:org,'batch','sku','clinic','batch','2099-01-01',10,500,400)`),
          repo.statement(
            "INSERT INTO journals(org_id,id,clinic_id,ref_type,ref_id,date,status) VALUES(:org,'journal','clinic','synthetic','journal','2026-12-03','draft')",
          ),
          repo.statement(
            "INSERT INTO journal_lines(org_id,id,journal_id,account,debit_paise,credit_paise) VALUES(:org,'debit','journal','inventory_writeoff_loss',?,0)",
            amount,
          ),
          repo.statement(
            "INSERT INTO journal_lines(org_id,id,journal_id,account,debit_paise,credit_paise) VALUES(:org,'credit','journal','cash',0,?)",
            amount,
          ),
          repo.statement(
            "UPDATE journals SET status='posted' WHERE org_id=:org AND id='journal'",
          ),
        ]);
      }
      const restoredFile = join(workspace, "restored.sqlite");
      const start = performance.now();
      await backup(db.raw, restoredFile);
      const restored = new LocalDatabase(restoredFile);
      try {
        if (base === "0018") {
          for (const sql of migrationScripts().slice(lastDeployed + 1))
            restored.raw.exec(sql);
        }
        expect(restored.raw.prepare("PRAGMA foreign_key_check").all()).toEqual(
          [],
        );
        for (const [orgId, amount] of [
          ["demo", 4200],
          ["other-org", 9000],
        ] as const) {
          const repo = tenantDb({ db: restored, orgId });
          expect(
            await repo
              .statement(
                "SELECT SUM(debit_paise) AS debit,SUM(credit_paise) AS credit FROM journal_lines WHERE org_id=:org",
              )
              .first(),
          ).toEqual({ debit: amount, credit: amount });
          expect(
            await repo
              .statement(
                "SELECT patient_id,revoked_at FROM consents WHERE org_id=:org",
              )
              .first(),
          ).toEqual({ patient_id: "patient", revoked_at: null });
          expect(
            await repo
              .statement(
                "SELECT qty_units,reserved_units FROM inventory_batches WHERE org_id=:org",
              )
              .first(),
          ).toEqual({ qty_units: 10, reserved_units: 0 });
        }
        console.info(
          `Synthetic snapshot, open and verification: ${(performance.now() - start).toFixed(1)} ms; zero fixture changes lost from the checkpoint`,
        );
      } finally {
        restored.close();
      }
    } finally {
      db.close();
      rmSync(workspace, { recursive: true, force: true });
    }
  },
);
