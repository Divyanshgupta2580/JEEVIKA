import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { routeAccess } from "../backend/src/api-access";
import { app } from "../backend/src/index";
import { issuePatientSession } from "../backend/src/patient-session";
import { phase4Fixture } from "./phase4-fixture";

const mounted = new Map(
  app.routes
    .filter(
      ({ method, path }) => method !== "ALL" && path.startsWith("/api/v1/"),
    )
    .map(({ method, path }) => [`${method} ${path}`, { method, path }]),
);
const protectedApis = [...mounted.values()].filter(({ method, path }) =>
  ["staff", "patient", "record", "demo"].includes(
    routeAccess(method, path) ?? "",
  ),
);

describe("authorization entry points", () => {
  const env = {
    ENVIRONMENT: "development",
    DB: {
      prepare() {
        throw new Error("An unauthenticated request must not reach D1");
      },
    },
  };

  it("assigns a credential policy to every mounted API operation", () => {
    expect(
      [...mounted.values()].filter(
        ({ method, path }) => !routeAccess(method, path),
      ),
    ).toEqual([]);
  });

  it("denies unregistered methods and treats only configured origins as browser principals", async () => {
    expect(routeAccess("GET", "/api/v1/clinical/unregistered")).toBeNull();
    expect(routeAccess("DELETE", "/api/v1/auth/login")).toBeNull();
    const origin = "https://unconfigured-example.vercel.app";
    const preflight = (trusted?: string) =>
      app.request(
        "/api/v1/clinical/ipd/board",
        {
          method: "OPTIONS",
          headers: { Origin: origin, "Access-Control-Request-Method": "GET" },
        },
        { ...env, PUBLIC_ORIGIN: trusted },
      );
    expect(
      (await preflight()).headers.get("Access-Control-Allow-Origin"),
    ).toBeNull();
    expect(
      (await preflight(origin)).headers.get("Access-Control-Allow-Origin"),
    ).toBe(origin);
  });

  it("rejects verified credentials from the opposite principal class on every single-class operation", async () => {
    const fixture = await phase4Fixture();
    try {
      const staff = await fixture.login("doctor");
      const patient = await issuePatientSession(
        { DB: fixture.db, ENVIRONMENT: "test" },
        "demo",
        "synthetic-owner",
        true,
      );
      if (!patient) throw new Error("Missing synthetic patient session");
      const leaks: string[] = [];
      for (const { method, path } of mounted.values()) {
        const access = routeAccess(method, path);
        if (access !== "staff" && access !== "patient") continue;
        const candidate = access === "staff" ? patient.token : staff.token;
        const response = await fixture.request(
          path.slice("/api/v1".length).replace(/:\w+/g, "example"),
          { method, token: candidate },
        );
        if (response.status !== 401)
          leaks.push(`${method} ${path} ${response.status}`);
      }
      expect(leaks).toEqual([]);
    } finally {
      fixture.db.close();
    }
  });

  it.each(protectedApis)(
    "denies anonymous $method $path",
    async ({ method, path }) => {
      const response = await app.request(
        path.replace(/:[\w]+/g, "example"),
        {
          method,
          headers: {
            "X-Tenant-Id": "demo",
            "X-Patient-Id": "example",
            "X-Role": "SUPER_ADMIN",
          },
        },
        env,
      );
      expect([401, 403]).toContain(response.status);
    },
  );

  it.each([
    ["GET", "/api/v1/clinical/ipd/board"],
    ["POST", "/api/v1/clinical/pharmacy/checkout"],
    ["GET", "/api/v1/clinical/command/hq/finance"],
    ["POST", "/api/v1/clinical/command/notifications/read"],
    ["GET", "/api/v1/home/companion/thread"],
    ["GET", "/api/v1/patient/example/profile"],
    ["GET", "/api/v1/patients/example"],
    ["GET", "/api/v1/prescriptions/example"],
    ["GET", "/api/v1/home/nurse/queue"],
    ["POST", "/api/v1/home/whatsapp/webhook"],
    ["POST", "/api/v1/platform/auth/login"],
  ])("does not treat %s %s as a public clinical API", async (method, path) => {
    const response = await app.request(path, { method }, env);
    expect([401, 403, 410, 503]).toContain(response.status);
  });
});

describe("Worker database capabilities", () => {
  it("keeps raw SQL execution inside the named database adapters", () => {
    const source = new URL("../backend/src/", import.meta.url);
    const adapters = new Set(["database.ts", "db/tenant.ts"]);
    const raw =
      /(?:\.\s*(?:prepare|dump|withSession)\b|\[\s*["'](?:prepare|dump|withSession)["']\s*\]|\b(?:DB|db)\s*\.\s*exec\b)\s*\(/;
    const files = readdirSync(source, {
      recursive: true,
      encoding: "utf8",
    }).filter((name) => name.endsWith(".ts") && !adapters.has(name));
    expect(
      files.filter((name) =>
        raw.test(readFileSync(new URL(name, source), "utf8")),
      ),
    ).toEqual([]);
  });
});
