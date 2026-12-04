import { readFileSync } from "node:fs";
import { z } from "zod";

// The local verification entry point may only bind ephemeral resources.
const localWorkerConfig = z.strictObject({
  $schema: z.literal("../node_modules/wrangler/config-schema.json"),
  name: z.literal("dhaaga-integration"),
  main: z.literal("src/index.ts"),
  compatibility_date: z.iso.date(),
  assets: z.strictObject({
    directory: z.literal("../dist/integration"),
    binding: z.literal("ASSETS"),
    not_found_handling: z.literal("single-page-application"),
    run_worker_first: z.literal(true),
  }),
  d1_databases: z.tuple([
    z.strictObject({
      binding: z.literal("DB"),
      database_name: z.literal("dhaaga-integration"),
      migrations_dir: z.literal("../.local/integration-migrations"),
    }),
  ]),
  version_metadata: z.strictObject({
    binding: z.literal("CF_VERSION_METADATA"),
  }),
  vars: z.strictObject({ ENVIRONMENT: z.literal("production") }),
});

export function assertLocalWorkerConfig(file: string): void {
  const config: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!localWorkerConfig.safeParse(config).success) {
    throw new Error(
      "Local Worker config must use the approved ephemeral bindings",
    );
  }
}

const syntheticName = z.string().regex(/^jeevika-synthetic-[a-z0-9-]{1,37}$/);
const syntheticWorker = z.strictObject({
  name: syntheticName,
  main: z.literal("../backend/src/index.ts"),
  compatibility_date: z.iso.date(),
  workers_dev: z.literal(true),
  preview_urls: z.literal(false),
  assets: z.strictObject({
    directory: z.literal("../dist/integration"),
    binding: z.literal("ASSETS"),
    not_found_handling: z.literal("single-page-application"),
    run_worker_first: z.literal(true),
  }),
  d1_databases: z.tuple([
    z.strictObject({
      binding: z.literal("DB"),
      database_name: syntheticName,
      database_id: z.uuid(),
      migrations_dir: z.literal("integration-migrations"),
    }),
  ]),
  r2_buckets: z
    .tuple([
      z.strictObject({
        binding: z.literal("CBC_DOCUMENTS"),
        bucket_name: syntheticName,
      }),
    ])
    .optional(),
  version_metadata: z
    .strictObject({ binding: z.literal("CF_VERSION_METADATA") })
    .optional(),
  vars: z.strictObject({
    ENVIRONMENT: z.literal("staging"),
    DEMO_MODE: z.literal("true"),
    PUBLIC_ORIGIN: z.url(),
    STAFF_COOKIE_AUTH: z.literal("true").optional(),
    PATIENT_COOKIE_AUTH: z.literal("true").optional(),
  }),
});

const productionIdentity = z.object({
  name: z.string(),
  d1_databases: z.array(z.object({ database_id: z.uuid() })).min(1),
  r2_buckets: z.array(z.object({ bucket_name: z.string() })).default([]),
});

export function checkSyntheticWorkerConfig(
  config: unknown,
  production: unknown,
): boolean {
  const candidate = syntheticWorker.safeParse(config);
  const productionResources = productionIdentity.safeParse(production);
  if (!candidate.success || !productionResources.success) return false;
  const worker = candidate.data;
  const live = productionResources.data;
  const origin = new URL(worker.vars.PUBLIC_ORIGIN);
  return (
    origin.origin === worker.vars.PUBLIC_ORIGIN &&
    origin.protocol === "https:" &&
    origin.hostname.startsWith(`${worker.name}.`) &&
    origin.hostname.endsWith(".workers.dev") &&
    worker.name !== live.name &&
    !live.d1_databases.some(
      (db) => db.database_id === worker.d1_databases[0].database_id,
    ) &&
    !live.r2_buckets.some(
      (bucket) => bucket.bucket_name === worker.r2_buckets?.[0].bucket_name,
    )
  );
}

export function assertSyntheticWorkerConfig(file: string): void {
  const config: unknown = JSON.parse(readFileSync(file, "utf8"));
  const production: unknown = JSON.parse(
    readFileSync("wrangler.jsonc", "utf8"),
  );
  if (!checkSyntheticWorkerConfig(config, production))
    throw new Error(
      "Synthetic staging config contains unapproved origins, settings or bindings",
    );
}
