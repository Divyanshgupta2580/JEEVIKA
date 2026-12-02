import { expect, it, vi } from "vitest";
import { clinicalMigrationPaths } from "../backend/local/migrate";
import { app } from "../backend/src/index";
import { releaseMetadata } from "../scripts/release-metadata";

it("reports the expected migration and compatibility separately from the Worker version", async () => {
  const response = await app.request("http://localhost/healthz", undefined, {
    CF_VERSION_METADATA: { id: "test-worker-version" },
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toMatchObject({
    apiCompatibility: "v1",
    revision: "test-worker-version",
    schemaTarget: clinicalMigrationPaths.at(-1)?.split("/").at(-1),
  });

  const capabilities = await app.request(
    "http://localhost/api/v1/capabilities",
  );
  expect(capabilities.status).toBe(200);
  expect(capabilities.headers.get("Server-Timing")).toMatch(
    /^app;dur=\d+(\.\d+)?$/,
  );
});

it("rejects a hosted preview build while its rewrite targets production", () => {
  vi.stubEnv("VERCEL_ENV", "preview");
  try {
    expect(() => releaseMetadata()).toThrow(/isolated backend/);
  } finally {
    vi.unstubAllEnvs();
  }
});
