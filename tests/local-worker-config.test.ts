import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { assertLocalWorkerConfig } from "../scripts/local-worker-config";

it("allows only the ephemeral local Worker configuration", () => {
  const path = "backend/wrangler.jsonc";
  expect(() => assertLocalWorkerConfig(path)).not.toThrow();
  expect(() => assertLocalWorkerConfig("wrangler.jsonc")).toThrow();
  const original = JSON.parse(readFileSync(path, "utf8"));
  const directory = mkdtempSync(join(tmpdir(), "jeevika-local-bindings-"));
  const fixture = join(directory, "wrangler.jsonc");
  try {
    for (const override of [
      { services: [{ binding: "API", service: "remote-worker" }] },
      { d1_databases: [{ ...original.d1_databases[0], remote: true }] },
      { vars: { ...original.vars, PUBLIC_ORIGIN: "https://example.test" } },
      { assets: { ...original.assets, run_worker_first: false } },
    ]) {
      writeFileSync(fixture, JSON.stringify({ ...original, ...override }));
      expect(() => assertLocalWorkerConfig(fixture)).toThrow(
        "approved ephemeral bindings",
      );
    }
  } finally {
    rmSync(directory, { recursive: true });
  }
});
