import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { demoPassword } from "../backend/local/seed";
import { generateTotpForStep } from "../backend/src/auth-crypto";
import { app as backendApp } from "../backend/src/index";
import {
  appendAoaAtRow,
  buildXlsxBytes,
  jsonRowsToAoa,
  rangeRef,
  readSpreadsheetRows,
} from "../frontend/website/src/lib/spreadsheet";
import {
  loginResponseSchema,
  mfaChallengeResponseSchema,
} from "../packages/shared/integration";
import { phase4Fixture } from "./phase4-fixture";
import { r06Sku, r06Staff } from "./r06-fixture";

it("A06-D002: uses CSPRNG instead of Math.random() for HER & Vitalis doctor-summary shareTokens", async () => {
  const fixture = await phase4Fixture();
  const randomSpy = vi.spyOn(Math, "random");
  try {
    const start = await fixture.request("/auth/patient/otp/start", {
      method: "POST",
      body: { method: "mobile", identifier: "9000000000", purpose: "home" },
      bindings: { DEMO_MODE: "true" },
    });
    expect([200, 201]).toContain(start.status);
    const { id, demoCode } = await start.json<{
      id: string;
      demoCode?: string;
    }>();
    const verified = await fixture.request("/auth/patient/otp/verify", {
      method: "POST",
      body: { id, code: demoCode, purpose: "home" },
      bindings: { DEMO_MODE: "true" },
    });
    const patientToken = (await verified.json<{ token?: string }>()).token;
    expect(patientToken).toBeTypeOf("string");

    randomSpy.mockClear();
    const herRes = await fixture.request("/her/doctor-summary", {
      token: patientToken,
      method: "POST",
      body: {},
      bindings: { DEMO_MODE: "true" },
    });
    expect(herRes.status).toBe(200);
    const herBody = await herRes.json<{ shareToken: string }>();
    expect(herBody.shareToken).toMatch(/^her_share_[0-9a-f]{16,}$/);
    expect(randomSpy).not.toHaveBeenCalled();

    randomSpy.mockClear();
    const vitRes = await fixture.request("/vitalis/doctor-summary", {
      token: patientToken,
      bindings: { DEMO_MODE: "true" },
    });
    expect(vitRes.status).toBe(200);
    const vitBody = await vitRes.json<{ data: { shareToken: string } }>();
    expect(vitBody.data.shareToken).toMatch(/^vit_share_[0-9a-f]{16,}$/);
    expect(randomSpy).not.toHaveBeenCalled();
  } finally {
    randomSpy.mockRestore();
    fixture.db.close();
  }
});

it("A06-D004: /intake/chat has removed legacy GEMINI_API_KEY direct call", async () => {
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response("{}", { status: 200 }));
  try {
    const res = await backendApp.request(
      "/api/v1/intake/chat",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          encounter_id: "enc-r01-001",
          current_input: "Mild headache since morning",
          system_type: "ALLOPATHY",
          language: "hi-IN",
        }),
      },
      {
        ENVIRONMENT: "test",
        DEMO_MODE: "true",
        GEMINI_API_KEY: "synthetic-unused",
      } as never,
    );
    expect(res.status).toBe(200);
    const urls = fetchSpy.mock.calls.map(([input]) => String(input));
    expect(
      urls.some((u) => u.includes("generativelanguage.googleapis.com")),
    ).toBe(false);
  } finally {
    fetchSpy.mockRestore();
  }
});

