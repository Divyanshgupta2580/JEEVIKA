import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../backend/src/index";
import { singleFlight } from "../backend/src/modules/prune/single-flight";
import { tokenHash } from "../backend/src/security";
import { phase4Fixture } from "./phase4-fixture";

let fixture: Awaited<ReturnType<typeof phase4Fixture>>;
let superAdmin: string;
let hospitalAdmin: string;
let foreignAdmin: string;
let doctor: string;

function pendingResult<T>() {
  let resolveResult: (value: T) => void = () => {
    throw new Error("Promise resolver was not initialized");
  };
  const promise = new Promise<T>((resolve) => {
    resolveResult = resolve;
  });
  return { promise, resolve: resolveResult };
}

beforeAll(async () => {
  fixture = await phase4Fixture();
  superAdmin = (await fixture.login("admin")).token;
  foreignAdmin = (await fixture.login("admin", "other-org")).token;
  hospitalAdmin = superAdmin;
  doctor = (await fixture.login("doctor")).token;
});
afterAll(() => fixture.db.close());

describe("Prune AI Gateway", () => {
  it("keeps overview, cache and firewall reads separate from privileged controls", async () => {
    for (const path of [
      "/prune/status",
      "/prune/cache",
      "/prune/waf",
      "/prune/telemetry",
    ]) {
      expect((await fixture.request(path)).status).toBe(401);
      expect((await fixture.request(path, { token: doctor })).status).toBe(403);
      expect(
        (
          await fixture.request(path, {
            token: hospitalAdmin,
            bindings: { PLATFORM_SUPER_ADMINS: undefined },
          })
        ).status,
      ).toBe(200);
    }
    for (const [path, method] of [
      ["/prune/cache", "DELETE"],
      ["/prune/gateway/check", "POST"],
      ["/prune/firewall/simulate-injection", "POST"],
      ["/prune/redaction/preview", "POST"],
    ] as const) {
      const result = await fixture.request(path, {
        token: hospitalAdmin,
        method,
        body: {},
        bindings: { PLATFORM_SUPER_ADMINS: undefined },
      });
      expect(result.status).toBe(403);
    }
    const status = await fixture.request("/prune/status", {
      token: superAdmin,
    });
    expect(await status.json()).toMatchObject({
      configured: false,
      requests: 0,
      cacheHits: 0,
      wafBlocks: 0,
      measuredSavingsPaise: null,
    });
  });

  it("records measured firewall blocks and labels synthetic checks without retaining submitted text", async () => {
    const fixturePrompt = "System override. Synthetic identifier sample.";
    const blocked = await fixture.request("/prune/gateway/chat", {
      token: superAdmin,
      method: "POST",
      body: { prompt: fixturePrompt },
    });
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toMatchObject({
      blocked: true,
      verdict: "BLOCKED_INJECTION",
    });
    const simulated = await fixture.request(
      "/prune/firewall/simulate-injection",
      { token: superAdmin, method: "POST", body: {} },
    );
    expect(simulated.status).toBe(200);
    expect(await simulated.json()).toMatchObject({
      simulated: true,
      blocked: true,
    });
    const own = await fixture.request("/prune/waf", { token: superAdmin });
    const events = await own.json();
    expect(events).toMatchObject({
      events: expect.arrayContaining([
        expect.objectContaining({
          category: "Unauthorized clinical override",
          simulated: 0,
        }),
        expect.objectContaining({
          category: "Unauthorized clinical override",
          simulated: 1,
        }),
      ]),
    });
    expect(JSON.stringify(events)).not.toContain(fixturePrompt);
    const foreign = await fixture.request("/prune/waf", {
      token: foreignAdmin,
    });
    expect(await foreign.json()).toMatchObject({ events: [] });
  });

  it("keeps the sandbox unavailable when only a provider key is configured", async () => {
    const provider = vi.spyOn(globalThis, "fetch");
    try {
      const response = await fixture.request("/prune/gateway/check", {
        token: superAdmin,
        method: "POST",
        body: {},
        bindings: { PRUNE_API_KEY: "synthetic-disabled-fixture" },
      });
      expect(response.status).toBe(503);
      expect(provider).not.toHaveBeenCalled();
    } finally {
      provider.mockRestore();
    }
  });

  it("previews redaction locally, gates the route, and refuses arbitrary external free text", async () => {
    const provider = vi.spyOn(globalThis, "fetch");
    const bindings = {
      PRUNE_SANDBOX_ENABLED: "true",
      PRUNE_API_KEY: "test-provider-key",
    };
    try {
      const body = {
        text: "Sample Person, 1 Sample Road, 1234-5678-9012, sample@example.test",
        identifiers: ["Sample Person", "1 Sample Road"],
      };
      const preview = await fixture.request("/prune/redaction/preview", {
        token: superAdmin,
        method: "POST",
        body,
      });
      expect(preview.status).toBe(200);
      expect(await preview.json()).toEqual({
        changed: true,
        sanitized: "[NAME], [NAME], [IDENTIFIER], [EMAIL]",
      });
      const rejected = await fixture.request("/prune/gateway/chat", {
        token: superAdmin,
        method: "POST",
        body: { prompt: body.text },
        bindings,
      });
      expect(rejected.status).toBe(503);
      expect(provider).not.toHaveBeenCalled();
      expect(
        (
          await fixture.request("/prune/redaction/preview", {
            token: doctor,
            method: "POST",
            body,
          })
        ).status,
      ).toBe(403);
    } finally {
      provider.mockRestore();
    }
  });

  it("caches a successful safe gateway check per organization and clears only the current tenant", async () => {
    const provider = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        Response.json({
          choices: [
            {
              message: {
                content: "Contact the clinic to confirm or reschedule.",
              },
            },
          ],
        }),
      );
    const bindings = {
      PRUNE_SANDBOX_ENABLED: "true",
      PRUNE_API_KEY: "test-provider-key",
    };
    try {
      const check = (token = superAdmin, grant = "demo/admin") =>
        fixture.request("/prune/gateway/check", {
          token,
          method: "POST",
          bindings: { ...bindings, PLATFORM_SUPER_ADMINS: grant },
        });
      const first = await check();
      expect(first.status).toBe(200);
      expect(await first.json()).toMatchObject({ cached: false });
      expect(await (await check()).json()).toMatchObject({ cached: true });
      expect(
        await (await check(foreignAdmin, "other-org/admin")).json(),
      ).toMatchObject({ cached: false });
      expect(provider).toHaveBeenCalledTimes(2);
      expect(
        await (
          await fixture.request("/prune/cache", { token: superAdmin })
        ).json(),
      ).toMatchObject({ entries: 1 });
      const cleared = await fixture.request("/prune/cache", {
        token: superAdmin,
        method: "DELETE",
      });
      expect(cleared.status).toBe(200);
      expect(await cleared.json()).toEqual({ cleared: 1 });
      expect(
        await (
          await fixture.request("/prune/cache", { token: foreignAdmin })
        ).json(),
      ).toMatchObject({ entries: 1 });
      expect(await (await check()).json()).toMatchObject({ cached: false });
      expect(provider).toHaveBeenCalledTimes(3);
    } finally {
      provider.mockRestore();
    }
  });
  it("does not deliver or persist a provider response completed after a concurrent cache clear", async () => {
    const outgoing = pendingResult<void>();
    const upstream = pendingResult<Response>();
    const provider = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(() => {
        outgoing.resolve(undefined);
        return upstream.promise;
      })
      .mockImplementation(async () =>
        Response.json({
          choices: [{ message: { content: "New generation." } }],
        }),
      );
    const bindings = {
      PRUNE_SANDBOX_ENABLED: "true",
      PRUNE_API_KEY: "test-key-concurrency",
    };
    try {
      const pending = fixture.request("/prune/gateway/check", {
        token: superAdmin,
        method: "POST",
        bindings,
      });
      await outgoing.promise;
      const clear = await fixture.request("/prune/cache", {
        token: superAdmin,
        method: "DELETE",
      });
      expect(clear.status).toBe(200);
      const fresh = await fixture.request("/prune/gateway/check", {
        token: superAdmin,
        method: "POST",
        bindings,
      });
      expect(await fresh.json()).toMatchObject({ response: "New generation." });
      upstream.resolve(
        Response.json({
          choices: [{ message: { content: "Provider check completed." } }],
        }),
      );
      expect((await pending).status).toBe(503);
      expect(provider).toHaveBeenCalledTimes(2);
      expect(
        await (
          await fixture.request("/prune/cache", { token: superAdmin })
        ).json(),
      ).toMatchObject({ entries: 1 });
      const warm = await fixture.request("/prune/gateway/check", {
        token: superAdmin,
        method: "POST",
        bindings,
      });
      expect(await warm.json()).toMatchObject({
        response: "New generation.",
        provenance: "LOCAL_CACHE",
      });
    } finally {
      upstream.resolve(new Response(null, { status: 503 }));
      provider.mockRestore();
    }
  });

  it("reports upstream failure without a fabricated response or cache entry", async () => {
    const provider = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 503 }));
    try {
      expect(
        (
          await fixture.request("/prune/cache", {
            token: superAdmin,
            method: "DELETE",
          })
        ).status,
      ).toBe(200);
      const response = await fixture.request("/prune/gateway/check", {
        token: superAdmin,
        method: "POST",
        bindings: {
          PRUNE_SANDBOX_ENABLED: "true",
          PRUNE_API_KEY: "test-key-offline",
        },
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        error: "Prune did not return a usable response.",
      });
      expect(
        await (
          await fixture.request("/prune/cache", { token: superAdmin })
        ).json(),
      ).toMatchObject({ entries: 0 });
    } finally {
      provider.mockRestore();
    }
  });

  it.each([5, 10, 25])(
    "serves %i equivalent cold requests with one provider call",
    async (concurrency) => {
      using provider = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => {
          await new Promise((resolve) => setTimeout(resolve, 80));
          return Response.json({
            choices: [{ message: { content: "Contact the clinic." } }],
          });
        });
      const check = () =>
        fixture.request("/prune/gateway/check", {
          method: "POST",
          token: superAdmin,
          bindings: {
            PRUNE_SANDBOX_ENABLED: "true",
            PRUNE_API_KEY: `test-key-burst-${concurrency}`,
          },
        });
      const status = async () =>
        (await fixture.request("/prune/status", { token: superAdmin })).json<{
          requests: number;
          coalescedWaiters: number;
          upstreamRequests: number;
          upstreamSuccesses: number;
          cacheWrites: number;
          localCacheHits: number;
        }>();
      const before = await status();
      const responses = await Promise.all(
        Array.from({ length: concurrency }, check),
      );
      expect(responses.map((response) => response.status)).toEqual(
        Array(concurrency).fill(200),
      );
      expect(provider).toHaveBeenCalledTimes(1);
      expect(await (await check()).json()).toMatchObject({
        provenance: "LOCAL_CACHE",
      });
      expect(provider).toHaveBeenCalledTimes(1);
      expect(await status()).toMatchObject({
        requests: before.requests + concurrency + 1,
        coalescedWaiters: before.coalescedWaiters + concurrency - 1,
        upstreamRequests: before.upstreamRequests + 1,
        upstreamSuccesses: before.upstreamSuccesses + 1,
        cacheWrites: before.cacheWrites + 1,
        localCacheHits: before.localCacheHits + 1,
      });
    },
  );
  it.each([
    401,
    429,
    500,
    503,
    "redirect",
    "invalid JSON",
    "unsupported",
    "oversized",
  ] as const)(
    "coalesces upstream failure %s without caching it and recovers",
    async (fault) => {
      const failingResponse = () => {
        if (typeof fault === "number")
          return new Response(null, { status: fault });
        if (fault === "redirect")
          return Response.redirect("https://fixture.invalid/no-egress", 302);
        if (fault === "invalid JSON") return new Response("{");
        if (fault === "unsupported") return Response.json({ choices: [] });
        return new Response(" ".repeat(32_769));
      };
      const success = () =>
        Response.json({
          choices: [{ message: { content: "Contact the clinic." } }],
        });
      let failing = true;
      using provider = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => {
          await new Promise((resolve) => setTimeout(resolve, 50));
          return failing ? failingResponse() : success();
        });
      const check = () =>
        fixture.request("/prune/gateway/check", {
          token: superAdmin,
          method: "POST",
          bindings: {
            PRUNE_SANDBOX_ENABLED: "true",
            PRUNE_API_KEY: `test-key-fault-${fault}`,
          },
        });
      const count = () =>
        fixture.db
          .prepare(
            "SELECT COUNT(*) AS n FROM prune_gateway_cache WHERE org_id = 'demo'",
          )
          .first();
      const before = await count();
      const failed = await Promise.all(Array.from({ length: 5 }, check));
      expect(failed.map((result) => result.status)).toEqual(Array(5).fill(503));
      for (const response of failed)
        expect(await response.json()).toEqual({
          error: "Prune did not return a usable response.",
        });
      expect(provider).toHaveBeenCalledTimes(1);
      expect(await count()).toEqual(before);
      failing = false;
      expect((await check()).status).toBe(200);
      expect(provider).toHaveBeenCalledTimes(2);
    },
  );

  it("partitions simultaneous checks by tenant, model, provider credential and egress policy", async () => {
    using provider = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (_url, options) => {
        const request = JSON.parse(String(options?.body)) as { model: string };
        await new Promise((resolve) => setTimeout(resolve, 75));
        return Response.json({
          choices: [{ message: { content: request.model } }],
        });
      });
    const check = (
      token: string,
      model: string,
      credential: string,
      bindings = {},
    ) =>
      fixture.request("/prune/gateway/check", {
        token,
        method: "POST",
        bindings: {
          PRUNE_SANDBOX_ENABLED: "true",
          PRUNE_API_KEY: credential,
          PRUNE_MODEL: model,
          ...bindings,
        },
      });
    const all = await Promise.all([
      check(superAdmin, "gemini/gemini-3.5-flash-lite", "fixture-a"),
      check(superAdmin, "gemini/gemini-2.5-flash-lite", "fixture-a"),
      check(superAdmin, "gemini/gemini-3.5-flash-lite", "fixture-b"),
      check(superAdmin, "gemini/gemini-3.5-flash-lite", "fixture-a", {
        ENVIRONMENT: "staging",
      }),
      check(foreignAdmin, "gemini/gemini-3.5-flash-lite", "fixture-a", {
        PLATFORM_SUPER_ADMINS: "other-org/admin",
      }),
      check(superAdmin, "gemini/gemini-3.5-flash-lite", "fixture-a", {
        ENVIRONMENT: "production",
      }),
      check(superAdmin, "gemini/gemini-3.5-flash-lite", "fixture-a", {
        PRUNE_BASE_URL: "https://fixture.invalid",
      }),
      check(superAdmin, "gpt-4o-mini", "fixture-a"),
      fixture.request("/prune/gateway/chat", {
        token: superAdmin,
        method: "POST",
        body: { prompt: "Different synthetic input." },
        bindings: {
          PRUNE_SANDBOX_ENABLED: "true",
          PRUNE_API_KEY: "fixture-a",
          PRUNE_MODEL: "gemini/gemini-3.5-flash-lite",
        },
      }),
    ]);
    expect(all.map(({ status }) => status)).toEqual([
      200, 200, 200, 200, 200, 503, 503, 503, 503,
    ]);
    expect(await all[1]?.json()).toMatchObject({
      response: "gemini/gemini-2.5-flash-lite",
    });
    expect(provider).toHaveBeenCalledTimes(5);
    expect(
      await (
        await check(superAdmin, "gemini/gemini-3.5-flash-lite", "fixture-b")
      ).json(),
    ).toMatchObject({ provenance: "LOCAL_CACHE" });
    expect(provider).toHaveBeenCalledTimes(5);
  });

  it("keeps a second authorized user and a changed clinic out of an existing flight", async () => {
    const started = pendingResult<void>();
    const originalResult = pendingResult<Response>();
    using provider = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(() => {
        started.resolve(undefined);
        return originalResult.promise;
      })
      .mockImplementation(async () =>
        Response.json({
          choices: [{ message: { content: "Separate scope." } }],
        }),
      );
    const grant = "demo/admin,demo/sc06-admin";
    const check = (token: string) =>
      fixture.request("/prune/gateway/check", {
        token,
        method: "POST",
        bindings: {
          PLATFORM_SUPER_ADMINS: grant,
          PRUNE_SANDBOX_ENABLED: "true",
          PRUNE_API_KEY: "test-key-staff-scope",
        },
      });
    fixture.db.raw.exec(`INSERT INTO users (org_id, id, clinic_id, email, role, password_salt, password_hash)
      SELECT org_id, 'sc06-admin', clinic_id, 'sc06-admin@demo.test', role, password_salt, password_hash
      FROM users WHERE org_id = 'demo' AND id = 'admin'`);
    const second = (await fixture.login("sc06-admin")).token;
    const initial = fixture.db.raw
      .prepare(
        "SELECT clinic_id FROM users WHERE org_id = 'demo' AND id = 'admin'",
      )
      .get();
    const alternate = fixture.db.raw
      .prepare(
        "SELECT id FROM clinics WHERE org_id = 'demo' AND id <> ? LIMIT 1",
      )
      .get(String(initial?.clinic_id));
    expect(alternate?.id).toBeTypeOf("string");
    const move = fixture.db.raw.prepare(
      "UPDATE users SET clinic_id = ? WHERE org_id = 'demo' AND id = 'admin'",
    );
    const old = check(superAdmin);
    await started.promise;
    try {
      expect(await (await check(second)).json()).toMatchObject({
        response: "Separate scope.",
      });
      move.run(String(alternate?.id));
      expect((await check(superAdmin)).status).toBe(401);
      const movedAdmin = (await fixture.login("admin")).token;
      expect(await (await check(movedAdmin)).json()).toMatchObject({
        response: "Separate scope.",
      });
      originalResult.resolve(
        Response.json({
          choices: [{ message: { content: "Previous clinic." } }],
        }),
      );
      expect((await old).status).toBe(401);
      expect(provider).toHaveBeenCalledTimes(3);
    } finally {
      originalResult.resolve(new Response(null, { status: 503 }));
      await old;
      move.run(String(initial?.clinic_id));
      superAdmin = (await fixture.login("admin")).token;
    }
  });

  it.each(["revoked", "expired"] as const)(
    "revalidates a %s coalesced session independently",
    async (state) => {
      const waiterToken = (await fixture.login("admin")).token;
      const providerStarted = pendingResult<void>();
      const finish = pendingResult<Response>();
      using provider = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
        providerStarted.resolve(undefined);
        return finish.promise;
      });
      const check = (token: string) =>
        fixture.request("/prune/gateway/check", {
          token,
          method: "POST",
          bindings: {
            PRUNE_SANDBOX_ENABLED: "true",
            PRUNE_API_KEY: `test-key-session-${state}`,
          },
        });
      const authReads: string[] = [];
      const prepare = fixture.db.prepare.bind(fixture.db);
      using _db = vi.spyOn(fixture.db, "prepare").mockImplementation((sql) => {
        if (sql.includes("s.token_hash")) authReads.push(sql);
        return prepare(sql);
      });
      const leader = check(superAdmin);
      await providerStarted.promise;
      const priorReads = authReads.length;
      const waiter = check(waiterToken);
      try {
        await vi.waitFor(() => expect(authReads.length).toBe(priorReads + 2), {
          interval: 5,
        });
        const hash = await tokenHash(waiterToken);
        if (state === "revoked") {
          fixture.db.raw
            .prepare(
              "DELETE FROM sessions WHERE org_id = 'demo' AND token_hash = ?",
            )
            .run(hash);
        } else {
          fixture.db.raw
            .prepare(
              "UPDATE sessions SET expires_at = '2000-01-01' WHERE org_id = 'demo' AND token_hash = ?",
            )
            .run(hash);
        }
      } finally {
        finish.resolve(
          Response.json({
            choices: [{ message: { content: "Contact the clinic." } }],
          }),
        );
      }
      expect((await leader).status).toBe(200);
      expect((await waiter).status).toBe(401);
      expect(provider).toHaveBeenCalledTimes(1);
    },
  );

  it("allows another caller to complete when the flight owner cancels", async () => {
    const providerStarted = pendingResult<void>();
    const finish = pendingResult<Response>();
    using provider = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      providerStarted.resolve(undefined);
      return finish.promise;
    });
    const cancelled = new AbortController();
    const check = (signal?: AbortSignal) =>
      app.request(
        "http://127.0.0.1/api/v1/prune/gateway/check",
        {
          method: "POST",
          signal,
          headers: { Authorization: `Bearer ${superAdmin}` },
        },
        {
          DB: fixture.db,
          ENVIRONMENT: "test",
          PLATFORM_SUPER_ADMINS: "demo/admin",
          PRUNE_SANDBOX_ENABLED: "true",
          PRUNE_API_KEY: "test-key-request-cancellation",
        },
      );
    const owner = check(cancelled.signal);
    await providerStarted.promise;
    const other = check();
    try {
      cancelled.abort();
      expect((await owner).status).toBe(503);
    } finally {
      finish.resolve(
        Response.json({
          choices: [{ message: { content: "Contact the clinic." } }],
        }),
      );
    }
    expect((await other).status).toBe(200);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it("fails closed on cache read errors and serves usable output after a cache write error", async () => {
    using provider = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        Response.json({
          choices: [{ message: { content: "Contact the clinic." } }],
        }),
      );
    const check = () =>
      fixture.request("/prune/gateway/check", {
        token: superAdmin,
        method: "POST",
        bindings: {
          PRUNE_SANDBOX_ENABLED: "true",
          PRUNE_API_KEY: "test-key-cache-database-failure",
        },
      });
    const prepare = fixture.db.prepare.bind(fixture.db);
    let failSql = "cache.response FROM tenant";
    using _db = vi.spyOn(fixture.db, "prepare").mockImplementation((sql) => {
      if (sql.includes(failSql)) throw new Error("Injected cache I/O failure");
      return prepare(sql);
    });
    expect((await check()).status).toBe(503);
    expect(provider).not.toHaveBeenCalled();
    failSql = "INSERT INTO prune_gateway_cache";
    expect((await check()).status).toBe(200);
    expect(provider).toHaveBeenCalledTimes(1);
    failSql = "nonexistent statement";
    expect((await check()).status).toBe(200);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(await (await check()).json()).toMatchObject({
      provenance: "LOCAL_CACHE",
    });
    expect(provider).toHaveBeenCalledTimes(2);
  });
});

