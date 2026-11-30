import { expect, type Page, test } from "@playwright/test";
import { demoPassword } from "../../backend/local/seed";
import { loginResponseSchema } from "../../packages/shared/integration";
import {
  type R06Request,
  r06Dispense,
  r06ReviewedVisit,
  r06Staff,
  r06Stock,
} from "../r06-fixture";

const route = "/clinical/command/notifications";
const org = "other-org";

function localApi(page: Page): R06Request {
  return async (path, options) => {
    const response = await page.request.fetch(`/api/v1${path}`, {
      method: options?.method ?? "GET",
      headers: {
        "Idempotency-Key": crypto.randomUUID(),
        ...(options?.token ? { Authorization: `Bearer ${options.token}` } : {}),
      },
      data: options?.body,
    });
    return { status: response.status(), json: () => response.json() };
  };
}

test("shows canonical notifications and persists read state in a second browser context", async ({
  page,
  browser,
}) => {
  const request = localApi(page);
  const cashier = await r06Staff(request, "cashier", org);
  async function installSession(target: Page) {
    const response = await target.request.post("/api/v1/auth/login", {
      data: {
        orgId: "demo",
        email: "cashier@demo.test",
        password: demoPassword,
      },
    });
    expect(response.status()).toBe(200);
    const session = loginResponseSchema.parse(await response.json());
    await target.addInitScript((value) => {
      localStorage.setItem("cf_auth_session", JSON.stringify(value));
    }, session);
    return session;
  }
  const [setupAdmin, setupDoctor, setupCashier] = await Promise.all([
    r06Staff(request, "admin"),
    r06Staff(request, "doctor"),
    installSession(page),
  ]);
  await r06Stock(request, setupAdmin.token, setupCashier.token);
  const visit = await r06ReviewedVisit(request, setupDoctor.token);
  const { sale } = await r06Dispense(
    request,
    setupDoctor.token,
    setupCashier.token,
    visit.id,
  );

  const fresh = await browser.newPage({
    baseURL: test.info().project.use.baseURL,
  });
  try {
    await page.goto("/erp.html#/app/pos");
    const bell = page.getByRole("button", { name: /open notifications/i });
    await bell.click();
    const panel = page.getByRole("dialog", { name: "Notifications" });
    await expect(
      panel.getByText("Pharmacy Sale", { exact: true }),
    ).toBeVisible();
    const readSale = async (token: string) => {
      const response = await request(route, { token });
      expect(response.status).toBe(200);
      return (
        (await response.json()) as {
          events: { referenceId: string; read: boolean }[];
        }
      ).events.find((event) => event.referenceId === sale.id);
    };
    await expect
      .poll(() => readSale(setupCashier.token))
      .toMatchObject({ read: true });

    const nextSession = await installSession(fresh);
    expect(nextSession.token).not.toBe(setupCashier.token);
    expect(await readSale(nextSession.token)).toMatchObject({ read: true });
    expect(await readSale(cashier.token)).toBeUndefined();
    await fresh.route(`**/api/v1${route}`, (intercept) => intercept.abort());
    await fresh.goto("/erp.html#/app/pos");
    await fresh.getByRole("button", { name: /open notifications/i }).click();
    await expect(
      fresh.getByText(/Operational notifications are unavailable/),
    ).toBeVisible();
    await expect(fresh.getByText("No recent notifications")).toHaveCount(0);

    await fresh.unroute(`**/api/v1${route}`);
    await fresh.getByRole("button", { name: "Close notifications" }).click();
    await fresh.getByRole("button", { name: /open notifications/i }).click();
    await expect(
      fresh.getByText("Pharmacy Sale", { exact: true }),
    ).toBeVisible();
  } finally {
    await fresh.close();
  }
});
