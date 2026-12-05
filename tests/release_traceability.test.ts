import { expect, it, vi } from "vitest";
import { clinicalMigrationPaths } from "../backend/local/migrate";
import { app } from "../backend/src/index";
import {
  buildRevision,
  isReleaseWorktreeClean,
  releaseMetadata,
} from "../scripts/release-metadata";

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

it("preserves exact HEAD SHA with .covexcode untracked while rejecting tracked, staged, or untracked build inputs", () => {
  const sha = "a".repeat(40);
  expect(isReleaseWorktreeClean("", ".covexcode/permissions.json\0")).toBe(
    true,
  );
  expect(isReleaseWorktreeClean(" M backend/src/index.ts\n", "")).toBe(false);
  expect(isReleaseWorktreeClean("M  backend/src/index.ts\n", "")).toBe(false);
  expect(
    isReleaseWorktreeClean(
      "",
      ".covexcode/permissions.json\0backend/src/untracked.ts\0",
    ),
  ).toBe(false);
  expect(isReleaseWorktreeClean(null, "")).toBe(false);

  const mockGit =
    (tracked: string, untracked: string) =>
    (...args: string[]) => {
      if (args[0] === "rev-parse") return `${sha}\n`;
      if (args[0] === "status") return tracked;
      if (args[0] === "ls-files") return untracked;
      return null;
    };
  expect(buildRevision(mockGit("", ".covexcode/permissions.json\0"))).toBe(sha);
  expect(buildRevision(mockGit(" M package.json\n", ""))).toBeNull();
  expect(
    buildRevision(mockGit("", ".covexcode/permissions.json\0scripts/tmp.ts\0")),
  ).toBeNull();
});
