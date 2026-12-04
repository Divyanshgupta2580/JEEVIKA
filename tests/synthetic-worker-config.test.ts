import { expect, it } from "vitest";
import { checkSyntheticWorkerConfig } from "../scripts/local-worker-config";

it("rejects production D1 and arbitrary hosted bindings from the synthetic config", () => {
  const production = {
    name: "jeevika-api",
    d1_databases: [{ database_id: "a28623c5-32c4-42c6-8270-4985a2a9b944" }],
  };
  const staging = {
    name: "jeevika-synthetic-verify",
    main: "../backend/src/index.ts",
    compatibility_date: "2026-10-17",
    workers_dev: true,
    preview_urls: false,
    assets: {
      directory: "../dist/integration",
      binding: "ASSETS",
      not_found_handling: "single-page-application",
      run_worker_first: true,
    },
    d1_databases: [
      {
        binding: "DB",
        database_name: "jeevika-synthetic-data",
        database_id: "8d11f3b2-748d-4cb3-b239-246b0a35665f",
        migrations_dir: "integration-migrations",
      },
    ],
    vars: {
      ENVIRONMENT: "staging",
      DEMO_MODE: "true",
      PUBLIC_ORIGIN: "https://jeevika-synthetic-verify.example.workers.dev",
    },
  };
  expect(checkSyntheticWorkerConfig(staging, production)).toBe(true);
  expect(
    checkSyntheticWorkerConfig(
      { ...staging, services: [{ binding: "UPSTREAM" }] },
      production,
    ),
  ).toBe(false);
  expect(
    checkSyntheticWorkerConfig(
      { ...staging, vars: { ...staging.vars, PRUNE_SANDBOX_ENABLED: "true" } },
      production,
    ),
  ).toBe(false);
  expect(
    checkSyntheticWorkerConfig(
      {
        ...staging,
        vars: {
          ...staging.vars,
          PUBLIC_ORIGIN: "https://jeevika-api.example.workers.dev",
        },
      },
      production,
    ),
  ).toBe(false);
  expect(
    checkSyntheticWorkerConfig(
      {
        ...staging,
        d1_databases: [
          {
            ...staging.d1_databases[0],
            database_id: production.d1_databases[0]?.database_id,
          },
        ],
      },
      production,
    ),
  ).toBe(false);
});
