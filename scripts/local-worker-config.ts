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
