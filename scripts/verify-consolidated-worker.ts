import assert from "node:assert/strict";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { migrationScripts, splitSqlScript } from "../backend/local/migrate";
import { demoPassword, seedDemo } from "../backend/local/seed";
import { assertLocalWorkerConfig } from "./local-worker-config";

assertLocalWorkerConfig("backend/wrangler.jsonc");
const origin = "https://synthetic-stage.example.test";
const options = convertV4MiniflareOptions({
  modules: true,
  scriptPath: "dist/integration-worker/index.js",
  compatibilityDate: "2026-10-17",
  d1Databases: ["DB"],
  assets: {
    directory: "dist/integration",
    binding: "ASSETS",
    run_worker_first: true,
    routerConfig: { has_user_worker: true },
    assetConfig: { not_found_handling: "single-page-application" },
  },
  bindings: {
    ENVIRONMENT: "test",
    STAFF_COOKIE_AUTH: "true",
    PUBLIC_ORIGIN: origin,
  },
  outboundService: () => {
    throw new Error("Synthetic staging does not have outbound providers");
  },
});
const worker = new Miniflare({ ...options, host: "127.0.0.1", port: 0 });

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
} finally {
  await worker.dispose();
}
