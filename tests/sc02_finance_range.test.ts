import { expect, it, vi } from "vitest";
import { clinicalDay } from "../backend/src/modules/dispensing/prescription-review";
import type { HqFinance } from "../packages/shared/hq-command";
import { phase4Fixture } from "./phase4-fixture";
import { r05Hq } from "./r05-fixture";

it("keeps posted date ranges, late reversals, clinic, and tenant totals exact", async () => {
  const day = clinicalDay();
  const dateAt = (offset: number) =>
    new Date(Date.parse(`${day}T00:00:00Z`) + offset * 86_400_000)
      .toISOString()
      .slice(0, 10);
  const { db, login, request } = await phase4Fixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${day}T18:29:59Z`));
  try {
    const [admin, manager, foreign] = await Promise.all([
      login("admin"),
      login("clinic-admin"),
      login("admin", "other-org"),
    ]);
    const report = async (token: string, period: string) => {
      const response = await request(`${r05Hq}/finance?period=${period}`, {
        token,
      });
      expect(response.status).toBe(200);
      return (await response.json()) as HqFinance;
    };
    const journal = async (
      org: string,
      id: string,
      clinic: string,
      date: string,
      amount: number,
      posted = true,
    ) => {
      const debit = Math.max(amount, 0);
      const credit = Math.max(-amount, 0);
      const statements = [
        db
          .prepare("INSERT INTO journals VALUES(?,?,?,'synthetic',?,?,'draft')")
          .bind(org, id, clinic, id, date),
        db
          .prepare(
            "INSERT INTO journal_lines VALUES(?,?,?,'inventory_writeoff_loss',?,?),(?,?,?,'cash',?,?)",
          )
          .bind(
            org,
            `${id}-loss`,
            id,
            debit,
            credit,
            org,
            `${id}-cash`,
            id,
            credit,
            debit,
          ),
      ];
      if (posted) {
        statements.push(
          db
            .prepare(
              "UPDATE journals SET status='posted' WHERE org_id=? AND id=?",
            )
            .bind(org, id),
        );
      }
      await db.batch(statements);
    };

    await journal("demo", "history", "north", dateAt(-7), 500);
    await journal("demo", "shared", "north", dateAt(-6), 300);
    await journal("demo", "current", "north", day, 175);
    await journal("demo", "east", "east", day, 75);
    await journal("demo", "future", "north", dateAt(1), 900);
    await journal("demo", "draft", "north", day, 222, false);
    await journal("other-org", "shared", "north", day, 9000);

    expect(await report(manager.token, "today")).toMatchObject({
      from: day,
      through: day,
      journalCount: 1,
      operatingExpensesPaise: 175,
    });
    await journal("demo", "late-reversal", "north", day, -125);
    expect(await report(manager.token, "today")).toMatchObject({
      journalCount: 2,
      debitPaise: 300,
      creditPaise: 300,
      operatingExpensesPaise: 50,
    });
    expect(await report(admin.token, "week")).toMatchObject({
      from: dateAt(-6),
      journalCount: 4,
      debitPaise: 675,
      creditPaise: 675,
      operatingExpensesPaise: 425,
      operatingProfitPaise: -425,
    });
    expect(await report(admin.token, "all")).toMatchObject({
      from: null,
      journalCount: 5,
      debitPaise: 1175,
      creditPaise: 1175,
      operatingExpensesPaise: 925,
    });
    expect(await report(foreign.token, "all")).toMatchObject({
      journalCount: 1,
      debitPaise: 9000,
      operatingExpensesPaise: 9000,
    });

    vi.setSystemTime(new Date(`${day}T18:30:00Z`));
    expect(await report(admin.token, "today")).toMatchObject({
      from: dateAt(1),
      through: dateAt(1),
      journalCount: 1,
      operatingExpensesPaise: 900,
    });
  } finally {
    vi.useRealTimers();
    db.close();
  }
});