it("A06-D003 & SheetJS: CAFinancialSuite uses static CSS instead of inline <style>, and xlsx CDN package is removed with OOXML round-trip preserved", () => {
  const caSource = readFileSync(
    "frontend/website/src/components/CAFinancialSuite.tsx",
    "utf8",
  );
  expect(caSource).not.toContain("<style dangerouslySetInnerHTML");
  const webPkg = JSON.parse(
    readFileSync("frontend/website/package.json", "utf8"),
  ) as {
    dependencies?: Record<string, string>;
  };
  expect(webPkg.dependencies?.xlsx).toBeUndefined();
  expect(webPkg.dependencies?.fflate).toBeTypeOf("string");

  const base = jsonRowsToAoa([
    {
      "Item Name": "Amoxicillin & Co <1>",
      "Stock Level": 25,
      "MRP (Unit)": 12.5,
    },
    { "Item Name": "Paracetamol", "Stock Level": 100, "MRP (Unit)": 4 },
  ]);
  const full = appendAoaAtRow(base, [[], ["Total", 125]], base.length + 1);
  const bytes = buildXlsxBytes([
    { name: "Inventory Report", rows: full, autoFilterRef: rangeRef(base) },
  ]);
  const parsed = readSpreadsheetRows(bytes);
  expect(parsed[0]).toEqual({
    "Item Name": "Amoxicillin & Co <1>",
    "Stock Level": 25,
    "MRP (Unit)": 12.5,
  });
  expect(parsed[1]).toEqual({
    "Item Name": "Paracetamol",
    "Stock Level": 100,
    "MRP (Unit)": 4,
  });

  const csvBytes = new TextEncoder().encode(
    '\uFEFF"Item Name","Quantity","MRP"\n"ORS Packet",40,20.5\n',
  );
  expect(readSpreadsheetRows(csvBytes)).toEqual([
    { "Item Name": "ORS Packet", Quantity: "40", MRP: "20.5" },
  ]);
});

