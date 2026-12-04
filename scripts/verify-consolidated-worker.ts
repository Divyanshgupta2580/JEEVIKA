import assert from "node:assert/strict";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { migrationScripts, splitSqlScript } from "../backend/local/migrate";
import { demoPassword, seedDemo } from "../backend/local/seed";
import { assertLocalWorkerConfig } from "./local-worker-config";

assertLocalWorkerConfig("backend/wrangler.jsonc");
const verifyBrowser = process.env.VERIFY_STAFF_COOKIE_BROWSER === "1";
const port = verifyBrowser ? 18904 : 0;
const origin = verifyBrowser
  ? `https://127.0.0.1:${port}`
  : "https://synthetic-stage.example.test";
const options = convertV4MiniflareOptions({
  modules: true,
  scriptPath: "dist/integration-worker/index.js",
  compatibilityDate: "2026-10-17",
  d1Databases: ["DB"],
  assets: {
    directory: verifyBrowser ? "dist/integration-cookie" : "dist/integration",
    binding: "ASSETS",
    run_worker_first: true,
    routerConfig: { has_user_worker: true },
    assetConfig: { not_found_handling: "single-page-application" },
  },
  bindings: {
    ENVIRONMENT: "test",
    STAFF_COOKIE_AUTH: "true",
    PATIENT_COOKIE_AUTH: "true",
    PUBLIC_ORIGIN: origin,
  },
  outboundService: () => {
    throw new Error("Synthetic staging does not have outbound providers");
  },
});
const worker = new Miniflare({
  ...options,
  host: "127.0.0.1",
  port,
  https: verifyBrowser,
});