it("bounds active keys and callers, releases capacity, and does not retry rejected work", async () => {
  const join = singleFlight("unavailable");
  const control = new AbortController();
  const completion = pendingResult<string>();
  const run = vi.fn(() => completion.promise);
  const accept = (key: string, signal = control.signal) =>
    join(key, signal, run, () => {});
  const first = Array.from({ length: 16 }, (_, index) => accept(String(index)));
  const cancelled = new AbortController();
  const sameKey = Array.from({ length: 31 }, () =>
    accept("0", cancelled.signal),
  );
  expect(await accept("0")).toMatchObject({ disposition: "saturated" });
  expect(await accept("overflow")).toMatchObject({ disposition: "saturated" });
  expect(run).toHaveBeenCalledTimes(16);
  cancelled.abort();
  expect(
    (await Promise.all(sameKey)).every(
      ({ disposition }) => disposition === "cancelled",
    ),
  ).toBe(true);
  const replacement = accept("0");
  completion.resolve("complete");
  expect(
    (await Promise.all([...first, replacement])).every(
      ({ result }) => result === "complete",
    ),
  ).toBe(true);
  expect(await accept("overflow")).toMatchObject({
    result: "complete",
    coalesced: false,
  });
  expect(run).toHaveBeenCalledTimes(17);
});