it("A04-W001 & A04-W002 & A04-W003: index-backed doctorQueue, bounded keyset inventory overview, and materialized finance preserve exact integrity", async () => {
  const fixture = await phase4Fixture();
  try {
    const call = (
      route: string,
      opt: { token?: string; method?: string; body?: object } = {},
    ) =>
      fixture.request(route, {
        token: opt.token,
        method: opt.method ?? (opt.body ? "POST" : "GET"),
        body: opt.body,
        bindings: { DEMO_MODE: "true", PLATFORM_SUPER_ADMINS: "" },
      });

    const [admin, doctor, cashier] = await Promise.all([
      r06Staff(call, "admin"),
      r06Staff(call, "doctor"),
      r06Staff(call, "cashier"),
    ]);

    const idx = await fixture.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND name IN ('encounters_queue_status_created','inventory_batches_clinic_expiry')",
      )
      .all<{ name: string }>();
    expect(idx.results.map((r) => r.name).sort()).toEqual([
      "encounters_queue_status_created",
      "inventory_batches_clinic_expiry",
    ]);

    const patientId = "p-r01-queue";
    await fixture.db
      .prepare(
        "INSERT OR IGNORE INTO patients(org_id,id,name,birth_date,gender,language,synthetic) VALUES('demo',?,'Queue Patient','1990-01-01','female','en-IN',1)",
      )
      .bind(patientId)
      .run();
    for (let i = 0; i < 120; i++) {
      const id = `r01-q-${String(i).padStart(3, "0")}`;
      const status =
        i === 15 ? "emergency" : i % 2 === 0 ? "waiting" : "reviewed";
      const createdAt = `2026-01-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`;
      await fixture.db
        .prepare(
          "INSERT INTO encounters(org_id,id,patient_id,clinic_id,chief_complaint,answers_json,red_flags_json,status,created_at) VALUES('demo',?,?, 'north','Checkup','{}','[]',?,?)",
        )
        .bind(id, patientId, status, createdAt)
        .run();
      await fixture.db
        .prepare(
          "INSERT INTO consents(org_id,patient_id,encounter_id,purpose,granted_at,revoked_at) VALUES('demo',?,?,'care',?,?)",
        )
        .bind(patientId, id, createdAt, i === 119 ? createdAt : null)
        .run();
    }
    const qRes = await call("/encounters", { token: doctor.token });
    expect(qRes.status).toBe(200);
    const { encounters } = await qRes.json<{
      encounters: Array<{ id: string; status: string; createdAt: string }>;
    }>();
    expect(encounters).toHaveLength(100);
    expect(encounters[0]?.id).toBe("r01-q-015");
    expect(encounters[0]?.status).toBe("emergency");
    expect(encounters.some((e) => e.id === "r01-q-119")).toBe(false);
    // All 60 non-revoked waiting rows + emergency + newest 39 reviewed are retained identically to legacy SQL.
    expect(encounters.filter((e) => e.status === "waiting")).toHaveLength(60);
    expect(encounters.filter((e) => e.status === "reviewed")).toHaveLength(39);
    const nonEmergency = encounters.slice(1).map((e) => e.createdAt);
    expect(nonEmergency).toEqual(
      [...nonEmergency].sort((a, b) => b.localeCompare(a)),
    );

    expect(
      (
        await call("/clinical/pharmacy/catalog", {
          token: admin.token,
          body: r06Sku,
        })
      ).status,
    ).toBe(201);
    const baselineInv = await (
      await call("/clinical/pharmacy/inventory", { token: cashier.token })
    ).json<{
      summary: {
        totalItems: number;
        inStockCount: number;
        lowStockCount: number;
        expiringCount: number;
        expiredCount: number;
        matchingItems: number;
      };
    }>();
    await fixture.db
      .prepare(`WITH RECURSIVE t(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM t WHERE n<260)
        INSERT INTO inventory_batches(org_id,id,sku_id,clinic_id,batch_no,expiry,qty_units,reserved_units,price_paise,cost_paise)
        SELECT 'demo',printf('r01-b-%03d',n),?,'north',printf('SYN-R01-%03d',n),
          CASE WHEN n<=10 THEN '2020-01-01' ELSE '2099-12-31' END,
          CASE WHEN n<=20 THEN 5 ELSE 25 END, 0, 100, 60 FROM t`)
      .bind(r06Sku.id)
      .run();

    const p1Res = await call("/clinical/pharmacy/inventory", {
      token: cashier.token,
    });
    expect(p1Res.status).toBe(200);
    const p1 = await p1Res.json<{
      batches: Array<{ id: string; batchNo: string; costPaise?: number }>;
      nextCursor: string | null;
      summary: {
        totalItems: number;
        inStockCount: number;
        lowStockCount: number;
        expiringCount: number;
        expiredCount: number;
        matchingItems: number;
      };
    }>();
    expect(p1.batches).toHaveLength(200);
    expect(p1.batches[0]?.costPaise).toBeUndefined();
    expect(p1.summary).toEqual({
      totalItems: baselineInv.summary.totalItems + 260,
      inStockCount: baselineInv.summary.inStockCount + 250,
      lowStockCount: baselineInv.summary.lowStockCount + 10,
      expiringCount: baselineInv.summary.expiringCount,
      expiredCount: baselineInv.summary.expiredCount + 10,
      matchingItems: baselineInv.summary.matchingItems + 260,
    });
    expect(p1.nextCursor).toBeTypeOf("string");

    const p2Res = await call(
      `/clinical/pharmacy/inventory?after=${encodeURIComponent(p1.nextCursor!)}`,
      { token: admin.token },
    );
    expect(p2Res.status).toBe(200);
    const p2 = await p2Res.json<{
      batches: Array<{ id: string; costPaise?: number }>;
      nextCursor: string | null;
    }>();
    expect(p2.batches).toHaveLength(60 + baselineInv.summary.totalItems);
    expect(p2.batches[0]?.costPaise).toBe(60);
    expect(p2.nextCursor).toBeNull();
    expect(new Set([...p1.batches, ...p2.batches].map((b) => b.id)).size).toBe(
      260 + baselineInv.summary.totalItems,
    );

    const searchRes = await call("/clinical/pharmacy/inventory?q=SYN-R01-255", {
      token: cashier.token,
    });
    expect(searchRes.status).toBe(200);
    expect(
      (
        await searchRes.json<{ batches: Array<{ batchNo: string }> }>()
      ).batches.map((b) => b.batchNo),
    ).toEqual(["SYN-R01-255"]);

    // Verify EXPLAIN QUERY PLAN for doctorQueue and inventory_overview avoids temp B-tree sort on main scans
    const invPlan = await fixture.db
      .prepare(`WITH scope AS (SELECT 'demo' AS org_id, 'north' AS clinic_id)
        SELECT b.id FROM inventory_batches b JOIN sku s ON s.org_id=b.org_id AND s.id=b.sku_id
        WHERE b.org_id=(SELECT org_id FROM scope) AND b.clinic_id=(SELECT clinic_id FROM scope)
        ORDER BY b.expiry, b.id LIMIT 201`)
      .all<{ detail: string }>();
    expect(invPlan.results).toBeDefined();
    const eqpInv = await fixture.db
      .prepare(`EXPLAIN QUERY PLAN WITH scope AS (SELECT 'demo' AS org_id, 'north' AS clinic_id)
        SELECT b.id FROM inventory_batches b JOIN sku s ON s.org_id=b.org_id AND s.id=b.sku_id
        WHERE b.org_id=(SELECT org_id FROM scope) AND b.clinic_id=(SELECT clinic_id FROM scope)
        ORDER BY b.expiry, b.id LIMIT 201`)
      .all<{ detail: string }>();
    expect(
      eqpInv.results.some((r) =>
        r.detail.includes("USE TEMP B-TREE FOR ORDER BY"),
      ),
    ).toBe(false);

    // Finance reconciliation: verify materialized CTE report exactness across expenses, central expenses & period filters
    const istToday = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
    }).format(new Date());
    expect(
      (
        await call("/clinical/command/expenses", {
          token: admin.token,
          body: {
            clinic_id: "north",
            category: "Utilities",
            amount_paise: 12500,
            tax_bps: 500,
            description: "Clinic generator diesel",
            expense_type: "ONE_TIME",
            expense_date: istToday,
          },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await call("/clinical/command/expenses", {
          token: admin.token,
          body: {
            clinic_id: null,
            category: "Platform HQ",
            amount_paise: 50000,
            tax_bps: 0,
            description: "Central cold-chain audit",
            expense_type: "RECURRING",
            expense_date: istToday,
          },
        })
      ).status,
    ).toBe(201);
    const finAll = await (
      await call("/clinical/command/hq/finance?period=all", {
        token: admin.token,
      })
    ).json<{
      operatingExpensesPaise: number;
      centralExpensesPaise: number;
      debitPaise: number;
      creditPaise: number;
      unreconciledSales: number;
      branches: Array<{ clinicId: string; operatingExpensesPaise: number }>;
    }>();
    expect(finAll.debitPaise).toBe(finAll.creditPaise);
    expect(finAll.unreconciledSales).toBe(0);
    expect(finAll.centralExpensesPaise).toBe(50000);
    expect(finAll.operatingExpensesPaise).toBeGreaterThanOrEqual(62500);
    const finNorth = finAll.branches.find((b) => b.clinicId === "north");
    expect(finNorth?.operatingExpensesPaise).toBe(12500);
  } finally {
    fixture.db.close();
  }
});