try {
  const db = await worker.getD1Database("DB");
  for (const script of migrationScripts()) {
    await db.batch(splitSqlScript(script).map((sql) => db.prepare(sql)));
  }
  await seedDemo(db);
  const request = (
    path: string,
    init?: Parameters<typeof worker.dispatchFetch>[1],
  ) => worker.dispatchFetch(`${origin}${path}`, init);
  const landing = await request("/");
  assert.equal(landing.status, 200);
  assert.match(landing.headers.get("Content-Type") ?? "", /text\/html/);
  assert(landing.headers.has("Content-Security-Policy"));
  const html = await landing.text();
  const module = html.match(/\bsrc="(\/assets\/[^"/]+\.js)"/)?.[1];
  assert(module, "The same-origin HTML must identify its bundled entry module");
  const deepLink = await request("/app/doctor/queue", {
    headers: { "Sec-Fetch-Mode": "navigate" },
  });
  assert.equal(deepLink.status, 200);
  assert.equal(await deepLink.text(), html);
  const asset = await request(module);
  assert.equal(asset.status, 200);
  const etag = asset.headers.get("ETag");
  assert(etag, "The static asset must have a revalidation identity");
  assert.equal(
    (await request(module, { headers: { "If-None-Match": etag } })).status,
    304,
  );
  const unknown = await request("/api/v1/unregistered-staging-check", {
    headers: { "Sec-Fetch-Mode": "navigate" },
  });
  assert.equal(unknown.status, 404);
  assert.match(unknown.headers.get("Content-Type") ?? "", /application\/json/);
  assert.equal(unknown.headers.get("Cache-Control"), "no-store");
  assert.equal((await request("/api/v1/auth/me")).status, 401);
  const login = await request("/api/v1/auth/login", {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      "X-Jeevika-Session": "cookie",
    },
    body: JSON.stringify({
      orgId: "demo",
      email: "doctor@demo.test",
      password: demoPassword,
    }),
  });
  assert.equal(login.status, 200);
  assert(!((await login.json()) as { token?: string }).token);
  const cookie = login.headers.get("Set-Cookie")?.split(";")[0];
  assert(cookie);
  assert(cookie.startsWith("__Host-jeevika-staff="));
  assert.equal(
    (await request("/api/v1/auth/me", { headers: { Cookie: cookie } })).status,
    200,
  );
  assert.equal(
    (
      await request("/api/v1/auth/logout", {
        method: "POST",
        headers: { Cookie: cookie },
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await request("/api/v1/auth/logout", {
        method: "POST",
        headers: { Cookie: cookie, Origin: origin },
      })
    ).status,
    200,
  );
  assert.equal(
    (await request("/api/v1/auth/me", { headers: { Cookie: cookie } })).status,
    401,
  );
  console.log(
    "PASS: isolated Worker assets, SPA fallback, API-first, CSP, cache revalidation and same-origin staff session",
  );
  if (verifyBrowser) {
    const { chromium, expect } = await import("@playwright/test");
    const browser = await chromium.launch({
      args: [
        "--proxy-server=http://127.0.0.1:9",
        "--proxy-bypass-list=127.0.0.1",
      ],
    });
    try {
      const context = await browser.newContext({
        ignoreHTTPSErrors: true,
        serviceWorkers: "block",
      });
      const page = await context.newPage();
      const queueUrl = `${origin}/erp.html#/app/doctor/queue`;
      await page.goto(queueUrl);
      await expect(page).toHaveURL(/#\/login$/);
      await page
        .getByLabel("Staff Email", { exact: true })
        .fill("doctor@demo.test");
      await page.getByLabel("Password", { exact: true }).fill(demoPassword);
      const loginResponse = page.waitForResponse(
        (res) => new URL(res.url()).pathname === "/api/v1/auth/login",
      );
      await page
        .getByRole("button", { name: "Sign In with Credentials" })
        .click();
      const issued = await loginResponse;
      assert.equal(issued.status(), 200);
      assert(!("token" in (await issued.json())));
      const queue = (target: typeof page) =>
        target.getByRole("heading", {
          name: "Patient Intake Queue",
          exact: true,
        });
      await expect(queue(page)).toBeVisible();
      const shape = await page.evaluate(() => ({
        readable: document.cookie.includes("__Host-jeevika-staff"),
        marker: Object.keys(
          JSON.parse(localStorage.getItem("cf_auth_session") ?? "{}"),
        ).sort(),
        cbc: sessionStorage.getItem("jeevika.cbc.doctor-session.v1"),
      }));
      assert.deepEqual(shape, {
        readable: false,
        marker: ["expiresAt", "key"],
        cbc: null,
      });
      const staffCookie = (await context.cookies(origin)).find(
        (entry) => entry.name === "__Host-jeevika-staff",
      );
      assert(
        staffCookie?.httpOnly &&
          staffCookie.secure &&
          staffCookie.sameSite === "Strict",
      );

      const checks: string[] = [];
      page.on("request", (req) => {
        if (new URL(req.url()).pathname === "/api/v1/auth/me")
          checks.push(req.method());
      });
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(queue(page)).toBeVisible();
      assert.deepEqual(checks, ["GET"]);

      const second = await context.newPage();
      await second.goto(queueUrl);
      await expect(queue(second)).toBeVisible();
      let usedClinicalSocket = false;
      page.on("websocket", (socket) =>
        socket.on("framesent", (frame) => {
          if (String(frame.payload).includes("/encounters"))
            usedClinicalSocket = true;
        }),
      );
      await page.goto(`${origin}/erp.html#/app/doctor/cbc`);
      await expect(page.getByText("Doctor connected")).toBeVisible();
      assert(usedClinicalSocket);
      await page
        .getByLabel("Synthetic demo name")
        .fill("Cookie Closure Control");
      await page
        .getByRole("button", { name: "Add synthetic consultation" })
        .click();
      await expect(
        page
          .getByText("Synthetic Cookie Closure Control", { exact: true })
          .first(),
      ).toBeVisible();
      const logoutButton = page.getByRole("button", {
        name: "Sign out of staff workspace",
      });
      await page.route(
        "**/api/v1/auth/logout",
        (route) => route.fulfill({ status: 503 }),
        { times: 1 },
      );
      await logoutButton.click();
      await expect(page.getByRole("status")).toContainText(
        "Staff sign-out could not be confirmed",
      );
      await expect(queue(second)).toBeVisible();
      const logoutResponse = page.waitForResponse(
        (res) => new URL(res.url()).pathname === "/api/v1/auth/logout",
      );
      await logoutButton.click();
      assert.equal((await logoutResponse).status(), 200);
      await expect(second).toHaveURL(/#\/login$/);
      assert(
        !(await context.cookies(origin)).some(
          (entry) => entry.name === "__Host-jeevika-staff",
        ),
      );
      console.log(
        "PASS: Chromium ERP cookie login, reload, CBC socket read/write and cross-tab logout over local HTTPS",
      );
      const patientUrl = `${origin}/erp.html#/app/home/check-in`;
      await page.goto(patientUrl);
      await expect(page).toHaveURL(/#\/home\/sign-in$/);
      await page.getByRole("radio", { name: "Mobile number" }).check();
      await page
        .getByRole("button", { name: "Use synthetic identifier" })
        .click();
      await page.getByRole("button", { name: "Request demo code" }).click();
      const code = await page
        .getByText(/Demo verification code/)
        .locator("strong")
        .textContent();
      await page
        .getByLabel("Verification code", { exact: true })
        .fill(code ?? "");
      const verified = page.waitForResponse((res) =>
        new URL(res.url()).pathname.endsWith("/otp/verify"),
      );
      await page.getByRole("button", { name: "Verify code" }).click();
      assert.equal((await verified).status(), 200);
      assert(!("token" in (await (await verified).json())));
      const checkIn = (target: typeof page) =>
        target.getByRole("heading", { name: "Daily Check-In" });
      await expect(checkIn(page)).toBeVisible();
      const patientCookie = (await context.cookies(origin)).find(
        (entry) => entry.name === "__Host-jeevika-patient",
      );
      assert(
        patientCookie?.httpOnly &&
          patientCookie.secure &&
          patientCookie.sameSite === "Strict",
      );
      assert.equal(
        await page.evaluate(() =>
          sessionStorage.getItem("jeevika_patient_session_v1"),
        ),
        null,
      );
      await page.reload();
      await expect(checkIn(page)).toBeVisible();
      await second.goto(patientUrl);
      await expect(checkIn(second)).toBeVisible();
      const signedOut = await page.evaluate(
        async () =>
          (await fetch("/api/v1/auth/patient/logout", { method: "POST" }))
            .status,
      );
      assert.equal(signedOut, 200);
      await page.goto(patientUrl);
      await expect(page).toHaveURL(/#\/home\/sign-in$/);
      await expect(second).toHaveURL(/#\/home\/sign-in$/);
      console.log(
        "PASS: Chromium patient OTP cookie login, protected reload, and cross-tab revocation over local HTTPS",
      );
      await page.evaluate(() => {
        document.dispatchEvent(
          new CustomEvent("jeevika:locale-change", { detail: "hi-IN" }),
        );
        const source = document.createElement("section");
        source.dataset.noTranslate = "";
        source.id = "source-copy-probe";
        source.lang = "en-IN";
        document.body.appendChild(source);
        const fixed = document.createElement("p");
        fixed.id = "fixed-copy-probe";
        document.body.appendChild(fixed);
        fixed.appendChild(document.createTextNode("Skip to content"));
        source.appendChild(document.createTextNode("Skip to content"));
        source.setAttribute("aria-label", "Skip to content");
      });
      await expect(page.locator("#fixed-copy-probe")).toHaveText(
        "मुख्य सामग्री पर जाएँ",
      );
      const source = page.locator("#source-copy-probe");
      await source.evaluate((node) => {
        if (!node.firstChild) throw new Error("Missing source text");
        node.firstChild.nodeValue = "Try again";
        node.setAttribute("aria-label", "Try again");
      });
      await expect(source).toHaveText("Try again");
      await expect(source).toHaveAttribute("aria-label", "Try again");
      await expect(source).toHaveAttribute("lang", "en-IN");
    } finally {
      await browser.close();
    }
  }
} finally {
  await worker.dispose();
}