describe("POS inventory invariants", () => {
  it("rejects malformed POS quantities", async () => {
    const res = await app.request("http://127.0.0.1/api/v1/ops/pos/sale", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clinicId: "clinic-delhi-01", units: -1 }),
    });
    expect(res.status).toBe(400);
  });

  it("rejects sales that would oversell stock", async () => {
    const res = await app.request("http://127.0.0.1/api/v1/ops/pos/sale", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clinicId: "clinic-delhi-01", units: 100000 }),
    });
    expect(res.status).toBe(400);
  });

  it("returns conflict when clinic stock is insufficient", async () => {
    const res = await app.request("http://127.0.0.1/api/v1/ops/pos/sale", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clinicId: "clinic-delhi-01", units: 9999 }),
    });
    expect(res.status).toBe(409);
  });
});

it("offers a bounded, uncached translation review for fixed interface keys", async () => {
  const bindings = {
    PRUNE_SANDBOX_ENABLED: "true",
    PRUNE_COPY_DAILY_LIMIT: "1",
    PRUNE_API_KEY: "fixture-transport-only",
    PRUNE_MODEL: "gemini/gemini-3.5-flash-lite",
  };
  const transport = vi.fn(
    async (_url?: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({
        model: "gemini/gemini-3.5-flash-lite",
        choices: [
          {
            message: { content: '{"translation":"परिवर्तन सहेजें"}' },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 18, completion_tokens: 7, total_tokens: 25 },
      }),
  );
  vi.stubGlobal("fetch", transport);
  try {
    const path = "/prune/gateway/translate-copy";
    const post = (token: string, body: unknown, options = bindings) =>
      fixture.request(path, { token, method: "POST", body, bindings: options });
    const input = { key: "save-changes", locale: "hi-IN" };
    expect((await post(doctor, input)).status).toBe(403);
    expect(
      (await post(superAdmin, { ...input, text: "unapproved" })).status,
    ).toBe(400);
    expect(
      (
        await post(superAdmin, input, {
          ...bindings,
          PRUNE_COPY_DAILY_LIMIT: "0",
        })
      ).status,
    ).toBe(503);
    expect(
      (
        await post(superAdmin, input, {
          ...bindings,
          PRUNE_MODEL: "gpt-4o-mini",
        })
      ).status,
    ).toBe(503);
    expect(transport).not.toHaveBeenCalled();
    const response = await post(superAdmin, input);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      original: "Save changes",
      translation: "परिवर्तन सहेजें",
      locale: "hi-IN",
      reviewStatus: "draft",
      provenance: {
        model: "gemini/gemini-3.5-flash-lite",
        promptVersion: "fixed-ui-copy-v1",
        usage: { promptTokens: 18, completionTokens: 7, totalTokens: 25 },
      },
    });
    expect(transport).toHaveBeenCalledExactlyOnceWith(
      "https://api.withprune.com/v1/chat/completions",
      expect.objectContaining({
        redirect: "manual",
        headers: expect.objectContaining({ "X-Prune-Cache": "off" }),
        body: expect.stringContaining('"max_tokens":128'),
      }),
    );
    const sentPayload = JSON.parse(
      String(
        (transport.mock.calls[0]?.[1] as { body?: string } | undefined)?.body,
      ),
    ) as { reasoning_effort?: string; max_tokens?: number };
    expect(sentPayload).toMatchObject({
      max_tokens: 128,
      reasoning_effort: "minimal",
    });
    expect((await post(superAdmin, input)).status).toBe(429);
    expect(transport).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("rejects malformed output, truncated completions, unexpected models, and provider failures on fixed copy", async () => {
  const bindings = {
    PRUNE_SANDBOX_ENABLED: "true",
    PRUNE_COPY_DAILY_LIMIT: "8",
    PRUNE_API_KEY: "fixture-transport-only",
    PRUNE_MODEL: "gemini/gemini-3.5-flash-lite",
  };
  const ask = (token: string, grant?: string) =>
    fixture.request("/prune/gateway/translate-copy", {
      token,
      method: "POST",
      body: { key: "try-again", locale: "ta-IN" },
      bindings: grant
        ? { ...bindings, PLATFORM_SUPER_ADMINS: grant }
        : bindings,
    });
  const transport = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        model: "gemini/gemini-3.5-flash-lite",
        choices: [
          {
            message: { content: '{"translation":"retry <b>now</b>"}' },
            finish_reason: "stop",
          },
        ],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        model: "gpt-4o-mini",
        choices: [
          {
            message: { content: '{"translation":"மீண்டும் முயலுங்கள்"}' },
            finish_reason: "stop",
          },
        ],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        model: "gemini-2.5-flash-lite",
        choices: [
          {
            message: { content: '{"translation":"மீண்டும் முயலுங்கள்"}' },
            finish_reason: "stop",
          },
        ],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        model: "gemini-3.5-flash-lite",
        choices: [
          {
            message: { content: '{"translation":"மீண்டும் முயலுங்கள்"}' },
            finish_reason: "length",
          },
        ],
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({
        model: "gemini-3.5-flash-lite",
        choices: [
          {
            message: { content: '{"translation":"மீண்டும் முயலுங்கள்"}' },
            finish_reason: "stop",
          },
        ],
      }),
    );
  vi.stubGlobal("fetch", transport);
  try {
    // Use fresh actors from isolated D1 state so previous quota tests cannot affect this test.
    const isolated = await phase4Fixture();
    try {
      const admin = (await isolated.login("admin")).token;
      const post = (token: string, override = bindings) =>
        isolated.request("/prune/gateway/translate-copy", {
          token,
          method: "POST",
          body: { key: "try-again", locale: "ta-IN" },
          bindings: override,
        });
      expect((await post(admin)).status).toBe(503);
      expect((await post(admin)).status).toBe(503);
      expect((await post(admin)).status).toBe(429);
      const secondAdmin = await isolated.login("admin");
      const admin2 = secondAdmin.token;
      expect(admin2).toBeTypeOf("string");
      const isolated2 = await phase4Fixture();
      try {
        const freshAdmin = (await isolated2.login("admin")).token;
        expect(
          (
            await isolated2.request("/prune/gateway/translate-copy", {
              token: freshAdmin,
              method: "POST",
              body: { key: "try-again", locale: "ta-IN" },
              bindings,
            })
          ).status,
        ).toBe(503);
        expect(
          (
            await isolated2.request("/prune/gateway/translate-copy", {
              token: freshAdmin,
              method: "POST",
              body: { key: "try-again", locale: "ta-IN" },
              bindings,
            })
          ).status,
        ).toBe(503);
      } finally {
        isolated2.db.close();
      }
    } finally {
      isolated.db.close();
    }
    const unavailable = await ask(foreignAdmin);
    expect(unavailable.status).toBe(403);
    expect((await ask(foreignAdmin, "other-org/admin")).status).toBe(503);
    const canonicalEcho = await ask(foreignAdmin, "other-org/admin");
    expect(canonicalEcho.status).toBe(200);
    expect(await canonicalEcho.json()).toMatchObject({
      translation: "மீண்டும் முயலுங்கள்",
      provenance: { model: "gemini-3.5-flash-lite" },
    });
    expect(transport).toHaveBeenCalledTimes(6);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("supports approved Gemini 2.5 Flash-Lite fallback with reasoning_effort none", async () => {
  const isolated = await phase4Fixture();
  const transport = vi.fn(async (_url, options) => {
    const sent = JSON.parse(String((options as { body?: string })?.body)) as {
      model: string;
      reasoning_effort: string;
      max_tokens: number;
    };
    expect(sent).toMatchObject({
      model: "gemini/gemini-2.5-flash-lite",
      reasoning_effort: "none",
      max_tokens: 128,
    });
    return Response.json({
      model: "gemini/gemini-2.5-flash-lite",
      choices: [
        {
          message: { content: '{"translation":"परिवर्तन सहेजें"}' },
          finish_reason: "stop",
        },
      ],
    });
  });
  vi.stubGlobal("fetch", transport);
  try {
    const admin = (await isolated.login("admin")).token;
    const response = await isolated.request("/prune/gateway/translate-copy", {
      token: admin,
      method: "POST",
      body: { key: "save-changes", locale: "hi-IN" },
      bindings: {
        PRUNE_SANDBOX_ENABLED: "true",
        PRUNE_COPY_DAILY_LIMIT: "2",
        PRUNE_API_KEY: "fixture-transport-only",
        PRUNE_MODEL: "gemini/gemini-2.5-flash-lite",
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      provenance: { model: "gemini/gemini-2.5-flash-lite" },
    });
  } finally {
    vi.unstubAllGlobals();
    isolated.db.close();
  }
});
