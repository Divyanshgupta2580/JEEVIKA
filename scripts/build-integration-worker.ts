import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { buildRevision } from "./release-metadata";

const productionConfig = process.argv.includes("--production-config");
const deploy = productionConfig && process.argv.includes("--deploy");
const revision = buildRevision();

const result = spawnSync(
  process.execPath,
  [
    resolve("node_modules/wrangler/bin/wrangler.js"),
    "deploy",
    "--config",
    productionConfig ? "wrangler.jsonc" : "backend/wrangler.jsonc",
    ...(!deploy
      ? [
          "--dry-run",
          "--outdir",
          resolve(
            productionConfig ? "dist/worker-bundle" : "dist/integration-worker",
          ),
        ]
      : []),
    ...(revision
      ? ["--define", `JEEVIKA_BUILD_REVISION:${JSON.stringify(revision)}`]
      : []),
  ],
  { stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
);
process.exitCode = result.status ?? 1;
