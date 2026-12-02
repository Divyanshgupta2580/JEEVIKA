import { build } from "esbuild";
import { buildRevision } from "./release-metadata";

const revision = buildRevision();
await build({
  entryPoints: ["apps/api/server.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  outfile: "dist/api.mjs",
  logLevel: "info",
  define: revision ? { JEEVIKA_BUILD_REVISION: JSON.stringify(revision) } : {},
});
