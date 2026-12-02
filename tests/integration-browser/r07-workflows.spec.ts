import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { demoPassword } from "../../backend/local/seed";
import { loginResponseSchema } from "../../packages/shared/integration";

async function login(page: Page, user: string, orgId = "demo") {
  const response = await page.request.post("/api/v1/auth/login", {
    data: { orgId, email: `${user}@demo.test`, password: demoPassword },
  });
  expect(response.status()).toBe(200);
  const session = loginResponseSchema.parse(await response.json());
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(
    (value) => localStorage.setItem("cf_auth_session", JSON.stringify(value)),
    session,
  );
  return {
    Authorization: `Bearer ${session.token}`,
    "Idempotency-Key": crypto.randomUUID(),
  };
}

test("moves a patient to a ready bed, discharges safely, and posts the room charge as a manager", async ({
  page,
  browser,
}) => {
  const manager = await browser.newPage({
    baseURL: test.info().project.use.baseURL,
  });
  const doctor = await login(page, "doctor");
  const nurse = await login(page, "nurse");
  const admin = await login(manager, "clinic-admin");
  const post = (path: string, headers: Record<string, string>, data: object) =>
    page.request.post(`/api/v1${path}`, { headers, data });
  const created = await post("/encounters", doctor, {
    patient: {
      name: "Synthetic ward patient",
      birthDate: "1990-01-01",
      gender: "female",
      language: "en-IN",
    },
    chiefComplaint: "Synthetic workflow exercise",
    answers: { chestPain: "no", breathless: "no", fainting: "no" },
    careConsent: true,
    synthetic: true,
  });
  expect(created.status()).toBe(201);
  const encounterId = (await created.json()).id;
  const locations = [];
  for (const label of ["Synthetic Bed A", "Synthetic Bed B"]) {
    const bed = await post("/clinical/ipd/locations", nurse, {
      room: "Synthetic Ward",
      label,
    });
    expect(bed.status()).toBe(201);
    locations.push((await bed.json()).id);
  }
  const assigned = await post("/clinical/ipd/admissions", nurse, {
    locationId: locations[0],
    encounterId,
    doctorId: "doctor",
    reason: "Synthetic observation",
  });
  expect(assigned.status()).toBe(201);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/erp.html#/app/ipd");
    const oldBed = page.getByRole("group", {
      name: "Synthetic Ward · Synthetic Bed A",
    });
    const newBed = page.getByRole("group", {
      name: "Synthetic Ward · Synthetic Bed B",
    });
    await oldBed.getByLabel("Destination bed").selectOption(locations[1]);
    await oldBed.getByRole("button", { name: "Transfer", exact: true }).click();
    await expect(
      page.getByText("Transfer recorded. Previous bed requires cleaning."),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Synthetic Ward · Synthetic Bed A" }),
    ).toBeVisible();
    await expect(
      oldBed.getByText("Cleaning required", { exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
    await newBed
      .getByRole("button", { name: "Discharge", exact: true })
      .click();
    await expect(
      page.getByText(
        "Bed marked for cleaning. Room charges are ready for billing review.",
      ),
    ).toBeVisible();
    await manager.bringToFront();
    await manager.goto("/erp.html#/app/ipd");
    await expect(
      manager.getByRole("heading", { name: "Ward billing" }),
    ).toBeVisible();
    await manager.getByLabel("Room charges (₹)").fill("125.50");
    const roomPost = manager.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/billing"),
    );
    await manager.getByRole("button", { name: "Post charges" }).press("Enter");
    expect((await roomPost).status()).toBe(201);
    await expect(manager.getByText(/₹125\.50 posted · Journal/)).toBeVisible();
    expect(
      (
        await manager.request.get("/api/v1/clinical/ledger", { headers: admin })
      ).status(),
    ).toBe(403);
    expect(
      (
        await page.request.get("/api/v1/clinical/ipd/billing", {
          headers: nurse,
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await page.request.get("/api/v1/clinical/ipd/billing", {
          headers: doctor,
        })
      ).status(),
    ).toBe(403);
    await manager.reload();
    await expect(manager.getByText(/₹125\.50 posted · Journal/)).toBeVisible();
  } finally {
    await manager.close();
  }
});

test("approves a supplier, links it to a purchase order and receives only accepted units", async ({
  page,
  browser,
}) => {
  const receiver = await browser.newPage({
    baseURL: test.info().project.use.baseURL,
  });
  const manager = await login(page, "clinic-admin");
  const adminPage = await browser.newPage({
    baseURL: test.info().project.use.baseURL,
  });
  const admin = await login(adminPage, "admin");
  await login(receiver, "cashier");
  try {
    const sku = "synthetic-r07-browser";
    const catalog = await page.request.post(
      "/api/v1/clinical/pharmacy/catalog",
      {
        headers: admin,
        data: {
          id: sku,
          brand: "Synthetic R07 item",
          salt: "Synthetic medicine",
          strengthMg: 20,
          form: "tablet",
          nti: false,
          scheduleH: false,
          gstBps: 0,
        },
      },
    );
    expect(catalog.status()).toBe(201);
    await page.bringToFront();
    await page.goto("/erp.html#/app/procurement/suppliers");
    await expect(
      page.getByRole("heading", { name: "No approved suppliers" }),
    ).toBeVisible();
    await page.getByLabel("Supplier name").fill("Synthetic R07 vendor");
    const supplierPost = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/suppliers"),
    );
    await page.getByRole("button", { name: "Approve supplier" }).press("Enter");
    expect((await supplierPost).status()).toBe(201);
    await expect(page.getByText("Supplier approved.")).toBeVisible();
    await page.getByRole("button", { name: "Purchase orders" }).click();
    await page
      .getByLabel("Approved supplier")
      .selectOption({ label: "Synthetic R07 vendor" });
    await page.getByLabel("Catalog item").selectOption(sku);
    await page.getByLabel("Units", { exact: true }).fill("8");
    await page.getByLabel("Unit cost (₹)").fill("1.01");
    await page.getByLabel("Unit selling price (₹)").fill("2.45");
    await page.getByRole("button", { name: "Create draft" }).click();
    await expect(page.getByText("Purchase order created.")).toBeVisible();
    await page.getByRole("button", { name: /Issue/ }).click();
    await expect(page.getByText("Order issued for receiving.")).toBeVisible();
    await receiver.bringToFront();
    await receiver.goto("/erp.html#/app/procurement/grn");
    await receiver.getByLabel("Issued order line").selectOption({ index: 1 });
    await receiver.getByLabel("Batch number").fill("SYN-R07-BROWSER");
    await receiver.getByLabel("Expiry").fill("2099-12-31");
    await receiver.getByLabel("Received").fill("5");
    await receiver.getByLabel("Damaged").fill("2");
    await receiver.getByLabel("Invoice reference").fill("SYN-R07");
    await receiver.getByRole("button", { name: "Post goods receipt" }).click();
    await expect(receiver.getByText(/Goods receipt recorded/)).toBeVisible();
    const orders = await page.request.get(
      "/api/v1/clinical/procurement/orders",
      { headers: manager },
    );
    expect(orders.status()).toBe(200);
    const result = (await orders.json()) as {
      orders: Array<{ supplierReference: string }>;
    };
    expect(
      result.orders.filter(
        (order) => order.supplierReference === "Synthetic R07 vendor",
      ),
    ).toEqual([
      expect.objectContaining({
        supplierId: expect.any(String),
        outstanding: 5,
        status: "partial",
      }),
    ]);
  } finally {
    await receiver.close();
    await adminPage.close();
  }
});

test("records a recurring expense with a ledger link and reconciles the equipment valuation", async ({
  page,
}) => {
  const admin = await login(page, "admin");
  const day = (offset: number) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
      new Date(Date.now() + offset * 86_400_000),
    );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/erp.html#/app/command/expenses");
  await page
    .getByRole("button", { name: "Record Expense", exact: true })
    .click();
  const expense = page.getByRole("dialog", { name: "Record Other Expense" });
  await expense
    .getByPlaceholder("e.g. Electricity")
    .fill("Synthetic recurring utilities");
  await expense.locator("[name=amount]").fill("100");
  await expense.locator("[name=tax_percentage]").fill("7.5");
  await expense.locator("[name=expense_date]").fill(day(-1));
  await expense
    .getByRole("button", { name: "Record Expense", exact: true })
    .click();
  const row = page
    .getByRole("row")
    .filter({ hasText: "Synthetic recurring utilities" });
  await expect(row).toContainText("₹107.50");
  await expect(row).toContainText("Journal");
  await row.getByRole("button", { name: "Record occurrence" }).click();
  await page.getByLabel("Occurrence date").fill(day(0));
  await page.getByRole("button", { name: "Post occurrence" }).click();
  await expect(row).toHaveCount(2);

  await page.goto("/erp.html#/app/command/equipment");
  await page
    .getByRole("button", { name: "Add Equipment", exact: true })
    .first()
    .click();
  const equipment = page.getByRole("dialog", { name: "Add New Equipment" });
  await equipment.locator("[name=name]").fill("Synthetic hospital beds");
  await equipment.locator("[name=category]").selectOption("BEDS");
  await equipment.locator("[name=quantity]").fill("3");
  await equipment.locator("[name=purchase_cost]").fill("12.34");
  await equipment
    .getByRole("button", { name: "Add Equipment", exact: true })
    .click();
  await expect(
    page.getByRole("row").filter({ hasText: "Synthetic hospital beds" }),
  ).toContainText("Total: ₹37.02");
  await expect(page.getByText("₹37.02", { exact: true })).toBeVisible();
  const additional = await page.request.post(
    "/api/v1/clinical/command/equipment",
    {
      headers: admin,
      data: {
        clinic_id: null,
        name: "Synthetic excluded laptop",
        category: "IT",
        quantity: 2,
        purchase_cost_paise: 10000,
        purchase_date: day(0),
      },
    },
  );
  expect(additional.status()).toBe(201);
  await page.reload();
  await expect(
    page.getByText("Synthetic excluded laptop", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Beds", exact: true }).click();
  await expect(
    page.getByText("Synthetic excluded laptop", { exact: true }),
  ).toHaveCount(0);
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Generate Asset Report" }).click();
  const pdf = await downloaded;
  expect(await pdf.failure()).toBeNull();
  const report = await readFile(await pdf.path(), "latin1");
  expect(report).toContain("Synthetic hospital beds");
  expect(report).toContain("Total Asset Valuation: Rs. 37.02");
  expect(report).not.toContain("Synthetic excluded laptop");
  await page
    .getByPlaceholder("Search equipment by name or model...")
    .fill("nomatch");
  await expect(
    page.getByRole("row").filter({ hasText: "Synthetic hospital beds" }),
  ).toHaveCount(0);
  await page.goto("/erp.html#/app/ca");
  await expect(
    page.getByRole("heading", { name: "Posted financial records" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Lock period" })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("cell", { name: "command-expense", exact: true }),
  ).toHaveCount(2);
  const blocked = await page.request.post("/api/v1/clinical/ledger/lock", {
    headers: admin,
    data: { lockDate: day(0) },
  });
  expect(blocked.status()).toBe(403);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});

test("checks in an assigned nurse and shows verified duty after reloading", async ({
  page,
}) => {
  const manager = await login(page, "clinic-admin");
  const roster = "/api/v1/clinical/command/roster/north";
  const now = (offset: number) =>
    new Date(Date.now() + (330 + offset) * 60_000).toISOString().slice(11, 16);
  const shift = await page.request.post(`${roster}/shifts`, {
    headers: manager,
    data: {
      name: "Synthetic current shift",
      start_time: now(-10),
      end_time: now(80),
      grace_minutes: 5,
      late_cutoff_minutes: 30,
    },
  });
  expect(shift.status()).toBe(201);
  const assigned = await page.request.put(`${roster}/staff/nurse/shift`, {
    headers: manager,
    data: { shiftId: (await shift.json()).id },
  });
  expect(assigned.status()).toBe(200);
  await page.goto("/erp.html#/app/command/roster");
  const nurse = page
    .getByRole("row")
    .filter({ has: page.getByText("nurse", { exact: true }) });
  await nurse.getByRole("button", { name: "Check in", exact: true }).click();
  await expect(nurse.getByRole("button", { name: "Check out" })).toBeVisible();
  await page.reload();
  await expect(nurse.getByRole("button", { name: "Check out" })).toBeVisible();
  const duty = () =>
    page.request.get("/api/v1/clinical/command/hq/branches/north/duty", {
      headers: manager,
    });
  expect(await (await duty()).json()).toEqual({
    status: "verified",
    onDuty: 1,
  });
  await nurse.getByRole("button", { name: "Check out" }).click();
  await expect(nurse.getByRole("button", { name: "Check in" })).toBeVisible();
  expect(await (await duty()).json()).toEqual({
    status: "verified",
    onDuty: 0,
  });
});

test("runs the synthetic CBC explorer without a clinical session or report writes", async ({
  page,
}) => {
  await login(page, "doctor");
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/api/v1/cbc"))
      writes.push(request.method());
  });
  await page.goto("/erp.html#/app/doctor/cbc");
  const demo = page.getByRole("region", { name: "CBC Research Explorer" });
  await expect(
    demo.getByText("Experimental · Synthetic data only"),
  ).toBeVisible();
  await demo.getByRole("button", { name: "Try demo" }).click();
  await demo.getByRole("button", { name: "Run research model" }).click();
  await expect(demo.getByText("Model score: 0.653")).toBeVisible();
  await demo.getByLabel("Synthetic WBC").fill("0");
  await demo.getByRole("button", { name: "Run research model" }).click();
  await expect(demo.getByRole("alert")).toContainText(
    "must be positive finite numbers",
  );
  await expect(demo.getByText("Experimental model output")).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("lets an authorized CA operator close an accounting period", async ({
  page,
}) => {
  // This test uses the explicitly configured synthetic super-admin in the separate tenant.
  await login(page, "admin", "other-org");
  await page.goto("/erp.html#/app/ca");
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
  }).format(new Date());
  await page.getByLabel("Lock through date").fill(day);
  await page.getByLabel("Confirm closing this period.").check();
  await page.getByRole("button", { name: "Lock period" }).click();
  await expect(page.getByText(`Periods locked through ${day}`)).toBeVisible();
  await page.reload();
  await expect(page.getByText(`Periods locked through ${day}`)).toBeVisible();
});

test("keeps each acknowledged Code Blue reachable outside the ward until resolution", async ({
  page,
}) => {
  const doctor = await login(page, "doctor");
  const nursePage = await page.context().newPage();
  const nurse = await login(nursePage, "nurse");
  const post = async (
    path: string,
    headers: Record<string, string>,
    data: object,
    status: number,
  ) => {
    const response = await page.request.post(`/api/v1${path}`, {
      headers,
      data,
    });
    expect(response.status()).toBe(status);
    return (await response.json()) as { id: string };
  };
  const alerts: Record<string, string> = {};
  for (const label of ["Alert A", "Alert B"]) {
    const encounter = await post(
      "/encounters",
      { ...doctor, "Idempotency-Key": crypto.randomUUID() },
      {
        patient: {
          name: `Synthetic patient ${label}`,
          birthDate: "1990-01-01",
          gender: "female",
          language: "en-IN",
        },
        chiefComplaint: "Synthetic Code Blue scope",
        answers: { chestPain: "no", breathless: "no", fainting: "no" },
        careConsent: true,
        synthetic: true,
      },
      201,
    );
    const bed = await post(
      "/clinical/ipd/locations",
      nurse,
      { room: "Synthetic alerts", label },
      201,
    );
    await post(
      "/clinical/ipd/admissions",
      nurse,
      {
        locationId: bed.id,
        encounterId: encounter.id,
        doctorId: "doctor",
        reason: "Synthetic observation",
      },
      201,
    );
    const alert = await post(
      `/clinical/ipd/beds/${bed.id}/distress`,
      nurse,
      { reason: "Synthetic alert" },
      201,
    );
    alerts[label] = alert.id;
    await post(
      `/clinical/ipd/distress/${alert.id}/acknowledge`,
      doctor,
      {},
      200,
    );
  }
  await nursePage.close();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/erp.html#/app/ayush");
  const incidents = page.getByRole("combobox", {
    name: "Active Code Blue alerts",
  });
  await expect(incidents.getByRole("option")).toHaveCount(2);
  await incidents.selectOption(alerts["Alert A"]!);
  await page.getByRole("button", { name: "Open En Route" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Attending doctor · En Route",
  });
  await expect(dialog.getByText(/Synthetic alerts · Alert A/)).toBeVisible();
  await dialog.getByRole("button", { name: "Resolve Code Blue" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByText("Code Blue · Synthetic alerts · Alert B", { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});

test("shows a current emergency referral to its doctor and retains the acknowledgement through bay release", async ({
  page,
  browser,
}) => {
  const stat = await browser.newPage({
    baseURL: test.info().project.use.baseURL,
  });
  const nurse = await login(stat, "stat-nurse");
  const doctor = await login(page, "doctor");
  const outsider = await browser.newPage({
    baseURL: test.info().project.use.baseURL,
  });
  const other = await login(outsider, "doctor", "other-org");
  const base = "/api/v1/clinical/casualty";
  try {
    const encounter = await stat.request.post("/api/v1/encounters", {
      headers: nurse,
      data: {
        patient: {
          name: "Synthetic casualty handoff",
          birthDate: "1990-01-01",
          gender: "female",
          language: "en-IN",
        },
        chiefComplaint: "Synthetic emergency case",
        answers: { chestPain: "yes", breathless: "no", fainting: "no" },
        careConsent: true,
        synthetic: true,
      },
    });
    expect(encounter.status()).toBe(201);
    const { id: encounterId } = (await encounter.json()) as { id: string };
    const bed = await stat.request.post(`${base}/locations`, {
      headers: nurse,
      data: { room: "Synthetic casualty", label: "Workflow Bay" },
    });
    expect(bed.status()).toBe(201);
    const { id: locationId } = (await bed.json()) as { id: string };
    await stat.goto("/erp.html#/app/casualty/triage");
    await stat
      .getByRole("combobox", { name: "Encounter", exact: true })
      .selectOption(encounterId);
    await stat
      .getByRole("combobox", { name: "Attending doctor", exact: true })
      .selectOption("doctor");
    await stat.getByRole("button", { name: "Refer to doctor" }).click();
    await expect(stat.getByText("Emergency encounter referred.")).toBeVisible();
    const board = await page.request.get(`${base}/board`, { headers: doctor });
    const waiting = (await board.json()) as {
      encounters: Array<{ id: string; referredAt: string }>;
    };
    const referredAt = waiting.encounters.find(
      (item) => item.id === encounterId,
    )!.referredAt;
    const ack = `${base}/referrals/${encounterId}/acknowledge`;
    expect(
      (
        await outsider.request.post(ack, {
          headers: other,
          data: { referredAt },
        })
      ).status(),
    ).toBe(404);
    expect(
      (
        await stat.request.post(ack, { headers: nurse, data: { referredAt } })
      ).status(),
    ).toBe(403);
    await page.goto("/erp.html#/app/casualty/triage");
    await page
      .getByRole("listitem")
      .filter({ hasText: "Synthetic casualty handoff" })
      .getByRole("button", { name: "Acknowledge referral" })
      .press("Enter");
    await expect(
      page.getByText("Referral acknowledged", { exact: true }),
    ).toBeVisible();
    const replay = await page.request.post(ack, {
      headers: doctor,
      data: { referredAt },
    });
    expect(replay.status()).toBe(200);
    expect(await replay.json()).toHaveProperty("acknowledgedAt");
    await page.reload();
    await expect(
      page.getByText("Referral acknowledged", { exact: true }),
    ).toBeVisible();
    await stat.bringToFront();
    await stat
      .getByRole("combobox", { name: "Encounter", exact: true })
      .selectOption(encounterId);
    await stat
      .getByRole("combobox", { name: "Location", exact: true })
      .selectOption(locationId);
    await stat
      .getByRole("combobox", { name: "Attending doctor", exact: true })
      .selectOption("doctor");
    await stat.getByRole("button", { name: "Confirm assignment" }).click();
    await expect(stat.getByText("Emergency bay assigned.")).toBeVisible();
    expect(
      (
        await page.request.post(ack, { headers: doctor, data: { referredAt } })
      ).status(),
    ).toBe(404);
    await stat
      .getByRole("button", { name: "Release bay", exact: true })
      .click();
    await expect(stat.getByText("Location marked for cleaning.")).toBeVisible();
    await stat.getByRole("button", { name: "Mark ready", exact: true }).click();
    await expect(stat.getByText("Location available.")).toBeVisible();
  } finally {
    await stat.close();
    await outsider.close();
  }
});