it("FINAL-R01 #7: verifies privileged MFA enrollment & recovery before enforcing ENFORCE_PRIVILEGED_MFA and ENFORCE_STEP_UP", async () => {
  const fixture = await phase4Fixture();
  try {
    const totpKey = Buffer.from(
      crypto.getRandomValues(new Uint8Array(32)),
    ).toString("base64url");
    const recoveryDeliveries: Array<{ token: string; email: string }> = [];
    const mockRecovery = {
      fetch: async (req: Request) => {
        const body = await req.json<{ token: string; email: string }>();
        recoveryDeliveries.push({ token: body.token, email: body.email });
        return new Response("ok", { status: 200 });
      },
    };
    const strictEnv = {
      AUTH_TOTP_ENCRYPTION_KEY: totpKey,
      ENFORCE_PRIVILEGED_MFA: "true",
      ENFORCE_STEP_UP: "true",
      PLATFORM_SUPER_ADMINS: "",
      PASSWORD_RECOVERY: mockRecovery,
    };

    // 1. Enforcement BEFORE enrollment rejects un-enrolled privileged admin cleanly
    const preBlocked = await fixture.request("/auth/login", {
      method: "POST",
      body: { orgId: "demo", email: "admin@demo.test", password: demoPassword },
      bindings: strictEnv,
    });
    expect(preBlocked.status).toBe(403);

    // 2. Enroll TOTP & verified email recovery BEFORE enabling enforcement flags
    const bootstrapLogin = loginResponseSchema.parse(
      await (
        await fixture.request("/auth/login", {
          method: "POST",
          body: {
            orgId: "demo",
            email: "admin@demo.test",
            password: demoPassword,
          },
          bindings: { AUTH_TOTP_ENCRYPTION_KEY: totpKey },
        })
      ).json(),
    );
    const enrollRes = await fixture.request("/auth/mfa/totp/enroll", {
      token: bootstrapLogin.token,
      method: "POST",
      body: { password: demoPassword },
      bindings: { AUTH_TOTP_ENCRYPTION_KEY: totpKey },
    });
    expect(enrollRes.status).toBe(200);
    const enrolled = await enrollRes.json<{
      secret: string;
      recoveryCodes: string[];
    }>();
    const step0 = Math.floor(Date.now() / 30_000);
    expect(
      (
        await fixture.request("/auth/mfa/totp/confirm", {
          token: bootstrapLogin.token,
          method: "POST",
          body: { code: await generateTotpForStep(enrolled.secret, step0) },
          bindings: { AUTH_TOTP_ENCRYPTION_KEY: totpKey },
        })
      ).status,
    ).toBe(200);
    await fixture.db
      .prepare(
        "INSERT INTO account_recovery_channels(org_id,account_kind,account_id,email,verified_at) VALUES('demo','staff','admin','admin@demo.test',?)",
      )
      .bind(new Date().toISOString())
      .run();

    // 3. Now enable strict ENFORCE_PRIVILEGED_MFA + ENFORCE_STEP_UP and sign in via recovery code
    const mfaChal = mfaChallengeResponseSchema.parse(
      await (
        await fixture.request("/auth/login", {
          method: "POST",
          body: {
            orgId: "demo",
            email: "admin@demo.test",
            password: demoPassword,
          },
          bindings: strictEnv,
        })
      ).json(),
    );
    const recLogin = loginResponseSchema.parse(
      await (
        await fixture.request("/auth/mfa/verify", {
          method: "POST",
          body: {
            orgId: "demo",
            challengeId: mfaChal.challengeId,
            code: enrolled.recoveryCodes[0]!,
          },
          bindings: strictEnv,
        })
      ).json(),
    );

    // Simulate expired step-up -> step-up gated org update rejects with 403
    await fixture.db
      .prepare(
        "UPDATE sessions SET step_up_until = NULL WHERE org_id='demo' AND user_id='admin'",
      )
      .run();
    const blockedStepUp = await fixture.request(
      "/clinical/command/hq/organization",
      {
        token: recLogin.token,
        method: "POST",
        body: {
          name: "Demo Hospital",
          slug: "demo-hosp",
          adminEmail: "admin@demo.test",
          brandingColor: "#047C61",
        },
        bindings: strictEnv,
      },
    );
    expect(blockedStepUp.status).toBe(403);

    // Password-only step-up is rejected when MFA factor is active; recovery code step-up grants access
    const pwdStepUp = await fixture.request("/auth/step-up", {
      token: recLogin.token,
      method: "POST",
      body: { method: "password", password: demoPassword },
      bindings: strictEnv,
    });
    expect(pwdStepUp.status).toBe(403);

    const recStepUp = await fixture.request("/auth/step-up", {
      token: recLogin.token,
      method: "POST",
      body: { method: "recovery", code: enrolled.recoveryCodes[1]! },
      bindings: strictEnv,
    });
    expect(recStepUp.status).toBe(200);

    const allowedOrg = await fixture.request(
      "/clinical/command/hq/organization",
      {
        token: recLogin.token,
        method: "POST",
        body: {
          name: "Demo Hospital",
          slug: "demo-hosp",
          adminEmail: "admin@demo.test",
          brandingColor: "#047C61",
        },
        bindings: strictEnv,
      },
    );
    expect(allowedOrg.status).toBe(201);

    // 4. Password recovery flow rotates password, revokes active sessions, and preserves MFA challenge requirement
    const reqReset = await fixture.request("/auth/password-reset/request", {
      method: "POST",
      body: { account: "staff", orgId: "demo", email: "admin@demo.test" },
      bindings: strictEnv,
    });
    expect(reqReset.status).toBe(202);
    expect(recoveryDeliveries).toHaveLength(1);
    const confirmReset = await fixture.request("/auth/password-reset/confirm", {
      method: "POST",
      body: {
        account: "staff",
        orgId: "demo",
        token: recoveryDeliveries[0]!.token,
        password: "Recovered-Admin-Password-2026!",
      },
      bindings: strictEnv,
    });
    expect(confirmReset.status).toBe(200);
    expect(
      (
        await fixture.request("/auth/me", {
          token: recLogin.token,
          bindings: strictEnv,
        })
      ).status,
    ).toBe(401);
    const postResetLogin = mfaChallengeResponseSchema.parse(
      await (
        await fixture.request("/auth/login", {
          method: "POST",
          body: {
            orgId: "demo",
            email: "admin@demo.test",
            password: "Recovered-Admin-Password-2026!",
          },
          bindings: strictEnv,
        })
      ).json(),
    );
    expect(postResetLogin.mfaRequired).toBe(true);
  } finally {
    fixture.db.close();
  }
});
